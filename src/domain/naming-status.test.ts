import { describe, expect, it } from "vitest";
import { isGuess, isWaitingForReview, namedBy, statusLabel } from "./naming-status";

// Issue #59, check 6: a guess reads as a guess, by text and not by colour alone. The browser check is in e2e/08-guesses.spec.ts.

describe("check 6: a guess that reads as certain", () => {
  it("a guessed row's list label differs from a rule-named and a hand-named row's", () => {
    expect(statusLabel("provider")).toBe("guess");
    expect(statusLabel("manual")).toBe("corrected");
    expect(statusLabel("rule")).toBeNull();
    expect(new Set([statusLabel("provider"), statusLabel("manual"), statusLabel("rule")]).size).toBe(3);
  });

  it("the edit dialog says in words how each was named", () => {
    const texts = (["provider", "rule", "manual", "needs_review"] as const).map(namedBy);
    expect(new Set(texts).size).toBe(4);
    expect(namedBy("provider")).toMatch(/guess/i);
    expect(namedBy("rule")).not.toMatch(/guess/i);
    expect(namedBy("manual")).not.toMatch(/guess/i);
  });

  it("a guess is not waiting for review, and only a guess is a guess", () => {
    expect(isGuess({ status: "provider" })).toBe(true);
    expect(isWaitingForReview({ status: "provider" })).toBe(false);
    for (const status of ["rule", "manual", "needs_review", null] as const) expect(isGuess({ status })).toBe(false);
    expect(isWaitingForReview({ status: "needs_review" })).toBe(true);
  });
});
