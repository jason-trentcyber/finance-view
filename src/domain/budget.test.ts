import { describe, expect, it } from "vitest";
import { budgetMonth, completeMonths, dollarsToCents, suggestedMonthlyCents } from "./budget";
import { computeCashflow } from "./cashflow";
import type { LedgerAccount, LedgerTransaction } from "./ledger";

// Everything here is invented.
const accounts = [{ id: "chk", type: "checking" }, { id: "card", type: "credit_card" }] as unknown as LedgerAccount[];
const tx = (id: number, accountId: string, postedOn: string, amountCents: number, categoryId: string | null, transferKind: string | null = null): LedgerTransaction =>
  ({ id, accountId, postedOn, amountCents, categoryId, originalDescription: "INVENTED", readableName: null, status: categoryId ? "manual" : "needs_review", transferKind }) as unknown as LedgerTransaction;

const line = (b: ReturnType<typeof budgetMonth>, id: string) => b.lines.find((l) => l.categoryId === id)!;
const month = (txs: LedgerTransaction[], key = "2026-06") => computeCashflow(txs, accounts, [key])[0]!;

describe("what is spent and what is left of a category's budget", () => {
  it("counts purchases, takes a refund off, and leaves the card payment out", () => {
    const m = month([
      tx(1, "card", "2026-06-03", -100_00, "groceries"),
      tx(2, "card", "2026-06-11", -50_00, "groceries"),
      tx(3, "card", "2026-06-14", 20_00, "groceries"),
      // Paying the card from checking: both sides, one linked and one only named.
      tx(4, "chk", "2026-06-20", -500_00, "card-payment"),
      tx(5, "card", "2026-06-20", 500_00, null, "card_payment"),
    ]);
    const b = budgetMonth(m, new Map([["groceries", 400_00]]), []);
    expect(line(b, "groceries")).toMatchObject({ budgetCents: 400_00, spentCents: 130_00, leftCents: 270_00, over: false });
    expect([b.budgetedCents, b.spentOfBudgetedCents, b.unbudgetedCents, b.uncategorizedCents]).toEqual([400_00, 130_00, 0, 0]);
  });

  it("says over and shows how far, without stopping at zero", () => {
    const b = budgetMonth(month([tx(1, "card", "2026-06-03", -460_25, "dining")]), new Map([["dining", 400_00]]), []);
    expect(line(b, "dining")).toMatchObject({ spentCents: 460_25, leftCents: -60_25, over: true });
  });

  it("keeps a category with no amount apart from one budgeted at nothing left", () => {
    const b = budgetMonth(month([tx(1, "card", "2026-06-03", -75_00, "travel"), tx(2, "card", "2026-06-04", -30_00, "dining")]), new Map([["dining", 30_00]]), []);
    expect(line(b, "travel")).toMatchObject({ budgetCents: null, leftCents: null, over: false, spentCents: 75_00 });
    expect(line(b, "dining")).toMatchObject({ budgetCents: 30_00, leftCents: 0, over: false });
    expect(b.unbudgetedCents).toBe(75_00);
  });

  it("shows spending with no category beside the budgets and in none of them", () => {
    const b = budgetMonth(month([tx(1, "card", "2026-06-03", -40_00, "groceries"), tx(2, "card", "2026-06-05", -88_00, null)]), new Map([["groceries", 400_00]]), []);
    expect(b.uncategorizedCents).toBe(88_00);
    expect(b.lines.reduce((s, l) => s + l.spentCents, 0)).toBe(40_00);
    expect(b.spentOfBudgetedCents).toBe(40_00);
  });

  it("offers no budget for income, transfers or loan payments", () => {
    const b = budgetMonth(month([]), new Map(), []);
    const ids = b.lines.map((l) => l.categoryId);
    for (const id of ["salary", "transfer", "card-payment", "loan-payment", "uncategorized"]) expect(ids).not.toContain(id);
    expect(ids).toContain("groceries");
  });
});

describe("the suggested amount", () => {
  const all = ["2026-03", "2026-04", "2026-05", "2026-06"];
  const txs = [
    tx(1, "card", "2026-03-10", -300_00, "groceries"),
    tx(2, "card", "2026-04-10", -330_00, "groceries"),
    tx(3, "card", "2026-05-10", -360_40, "groceries"),
    // The month under way: a few days of it.
    tx(4, "card", "2026-06-02", -10_00, "groceries"),
  ];

  it("averages complete months only, so the month under way does not pull it down", () => {
    const complete = completeMonths(all, "2026-06");
    expect(complete).toEqual(["2026-03", "2026-04", "2026-05"]);
    // (300.00 + 330.00 + 360.40) / 3 = 330.13, to the dollar. With June in, it would be 250.
    expect(suggestedMonthlyCents(computeCashflow(txs, accounts, complete), "groceries")).toBe(330_00);
  });

  it("goes back twelve months and no further", () => {
    const years = Array.from({ length: 30 }, (_, i) => `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);
    expect(completeMonths(years, "2026-06")).toEqual(years.slice(17, 29));
  });

  it("is nothing for a category with no spending or only refunds, and with no complete month", () => {
    const complete = computeCashflow([...txs, tx(9, "card", "2026-04-02", 15_00, "travel")], accounts, completeMonths(all, "2026-06"));
    expect(suggestedMonthlyCents(complete, "dining")).toBeNull();
    expect(suggestedMonthlyCents(complete, "travel")).toBeNull();
    expect(suggestedMonthlyCents([], "groceries")).toBeNull();
  });
});

describe("an amount as typed", () => {
  it("reads dollars and cents exactly", () => {
    expect(["400", "400.5", "$1,200.00", " 0.07 ", "19.99"].map(dollarsToCents)).toEqual([400_00, 400_50, 1200_00, 7, 19_99]);
  });
  it("refuses what is not an amount", () => {
    expect(["", "abc", "-5", "4.005", "1,20", "1e3", "12 00"].map(dollarsToCents)).toEqual([null, null, null, null, null, null, null]);
  });
});
