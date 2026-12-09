"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import { toast } from "sonner";
import { correctAction, linkTransferAction, undoAction, unlinkTransferAction } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CATEGORIES, type CategoryId } from "@/domain/categories";
import type { LedgerTransaction } from "@/domain/ledger";
import { namedBy } from "@/domain/naming-status";

export interface CorrectableTransaction {
  id: number;
  originalDescription: string;
  readableName: string | null;
  categoryId: string | null;
  /** How it got its current name: shown so a guess never reads as certain. */
  status: LedgerTransaction["status"];
  suggestedPattern: string;
  /** The bank's amount, formatted. Shown, and offered as a limit on a rule; never editable. */
  amount: string;
}

/** The other side of a transfer, already formatted for display. */
export interface TransferSide {
  id: number;
  account: string;
  date: string;
  amount: string;
  description: string;
}

/** Either the pair this transaction is linked in, or the transactions it could be linked to. */
export type TransferInfo = { linked: { label: string; with: TransferSide } } | { candidates: TransferSide[]; freed?: boolean };

/** Corrects how a transaction reads. The bank's description, amount and date are shown, never editable. */
export function CorrectDialog({ tx, label = "Edit", transfer }: { tx: CorrectableTransaction; label?: string; transfer?: TransferInfo }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(tx.readableName ?? "");
  const [category, setCategory] = useState<string>(tx.categoryId ?? "");
  const [makeRule, setMakeRule] = useState(false);
  const [pattern, setPattern] = useState(tx.suggestedPattern);
  const [match, setMatch] = useState<"contains" | "exact">("contains");
  const [sameAmountOnly, setSameAmountOnly] = useState(false);
  const [pending, start] = useTransition();
  // An unlink or a link has its own pending state, so Save only reads "Saving…" for a save.
  const [changing, startChange] = useTransition();
  const busy = pending || changing;

  const saved = (message: string, correctionId: number) => {
    setOpen(false);
    router.refresh();
    toast.success(message, {
      action: {
        label: "Undo",
        onClick: async () => {
          const u = await undoAction(correctionId);
          if (u.ok) toast.success("Undone");
          else toast.error(u.error);
          router.refresh();
        },
      },
    });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await correctAction({
        transactionId: tx.id,
        readableName: name,
        categoryId: category as CategoryId,
        rule: makeRule ? { pattern, match, sameAmountOnly } : null,
      });
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      const { correctionId, affected } = r.value;
      saved(affected > 1 ? `Changed ${affected} transactions and saved the rule` : "Saved", correctionId);
    });
  };

  const changeTransfer = (action: () => ReturnType<typeof linkTransferAction>, message: string) =>
    startChange(async () => {
      const r = await action();
      if (r.ok) saved(message, r.value.correctionId);
      else {
        toast.error(r.error);
        // A refusal usually means the page is out of date; show the pair as it is now.
        router.refresh();
      }
    });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setName(tx.readableName ?? "");
          setCategory(tx.categoryId ?? "");
          setMakeRule(false);
          setPattern(tx.suggestedPattern);
          setSameAmountOnly(false);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 px-2" aria-label={`${label}: ${tx.originalDescription}`} data-testid="correct">
          <Pencil /> <span className="sr-only sm:not-sr-only">{label}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle className="font-serif text-2xl font-normal text-navy">How this transaction reads</DialogTitle>
            <DialogDescription className="break-words">
              The bank&apos;s record stays as it is: <span className="font-mono text-xs">{tx.originalDescription}</span>
            </DialogDescription>
            <p className="text-sm text-muted-foreground" data-testid="named-by">
              {namedBy(tx.status)}
            </p>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="name">Name{makeRule ? "" : " (optional)"}</Label>
            <Input id="name" value={name} onChange={(e) => setName(e.target.value)} required={makeRule} maxLength={80} placeholder="Leave blank to keep the bank's description" />
          </div>
          <div className="grid gap-1.5">
            <Label>Category</Label>
            <Select value={category} onValueChange={setCategory} required>
              <SelectTrigger className="w-full" aria-label="Category">
                <SelectValue placeholder="Choose a category" />
              </SelectTrigger>
              <SelectContent>
                {CATEGORIES.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2 rounded-md border border-border p-3">
            <div className="flex items-center gap-2">
              <Checkbox id="make-rule" checked={makeRule} onCheckedChange={(v) => setMakeRule(v === true)} />
              <Label htmlFor="make-rule" className="font-normal">
                Make a rule: name matching transactions the same way, now and in future
              </Label>
            </div>
            {makeRule ? (
              <>
                <div className="grid grid-cols-[1fr_auto] gap-2">
                  <Input aria-label="Rule pattern" value={pattern} onChange={(e) => setPattern(e.target.value)} required minLength={3} maxLength={100} className="font-mono text-xs" />
                  <Select value={match} onValueChange={(v) => setMatch(v as "contains" | "exact")}>
                    <SelectTrigger aria-label="Rule match">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="contains">contains</SelectItem>
                      <SelectItem value="exact">is exactly</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox id="same-amount" checked={sameAmountOnly} onCheckedChange={(v) => setSameAmountOnly(v === true)} data-testid="rule-same-amount" />
                  <Label htmlFor="same-amount" className="font-normal">
                    Only when the amount is exactly <span className="tabular-nums">{tx.amount}</span>
                  </Label>
                </div>
              </>
            ) : null}
          </div>
          {transfer && "linked" in transfer ? (
            <div className="grid gap-2 rounded-md border border-border p-3 text-sm" data-testid="transfer-pair">
              <p>
                {transfer.linked.label}, paired with <span className="break-words">{transfer.linked.with.description}</span> ({transfer.linked.with.account}, {transfer.linked.with.date},{" "}
                <span className="tabular-nums">{transfer.linked.with.amount}</span>). Neither side counts as income or spending.
              </p>
              <div>
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => changeTransfer(() => unlinkTransferAction(tx.id, transfer.linked.with.id), "No longer a transfer")} data-testid="unlink-transfer">
                  Not a transfer
                </Button>
              </div>
              <p className="text-muted-foreground" data-testid="unlink-note">
                This separates these two only. A later import may pair this transaction with a different one of the same amount; naming it as income, spending or a loan payment prevents that.
              </p>
            </div>
          ) : transfer && transfer.candidates.length > 0 ? (
            <div className="grid gap-2 rounded-md border border-border p-3 text-sm" data-testid="transfer-candidates">
              <p>
                {transfer.freed
                  ? "You said this was not a transfer with the transaction it was paired with. If its real other side is here, link them, and neither will count as income or spending."
                  : "A move between your own accounts? Link it to its other side, and neither will count as income or spending."}
              </p>
              <ul className="grid gap-2">
                {transfer.candidates.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 break-words">
                      {c.description} ({c.account}, {c.date}, <span className="tabular-nums">{c.amount}</span>)
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      disabled={busy}
                      aria-label={`Link to ${c.description}, ${c.account}, ${c.date}`}
                      onClick={() => changeTransfer(() => linkTransferAction(tx.id, c.id), "Linked")}
                      data-testid="link-transfer"
                    >
                      Link
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={busy || !category || (makeRule && !name.trim())} data-testid="save-correction">
              {pending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function UndoButton({ correctionId }: { correctionId: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await undoAction(correctionId);
          if (!r.ok) toast.error(r.error);
          router.refresh();
        })
      }
    >
      Undo
    </Button>
  );
}
