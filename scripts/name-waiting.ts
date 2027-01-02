/**
 * Asks the hosted model about the transactions already waiting for review (ADR-0013). Run with the app stopped:
 * the built-in database allows one process at a time.
 *
 *   npm run name:waiting            says how many descriptions would be sent; sends and writes nothing
 *   npm run name:waiting -- --go    sends them and stores the answers
 *
 * Needs, all outside the repository:
 *   DATABASE_URL (or PGLITE_DIR)             the private instance's database
 *   FINANCE_VIEW_HOSTED_NAMING=on            the opt-in; without it this refuses
 *   FINANCE_VIEW_OPENROUTER_KEY_FILE         a file holding the OpenRouter key, readable by its owner only
 *
 * A rule and the built-in merchant list are tried first, and only what neither names is sent: the description
 * text, and nothing else of a transaction. A sure answer is stored as a guess a person can see and change; an
 * unsure one leaves the transaction waiting. Running it again asks again about whatever is still waiting.
 *
 * Prints counts only: nothing from a transaction, and never the key.
 */
import { nameWaitingCommand } from "../src/commands/name-waiting";

process.exitCode = await nameWaitingCommand({
  args: process.argv.slice(2),
  env: process.env,
  cwd: process.cwd(),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
