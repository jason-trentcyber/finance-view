import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { openDb } from "@/db/client";
import type { IsoDate } from "@/domain/dates";
import { outsideRepository, parseAccessUrl, SimplefinError, type Fetch } from "@/ingest/simplefin";
import { checkChoices, syncSimplefin, type AccountChoices } from "@/ingest/simplefin-sync";
import { defaultNamingProvider } from "@/naming/provider";
import { exitCodeOf, type CommandContext } from "./context";

/**
 * One sync from SimpleFIN Bridge into the configured database (ADR-0006).
 * `scripts/simplefin-sync.ts` calls this; its documentation is there.
 * Exit codes: 0 synced, 3 account types need confirming, 4 the Bridge reported a problem, 2 refused, 1 failed.
 */
export function sync(ctx: CommandContext & { fetch: Fetch; today: IsoDate }): Promise<number> {
  return exitCodeOf(
    async () => {
      const accessFile = outsideRepository("FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE", ctx.env, ctx.cwd);
      const accountsFile = outsideRepository("FINANCE_VIEW_SIMPLEFIN_ACCOUNTS_FILE", ctx.env, ctx.cwd);
      const dir = ctx.env.DATABASE_URL ? undefined : outsideRepository("PGLITE_DIR", ctx.env, ctx.cwd);

      const access = parseAccessUrl(readFileSync(accessFile, "utf8"));
      const choices: AccountChoices = existsSync(accountsFile) ? checkChoices(JSON.parse(readFileSync(accountsFile, "utf8"))) : {};

      const { db, close } = await openDb({ url: ctx.env.DATABASE_URL ?? "", dir });
      try {
        const result = await syncSimplefin(db, { access, choices, fetch: ctx.fetch, provider: defaultNamingProvider(), today: ctx.today, wholeYear: ctx.args.includes("--year") });
        if (result.status === "needs-account-types") {
          writeFileSync(accountsFile, `${JSON.stringify({ ...choices, ...result.missing }, null, 2)}\n`, { mode: 0o600 });
          ctx.out(
            `${Object.keys(result.missing).length} account(s) need a type before anything is imported. ` +
              `A first guess for each is in ${accountsFile}: check every "type" (or set it to "skip"), then run this again.`,
          );
          return 3;
        }
        ctx.out(
          `synced ${result.from} to ${result.until} in ${result.requests} request(s): ${result.accounts} account(s), ` +
            `${result.inserted} new transaction(s), ${result.skipped} already here, ${result.transfersLinked} transfer(s) linked, ` +
            `${result.named} named by rules, ${result.needsReview} waiting for review, ${result.skippedAccounts} account(s) skipped`,
        );
        if (result.notReturned.length) ctx.out(`${result.notReturned.length} account(s) in the accounts file were not returned by SimpleFIN: closed, or disconnected at the Bridge.`);
        if (result.shortHistory.length) ctx.out(`${result.shortHistory.length} account(s) came back with less than a year of history.`);
        if (result.errors.length) {
          ctx.out(`SimpleFIN reported ${result.errors.length} problem(s); the next sync will ask for the same days again:`);
          for (const e of result.errors) ctx.out(`  - ${e}`);
          return 4;
        }
        return 0;
      } finally {
        await close();
      }
    },
    ctx.err,
    (e): e is SimplefinError => e instanceof SimplefinError,
  );
}
