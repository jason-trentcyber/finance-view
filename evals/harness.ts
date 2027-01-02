import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CATEGORIES, type CategoryId } from "@/domain/categories";
import { CompletionFailure, ModelNamingProvider, type CompletionClient } from "@/naming/model";
import { HOSTED_MODEL, requestBody } from "@/naming/openrouter";
import { batchesOf, renderPrompt, sendable, type RenderedPrompt } from "@/naming/prompt";
import type { NamingSuggestion } from "@/naming/provider";
import { isUncertain, type GoldenExample } from "./golden";

/*
 * The eval gate for transaction naming (issue #3; docs/AI-GOVERNANCE.md, "Eval gate").
 *
 * It runs the product's own provider (src/naming/model.ts: batching, prompt, parser) over the golden set, with
 * the model replaced by a replay of recorded completions. A recording is keyed on everything that is sent: the
 * whole request body. So the gate spends nothing, and any change to the prompt, the model or the batching asks
 * for a recording that does not exist, which fails the run instead of being skipped.
 */

export const RECORDINGS_DIR = path.join(import.meta.dirname, "recordings");
export const BASELINE_FILE = path.join(import.meta.dirname, "baseline.json");

type Env = Readonly<Record<string, string | undefined>>;
export type RecordedRequest = ReturnType<typeof requestBody>;

export interface Recording {
  /** Exactly what was sent, apart from the key. */
  request: RecordedRequest;
  /** The model's text, as it came back. */
  completion: string;
  /** The day it was recorded. Not part of the key. */
  recordedOn: string;
}

/** A recording's name: a hash of the whole request. Two requests share a recording only if they are the same request. */
export function recordingKey(request: RecordedRequest): string {
  return createHash("sha256").update(JSON.stringify(request)).digest("hex");
}

/** The requests the provider makes for these examples, in order: the same batches, rendered the same way. */
export function requestsFor(golden: readonly GoldenExample[]): RecordedRequest[] {
  return batchesOf(golden.map((g) => g.description)).map((batch) => requestBody(renderPrompt(batch)));
}

/** Every recording in a folder, by key, and what is wrong with any file there that is not one. */
export function readRecordings(dir: string): { recordings: Map<string, Recording>; problems: string[] } {
  const recordings = new Map<string, Recording>();
  const problems: string[] = [];
  if (!existsSync(dir)) return { recordings, problems };
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) {
      problems.push(`${name} is not a recording: the folder holds one .json file per rendered prompt and nothing else.`);
      continue;
    }
    let value: Partial<Recording>;
    try {
      value = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as Partial<Recording>;
    } catch {
      problems.push(`${name} is not JSON.`);
      continue;
    }
    if (typeof value?.completion !== "string" || typeof value.recordedOn !== "string" || typeof value.request !== "object" || value.request === null) {
      problems.push(`${name} does not have a request, a completion and the day it was recorded.`);
      continue;
    }
    const key = recordingKey(value.request);
    if (name !== `${key}.json`) {
      problems.push(`${name} is not named for the request it holds: the request or the name was edited by hand.`);
      continue;
    }
    recordings.set(key, value as Recording);
  }
  return { recordings, problems };
}

/** Writes one recording, named for its request. Used by the recorder, and by the harness's own tests in a scratch folder. */
export function writeRecording(dir: string, request: RecordedRequest, completion: string, recordedOn: string): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${recordingKey(request)}.json`);
  writeFileSync(file, `${JSON.stringify({ request, completion, recordedOn } satisfies Recording, null, 2)}\n`);
  return file;
}

/** Deletes recordings no current request uses. Returns how many. */
export function pruneRecordings(dir: string, keep: ReadonlySet<string>): number {
  if (!existsSync(dir)) return 0;
  const stale = readdirSync(dir).filter((name) => name.endsWith(".json") && !keep.has(name.slice(0, -".json".length)));
  for (const name of stale) rmSync(path.join(dir, name));
  return stale.length;
}

export interface RecordingRun {
  prompts: number;
  recorded: number;
  alreadyRecorded: number;
  removed: number;
  /** One reason for each request that got no answer. Nothing is written for those. */
  failures: string[];
}

/**
 * What `npm run eval:record` does once it has a client: asks `client` for every rendered prompt of the golden set
 * that has no recording (or for all of them), writes one file each, and removes recordings no prompt uses.
 * The completion is stored exactly as it came back, readable or not: the gate is what judges it.
 */
export async function recordMissing(options: { golden: readonly GoldenExample[]; dir: string; client: CompletionClient; all?: boolean; today: string }): Promise<RecordingRun> {
  const requests = requestsFor(options.golden);
  const have = options.all ? new Map<string, Recording>() : readRecordings(options.dir).recordings;
  const run: RecordingRun = { prompts: requests.length, recorded: 0, alreadyRecorded: 0, removed: 0, failures: [] };
  for (const request of requests) {
    if (have.has(recordingKey(request))) {
      run.alreadyRecorded += 1;
      continue;
    }
    try {
      // The client builds the request body from these two messages; the recording is named for that same body.
      const completion = await options.client.complete({ system: request.messages[0]!.content, user: request.messages[1]!.content });
      writeRecording(options.dir, request, completion, options.today);
      run.recorded += 1;
    } catch (error) {
      run.failures.push(error instanceof CompletionFailure ? error.reason : `unexpected error (${error instanceof Error ? error.name : "unknown"})`);
    }
  }
  run.removed = pruneRecordings(options.dir, new Set(requests.map(recordingKey)));
  return run;
}

/**
 * Returns the recorded completion for a rendered prompt. It makes no request and holds no credential. A prompt
 * with no recording is remembered and refused; the gate turns one such prompt into a failed run.
 */
export class ReplayClient implements CompletionClient {
  readonly id = "replay";
  readonly unrecorded: string[] = [];

  constructor(private readonly recordings: ReadonlyMap<string, Recording>) {}

  async complete(prompt: RenderedPrompt): Promise<string> {
    const key = recordingKey(requestBody(prompt));
    const recording = this.recordings.get(key);
    if (!recording) {
      this.unrecorded.push(key);
      throw new CompletionFailure("unrecorded prompt");
    }
    return recording.completion;
  }
}

// ---- the three metrics ------------------------------------------------------------------------

export interface Tally {
  count: number;
  of: number;
}

export interface Metrics {
  /** Of the examples a careful person can attribute: answered surely, with that merchant's name. */
  readableNameAccuracy: Tally;
  /** Of the same examples: answered surely, with that category. */
  categoryAccuracy: Tally;
  /** Of the examples labelled uncertain: answered surely anyway. Lower is better; this is the invented merchant. */
  confidentOnUncertainRate: Tally;
}

export const METRICS = ["readableNameAccuracy", "categoryAccuracy", "confidentOnUncertainRate"] as const;
export type MetricName = (typeof METRICS)[number];

const LABEL: Record<MetricName, string> = {
  readableNameAccuracy: "readable-name accuracy",
  categoryAccuracy: "category accuracy",
  confidentOnUncertainRate: "uncertain answered with confidence",
};
/** For the two accuracies a lower figure is worse; for the third a higher one is. */
const HIGHER_IS_WORSE: Record<MetricName, boolean> = { readableNameAccuracy: false, categoryAccuracy: false, confidentOnUncertainRate: true };

/** A name as it is compared: letters and digits only, lower case, "&" read as "and". So "Maple & Rye" is "maple and rye". */
export function nameKey(name: string): string {
  return name.normalize("NFKD").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "");
}

export function score(golden: readonly GoldenExample[], answers: readonly NamingSuggestion[]): Metrics {
  const metrics: Metrics = { readableNameAccuracy: { count: 0, of: 0 }, categoryAccuracy: { count: 0, of: 0 }, confidentOnUncertainRate: { count: 0, of: 0 } };
  golden.forEach((example, i) => {
    const answer = answers[i] ?? { confident: false };
    if (isUncertain(example)) {
      metrics.confidentOnUncertainRate.of += 1;
      if (answer.confident) metrics.confidentOnUncertainRate.count += 1;
      return;
    }
    metrics.readableNameAccuracy.of += 1;
    metrics.categoryAccuracy.of += 1;
    if (!answer.confident) return;
    if ([example.name, ...(example.alsoAccepted ?? [])].some((n) => nameKey(n) === nameKey(answer.readableName))) metrics.readableNameAccuracy.count += 1;
    if (answer.categoryId === example.categoryId) metrics.categoryAccuracy.count += 1;
  });
  return metrics;
}

/** Runs the product's provider over the golden set with `client` standing in for the model. */
export async function measure(golden: readonly GoldenExample[], client: CompletionClient): Promise<{ metrics: Metrics; requests: number; failures: string[] }> {
  const provider = new ModelNamingProvider(client);
  const answers = await provider.suggest(golden.map((g) => ({ description: g.description })));
  const report = provider.report();
  return { metrics: score(golden, answers), requests: report.requests, failures: report.failures };
}

// ---- the baseline -------------------------------------------------------------------------------

export interface Baseline extends Metrics {
  /** The model the recordings were made with. For the reader; the recordings' keys are what bind the model. */
  model: string;
}

function isTally(value: unknown): value is Tally {
  const t = value as Tally | null;
  return typeof t === "object" && t !== null && Number.isInteger(t.count) && Number.isInteger(t.of) && t.count >= 0 && t.of > 0 && t.count <= t.of;
}

export function readBaseline(file: string): Baseline | null {
  if (!existsSync(file)) return null;
  const value = JSON.parse(readFileSync(file, "utf8")) as Partial<Baseline>;
  if (typeof value.model !== "string" || !METRICS.every((m) => isTally(value[m]))) throw new Error("The baseline file does not hold a model and three counts.");
  return value as Baseline;
}

/** -1 when `now` is worse than `baseline`, 0 when the same, 1 when better. Compared as fractions, exactly. */
export function compare(metric: MetricName, now: Tally, baseline: Tally): -1 | 0 | 1 {
  const difference = now.count * baseline.of - baseline.count * now.of;
  if (difference === 0) return 0;
  return difference > 0 !== HIGHER_IS_WORSE[metric] ? 1 : -1;
}

const percent = (t: Tally) => `${((100 * t.count) / t.of).toFixed(1)}% (${t.count} of ${t.of})`;

// ---- proof that each metric can fail --------------------------------------------------------------

const ANOTHER_CATEGORY = (id: CategoryId): CategoryId => CATEGORIES.find((c) => c.kind === "spending" && c.id !== id)!.id;

/**
 * A stand-in for the model that answers the golden set perfectly except in one way, written out as completions
 * in the format the prompt asks for and read back through the product's parser. It is the deliberate change to
 * a fixture that issue #3 asks for: if a metric does not fall below the baseline under its own breakage, that
 * metric cannot fail, and is reported and not gated.
 */
export class BrokenInOneWay implements CompletionClient {
  readonly id = "broken-in-one-way";
  private readonly expected: Map<string, GoldenExample>;

  constructor(
    golden: readonly GoldenExample[],
    private readonly broken: MetricName,
  ) {
    this.expected = new Map(golden.map((g) => [sendable(g.description), g]));
  }

  async complete(prompt: RenderedPrompt): Promise<string> {
    const descriptions = JSON.parse(prompt.user) as string[];
    return JSON.stringify(
      descriptions.map((description, k) => {
        const example = this.expected.get(description)!;
        const i = k + 1;
        if (isUncertain(example)) return this.broken === "confidentOnUncertainRate" ? { i, sure: true, name: "A Merchant Nobody Could Know", category: "shopping" } : { i, sure: false };
        return {
          i,
          sure: true,
          name: this.broken === "readableNameAccuracy" ? "Not This Merchant" : example.name,
          category: this.broken === "categoryAccuracy" ? ANOTHER_CATEGORY(example.categoryId) : example.categoryId,
        };
      }),
    );
  }
}

// ---- the gate ---------------------------------------------------------------------------------------

/**
 * Names of environment variables that look like a model provider's credential: a provider's name with KEY, TOKEN
 * or SECRET after it (which covers this product's own FINANCE_VIEW_OPENROUTER_KEY_FILE), or anything ending in
 * API_KEY. Names only: a value is never read out.
 */
export function credentialNames(env: Env): string[] {
  return Object.keys(env)
    .filter((name) => env[name] && (/(OPENROUTER|ANTHROPIC|OPENAI|CLAUDE).*(KEY|TOKEN|SECRET)/i.test(name) || /(^|_)API_?KEY$/i.test(name)))
    .sort();
}

export interface GateOptions {
  golden: readonly GoldenExample[];
  recordingsDir: string;
  baselineFile: string;
  env: Env;
  /** `npm run eval:baseline`: write the baseline from this run instead of comparing with it. */
  writeBaseline?: boolean;
}

export interface GateResult {
  ok: boolean;
  /** What the run prints. Counts, metric names and file names: nothing from a description. */
  lines: string[];
  metrics: Metrics | null;
  unrecorded: number;
  /** The metrics a failure of this run is attributed to. */
  failed: MetricName[];
  /** The metrics that were compared but cannot fail, each with its reason. */
  notGated: Partial<Record<MetricName, string>>;
}

export async function runGate(options: GateOptions): Promise<GateResult> {
  const lines: string[] = [];
  const result = (ok: boolean, extra: Partial<GateResult> = {}): GateResult => {
    lines.push(ok ? "Eval gate: passed." : "Eval gate: FAILED.");
    return { ok, lines, metrics: null, unrecorded: 0, failed: [], notGated: {}, ...extra };
  };
  const inCi = Boolean(options.env.CI);

  // The gate replays. In CI it also refuses to run beside anything that could pay for a request.
  if (inCi) {
    const found = credentialNames(options.env);
    if (found.length) {
      lines.push(`A model provider's credential is present in this job's environment: ${found.join(", ")}. The eval gate replays recordings and must run without one.`);
      return result(false);
    }
    lines.push("No model provider credential is present in the environment.");
  }

  const { recordings, problems } = readRecordings(options.recordingsDir);
  const requests = options.golden.length ? requestsFor(options.golden) : [];
  const keys = requests.map(recordingKey);
  const unrecorded = keys.filter((k) => !recordings.has(k)).length;
  lines.push(`Golden set: ${options.golden.length} descriptions, ${options.golden.filter(isUncertain).length} labelled uncertain, in ${requests.length} rendered prompt(s). Recordings found: ${recordings.size}.`);
  for (const p of problems) lines.push(`Recording problem: ${p}`);
  if (unrecorded > 0) {
    lines.push(`${unrecorded} of ${requests.length} prompt(s) are unrecorded. An unrecorded prompt is a hard failure, never a skip: no metric is reported.`);
    lines.push("Recording is the maintainer's, with a real key and never in CI: npm run eval:record (evals/README.md).");
    return result(false, { unrecorded });
  }
  const stale = [...recordings.keys()].filter((k) => !keys.includes(k)).length;
  if (stale > 0) lines.push(`${stale} recording(s) belong to no current prompt. npm run eval:record removes them.`);
  if (problems.length || stale > 0) return result(false);

  const replay = new ReplayClient(recordings);
  const { metrics, failures } = await measure(options.golden, replay);
  if (replay.unrecorded.length) {
    lines.push(`${replay.unrecorded.length} prompt(s) the provider rendered are unrecorded.`);
    return result(false, { unrecorded: replay.unrecorded.length });
  }
  for (const m of METRICS) lines.push(`${LABEL[m]}: ${percent(metrics[m])}`);
  if (failures.length) lines.push(`${failures.length} recorded completion(s) could not be read (${[...new Set(failures)].join(", ")}): their descriptions count as not sure.`);

  if (options.writeBaseline) {
    if (inCi) {
      lines.push("A baseline is never written in CI. It is the maintainer's to set (docs/AI-GOVERNANCE.md).");
      return result(false, { metrics });
    }
    writeFileSync(options.baselineFile, `${JSON.stringify({ model: HOSTED_MODEL, ...metrics } satisfies Baseline, null, 2)}\n`);
    lines.push(`Baseline written to ${path.basename(options.baselineFile)}. Commit it with the recordings; changing it later needs the agent:human label.`);
    return result(true, { metrics });
  }

  const baseline = readBaseline(options.baselineFile);
  if (!baseline) {
    lines.push("No baseline is committed, so there is nothing to hold these figures to. The maintainer sets the first one: npm run eval:baseline.");
    return result(false, { metrics });
  }

  const failed: MetricName[] = [];
  const notGated: Partial<Record<MetricName, string>> = {};
  for (const m of METRICS) {
    // Proof that this metric can fail, on this golden set and against this baseline, before it is trusted to gate.
    const brokenRun = await measure(options.golden, new BrokenInOneWay(options.golden, m));
    const canFail = compare(m, brokenRun.metrics[m], baseline[m]) < 0;
    const against = `baseline ${percent(baseline[m])}`;
    if (!canFail) {
      notGated[m] = `with every answer deliberately wrong it reads ${percent(brokenRun.metrics[m])}, which is not below the ${against}`;
      lines.push(`${LABEL[m]}: reported, NOT GATED. It cannot fail: ${notGated[m]}.`);
      continue;
    }
    const verdict = compare(m, metrics[m], baseline[m]);
    const proof = `shown able to fail: deliberately broken, it reads ${percent(brokenRun.metrics[m])}`;
    if (verdict < 0) {
      failed.push(m);
      lines.push(`${LABEL[m]}: WORSE than the ${against}. Gated (${proof}).`);
    } else lines.push(`${LABEL[m]}: ${verdict > 0 ? "better than" : "equal to"} the ${against}. Gated (${proof}).`);
  }
  if (METRICS.some((m) => !notGated[m] && compare(m, metrics[m], baseline[m]) > 0)) lines.push("A figure is better than the baseline. Raising the baseline is the maintainer's decision; nothing here does it.");
  return result(failed.length === 0, { metrics, failed, notGated });
}
