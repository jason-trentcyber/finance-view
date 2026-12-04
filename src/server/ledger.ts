import { asc, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { accounts, annotations, balances, bankTransactions, holdings, householdMeta, securities, transferExclusions, transferLinks } from "@/db/schema";
import type { IsoDate } from "@/domain/dates";
import type { LedgerAccount, LedgerBalance, LedgerHolding, LedgerTransaction } from "@/domain/ledger";

export interface Ledger {
  today: IsoDate;
  accounts: LedgerAccount[];
  transactions: LedgerTransaction[];
  balances: LedgerBalance[];
  holdings: LedgerHolding[];
}

/**
 * The household's "today". A synthetic dataset records its own so that the
 * demo does not go stale as real time passes; `FV_TODAY` overrides it; a real
 * instance uses the real date.
 */
export async function getToday(db: Db): Promise<IsoDate> {
  if (process.env.FV_TODAY && /^\d{4}-\d{2}-\d{2}$/.test(process.env.FV_TODAY)) return process.env.FV_TODAY;
  const [row] = await db.select().from(householdMeta).where(eq(householdMeta.key, "as_of"));
  return row?.value ?? new Date().toISOString().slice(0, 10);
}

export async function loadAccounts(db: Db): Promise<LedgerAccount[]> {
  const rows = await db.select().from(accounts).orderBy(asc(accounts.sortOrder), asc(accounts.id));
  return rows.map((a) => ({
    id: a.id,
    name: a.name,
    institution: a.institution,
    type: a.type,
    class: a.class,
    source: a.source,
    lastUpdatedAt: a.lastUpdatedAt.toISOString(),
  }));
}

const NONE: readonly number[] = Object.freeze([]);

export async function loadTransactions(db: Db): Promise<LedgerTransaction[]> {
  const [rows, links, exclusions] = await Promise.all([
    db
      .select({
        id: bankTransactions.id,
        accountId: bankTransactions.accountId,
        postedOn: bankTransactions.postedOn,
        amountCents: bankTransactions.amountCents,
        originalDescription: bankTransactions.originalDescription,
        readableName: annotations.readableName,
        categoryId: annotations.categoryId,
        status: annotations.status,
      })
      .from(bankTransactions)
      .leftJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
      .orderBy(asc(bankTransactions.postedOn), asc(bankTransactions.id)),
    db.select().from(transferLinks),
    db.select().from(transferExclusions),
  ]);
  const sides = new Map<number, Pick<LedgerTransaction, "transferKind" | "transferWith">>();
  for (const l of links) {
    sides.set(l.outTransactionId, { transferKind: l.kind, transferWith: l.inTransactionId });
    sides.set(l.inTransactionId, { transferKind: l.kind, transferWith: l.outTransactionId });
  }
  // Pairs a person said are not a transfer, by each side, so neither is offered the other again.
  const not = new Map<number, number[]>();
  for (const e of exclusions) {
    not.set(e.outTransactionId, [...(not.get(e.outTransactionId) ?? []), e.inTransactionId]);
    not.set(e.inTransactionId, [...(not.get(e.inTransactionId) ?? []), e.outTransactionId]);
  }
  return rows.map((r) => ({ ...r, ...(sides.get(r.id) ?? { transferKind: null, transferWith: null }), notTransferWith: not.get(r.id)?.sort((a, b) => a - b) ?? NONE }));
}

export async function loadLedger(db: Db): Promise<Ledger> {
  const [today, accts, txs, bals, hold] = await Promise.all([
    getToday(db),
    loadAccounts(db),
    loadTransactions(db),
    db.select({ accountId: balances.accountId, asOf: balances.asOf, balanceCents: balances.balanceCents, source: balances.source }).from(balances),
    db
      .select({
        accountId: holdings.accountId,
        asOf: holdings.asOf,
        symbol: holdings.symbol,
        name: securities.name,
        assetClass: securities.assetClass,
        quantity: holdings.quantity,
        priceCents: holdings.priceCents,
        valueCents: holdings.valueCents,
      })
      .from(holdings)
      .innerJoin(securities, eq(securities.symbol, holdings.symbol)),
  ]);
  return { today, accounts: accts, transactions: txs, balances: bals, holdings: hold };
}
