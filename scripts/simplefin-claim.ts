/**
 * Claims a SimpleFIN setup token, once, and writes the access URL it returns to a file (ADR-0006).
 *
 *   npm run simplefin:claim
 *
 * Needs, both outside the repository:
 *   FINANCE_VIEW_SIMPLEFIN_SETUP_TOKEN_FILE   a file holding the setup token copied from the Bridge
 *   FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE        where the access URL is written, readable by its owner only
 *
 * A setup token works once. Nothing secret is printed.
 */
import { claim } from "../src/commands/claim";

process.exitCode = await claim({
  args: process.argv.slice(2),
  env: process.env,
  cwd: process.cwd(),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  fetch: (url, init) => fetch(url, init),
});
