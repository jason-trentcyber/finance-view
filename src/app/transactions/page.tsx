import Link from "next/link";
import { PageHeader, Section } from "@/components/bits";
import { UndoButton } from "@/components/transactions/correct-dialog";
import { TransactionList } from "@/components/transactions/transaction-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getDb } from "@/server/db";
import { listCorrections } from "@/server/corrections";
import { loadLedger } from "@/server/ledger";

const PAGE_SIZE = 50;

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const q = one(sp.q).trim().slice(0, 100);
  const account = one(sp.account);
  const page = Math.max(1, Number.parseInt(one(sp.page), 10) || 1);

  const db = await getDb();
  const [ledger, recent] = await Promise.all([loadLedger(db), listCorrections(db, 10)]);
  const needle = q.toLowerCase();
  const matching = ledger.transactions
    .filter((t) => !account || t.accountId === account)
    .filter((t) => !needle || t.originalDescription.toLowerCase().includes(needle) || (t.readableName ?? "").toLowerCase().includes(needle))
    .reverse();
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const shown = matching.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const href = (p: number) => `/transactions?${new URLSearchParams({ ...(q && { q }), ...(account && { account }), page: String(p) })}`;

  return (
    <>
      <PageHeader title="Transactions" />
      <form className="mb-4 flex flex-wrap gap-2" action="/transactions">
        <Input name="q" defaultValue={q} placeholder="Search names and bank descriptions" className="min-w-0 flex-1 basis-56" aria-label="Search" />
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
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      <p className="mb-2 text-sm text-muted-foreground">
        {matching.length} transactions{q ? ` matching “${q}”` : ""}. Names and categories can be corrected; the bank&apos;s description, amount and date cannot.
      </p>
      <TransactionList transactions={shown} accounts={ledger.accounts} />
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
              {c.undoneAt ? <span className="shrink-0 text-xs text-muted-foreground">undone</span> : <UndoButton correctionId={c.id} />}
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
