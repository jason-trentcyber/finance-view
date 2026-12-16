import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { hasAnyData, isMarkedSynthetic } from "@/db/safety";
import { accounts, balanceClasses, balances, bankTransactions, budgets, dashboardSettings, holdings, householdMeta, recurringDecisions, rules, securities } from "@/db/schema";
import { addDays, type IsoDate } from "@/domain/dates";
import type { NamingProvider } from "@/naming/provider";
import { ingest, type IngestionBatch, type IngestResult } from "./ingest";
import { decodeOfx, OfxError, ofxExternalId, ofxKey, parseOfx, type OfxStatement, type OfxTransaction } from "./ofx";
import { SYNCED_THROUGH } from "./simplefin-sync";

/**
 * Rebuilding the household's history from the banks' own statement files.
 *
 * An aggregator holds only what it has seen since an account was connected.
 * A statement file a person downloads reaches back as far as the bank does.
 * So the files supply each account's history up to a day, and the sync
 * supplies everything after it. The two never cover the same day, because the
 * same payment has one id in the bank's file and another at the aggregator and
 * could not be recognised as one record.
 *
 * The bank's record is append-only (ADR-0003), so nothing already imported is
 * removed. Instead a second, empty database is filled: the history from the
 * files, the synced transactions after each account's day, and everything a
 * person set up (accounts, rules, the dashboard). The first database is left
 * exactly as it was.
 */
export class StatementsError extends Error {}

/** A sync may lag the bank by a day or two. The files' day stays this far behind the last sync, so the synced side of it is complete. */
const SETTLE_DAYS = 3;
/** A file is taken to be an account's when at least this many of its transactions are also in that account's synced history... */
const MIN_SHARED = 3;
/** ...and no other account shares half as many. */
const CLEAR_LEAD = 2;

interface Dated {
  postedOn: IsoDate;
  amountCents: number;
}

/**
 * Pairs each record in `file` with at most one in `synced` that is the same
 * payment: the same amount on the same day, or failing that a day apart (a
 * bank and an aggregator can date one payment a day differently). One to one,
 * so two equal charges on neighbouring days stay two.
 */
export function pairUp(file: readonly Dated[], synced: readonly Dated[]): Map<number, number> {
  const pairs = new Map<number, number>();
  const taken = new Set<number>();
  const byAmount = new Map<number, number[]>();
  synced.forEach((s, j) => byAmount.set(s.amountCents, [...(byAmount.get(s.amountCents) ?? []), j]));
  const order = file.map((_, i) => i).sort((a, b) => (file[a]!.postedOn < file[b]!.postedOn ? -1 : file[a]!.postedOn > file[b]!.postedOn ? 1 : a - b));
  for (const near of [(f: IsoDate, s: IsoDate) => f === s, (f: IsoDate, s: IsoDate) => s === addDays(f, -1) || s === addDays(f, 1)]) {
    for (const i of order) {
      if (pairs.has(i)) continue;
      const j = (byAmount.get(file[i]!.amountCents) ?? []).find((c) => !taken.has(c) && near(file[i]!.postedOn, synced[c]!.postedOn));
      if (j === undefined) continue;
      pairs.set(i, j);
      taken.add(j);
    }
  }
  return pairs;
}

export interface StatementFile {
  name: string;
  statement: OfxStatement;
}

const READABLE = new Set([".ofx", ".qfx", ".qbo"]);

/**
 * Reads each file in a statements folder from its bytes, in the encoding it
 * declares (decodeOfx). A file that cannot be read is reported by name and
 * leaves the others as they are.
 */
export function readStatementFiles(entries: readonly { name: string; bytes: Uint8Array }[]): { files: StatementFile[]; unread: string[] } {
  const files: StatementFile[] = [];
  const unread: string[] = [];
  for (const { name, bytes } of entries) {
    const dot = name.lastIndexOf(".");
    if (dot <= 0 || !READABLE.has(name.slice(dot).toLowerCase())) {
      unread.push(`${name}: not an OFX, QFX or QBO file`);
      continue;
    }
    try {
      files.push({ name, statement: parseOfx(decodeOfx(bytes)) });
    } catch (error) {
      if (!(error instanceof OfxError)) throw error;
      unread.push(`${name}: ${error.message}`);
    }
  }
  return { files, unread };
}

export interface FilePlan {
  name: string;
  transactions: number;
  from: IsoDate;
  to: IsoDate;
  /** The last characters of the account number the file gives, to help a person recognise it. */
  ending: string | null;
  /** The account the file belongs to, or null when that could not be told. */
  accountId: string | null;
  /** How many of the file's transactions are also in that account's synced history. */
  shared: number;
  /**
   * The account the file would be placed on if every amount in it had the opposite sign, when as
   * written it is placed nowhere and shares fewer than half as many with any account: a bank that writes money in and out
   * the other way round to the sync. Such a file is not placed, and cannot be mapped onto that
   * account, because whether its signs may be turned is not decided (ADR-0003). Null otherwise.
   */
  reversed: { accountId: string; shared: number } | null;
}

export interface AccountPlan {
  accountId: string;
  files: string[];
  /** The files supply this account's history up to and including this day; the sync supplies the days after. */
  through: IsoDate;
  fromFiles: number;
  from: IsoDate | null;
  fromSync: number;
  /** Synced on or before the day and not in any file. Left out: the files are the history. */
  onlyInSync: number;
  /** In a file after the day and not synced yet. Left out: the sync brings these. */
  onlyInFiles: number;
}

export interface RebuildPlan {
  files: FilePlan[];
  accounts: AccountPlan[];
  /** Accounts with no file: their synced transactions are carried over as they are. */
  untouched: { accountId: string; transactions: number }[];
  transactions: IngestionBatch["transactions"];
}

/** Works out what the rebuilt history would hold. Reads the database; writes nothing. */
export async function planRebuild(db: Db, files: readonly StatementFile[], overrides: Readonly<Record<string, string>> = {}): Promise<RebuildPlan> {
  if (await isMarkedSynthetic(db)) throw new StatementsError("This database holds the synthetic household. Real statements are not imported into it.");
  const accountIds = (await db.select({ id: accounts.id }).from(accounts).orderBy(accounts.sortOrder, accounts.id)).map((a) => a.id);
  const rowsBy = new Map<string, IngestionBatch["transactions"]>(accountIds.map((id) => [id, []]));
  const all = await db.select().from(bankTransactions).orderBy(bankTransactions.postedOn, bankTransactions.id);
  for (const r of all) {
    rowsBy.get(r.accountId)!.push({ accountId: r.accountId, externalId: r.externalId, postedOn: r.postedOn, amountCents: r.amountCents, description: r.originalDescription, balanceCents: r.originalBalanceCents });
  }
  for (const [name, id] of Object.entries(overrides)) {
    if (!files.some((f) => f.name === name)) throw new StatementsError(`${name} was given an account, but no file has that name.`);
    if (!rowsBy.has(id)) throw new StatementsError(`${name} was given an account id that is not here.`);
  }
  const [marker] = await db.select().from(householdMeta).where(eq(householdMeta.key, SYNCED_THROUGH));
  const settled = marker ? addDays(marker.value, -SETTLE_DAYS) : null;

  const score = (records: readonly Dated[]) => accountIds.map((id) => ({ id, shared: pairUp(records, rowsBy.get(id)!).size })).sort((a, b) => b.shared - a.shared);
  const placed = ([best, next]: { id: string; shared: number }[]) => (best && best.shared >= MIN_SHARED && best.shared >= CLEAR_LEAD * (next?.shared ?? 0) ? best : null);

  const filePlans: FilePlan[] = files.map((f) => {
    const dates = f.statement.transactions.map((t) => t.postedOn).sort();
    const scores = score(f.statement.transactions);
    const best = placed(scores);
    // A transfer between the household's own accounts reaches the other account with the opposite sign, so a
    // correct file can match one account as written and another turned. It is reversed only when it is not
    // placed as written, and turned it shares more than twice as many as it does as written with any account.
    // Neither clearly ahead, it is an unplaced file like any other, which a person can place with --map.
    const turned = best ? null : placed(score(f.statement.transactions.map((t) => ({ postedOn: t.postedOn, amountCents: -t.amountCents }))));
    const reversed = turned && turned.shared > CLEAR_LEAD * (scores[0]?.shared ?? 0) ? { accountId: turned.id, shared: turned.shared } : null;
    if (reversed && overrides[f.name] === reversed.accountId) {
      throw new StatementsError(
        `${f.name} was given ${reversed.accountId}, but it matches that account only with every amount's sign turned: the bank writes money in and out the other way round to the sync. ` +
          "Placed as it is, every purchase would read as money in and every payment as money out. Whether such a file may be imported with its signs turned is not decided, so it is not placed.",
      );
    }
    let accountId = overrides[f.name] ?? null;
    if (!accountId && best) accountId = best.id;
    return {
      name: f.name,
      transactions: f.statement.transactions.length,
      from: dates[0]!,
      to: dates.at(-1)!,
      ending: f.statement.accountNumber?.slice(-4) ?? null,
      accountId,
      shared: scores.find((s) => s.id === accountId)?.shared ?? 0,
      reversed,
    };
  });

  const transactions: IngestionBatch["transactions"] = [];
  const accountPlans: AccountPlan[] = [];
  const untouched: RebuildPlan["untouched"] = [];
  for (const id of accountIds) {
    const synced = rowsBy.get(id)!;
    const mine = filePlans.filter((p) => p.accountId === id);
    if (mine.length === 0) {
      transactions.push(...synced);
      untouched.push({ accountId: id, transactions: synced.length });
      continue;
    }
    // Several files for one account are one history: a transaction two of them hold is taken once.
    const merged = new Map<string, OfxTransaction>();
    for (const p of mine) for (const t of files.find((f) => f.name === p.name)!.statement.transactions) merged.set(ofxKey(t), t);
    const fromFile = [...merged.values()];
    // A bank id that several transactions of this history share is stored with the amount as well. Which ids those
    // are is read from all the account's files together, never from one, so it does not depend on which download held what.
    const uses = new Map<string, number>();
    for (const t of fromFile) uses.set(t.fitId, (uses.get(t.fitId) ?? 0) + 1);
    const storedId = (t: OfxTransaction) => ofxExternalId(uses.get(t.fitId)! > 1 ? ofxKey(t) : t.fitId);
    const last = fromFile.map((t) => t.postedOn).sort().at(-1)!;
    const through = settled && settled < last ? settled : last;
    const pairs = pairUp(fromFile, synced);
    const paired = new Set(pairs.values());

    const kept: OfxTransaction[] = [];
    let onlyInFiles = 0;
    fromFile.forEach((t, i) => {
      const twin = pairs.get(i);
      const twinStays = twin !== undefined && synced[twin]!.postedOn > through;
      if (t.postedOn <= through) {
        // The files' side of the day, unless the synced record of the same payment falls on the other side and stays.
        if (!twinStays) kept.push(t);
      } else if (twin !== undefined && !twinStays) {
        // The synced record of this payment is on the files' side and goes, so the file's record is the one kept.
        kept.push(t);
      } else if (twin === undefined) onlyInFiles++;
    });
    const stay = synced.filter((s) => s.postedOn > through);
    transactions.push(...kept.map((t) => ({ accountId: id, externalId: storedId(t), postedOn: t.postedOn, amountCents: t.amountCents, description: t.description, balanceCents: null })), ...stay);
    accountPlans.push({
      accountId: id,
      files: mine.map((p) => p.name),
      through,
      fromFiles: kept.length,
      from: kept.map((t) => t.postedOn).sort()[0] ?? null,
      fromSync: stay.length,
      onlyInSync: synced.filter((s, j) => s.postedOn <= through && !paired.has(j)).length,
      onlyInFiles,
    });
  }
  return { files: filePlans, accounts: accountPlans, untouched, transactions };
}

/**
 * Fills an empty database from a plan: what a person set up is carried over
 * from `from`, and the planned history goes in through ingestion, so rules
 * name it and transfers are paired as for any other source. Names and
 * categories a person gave single transactions by hand are not carried: the
 * records they were attached to are replaced by the files' records.
 */
export async function rebuild(from: Db, into: Db, plan: RebuildPlan, provider: NamingProvider): Promise<IngestResult> {
  if (plan.files.some((f) => f.accountId === null)) throw new StatementsError("A file has no account yet. Nothing was written.");
  if (await isMarkedSynthetic(from)) throw new StatementsError("This database holds the synthetic household. Real statements are not imported into it.");
  if (await hasAnyData(into)) throw new StatementsError("The database to fill is not empty. Nothing was written.");

  const through = new Map(plan.accounts.map((a) => [a.accountId, a.through]));
  const accountRows = await from.select().from(accounts);
  if (accountRows.length) await into.insert(accounts).values(accountRows.map((a) => ({ ...a, historyThrough: through.get(a.id) ?? a.historyThrough })));
  const copy = async <T extends object>(rows: T[], insert: (chunk: T[]) => Promise<unknown>) => {
    for (let i = 0; i < rows.length; i += 400) await insert(rows.slice(i, i + 400));
  };
  await copy(await from.select().from(securities), (c) => into.insert(securities).values(c));
  await copy(await from.select().from(balances).orderBy(balances.id), (c) => into.insert(balances).values(c.map((b) => ({ ...b, id: undefined }))));
  await copy(await from.select().from(balanceClasses), (c) => into.insert(balanceClasses).values(c));
  await copy(await from.select().from(holdings), (c) => into.insert(holdings).values(c));
  // In their original order, so a later rule still reads as later. Their ids are new; nothing carried over refers to one.
  await copy(await from.select().from(rules).orderBy(rules.id), (c) => into.insert(rules).values(c.map((r) => ({ ...r, id: undefined }))));
  await copy(await from.select().from(dashboardSettings), (c) => into.insert(dashboardSettings).values(c));
  await copy(await from.select().from(recurringDecisions), (c) => into.insert(recurringDecisions).values(c));
  await copy(await from.select().from(budgets), (c) => into.insert(budgets).values(c));
  await copy(await from.select().from(householdMeta), (c) => into.insert(householdMeta).values(c));
  return ingest(into, { transactions: plan.transactions }, provider);
}
