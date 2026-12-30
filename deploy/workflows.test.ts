import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OPT_IN_LABEL } from "../.github/scripts/review-gate";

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

    // Issue #19: pull_request_target runs for a fork without approval, so nothing that spends may run
    // before, or without, the gate in .github/scripts/review-gate.ts saying so.
    describe("the review agent's gate", () => {
      const review = read("review.yml");
      const steps = review.slice(review.indexOf("\n    steps:")).split(/\n {6}- /).slice(1);
      const gateAt = steps.findIndex((s) => /^\s+id: gate$/m.test(s));
      /** The step's whole `if:` line, so a condition cannot be widened with `||` and still pass. */
      const condition = (s: string | undefined) => s?.match(/^\s+if: (.+)$/m)?.[1];
      const named = (name: string) => steps.find((s) => s.startsWith(`name: ${name}`));

      it("runs main's gate script before any step that installs or calls the model", () => {
        expect(gateAt).toBeGreaterThan(-1);
        expect(steps[gateAt]).toContain("run: node .github/scripts/review-gate.ts");
        const spending = steps.map((s, i) => ({ s, i })).filter(({ s }) => /secrets\.|claude|review\.ts/i.test(s) && !/review-gate\.ts/.test(s));
        expect(spending.map(({ s }) => s.split("\n")[0])).toEqual(["name: Install Claude Code", "name: Review"]);
        for (const { s, i } of spending) {
          expect(i, s.split("\n")[0]).toBeGreaterThan(gateAt);
          expect(condition(s), s.split("\n")[0]).toBe("steps.gate.outputs.review == 'true'");
        }
      });
      it("removes the label when the gate says so", () => {
        const remove = named("Remove the review:ok label");
        expect(condition(remove)).toBe("steps.gate.outputs.clear == 'true'");
        expect(remove).toContain('gh api -X DELETE "repos/$GITHUB_REPOSITORY/issues/$PR/labels/review%3Aok"');
      });
      it("reports whenever a review was started, and only then, so no status is left as Reviewing and a waiting fork keeps its own", () => {
        const report = named("Report the result");
        expect(condition(report)).toBe("always() && steps.gate.outputs.review == 'true'");
        // The review reads the pull request by number; a result for a commit the pull request has left is a failure.
        expect(report).toMatch(/pulls\/\$PR" --jq \.head\.sha\)" != "\$HEAD_SHA" \]; then state=failure/);
      });
      it("marks a fork as waiting without overwriting a result its commit already has", () => {
        const waiting = named("Mark a fork as waiting");
        expect(condition(waiting)).toBe("steps.gate.outputs.waiting == 'true'");
        expect(waiting).toContain('commits/$HEAD_SHA/statuses');
        expect(waiting).toMatch(/case "\$latest" in\n\s+none\|"Waiting for the maintainer"\*\)\n\s+gh api "repos\/\$GITHUB_REPOSITORY\/statuses\/\$HEAD_SHA" -f state=pending -f context="Review agent"/);
        // Nothing else in the step posts a status.
        expect(waiting!.match(/statuses\/\$HEAD_SHA" -f/g)).toHaveLength(1);
      });
      it("takes the model secret from an environment, which the maintainer limits to main", () => {
        expect(review).toMatch(/pull_request_target:\n\s+types: \[opened, synchronize, reopened, ready_for_review, labeled\]\n\npermissions: \{\}\n/);
        expect(review).toMatch(/^ {4}environment: review$/m);
      });
      it("is started by a label being added, and another label neither starts a job nor cancels a review", () => {
        expect(review).toContain("    if: github.event.pull_request.state == 'open' && github.event.pull_request.draft == false && (github.event.action != 'labeled' || github.event.label.name == 'review:ok')\n");
        expect(review).toMatch(/group: review-\$\{\{ github\.event\.pull_request\.number \}\}\$\{\{ github\.event\.action == 'labeled' && github\.event\.label\.name != 'review:ok' && format\('-other-label-\{0\}', github\.run_id\) \|\| '' \}\}/);
        // The label is spelled in three places in the workflow and once in the script; they have to agree.
        expect(new Set(review.match(/review(:|%3A)ok/g)!.map((l) => l.replace("%3A", ":")))).toEqual(new Set([OPT_IN_LABEL]));
      });
    });
  });
});

// Issue #24: GitHub's documentation ("Securely using pull_request_target") says pull_request_target is blocked in
// a public repository that has no event policy of its own, and a workflow that does not start never sets the
// required "Review agent" status. The policy lists the events allowed to start a workflow, so by the same
// documentation a workflow on any other event would not start either; that direction has not been tried here.
describe("the Actions event policy", () => {
  const policy = JSON.parse(readFileSync(path.resolve(__dirname, "../.github/policies/actions-events.json"), "utf8")) as {
    enforcement: string;
    conditions?: { workflow_path?: { include: string[]; exclude: string[] } };
    rules: { type: string; parameters?: { allowed_events?: string[] } }[];
  };
  /**
   * The events a workflow starts on: the keys one level under its `on:`. Read as text, since no YAML parser is a
   * dependency here, so a workflow must write `on:` once, as a block with two-space keys, ended by the next
   * top-level key; any other form fails below instead of hiding an event.
   */
  const events = (f: string) => {
    const lines = read(f).split("\n").filter((l) => !/^\s*#/.test(l));
    // Every top-level `on` key, however written, so a second one written inline cannot go unread.
    expect(lines.filter((l) => /^["']?on["']?\s*:/.test(l)), `${f}: \`on:\` must appear once, on a line of its own, with its events as keys beneath it`).toEqual(["on:"]);
    const rest = lines.slice(lines.indexOf("on:") + 1);
    const end = rest.findIndex((l) => /^\S/.test(l));
    // A bracket or a string carried on at the left margin would end the block early and drop the events after it.
    if (end !== -1) expect(rest[end], `${f}: the trigger block must end at a top-level key`).toMatch(/^[a-z-]+:/);
    const block = end === -1 ? rest : rest.slice(0, end);
    // Every line at the first level of the block is an event key; anything else at that level is a form this cannot read.
    const firstLevel = block.filter((l) => /^ {1,2}\S/.test(l));
    for (const l of firstLevel) expect(l, `${f}: unreadable trigger line`).toMatch(/^ {2}[a-z_]+:/);
    return firstLevel.map((l) => l.trim().split(":")[0]!);
  };

  it("allows exactly the events the workflows start on, for every workflow, and is enforced", () => {
    for (const f of files) expect(events(f).length, f).toBeGreaterThan(0);
    const used = [...new Set(files.flatMap(events))].sort();
    expect(used).toContain("pull_request_target");
    expect(policy.rules.map((r) => r.type)).toEqual(["restrict_action_events"]);
    expect(policy.rules[0]!.parameters?.allowed_events).toEqual(used);
    expect(policy.enforcement).toBe("active");
    // The policy covers every workflow file. Written out because GitHub returns it this way.
    expect(policy.conditions).toEqual({ workflow_path: { include: ["~ALL"], exclude: [] } });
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
    expect(jobNames).toEqual(["Lint, test and build", "Eval gate", "Browser checks", "Container image", "Kubernetes manifests", "Secret scan"]);
    // Issue #2: "PR lint" is the job in pr-lint.yml; "Review agent" is the commit status review.yml sets.
    expect(read("pr-lint.yml")).toMatch(/^ {4}name: PR lint$/m);
    expect(read("review.yml")).toContain('context="Review agent"');
    expect(required?.required_status_checks?.map((c) => c.context)).toEqual([...jobNames, "PR lint", "Review agent"]);
    // 15368 is the GitHub Actions app, so a status from anywhere else cannot satisfy the rule.
    for (const check of required!.required_status_checks!) expect(check.integration_id, check.context).toBe(15368);
  });

  // Issue #3, check 6: the eval job is its own required check and is not path-filtered.
  describe("the eval gate", () => {
    const ci = read("ci.yml");
    const triggers = ci.slice(ci.indexOf("\non:"), ci.indexOf("\npermissions:"));
    const jobs = ci.slice(ci.indexOf("\njobs:")).split(/\n(?= {2}[a-z][a-z-]*:\n)/).slice(1);
    const job = jobs.find((j) => /^ {4}name: Eval gate$/m.test(j));

    it("is a job of its own in CI, and required to merge by its exact name", () => {
      expect(jobs.filter((j) => /npm run eval\b/.test(j))).toEqual([job]);
      expect(job).toMatch(/^ {2}eval:\n/);
      expect(job).toMatch(/^ {8}run: npm run eval$/m);
      expect(required?.required_status_checks).toContainEqual({ context: "Eval gate", integration_id: 15368 });
    });

    it("is not path-filtered and not conditional: it runs on every pull request, and a failure is a failure", () => {
      expect(triggers).toMatch(/^ {2}pull_request:\n {2}push:\n {4}branches: \[main\]\n$/m);
      expect(ci).not.toMatch(/^\s*paths(-ignore)?:/m);
      expect(job).not.toMatch(/^\s*if:/m);
      expect(job).not.toMatch(/continue-on-error|needs:/);
    });

    it("is given no secret and no credential, and never records", () => {
      expect(job).not.toMatch(/secrets\.|^\s*env:|environment:/m);
      expect(job).not.toMatch(/KEY|TOKEN/);
      expect(ci).not.toMatch(/eval:record|eval:baseline/);
      for (const f of files) expect(read(f), f).not.toMatch(/eval:record|eval:baseline|OPENROUTER/);
    });
  });

  it("requires a pull request to be tested against the current main before it merges", () => {
    // #10 and #11 each passed alone and failed together; an up-to-date branch is tested together.
    expect(required?.strict_required_status_checks_policy).toBe(true);
  });
});
