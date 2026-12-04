import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, normalizeConfig } from "@/config/dashboard";
import type { LedgerAccount } from "@/domain/ledger";
import { buildDashboard } from "./dashboard";
import type { Ledger } from "./ledger";

const account = (id: string, cls: "asset" | "liability"): LedgerAccount => ({ id, name: id, institution: "Invented Bank", type: cls === "asset" ? "checking" : "credit_card", class: cls, source: "synced", lastUpdatedAt: "2026-06-30T12:00:00.000Z" }) as LedgerAccount;

const ledger = {
  today: "2026-06-30",
  accounts: [account("mine", "asset"), account("held-for-someone", "asset"), account("card", "liability")],
  balances: [
    { accountId: "mine", asOf: "2026-06-30", balanceCents: 1000_00, source: "statement" },
    { accountId: "held-for-someone", asOf: "2026-06-30", balanceCents: 400_00, source: "statement" },
    { accountId: "card", asOf: "2026-06-30", balanceCents: 250_00, source: "statement" },
  ],
  transactions: [{ id: 1, accountId: "held-for-someone", postedOn: "2026-06-10", amountCents: -40_00, originalDescription: "INVENTED GROCER", readableName: "Grocer", categoryId: "groceries", status: "manual", transferKind: null }],
  holdings: [],
} as unknown as Ledger;

const withLeftOut = (ids: string[]) => ({ ...DEFAULT_CONFIG, filter: { ...DEFAULT_CONFIG.filter, notInNetWorth: ids } });

describe("an account left out of net worth", () => {
  it("is not in net worth, assets or debts", () => {
    const all = buildDashboard(ledger, DEFAULT_CONFIG, []).netWorth.at(-1)!;
    expect([all.assetsCents, all.liabilitiesCents, all.netCents]).toEqual([1400_00, 250_00, 1150_00]);
    const without = buildDashboard(ledger, withLeftOut(["held-for-someone"]), []).netWorth.at(-1)!;
    expect([without.assetsCents, without.liabilitiesCents, without.netCents]).toEqual([1000_00, 250_00, 750_00]);
    const noCard = buildDashboard(ledger, withLeftOut(["card"]), []).netWorth.at(-1)!;
    expect([noCard.assetsCents, noCard.liabilitiesCents, noCard.netCents]).toEqual([1400_00, 0, 1400_00]);
  });

  it("keeps its row, marked as not counted, and its spending stays in cashflow", () => {
    const base = buildDashboard(ledger, DEFAULT_CONFIG, []);
    const d = buildDashboard(ledger, withLeftOut(["held-for-someone"]), []);
    expect(d.accountRows.map((r) => [r.account.id, r.inNetWorth])).toEqual([
      ["mine", true],
      ["held-for-someone", false],
      ["card", true],
    ]);
    expect(d.cashflow).toEqual(base.cashflow);
    expect(d.cashflow.at(-1)!.spendingCents).toBe(40_00);
  });

  it("is none for a configuration saved before the choice existed", () => {
    const old = { widgets: DEFAULT_CONFIG.widgets, filter: { accountIds: null, range: null } };
    expect(normalizeConfig(old).filter.notInNetWorth).toEqual([]);
  });
});