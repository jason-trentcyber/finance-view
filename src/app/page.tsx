import Link from "next/link";
import { Inbox } from "lucide-react";
import { CustomizeDashboard } from "@/components/dashboard/customize";
import { AccountsWidget, CashflowWidget, InvestmentsWidget, NetWorthWidget, RecurringWidget, SpendingWidget } from "@/components/dashboard/widgets";
import type { WidgetId } from "@/config/dashboard";
import { formatMonth } from "@/domain/dates";
import type { DashboardData } from "@/server/dashboard";
import { loadDashboard } from "@/server/dashboard-data";
import { cn } from "@/lib/utils";

const RENDER: Record<WidgetId, (props: { d: DashboardData }) => React.ReactNode> = {
  "net-worth": NetWorthWidget,
  cashflow: CashflowWidget,
  spending: SpendingWidget,
  recurring: RecurringWidget,
  investments: InvestmentsWidget,
  accounts: AccountsWidget,
};

/*
 * On a screen with room for it (the `fit` variant: 1280 px wide and 820 px tall
 * or more) the grid fills the viewport and does not scroll. The columns follow
 * the number of visible widgets, so hiding some gives the rest more room.
 * The fit has to hold with the demo notice showing and with 8 px less height
 * than the screen, so a difference in font rendering cannot tip it over (#14).
 */
const FIT_COLUMNS = ["fit:grid-cols-1", "fit:grid-cols-1", "fit:grid-cols-2", "fit:grid-cols-3", "fit:grid-cols-2", "fit:grid-cols-3", "fit:grid-cols-3"] as const;

export default async function DashboardPage() {
  const { ledger, config, d, summary, mayChange, syncSummary } = await loadDashboard();
  const visible = config.widgets.filter((w) => w.visible);
  const reviewCount = ledger.transactions.filter((t) => t.status === "needs_review").length;

  return (
    <div className="fit:flex fit:h-[calc(100dvh-2rem-var(--demo-notice,0rem))] fit:flex-col" data-dashboard>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3 md:mb-8 fit:mb-3">
        <h1 className="text-3xl md:text-4xl fit:text-3xl">Your household</h1>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
          <Link href="/review" className="inline-flex items-center gap-1.5 text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground" data-testid="review-count">
            <Inbox className="size-4" aria-hidden />
            {reviewCount === 0 ? "Review queue is empty" : `${reviewCount} waiting for review`}
          </Link>
          <span data-testid="filter-summary">{summary}</span>
          {syncSummary ? <span data-testid="sync-status">{syncSummary}</span> : null}
          {mayChange ? <CustomizeDashboard config={config} accounts={ledger.accounts.map((a) => ({ id: a.id, name: a.name }))} months={d.allMonths.map((m) => ({ key: m, label: formatMonth(m) }))} /> : null}
        </div>
      </div>
      <div className={cn("grid grid-cols-1 gap-x-10 gap-y-8 lg:grid-cols-2 fit:min-h-0 fit:flex-1 fit:auto-rows-[minmax(0,1fr)] fit:gap-y-6", FIT_COLUMNS[visible.length])} data-testid="widgets">
        {visible.map((w) => {
          const Widget = RENDER[w.id];
          return (
            <div key={w.id} className="min-w-0 fit:min-h-0" data-widget={w.id}>
              <Widget d={d} />
            </div>
          );
        })}
        {visible.length === 0 ? <p className="text-muted-foreground">Every widget is hidden.{mayChange ? " Use Customize to show some." : ""}</p> : null}
      </div>
    </div>
  );
}
