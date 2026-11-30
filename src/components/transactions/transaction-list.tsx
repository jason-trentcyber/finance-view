import { Badge } from "@/components/ui/badge";
import { categoryName, getCategory } from "@/domain/categories";
import { formatDate } from "@/domain/dates";
import type { LedgerAccount, LedgerTransaction } from "@/domain/ledger";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import { suggestPattern } from "@/server/corrections";
import { CorrectDialog } from "./correct-dialog";

const TRANSFER_LABEL = { transfer: "Own-account transfer", card_payment: "Card payment", contribution: "Contribution" } as const;

/**
 * A list rather than a wide table, so it fits a phone without sideways scrolling.
 * The readable name sits above the bank's original text, which is always shown.
 */
export function TransactionList({ transactions, accounts }: { transactions: LedgerTransaction[]; accounts: LedgerAccount[] }) {
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  if (transactions.length === 0) return <p className="py-8 text-center text-muted-foreground">Nothing here.</p>;
  return (
    <ul className="divide-y divide-border/70 border-y border-border/70" data-testid="transaction-list">
      {transactions.map((t) => (
        <li key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 py-3" data-testid="transaction">
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {t.readableName ? (
                <span className="truncate font-medium">{t.readableName}</span>
              ) : (
                <Badge variant="outline" className="border-status-warning/40 bg-status-warning-bg text-status-warning">
                  Unnamed
                </Badge>
              )}
              {t.status === "manual" ? <span className="text-xs text-muted-foreground">corrected</span> : null}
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
            <CorrectDialog
              tx={{ id: t.id, originalDescription: t.originalDescription, readableName: t.readableName, categoryId: getCategory(t.categoryId)?.id ?? null, suggestedPattern: suggestPattern(t.originalDescription) }}
              label={t.readableName ? "Correct" : "Name it"}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
