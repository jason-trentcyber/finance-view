import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { outsideRepository, parseAccessUrl, SimplefinError } from "@/ingest/simplefin";
import { exitCodeOf, type CommandContext } from "./context";

export type ClaimFetch = (url: URL, init: { method: string; headers: Record<string, string>; redirect: "error" }) => Promise<{ status: number; text(): Promise<string> }>;

/**
 * Claims a SimpleFIN setup token, once, and writes the access URL it returns to a file (ADR-0006).
 * `scripts/simplefin-claim.ts` calls this; its documentation is there.
 */
export function claim(ctx: CommandContext & { fetch: ClaimFetch }): Promise<number> {
  return exitCodeOf(
    async () => {
      const tokenFile = outsideRepository("FINANCE_VIEW_SIMPLEFIN_SETUP_TOKEN_FILE", ctx.env, ctx.cwd);
      const accessFile = outsideRepository("FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE", ctx.env, ctx.cwd);
      if (existsSync(accessFile)) throw new SimplefinError("The access file already exists. Remove it first if you mean to replace the credential.");

      let claimUrl: URL;
      try {
        claimUrl = new URL(Buffer.from(readFileSync(tokenFile, "utf8").trim(), "base64").toString("utf8"));
      } catch {
        throw new SimplefinError("The setup token file does not hold a SimpleFIN setup token.");
      }
      if (claimUrl.protocol !== "https:") throw new SimplefinError("The setup token does not point at an https address.");

      let response: Awaited<ReturnType<ClaimFetch>>;
      try {
        response = await ctx.fetch(claimUrl, { method: "POST", headers: { "Content-Length": "0" }, redirect: "error" });
      } catch {
        throw new SimplefinError(`SimpleFIN could not be reached at ${claimUrl.host}.`);
      }
      if (response.status === 403) throw new SimplefinError("SimpleFIN refused the setup token. It may have been claimed already; make a new one at the Bridge.");
      if (response.status !== 200) throw new SimplefinError(`SimpleFIN answered ${response.status} to the claim.`);
      const accessUrl = (await response.text()).trim();
      // Checked before it is kept, so a page of HTML is never saved as a credential.
      const access = parseAccessUrl(accessUrl);
      writeFileSync(accessFile, `${accessUrl}\n`, { mode: 0o600, flag: "wx" });
      ctx.out(`claimed: the access URL for ${new URL(access.baseUrl).host} is in ${accessFile}. The setup token is spent and its file can be deleted.`);
      return 0;
    },
    ctx.err,
    (e): e is SimplefinError => e instanceof SimplefinError,
  );
}
