import { CATEGORIES, UNCATEGORIZED, type Category } from "./categories";
import type { CashflowMonth } from "./cashflow";

/*
 * A monthly amount per spending category, set against what the month has
 * spent so far (#87). "Spent" is cashflow's own figure for the category
 * (src/domain/cashflow.ts), so a transfer between the household's own
 * accounts and a payment to its own card count towards no budget, and a
 * refund reduces its category. Nothing is worked out a second way here.
 */

/** The categories a budget can be set for: spending only. Income, transfers and loan payments have none. */
export const BUDGET_CATEGORIES: readonly Category[] = CATEGORIES.filter((c) => c.kind === "spending");

export function isBudgetCategory(id: string): boolean {
  return BUDGET_CATEGORIES.some((c) => c.id === id);
}

/** The most a budget can be set to: a typing slip of several extra digits is refused, not stored. */
export const MAX_BUDGET_CENTS = 1_000_000_00;

export interface BudgetLine {
  categoryId: string;
  name: string;
  /** null: no amount is set. Never zero. */
  budgetCents: number | null;
  spentCents: number;
  /** Budget less spent; negative when over. null when no amount is set. */
  leftCents: number | null;
  over: boolean;
  /** The category's average month over the complete months given, in whole dollars; null when that is nothing. */
  suggestedCents: number | null;
}

export interface BudgetMonth {
  month: string;
  lines: BudgetLine[];
  /** Sums over the categories that have an amount set. */
  budgetedCents: number;
  spentOfBudgetedCents: number;
  /** Spending in categories with no amount set. */
  unbudgetedCents: number;
  /** Spending with no category at all: in no budget, and shown so an under-budget month is not taken at face value. */
  uncategorizedCents: number;
}

/**
 * A category's average monthly spending over the months given, rounded to a
 * whole dollar. The caller passes complete months only (see `completeMonths`).
 * A category that came to nothing, or to net refunds, has no suggestion.
 */
export function suggestedMonthlyCents(complete: readonly CashflowMonth[], categoryId: string): number | null {
  if (!complete.length) return null;
  const total = complete.reduce((s, m) => s + (m.spendingByCategory[categoryId] ?? 0), 0);
  const dollars = Math.round(total / complete.length / 100);
  return dollars > 0 ? dollars * 100 : null;
}

/** The months before `current`, newest last, at most `limit` of them. The current month is never one: it is not over. */
export function completeMonths(all: readonly string[], current: string, limit = 12): string[] {
  return all.filter((m) => m < current).slice(-limit);
}

export function budgetMonth(month: CashflowMonth, budgets: ReadonlyMap<string, number>, complete: readonly CashflowMonth[]): BudgetMonth {
  const lines = BUDGET_CATEGORIES.map((c): BudgetLine => {
    const budgetCents = budgets.get(c.id) ?? null;
    const spentCents = month.spendingByCategory[c.id] ?? 0;
    const leftCents = budgetCents === null ? null : budgetCents - spentCents;
    return { categoryId: c.id, name: c.name, budgetCents, spentCents, leftCents, over: leftCents !== null && leftCents < 0, suggestedCents: suggestedMonthlyCents(complete, c.id) };
  });
  const set = lines.filter((l) => l.budgetCents !== null);
  return {
    month: month.month,
    lines,
    budgetedCents: set.reduce((s, l) => s + l.budgetCents!, 0),
    spentOfBudgetedCents: set.reduce((s, l) => s + l.spentCents, 0),
    unbudgetedCents: lines.filter((l) => l.budgetCents === null).reduce((s, l) => s + l.spentCents, 0),
    uncategorizedCents: month.spendingByCategory[UNCATEGORIZED.id] ?? 0,
  };
}

/** "400", "400.5", "$1,200.00" as cents; null for anything else, so a typing slip is never stored as a number. */
export function dollarsToCents(text: string): number | null {
  const m = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]!.replaceAll(",", "")) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}
