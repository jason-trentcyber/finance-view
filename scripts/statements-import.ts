/**
 * Rebuilds the household's history from statement files downloaded from the banks (OFX, QFX or QBO),
 * with the sync supplying the days after them (ADR-0003, file import; see src/ingest/statements.ts).
 *
 *   npm run import:statements -- /path/to/folder                           says what would happen; writes nothing
 *   npm run import:statements -- /path/to/folder --map file.ofx=<id>       says which account a file is for
 *   npm run import:statements -- /path/to/folder --into /path/to/new-db --go
 *
 * Needs PGLITE_DIR, the private instance's database. It is only read. `--go` fills a new database in
 * `--into`, which must not exist yet; the app is then started on the new one, and the old one is left
 * as it was. The folder and both databases are kept outside the repository.
 *
 * Prints file names, each account's institution, name and type, counts and dates, on this terminal,
 * so a person can check which file went where. Nothing from a transaction is printed.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { openDb } from "../src/db/client";
import { accounts } from "../src/db/schema";
import { OfxError, parseOfx } from "../src/ingest/ofx";
import { outsideRepository, SimplefinError } from "../src/ingest/simplefin";
import { planRebuild, rebuild, StatementsError, type StatementFile } from "../src/ingest/statements";
import { defaultNamingProvider } from "../src/naming/provider";

const READABLE = new Set([".ofx", ".qfx", ".qbo"]);

async function main() {
  const args = process.argv.slice(2);
  const go = args.includes("--go");
  const maps: Record<string, string> = {};
  let into: string | undefined;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--go") continue;
    if (a === "--into") into = args[++i];
    else if (a === "--map") {
      const value = args[++i] ?? "";
      const at = value.indexOf("=");
      if (at < 1 || at === value.length - 1) throw new StatementsError("--map needs file=account-id.");
      maps[value.slice(0, at)] = value.slice(at + 1);
    } else if (a.startsWith("--")) throw new StatementsError(`${a} is not an option here.`);
    else rest.push(a);
  }
  if (rest.length !== 1) throw new StatementsError("Give the folder that holds the statement files.");
  if (process.env.DATABASE_URL) throw new StatementsError("This works on the PGlite database in PGLITE_DIR; unset DATABASE_URL.");
  const cwd = process.cwd();
  const folder = outsideRepository("the statements folder", { "the statements folder": rest[0] }, cwd);
  const from = outsideRepository("PGLITE_DIR", process.env, cwd);
  if (go) {
    if (!into) throw new StatementsError("--go needs --into, the folder for the rebuilt database.");
    into = outsideRepository("--into", { "--into": into }, cwd);
    if (existsSync(into)) throw new StatementsError("The --into folder already exists. Give a folder that does not, so nothing is overwritten.");
  }

  let names: string[];
  try {
    names = readdirSync(folder, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith(".")).map((e) => e.name).sort();
  } catch {
    throw new StatementsError("The statements folder could not be read.");
  }
  const files: StatementFile[] = [];
  const unread: string[] = [];
  for (const name of names) {
    if (!READABLE.has(path.extname(name).toLowerCase())) {
      unread.push(`${name}: not an OFX, QFX or QBO file`);
      continue;
    }
    try {
      files.push({ name, statement: parseOfx(readFileSync(path.join(folder, name), "latin1")) });
    } catch (error) {
      if (!(error instanceof OfxError)) throw error;
      unread.push(`${name}: ${error.message}`);
    }
  }
  if (files.length === 0 && unread.length === 0) throw new StatementsError("The statements folder is empty.");

  const old = await openDb({ url: "", dir: from });
  try {
    const plan = await planRebuild(old.db, files, maps);
    const label = new Map((await old.db.select().from(accounts)).map((a) => [a.id, `${a.institution} · ${a.name} (${a.type})`]));

    console.log("Files:");
    for (const f of plan.files) {
      const what = `${f.transactions} transaction(s), ${f.from} to ${f.to}${f.ending ? `, account ending ${f.ending}` : ""}`;
      const where = f.accountId
        ? `${label.get(f.accountId)}, ${f.shared} transaction(s) in common with what is synced`
        : f.reversed
          ? `AMOUNTS REVERSED: matches ${label.get(f.reversed.accountId)} only with every sign turned (${f.reversed.shared} transaction(s) in common that way); not placed, and --map onto it is refused`
          : "NO ACCOUNT FOUND";
      console.log(`  ${f.name}: ${what}\n    -> ${where}`);
    }
    for (const u of unread) console.log(`  NOT READ  ${u}`);
    console.log("Accounts rebuilt from files:");
    for (const a of plan.accounts) {
      console.log(`  ${label.get(a.accountId)}\n    ${a.fromFiles} from file(s)${a.from ? ` dated ${a.from} to ${a.through}` : ""}, then ${a.fromSync} from the sync after ${a.through}`);
      if (a.onlyInSync) console.log(`    CHECK: ${a.onlyInSync} synced transaction(s) on or before ${a.through} are in no file and would be left out`);
      if (a.onlyInFiles) console.log(`    note: ${a.onlyInFiles} transaction(s) after ${a.through} are in a file and not synced yet; the next sync brings them`);
    }
    console.log("Accounts with no file, carried over as they are:");
    for (const u of plan.untouched) console.log(`  ${label.get(u.accountId)}: ${u.transactions} transaction(s)`);

    const missing = plan.files.filter((f) => !f.accountId);
    const sum = (pick: (a: (typeof plan.accounts)[number]) => number) => plan.accounts.reduce((n, a) => n + pick(a), 0);
    console.log(
      `TOTAL: ${plan.files.length} file(s) read, ${missing.length} without an account (${missing.filter((f) => f.reversed).length} with amounts reversed), ${unread.length} not read; ${plan.accounts.length} account(s) rebuilt, ${plan.untouched.length} carried over; ` +
        `${plan.transactions.length} transaction(s) in the rebuilt history (${sum((a) => a.fromFiles)} from files); ` +
        `left out: ${sum((a) => a.onlyInSync)} only in the sync, ${sum((a) => a.onlyInFiles)} not synced yet`,
    );
    if (missing.some((f) => f.reversed)) {
      console.log("A file with its amounts reversed cannot be imported yet: whether its signs may be turned is the maintainer's decision. Move it out of the folder to rebuild without it.");
    }
    if (missing.some((f) => !f.reversed)) {
      console.log("To place a file, run this again adding --map <file>=<id> for each, with an id from this list:");
      for (const [id, text] of label) console.log(`  ${id}  ${text}`);
    }
    if (!go) {
      console.log("Nothing was written. This was the check.");
      if (missing.length || unread.length) process.exitCode = 3;
      return;
    }
    if (missing.length || unread.length) throw new StatementsError("Every file in the folder has to be read and placed first (or moved out of the folder). Nothing was written.");

    const fresh = await openDb({ url: "", dir: into });
    try {
      const r = await rebuild(old.db, fresh.db, plan, defaultNamingProvider());
      console.log(`REBUILT: ${r.inserted} transaction(s) written, ${r.transfersLinked} transfer(s) linked, ${r.named} named by rules, ${r.needsReview} waiting for review`);
      console.log(`The new database is in ${into}. Start the app with PGLITE_DIR set to it. The old one is unchanged.`);
    } catch (error) {
      console.error(`The rebuild stopped part-way. Delete ${into} before trying again; the old database is unchanged.`);
      throw error;
    } finally {
      await fresh.close();
    }
  } finally {
    await old.close();
  }
}

main().catch((error) => {
  if (error instanceof StatementsError || error instanceof OfxError || error instanceof SimplefinError) {
    console.error(`refused: ${error.message}`);
    process.exit(2);
  }
  // Anything unexpected is named by its type only: its message is not known to be free of real data.
  console.error(`failed: ${error instanceof Error ? error.name : "unknown error"}`);
  process.exit(1);
});
