import { uncategorizedTotals } from "@/domain/cashflow";
import { Amount, FreshnessNote, Section, Stat } from "@/components/bits";
import { CashflowChart, NetWorthChart } from "@/components/charts";
import { categoryName } from "@/domain/categories";
import { formatDate, formatMonth } from "@/domain/dates";
import { money, percent } from "@/lib/format";
import type { DashboardData } from "@/server/dashboard";

/*
 * The full detail behind the dashboard's widgets. Everything the dashboard showed
 * before it was made to fit one screen lives here, on the page each widget links to.
 */

function NumbersTable({ summary, head, rows, testId }: { summary: string; head: string[]; rows: (string | React.ReactNode)[][]; testId?: string }) {
  return (
    <details className="mt-3 text-sm" data-testid={testId}>
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{summary}</summary>
      <table className="mt-2 w-full table-fixed text-sm">
        <thead>
          <tr className="text-left text-muted-foreground">
            {head.map((h, i) => (
              <th key={h} className={i === 0 ? "w-2/5 py-1 font-normal" : "py-1 text-right font-normal"}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-border/60">
              {r.map((c, j) => (
                <td key={j} className={j === 0 ? "py-1" : "py-1 text-right tabular-nums"}>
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

export function NetWorthDetail({ d }: { d: DashboardData }) {
  const latest = d.netWorth.at(-1);
  if (!latest) return null;
  const nameOf = (id: string) => d.accountRows.find((r) => r.account.id === id)?.account.name ?? id;
  const carried = latest.accounts.filter((a) => a.stale);
  return (
    <Section title="Net worth" aside={`at ${formatDate(latest.date)}`} data-testid="net-worth-detail">
      <div className="mb-3 grid grid-cols-3 gap-3">
        <Stat label="Net worth" value={money(latest.netCents, { whole: true })} />
        <Stat label="Assets" value={money(latest.assetsCents, { whole: true })} />
        <Stat label="Debts" value={money(latest.liabilitiesCents, { whole: true })} />
      </div>
      <NetWorthChart data={d.netWorth.map((p) => ({ label: formatMonth(p.month), net: p.netCents / 100 }))} className="h-72" />
      {carried.length ? (
        <p className="mt-2 text-sm text-muted-foreground" data-testid="carried-forward">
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
      {latest.missing.length ? <p className="mt-1 text-sm text-muted-foreground">No balance yet, left out: {latest.missing.map(nameOf).join(", ")}.</p> : null}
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

export function AccountsDetail({ d }: { d: DashboardData }) {
  return (
    <Section title="Accounts" aside={`${d.accountRows.length}`} data-testid="accounts-list">
      <ul className="divide-y divide-border/60">
        {d.accountRows.map(({ account, latest, freshness, inNetWorth }) => (
          <li key={account.id} className="flex items-start justify-between gap-3 py-2" data-testid={`account-${account.id}`}>
            <div className="min-w-0">
              <div className="truncate font-medium">{account.name}</div>
              {account.source === "synced" ? <div className="truncate text-sm text-muted-foreground">{account.institution}</div> : null}
              <FreshnessNote account={account} freshness={freshness} />
              {inNetWorth ? null : (
                <div className="text-sm text-muted-foreground" data-testid="not-in-net-worth">
                  Not counted in net worth
                </div>
              )}
            </div>
            <div className="shrink-0 text-right">
              {latest ? <Amount cents={account.class === "liability" ? -latest.balanceCents : latest.balanceCents} /> : <span className="text-sm text-muted-foreground">No balance</span>}
              {latest ? <div className="text-sm text-muted-foreground">as of {formatDate(latest.asOf)}</div> : null}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function CashflowDetail({ d }: { d: DashboardData }) {
  if (!d.cashflow.length) return null;
  const total = d.cashflow.reduce((s, m) => ({ i: s.i + m.incomeCents, s: s.s + m.spendingCents, d: s.d + m.debtPaymentsCents }), { i: 0, s: 0, d: 0 });
  const unsorted = uncategorizedTotals(d.cashflow);
  // The figures above the chart are totals over every month shown, not one month's.
  const span = d.cashflow.length === 1 ? "this month" : `total over ${d.cashflow.length} months`;
  return (
    <Section title="Monthly cashflow" aside={`${formatMonth(d.months[0]!)} to ${formatMonth(d.months.at(-1)!)}`} data-testid="cashflow-detail">
      <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Income" value={money(total.i, { whole: true })} note={span} />
        <Stat label="Spending" value={money(total.s, { whole: true })} note={span} />
        <Stat label="Loan payments" value={money(total.d, { whole: true })} />
        <Stat label="Money out" value={money(total.s + total.d, { whole: true })} note="spending plus loan payments" />
      </div>
      {unsorted.incomeCents !== 0 || unsorted.spendingCents !== 0 ? (
        <p className="mb-3 max-w-prose text-sm text-status-warning" data-testid="cashflow-uncategorized">
          {money(unsorted.incomeCents, { whole: true })} of the income and {money(unsorted.spendingCents, { whole: true })} of the spending has no category yet, so these totals are not reliable. An uncategorised transaction counts
          as income or spending by its direction alone: a move between your own accounts that was not matched as a transfer shows up in both. Give those the Transfer category and they drop out.
        </p>
      ) : null}
      <CashflowChart data={d.cashflow.map((m) => ({ label: formatMonth(m.month), income: m.incomeCents / 100, spending: m.spendingCents / 100, loans: m.debtPaymentsCents / 100 }))} className="h-72" />
      <p className="mt-2 max-w-prose text-sm text-muted-foreground">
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

export function CategoriesDetail({ d }: { d: DashboardData }) {
  const max = Math.max(1, ...d.categories.map((c) => c.cents));
  const total = d.categories.reduce((s, c) => s + c.cents, 0);
  return (
    <Section title="Spending by category" aside={`${d.categories.length} categories · ${d.months.length} months`} id="categories" data-testid="categories-detail">
      <CategoryBars categories={d.categories} max={max} total={total} />
    </Section>
  );
}

export function CategoryBars({ categories, max, total }: { categories: DashboardData["categories"]; max: number; total: number }) {
  return (
    <ul className="space-y-2">
      {categories.map((c) => (
        <li key={c.categoryId} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-sm" data-testid="category-row">
          <span className="truncate">{categoryName(c.categoryId)}</span>
          <span className="h-2 rounded-r-[4px] bg-chart-1" style={{ width: `${Math.max(0, (c.cents / max) * 100)}%` }} aria-hidden data-series-mark />
          <span className="text-right tabular-nums">
            {money(c.cents, { whole: true })} <span className="text-muted-foreground">{percent(total ? c.cents / total : 0)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
