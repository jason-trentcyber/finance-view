import { PageHeader } from "@/components/bits";
import { TransactionList } from "@/components/transactions/transaction-list";
import { getHousehold } from "@/server/household";

export default async function ReviewPage() {
  const ledger = await (await getHousehold()).ledger();
  const queue = ledger.transactions.filter((t) => t.status === "needs_review").reverse();
  return (
    <>
      <PageHeader title="Review queue" />
      <p className="mb-4 max-w-prose text-sm text-muted-foreground">
        No rule recognised these descriptions, so they stay unnamed rather than guessed. Name one, and make a rule if the same merchant will come up again.
      </p>
      <TransactionList transactions={queue} accounts={ledger.accounts} all={ledger.transactions} />
    </>
  );
}
