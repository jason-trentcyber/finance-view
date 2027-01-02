import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OPENROUTER_URL } from "./openrouter";
import * as providerModule from "./provider";

// Milestone 2, check 4 said the fake provider was the only one (ADR-0005 clause 5). ADR-0009 replaced that:
// no naming provider in the image calls a model or makes a network request, and a fixed list is allowed.
// ADR-0013 adds a provider that asks a model, for a private instance that opts in, and supersedes the test
// ADR-0009 named, which allowed two providers by name. What holds now is below.

const SRC = path.resolve(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [full] : [];
  });
}

describe("naming providers", () => {
  const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");
  const importsOf = (source: string) => [...source.matchAll(/^import [^;]*? from "([^"]+)";$/gm)].map((m) => m[1]!);
  const REQUEST = /\bfetch\(|XMLHttpRequest|WebSocket|node:(http|https|net|dns|tls)|from "(http|https|net|dns|tls)"|require\(/;
  const files = sourceFiles(SRC).map((file) => ({ file: path.relative(SRC, file).split(path.sep).join("/"), source: readFileSync(file, "utf8") }));

  it("ADR-0013: the naming providers in the code are these four, and only the hosted client can make a request", () => {
    const providers = files.flatMap(({ file, source }) => [...source.matchAll(/class (\w+)[^{]*\bimplements\b[^{]*\bNamingProvider\b/g)].map((m) => `${file}: ${m[1]}`));
    expect(providers.sort()).toEqual(["naming/model.ts: ModelNamingProvider", "naming/provider.ts: FakeNamingProvider", "naming/provider.ts: InOrderProvider", "naming/provider.ts: MerchantListProvider"]);

    // The fixed list, the fake and the in-order chain: nothing beyond their own modules, and no way to make a request (ADR-0009 decision 2).
    for (const file of ["naming/provider.ts", "naming/merchants.ts"]) {
      const imports = importsOf(read(file));
      expect(imports.every((i) => i === "@/domain/categories" || i === "./merchants"), `${file}: ${imports.join(", ")}`).toBe(true);
      expect(read(file), file).not.toMatch(REQUEST);
    }
    // The provider that asks a model, and its prompt and parser, make no request themselves: they are handed something that does.
    for (const file of ["naming/model.ts", "naming/prompt.ts"]) {
      const imports = importsOf(read(file));
      expect(imports.every((i) => i === "@/domain/categories" || i === "./prompt" || i === "./provider"), `${file}: ${imports.join(", ")}`).toBe(true);
      expect(read(file), file).not.toMatch(REQUEST);
    }
    // One file names the model's host and sends to it. The settings file is the only one that constructs its client.
    expect(files.filter((f) => /openrouter\.ai/i.test(f.source)).map((f) => f.file)).toEqual(["naming/openrouter.ts"]);
    expect(files.filter((f) => /new OpenRouterClient\(/.test(f.source)).map((f) => f.file)).toEqual(["naming/hosted.ts"]);
    expect(files.filter((f) => /new ModelNamingProvider\(/.test(f.source)).map((f) => f.file)).toEqual(["naming/hosted.ts"]);
  });

  it("ADR-0013: the hosted provider is reached only from the commands and the daily sync, which the demo's bundle leaves out", () => {
    const importers = (pattern: RegExp) => files.filter((f) => pattern.test(f.source)).map((f) => f.file).sort();
    // Whoever can end up holding the hosted provider, by any import, static or not.
    expect(importers(/["']@\/naming\/hosted["']|["']\.\/hosted["']/)).toEqual(["commands/import-statements.ts", "commands/name-waiting.ts", "commands/sync.ts", "ingest/auto-sync.ts"]);
    expect(importers(/["']@\/naming\/openrouter["']|["']\.\/openrouter["']/)).toEqual(["commands/import-statements.ts", "commands/name-waiting.ts", "commands/sync.ts", "ingest/auto-sync.ts", "naming/hosted.ts"]);
    // The commands are run by npm from scripts/, never by the app.
    expect(importers(/["']@\/commands\//)).toEqual([]);
    // The app reaches the daily sync in two places, each a dynamic import after the build flag is tested on the spot,
    // so the demo's build drops the import and everything behind it (scripts/check-container.sh looks for the host in the image).
    const viaSync = files.filter((f) => /["']@\/ingest\/auto-sync["']/.test(f.source));
    expect(viaSync.map((f) => f.file).sort()).toEqual(["instrumentation.ts", "server/household.ts"]);
    // The image check looks for the host the client really uses.
    expect(readFileSync(path.join(SRC, "..", "scripts", "check-container.sh"), "utf8")).toContain(new URL(OPENROUTER_URL).host.replace(".", "\\."));
    for (const { file, source } of viaSync) {
      const uses = [...source.matchAll(/^.*["']@\/ingest\/auto-sync["'].*$/gm)].map((m) => m[0]);
      for (const use of uses) expect(use, file).toMatch(/await import\("@\/ingest\/auto-sync"\)/);
      const guard = source.search(/process\.env\.NEXT_PUBLIC_FV_BUILD (!==|===) "demo"/);
      expect(guard, `${file}: the build flag is tested before the import`).toBeGreaterThan(-1);
      expect(guard).toBeLessThan(source.indexOf('import("@/ingest/auto-sync")'));
    }
  });

  it("the default is the merchant list, with no setting read and no request possible", () => {
    const classes = Object.entries(providerModule).filter(([, v]) => typeof v === "function" && /^class /.test(String(v)));
    expect(classes.map(([k]) => k).sort()).toEqual(["FakeNamingProvider", "InOrderProvider", "MerchantListProvider"]);
    expect(providerModule.defaultNamingProvider()).toBeInstanceOf(providerModule.MerchantListProvider);
    expect(read("naming/provider.ts")).not.toMatch(/process\.env/);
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
