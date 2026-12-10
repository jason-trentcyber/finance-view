import { getCategory, UNCATEGORIZED } from "./categories";
import { monthKey } from "./dates";
import { isCashAccount, type LedgerAccount, type LedgerTransaction } from "./ledger";

export type CashflowTreatment =
  | { kind: "excluded"; reason: "transfer" | "not-cash-account" }
  | { kind: "income"; categoryId: string; cents: number }
  | { kind: "spending"; categoryId: string; cents: number }
  | { kind: "debt"; categoryId: string; cents: number };

/**
 * How one transaction counts in cashflow. `cents` is what it adds to that
 * figure, so a refund is negative spending.
 *
 * 1. A move between the household's own accounts (a linked transfer, a card
 *    payment or an investment contribution) is neither income nor spending.
 *    A card purchase counts once, on the card; the bank debit that pays the
 *    card does not count again.
 * 2. Money into a spending category is a refund: it reduces spending in that
 *    category and is never income.
 * 3. Loan and mortgage payments are their own line, not spending.
 * 4. An unnamed transaction: money out is uncategorized spending; money into a
 *    card is a refund; money into a bank account is uncategorized income.
 */
export function treat(tx: LedgerTransaction, account: Pick<LedgerAccount, "type">): CashflowTreatment {
  if (!isCashAccount(account.type)) return { kind: "excluded", reason: "not-cash-account" };
  if (tx.transferKind) return { kind: "excluded", reason: "transfer" };
  const category = getCategory(tx.categoryId);
  if (!category) {
    if (tx.amountCents < 0 || account.type === "credit_card") return { kind: "spending", categoryId: UNCATEGORIZED.id, cents: -tx.amountCents };
    return { kind: "income", categoryId: UNCATEGORIZED.id, cents: tx.amountCents };
  }
  switch (category.kind) {
    case "transfer":
      return { kind: "excluded", reason: "transfer" };
    case "income":
      return { kind: "income", categoryId: category.id, cents: tx.amountCents };
    case "spending":
      return { kind: "spending", categoryId: category.id, cents: -tx.amountCents };
    case "debt":
      return { kind: "debt", categoryId: category.id, cents: -tx.amountCents };
  }
}

export interface CashflowMonth {
  month: string;
  incomeCents: number;
  spendingCents: number;
  debtPaymentsCents: number;
  /** income - spending - debt payments */
  netCents: number;
  spendingByCategory: Record<string, number>;
  incomeByCategory: Record<string, number>;
}

export function emptyMonth(month: string): CashflowMonth {
  return { month, incomeCents: 0, spendingCents: 0, debtPaymentsCents: 0, netCents: 0, spendingByCategory: {}, incomeByCategory: {} };
}

/**
 * Income, spending and debt payments per month. `accountIds` limits which
 * accounts are counted; a transfer stays excluded even when its other side is
 * filtered out, because it is still the household's own money.
 */
export function computeCashflow(
  transactions: readonly LedgerTransaction[],
  accounts: readonly LedgerAccount[],
  months: readonly string[],
  accountIds?: readonly string[] | null,
): CashflowMonth[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const allowed = accountIds ? new Set(accountIds) : null;
  const out = new Map(months.map((m) => [m, emptyMonth(m)]));
  for (const tx of transactions) {
    const month = out.get(monthKey(tx.postedOn));
    const account = byId.get(tx.accountId);
    if (!month || !account || (allowed && !allowed.has(tx.accountId))) continue;
    const t = treat(tx, account);
    if (t.kind === "income") {
      month.incomeCents += t.cents;
      month.incomeByCategory[t.categoryId] = (month.incomeByCategory[t.categoryId] ?? 0) + t.cents;
    } else if (t.kind === "spending") {
      month.spendingCents += t.cents;
      month.spendingByCategory[t.categoryId] = (month.spendingByCategory[t.categoryId] ?? 0) + t.cents;
    } else if (t.kind === "debt") {
      month.debtPaymentsCents += t.cents;
    }
  }
  for (const m of out.values()) m.netCents = m.incomeCents - m.spendingCents - m.debtPaymentsCents;
  return months.map((m) => out.get(m)!);
}

/**
 * How much of the months' income and spending has no category yet. Until a
 * person or a rule says what such a transaction is, it counts as income or
 * spending by its direction alone, so an unmatched move between the
 * household's own accounts can sit in both.
 */
export function uncategorizedTotals(months: readonly CashflowMonth[]): { incomeCents: number; spendingCents: number } {
  let incomeCents = 0;
  let spendingCents = 0;
  for (const m of months) {
    incomeCents += m.incomeByCategory[UNCATEGORIZED.id] ?? 0;
    spendingCents += m.spendingByCategory[UNCATEGORIZED.id] ?? 0;
  }
  return { incomeCents, spendingCents };
}

/** Spending per category summed over months, largest first. */
export function spendingByCategory(months: readonly CashflowMonth[]): { categoryId: string; cents: number }[] {
  const totals: Record<string, number> = {};
  for (const m of months) for (const [c, v] of Object.entries(m.spendingByCategory)) totals[c] = (totals[c] ?? 0) + v;
  return Object.entries(totals)
    .map(([categoryId, cents]) => ({ categoryId, cents }))
    .filter((x) => x.cents !== 0)
    .sort((a, b) => b.cents - a.cents);
}

export interface MovedBetweenOwnAccounts {
  transfersCents: number;
  cardPaymentsCents: number;
  contributionsCents: number;
}

/**
 * Money that left a cash account for another of the household's own accounts
 * in each month: the transactions `treat` leaves out of cashflow as transfers,
 * counted once, on the side where the money went out. Reported beside income
 * and spending so a person can see it was not counted as either.
 */
export function movedBetweenOwnAccounts(
  transactions: readonly LedgerTransaction[],
  accounts: readonly LedgerAccount[],
  months: readonly string[],
  accountIds?: readonly string[] | null,
): Map<string, MovedBetweenOwnAccounts> {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const allowed = accountIds ? new Set(accountIds) : null;
  const out = new Map<string, MovedBetweenOwnAccounts>(months.map((m) => [m, { transfersCents: 0, cardPaymentsCents: 0, contributionsCents: 0 }]));
  for (const tx of transactions) {
    const month = out.get(monthKey(tx.postedOn));
    const account = byId.get(tx.accountId);
    if (!month || !account || tx.amountCents >= 0 || (allowed && !allowed.has(tx.accountId))) continue;
    const t = treat(tx, account);
    if (t.kind !== "excluded" || t.reason !== "transfer") continue;
    const kind = tx.transferKind ?? (tx.categoryId === "card-payment" ? "card_payment" : tx.categoryId === "investment-contribution" ? "contribution" : "transfer");
    if (kind === "card_payment") month.cardPaymentsCents -= tx.amountCents;
    else if (kind === "contribution") month.contributionsCents -= tx.amountCents;
    else month.transfersCents -= tx.amountCents;
  }
  return out;
}
