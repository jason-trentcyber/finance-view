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
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { outsideRepository, parseAccessUrl, SimplefinError } from "../src/ingest/simplefin";

async function main() {
  const tokenFile = outsideRepository("FINANCE_VIEW_SIMPLEFIN_SETUP_TOKEN_FILE", process.env, process.cwd());
  const accessFile = outsideRepository("FINANCE_VIEW_SIMPLEFIN_ACCESS_FILE", process.env, process.cwd());
  if (existsSync(accessFile)) throw new SimplefinError("The access file already exists. Remove it first if you mean to replace the credential.");

  let claimUrl: URL;
  try {
    claimUrl = new URL(Buffer.from(readFileSync(tokenFile, "utf8").trim(), "base64").toString("utf8"));
  } catch {
    throw new SimplefinError("The setup token file does not hold a SimpleFIN setup token.");
  }
  if (claimUrl.protocol !== "https:") throw new SimplefinError("The setup token does not point at an https address.");

  let response: Response;
  try {
    response = await fetch(claimUrl, { method: "POST", headers: { "Content-Length": "0" }, redirect: "error" });
  } catch {
    throw new SimplefinError(`SimpleFIN could not be reached at ${claimUrl.host}.`);
  }
  if (response.status === 403) throw new SimplefinError("SimpleFIN refused the setup token. It may have been claimed already; make a new one at the Bridge.");
  if (response.status !== 200) throw new SimplefinError(`SimpleFIN answered ${response.status} to the claim.`);
  const accessUrl = (await response.text()).trim();
  // Checked before it is kept, so a page of HTML is never saved as a credential.
  const access = parseAccessUrl(accessUrl);
  writeFileSync(accessFile, `${accessUrl}\n`, { mode: 0o600, flag: "wx" });
  console.log(`claimed: the access URL for ${new URL(access.baseUrl).host} is in ${accessFile}. The setup token is spent and its file can be deleted.`);
}

main().catch((error) => {
  if (error instanceof SimplefinError) {
    console.error(`refused: ${error.message}`);
    process.exit(2);
  }
  console.error(`failed: ${error instanceof Error ? error.name : "unknown error"}`);
  process.exit(1);
});
