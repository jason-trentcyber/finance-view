"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pencil } from "lucide-react";
import { toast } from "sonner";
import { correctAction, undoAction } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CATEGORIES, type CategoryId } from "@/domain/categories";

export interface CorrectableTransaction {
  id: number;
  originalDescription: string;
  readableName: string | null;
  categoryId: string | null;
  suggestedPattern: string;
}

/** Corrects how a transaction reads. The bank's description, amount and date are shown, never editable. */
export function CorrectDialog({ tx, label = "Correct" }: { tx: CorrectableTransaction; label?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(tx.readableName ?? "");
  const [category, setCategory] = useState<string>(tx.categoryId ?? "");
  const [makeRule, setMakeRule] = useState(false);
  const [pattern, setPattern] = useState(tx.suggestedPattern);
  const [match, setMatch] = useState<"contains" | "exact">("contains");
  const [pending, start] = useTransition();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await correctAction({
        transactionId: tx.id,
        readableName: name,
        categoryId: category as CategoryId,
        rule: makeRule ? { pattern, match } : null,
      });
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      setOpen(false);
      router.refresh();
      const { correctionId, affected } = r.value;
      toast.success(affected > 1 ? `Renamed ${affected} transactions and saved the rule` : "Saved", {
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
    });
  };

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
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="name">Name</Label>
            <Input id="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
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
            ) : null}
          </div>
          <DialogFooter>
            <Button type="submit" disabled={pending || !name.trim() || !category} data-testid="save-correction">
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
