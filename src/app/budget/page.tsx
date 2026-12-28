import Link from "next/link";
import { PageHeader, Section, Stat } from "@/components/bits";
import { BudgetEditor } from "@/components/budget-editor";
import { Badge } from "@/components/ui/badge";
import type { BudgetLine } from "@/domain/budget";
import { daysBetween, formatMonth, monthEnd, monthKey } from "@/domain/dates";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import { currentBudget } from "@/server/budgets";
import { getHousehold } from "@/server/household";

function Row({ l, mayChange }: { l: BudgetLine; mayChange: boolean }) {
  const share = l.budgetCents ? Math.min(Math.max(l.spentCents / l.budgetCents, 0), 1) : 0;
  return (
    <li className="py-4" data-testid="budget-row" data-category={l.categoryId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="font-medium">{l.name}</span>
        {l.budgetCents === null ? (
          <span className="text-sm text-muted-foreground" data-testid="budget-status">
            No budget · {money(l.spentCents)} spent
          </span>
        ) : (
          <span className="flex flex-wrap items-baseline gap-x-2 text-sm" data-testid="budget-status">
            <span className="tabular-nums text-muted-foreground">
              {money(l.spentCents)} of {money(l.budgetCents)}
            </span>
            {l.over ? (
              <Badge variant="outline" className="border-status-warning/40 bg-status-warning-bg text-sm text-status-warning tabular-nums" data-testid="budget-over">
                Over by {money(-l.leftCents!)}
              </Badge>
            ) : (
              <span className="font-medium text-navy tabular-nums" data-testid="budget-left">
                {money(l.leftCents!)} left
              </span>
            )}
          </span>
        )}
      </div>
      {l.budgetCents !== null ? (
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${Math.round((l.spentCents / l.budgetCents) * 100)}% of the ${l.name} budget spent`}>
          <div className={cn("h-full rounded-full", l.over ? "bg-status-warning" : "bg-navy")} style={{ width: `${share * 100}%` }} />
        </div>
      ) : null}
      {mayChange ? (
        <div className="mt-3">
          <BudgetEditor key={`${l.categoryId}:${l.budgetCents}`} categoryId={l.categoryId} name={l.name} budgetCents={l.budgetCents} suggestedCents={l.suggestedCents} />
        </div>
      ) : null}
    </li>
  );
}

/** The current month against the household's budgets (#87). Every account counts; the dashboard's filter is not applied. */
export default async function BudgetPage() {
  const household = await getHousehold();
  const [ledger, amounts] = await Promise.all([household.ledger(), household.budgets()]);
  const b = currentBudget(ledger, amounts);
  const daysLeft = daysBetween(ledger.today, monthEnd(monthKey(ledger.today)));
  const left = b.budgetedCents - b.spentOfBudgetedCents;
  const set = b.lines.filter((l) => l.budgetCents !== null);
  const unset = b.lines.filter((l) => l.budgetCents === null);
  return (
    <>
      <PageHeader title="Budget">
        <span className="text-sm text-muted-foreground" data-testid="budget-month">
          {formatMonth(b.month)} · {daysLeft === 0 ? "last day" : `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`} · all accounts
        </span>
      </PageHeader>
      <div className="mb-8 grid grid-cols-2 gap-x-8 gap-y-4 md:grid-cols-4">
        <Stat label="Budgeted" value={money(b.budgetedCents)} testId="budget-total" />
        <Stat label="Spent of that" value={money(b.spentOfBudgetedCents)} testId="budget-spent" />
        <Stat label={left < 0 ? "Over" : "Left"} value={money(Math.abs(left))} testId="budget-left-total" />
        <Stat
          label="Not in any budget"
          value={money(b.unbudgetedCents + b.uncategorizedCents)}
          note={
            b.uncategorizedCents > 0 ? (
              <>
                {money(b.uncategorizedCents)} has no category yet.{" "}
                <Link href="/review" className="underline decoration-border underline-offset-4 hover:decoration-foreground">
                  Review
                </Link>
              </>
            ) : undefined
          }
          testId="budget-outside"
        />
      </div>
      <p className="mb-6 max-w-prose text-sm text-muted-foreground">
        Spending is counted once, on the card or account it was made from. Paying a card and moving money between your own accounts are not spending, and a refund comes off its category. The average is taken over the last twelve complete months.
      </p>
      <Section title="Budgeted" aside={`${set.length}`}>
        {set.length ? <ul className="divide-y divide-border/60">{set.map((l) => <Row key={l.categoryId} l={l} mayChange={household.mayChange} />)}</ul> : <p className="text-sm text-muted-foreground">No category has an amount yet.{household.mayChange ? " Set one below." : ""}</p>}
      </Section>
      {unset.length ? (
        <Section title="No budget" aside={`${unset.length}`} className="mt-8">
          <ul className="divide-y divide-border/60">{unset.map((l) => <Row key={l.categoryId} l={l} mayChange={household.mayChange} />)}</ul>
        </Section>
      ) : null}
    </>
  );
}
