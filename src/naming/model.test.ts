import { describe, expect, it } from "vitest";
import { CompletionFailure, describeReport, ModelNamingProvider, type CompletionClient } from "./model";
import type { RenderedPrompt } from "./prompt";
import { FakeNamingProvider, InOrderProvider, MerchantListProvider } from "./provider";

// Issue #3: the provider that asks a model, with a stand-in for the model. Every description here is invented.

/** Answers every description it is asked about with a fixed name, and remembers what it was asked. */
class Scripted implements CompletionClient {
  readonly id = "scripted";
  readonly asked: string[][] = [];
  constructor(private readonly answer: (descriptions: string[], call: number) => string | Promise<string>) {}
  async complete(prompt: RenderedPrompt): Promise<string> {
    const descriptions = JSON.parse(prompt.user) as string[];
    this.asked.push(descriptions);
    return this.answer(descriptions, this.asked.length);
  }
}

const naming = (descriptions: string[]) => JSON.stringify(descriptions.map((d, k) => ({ i: k + 1, sure: !d.includes("UNREADABLE"), name: `Shop ${d.split(" ").at(-1)}`, category: "shopping" })));

describe("the model provider", () => {
  it("answers one suggestion per input, in order, and gives the same description the same answer", async () => {
    const client = new Scripted(naming);
    const provider = new ModelNamingProvider(client);
    const answers = await provider.suggest([{ description: "INVENTED SHOP A" }, { description: "UNREADABLE 77" }, { description: "INVENTED SHOP A" }, { description: "" }]);
    expect(answers).toEqual([{ confident: true, readableName: "Shop A", categoryId: "shopping" }, { confident: false }, { confident: true, readableName: "Shop A", categoryId: "shopping" }, { confident: false }]);
    // The repeated description and the empty one were not sent again.
    expect(client.asked).toEqual([["INVENTED SHOP A", "UNREADABLE 77"]]);
    expect(provider.report()).toEqual({ requests: 1, descriptions: 2, failures: [] });
  });

  it("sends at most 25 descriptions in a request", async () => {
    const client = new Scripted(naming);
    const provider = new ModelNamingProvider(client);
    const answers = await provider.suggest(Array.from({ length: 60 }, (_, i) => ({ description: `INVENTED SHOP ${i}` })));
    expect(client.asked.map((a) => a.length)).toEqual([25, 25, 10]);
    expect(answers.every((a) => a.confident)).toBe(true);
    expect(answers[59]).toEqual({ confident: true, readableName: "Shop 59", categoryId: "shopping" });
  });

  it("a request that fails, is refused or cannot be read names nothing and stops nothing: the other requests still count", async () => {
    const client = new Scripted((descriptions, call) => {
      if (call === 1) throw new CompletionFailure("HTTP 401");
      if (call === 2) return "I can't help with that request.";
      if (call === 3) throw new TypeError("INVENTED SECRET in an unexpected message");
      return naming(descriptions);
    });
    const provider = new ModelNamingProvider(client);
    const answers = await provider.suggest(Array.from({ length: 80 }, (_, i) => ({ description: `INVENTED SHOP ${i}` })));
    expect(answers.slice(0, 75).every((a) => !a.confident)).toBe(true);
    expect(answers.slice(75).every((a) => a.confident)).toBe(true);
    const report = provider.report();
    expect(report).toEqual({ requests: 4, descriptions: 80, failures: ["HTTP 401", "unreadable answer", "unexpected error (TypeError)"] });
    expect(describeReport(report)).toBe("hosted naming: 80 description(s) sent in 4 request(s), 3 with no usable answer (HTTP 401, unreadable answer, unexpected error (TypeError))");
    expect(describeReport(report)).not.toContain("INVENTED");
  });
});

describe("the order: the built-in list first, the model for what is left", () => {
  it("asks the model only about what the merchant list is not sure of, and keeps the list's answer", async () => {
    const client = new Scripted(naming);
    const provider = new InOrderProvider([new MerchantListProvider(), new ModelNamingProvider(client)]);
    const answers = await provider.suggest([{ description: "STARBUCKS STORE 08812" }, { description: "INVENTED SHOP A" }, { description: "UNREADABLE 77" }]);
    expect(answers).toEqual([{ confident: true, readableName: "Starbucks", categoryId: "dining" }, { confident: true, readableName: "Shop A", categoryId: "shopping" }, { confident: false }]);
    expect(client.asked).toEqual([["INVENTED SHOP A", "UNREADABLE 77"]]);
  });

  it("asks nobody further once everything is named, and is not sure when nobody is", async () => {
    const second = new FakeNamingProvider();
    const provider = new InOrderProvider([new FakeNamingProvider({ A: { confident: true, readableName: "A", categoryId: "shopping" } }), second]);
    expect(await provider.suggest([{ description: "A" }])).toEqual([{ confident: true, readableName: "A", categoryId: "shopping" }]);
    expect(second.calls).toEqual([]);
    expect(await provider.suggest([{ description: "B" }, { description: "A" }])).toEqual([{ confident: false }, { confident: true, readableName: "A", categoryId: "shopping" }]);
    expect(second.calls).toEqual([[{ description: "B" }]]);
  });
});
