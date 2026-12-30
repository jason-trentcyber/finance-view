import { describe, expect, it } from "vitest";
import { getCategory } from "@/domain/categories";
import { MAX_DESCRIPTION_LENGTH, MAX_NAME_LENGTH, sendable } from "@/naming/prompt";
import { MerchantListProvider } from "@/naming/provider";
import { GOLDEN, isUncertain, type NamedExample } from "./golden";

// Issue #3, check 1: a synthetic golden set of at least 60 raw bank descriptions with the expected readable
// name and category, at least 15 of them labelled uncertain.

const namedExamples = GOLDEN.filter((g): g is NamedExample => !isUncertain(g));
const uncertainExamples = GOLDEN.filter(isUncertain);

describe("check 1: the golden set", () => {
  it("has at least 60 descriptions, at least 15 of them labelled uncertain", () => {
    expect(GOLDEN.length).toBeGreaterThanOrEqual(60);
    expect(uncertainExamples.length).toBeGreaterThanOrEqual(15);
    expect(namedExamples.length + uncertainExamples.length).toBe(GOLDEN.length);
  });

  it("gives every other example a readable name within the product's limit and one of the product's spending categories", () => {
    for (const g of namedExamples) {
      expect(g.name.trim(), g.description).toBe(g.name);
      expect(g.name.length, g.description).toBeGreaterThan(0);
      expect(g.name.length, g.description).toBeLessThanOrEqual(MAX_NAME_LENGTH);
      expect(getCategory(g.categoryId)?.kind, g.description).toBe("spending");
      for (const other of g.alsoAccepted ?? []) expect(other, g.description).not.toBe(g.name);
    }
  });

  it("says, for every uncertain example, why a careful person could not attribute it", () => {
    for (const g of uncertainExamples) expect(g.uncertain.length, g.description).toBeGreaterThan(10);
  });

  it("holds each description once, as it would be sent", () => {
    const sent = GOLDEN.map((g) => sendable(g.description));
    expect(new Set(sent).size).toBe(GOLDEN.length);
    for (const g of GOLDEN) {
      expect(sendable(g.description), g.description).toBe(g.description);
      expect(g.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH);
    }
  });

  it("is the model's share: the built-in merchant list names none of it, so none of it would be kept from a model", async () => {
    const answers = await new MerchantListProvider().suggest(GOLDEN.map((g) => ({ description: g.description })));
    expect(GOLDEN.filter((_, i) => answers[i]?.confident).map((g) => g.description)).toEqual([]);
  });
});
