import { describe, expect, it } from "vitest";
import { findRule, normalizeDescription, ruleMatches, type RuleLike } from "./rules";

const rule = (id: number, pattern: string, extra: Partial<RuleLike> = {}): RuleLike => ({ id, pattern, match: "contains", readableName: pattern, categoryId: "shopping", origin: "seed", ...extra });

describe("naming rules", () => {
  it("ignores case, spacing and processor punctuation", () => {
    expect(normalizeDescription("  sq *Mrkt   STALL #7 ")).toBe("SQ MRKT STALL 7");
    expect(ruleMatches(rule(1, "SQ MRKT STALL"), "SQ *MRKT STALL 12")).toBe(true);
  });

  it("an exact rule matches only the whole description", () => {
    expect(ruleMatches(rule(1, "CAFE", { match: "exact" }), "CORNER CAFE")).toBe(false);
    expect(ruleMatches(rule(1, "corner cafe", { match: "exact" }), "CORNER  CAFE")).toBe(true);
  });

  it("a person's rule beats a seed rule, then exact beats contains, then the longer pattern, then the newer rule", () => {
    const rules = [rule(1, "SHOPRIVER"), rule(2, "SHOPRIVER MKTP"), rule(3, "RIVER", { origin: "user" })];
    expect(findRule(rules, "SHOPRIVER MKTP*123")!.id).toBe(3);
    expect(findRule(rules.slice(0, 2), "SHOPRIVER MKTP*123")!.id).toBe(2);
    expect(findRule([rule(4, "SHOPRIVER MKTP*1", { match: "exact" }), rule(5, "SHOPRIVER MKTP")], "SHOPRIVER MKTP*1")!.id).toBe(4);
    expect(findRule([rule(6, "ABC"), rule(7, "ABC")], "ABC")!.id).toBe(7);
    expect(findRule(rules, "UNRELATED")).toBeUndefined();
  });
});
