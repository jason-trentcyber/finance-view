import { openDb } from "@/db/client";
import { isDemo } from "@/demo/mode";
import { nameWaiting, waitingLeftOver } from "@/ingest/ingest";
import { outsideRepository, SimplefinError } from "@/ingest/simplefin";
import { HostedNamingError, instanceNaming } from "@/naming/hosted";
import { describeReport } from "@/naming/model";
import { HOSTED_MODEL, type Post } from "@/naming/openrouter";
import { batchesOf } from "@/naming/prompt";
import { MerchantListProvider } from "@/naming/provider";
import { exitCodeOf, type CommandContext } from "./context";

/**
 * Asks the hosted model about the transactions already waiting for review on an instance (ADR-0013).
 * `scripts/name-waiting.ts` calls this; its documentation is there.
 * Exit codes: 0 done (or, without --go, counted), 4 a request got no usable answer, 2 refused, 1 failed.
 */
export function nameWaitingCommand(ctx: CommandContext & { post?: Post }): Promise<number> {
  return exitCodeOf(
    async () => {
      for (const a of ctx.args) if (a !== "--go") throw new HostedNamingError(`${a.startsWith("--") ? a : "An argument"} is not an option here. The only one is --go.`);
      const go = ctx.args.includes("--go");
      if (isDemo(ctx.env)) throw new HostedNamingError("This is the demo. It never sends anything to a model.");
      const naming = instanceNaming(ctx.env, ctx.cwd, ctx.post);
      if (naming.problem) throw new HostedNamingError(naming.problem);
      if (!naming.hosted) throw new HostedNamingError("Hosted naming is off. It is switched on with FINANCE_VIEW_HOSTED_NAMING=on and FINANCE_VIEW_OPENROUTER_KEY_FILE (docs/private-instance.md).");
      const dir = ctx.env.DATABASE_URL ? undefined : outsideRepository("PGLITE_DIR", ctx.env, ctx.cwd);

      const { db, close } = await openDb({ url: ctx.env.DATABASE_URL ?? "", dir });
      try {
        // What a rule or the built-in list would name is never sent, so it is not counted as sent either.
        const before = await waitingLeftOver(db, new MerchantListProvider());
        const requests = batchesOf(before.descriptions);
        const distinct = requests.reduce((n, r) => n + r.length, 0);
        ctx.out(`${before.waiting} transaction(s) waiting for review; ${before.descriptions.length} of them are named by no rule and not by the built-in list.`);
        if (!go) {
          ctx.out(`With --go, ${distinct} distinct description(s) would be sent to ${HOSTED_MODEL} in ${requests.length} request(s): the description text and nothing else.`);
          ctx.out("Nothing was sent and nothing was written. This was the check.");
          return 0;
        }
        const named = await nameWaiting(db, naming.provider);
        const report = naming.hosted.report();
        ctx.out(describeReport(report));
        ctx.out(`${named} transaction(s) named, each marked as a guess; ${before.waiting - named} still waiting for review.`);
        return report.failures.length ? 4 : 0;
      } finally {
        await close();
      }
    },
    ctx.err,
    (e): e is Error => e instanceof HostedNamingError || e instanceof SimplefinError,
  );
}
