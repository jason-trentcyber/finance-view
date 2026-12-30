import Link from "next/link";
import { PageHeader } from "@/components/bits";
import { TransactionList } from "@/components/transactions/transaction-list";
import { isWaitingForReview } from "@/domain/naming-status";
import { getHousehold } from "@/server/household";

export default async function ReviewPage() {
  const household = await getHousehold();
  const ledger = await household.ledger();
  const queue = ledger.transactions.filter(isWaitingForReview).reverse();
  return (
    <>
      <PageHeader title="Review queue" />
      <p className="mb-4 max-w-prose text-sm text-muted-foreground">
        Nothing was sure of these descriptions: no rule, not the built-in list of well-known merchants, and no model where hosted naming is on. So they stay unnamed.{" "}
        {household.mayChange ? "Name one, and make a rule if the same merchant will come up again. " : ""}Guesses are not here:{" "}
        <Link href="/transactions?show=guesses" className="underline">
          see the guesses
        </Link>
        .
      </p>
      <TransactionList transactions={queue} accounts={ledger.accounts} all={ledger.transactions} mayChange={household.mayChange} />
    </>
  );
}
