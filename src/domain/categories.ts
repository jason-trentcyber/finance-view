/**
 * How a category counts in cashflow.
 *
 * - income: money in counts as income; money out reverses income.
 * - spending: money out counts as spending; money in (a refund) reduces
 *   spending in the same category and is never income.
 * - transfer: money moving between the household's own accounts, including
 *   card payments and investment contributions. Neither income nor spending.
 * - debt: loan and mortgage payments. Shown as recurring charges and as their
 *   own cashflow line, not as spending, because the principal part only moves
 *   value from cash to a smaller debt.
 */
export type CategoryKind = "income" | "spending" | "transfer" | "debt";

export interface Category {
  id: string;
  name: string;
  kind: CategoryKind;
}

export const CATEGORIES = [
  { id: "salary", name: "Salary", kind: "income" },
  { id: "interest", name: "Interest", kind: "income" },
  { id: "dividends", name: "Dividends", kind: "income" },
  { id: "other-income", name: "Other income", kind: "income" },
  { id: "groceries", name: "Groceries", kind: "spending" },
  { id: "dining", name: "Dining", kind: "spending" },
  { id: "transport", name: "Transport", kind: "spending" },
  { id: "shopping", name: "Shopping", kind: "spending" },
  { id: "utilities", name: "Utilities", kind: "spending" },
  { id: "subscriptions", name: "Subscriptions", kind: "spending" },
  { id: "insurance", name: "Insurance", kind: "spending" },
  { id: "health", name: "Health", kind: "spending" },
  { id: "home", name: "Home", kind: "spending" },
  { id: "entertainment", name: "Entertainment", kind: "spending" },
  { id: "travel", name: "Travel", kind: "spending" },
  { id: "fees", name: "Fees", kind: "spending" },
  { id: "transfer", name: "Transfer between own accounts", kind: "transfer" },
  { id: "card-payment", name: "Card payment", kind: "transfer" },
  { id: "investment-contribution", name: "Investment contribution", kind: "transfer" },
  { id: "loan-payment", name: "Loan payment", kind: "debt" },
] as const satisfies readonly Category[];

export type CategoryId = (typeof CATEGORIES)[number]["id"];

/** Used for display only. An unnamed transaction has no category, never this one stored. */
export const UNCATEGORIZED = { id: "uncategorized", name: "Uncategorized", kind: "spending" } as const;

const byId = new Map<string, Category>(CATEGORIES.map((c) => [c.id, c]));

export function getCategory(id: string | null | undefined): Category | undefined {
  return id ? byId.get(id) : undefined;
}

export function isCategoryId(id: string): id is CategoryId {
  return byId.has(id);
}

export function categoryName(id: string | null | undefined): string {
  return getCategory(id)?.name ?? UNCATEGORIZED.name;
}
