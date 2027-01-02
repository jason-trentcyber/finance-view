/**
 * The eval gate for transaction naming (issue #3; docs/AI-GOVERNANCE.md, "Eval gate"; evals/README.md).
 *
 *   npm run eval             replays the recorded completions over the golden set and holds the three metrics
 *                            to the committed baseline. Makes no request and needs no key. This is what CI runs.
 *   npm run eval:baseline    the maintainer's: writes evals/baseline.json from the same replay. Refused in CI.
 *
 * Exits 0 when the gate passes, 1 when it fails. An unrecorded prompt fails it.
 */
import { GOLDEN } from "./golden";
import { BASELINE_FILE, RECORDINGS_DIR, runGate } from "./harness";

const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== "--write-baseline");
if (unknown.length) {
  console.error(`refused: ${unknown.length} argument(s) not understood. The only option is --write-baseline.`);
  process.exit(2);
}
const result = await runGate({ golden: GOLDEN, recordingsDir: RECORDINGS_DIR, baselineFile: BASELINE_FILE, env: process.env, writeBaseline: args.includes("--write-baseline") });
for (const line of result.lines) console.log(line);
process.exitCode = result.ok ? 0 : 1;
