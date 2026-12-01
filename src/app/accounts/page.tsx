import { PageHeader } from "@/components/bits";
import { AccountsDetail, NetWorthDetail } from "@/components/dashboard/detail";
import { loadDashboard } from "@/server/dashboard-data";

/** Behind the dashboard's net worth and accounts widgets. Same filter as the dashboard. */
export default async function AccountsPage() {
  const { d, summary } = await loadDashboard();
  return (
    <>
      <PageHeader title="Accounts and net worth">
        <span className="text-sm text-muted-foreground" data-testid="filter-summary">
          {summary}
        </span>
      </PageHeader>
      <div className="grid grid-cols-1 gap-x-10 gap-y-8 lg:grid-cols-2">
        <NetWorthDetail d={d} />
        <AccountsDetail d={d} />
      </div>
    </>
  );
}
