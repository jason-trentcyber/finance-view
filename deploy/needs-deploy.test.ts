import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Milestone 2, check 9: a docs-only merge does not deploy.

const script = path.resolve(__dirname, "../scripts/deploy/needs-deploy.sh");
let repo: string;
let server: Server;
let reported = "";
let url = "";
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
function commit(file: string) {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), String(Math.random()));
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", file);
  return git("rev-parse", "HEAD");
}
const decide = (sha: string, version: string | null) => {
  reported = version === null ? "" : JSON.stringify({ status: "ok", version });
  // Asynchronous, so this process's stub server can answer the script's request.
  return promisify(execFile)("bash", [script, sha, url], { cwd: repo, encoding: "utf8" }).then((r) => r.stdout);
};

beforeAll(async () => {
  repo = mkdtempSync(path.join(tmpdir(), "needs-deploy-"));
  git("init", "-q");
  server = createServer((_, res) => (reported ? res.end(reported) : ((res.statusCode = 503), res.end())));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/health`;
});
afterAll(() => server.close());

describe("needs-deploy.sh", () => {
  it("skips a docs-only change, deploys a code change, and catches up code that was never deployed", async () => {
    const first = commit("src/app.ts");
    const docsOnly = commit("docs/notes.md");
    expect(await decide(docsOnly, first)).toContain("deploy=false\nreason=only documentation changed");
    const readme = commit("README.md");
    expect(await decide(readme, first)).toContain("deploy=false");
    const code = commit("src/other.ts");
    expect(await decide(code, first)).toContain("deploy=true");
    const workflow = commit(".github/workflows/deploy.yml");
    expect(await decide(workflow, code)).toContain("deploy=true");
    // The code commit's deploy failed, so the demo still reports `first`: the next docs merge ships it.
    const laterDocs = commit("docs/more.md");
    expect(await decide(laterDocs, first)).toContain("deploy=true");
    expect(await decide(laterDocs, laterDocs)).toContain("deploy=false\nreason=" + laterDocs + " is already deployed");
    expect(await decide(code, laterDocs)).toContain("deploy=false\nreason=a later commit");
  });

  it("deploys when the demo cannot say what it runs", async () => {
    const sha = commit("docs/x.md");
    expect(await decide(sha, null)).toContain("deploy=true\nreason=the demo reports no deployed commit");
    expect(await decide(sha, "f".repeat(40))).toContain("deploy=true\nreason=the deployed commit");
  });
});
