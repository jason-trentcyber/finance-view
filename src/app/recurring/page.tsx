import { PageHeader, Section } from "@/components/bits";
import { RecurringActions } from "@/components/recurring-actions";
import { Badge } from "@/components/ui/badge";
import { categoryName } from "@/domain/categories";
import { formatDate } from "@/domain/dates";
import { money } from "@/lib/format";
import { getHousehold } from "@/server/household";
import { recurringGroup, type RecurringWithDecision } from "@/server/recurring";

function Row({ r, mayChange }: { r: RecurringWithDecision; mayChange: boolean }) {
  const amounts = r.occurrences.map((o) => o.amountCents);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 py-3" data-testid="recurring-row" data-series={r.key}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{r.name}</span>
          <Badge variant="secondary">{r.cadence}</Badge>
          {r.kind === "debt" ? <Badge variant="outline">loan payment, not counted as spending</Badge> : null}
          {r.priceChange ? (
            <Badge variant="outline" className="border-status-warning/40 bg-status-warning-bg text-status-warning" data-testid="price-change">
              price changed {money(r.priceChange.fromCents)} → {money(r.priceChange.toCents)} on {formatDate(r.priceChange.firstChargedOn)}
            </Badge>
          ) : null}
          {r.amountVaries ? <Badge variant="outline">amount varies</Badge> : null}
        </div>
        <div className="mt-1 text-xs text-muted-foreground">
          {categoryName(r.categoryId)} · {r.occurrences.length} charges · last {formatDate(r.lastDate)}
          {r.amountVaries ? ` · ${money(Math.min(...amounts))} to ${money(Math.max(...amounts))}` : ""}
        </div>
        <div className="mt-1 text-sm" data-testid="next-expected">
          {r.nextExpected ? (
            <>Next expected {formatDate(r.nextExpected)}</>
          ) : (
            <span className="text-muted-foreground">Stopped · no charge since {formatDate(r.lastDate)}, so no next date is projected</span>
          )}
        </div>
      </div>
      <div className="flex flex-col items-end gap-2">
        <span className="tabular-nums">{money(r.lastAmountCents)}</span>
        {mayChange ? (
          <RecurringActions seriesKey={r.key} name={r.name} decision={r.decision} />
        ) : r.decision ? (
          <span className="text-sm text-muted-foreground" data-testid="recurring-decision">
            {r.decision === "confirmed" ? "Confirmed" : "Dismissed"}
          </span>
        ) : null}
      </div>
    </li>
  );
}

export default async function RecurringPage() {
  const household = await getHousehold();
  const ledger = await household.ledger();
  const all = await household.recurring(ledger);
  const active = recurringGroup(all, "active");
  const stopped = recurringGroup(all, "stopped");
  const dismissed = recurringGroup(all, "dismissed");
  return (
    <>
      <PageHeader title="Recurring charges" />
      <p className="mb-6 max-w-prose text-sm text-muted-foreground">
        Found from the transactions: the same merchant at a steady monthly or yearly interval.{household.mayChange ? " Confirm the ones that are right and dismiss the ones that are not; your choice is kept." : ""}
      </p>
      <Section title="Active" aside={`${active.length}`}>
        <ul className="divide-y divide-border/60">{active.map((r) => <Row key={r.key} r={r} mayChange={household.mayChange} />)}</ul>
      </Section>
      <Section title="Stopped" aside={`${stopped.length}`} className="mt-8">
        <ul className="divide-y divide-border/60">{stopped.map((r) => <Row key={r.key} r={r} mayChange={household.mayChange} />)}</ul>
      </Section>
      {dismissed.length ? (
        <Section title="Dismissed" aside={`${dismissed.length}`} className="mt-8">
          <ul className="divide-y divide-border/60">{dismissed.map((r) => <Row key={r.key} r={r} mayChange={household.mayChange} />)}</ul>
        </Section>
      ) : null}
    </>
  );
}
