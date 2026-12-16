import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { budgets } from "@/db/schema";
import { budgetMonth, completeMonths, isBudgetCategory, MAX_BUDGET_CENTS, type BudgetMonth } from "@/domain/budget";
import { computeCashflow } from "@/domain/cashflow";
import { monthKey } from "@/domain/dates";
import { dataMonths } from "./dashboard";
import type { Ledger } from "./ledger";

export const budgetInput = z
  .object({
    categoryId: z.string().refine(isBudgetCategory, "a budget can only be set for a spending category"),
    /** null clears the amount. */
    monthlyCents: z.number().int().positive().max(MAX_BUDGET_CENTS).nullable(),
  })
  .strict();

export type BudgetInput = z.input<typeof budgetInput>;

export async function getBudgets(db: Db): Promise<Map<string, number>> {
  const rows = await db.select().from(budgets);
  return new Map(rows.map((r) => [r.categoryId, r.monthlyCents]));
}

/** Sets, changes or clears a category's monthly amount. */
export async function setBudget(db: Db, input: BudgetInput) {
  const { categoryId, monthlyCents } = budgetInput.parse(input);
  if (monthlyCents === null) {
    await db.delete(budgets).where(eq(budgets.categoryId, categoryId));
    return;
  }
  await db
    .insert(budgets)
    .values({ categoryId, monthlyCents })
    .onConflictDoUpdate({ target: budgets.categoryId, set: { monthlyCents, updatedAt: new Date() } });
}

/**
 * The household's current month against its budgets. Every account counts:
 * a budget is the household's, so the dashboard's account filter is not applied.
 */
export function currentBudget(ledger: Ledger, amounts: ReadonlyMap<string, number>): BudgetMonth {
  const current = monthKey(ledger.today);
  const complete = completeMonths(dataMonths(ledger), current);
  const [month] = computeCashflow(ledger.transactions, ledger.accounts, [current]);
  return budgetMonth(month!, amounts, computeCashflow(ledger.transactions, ledger.accounts, complete));
}
