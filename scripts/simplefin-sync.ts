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
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { openDb } from "../src/db/client";
import { outsideRepository, parseAccessUrl, SimplefinError, type Fetch } from "../src/ingest/simplefin";
import { checkChoices, syncSimplefin, type AccountChoices } from "../src/ingest/simplefin-sync";
import { defaultNamingProvider } from "../src/naming/provider";

async function main() {
  const accessFile = outsideRepository("FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE", process.env, process.cwd());
  const accountsFile = outsideRepository("FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE", process.env, process.cwd());
  if (!process.env.DATABASE_URL) outsideRepository("PGLITE_DIR", process.env, process.cwd());

  const access = parseAccessUrl(readFileSync(accessFile, "utf8"));
  const choices: AccountChoices = existsSync(accountsFile) ? checkChoices(JSON.parse(readFileSync(accountsFile, "utf8"))) : {};
  const fetchFn: Fetch = (url, init) => fetch(url, { headers: init.headers, redirect: "error" });

  const { db, close } = await openDb();
  try {
    const result = await syncSimplefin(db, { access, choices, fetch: fetchFn, provider: defaultNamingProvider(), today: new Date().toISOString().slice(0, 10), wholeYear: process.argv.includes("--year") });
    if (result.status === "needs-account-types") {
      writeFileSync(accountsFile, `${JSON.stringify({ ...choices, ...result.missing }, null, 2)}\n`, { mode: 0o600 });
      console.log(
        `${Object.keys(result.missing).length} account(s) need a type before anything is imported. ` +
          `A first guess for each is in ${accountsFile}: check every "type" (or set it to "skip"), then run this again.`,
      );
      process.exitCode = 3;
      return;
    }
    console.log(
      `synced ${result.from} to ${result.until} in ${result.requests} request(s): ${result.accounts} account(s), ` +
        `${result.inserted} new transaction(s), ${result.skipped} already here, ${result.transfersLinked} transfer(s) linked, ` +
        `${result.named} named by rules, ${result.needsReview} waiting for review, ${result.skippedAccounts} account(s) skipped`,
    );
    if (result.notReturned.length) console.log(`${result.notReturned.length} account(s) in the accounts file were not returned by SimpleFIN: closed, or disconnected at the Bridge.`);
    if (result.shortHistory.length) console.log(`${result.shortHistory.length} account(s) came back with less than a year of history.`);
    if (result.errors.length) {
      console.log(`SimpleFIN reported ${result.errors.length} problem(s); the next sync will ask for the same days again:`);
      for (const e of result.errors) console.log(`  - ${e}`);
      process.exitCode = 4;
    }
  } finally {
    await close();
  }
}

main().catch((error) => {
  if (error instanceof SimplefinError) {
    console.error(`refused: ${error.message}`);
    process.exit(2);
  }
  // Anything unexpected is named by its type only: its message is not known to be free of real data.
  console.error(`failed: ${error instanceof Error ? error.name : "unknown error"}`);
  process.exit(1);
});
