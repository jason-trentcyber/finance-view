"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { setBudgetAction } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dollarsToCents, MAX_BUDGET_CENTS } from "@/domain/budget";
import { money } from "@/lib/format";

/** Sets, changes or clears one category's monthly amount. The suggestion is only filled in; nothing is saved until Save. */
export function BudgetEditor({ categoryId, name, budgetCents, suggestedCents }: { categoryId: string; name: string; budgetCents: number | null; suggestedCents: number | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [text, setText] = useState(budgetCents === null ? "" : (budgetCents / 100).toFixed(2).replace(/\.00$/, ""));
  const cents = dollarsToCents(text);
  const valid = cents !== null && cents > 0 && cents <= MAX_BUDGET_CENTS;
  const save = (monthlyCents: number | null) =>
    start(async () => {
      const r = await setBudgetAction({ categoryId, monthlyCents });
      if (!r.ok) toast.error(r.error);
      else if (monthlyCents === null) setText("");
      router.refresh();
    });
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save(cents);
      }}
    >
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        <span>A month</span>
        <Input
          className="w-28 tabular-nums"
          inputMode="decimal"
          placeholder="No amount"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={`Monthly amount for ${name}`}
          aria-invalid={text.trim() !== "" && !valid}
          data-testid="budget-input"
        />
      </label>
      <Button type="submit" variant="outline" size="sm" disabled={pending || !valid || cents === budgetCents}>
        Save
      </Button>
      {suggestedCents !== null && suggestedCents !== cents ? (
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setText(String(suggestedCents / 100))} data-testid="budget-suggestion">
          Use average {money(suggestedCents, { whole: true })}
        </Button>
      ) : null}
      {budgetCents !== null ? (
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => save(null)} aria-label={`Clear the amount for ${name}`}>
          Clear
        </Button>
      ) : null}
    </form>
  );
}
