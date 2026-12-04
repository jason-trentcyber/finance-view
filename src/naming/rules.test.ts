import { describe, expect, it } from "vitest";
import { findRule, normalizeDescription, ruleMatches, type RuleLike } from "./rules";

const rule = (id: number, pattern: string, extra: Partial<RuleLike> = {}): RuleLike => ({ id, pattern, match: "contains", readableName: pattern, categoryId: "shopping", origin: "seed", ...extra });

describe("naming rules", () => {
  it("ignores case, spacing and processor punctuation", () => {
    expect(normalizeDescription("  sq *Mrkt   STALL #7 ")).toBe("SQ MRKT STALL 7");
    expect(ruleMatches(rule(1, "SQ MRKT STALL"), "SQ *MRKT STALL 12", -100)).toBe(true);
  });

  it("an exact rule matches only the whole description", () => {
    expect(ruleMatches(rule(1, "CAFE", { match: "exact" }), "CORNER CAFE", -100)).toBe(false);
    expect(ruleMatches(rule(1, "corner cafe", { match: "exact" }), "CORNER  CAFE", -100)).toBe(true);
  });

  it("a person's rule beats a seed rule, then exact beats contains, then the longer pattern, then the newer rule", () => {
    const rules = [rule(1, "SHOPRIVER"), rule(2, "SHOPRIVER MKTP"), rule(3, "RIVER", { origin: "user" })];
    expect(findRule(rules, "SHOPRIVER MKTP*123", -100)!.id).toBe(3);
    expect(findRule(rules.slice(0, 2), "SHOPRIVER MKTP*123", -100)!.id).toBe(2);
    expect(findRule([rule(4, "SHOPRIVER MKTP*1", { match: "exact" }), rule(5, "SHOPRIVER MKTP")], "SHOPRIVER MKTP*1", -100)!.id).toBe(4);
    expect(findRule([rule(6, "ABC"), rule(7, "ABC")], "ABC", -100)!.id).toBe(7);
    expect(findRule(rules, "UNRELATED", -100)).toBeUndefined();
  });

  it("a rule for one amount names that amount only, and beats a rule for any amount", () => {
    const rent = rule(8, "ACH PAYAPP", { amountCents: -2200_00, origin: "user" });
    expect(ruleMatches(rent, "ACH PayApp 4471", -2200_00)).toBe(true);
    expect(ruleMatches(rent, "ACH PayApp 4471", -2200_01)).toBe(false);
    // The sign is part of the amount: money in of the same size is a different transaction.
    expect(ruleMatches(rent, "ACH PayApp 4471", 2200_00)).toBe(false);
    expect(ruleMatches(rule(9, "ACH PAYAPP", { amountCents: null }), "ACH PayApp 4471", -5)).toBe(true);

    const any = rule(10, "ACH PAYAPP 4471", { match: "exact", origin: "user" });
    expect(findRule([rent, any], "ACH PayApp 4471", -2200_00)!.id).toBe(8);
    expect(findRule([rent, any], "ACH PayApp 4471", -30_00)!.id).toBe(10);
    expect(findRule([rent], "ACH PayApp 4471", -30_00)).toBeUndefined();
    // A person's rule still comes first, with or without an amount.
    expect(findRule([rule(11, "ACH PAYAPP", { amountCents: -30_00 }), any], "ACH PayApp 4471", -30_00)!.id).toBe(10);
  });
});
