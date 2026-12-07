import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Issue #68, check 1: docs/private-instance.md names only commands and settings that exist.
// A command on the page that is not a script in package.json, or a setting that is not in
// env.example, is one the reader would type and get an error from.

const root = path.resolve(__dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

/** The text inside code: fenced blocks and `inline` spans. Commands and settings are only ever written there. */
export function codeOf(markdown: string): string[] {
  const fenced = [...markdown.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1]!);
  const prose = markdown.replace(/^```[^\n]*\n[\s\S]*?^```/gm, "");
  const inline = [...prose.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!);
  return [...fenced, ...inline];
}

/** Every npm script a piece of code runs: `npm run <name>`, plus the built-in shorthands `npm start` and `npm test`. */
export function npmScriptsIn(code: readonly string[]): string[] {
  const out = new Set<string>();
  for (const c of code) {
    for (const m of c.matchAll(/\bnpm\s+run\s+([\w:.-]+)/g)) out.add(m[1]!);
    for (const m of c.matchAll(/\bnpm\s+(start|test)\b/g)) out.add(m[1]!);
  }
  return [...out].sort();
}

/** Every environment variable a piece of code names: an upper-case word with an underscore in it. */
export function envNamesIn(code: readonly string[]): string[] {
  const out = new Set<string>();
  for (const c of code) for (const m of c.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) out.add(m[0]);
  return [...out].sort();
}

/** The settings env.example documents, whether commented out or not. */
export function envExampleNames(text: string): Set<string> {
  return new Set([...text.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]!));
}

describe("docs/private-instance.md", () => {
  const page = read("docs/private-instance.md");
  const code = codeOf(page);
  const scripts = Object.keys((JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts);
  const settings = envExampleNames(read("env.example"));

  it("runs only npm scripts that package.json defines", () => {
    const used = npmScriptsIn(code);
    // The page's own steps, so an extractor that finds nothing cannot pass.
    expect(used).toEqual(expect.arrayContaining(["build", "start", "sync", "simplefin:claim", "import:statements"]));
    expect(used.filter((s) => !scripts.includes(s))).toEqual([]);
  });

  it("names only environment variables that env.example documents", () => {
    const used = envNamesIn(code);
    expect(used).toEqual(expect.arrayContaining(["PGLITE_DIR", "FV_SEED_SYNTHETIC", "FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE"]));
    expect(used.filter((name) => !settings.has(name))).toEqual([]);
  });

  it("would fail on a command or a setting that does not exist", () => {
    const wrong = codeOf("Run `npm run sync:all`, then:\n\n```bash\nexport FINANCE_VIEW_DB_DIR=/srv/x\nnpm start\n```\n");
    expect(npmScriptsIn(wrong).filter((s) => !scripts.includes(s))).toEqual(["sync:all"]);
    expect(envNamesIn(wrong).filter((name) => !settings.has(name))).toEqual(["FINANCE_VIEW_DB_DIR"]);
  });
});
