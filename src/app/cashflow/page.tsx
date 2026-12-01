import { PageHeader } from "@/components/bits";
import { CashflowDetail, CategoriesDetail } from "@/components/dashboard/detail";
import { loadDashboard } from "@/server/dashboard-data";

/** Behind the dashboard's cashflow and spending widgets. Same filter as the dashboard. */
export default async function CashflowPage() {
  const { d, summary } = await loadDashboard();
  return (
    <>
      <PageHeader title="Cashflow">
        <span className="text-sm text-muted-foreground" data-testid="filter-summary">
          {summary}
        </span>
      </PageHeader>
      <div className="grid grid-cols-1 gap-x-10 gap-y-8 lg:grid-cols-2">
        <CashflowDetail d={d} />
        <CategoriesDetail d={d} />
      </div>
    </>
  );
}
