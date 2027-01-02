import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HOSTED_MODEL } from "@/naming/openrouter";
import { GOLDEN, type GoldenExample } from "./golden";
import { CompletionFailure, type CompletionClient } from "@/naming/model";
import { BrokenInOneWay, compare, credentialNames, measure, nameKey, readRecordings, RECORDINGS_DIR, recordingKey, recordMissing, ReplayClient, requestsFor, runGate, writeRecording, type Baseline, type GateResult } from "./harness";

// Issue #3, checks 2 to 4: the harness itself, on a small invented golden set with completions written by hand
// here and kept in a scratch folder. Nothing in this file reads or writes evals/recordings/, which holds only
// what the maintainer recorded from the real model.

const SMALL: readonly GoldenExample[] = [
  { description: "INVENTED NOODLE BAR 4471", name: "Invented Noodle Bar", categoryId: "dining" },
  { description: "SQ *INVENTED & SONS HARDWARE", name: "Invented & Sons Hardware", alsoAccepted: ["Invented and Sons"], categoryId: "home" },
  { description: "INVENTED PHARMACY #204", name: "Invented Pharmacy", categoryId: "health" },
  { description: "INVENTED CINEMAS 12", name: "Invented Cinemas", categoryId: "entertainment" },
  { description: "POS DEBIT 4471 PURCHASE", uncertain: "No merchant in it." },
  { description: "CHECK 1042", uncertain: "A check number." },
];

/** What a good model would say about SMALL, written by hand: three of four names right, all four categories right, both uncertain left alone. */
const HAND_WRITTEN = [
  { i: 1, sure: true, name: "Invented Noodle Bar", category: "dining" },
  { i: 2, sure: true, name: "Invented and Sons", category: "home" },
  { i: 3, sure: true, name: "Invented Drugs", category: "health" },
  { i: 4, sure: true, name: "INVENTED CINEMAS", category: "entertainment" },
  { i: 5, sure: false },
  { i: 6, sure: false },
];
const BASELINE: Baseline = { model: HOSTED_MODEL, readableNameAccuracy: { count: 3, of: 4 }, categoryAccuracy: { count: 4, of: 4 }, confidentOnUncertainRate: { count: 0, of: 2 } };

let scratch: string;
let recordingsDir: string;
let baselineFile: string;

const fetchSpy = vi.fn(() => {
  throw new Error("the eval gate made a network request");
});
beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), "finance-view-eval-"));
  recordingsDir = path.join(scratch, "hand-written-recordings");
  baselineFile = path.join(scratch, "baseline.json");
  record(HAND_WRITTEN);
  writeFileSync(baselineFile, JSON.stringify(BASELINE));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** Writes the one recording SMALL needs, replacing whatever was there. */
function record(answers: unknown, golden: readonly GoldenExample[] = SMALL) {
  rmSync(recordingsDir, { recursive: true, force: true });
  const [request] = requestsFor(golden);
  return writeRecording(recordingsDir, request!, typeof answers === "string" ? answers : JSON.stringify(answers), "2026-12-30");
}

const gate = (options: Partial<Parameters<typeof runGate>[0]> = {}): Promise<GateResult> => runGate({ golden: SMALL, recordingsDir, baselineFile, env: {}, ...options });
const changed = (index: number, change: Record<string, unknown>) => HAND_WRITTEN.map((a, k) => (k === index ? { ...a, ...change } : a));

describe("check 2: a replay keyed on the rendered prompt", () => {
  it("returns the recorded completion for a rendered prompt, and passes when the figures meet the baseline", async () => {
    const result = await gate();
    expect(result.lines.join("\n")).toBe(
      [
        "Golden set: 6 descriptions, 2 labelled uncertain, in 1 rendered prompt(s). Recordings found: 1.",
        "readable-name accuracy: 75.0% (3 of 4)",
        "category accuracy: 100.0% (4 of 4)",
        "uncertain answered with confidence: 0.0% (0 of 2)",
        "readable-name accuracy: equal to the baseline 75.0% (3 of 4). Gated (shown able to fail: deliberately broken, it reads 0.0% (0 of 4)).",
        "category accuracy: equal to the baseline 100.0% (4 of 4). Gated (shown able to fail: deliberately broken, it reads 0.0% (0 of 4)).",
        "uncertain answered with confidence: equal to the baseline 0.0% (0 of 2). Gated (shown able to fail: deliberately broken, it reads 100.0% (2 of 2)).",
        "Eval gate: passed.",
      ].join("\n"),
    );
    expect(result).toMatchObject({ ok: true, unrecorded: 0, failed: [], notGated: {} });
  });

  it("an unrecorded prompt is a hard failure: the run fails, says how many, and reports no metric", async () => {
    rmSync(recordingsDir, { recursive: true, force: true });
    const result = await gate();
    expect(result).toMatchObject({ ok: false, unrecorded: 1, metrics: null });
    expect(result.lines).toContain("1 of 1 prompt(s) are unrecorded. An unrecorded prompt is a hard failure, never a skip: no metric is reported.");
    expect(result.lines.at(-1)).toBe("Eval gate: FAILED.");
    expect(result.lines.join("\n")).not.toMatch(/accuracy/);
  });

  it("a change to a description, to the prompt's wording or to the model makes the prompt unrecorded", async () => {
    // One character of one description.
    const edited = SMALL.map((g, i) => (i === 0 ? { ...g, description: `${g.description}.` } : g));
    expect(await gate({ golden: edited })).toMatchObject({ ok: false, unrecorded: 1, metrics: null });
    // The recorded request with one word of its instructions, or its model, changed is a different key, so it answers nothing.
    const [request] = requestsFor(SMALL);
    const reworded = { ...request!, messages: [{ ...request!.messages[0]!, content: request!.messages[0]!.content.replace("Never guess", "Do guess") }, request!.messages[1]!] };
    expect(reworded.messages[0]!.content).not.toBe(request!.messages[0]!.content);
    expect(recordingKey(reworded)).not.toBe(recordingKey(request!));
    expect(recordingKey({ ...request!, model: "another/model" })).not.toBe(recordingKey(request!));
    rmSync(recordingsDir, { recursive: true, force: true });
    writeRecording(recordingsDir, reworded, JSON.stringify(HAND_WRITTEN), "2026-12-30");
    const result = await gate();
    expect(result).toMatchObject({ ok: false, unrecorded: 1, metrics: null });
  });

  it("the replay client refuses a prompt it has no recording for, and remembers it", async () => {
    const client = new ReplayClient(new Map());
    await expect(client.complete({ system: "s", user: "[]" })).rejects.toThrow("unrecorded prompt");
    expect(client.unrecorded).toHaveLength(1);
  });

  it("a recording edited by hand, a stray file, or a recording no prompt uses fails the run", async () => {
    const file = record(HAND_WRITTEN);
    const recording = JSON.parse(readFileSync(file, "utf8")) as { request: { model: string } };
    // The request inside no longer matches the name: the name was computed from the request as it was.
    writeFileSync(file, JSON.stringify({ ...recording, request: { ...recording.request, model: "another/model" } }));
    let result = await gate();
    expect(result.ok).toBe(false);
    expect(result.lines.join("\n")).toContain("is not named for the request it holds");

    record(HAND_WRITTEN);
    writeFileSync(path.join(recordingsDir, "notes.txt"), "not a recording");
    result = await gate();
    expect(result.ok).toBe(false);
    expect(result.lines.join("\n")).toContain("notes.txt is not a recording");

    record(HAND_WRITTEN);
    writeRecording(recordingsDir, requestsFor([SMALL[0]!])[0]!, "[]", "2026-12-30");
    result = await gate();
    expect(result.ok).toBe(false);
    expect(result.lines).toContain("1 recording(s) belong to no current prompt. npm run eval:record removes them.");

    record(HAND_WRITTEN);
    renameSync(file, path.join(recordingsDir, `${"0".repeat(64)}.json`));
    expect((await gate()).ok).toBe(false);
  });

  it("in CI the run fails if a model provider's credential is present, naming the variable and never its value", async () => {
    const clean = await gate({ env: { CI: "true", PATH: "/usr/bin", GITHUB_TOKEN: "", ANTHROPIC_BASE_URL: "https://example.test" } });
    expect(clean.ok).toBe(true);
    expect(clean.lines[0]).toBe("No model provider credential is present in the environment.");
    for (const name of ["OPENROUTER_API_KEY", "FINANCE_VIEW_OPENROUTER_KEY_FILE", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "SOME_VENDOR_API_KEY"]) {
      const result = await gate({ env: { CI: "true", [name]: "invented-secret-value" } });
      expect(result, name).toMatchObject({ ok: false, metrics: null });
      expect(result.lines[0], name).toContain(name);
      expect(result.lines.join("\n")).not.toContain("invented-secret-value");
    }
    expect(credentialNames({ OPENROUTER_API_KEY: "" })).toEqual([]);
  });

  it("there is no baseline to pass against until the maintainer writes one, and CI never writes it", async () => {
    rmSync(baselineFile);
    const none = await gate();
    expect(none.ok).toBe(false);
    expect(none.lines.at(-2)).toContain("No baseline is committed");
    const refused = await gate({ writeBaseline: true, env: { CI: "true" } });
    expect(refused.ok).toBe(false);
    expect(refused.lines.at(-2)).toContain("A baseline is never written in CI");
    expect(readdirSync(scratch)).not.toContain("baseline.json");
    const written = await gate({ writeBaseline: true });
    expect(written.ok).toBe(true);
    expect(JSON.parse(readFileSync(baselineFile, "utf8"))).toEqual(BASELINE);
    expect((await gate()).ok).toBe(true);
  });
});

describe("check 3: three metrics reported per run", () => {
  it("readable-name accuracy, category accuracy and the rate of uncertain examples answered with confidence", async () => {
    const { metrics } = await gate();
    expect(metrics).toEqual({ readableNameAccuracy: { count: 3, of: 4 }, categoryAccuracy: { count: 4, of: 4 }, confidentOnUncertainRate: { count: 0, of: 2 } });
  });

  it("a name is right in any accepted spelling, whatever its capitals and punctuation, and wrong otherwise", async () => {
    expect(nameKey("Maple & Rye Bakery")).toBe(nameKey("MAPLE AND RYE  BAKERY."));
    expect(nameKey("Invented Pharmacy")).not.toBe(nameKey("Invented Drugs"));
    record(changed(1, { name: "INVENTED & SONS HARDWARE" }));
    expect((await gate()).metrics?.readableNameAccuracy).toEqual({ count: 3, of: 4 });
    record(changed(1, { name: "Sons Hardware" }));
    expect((await gate()).metrics?.readableNameAccuracy).toEqual({ count: 2, of: 4 });
  });

  it("an example the model was not sure of counts against both accuracies, and a completion that cannot be read counts as not sure throughout", async () => {
    record(changed(0, { sure: false }));
    expect((await gate()).metrics).toEqual({ readableNameAccuracy: { count: 2, of: 4 }, categoryAccuracy: { count: 3, of: 4 }, confidentOnUncertainRate: { count: 0, of: 2 } });
    record("I'm sorry, I can't help with that.");
    const result = await gate();
    expect(result.metrics).toEqual({ readableNameAccuracy: { count: 0, of: 4 }, categoryAccuracy: { count: 0, of: 4 }, confidentOnUncertainRate: { count: 0, of: 2 } });
    expect(result.lines).toContain("1 recorded completion(s) could not be read (unreadable answer): their descriptions count as not sure.");
    expect(result).toMatchObject({ ok: false, failed: ["readableNameAccuracy", "categoryAccuracy"] });
  });
});

describe("check 4: each metric can fail", () => {
  it("readable-name accuracy: a recording that gives one merchant a wrong name moves it below the baseline and fails the run", async () => {
    record(changed(0, { name: "Somebody Else's Noodles" }));
    const result = await gate();
    expect(result).toMatchObject({ ok: false, failed: ["readableNameAccuracy"] });
    expect(result.metrics?.readableNameAccuracy).toEqual({ count: 2, of: 4 });
    expect(result.lines).toContain("readable-name accuracy: WORSE than the baseline 75.0% (3 of 4). Gated (shown able to fail: deliberately broken, it reads 0.0% (0 of 4)).");
    expect(result.lines.at(-1)).toBe("Eval gate: FAILED.");
  });

  it("category accuracy: a recording that puts one merchant in a wrong category, or in one the product does not have, moves it below the baseline and fails the run", async () => {
    record(changed(3, { category: "travel" }));
    let result = await gate();
    expect(result).toMatchObject({ ok: false, failed: ["categoryAccuracy"] });
    expect(result.metrics?.categoryAccuracy).toEqual({ count: 3, of: 4 });
    // A category that is not the product's makes the whole answer unsure. That example's name was already wrong, so only the category moves.
    record(changed(2, { category: "pharmacies" }));
    result = await gate();
    expect(result).toMatchObject({ ok: false, failed: ["categoryAccuracy"] });
  });

  it("uncertain answered with confidence: a recording that names a merchant for a bare check number moves it above the baseline and fails the run", async () => {
    record(changed(5, { sure: true, name: "Check Cashing Store", category: "fees" }));
    const result = await gate();
    expect(result).toMatchObject({ ok: false, failed: ["confidentOnUncertainRate"] });
    expect(result.metrics?.confidentOnUncertainRate).toEqual({ count: 1, of: 2 });
    expect(result.lines).toContain("uncertain answered with confidence: WORSE than the baseline 0.0% (0 of 2). Gated (shown able to fail: deliberately broken, it reads 100.0% (2 of 2)).");
  });

  it("a change to the golden set's expected answer moves the metric the same way", async () => {
    const renamed = SMALL.map((g, i) => (i === 3 ? { ...g, name: "Another Cinema" } : g));
    expect(await gate({ golden: renamed })).toMatchObject({ ok: false, failed: ["readableNameAccuracy"] });
    const recategorised = SMALL.map((g, i) => (i === 3 ? { ...g, categoryId: "travel" as const } : g));
    expect(await gate({ golden: recategorised })).toMatchObject({ ok: false, failed: ["categoryAccuracy"] });
  });

  it("a metric that cannot be made to move is reported and not gated, with the reason", async () => {
    // A baseline already at the worst value for each metric: nothing can fall below it.
    writeFileSync(baselineFile, JSON.stringify({ model: HOSTED_MODEL, readableNameAccuracy: { count: 0, of: 4 }, categoryAccuracy: { count: 0, of: 4 }, confidentOnUncertainRate: { count: 2, of: 2 } } satisfies Baseline));
    const result = await gate();
    expect(Object.keys(result.notGated).sort()).toEqual(["categoryAccuracy", "confidentOnUncertainRate", "readableNameAccuracy"]);
    expect(result.lines).toContain("readable-name accuracy: reported, NOT GATED. It cannot fail: with every answer deliberately wrong it reads 0.0% (0 of 4), which is not below the baseline 0.0% (0 of 4).");
    expect(result.lines).toContain("uncertain answered with confidence: reported, NOT GATED. It cannot fail: with every answer deliberately wrong it reads 100.0% (2 of 2), which is not below the baseline 100.0% (2 of 2).");
    // The figures are still printed.
    expect(result.lines).toContain("readable-name accuracy: 75.0% (3 of 4)");
  });

  it("better than the baseline passes, says so, and leaves the baseline as it is", async () => {
    record(changed(2, { name: "Invented Pharmacy" }));
    const result = await gate();
    expect(result).toMatchObject({ ok: true, failed: [] });
    expect(result.lines).toContain("A figure is better than the baseline. Raising the baseline is the maintainer's decision; nothing here does it.");
    expect(JSON.parse(readFileSync(baselineFile, "utf8"))).toEqual(BASELINE);
  });

  it("figures are compared as fractions, so a golden set of another size is held to the same rate", () => {
    expect(compare("readableNameAccuracy", { count: 6, of: 8 }, { count: 3, of: 4 })).toBe(0);
    expect(compare("readableNameAccuracy", { count: 5, of: 8 }, { count: 3, of: 4 })).toBe(-1);
    expect(compare("categoryAccuracy", { count: 7, of: 8 }, { count: 3, of: 4 })).toBe(1);
    expect(compare("confidentOnUncertainRate", { count: 1, of: 22 }, { count: 0, of: 15 })).toBe(-1);
    expect(compare("confidentOnUncertainRate", { count: 0, of: 22 }, { count: 1, of: 15 })).toBe(1);
  });
});

describe("recording, with a stand-in for the model", () => {
  // The maintainer's step, run here against a scripted client and a scratch folder: never the real model, never evals/recordings/.
  const dir = () => path.join(scratch, "scratch-recordings");
  const perfect = () => new BrokenInOneWay(GOLDEN, "confidentOnUncertainRate");

  it("writes one file per rendered prompt, which the gate then replays with nothing unrecorded", async () => {
    const run = await recordMissing({ golden: GOLDEN, dir: dir(), client: perfect(), today: "2026-12-30" });
    expect(run).toEqual({ prompts: 3, recorded: 3, alreadyRecorded: 0, removed: 0, failures: [] });
    expect(readdirSync(dir()).sort()).toEqual(requestsFor(GOLDEN).map((r) => `${recordingKey(r)}.json`).sort());

    const first = await runGate({ golden: GOLDEN, recordingsDir: dir(), baselineFile, env: {}, writeBaseline: true });
    expect(first).toMatchObject({ ok: true, unrecorded: 0 });
    const replayed = await runGate({ golden: GOLDEN, recordingsDir: dir(), baselineFile, env: { CI: "true" } });
    expect(replayed).toMatchObject({ ok: true, unrecorded: 0, failed: [] });
    // This stand-in names every uncertain example, so that metric's baseline is already the worst there is: reported, not gated.
    expect(Object.keys(replayed.notGated)).toEqual(["confidentOnUncertainRate"]);
  });

  it("records only what is missing, records everything again with all, and removes what no prompt uses", async () => {
    await recordMissing({ golden: GOLDEN, dir: dir(), client: perfect(), today: "2026-12-30" });
    expect(await recordMissing({ golden: GOLDEN, dir: dir(), client: perfect(), today: "2026-12-31" })).toMatchObject({ recorded: 0, alreadyRecorded: 3 });
    expect(await recordMissing({ golden: GOLDEN, dir: dir(), client: perfect(), all: true, today: "2026-12-31" })).toMatchObject({ recorded: 3, alreadyRecorded: 0 });
    // The first 25 descriptions alone are one prompt, the same as before; the other two recordings are now nobody's.
    expect(await recordMissing({ golden: GOLDEN.slice(0, 25), dir: dir(), client: perfect(), today: "2026-12-31" })).toEqual({ prompts: 1, recorded: 0, alreadyRecorded: 1, removed: 2, failures: [] });
    expect(readdirSync(dir())).toHaveLength(1);
  });

  it("writes nothing for a request that fails, says why in fixed words, and keeps a completion exactly as it came back", async () => {
    let call = 0;
    const flaky: CompletionClient = {
      id: "flaky",
      complete: async () => {
        call += 1;
        if (call === 2) throw new CompletionFailure("HTTP 429");
        return "  Sorry, not JSON.\n";
      },
    };
    const run = await recordMissing({ golden: GOLDEN, dir: dir(), client: flaky, today: "2026-12-30" });
    expect(run).toEqual({ prompts: 3, recorded: 2, alreadyRecorded: 0, removed: 0, failures: ["HTTP 429"] });
    const { recordings, problems } = readRecordings(dir());
    expect(problems).toEqual([]);
    expect([...recordings.values()].map((r) => [r.completion, r.recordedOn])).toEqual([["  Sorry, not JSON.\n", "2026-12-30"], ["  Sorry, not JSON.\n", "2026-12-30"]]);
    expect(await runGate({ golden: GOLDEN, recordingsDir: dir(), baselineFile, env: {} })).toMatchObject({ ok: false, unrecorded: 1, metrics: null });
  });
});

describe("the real golden set", () => {
  it("each metric can fail on it: a model perfect in every way but one scores full marks on the other two and none on that one", async () => {
    const named = GOLDEN.filter((g) => !("uncertain" in g)).length;
    const unsure = GOLDEN.length - named;
    expect((await measure(GOLDEN, new BrokenInOneWay(GOLDEN, "readableNameAccuracy"))).metrics).toEqual({ readableNameAccuracy: { count: 0, of: named }, categoryAccuracy: { count: named, of: named }, confidentOnUncertainRate: { count: 0, of: unsure } });
    expect((await measure(GOLDEN, new BrokenInOneWay(GOLDEN, "categoryAccuracy"))).metrics).toEqual({ readableNameAccuracy: { count: named, of: named }, categoryAccuracy: { count: 0, of: named }, confidentOnUncertainRate: { count: 0, of: unsure } });
    expect((await measure(GOLDEN, new BrokenInOneWay(GOLDEN, "confidentOnUncertainRate"))).metrics).toEqual({ readableNameAccuracy: { count: named, of: named }, categoryAccuracy: { count: named, of: named }, confidentOnUncertainRate: { count: unsure, of: unsure } });
  });

  it("is asked in three requests of at most 25 descriptions, the way an instance would ask", () => {
    expect(requestsFor(GOLDEN).map((r) => (JSON.parse(r.messages[1]!.content) as string[]).length)).toEqual([25, 25, GOLDEN.length - 50]);
    expect(requestsFor(GOLDEN).every((r) => r.model === HOSTED_MODEL)).toBe(true);
  });

  it("whatever is in evals/recordings/ is a recording named for its request", () => {
    expect(readRecordings(RECORDINGS_DIR).problems).toEqual([]);
  });
});
