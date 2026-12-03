import { describe, expect, it } from "vitest";
import { monthsBetween } from "@/domain/dates";
import { generateHousehold, AS_OF, START } from "./household";

const h = generateHousehold();

describe("synthetic household", () => {
  it("is deterministic: the same seed gives the same household", () => {
    expect(JSON.stringify(generateHousehold())).toBe(JSON.stringify(h));
  });

  it("a different seed gives different amounts but the same shape", () => {
    const other = generateHousehold(7);
    expect(JSON.stringify(other.transactions)).not.toBe(JSON.stringify(h.transactions));
    expect(other.accounts.map((a) => a.id)).toEqual(h.accounts.map((a) => a.id));
  });

  it("covers at least 13 months", () => {
    const months = monthsBetween(START, AS_OF);
    expect(months.length).toBeGreaterThanOrEqual(13);
    const txMonths = new Set(h.transactions.map((t) => t.postedOn.slice(0, 7)));
    for (const m of months) expect(txMonths.has(m), m).toBe(true);
  });

  it("has the required accounts", () => {
    const byType = (t: string) => h.accounts.filter((a) => a.type === t);
    expect(byType("checking").length + byType("savings").length).toBe(2);
    expect(byType("credit_card")).toHaveLength(2);
    expect(byType("brokerage")).toHaveLength(1);
    expect(byType("retirement")).toHaveLength(1);
    for (const t of ["property", "mortgage", "loan"]) {
      expect(byType(t)).toHaveLength(1);
      expect(byType(t)[0]!.source).toBe("manual");
    }
    expect(h.holdings.some((x) => x.accountId === "brokerage" && x.symbol !== "CASH")).toBe(true);
  });

  it("includes transfers, card payments, refunds, contributions and changing and stopping subscriptions", () => {
    const has = (re: RegExp) => h.transactions.some((t) => re.test(t.description));
    expect(has(/ONLINE TRANSFER TO SAV/)).toBe(true);
    expect(has(/HARBOR CARD AUTOPAY/)).toBe(true);
    expect(has(/AUTOPAY PAYMENT - THANK YOU/)).toBe(true);
    expect(has(/REFUND/)).toBe(true);
    expect(has(/LANTERN INVEST ACH CONTRIB/)).toBe(true);
    // Issue #6: income and a fee posted inside the brokerage, none of it in the flat-price month.
    const inside = h.transactions.filter((t) => t.accountId === "brokerage" && !/ACH DEPOSIT/.test(t.description));
    expect(inside.filter((t) => t.amountCents > 0).length).toBe(h.facts.brokerageDividends.dates.length);
    expect(inside.filter((t) => t.amountCents < 0).map((t) => t.description)).toEqual([h.facts.brokerageFee.description]);
    expect(inside.some((t) => t.postedOn.startsWith(h.facts.flatPriceMonth))).toBe(false);

    const sf = h.transactions.filter((t) => t.description === h.facts.priceChange.description);
    expect(new Set(sf.map((t) => t.amountCents))).toEqual(new Set([-h.facts.priceChange.fromCents, -h.facts.priceChange.toCents]));

    const gym = h.transactions.filter((t) => t.description === h.facts.stoppedSubscription.description);
    expect(gym.at(-1)!.postedOn).toBe(h.facts.stoppedSubscription.lastCharge);
    expect(gym.length).toBeGreaterThanOrEqual(6);
  });

  it("checking's reported running balance agrees with its statements", () => {
    const stmts = h.balances.filter((b) => b.accountId === "checking");
    for (const s of stmts.slice(1)) {
      const last = h.transactions.filter((t) => t.accountId === "checking" && t.postedOn <= s.asOf).at(-1)!;
      expect(last.balanceCents).toBe(s.balanceCents);
    }
    expect(Math.min(...h.transactions.filter((t) => t.accountId === "checking").map((t) => t.balanceCents!))).toBeGreaterThan(0);
  });

  it("every card statement is paid in full from checking", () => {
    const stmts = h.balances.filter((b) => b.accountId === "card-everyday");
    for (const s of stmts.slice(0, -1)) {
      const paid = h.transactions.find((t) => t.accountId === "checking" && /HARBOR CARD AUTOPAY/.test(t.description) && t.postedOn > s.asOf);
      expect(paid?.amountCents).toBe(-s.balanceCents);
    }
  });

  it("brokerage value equals the sum of its holdings at every valuation", () => {
    for (const b of h.balances.filter((x) => x.accountId === "brokerage")) {
      const sum = h.holdings.filter((x) => x.accountId === "brokerage" && x.asOf === b.asOf).reduce((s, x) => s + x.valueCents, 0);
      expect(sum).toBe(b.balanceCents);
    }
  });

  it("has a stale account and descriptions no rule matches", () => {
    const stale = h.accounts.find((a) => a.id === h.facts.staleAccountId)!;
    expect(stale.lastUpdatedAt < `${AS_OF}`).toBe(true);
    for (const d of h.facts.unmatchedDescriptions) {
      expect(h.rules.some((r) => d.toUpperCase().includes(r.pattern))).toBe(false);
    }
  });

  it("contains no transaction after the household's today", () => {
    expect(h.transactions.every((t) => t.postedOn <= AS_OF)).toBe(true);
    expect(h.balances.every((b) => b.asOf <= AS_OF)).toBe(true);
  });
});
