import { describe, expect, it } from "vitest";
import * as providerModule from "./provider";

// Milestone 2, check 4 said the fake provider was the only one. Issue #59 adds the built-in merchant list,
// which is naming by rules, and makes it the default. Still no model and no network.

describe("naming providers", () => {
  it("the merchant list and the fake are the only providers, and the merchant list is the default", () => {
    const classes = Object.entries(providerModule).filter(([, v]) => typeof v === "function" && /^class /.test(String(v)));
    expect(classes.map(([k]) => k).sort()).toEqual(["FakeNamingProvider", "MerchantListProvider"]);
    expect(providerModule.defaultNamingProvider()).toBeInstanceOf(providerModule.MerchantListProvider);
  });

  it("the fake provider is never sure unless a test gives it answers, and makes no request", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = () => {
      throw new Error("the fake provider made a network request");
    };
    try {
      expect(await new providerModule.FakeNamingProvider().suggest([{ description: "SQ *MRKT STALL 7" }])).toEqual([{ confident: false }]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("the default answers one suggestion per description, in order, sure only of a merchant it knows", async () => {
    const answers = await providerModule.defaultNamingProvider().suggest([{ description: "SQ *MRKT STALL 7" }, { description: "STARBUCKS STORE 08812" }, { description: "" }]);
    expect(answers).toEqual([{ confident: false }, { confident: true, readableName: "Starbucks", categoryId: "dining" }, { confident: false }]);
  });
});
