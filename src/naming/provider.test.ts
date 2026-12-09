import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as providerModule from "./provider";

// Milestone 2, check 4 said the fake provider was the only one (ADR-0005 clause 5). ADR-0009 replaces that:
// no naming provider in the image calls a model or makes a network request, and a fixed list is allowed.

const SRC = path.resolve(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [full] : [];
  });
}

describe("naming providers", () => {
  it("ADR-0009: every naming provider in the code is a fixed list or the fake, and none can make a request", () => {
    const providers = sourceFiles(SRC).flatMap((file) => {
      const source = readFileSync(file, "utf8");
      return [...source.matchAll(/class (\w+)[^{]*\bimplements\b[^{]*\bNamingProvider\b/g)].map((m) => ({ file: path.relative(SRC, file), name: m[1]!, source }));
    });
    expect(providers.map((p) => `${p.file}: ${p.name}`).sort()).toEqual(["naming/provider.ts: FakeNamingProvider", "naming/provider.ts: MerchantListProvider"]);

    // The list the merchant provider answers from, and the file every provider lives in.
    for (const file of ["naming/provider.ts", "naming/merchants.ts"]) {
      const source = readFileSync(path.join(SRC, file), "utf8");
      const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]);
      expect(imports.every((i) => i === "@/domain/categories" || i === "./merchants"), `${file}: ${imports.join(", ")}`).toBe(true);
      expect(source, file).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|node:(http|https|net|dns|tls)|from "(http|https|net|dns|tls)"|require\(/);
    }
  });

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
