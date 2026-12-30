import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// #20: Claude Code does not sandbox a hook, so the hooks put what they run in one themselves.
// Each test gets a throwaway project and a throwaway home directory; nothing of the developer's is read.

const hooks = __dirname;
const SECRET = "synthetic-known-hosts-line";

// Not under the system's temporary directory: the sandbox gives a command a fresh one of its own, so a
// home directory kept there would be writable, and this suite also has to pass when a hook runs it.
const scratch = path.resolve(hooks, "../../node_modules/.hooks-sandbox-test");
mkdirSync(scratch, { recursive: true });
const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function project() {
  const root = mkdtempSync(path.join(scratch, "p-"));
  made.push(root);
  const home = path.join(root, "home");
  const repo = path.join(root, "repo");
  mkdirSync(path.join(home, ".ssh"), { recursive: true });
  writeFileSync(path.join(home, ".ssh", "known_hosts"), SECRET);
  mkdirSync(path.join(repo, ".claude"), { recursive: true });
  cpSync(hooks, path.join(repo, ".claude", "hooks"), { recursive: true });
  cpSync(path.join(hooks, "..", "settings.json"), path.join(repo, ".claude", "settings.json"));
  execFileSync("git", ["init", "-q", repo]);
  return { home, repo };
}

/** Run a few lines of bash with lib.sh loaded, the way a hook loads it. */
function run(p: { home: string; repo: string }, script: string, noBwrap = false) {
  const prelude = [
    'HOOK_INPUT=\'{"session_id":"s1"}\'',
    ". .claude/hooks/lib.sh",
    noBwrap ? "bwrap() { return 127; }" : "",
    "sandbox_setup",
  ].join("\n");
  const r = spawnSync("bash", ["-c", `${prelude}\n${script}`], {
    cwd: p.repo,
    env: { ...process.env, HOME: p.home, CLAUDE_PROJECT_DIR: p.repo },
    encoding: "utf8",
  });
  return { status: r.status, out: r.stdout + r.stderr };
}

const canSandbox = run(project(), 'printf %s "$SANDBOX_NOTE"').out === "";

describe("what a hook runs, where a sandbox can be made", () => {
  it.skipIf(!canSandbox)("cannot read a path the settings deny, though the file is there", () => {
    const p = project();
    const file = path.join(p.home, ".ssh", "known_hosts");
    expect(readFileSync(file, "utf8")).toBe(SECRET);
    const r = run(p, `sandboxed cat "${file}"`);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("No such file or directory");
    expect(r.out).not.toContain(SECRET);
  });

  it.skipIf(!canSandbox)("cannot read a denied path that is inside the repository either", () => {
    const p = project();
    mkdirSync(path.join(p.repo, "private"));
    writeFileSync(path.join(p.repo, "private", "notes"), SECRET);
    writeFileSync(path.join(p.repo, ".claude", "settings.json"), JSON.stringify({ sandbox: { filesystem: { denyRead: ["private"] } } }));
    const r = run(p, "sandboxed cat private/notes; sandboxed cat .claude/settings.json");
    expect(r.out).toContain("No such file or directory");
    expect(r.out).not.toContain(SECRET);
    expect(r.out).toContain("denyRead");
  });

  it.skipIf(!canSandbox)("has no network but its own loopback", () => {
    const r = run(project(), `sandboxed node -e 'console.log(JSON.stringify(Object.keys(require("node:os").networkInterfaces())))'`);
    expect((JSON.parse(r.out) as string[]).filter((name) => name !== "lo")).toEqual([]);
  });

  it.skipIf(!canSandbox)("can write inside the repository and nowhere else in the home directory", () => {
    const p = project();
    const r = run(p, `sandboxed touch inside; echo "in=$?"; sandboxed touch "${p.home}/outside" 2>/dev/null; echo "out=$?"`);
    expect(r.out).toContain("in=0");
    expect(r.out).toContain("out=1");
  });

  it.skipIf(!canSandbox)("says nothing about the sandbox", () => {
    const r = run(project(), "unsandboxed_notice; say_if_unsandboxed; echo end");
    expect(r.out).toBe("end\n");
  });
});

describe("where no sandbox can be made", () => {
  it("the command still runs, and a hook that sends the agent back says it ran outside the sandbox", () => {
    const r = run(project(), '(send_back "Not done:" "$(sandboxed echo ran-anyway)")', true);
    expect(r.status).toBe(2);
    expect(r.out).toContain("ran-anyway");
    expect(r.out).toMatch(/OUTSIDE the sandbox: \S/);
  });

  it("a hook that passes tells the person once a session", () => {
    const r = run(project(), "say_if_unsandboxed; say_if_unsandboxed", true);
    const lines = r.out.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).systemMessage).toMatch(/OUTSIDE the sandbox/);
  });

  it("an empty list of denied paths is not treated as a sandbox", () => {
    const p = project();
    writeFileSync(path.join(p.repo, ".claude", "settings.json"), JSON.stringify({ sandbox: { filesystem: { denyRead: [] } } }));
    const r = run(p, "unsandboxed_notice");
    if (canSandbox) expect(r.out).toContain("the denied paths could not be read");
    else expect(r.out).toContain("OUTSIDE the sandbox");
  });
});

describe("the hook scripts", () => {
  it("run npm and npx only through the sandbox", () => {
    const scripts = readdirSync(hooks).filter((f) => f.endsWith(".sh") && f !== "lib.sh");
    expect(scripts.sort()).toEqual(["full-suite.sh", "lint-edited.sh", "test-related.sh"]);
    for (const f of scripts) {
      const text = readFileSync(path.join(hooks, f), "utf8");
      const runs = text.split("\n").filter((l) => /\$\((?:\S+ )?np[mx] /.test(l));
      expect(runs.length, f).toBeGreaterThan(0);
      for (const l of runs) expect(l, f).toMatch(/\$\(sandboxed np[mx] /);
      expect(text, f).toMatch(/^sandbox_setup$/m);
    }
  });
});
