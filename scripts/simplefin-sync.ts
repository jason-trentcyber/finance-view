/**
 * One sync from SimpleFIN Bridge into the configured database (ADR-0006).
 *
 *   npm run sync
 *
 * Needs, all outside the repository:
 *   DATABASE_URL (or PGLITE_DIR)             the private instance's database
 *   npm run sync -- --year                  asks for the whole year again; what is already here is skipped
 *
 *   FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE       a file holding the access URL (npm run simplefin:claim writes it)
 *   FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE     a JSON file saying what each account is; created on the first run
 *
 * Prints counts. A problem the Bridge reports is printed in the Bridge's own words, which may name an
 * institution; nothing else from an account or a transaction is printed.
 */
import { sync } from "../src/commands/sync";

process.exitCode = await sync({
  args: process.argv.slice(2),
  env: process.env,
  cwd: process.cwd(),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  fetch: (url, init) => fetch(url, { headers: init.headers, redirect: "error" }),
  today: new Date().toISOString().slice(0, 10),
});
