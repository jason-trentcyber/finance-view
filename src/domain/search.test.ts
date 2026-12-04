import { describe, expect, it } from "vitest";
import { amountQuery, matchesSearch } from "./search";

const tx = (amountCents: number, originalDescription = "INVENTED LANDLORD", readableName: string | null = null) => ({ amountCents, originalDescription, readableName });

describe("searching transactions", () => {
  it("reads an amount with or without a dollar sign, commas and cents", () => {
    expect(amountQuery("$700")).toEqual({ fromCents: 700_00, toCents: 700_99 });
    expect(amountQuery(" 700 ")).toEqual({ fromCents: 700_00, toCents: 700_99 });
    expect(amountQuery("-$2,200.00")).toEqual({ fromCents: 2200_00, toCents: 2200_00 });
    expect(amountQuery("12.5")).toEqual({ fromCents: 12_50, toCents: 12_50 });
    for (const q of ["rent", "700 rent", "7,00", "1.234", "", "$"]) expect(amountQuery(q), q).toBeNull();
  });

  it("finds an amount in either direction, and whole dollars with any cents", () => {
    expect(matchesSearch(tx(-700_00), "$700")).toBe(true);
    expect(matchesSearch(tx(700_00), "700")).toBe(true);
    expect(matchesSearch(tx(-700_45), "700")).toBe(true);
    expect(matchesSearch(tx(-700_45), "700.00")).toBe(false);
    expect(matchesSearch(tx(-7000_00), "700")).toBe(false);
    expect(matchesSearch(tx(-70_00), "700")).toBe(false);
  });

  it("still finds names and bank descriptions, including a number in the description", () => {
    expect(matchesSearch(tx(-5_00), "landlord")).toBe(true);
    expect(matchesSearch(tx(-5_00, "X", "Elise rent"), "elise")).toBe(true);
    expect(matchesSearch(tx(-5_00, "ACH 700 REF"), "700")).toBe(true);
    expect(matchesSearch(tx(-5_00), "grocer")).toBe(false);
    expect(matchesSearch(tx(-5_00), "")).toBe(true);
  });
});
