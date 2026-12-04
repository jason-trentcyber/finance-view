import { describe, expect, it } from "vitest";
import { accountValues } from "./investments";
import type { LedgerBalance, LedgerHolding } from "./ledger";

const holding = (accountId: string, asOf: string, symbol: string, valueCents: number): LedgerHolding =>
  ({ accountId, asOf, symbol, name: symbol, assetClass: "us_equity", quantity: 1, priceCents: valueCents, valueCents }) as LedgerHolding;
const balance = (accountId: string, asOf: string, balanceCents: number): LedgerBalance => ({ accountId, asOf, balanceCents, source: "statement" });

describe("what an investment account is worth now", () => {
  const holdings = [holding("a", "2026-03-31", "AAA", 100_00), holding("a", "2026-06-30", "AAA", 120_00), holding("a", "2026-06-30", "CASH", 5_00)];
  const balances = [balance("a", "2026-06-30", 999_00), balance("b", "2026-05-31", 300_00), balance("b", "2026-06-30", 310_00)];

  it("is its latest holdings where it has any", () => {
    expect(accountValues(["a"], holdings, balances)).toEqual([{ accountId: "a", valueCents: 125_00, asOf: "2026-06-30", from: "holdings" }]);
  });

  it("is its latest balance when no holdings have arrived for it", () => {
    expect(accountValues(["b"], holdings, balances)).toEqual([{ accountId: "b", valueCents: 310_00, asOf: "2026-06-30", from: "balance" }]);
  });

  it("is nothing, and says so, when it has neither", () => {
    expect(accountValues(["c"], holdings, balances)).toEqual([{ accountId: "c", valueCents: 0, asOf: null, from: "none" }]);
  });

  it("adds up across accounts of both kinds", () => {
    expect(accountValues(["a", "b", "c"], holdings, balances).reduce((s, v) => s + v.valueCents, 0)).toBe(435_00);
  });
});