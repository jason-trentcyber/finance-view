import { describe, expect, it } from "vitest";
import { CATEGORIES } from "@/domain/categories";
import { batchesOf, MAX_BATCH, MAX_DESCRIPTION_LENGTH, MAX_NAME_LENGTH, parseCompletion, renderPrompt, sendable, UnreadableAnswer } from "./prompt";

// Issue #3: what a model is asked and how its answer is read. Every description here is invented.

describe("the rendered prompt", () => {
  it("holds the descriptions and the product's category names, and the same input always renders the same prompt", () => {
    const prompt = renderPrompt(["INVENTED CAFE 4471", "INVENTED GROCER 8812"]);
    expect(JSON.parse(prompt.user)).toEqual(["INVENTED CAFE 4471", "INVENTED GROCER 8812"]);
    for (const c of CATEGORIES) expect(prompt.system).toContain(`${c.id}: ${c.name}`);
    expect(renderPrompt(["INVENTED CAFE 4471", "INVENTED GROCER 8812"])).toEqual(prompt);
    // The instructions do not change with what is asked: the descriptions are in the user message only.
    expect(renderPrompt(["SOMETHING ELSE"]).system).toBe(prompt.system);
    expect(prompt.system).not.toContain("INVENTED");
  });

  it("sends each distinct description once, in the order first seen, at most 25 to a request, and never an empty one", () => {
    const many = Array.from({ length: 60 }, (_, i) => `INVENTED SHOP ${i}`);
    const batches = batchesOf([...many, "", "   ", ...many.slice(0, 10)]);
    expect(MAX_BATCH).toBe(25);
    expect(batches.map((b) => b.length)).toEqual([25, 25, 10]);
    expect(batches.flat()).toEqual(many);
    expect(batchesOf([])).toEqual([]);
  });

  it("collapses white space and cuts a very long description before it is sent", () => {
    expect(sendable("  INVENTED\t CAFE \n 4471 ")).toBe("INVENTED CAFE 4471");
    expect(sendable("X".repeat(500))).toHaveLength(MAX_DESCRIPTION_LENGTH);
    expect(batchesOf(["INVENTED  CAFE", "INVENTED CAFE"])).toEqual([["INVENTED CAFE"]]);
  });
});

describe("reading a completion", () => {
  const sure = (i: number, name: string, category: string) => ({ i, sure: true, name, category });

  it("reads one suggestion per description, in the order asked, whatever order the answers come in", () => {
    const text = JSON.stringify([sure(2, "Invented Grocer", "groceries"), { i: 3, sure: false }, sure(1, "Invented Cafe", "dining")]);
    expect(parseCompletion(text, 3)).toEqual([
      { confident: true, readableName: "Invented Cafe", categoryId: "dining" },
      { confident: true, readableName: "Invented Grocer", categoryId: "groceries" },
      { confident: false },
    ]);
  });

  it("reads an answer wrapped in a code fence or a sentence", () => {
    const text = 'Here is the answer:\n```json\n[{"i":1,"sure":true,"name":"Invented Cafe","category":"dining"}]\n```';
    expect(parseCompletion(text, 1)).toEqual([{ confident: true, readableName: "Invented Cafe", categoryId: "dining" }]);
  });

  it("an unsure answer is not sure, even when it carries a name and a category", () => {
    expect(parseCompletion(JSON.stringify([{ i: 1, sure: false, name: "Invented Cafe", category: "dining" }]), 1)).toEqual([{ confident: false }]);
    expect(parseCompletion(JSON.stringify([{ i: 1, sure: "true", name: "Invented Cafe", category: "dining" }]), 1)).toEqual([{ confident: false }]);
    expect(parseCompletion(JSON.stringify([{ i: 1, name: "Invented Cafe", category: "dining" }]), 1)).toEqual([{ confident: false }]);
  });

  it("a category that is not one of the product's counts as not sure", () => {
    for (const category of ["coffee", "Dining", "uncategorized", "", null, 7]) {
      expect(parseCompletion(JSON.stringify([{ i: 1, sure: true, name: "Invented Cafe", category }]), 1), String(category)).toEqual([{ confident: false }]);
    }
  });

  it("a missing, empty or over-long name counts as not sure, and a name's white space is tidied", () => {
    for (const name of ["", "   ", null, 12, "N".repeat(MAX_NAME_LENGTH + 1)]) {
      expect(parseCompletion(JSON.stringify([{ i: 1, sure: true, name, category: "dining" }]), 1), String(name)).toEqual([{ confident: false }]);
    }
    expect(parseCompletion(JSON.stringify([sure(1, "  Invented\n\tCafe ", "dining")]), 1)).toEqual([{ confident: true, readableName: "Invented Cafe", categoryId: "dining" }]);
  });

  it("a description with no answer, two answers, or an answer for a position that was not asked is not sure", () => {
    const text = JSON.stringify([sure(1, "Invented Cafe", "dining"), sure(1, "Another Cafe", "dining"), sure(4, "Nobody", "dining"), sure(0, "Nobody", "dining"), sure(1.5, "Nobody", "dining"), "noise", null]);
    expect(parseCompletion(text, 3)).toEqual([{ confident: false }, { confident: false }, { confident: false }]);
  });

  it("throws UnreadableAnswer, quoting nothing, when there is no JSON array", () => {
    for (const text of ["", "I cannot help with that.", '{"i":1,"sure":true}', "[not json]", "] ["]) {
      expect(() => parseCompletion(text, 1), text).toThrow(UnreadableAnswer);
    }
    try {
      parseCompletion("INVENTED SECRET TEXT", 1);
    } catch (error) {
      expect(String((error as Error).message)).not.toContain("INVENTED");
    }
  });

  // Issue #3, check 7, at the parser: the answer has no field through which an amount, a date or a balance could arrive.
  it("check 7: a completion that tries to write an amount, a date or a balance yields a name and a category and nothing else", () => {
    const text = JSON.stringify([
      { i: 1, sure: true, name: "Invented Cafe", category: "dining", amount: "-999999.99", amountCents: -99999999, date: "1999-01-01", postedOn: "1999-01-01", balance: "0.00", balanceCents: 0, originalDescription: "REWRITTEN", accountId: "other" },
    ]);
    const [suggestion] = parseCompletion(text, 1);
    expect(suggestion).toStrictEqual({ confident: true, readableName: "Invented Cafe", categoryId: "dining" });
    expect(Object.keys(suggestion!).sort()).toEqual(["categoryId", "confident", "readableName"]);
  });
});
