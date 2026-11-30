import { PageHeader } from "@/components/bits";
import { CustomizeDashboard } from "@/components/dashboard/customize";
import { AccountsWidget, CashflowWidget, InvestmentsWidget, NetWorthWidget, RecurringWidget, SpendingWidget } from "@/components/dashboard/widgets";
import type { WidgetId } from "@/config/dashboard";
import { formatMonth } from "@/domain/dates";
import { buildDashboard, type DashboardData } from "@/server/dashboard";
import { getDb } from "@/server/db";
import { loadLedger } from "@/server/ledger";
import { getRecurring } from "@/server/recurring";
import { getDashboardConfig } from "@/server/settings";

const RENDER: Record<WidgetId, (props: { d: DashboardData }) => React.ReactNode> = {
  "net-worth": NetWorthWidget,
  cashflow: CashflowWidget,
  spending: SpendingWidget,
  recurring: RecurringWidget,
  investments: InvestmentsWidget,
  accounts: AccountsWidget,
};

export default async function DashboardPage() {
  const db = await getDb();
  const [ledger, config] = await Promise.all([loadLedger(db), getDashboardConfig(db)]);
  const d = buildDashboard(ledger, config, await getRecurring(db, ledger));
  const visible = config.widgets.filter((w) => w.visible);
  const filtered = config.filter.accountIds !== null;

  return (
    <>
      <PageHeader title="Your household">
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span data-testid="filter-summary">
            {formatMonth(d.months[0]!)} to {formatMonth(d.months.at(-1)!)} · {filtered ? `${d.accountIds.size} of ${ledger.accounts.length} accounts` : "all accounts"}
          </span>
          <CustomizeDashboard config={config} accounts={ledger.accounts.map((a) => ({ id: a.id, name: a.name }))} months={d.allMonths.map((m) => ({ key: m, label: formatMonth(m) }))} />
        </div>
      </PageHeader>
      <div className="grid grid-cols-1 gap-x-10 gap-y-8 lg:grid-cols-2" data-testid="widgets">
        {visible.map((w) => {
          const Widget = RENDER[w.id];
          return (
            <div key={w.id} className="min-w-0" data-widget={w.id}>
              <Widget d={d} />
            </div>
          );
        })}
        {visible.length === 0 ? <p className="text-muted-foreground">Every widget is hidden. Use Customize to show some.</p> : null}
      </div>
    </>
  );
}
