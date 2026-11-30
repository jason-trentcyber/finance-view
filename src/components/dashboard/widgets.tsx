import Link from "next/link";
import { Amount, FreshnessNote, Section, Stat } from "@/components/bits";
import { CashflowChart, NetWorthChart } from "@/components/charts";
import { Badge } from "@/components/ui/badge";
import { categoryName } from "@/domain/categories";
import { formatDate, formatMonth } from "@/domain/dates";
import { money, percent } from "@/lib/format";
import type { DashboardData } from "@/server/dashboard";

function NumbersTable({ summary, head, rows }: { summary: string; head: string[]; rows: (string | React.ReactNode)[][] }) {
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{summary}</summary>
      <table className="mt-2 w-full table-fixed text-xs">
        <thead>
          <tr className="text-left text-muted-foreground">
            {head.map((h, i) => (
              <th key={h} className={i === 0 ? "py-1 font-normal" : "py-1 text-right font-normal"}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-border/60">
              {r.map((c, j) => (
                <td key={j} className={j === 0 ? "truncate py-1" : "py-1 text-right tabular-nums"}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export function NetWorthWidget({ d }: { d: DashboardData }) {
  const latest = d.netWorth.at(-1);
  if (!latest) return null;
  const nameOf = (id: string) => d.accountRows.find((r) => r.account.id === id)?.account.name ?? id;
  const carried = latest.accounts.filter((a) => a.stale);
  return (
    <Section title="Net worth" aside={`at ${formatDate(latest.date)}`} data-testid="widget-net-worth">
      <div className="mb-3 grid grid-cols-3 gap-3">
        <Stat label="Net worth" value={money(latest.netCents, { whole: true })} />
        <Stat label="Assets" value={money(latest.assetsCents, { whole: true })} />
        <Stat label="Debts" value={money(latest.liabilitiesCents, { whole: true })} />
      </div>
      <NetWorthChart data={d.netWorth.map((p) => ({ label: formatMonth(p.month), net: p.netCents / 100 }))} />
      {carried.length ? (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="carried-forward">
          Last known balance carried forward, not updated this month:{" "}
          {carried.map((a, i) => (
            <span key={a.accountId}>
              {i ? ", " : ""}
              {nameOf(a.accountId)} (as of {formatDate(a.asOf)}
              {a.source === "manual" ? ", manual" : ""})
            </span>
          ))}
          .
        </p>
      ) : null}
      {latest.missing.length ? <p className="mt-1 text-xs text-muted-foreground">No balance yet, left out: {latest.missing.map(nameOf).join(", ")}.</p> : null}
      <NumbersTable
        summary="Show the numbers"
        head={["Month end", "Assets", "Debts", "Net worth"]}
        rows={d.netWorth.map((p) => [
          `${formatMonth(p.month)}${p.accounts.some((a) => a.stale) ? ` · ${p.accounts.filter((a) => a.stale).length} carried forward` : ""}`,
          money(p.assetsCents, { whole: true }),
          money(p.liabilitiesCents, { whole: true }),
          money(p.netCents, { whole: true }),
        ])}
      />
    </Section>
  );
}

export function CashflowWidget({ d }: { d: DashboardData }) {
  const last = d.cashflow.at(-1);
  if (!last) return null;
  const total = d.cashflow.reduce((s, m) => ({ i: s.i + m.incomeCents, s: s.s + m.spendingCents, d: s.d + m.debtPaymentsCents }), { i: 0, s: 0, d: 0 });
  return (
    <Section title="Monthly cashflow" aside={`${formatMonth(d.months[0]!)} to ${formatMonth(d.months.at(-1)!)}`} data-testid="widget-cashflow">
      <div className="mb-3 grid grid-cols-2 gap-3">
        <Stat label="Income" value={money(total.i, { whole: true })} />
        <Stat
          label="Money out"
          value={<span data-testid="money-out">{money(total.s + total.d, { whole: true })}</span>}
          note={`Spending ${money(total.s, { whole: true })} · loan payments ${money(total.d, { whole: true })}`}
        />
      </div>
      <CashflowChart data={d.cashflow.map((m) => ({ label: formatMonth(m.month), income: m.incomeCents / 100, spending: m.spendingCents / 100, loans: m.debtPaymentsCents / 100 }))} />
      <p className="mt-2 text-xs text-muted-foreground">
        Money out is spending plus loan and mortgage payments, stacked in that order. Loan payments are kept apart from spending because part of each one pays down a debt. Transfers between your own accounts, card payments and investment contributions are neither income nor money out. Refunds reduce spending.
      </p>
      <NumbersTable
        summary="Show the numbers"
        head={["Month", "Income", "Spending", "Loans", "Money out"]}
        rows={d.cashflow.map((m) => [
          formatMonth(m.month),
          money(m.incomeCents, { whole: true }),
          money(m.spendingCents, { whole: true }),
          money(m.debtPaymentsCents, { whole: true }),
          money(m.spendingCents + m.debtPaymentsCents, { whole: true }),
        ])}
      />
    </Section>
  );
}

export function SpendingWidget({ d }: { d: DashboardData }) {
  const max = Math.max(1, ...d.categories.map((c) => c.cents));
  const total = d.categories.reduce((s, c) => s + c.cents, 0);
  return (
    <Section title="Spending by category" aside={`${d.months.length} months`} data-testid="widget-spending">
      <ul className="space-y-2">
        {d.categories.map((c) => (
          <li key={c.categoryId} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-sm">
            <span className="truncate">{categoryName(c.categoryId)}</span>
            <span className="h-2 rounded-r-[4px] bg-chart-1" style={{ width: `${Math.max(0, (c.cents / max) * 100)}%` }} aria-hidden />
            <span className="text-right tabular-nums">
              {money(c.cents, { whole: true })} <span className="text-xs text-muted-foreground">{percent(total ? c.cents / total : 0)}</span>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function RecurringWidget({ d }: { d: DashboardData }) {
  return (
    <Section title="Recurring charges" aside={<Link href="/recurring" className="underline-offset-4 hover:underline">See all</Link>} data-testid="widget-recurring">
      <div className="mb-3 grid grid-cols-3 gap-3">
        <Stat label="Active" value={d.recurring.active} />
        <Stat label="About per month" value={money(d.recurring.monthlyEquivalent, { whole: true })} />
        <Stat label="Price changes" value={d.recurring.priceChanges} />
      </div>
      <ul className="divide-y divide-border/60 text-sm">
        {d.recurring.upcoming.map((r) => (
          <li key={r.key} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0 truncate">
              {r.name}
              {r.priceChange ? (
                <Badge variant="outline" className="ml-2">
                  price changed
                </Badge>
              ) : null}
            </span>
            <span className="shrink-0 text-right text-xs text-muted-foreground">
              <Amount cents={r.lastAmountCents} className="text-sm text-foreground" /> · next {formatDate(r.nextExpected!)}
            </span>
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
    <Section title="Investments" aside={<Link href="/investments" className="underline-offset-4 hover:underline">Details</Link>} data-testid="widget-investments">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Value" value={money(value, { whole: true })} />
        <Stat label="Contributions" value={money(sum.c, { whole: true, signed: true })} />
        <Stat label="Market change" value={money(sum.m, { whole: true, signed: true })} />
        <Stat label="Change in value" value={money(sum.v, { whole: true, signed: true })} />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Change in value is contributions plus market change, over the valuations in the selected months. A deposit is a contribution, not a gain.</p>
    </Section>
  );
}

export function AccountsWidget({ d }: { d: DashboardData }) {
  return (
    <Section title="Accounts" data-testid="widget-accounts">
      <ul className="divide-y divide-border/60">
        {d.accountRows.map(({ account, latest, freshness }) => (
          <li key={account.id} className="flex items-start justify-between gap-3 py-2" data-testid={`account-${account.id}`}>
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{account.name}</div>
              {account.source === "synced" ? <div className="truncate text-xs text-muted-foreground">{account.institution}</div> : null}
              <FreshnessNote account={account} freshness={freshness} />
            </div>
            <div className="shrink-0 text-right">
              {latest ? <Amount cents={account.class === "liability" ? -latest.balanceCents : latest.balanceCents} className="text-sm" /> : <span className="text-sm text-muted-foreground">No balance</span>}
              {latest ? <div className="text-xs text-muted-foreground">as of {formatDate(latest.asOf)}</div> : null}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
