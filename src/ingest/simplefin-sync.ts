import { and, eq, inArray, min, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { isMarkedSynthetic } from "@/db/safety";
import { accounts, balanceClasses, balances, bankTransactions, householdMeta } from "@/db/schema";
import { addDays, type IsoDate } from "@/domain/dates";
import type { NamingProvider } from "@/naming/provider";
import { ingest, type IngestionBatch, type IngestionSource, type IngestResult } from "./ingest";
import {
  ACCOUNT_TYPES,
  classOf,
  fetchAll,
  guessType,
  SimplefinError,
  syncRange,
  type Fetch,
  type SimplefinAccess,
  type SimplefinAccount,
  type SimplefinAccountType,
} from "./simplefin";

/**
 * What each SimpleFIN account is. The Bridge does not say whether an account
 * is a card or a checking account, and the answer decides whether its balance
 * is something owned or something owed. So a person confirms it: the file
 * lives outside the repository, and an account that is not in it is not imported.
 */
export type AccountChoices = Record<string, { name: string; type: SimplefinAccountType | "skip" }>;

export const SYNCED_THROUGH = "simplefin_synced_through";
/** Set while a year-long sync has not yet come back clean, so the year is asked for again until one does. */
const YEAR_OWED = "simplefin_year_owed";
/**
 * The chosen accounts a year-long answer with no problem reported did not include, as a JSON list of account ids.
 * Such an account never reaches the accounts table, so without this every sync would take it for a new one and ask for the year.
 */
const NOT_RETURNED = "simplefin_not_returned";
/** An account whose first transaction is later than this many days after the start asked for is reported as short. */
const SHORT_HISTORY_SLACK_DAYS = 35;

export const accountId = (simplefinId: string) => `simplefin:${simplefinId}`;

export function checkChoices(value: unknown): AccountChoices {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SimplefinError("The accounts file is not a JSON object.");
  for (const [id, entry] of Object.entries(value as Record<string, { type?: unknown }>)) {
    if (entry?.type !== "skip" && !ACCOUNT_TYPES.includes(entry?.type as SimplefinAccountType)) {
      throw new SimplefinError(`The accounts file gives ${id} a type that is not one of: ${ACCOUNT_TYPES.join(", ")}, skip.`);
    }
  }
  return value as AccountChoices;
}

/** The accounts the Bridge returned that the file does not mention yet, each with a first guess for a person to check. */
export function missingChoices(found: readonly SimplefinAccount[], choices: AccountChoices): AccountChoices {
  const out: AccountChoices = {};
  for (const a of found) if (!choices[a.id]) out[a.id] = { name: `${a.institution}: ${a.name}`, type: guessType(a.name) };
  return out;
}

/** The fetched accounts as an ingestion batch, the same shape every other source produces (ADR-0003). */
export class SimplefinSource implements IngestionSource {
  readonly id = "simplefin";
  constructor(
    private readonly found: readonly SimplefinAccount[],
    private readonly choices: AccountChoices,
  ) {}

  async read(): Promise<IngestionBatch> {
    const batch: Required<Pick<IngestionBatch, "transactions" | "balances">> = { transactions: [], balances: [] };
    for (const a of this.found) {
      const type = this.choices[a.id]?.type;
      if (!type || type === "skip") continue;
      const id = accountId(a.id);
      for (const t of a.transactions) {
        // The bank's text, amount and date as received. The Bridge sends no running balance.
        batch.transactions.push({ accountId: id, externalId: t.externalId, postedOn: t.postedOn, amountCents: t.amountCents, description: t.description, balanceCents: null });
      }
      // The Bridge reports what is owed on a card or loan as a negative balance; this product stores it as a positive amount owed.
      const balanceCents = classOf(type) === "liability" && a.balanceCents !== 0 ? -a.balanceCents : a.balanceCents;
      batch.balances.push({ accountId: id, asOf: a.balanceOn, balanceCents, source: "statement" });
    }
    return batch;
  }
}

/**
 * Before an account's class changes (a card first marked as checking, corrected in the accounts file), the
 * statement balances already stored for it are recorded with the class their sign was given under. The rows
 * themselves are not touched (ADR-0003); the ledger reads each one with the sign its account's current class
 * expects. A balance that already has a row keeps it, so a second sync, or a change back, records nothing twice.
 * Balances a person typed are their own entry and are left as typed.
 *
 * This holds because every statement balance a synced account can have was signed by its type in
 * `SimplefinSource.read` (or copied from one by `rebuild`). A source that stores a bank's own sign as a
 * statement balance on a synced account, such as an OFX ledger balance, would need its balances kept out of this.
 */
async function recordClassChanges(db: Db, next: readonly { id: string; class: "asset" | "liability" }[]): Promise<void> {
  const ids = next.map((n) => n.id);
  const stored = new Map((await db.select({ id: accounts.id, class: accounts.class }).from(accounts).where(inArray(accounts.id, ids))).map((a) => [a.id, a.class]));
  const changed = next.filter((n) => stored.has(n.id) && stored.get(n.id) !== n.class);
  for (const c of changed) {
    const was = stored.get(c.id)!;
    const rows = await db
      .select({ asOf: balances.asOf })
      .from(balances)
      .where(and(eq(balances.accountId, c.id), eq(balances.source, "statement")));
    if (rows.length) await db.insert(balanceClasses).values(rows.map((r) => ({ accountId: c.id, asOf: r.asOf, class: was }))).onConflictDoNothing();
  }
}

/**
 * Thrown by an ordinary-only sync (the one the app runs by itself, #60) when the sync would ask for the whole
 * year, and a person has to run it. `requests` is how many requests had been made: none, unless an account
 * the Bridge had stopped returning came back in the answer.
 */
export class NeedsAPerson extends SimplefinError {
  constructor(
    message: string,
    readonly requests: number,
  ) {
    super(message);
  }
}

export type SyncResult =
  | {
      status: "needs-account-types";
      /** To be added to the accounts file and checked by a person. Nothing was imported. */
      missing: AccountChoices;
      requests: number;
    }
  | ({
      status: "synced";
      requests: number;
      from: IsoDate;
      until: IsoDate;
      accounts: number;
      skippedAccounts: number;
      /** Problems the Bridge reported. When there are any, the next sync asks for the same days again. */
      errors: string[];
      /** Accounts whose bank returned less history than was asked for, with the first day it did return. */
      shortHistory: { account: string; from: IsoDate | null }[];
      /** Accounts in the accounts file, not marked skip, that the Bridge did not return in this answer. */
      notReturned: string[];
    } & IngestResult);

async function meta(db: Db, key: string): Promise<string | null> {
  const [row] = await db.select().from(householdMeta).where(eq(householdMeta.key, key));
  return row?.value ?? null;
}

/**
 * One sync. Everything is fetched before anything is written, so a failed
 * request imports nothing. Importing the same transaction twice changes
 * nothing (`ingest` skips a record it already has).
 */
export async function syncSimplefin(
  db: Db,
  options: {
    access: SimplefinAccess;
    choices: AccountChoices;
    fetch: Fetch;
    provider: NamingProvider;
    today: IsoDate;
    wholeYear?: boolean;
    /** Only the ordinary sync: one that would ask for the whole year throws NeedsAPerson instead of asking. */
    ordinaryOnly?: boolean;
    /** Called once, just before the first request. Throwing from it stops the sync with nothing asked of the Bridge. */
    beforeRequest?: () => Promise<void>;
  },
): Promise<SyncResult> {
  if (await isMarkedSynthetic(db)) throw new SimplefinError("This database holds the synthetic household. Real accounts are not synced into it.");

  const chosen = Object.entries(options.choices).filter(([, c]) => c.type !== "skip");
  const chosenIds = chosen.map(([id]) => accountId(id));
  const known = chosenIds.length ? await db.select({ id: accounts.id }).from(accounts).where(inArray(accounts.id, chosenIds)) : [];
  const knownIds = new Set(known.map((k) => k.id));
  const notReturnedBefore = new Set<string>(JSON.parse((await meta(db, NOT_RETURNED)) ?? "[]") as string[]);
  // A year is asked for whenever an account is new here: the very first sync, and the first after an account is
  // added. It stays owed until a sync comes back with no problem reported, since a problem may have cut it short.
  // An account a clean year-long answer did not include is not new: it was asked for once and is remembered.
  // A person can also ask for the whole year again, to fill a gap an earlier sync left. What is already here is skipped.
  const isNew = chosenIds.some((id) => !knownIds.has(id) && !notReturnedBefore.has(id));
  let firstSync = options.wholeYear === true || isNew || chosenIds.length === 0 || (await meta(db, YEAR_OWED)) !== null;
  const syncedThrough = await meta(db, SYNCED_THROUGH);
  let range = syncRange(options.today, syncedThrough, firstSync);

  if (options.ordinaryOnly && firstSync) {
    const why = chosenIds.length === 0 ? "no accounts are chosen in the accounts file yet" : isNew ? "an account in the accounts file is new here" : "a year of history is still owed";
    throw new NeedsAPerson(`The next sync would ask for the whole year, because ${why}. A person has to run it: npm run sync.`, 0);
  }
  await options.beforeRequest?.();
  let data = await fetchAll(options.access, range, options.fetch);
  // An account remembered as not returned has come back: its history has never been fetched, so this sync asks for the year after all.
  if (!firstSync && data.accounts.some((a) => notReturnedBefore.has(accountId(a.id)))) {
    if (options.ordinaryOnly) throw new NeedsAPerson("An account the Bridge had stopped returning is back, and its year of history has to be asked for. A person has to run it: npm run sync.", data.requests);
    firstSync = true;
    range = syncRange(options.today, syncedThrough, true);
    const year = await fetchAll(options.access, range, options.fetch);
    data = { ...year, requests: data.requests + year.requests };
  }
  // The Bridge lists every account in every answer. None at all, when accounts are already here, is not a quiet
  // week: nothing is written and the marker stays, so the next sync asks for these days again.
  if (data.accounts.length === 0 && known.length > 0) {
    throw new SimplefinError("SimpleFIN returned no accounts at all, though accounts have been synced before. Nothing was changed. Try again later, and check the connections at the Bridge.");
  }
  const missing = missingChoices(data.accounts, options.choices);
  if (Object.keys(missing).length) return { status: "needs-account-types", missing, requests: data.requests };

  const included = data.accounts.filter((a) => options.choices[a.id]!.type !== "skip");
  const batch = await new SimplefinSource(data.accounts, options.choices).read();
  // Where an account's history came from the bank's statement files, those days are the files' to supply.
  const through = new Map((await db.select({ id: accounts.id, through: accounts.historyThrough }).from(accounts)).map((a) => [a.id, a.through]));
  batch.transactions = batch.transactions.filter((t) => {
    const day = through.get(t.accountId);
    return !day || t.postedOn > day;
  });

  if (included.length) {
    await recordClassChanges(db, included.map((a) => ({ id: accountId(a.id), class: classOf(options.choices[a.id]!.type as SimplefinAccountType) })));
    await db
      .insert(accounts)
      .values(
        included.map((a, i) => {
          const type = options.choices[a.id]!.type as SimplefinAccountType;
          return { id: accountId(a.id), name: a.name, institution: a.institution, type, class: classOf(type), source: "synced" as const, lastUpdatedAt: new Date(`${a.balanceOn}T00:00:00Z`), sortOrder: i + 1 };
        }),
      )
      .onConflictDoUpdate({
        target: accounts.id,
        set: { name: sql`excluded.name`, institution: sql`excluded.institution`, type: sql`excluded.type`, class: sql`excluded.class`, lastUpdatedAt: sql`excluded.last_updated_at` },
      });
  }
  const result = await ingest(db, batch, options.provider);

  const shortHistory: { account: string; from: IsoDate | null }[] = [];
  if (firstSync && included.length) {
    const earliest = await db
      .select({ id: bankTransactions.accountId, first: min(bankTransactions.postedOn) })
      .from(bankTransactions)
      .where(inArray(bankTransactions.accountId, included.map((a) => accountId(a.id))))
      .groupBy(bankTransactions.accountId);
    const firstBy = new Map(earliest.map((e) => [e.id, e.first]));
    const expected = addDays(range.from, SHORT_HISTORY_SLACK_DAYS);
    for (const a of included) {
      const first = firstBy.get(accountId(a.id)) ?? null;
      if (!first || first > expected) shortHistory.push({ account: accountId(a.id), from: first });
    }
  }

  // With a problem reported, the marker stays where it was, so the next sync asks for these days again,
  // and a year that was being asked for is asked for again.
  const returnedIds = new Set(data.accounts.map((a) => accountId(a.id)));
  const notReturned = chosenIds.filter((id) => !returnedIds.has(id));
  if (data.errors.length > 0) {
    if (firstSync) await db.insert(householdMeta).values({ key: YEAR_OWED, value: options.today }).onConflictDoNothing();
  } else {
    await db.delete(householdMeta).where(eq(householdMeta.key, YEAR_OWED));
    // A clean year-long answer settles which accounts the Bridge does not return. One that was already in the accounts
    // table has its history and is not new, so only the others are remembered.
    if (firstSync) {
      const remembered = JSON.stringify(notReturned.filter((id) => !knownIds.has(id)));
      await db.insert(householdMeta).values({ key: NOT_RETURNED, value: remembered }).onConflictDoUpdate({ target: householdMeta.key, set: { value: remembered } });
    }
    await db.insert(householdMeta).values({ key: SYNCED_THROUGH, value: options.today }).onConflictDoUpdate({ target: householdMeta.key, set: { value: options.today } });
  }

  return {
    status: "synced",
    requests: data.requests,
    from: range.from,
    until: range.until,
    accounts: included.length,
    skippedAccounts: data.accounts.length - included.length,
    errors: data.errors,
    shortHistory,
    notReturned,
    ...result,
  };
}
