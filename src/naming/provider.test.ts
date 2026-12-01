import { describe, expect, it } from "vitest";
import * as providerModule from "./provider";

// Milestone 2, check 4: the fake naming provider is the only provider there is.

describe("naming providers", () => {
  it("the fake provider is the only one, and the default", () => {
    const classes = Object.entries(providerModule).filter(([, v]) => typeof v === "function" && /^class /.test(String(v)));
    expect(classes.map(([k]) => k)).toEqual(["FakeNamingProvider"]);
    expect(providerModule.defaultNamingProvider()).toBeInstanceOf(providerModule.FakeNamingProvider);
  });

  it("the fake provider is never sure unless a test gives it answers, and makes no request", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = () => {
      throw new Error("the fake provider made a network request");
    };
    try {
      expect(await providerModule.defaultNamingProvider().suggest([{ description: "SQ *MRKT STALL 7" }])).toEqual([{ confident: false }]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
