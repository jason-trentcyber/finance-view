import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type DbHandle } from "@/db/client";
import { accounts } from "@/db/schema";
import { ingest } from "@/ingest/ingest";
import { FakeNamingProvider } from "@/naming/provider";
import { correctTransaction } from "./corrections";
import { currentBudget, getBudgets, setBudget } from "./budgets";
import { loadLedger } from "./ledger";

// Everything here is invented.
let h: DbHandle;
beforeAll(async () => {
  h = await openTestDb();
  const base = { institution: "Invented Bank", class: "asset" as const, source: "synced" as const, lastUpdatedAt: new Date("2026-06-20T00:00:00Z") };
  await h.db.insert(accounts).values([
    { ...base, id: "chk", name: "Checking (invented)", type: "checking", sortOrder: 1 },
    { ...base, id: "card", name: "Card (invented)", type: "credit_card", class: "liability", sortOrder: 2 },
  ]);
  const t = (accountId: string, externalId: string, postedOn: string, amountCents: number, description: string) => ({ accountId, externalId, postedOn, amountCents, description, balanceCents: null });
  await ingest(
    h.db,
    {
      transactions: [
        t("card", "a", "2026-04-08", -310_00, "INVENTED GROCER 01"),
        t("card", "b", "2026-05-08", -350_00, "INVENTED GROCER 01"),
        t("card", "c", "2026-06-03", -100_00, "INVENTED GROCER 01"),
        t("card", "d", "2026-06-11", -50_00, "INVENTED GROCER 01"),
        t("card", "e", "2026-06-14", 20_00, "INVENTED GROCER 01"),
        t("card", "f", "2026-06-15", -61_00, "INVENTED UNKNOWN 77"),
        // The card is paid from checking: the same amount out of one and into the other.
        t("chk", "g", "2026-06-18", -500_00, "INVENTED CARD PAYMENT"),
        t("card", "h", "2026-06-18", 500_00, "PAYMENT THANK YOU"),
      ],
    },
    new FakeNamingProvider(),
  );
  const ledger = await loadLedger(h.db);
  const grocer = ledger.transactions.find((x) => x.originalDescription === "INVENTED GROCER 01")!;
  await correctTransaction(h.db, { transactionId: grocer.id, readableName: "Grocer", categoryId: "groceries", rule: { pattern: "INVENTED GROCER", match: "contains" } });
});
afterAll(async () => h.close());

const today = async (day: string) => ({ ...(await loadLedger(h.db)), today: day });
const line = (b: ReturnType<typeof currentBudget>, id: string) => b.lines.find((l) => l.categoryId === id)!;

describe("a category's monthly amount", () => {
  it("is set, changed and cleared, and a category never given one has none", async () => {
    expect(await getBudgets(h.db)).toEqual(new Map());
    await setBudget(h.db, { categoryId: "groceries", monthlyCents: 380_00 });
    await setBudget(h.db, { categoryId: "dining", monthlyCents: 90_00 });
    await setBudget(h.db, { categoryId: "groceries", monthlyCents: 400_00 });
    expect(await getBudgets(h.db)).toEqual(new Map([["groceries", 400_00], ["dining", 90_00]]));
    await setBudget(h.db, { categoryId: "dining", monthlyCents: null });
    expect(await getBudgets(h.db)).toEqual(new Map([["groceries", 400_00]]));
  });

  it("refuses a category that is not spending, and an amount that is not a positive whole number of cents", async () => {
    for (const categoryId of ["salary", "card-payment", "transfer", "loan-payment", "uncategorized", "no-such-category"]) {
      await expect(setBudget(h.db, { categoryId, monthlyCents: 100_00 })).rejects.toThrow();
    }
    for (const monthlyCents of [0, -5_00, 10.5, 1_000_000_01, Number.NaN]) {
      await expect(setBudget(h.db, { categoryId: "travel", monthlyCents })).rejects.toThrow();
    }
    await expect(setBudget(h.db, { categoryId: "travel", monthlyCents: 100_00, amountCents: 1 } as never)).rejects.toThrow();
    expect(await getBudgets(h.db)).toEqual(new Map([["groceries", 400_00]]));
  });
});

describe("the current month against the budgets, from the stored household", () => {
  it("counts the card's purchases less its refund, and neither side of the card payment", async () => {
    const b = currentBudget(await today("2026-06-20"), await getBudgets(h.db));
    expect(b.month).toBe("2026-06");
    expect(line(b, "groceries")).toMatchObject({ budgetCents: 400_00, spentCents: 130_00, leftCents: 270_00, over: false });
    // The payment is 500.00 on each side; were either counted, a spent figure or the uncategorised one would show it.
    expect(b.lines.reduce((s, l) => s + l.spentCents, 0)).toBe(130_00);
    expect(b.uncategorizedCents).toBe(61_00);
    expect([b.budgetedCents, b.spentOfBudgetedCents]).toEqual([400_00, 130_00]);
  });

  it("suggests the average of the complete months, not the month under way", async () => {
    // April 310.00 and May 350.00; June so far is 130.00 and would pull the average to 263.
    expect(line(currentBudget(await today("2026-06-20"), await getBudgets(h.db)), "groceries").suggestedCents).toBe(330_00);
  });

  it("starts each month at nothing spent", async () => {
    const b = currentBudget(await today("2026-07-01"), await getBudgets(h.db));
    expect(line(b, "groceries")).toMatchObject({ spentCents: 0, leftCents: 400_00 });
    expect(b.uncategorizedCents).toBe(0);
  });
});
