import { Badge } from "@/components/ui/badge";
import { categoryName, getCategory } from "@/domain/categories";
import { formatDate } from "@/domain/dates";
import type { LedgerAccount, LedgerTransaction } from "@/domain/ledger";
import { statusLabel } from "@/domain/naming-status";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import { accountKind, linkCandidates, unlinkedByAmount } from "@/ingest/transfers";
import { suggestPattern } from "@/server/corrections";
import { CorrectDialog, type TransferSide } from "./correct-dialog";

const TRANSFER_LABEL = { transfer: "Own-account transfer", card_payment: "Card payment", contribution: "Contribution" } as const;

/**
 * A list rather than a wide table, so it fits a phone without sideways scrolling.
 * The readable name sits above the bank's original text, which is always shown.
 * `all` is every transaction in the household, where the other side of a
 * transfer is looked up. `mayChange` is false for a viewer (#61), who gets
 * no Edit control: the action behind it would refuse them.
 */
export function TransactionList({ transactions, accounts, all, mayChange }: { transactions: LedgerTransaction[]; accounts: LedgerAccount[]; all: LedgerTransaction[]; mayChange: boolean }) {
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  const types = new Map(accounts.map((a) => [a.id, a.type]));
  const kindOf = (accountId: string) => accountKind(types.get(accountId) ?? "");
  const byId = new Map(all.map((t) => [t.id, t]));
  const unlinked = unlinkedByAmount(all);
  const side = (t: LedgerTransaction): TransferSide => ({
    id: t.id,
    account: names.get(t.accountId) ?? t.accountId,
    date: formatDate(t.postedOn),
    amount: money(t.amountCents, { signed: true }),
    description: t.readableName ?? t.originalDescription,
  });
  const transferOf = (t: LedgerTransaction) => {
    const other = t.transferWith === null ? undefined : byId.get(t.transferWith);
    if (t.transferKind && other) return { linked: { label: TRANSFER_LABEL[t.transferKind], with: side(other) } };
    // `freed`: the person said its last pairing was not a transfer, so its real other side may be among these.
    return { candidates: linkCandidates(t, unlinked.get(-t.amountCents) ?? [], kindOf).map(side), freed: t.notTransferWith.length > 0 };
  };
  if (transactions.length === 0) return <p className="py-8 text-center text-muted-foreground">Nothing here.</p>;
  return (
    <ul className="divide-y divide-border/70 border-y border-border/70" data-testid="transaction-list">
      {transactions.map((t) => {
        const transfer = transferOf(t);
        return (
          <li key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 py-3" data-testid="transaction">
            <div className="min-w-0">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                {t.readableName ? (
                  <span className="truncate font-medium">{t.readableName}</span>
                ) : t.categoryId ? null : (
                  <Badge variant="outline" className="border-status-warning/40 bg-status-warning-bg text-status-warning">
                    Unnamed
                  </Badge>
                )}
                {t.status === "provider" ? (
                  <Badge variant="outline" className="text-muted-foreground" title="A guess, from the built-in list of well-known merchants or from a model. Edit it if it is wrong." data-testid="guess-label">
                    {statusLabel(t.status)}
                  </Badge>
                ) : t.status === "manual" ? (
                  <span className="text-xs text-muted-foreground">{statusLabel(t.status)}</span>
                ) : null}
                {/* A hint about something to do, so only for someone who can do it. */}
                {mayChange && "candidates" in transfer && transfer.freed && transfer.candidates.length > 0 ? (
                  <span className="text-xs text-muted-foreground" data-testid="other-side-hint">
                    possible other side to link
                  </span>
                ) : null}
              </div>
              <div className="truncate font-mono text-xs text-muted-foreground" title="The bank's original description">
                {t.originalDescription}
              </div>
              <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                <span>{formatDate(t.postedOn)}</span>
                <span>·</span>
                <span className="truncate">{names.get(t.accountId)}</span>
                <span>·</span>
                <span>{t.transferKind ? TRANSFER_LABEL[t.transferKind] : t.categoryId ? categoryName(t.categoryId) : "No category"}</span>
              </div>
            </div>
            <div className="flex flex-col items-end gap-1">
              <span className={cn("tabular-nums", t.amountCents > 0 && "text-status-good")}>{money(t.amountCents, { signed: true })}</span>
              {mayChange ? (
                <CorrectDialog
                  tx={{
                    id: t.id,
                    originalDescription: t.originalDescription,
                    readableName: t.readableName,
                    categoryId: getCategory(t.categoryId)?.id ?? null,
                    status: t.status,
                    suggestedPattern: suggestPattern(t.originalDescription),
                    amount: money(t.amountCents, { signed: true }),
                  }}
                  label="Edit"
                  transfer={transfer}
                />
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
