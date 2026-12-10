import { minDate, monthEnd, monthStart, type IsoDate } from "./dates";
import type { LedgerAccount, LedgerBalance } from "./ledger";

export interface AccountBalanceAt {
  accountId: string;
  balanceCents: number;
  /** The date of the recorded balance used. */
  asOf: IsoDate;
  source: "statement" | "manual";
  /** No balance was recorded in this month; the last known one is carried forward. */
  stale: boolean;
}

export interface NetWorthPoint {
  month: string;
  /** Month end, or today for the current month. */
  date: IsoDate;
  assetsCents: number;
  liabilitiesCents: number;
  netCents: number;
  accounts: AccountBalanceAt[];
  /** Accounts with no recorded balance on or before this date. They are left out, never counted as zero. */
  missing: string[];
}

/** The latest recorded balance on or before `date`. Never interpolated, never invented. */
export function balanceAt(balances: readonly LedgerBalance[], accountId: string, date: IsoDate): LedgerBalance | undefined {
  let best: LedgerBalance | undefined;
  for (const b of balances) {
    if (b.accountId !== accountId || b.asOf > date) continue;
    if (!best || b.asOf > best.asOf) best = b;
  }
  return best;
}

/**
 * Net worth at each month end: assets minus debts, from recorded balances
 * only. Liability balances are amounts owed, stored as positive numbers.
 */
export function computeNetWorth(
  accounts: readonly LedgerAccount[],
  balances: readonly LedgerBalance[],
  months: readonly string[],
  today: IsoDate,
): NetWorthPoint[] {
  return months.map((month) => netWorthOn(accounts, balances, minDate(monthEnd(month), today), month));
}

/**
 * Net worth on one date, labelled with `month`. A balance recorded before that
 * month began is carried forward and marked stale.
 */
export function netWorthOn(accounts: readonly LedgerAccount[], balances: readonly LedgerBalance[], date: IsoDate, month: string = date.slice(0, 7)): NetWorthPoint {
  const point: NetWorthPoint = { month, date, assetsCents: 0, liabilitiesCents: 0, netCents: 0, accounts: [], missing: [] };
  for (const account of accounts) {
    const b = balanceAt(balances, account.id, date);
    if (!b) {
      point.missing.push(account.id);
      continue;
    }
    point.accounts.push({ accountId: account.id, balanceCents: b.balanceCents, asOf: b.asOf, source: b.source, stale: b.asOf < monthStart(month) });
    if (account.class === "asset") point.assetsCents += b.balanceCents;
    else point.liabilitiesCents += b.balanceCents;
  }
  point.netCents = point.assetsCents - point.liabilitiesCents;
  return point;
}
