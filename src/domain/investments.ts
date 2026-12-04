import { getCategory } from "./categories";
import type { IsoDate } from "./dates";
import type { LedgerBalance, LedgerHolding, LedgerTransaction } from "./ledger";

/**
 * The change in an investment account's value between two recorded
 * valuations, split into what the household put in and what the market did.
 *
 *   change in value = contributions + market change
 *
 * Contributions are the money moved into or out of the account from outside
 * in the period (deposits in, withdrawals out). A deposit is a contribution,
 * not a gain. A dividend, an interest payment or a fee posted inside the
 * account is not money the household put in or took out, so it is left out of
 * contributions and stays in the change they do not explain. Purchases inside
 * the account are not transactions here, so they move no value. Nothing here
 * is a return: returns would need time-weighting, which is out of scope
 * (REQUIREMENTS.md section 9).
 */
export interface ValuationPeriod {
  accountId: string;
  /** Exclusive start: the previous valuation date. */
  from: IsoDate;
  /** Inclusive end: this valuation date. */
  to: IsoDate;
  startCents: number;
  endCents: number;
  contributionsCents: number;
  marketChangeCents: number;
  changeCents: number;
}

/**
 * Whether a transaction posted to an investment account is money moved in or
 * out from outside. One named as income (a dividend, interest) or as spending
 * (a fee) arose inside the account. Anything else is a contribution, one that
 * has no category yet included: an unrecognised line is far more often a
 * deposit than a dividend, and it is waiting for review either way.
 */
export function isContribution(tx: Pick<LedgerTransaction, "categoryId">): boolean {
  const kind = getCategory(tx.categoryId)?.kind;
  return kind !== "income" && kind !== "spending";
}

export function valuationPeriods(
  accountId: string,
  balances: readonly LedgerBalance[],
  transactions: readonly Pick<LedgerTransaction, "accountId" | "postedOn" | "amountCents" | "categoryId">[],
): ValuationPeriod[] {
  const vals = balances.filter((b) => b.accountId === accountId).sort((a, b) => (a.asOf < b.asOf ? -1 : 1));
  const txs = transactions.filter((t) => t.accountId === accountId && isContribution(t));
  const out: ValuationPeriod[] = [];
  for (let i = 1; i < vals.length; i++) {
    const prev = vals[i - 1]!;
    const cur = vals[i]!;
    const contributionsCents = txs.filter((t) => t.postedOn > prev.asOf && t.postedOn <= cur.asOf).reduce((s, t) => s + t.amountCents, 0);
    const changeCents = cur.balanceCents - prev.balanceCents;
    out.push({
      accountId,
      from: prev.asOf,
      to: cur.asOf,
      startCents: prev.balanceCents,
      endCents: cur.balanceCents,
      contributionsCents,
      marketChangeCents: changeCents - contributionsCents,
      changeCents,
    });
  }
  return out;
}

export interface ChangeSummary {
  contributionsCents: number;
  marketChangeCents: number;
  changeCents: number;
  periods: number;
}

export function summarize(periods: readonly ValuationPeriod[]): ChangeSummary {
  return periods.reduce<ChangeSummary>(
    (s, p) => ({
      contributionsCents: s.contributionsCents + p.contributionsCents,
      marketChangeCents: s.marketChangeCents + p.marketChangeCents,
      changeCents: s.changeCents + p.changeCents,
      periods: s.periods + 1,
    }),
    { contributionsCents: 0, marketChangeCents: 0, changeCents: 0, periods: 0 },
  );
}

/** The most recent holdings snapshot for each account. */
export function latestHoldings(holdings: readonly LedgerHolding[]): LedgerHolding[] {
  const latest = new Map<string, IsoDate>();
  for (const h of holdings) if (!latest.has(h.accountId) || h.asOf > latest.get(h.accountId)!) latest.set(h.accountId, h.asOf);
  return holdings.filter((h) => h.asOf === latest.get(h.accountId));
}

export function allocation(holdings: readonly LedgerHolding[]): { assetClass: string; valueCents: number; share: number }[] {
  const totals = new Map<string, number>();
  for (const h of holdings) totals.set(h.assetClass, (totals.get(h.assetClass) ?? 0) + h.valueCents);
  const total = [...totals.values()].reduce((a, b) => a + b, 0);
  return [...totals.entries()]
    .map(([assetClass, valueCents]) => ({ assetClass, valueCents, share: total ? valueCents / total : 0 }))
    .sort((a, b) => b.valueCents - a.valueCents);
}

export interface AccountValue {
  accountId: string;
  valueCents: number;
  /** The date of the figure, or null when the account has neither holdings nor a balance. */
  asOf: IsoDate | null;
  from: "holdings" | "balance" | "none";
}

/**
 * What each account is worth now: its latest holdings where it has any,
 * otherwise its latest balance. Not every source sends holdings, and an
 * account without them still has a value.
 */
export function accountValues(accountIds: readonly string[], holdings: readonly LedgerHolding[], balances: readonly LedgerBalance[]): AccountValue[] {
  const latest = latestHoldings(holdings);
  return accountIds.map((accountId) => {
    const held = latest.filter((h) => h.accountId === accountId);
    if (held.length) return { accountId, valueCents: held.reduce((s, h) => s + h.valueCents, 0), asOf: held[0]!.asOf, from: "holdings" as const };
    const balance = balances.filter((b) => b.accountId === accountId).reduce<LedgerBalance | undefined>((a, b) => (!a || b.asOf > a.asOf ? b : a), undefined);
    if (balance) return { accountId, valueCents: balance.balanceCents, asOf: balance.asOf, from: "balance" as const };
    return { accountId, valueCents: 0, asOf: null, from: "none" as const };
  });
}

export const ASSET_CLASS_LABELS: Record<string, string> = {
  us_equity: "US stocks",
  intl_equity: "International stocks",
  bonds: "Bonds",
  cash: "Cash",
  target_date: "Target-date fund",
};
