import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Milestone 2, checks 9, 10 and 11, read from the workflow files themselves.

const dir = path.resolve(__dirname, "../.github/workflows");
const files = readdirSync(dir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));
const read = (f: string) => readFileSync(path.join(dir, f), "utf8");

describe("workflows", () => {
  it("check 11: every action in every workflow is pinned to a full commit SHA", () => {
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) {
      for (const [, ref] of read(f).matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)) {
        expect(ref, `${f}: ${ref}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      }
    }
  });

  describe("the deploy workflow", () => {
    const deploy = read("deploy.yml");
    const triggers = deploy.slice(deploy.indexOf("\non:"), deploy.indexOf("\npermissions:"));
    it("check 10: runs only after CI on main, never on a pull request, and starts with no permissions", () => {
      expect(triggers).toMatch(/workflow_run:\n\s+workflows: \[CI\]\n\s+types: \[completed\]\n\s+branches: \[main\]/);
      expect(triggers).not.toMatch(/pull_request|push:|workflow_dispatch|issue_comment/);
      expect(deploy).toMatch(/\npermissions: \{\}\n/);
      for (const cond of ["conclusion == 'success'", "event == 'push'", "head_branch == 'main'", "head_repository.full_name == github.repository"]) {
        expect(deploy).toContain(`github.event.workflow_run.${cond}`);
      }
    });
    it("check 9: deploys the commit CI tested, by digest, queued and never cancelled", () => {
      expect(deploy).toMatch(/concurrency:\n\s+group: deploy-demo\n\s+cancel-in-progress: false\n\s+queue: max/);
      expect(deploy).toContain("ref: ${{ github.event.workflow_run.head_sha }}");
      expect(deploy).toContain("run-id: ${{ github.event.workflow_run.id }}");
      expect(deploy).toContain('sed "s|image: IMAGE|image: $REF|"');
      expect(deploy).toContain("scripts/deploy/needs-deploy.sh");
    });
    it("check 12: rolls back a failed rollout and checks the public hostname for the new version", () => {
      expect(deploy).toContain("rollout undo deployment/finance-view");
      expect(deploy).toContain("HEALTH_URL: https://finance.jtrent.dev/api/health");
      expect(deploy).toContain('grep -q "\\"version\\":\\"$SHA\\""');
    });
  });

  it("CI never hands secrets to pull requests: it uses none", () => {
    expect(read("ci.yml")).not.toMatch(/secrets\./);
  });

  // Issue #2: the review agent holds a secret and merge-by-tier holds write access. Both run main's copy of
  // themselves (pull_request_target) and must never check out, build or run the pull request's code.
  describe("workflows that run with secrets or write access on a pull request", () => {
    const privileged = files.filter((f) => /^\s+pull_request_target:/m.test(read(f)));
    it("are exactly the review agent and merge-by-tier", () => {
      expect(privileged.sort()).toEqual(["merge-by-tier.yml", "review.yml"]);
    });
    it.each(privileged)("%s never checks out the pull request and never interpolates its text into a script", (f) => {
      const text = read(f);
      expect(text).not.toMatch(/ref:/);
      expect(text).not.toMatch(/github\.event\.pull_request\.(title|body|head\.ref|head\.label)/);
      expect(text).not.toMatch(/npm (ci|install)(?! --global)|npm run|npx /);
      expect(text).toMatch(/\npermissions: \{\}\n/);
    });
    it("only workflows on pull_request_target or main use secrets", () => {
      for (const f of files.filter((f) => !privileged.includes(f) && f !== "deploy.yml")) expect(read(f), f).not.toMatch(/secrets\./);
    });
  });
});

// Issue #14: a pull request with a failing check cannot merge into main.
describe("the main branch ruleset", () => {
  const ruleset = JSON.parse(readFileSync(path.resolve(__dirname, "../.github/rulesets/main.json"), "utf8")) as {
    rules: { type: string; parameters?: { strict_required_status_checks_policy?: boolean; required_status_checks?: { context: string; integration_id?: number }[] } }[];
  };
  const required = ruleset.rules.find((r) => r.type === "required_status_checks")?.parameters;
  const jobNames = [...read("ci.yml").matchAll(/^ {4}name: (.+)$/gm)].map((m) => m[1]!.trim());

  it("requires every CI job by its exact name, plus PR lint and the review agent, from GitHub Actions", () => {
    expect(jobNames).toEqual(["Lint, test and build", "Browser checks", "Container image", "Kubernetes manifests", "Secret scan"]);
    // Issue #2: "PR lint" is the job in pr-lint.yml; "Review agent" is the commit status review.yml sets.
    expect(read("pr-lint.yml")).toMatch(/^ {4}name: PR lint$/m);
    expect(read("review.yml")).toContain('context="Review agent"');
    expect(required?.required_status_checks?.map((c) => c.context)).toEqual([...jobNames, "PR lint", "Review agent"]);
    // 15368 is the GitHub Actions app, so a status from anywhere else cannot satisfy the rule.
    for (const check of required!.required_status_checks!) expect(check.integration_id, check.context).toBe(15368);
  });

  it("requires a pull request to be tested against the current main before it merges", () => {
    // #10 and #11 each passed alone and failed together; an up-to-date branch is tested together.
    expect(required?.strict_required_status_checks_policy).toBe(true);
  });
});
