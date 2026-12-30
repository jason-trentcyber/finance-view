import { and, eq, inArray, isNull, notInArray } from "drizzle-orm";
import type { Db } from "@/db/client";
import { accounts, annotations, balances, bankTransactions, holdings, householdMeta, rules, transferExclusions, transferLinks } from "@/db/schema";
import { getCategory } from "@/domain/categories";
import type { IsoDate } from "@/domain/dates";
import { MERCHANT_LIST_VERSION } from "@/naming/merchants";
import type { NamingProvider } from "@/naming/provider";
import { findRule } from "@/naming/rules";
import { accountKind, matchTransfers } from "./transfers";

/**
 * One ingestion interface for every way data arrives (ADR-0003). File import
 * and an optional aggregator are later sources; milestone 1 has the synthetic
 * household. A source only produces records. It never decides names,
 * categories or transfers; ingestion does that the same way for all of them.
 */
export interface IngestionBatch {
  transactions: {
    accountId: string;
    externalId: string;
    postedOn: IsoDate;
    amountCents: number;
    description: string;
    balanceCents: number | null;
  }[];
  balances?: { accountId: string; asOf: IsoDate; balanceCents: number; source: "statement" | "manual" }[];
  holdings?: { accountId: string; asOf: IsoDate; symbol: string; quantity: number; priceCents: number; valueCents: number }[];
}

export interface IngestionSource {
  readonly id: string;
  read(): Promise<IngestionBatch>;
}

export interface IngestResult {
  inserted: number;
  skipped: number;
  transfersLinked: number;
  named: number;
  needsReview: number;
}

const CHUNK = 400;

async function insertChunked<T>(items: readonly T[], insert: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += CHUNK) await insert(items.slice(i, i + CHUNK));
}

export async function ingest(db: Db, batch: IngestionBatch, provider: NamingProvider): Promise<IngestResult> {
  const insertedIds: number[] = [];
  await insertChunked(batch.transactions, async (chunk) => {
    const rows = await db
      .insert(bankTransactions)
      .values(
        chunk.map((t) => ({
          accountId: t.accountId,
          externalId: t.externalId,
          postedOn: t.postedOn,
          amountCents: t.amountCents,
          originalDescription: t.description,
          originalBalanceCents: t.balanceCents,
        })),
      )
      // Re-importing a record that is already here changes nothing.
      .onConflictDoNothing({ target: [bankTransactions.accountId, bankTransactions.externalId] })
      .returning({ id: bankTransactions.id });
    insertedIds.push(...rows.map((r) => r.id));
  });
  if (batch.balances?.length) {
    await insertChunked(batch.balances, (chunk) => db.insert(balances).values(chunk).onConflictDoNothing());
  }
  if (batch.holdings?.length) {
    await insertChunked(batch.holdings, (chunk) => db.insert(holdings).values(chunk).onConflictDoNothing());
  }

  // Name first, so a transaction a rule knows is a loan payment or a purchase is never paired as a transfer.
  const { named, needsReview } = await nameTransactions(db, insertedIds, provider);
  const transfersLinked = await linkTransfers(db);
  return { inserted: insertedIds.length, skipped: batch.transactions.length - insertedIds.length, transfersLinked, named, needsReview };
}

/** Pairs transactions that are not yet part of a transfer, leaving alone any pair a person has said is not one. */
export async function linkTransfers(db: Db): Promise<number> {
  const acctRows = await db.select({ id: accounts.id, type: accounts.type }).from(accounts);
  const types = new Map(acctRows.map((a) => [a.id, a.type]));
  const linked = await db.select({ o: transferLinks.outTransactionId, i: transferLinks.inTransactionId }).from(transferLinks);
  const used = linked.flatMap((l) => [l.o, l.i]);
  const notTransfers = new Set((await db.select().from(transferExclusions)).map((e) => `${e.outTransactionId}:${e.inTransactionId}`));
  const free = await db
    .select({
      id: bankTransactions.id,
      accountId: bankTransactions.accountId,
      postedOn: bankTransactions.postedOn,
      amountCents: bankTransactions.amountCents,
      categoryId: annotations.categoryId,
    })
    .from(bankTransactions)
    .leftJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
    .where(used.length ? notInArray(bankTransactions.id, used) : undefined);
  const pairs = matchTransfers(
    free.map((t) => ({ ...t, categoryKind: getCategory(t.categoryId)?.kind ?? null })),
    (id) => accountKind(types.get(id) ?? ""),
    (out, inn) => notTransfers.has(`${out}:${inn}`),
  );
  // A person may link or re-link one of these by hand while this runs; that pair then wins and the rest still go in.
  let linkedNow = 0;
  await insertChunked(pairs, async (chunk) => {
    linkedNow += (await db.insert(transferLinks).values(chunk).onConflictDoNothing().returning({ id: transferLinks.id })).length;
  });
  return linkedNow;
}

/**
 * Names transactions that have no readable layer yet. Rules first; then the
 * provider for the rest; anything still uncertain stays unnamed with status
 * "needs_review". Nothing here writes to the bank's record.
 */
export async function nameTransactions(db: Db, transactionIds: readonly number[], provider: NamingProvider) {
  if (transactionIds.length === 0) return { named: 0, needsReview: 0 };
  const ruleRows = await db.select().from(rules);
  const pending: { id: number; description: string; amountCents: number }[] = [];
  for (let i = 0; i < transactionIds.length; i += CHUNK) {
    const ids = transactionIds.slice(i, i + CHUNK);
    const rows = await db
      .select({ id: bankTransactions.id, description: bankTransactions.originalDescription, amountCents: bankTransactions.amountCents })
      .from(bankTransactions)
      .leftJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
      .where(and(inArray(bankTransactions.id, ids), isNull(annotations.transactionId)));
    pending.push(...rows);
  }

  const out: (typeof annotations.$inferInsert)[] = [];
  const unmatched: typeof pending = [];
  for (const t of pending) {
    const rule = findRule(ruleRows, t.description, t.amountCents);
    if (rule) out.push({ transactionId: t.id, readableName: rule.readableName, categoryId: rule.categoryId, status: "rule", ruleId: rule.id });
    else unmatched.push(t);
  }
  if (unmatched.length) {
    const suggestions = await provider.suggest(unmatched.map((t) => ({ description: t.description })));
    unmatched.forEach((t, i) => {
      const s = suggestions[i];
      if (s?.confident) out.push({ transactionId: t.id, readableName: s.readableName, categoryId: s.categoryId, status: "provider", ruleId: null });
      else out.push({ transactionId: t.id, readableName: null, categoryId: null, status: "needs_review", ruleId: null });
    });
  }
  await insertChunked(out, (chunk) => db.insert(annotations).values(chunk));
  const needsReview = out.filter((o) => o.status === "needs_review").length;
  return { named: out.length - needsReview, needsReview };
}

/**
 * Names the transactions waiting for review, the way ingestion would name
 * them now: rules first, then the provider. Only a row still waiting is
 * written, checked again as it is written, so anything a person named or
 * categorised, and anything a rule or an earlier pass named, is left as it is.
 * Running it again changes nothing. Returns how many it named.
 */
export async function nameWaiting(db: Db, provider: NamingProvider): Promise<number> {
  const waiting = await db
    .select({ id: bankTransactions.id, description: bankTransactions.originalDescription, amountCents: bankTransactions.amountCents })
    .from(bankTransactions)
    .innerJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
    .where(eq(annotations.status, "needs_review"));
  if (waiting.length === 0) return 0;
  const ruleRows = await db.select().from(rules);
  const named: { id: number; readableName: string; categoryId: string; status: "rule" | "provider"; ruleId: number | null }[] = [];
  const unmatched: typeof waiting = [];
  for (const t of waiting) {
    const rule = findRule(ruleRows, t.description, t.amountCents);
    if (rule) named.push({ id: t.id, readableName: rule.readableName, categoryId: rule.categoryId, status: "rule", ruleId: rule.id });
    else unmatched.push(t);
  }
  if (unmatched.length) {
    const suggestions = await provider.suggest(unmatched.map((t) => ({ description: t.description })));
    unmatched.forEach((t, i) => {
      const s = suggestions[i];
      if (s?.confident) named.push({ id: t.id, readableName: s.readableName, categoryId: s.categoryId, status: "provider", ruleId: null });
    });
  }
  let written = 0;
  for (const n of named) {
    const rows = await db
      .update(annotations)
      .set({ readableName: n.readableName, categoryId: n.categoryId, status: n.status, ruleId: n.ruleId })
      .where(and(eq(annotations.transactionId, n.id), eq(annotations.status, "needs_review")))
      .returning({ id: annotations.transactionId });
    written += rows.length;
  }
  return written;
}

/**
 * What `nameWaiting` would have left to ask after `provider`: how many transactions are waiting, and the
 * descriptions of those that no rule names and `provider` is not sure of. Reads only; nothing is written.
 */
export async function waitingLeftOver(db: Db, provider: NamingProvider): Promise<{ waiting: number; descriptions: string[] }> {
  const waiting = await db
    .select({ description: bankTransactions.originalDescription, amountCents: bankTransactions.amountCents })
    .from(bankTransactions)
    .innerJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
    .where(eq(annotations.status, "needs_review"));
  const ruleRows = await db.select().from(rules);
  const unmatched = waiting.filter((t) => !findRule(ruleRows, t.description, t.amountCents));
  const suggestions = unmatched.length ? await provider.suggest(unmatched.map((t) => ({ description: t.description }))) : [];
  return { waiting: waiting.length, descriptions: unmatched.filter((_, i) => !suggestions[i]?.confident).map((t) => t.description) };
}

/** Where an instance records that the pass over waiting transactions has run for this version of the merchant list. */
export const MERCHANT_PASS_KEY = "merchant_list_pass";

/**
 * The pass over transactions already waiting for review, once per version of
 * the built-in merchant list. Runs when the server opens the database, so an
 * update and a restart are all a person does. Returns how many it named, or
 * null when this version's pass had already run.
 */
export async function nameWaitingOnce(db: Db, provider: NamingProvider, version: string = MERCHANT_LIST_VERSION): Promise<number | null> {
  const [done] = await db.select().from(householdMeta).where(eq(householdMeta.key, MERCHANT_PASS_KEY));
  if (done?.value === version) return null;
  const named = await nameWaiting(db, provider);
  await db
    .insert(householdMeta)
    .values({ key: MERCHANT_PASS_KEY, value: version })
    .onConflictDoUpdate({ target: householdMeta.key, set: { value: version } });
  return named;
}
