import Link from "next/link";
import { PageHeader, Section } from "@/components/bits";
import { UndoButton } from "@/components/transactions/correct-dialog";
import { TransactionList } from "@/components/transactions/transaction-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isGuess } from "@/domain/naming-status";
import { matchesSearch } from "@/domain/search";
import { getHousehold } from "@/server/household";

const PAGE_SIZE = 50;

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const q = one(sp.q).trim().slice(0, 100);
  const account = one(sp.account);
  // "guesses": only transactions the built-in merchant list or a model named, so a person can scan them.
  const show = one(sp.show) === "guesses" ? "guesses" : "";
  const page = Math.max(1, Number.parseInt(one(sp.page), 10) || 1);

  const household = await getHousehold();
  const [ledger, recent] = await Promise.all([household.ledger(), household.corrections(10)]);
  const matching = ledger.transactions
    .filter((t) => !account || t.accountId === account)
    .filter((t) => !show || isGuess(t))
    .filter((t) => matchesSearch(t, q))
    .reverse();
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const shown = matching.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const href = (p: number) => `/transactions?${new URLSearchParams({ ...(q && { q }), ...(account && { account }), ...(show && { show }), page: String(p) })}`;

  return (
    <>
      <PageHeader title="Transactions" />
      <form className="mb-4 flex flex-wrap gap-2" action="/transactions">
        <Input name="q" maxLength={100} defaultValue={q} placeholder="Search names, bank descriptions or an amount" className="min-w-0 flex-1 basis-56" aria-label="Search" />
        <select name="account" defaultValue={account} aria-label="Account" className="h-9 min-w-0 rounded-md border border-input bg-transparent px-2 text-sm">
          <option value="">All accounts</option>
          {ledger.accounts
            .filter((a) => a.source === "synced")
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
        </select>
        <select name="show" defaultValue={show} aria-label="Which transactions" className="h-9 min-w-0 rounded-md border border-input bg-transparent px-2 text-sm">
          <option value="">All transactions</option>
          <option value="guesses">Guesses only</option>
        </select>
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      <p className="mb-2 text-sm text-muted-foreground">
        {matching.length} {show ? "guessed " : ""}transactions{q ? ` matching “${q}”` : ""}.{" "}
        {show ? "Each is a guess, from the built-in list of well-known merchants or from a model where hosted naming is on, and nobody has checked it. " : ""}
        {household.mayChange ? <>Names and categories can be corrected; the bank&apos;s description, amount and date cannot.</> : <>The bank&apos;s description, amount and date are shown as the bank sent them.</>}
      </p>
      <TransactionList transactions={shown} accounts={ledger.accounts} all={ledger.transactions} mayChange={household.mayChange} />
      <nav className="mt-4 flex items-center justify-between text-sm" aria-label="Pages">
        {page > 1 ? <Link href={href(page - 1)}>← Newer</Link> : <span />}
        <span className="text-muted-foreground">
          Page {page} of {pages}
        </span>
        {page < pages ? <Link href={href(page + 1)}>Older →</Link> : <span />}
      </nav>

      <Section title="Recent corrections" className="mt-10" data-testid="recent-corrections">
        {recent.length === 0 ? <p className="text-sm text-muted-foreground">None yet.</p> : null}
        <ul className="divide-y divide-border/60">
          {recent.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className={c.undoneAt ? "min-w-0 break-words text-muted-foreground line-through" : "min-w-0 break-words"}>{c.summary}</span>
              {c.undoneAt ? <span className="shrink-0 text-xs text-muted-foreground">undone</span> : household.mayChange ? <UndoButton correctionId={c.id} /> : null}
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
