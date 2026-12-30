import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { openDb } from "@/db/client";
import { accounts } from "@/db/schema";
import { OfxError } from "@/ingest/ofx";
import { outsideRepository, SimplefinError } from "@/ingest/simplefin";
import { planRebuild, readStatementFiles, rebuild, StatementsError } from "@/ingest/statements";
import { instanceNaming } from "@/naming/hosted";
import { describeReport } from "@/naming/model";
import type { Post } from "@/naming/openrouter";
import { exitCodeOf, type CommandContext } from "./context";

/**
 * Rebuilds the household's history from statement files (ADR-0003, file import).
 * `scripts/statements-import.ts` calls this; its documentation is there.
 * Exit codes: 0 done, 3 a file is unread or unplaced, 2 refused, 1 failed.
 */
export function importStatements(ctx: CommandContext & { post?: Post }): Promise<number> {
  return exitCodeOf(
    async () => {
      const args = ctx.args;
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
      if (ctx.env.DATABASE_URL) throw new StatementsError("This works on the PGlite database in PGLITE_DIR; unset DATABASE_URL.");
      const cwd = ctx.cwd;
      const folder = outsideRepository("the statements folder", { "the statements folder": rest[0] }, cwd);
      const from = outsideRepository("PGLITE_DIR", ctx.env, cwd);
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
      const { files, unread } = readStatementFiles(names.map((name) => ({ name, bytes: readFileSync(path.join(folder, name)) })));
      if (files.length === 0 && unread.length === 0) throw new StatementsError("The statements folder is empty.");

      const old = await openDb({ url: "", dir: from });
      try {
        const plan = await planRebuild(old.db, files, maps);
        const label = new Map((await old.db.select().from(accounts)).map((a) => [a.id, `${a.institution} · ${a.name} (${a.type})`]));

        ctx.out("Files:");
        for (const f of plan.files) {
          const what = `${f.transactions} transaction(s), ${f.from} to ${f.to}${f.ending ? `, account ending ${f.ending}` : ""}`;
          const where = f.accountId
            ? `${label.get(f.accountId)}, ${f.shared} transaction(s) in common with what is synced`
            : f.reversed
              ? `AMOUNTS REVERSED: matches ${label.get(f.reversed.accountId)} only with every sign turned (${f.reversed.shared} transaction(s) in common that way); not placed, and --map onto it is refused`
              : "NO ACCOUNT FOUND";
          ctx.out(`  ${f.name}: ${what}\n    -> ${where}`);
        }
        for (const u of unread) ctx.out(`  NOT READ  ${u}`);
        ctx.out("Accounts rebuilt from files:");
        for (const a of plan.accounts) {
          ctx.out(`  ${label.get(a.accountId)}\n    ${a.fromFiles} from file(s)${a.from ? ` dated ${a.from} to ${a.through}` : ""}, then ${a.fromSync} from the sync after ${a.through}`);
          if (a.onlyInSync) ctx.out(`    CHECK: ${a.onlyInSync} synced transaction(s) on or before ${a.through} are in no file and would be left out`);
          if (a.onlyInFiles) ctx.out(`    note: ${a.onlyInFiles} transaction(s) after ${a.through} are in a file and not synced yet; the next sync brings them`);
        }
        ctx.out("Accounts with no file, carried over as they are:");
        for (const u of plan.untouched) ctx.out(`  ${label.get(u.accountId)}: ${u.transactions} transaction(s)`);

        const missing = plan.files.filter((f) => !f.accountId);
        const sum = (pick: (a: (typeof plan.accounts)[number]) => number) => plan.accounts.reduce((n, a) => n + pick(a), 0);
        ctx.out(
          `TOTAL: ${plan.files.length} file(s) read, ${missing.length} without an account (${missing.filter((f) => f.reversed).length} with amounts reversed), ${unread.length} not read; ${plan.accounts.length} account(s) rebuilt, ${plan.untouched.length} carried over; ` +
            `${plan.transactions.length} transaction(s) in the rebuilt history (${sum((a) => a.fromFiles)} from files); ` +
            `left out: ${sum((a) => a.onlyInSync)} only in the sync, ${sum((a) => a.onlyInFiles)} not synced yet`,
        );
        if (missing.some((f) => f.reversed)) {
          ctx.out("A file with its amounts reversed cannot be imported yet: whether its signs may be turned is the maintainer's decision. Move it out of the folder to rebuild without it.");
        }
        if (missing.some((f) => !f.reversed)) {
          ctx.out("To place a file, run this again adding --map <file>=<id> for each, with an id from this list:");
          for (const [id, text] of label) ctx.out(`  ${id}  ${text}`);
        }
        if (!go) {
          ctx.out("Nothing was written. This was the check.");
          return missing.length || unread.length ? 3 : 0;
        }
        if (missing.length || unread.length) throw new StatementsError("Every file in the folder has to be read and placed first (or moved out of the folder). Nothing was written.");

        // The built-in list alone, unless the instance has opted in to hosted naming (ADR-0013). A problem with that is said, and the rebuild goes on without it.
        const naming = instanceNaming(ctx.env, ctx.cwd, ctx.post);
        if (naming.problem) ctx.err(`hosted naming is not used: ${naming.problem}`);
        const fresh = await openDb({ url: "", dir: into });
        try {
          const r = await rebuild(old.db, fresh.db, plan, naming.provider);
          ctx.out(`REBUILT: ${r.inserted} transaction(s) written, ${r.transfersLinked} transfer(s) linked, ${r.named} named by rules, ${r.needsReview} waiting for review`);
          if (naming.hosted) ctx.out(describeReport(naming.hosted.report()));
          ctx.out(`The new database is in ${into}. Start the app with PGLITE_DIR set to it. The old one is unchanged.`);
        } catch (error) {
          ctx.err(`The rebuild stopped part-way. Delete ${into} before trying again; the old database is unchanged.`);
          throw error;
        } finally {
          await fresh.close();
        }
      } finally {
        await old.close();
      }
      return 0;
    },
    ctx.err,
    (e): e is Error => e instanceof StatementsError || e instanceof OfxError || e instanceof SimplefinError,
  );
}
