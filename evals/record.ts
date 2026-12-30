/**
 * Records the model's completions for the golden set (issue #3). The maintainer's, never CI's: it is the one
 * part of the eval gate that spends money.
 *
 *   npm run eval:record             records every rendered prompt that has no recording, and removes recordings
 *                                   no current prompt uses
 *   npm run eval:record -- --all    records every prompt again
 *
 * Needs FINANCE_VIEW_OPENROUTER_KEY_FILE: a file outside every checkout, readable by its owner only, holding the
 * OpenRouter key. Refuses when CI is set. Writes one file per rendered prompt under evals/recordings/.
 * What is sent is the golden set's invented descriptions and the category list; nothing of a household.
 * Prints counts only, never the key and never a completion. Afterwards: npm run eval:baseline, then commit both.
 */
import { HostedNamingError, keyFilePath, readKeyFile } from "../src/naming/hosted";
import { HOSTED_MODEL, OpenRouterClient } from "../src/naming/openrouter";
import { GOLDEN } from "./golden";
import { recordMissing, RECORDINGS_DIR } from "./harness";

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== "--all")) throw new HostedNamingError("An argument was not understood. The only option is --all.");
  if (process.env.CI) throw new HostedNamingError("CI is set. Recording is run by the maintainer and never in CI.");
  const client = new OpenRouterClient(readKeyFile(keyFilePath(process.env, process.cwd())));

  const run = await recordMissing({ golden: GOLDEN, dir: RECORDINGS_DIR, client, all: args.includes("--all"), today: new Date().toISOString().slice(0, 10) });
  console.log(`${run.prompts} rendered prompt(s) for ${GOLDEN.length} golden descriptions, model ${HOSTED_MODEL}: ${run.recorded} recorded now, ${run.alreadyRecorded} already recorded, ${run.removed} stale recording(s) removed.`);
  if (run.failures.length) {
    console.log(`${run.failures.length} request(s) got no answer (${[...new Set(run.failures)].join(", ")}). Nothing was written for them; run this again.`);
    return 1;
  }
  console.log("Next: npm run eval:baseline (the first time, or to change the baseline on purpose), then npm run eval, then commit evals/recordings/ and evals/baseline.json.");
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof HostedNamingError) {
    console.error(`refused: ${error.message}`);
    process.exitCode = 2;
  } else {
    console.error(`failed: ${error instanceof Error ? error.name : "unknown error"}`);
    process.exitCode = 1;
  }
}
