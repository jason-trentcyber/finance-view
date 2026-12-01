import { Amount, DetailLink, FreshnessNote, Section, Stat } from "@/components/bits";
import { CashflowChart, NetWorthChart } from "@/components/charts";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatDayMonth, formatMonth } from "@/domain/dates";
import { money } from "@/lib/format";
import type { DashboardData } from "@/server/dashboard";
import { CategoryBars } from "./detail";

/*
 * The dashboard's widgets: each answers its question at a glance and links to the
 * page with the full detail. On a screen with room for it (the `fit` variant) a
 * widget fills its grid cell, and a chart takes the height the widget has left.
 */

const FILL = "fit:flex fit:h-full fit:flex-col";

/** How many spending categories the dashboard shows; the rest are on /cashflow. */
export const TOP_CATEGORIES = 5;

export function NetWorthWidget({ d }: { d: DashboardData }) {
  const latest = d.netWorth.at(-1);
  if (!latest) return null;
  const carried = latest.accounts.filter((a) => a.stale).length;
  return (
    <Section title="Net worth" aside={<DetailLink href="/accounts">Accounts</DetailLink>} className={FILL} data-testid="widget-net-worth">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="text-2xl font-medium text-navy tabular-nums" data-testid="net-worth-value">
          {money(latest.netCents, { whole: true })}
        </span>
        <span className="text-sm text-muted-foreground">
          at {formatDate(latest.date)} · assets {money(latest.assetsCents, { whole: true })} · debts {money(latest.liabilitiesCents, { whole: true })}
        </span>
      </div>
      <NetWorthChart data={d.netWorth.map((p) => ({ label: formatMonth(p.month), net: p.netCents / 100 }))} fill />
      {carried ? (
        <p className="mt-1 text-sm text-muted-foreground" data-testid="carried-forward-count">
          {carried === 1 ? "1 balance" : `${carried} balances`} carried forward from an earlier date
        </p>
      ) : null}
    </Section>
  );
}

export function CashflowWidget({ d }: { d: DashboardData }) {
  if (!d.cashflow.length) return null;
  const total = d.cashflow.reduce((s, m) => ({ i: s.i + m.incomeCents, s: s.s + m.spendingCents, d: s.d + m.debtPaymentsCents }), { i: 0, s: 0, d: 0 });
  return (
    <Section title="Monthly cashflow" aside={<DetailLink href="/cashflow">Cashflow</DetailLink>} className={FILL} data-testid="widget-cashflow">
      <div className="mb-1 grid grid-cols-3 gap-3">
        <Stat label="Income" value={money(total.i, { whole: true })} testId="cashflow-income" />
        <Stat label="Spending" value={money(total.s, { whole: true })} testId="cashflow-spending" />
        <Stat label="Loan payments" value={money(total.d, { whole: true })} testId="cashflow-loans" />
      </div>
      <p className="mb-1 text-sm text-muted-foreground">
        {formatMonth(d.months[0]!)} to {formatMonth(d.months.at(-1)!)} · money out <span data-testid="money-out">{money(total.s + total.d, { whole: true })}</span>
      </p>
      <CashflowChart data={d.cashflow.map((m) => ({ label: formatMonth(m.month), income: m.incomeCents / 100, spending: m.spendingCents / 100, loans: m.debtPaymentsCents / 100 }))} fill />
    </Section>
  );
}

export function SpendingWidget({ d }: { d: DashboardData }) {
  const max = Math.max(1, ...d.categories.map((c) => c.cents));
  const total = d.categories.reduce((s, c) => s + c.cents, 0);
  const rest = d.categories.length - TOP_CATEGORIES;
  return (
    <Section title="Spending by category" aside={<DetailLink href="/cashflow#categories">All categories</DetailLink>} className={FILL} data-testid="widget-spending">
      <CategoryBars categories={d.categories.slice(0, TOP_CATEGORIES)} max={max} total={total} />
      <p className="mt-2 text-sm text-muted-foreground">
        {d.months.length} months{rest > 0 ? ` · ${rest} more ${rest === 1 ? "category" : "categories"}` : ""}
      </p>
    </Section>
  );
}

export function RecurringWidget({ d }: { d: DashboardData }) {
  return (
    <Section title="Recurring charges" aside={<DetailLink href="/recurring">All charges</DetailLink>} className={FILL} data-testid="widget-recurring">
      <p className="text-sm text-muted-foreground">
        {d.recurring.active} active · about {money(d.recurring.monthlyEquivalent, { whole: true })} a month · {d.recurring.priceChanges} price {d.recurring.priceChanges === 1 ? "change" : "changes"}
      </p>
      <ul className="divide-y divide-border/60">
        {d.recurring.upcoming.map((r) => (
          <li key={r.key} className="py-1.5 fit:py-1" data-testid="recurring-shortlist-item">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate">{r.name}</span>
              <Amount cents={r.lastAmountCents} className="shrink-0" />
            </div>
            <div className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
              {/* No year: the next charge is weeks away. A year here left the price-change badge 13 px from wrapping onto its own line at 1440 px (#14). */}
              <span>
                next <time dateTime={r.nextExpected!}>{formatDayMonth(r.nextExpected!)}</time>
              </span>
              {r.priceChange ? (
                <Badge variant="outline" className="border-status-warning/40 bg-status-warning-bg text-sm text-status-warning" data-testid="price-change">
                  price changed {money(r.priceChange.fromCents)} → {money(r.priceChange.toCents)}
                </Badge>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function InvestmentsWidget({ d }: { d: DashboardData }) {
  const value = d.investments.reduce((s, i) => s + (i.latest?.balanceCents ?? 0), 0);
  const sum = d.investments.reduce((s, i) => ({ c: s.c + i.summary.contributionsCents, m: s.m + i.summary.marketChangeCents, v: s.v + i.summary.changeCents }), { c: 0, m: 0, v: 0 });
  return (
    <Section title="Investments" aside={<DetailLink href="/investments">Holdings</DetailLink>} className={FILL} data-testid="widget-investments">
      <div className="grid grid-cols-2 gap-3">
        <Stat label="Value" value={money(value, { whole: true })} />
        <Stat label="Change in value" value={money(sum.v, { whole: true, signed: true })} />
        <Stat label="Contributions" value={money(sum.c, { whole: true, signed: true })} />
        <Stat label="Market change" value={money(sum.m, { whole: true, signed: true })} />
      </div>
      <p className="mt-2 text-sm text-muted-foreground">Change in value is contributions plus market change. A deposit is a contribution, not a gain.</p>
    </Section>
  );
}

/** The accounts that need attention: the stale ones. Every account is on /accounts. */
export function AccountsWidget({ d }: { d: DashboardData }) {
  const stale = d.accountRows.filter((r) => r.freshness.stale);
  const current = d.accountRows.length - stale.length;
  return (
    <Section title="Accounts" aside={<DetailLink href="/accounts">All accounts</DetailLink>} className={FILL} data-testid="widget-accounts">
      <p className="text-sm text-muted-foreground" data-testid="accounts-summary">
        {current} of {d.accountRows.length} accounts up to date{stale.length ? `; ${stale.length} not updated within their limit` : ""}.
      </p>
      <ul className="divide-y divide-border/60">
        {stale.map(({ account, latest, freshness }) => (
          <li key={account.id} className="flex items-start justify-between gap-3 py-1.5" data-testid={`account-${account.id}`}>
            <div className="min-w-0">
              <div className="truncate">{account.name}</div>
              <FreshnessNote account={account} freshness={freshness} />
            </div>
            {latest ? <Amount cents={account.class === "liability" ? -latest.balanceCents : latest.balanceCents} className="shrink-0" /> : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}
