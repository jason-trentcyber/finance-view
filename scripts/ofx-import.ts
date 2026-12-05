/**
 * Imports the history in a statement file (OFX, QFX or QBO) a person downloaded from their bank
 * into one account that is already here (ADR-0003, file import).
 *
 *   npm run import:ofx -- /path/to/file.ofx                    says what is in the file and lists the accounts here
 *   npm run import:ofx -- /path/to/file.ofx --account <id>     imports it into that account
 *
 * Needs DATABASE_URL (or PGLITE_DIR), the private instance's database. The file and the database are
 * kept outside the repository.
 *
 * Only transactions dated before the account's first synced transaction are imported, so nothing the
 * sync already brought in is counted twice. Importing the same file again changes nothing.
 *
 * The import prints counts and dates. The listing prints each account's id, institution, name and type
 * on this terminal so a person can pick one; nothing from a transaction is printed.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { asc } from "drizzle-orm";
import { openDb } from "../src/db/client";
import { accounts } from "../src/db/schema";
import { importOfx, OfxError, parseOfx } from "../src/ingest/ofx";
import { outsideRepository, SimplefinError } from "../src/ingest/simplefin";
import { defaultNamingProvider } from "../src/naming/provider";

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--account");
  const accountId = at >= 0 ? args[at + 1] : undefined;
  if (at >= 0 && !accountId) throw new OfxError("--account needs an account id.");
  const files = args.filter((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1));
  if (files.length !== 1) throw new OfxError("Give one statement file: npm run import:ofx -- /path/to/file.ofx [--account <id>]");

  const file = outsideRepository("the statement file", { "the statement file": files[0] }, process.cwd());
  if (!process.env.DATABASE_URL) outsideRepository("PGLITE_DIR", process.env, process.cwd());

  let text: string;
  try {
    text = readFileSync(file, "latin1");
  } catch {
    throw new OfxError(`${path.basename(file)} could not be read.`);
  }
  const statement = parseOfx(text);
  const dates = statement.transactions.map((t) => t.postedOn).sort();
  const ending = statement.accountNumber ? `account ending ${statement.accountNumber.slice(-4)}` : "an account the file does not name";
  console.log(`${path.basename(file)}: ${statement.transactions.length} transaction(s), ${dates[0]} to ${dates.at(-1)}, for ${ending}`);

  const { db, close } = await openDb();
  try {
    if (!accountId) {
      console.log("Which account is it for? Run this again with --account <id>, using an id from this list:");
      for (const a of await db.select().from(accounts).orderBy(asc(accounts.sortOrder), asc(accounts.name))) {
        if (a.source === "synced") console.log(`  ${a.id}  ${a.institution} · ${a.name} (${a.type})`);
      }
      process.exitCode = 3;
      return;
    }
    const r = await importOfx(db, { statement, accountId, provider: defaultNamingProvider() });
    console.log(
      `imported ${r.inserted} new transaction(s)${r.from ? ` dated ${r.from} to ${r.to}` : ""}, ${r.skipped} already here, ` +
        `${r.transfersLinked} transfer(s) linked, ${r.named} named by rules, ${r.needsReview} waiting for review`,
    );
    if (r.leftToSync) console.log(`${r.leftToSync} transaction(s) dated ${r.syncedFrom} or later were left out: the sync covers this account from that day.`);
  } finally {
    await close();
  }
}

main().catch((error) => {
  if (error instanceof OfxError || error instanceof SimplefinError) {
    console.error(`refused: ${error.message}`);
    process.exit(2);
  }
  // Anything unexpected is named by its type only: its message is not known to be free of real data.
  console.error(`failed: ${error instanceof Error ? error.name : "unknown error"}`);
  process.exit(1);
});
