import { describe, expect, it } from "vitest";
import { computeCashflow, uncategorizedTotals } from "./cashflow";
import type { LedgerAccount, LedgerTransaction } from "./ledger";

const accounts = [{ id: "chk", type: "checking" }, { id: "sav", type: "savings" }] as unknown as LedgerAccount[];
const tx = (id: number, accountId: string, postedOn: string, amountCents: number, categoryId: string | null): LedgerTransaction =>
  ({ id, accountId, postedOn, amountCents, categoryId, originalDescription: "INVENTED", readableName: null, status: categoryId ? "manual" : "needs_review", transferKind: null }) as unknown as LedgerTransaction;

describe("how much of cashflow has no category", () => {
  it("adds up uncategorised income and spending across the months, and nothing else", () => {
    const months = computeCashflow(
      [
        tx(1, "chk", "2026-05-03", 3000_00, "salary"),
        tx(2, "chk", "2026-05-09", -40_00, "groceries"),
        // An unmatched move between the household's own accounts: out of one, into the other.
        tx(3, "chk", "2026-05-10", -500_00, null),
        tx(4, "sav", "2026-05-10", 500_00, null),
        tx(5, "chk", "2026-06-02", -25_00, null),
      ],
      accounts,
      ["2026-05", "2026-06"],
    );
    expect(uncategorizedTotals(months)).toEqual({ incomeCents: 500_00, spendingCents: 525_00 });
    expect(months.map((m) => [m.incomeCents, m.spendingCents])).toEqual([
      [3500_00, 540_00],
      [0, 25_00],
    ]);
  });

  it("is zero once the move is called a transfer", () => {
    const months = computeCashflow([tx(3, "chk", "2026-05-10", -500_00, "transfer"), tx(4, "sav", "2026-05-10", 500_00, "transfer")], accounts, ["2026-05"]);
    expect(uncategorizedTotals(months)).toEqual({ incomeCents: 0, spendingCents: 0 });
    expect([months[0]!.incomeCents, months[0]!.spendingCents]).toEqual([0, 0]);
  });
});
