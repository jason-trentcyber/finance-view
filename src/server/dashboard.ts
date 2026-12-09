import type { DashboardConfig } from "@/config/dashboard";
import { computeCashflow, spendingByCategory } from "@/domain/cashflow";
import { monthKey, monthsBetween, type IsoDate } from "@/domain/dates";
import { summarize, valuationPeriods, type ValuationPeriod } from "@/domain/investments";
import { isInvestmentAccount } from "@/domain/ledger";
import { balanceAt, computeNetWorth } from "@/domain/networth";
import { freshness } from "@/domain/staleness";
import type { Ledger } from "./ledger";
import type { RecurringWithDecision } from "./recurring";

/** Every month the household has data for, oldest first. */
export function dataMonths(ledger: Ledger): string[] {
  // From the first month with transactions, not the opening balances recorded before it.
  const first = ledger.transactions.reduce((min, t) => (t.postedOn < min ? t.postedOn : min), ledger.today);
  return monthsBetween(first, ledger.today);
}

export function selectedMonths(all: readonly string[], range: DashboardConfig["filter"]["range"]): string[] {
  if (!range) return [...all];
  const picked = all.filter((m) => m >= range.from && m <= range.to);
  return picked.length ? picked : [...all];
}

const SHORTLIST = 5;

export function buildDashboard(ledger: Ledger, config: DashboardConfig, recurring: RecurringWithDecision[]) {
  const all = dataMonths(ledger);
  const months = selectedMonths(all, config.filter.range);
  const ids = config.filter.accountIds;
  const accounts = ids ? ledger.accounts.filter((a) => ids.includes(a.id)) : ledger.accounts;
  const accountIds = new Set(accounts.map((a) => a.id));

  // Left out of net worth only: the account keeps its row, its transactions and its place in cashflow.
  const notInNetWorth = new Set(config.filter.notInNetWorth.filter((id) => accountIds.has(id)));
  const netWorth = computeNetWorth(accounts.filter((a) => !notInNetWorth.has(a.id)), ledger.balances, months, ledger.today);
  const cashflow = computeCashflow(ledger.transactions, ledger.accounts, months, ids);
  const categories = spendingByCategory(cashflow);

  const investmentAccounts = accounts.filter((a) => isInvestmentAccount(a.type));
  const investments = investmentAccounts.map((a) => {
    const periods = periodsInMonths(valuationPeriods(a.id, ledger.balances, ledger.transactions), months);
    const latest = balanceAt(ledger.balances, a.id, ledger.today);
    return { account: a, latest, summary: summarize(periods) };
  });

  const accountRows = accounts.map((a) => ({ account: a, latest: balanceAt(ledger.balances, a.id, ledger.today), freshness: freshness(a, ledger.today), inNetWorth: !notInNetWorth.has(a.id) }));

  const active = recurring.filter((r) => r.status === "active" && r.decision !== "dismissed");
  const upcoming = [...active].filter((r) => r.nextExpected).sort((a, b) => (a.nextExpected! < b.nextExpected! ? -1 : 1));
  const monthlyEquivalent = active.reduce((s, r) => s + (r.cadence === "monthly" ? r.lastAmountCents : Math.round(r.lastAmountCents / 12)), 0);

  // The dashboard's short list: the charges that changed price, then the ones due next, at most five, in date order.
  const changed = upcoming.filter((r) => r.priceChange).slice(0, 2);
  const shortlist = [...changed, ...upcoming.filter((r) => !changed.includes(r))]
    .slice(0, SHORTLIST)
    .sort((a, b) => (a.nextExpected! < b.nextExpected! ? -1 : 1));

  return {
    today: ledger.today,
    allMonths: all,
    months,
    accountIds,
    netWorth,
    cashflow,
    categories,
    investments,
    accountRows,
    recurring: { active: active.length, upcoming: shortlist, monthlyEquivalent, priceChanges: active.filter((r) => r.priceChange).length },
  };
}

/** The valuation periods that fall inside the months: from the day before the first month to the end of the last. */
export function periodsInMonths(periods: readonly ValuationPeriod[], months: readonly string[]): ValuationPeriod[] {
  const firstDay = `${months[0]}-01`;
  return periods.filter((p) => p.from >= previousDay(firstDay) && monthKey(p.to) <= months.at(-1)!);
}

function previousDay(d: IsoDate): IsoDate {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

export type DashboardData = ReturnType<typeof buildDashboard>;
