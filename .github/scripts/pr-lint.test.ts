import { describe, expect, it } from "vitest";
import { BASELINE_PATH, baselineChanges, lint, linkedIssues, modelLine, type ChangedFile, type PullRequest } from "./pr-lint";
import { tierOfPath } from "./tier";

// Issue #2, item 3.
const repo = "jason-trentcyber/finance-view";
const good: PullRequest = {
  body: "## Summary\n\nx\n\n## Linked issue\n\nCloses #2\n\n## Model\n\nModel: claude-opus-5-5\n",
  labels: [{ name: "agent:claude-code" }, { name: "enhancement" }],
  user: { login: "someone", type: "User" },
};
const with_ = (p: Partial<PullRequest>): PullRequest => ({ ...good, ...p });

describe("pr-lint", () => {
  it("passes a pull request with one issue, one agent label and a model", () => {
    expect(lint(good, repo)).toEqual({ exempt: false, problems: [], issues: [2] });
  });

  it("fails a second agent:* label, and passes again once it is removed", () => {
    const two = with_({ labels: [{ name: "agent:claude-code" }, { name: "agent:human" }] });
    expect(lint(two, repo).problems).toEqual([expect.stringContaining("found 2 (agent:claude-code, agent:human)")]);
    expect(lint(with_({ labels: [{ name: "agent:claude-code" }] }), repo).problems).toEqual([]);
  });

  it("fails no agent label", () => {
    expect(lint(with_({ labels: [{ name: "model:budget" }] }), repo).problems).toEqual([expect.stringContaining("found 0")]);
  });

  it("fails the unfilled template: an empty Model: line and a bare Closes #", () => {
    const template = "## Linked issue\n\nCloses #\n\n## Model\n\nModel: \n\n<!-- Model: claude -->\n";
    expect(lint(with_({ body: template }), repo).problems).toHaveLength(2);
    expect(lint(with_({ body: null }), repo).problems).toHaveLength(2);
  });

  it("ignores a Model line or issue link that only appears inside a comment", () => {
    expect(modelLine("<!--\nModel: x\n-->")).toBe("");
    expect(linkedIssues("<!-- Closes #4 -->", repo)).toEqual([]);
  });

  it("reads the closing keywords GitHub reads, and full issue links to this repository only", () => {
    expect(linkedIssues("Fixes #7", repo)).toEqual([7]);
    expect(linkedIssues("resolved: #8", repo)).toEqual([8]);
    expect(linkedIssues(`Closes https://github.com/${repo}/issues/9`, repo)).toEqual([9]);
    expect(linkedIssues("Closes https://github.com/someone/else/issues/9", repo)).toEqual([]);
    expect(linkedIssues("Relates to #3", repo)).toEqual([]);
  });

  it("fails more than one linked issue", () => {
    expect(lint(with_({ body: "Closes #2\nCloses #3\nModel: m" }), repo).problems).toEqual([expect.stringContaining("One issue per pull request")]);
  });

  it("accepts a bold or quoted Model line", () => {
    expect(modelLine("**Model:** claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(modelLine("> Model: x")).toBe("x");
  });

  it("exempts dependency bots, and only real bot accounts", () => {
    const bot = { body: "", labels: [], user: { login: "dependabot[bot]", type: "Bot" } };
    expect(lint(bot, repo).exempt).toBe(true);
    expect(lint({ ...bot, user: { login: "dependabot[bot]", type: "User" } }, repo).exempt).toBe(false);
  });
});

// Issue #3, check 5: pr-lint fails a pull request that modifies the eval baseline without the agent:human label.
describe("pr-lint: an eval baseline is only raised by the maintainer", () => {
  const baseline = "evals/baseline.json";
  const touching = (status: string, extra: Partial<ChangedFile> = {}): ChangedFile[] => [{ filename: "src/naming/prompt.ts", status: "modified" }, { filename: baseline, status, ...extra }];
  const human = with_({ labels: [{ name: "agent:human" }] });
  const refusal = [expect.stringContaining("changes or removes an eval baseline (evals/baseline.json)")];

  it("fails a pull request that modifies the baseline under an agent's label, and passes the same change under agent:human", () => {
    expect(lint(good, repo, touching("modified")).problems).toEqual(refusal);
    expect(lint(with_({ labels: [{ name: "agent:hermes" }] }), repo, touching("modified")).problems).toEqual(refusal);
    expect(lint(human, repo, touching("modified")).problems).toEqual([]);
  });

  it("fails a removal, and a rename or a copy on either side, the same way", () => {
    expect(lint(good, repo, touching("removed")).problems).toEqual(refusal);
    expect(lint(good, repo, touching("changed")).problems).toEqual(refusal);
    expect(lint(good, repo, [{ filename: "evals/old.json", status: "renamed", previous_filename: baseline }]).problems).toEqual(refusal);
    expect(lint(good, repo, [{ filename: baseline, status: "renamed", previous_filename: "evals/draft.json" }]).problems).toEqual(refusal);
    expect(lint(good, repo, [{ filename: baseline, status: "copied", previous_filename: "evals/draft.json" }]).problems).toEqual(refusal);
    expect(lint(human, repo, touching("removed")).problems).toEqual([]);
  });

  it("allows the first baseline: a file that is added, under the pull request's own label", () => {
    expect(lint(good, repo, touching("added")).problems).toEqual([]);
    expect(baselineChanges(touching("added"))).toEqual([]);
  });

  it("is not moved by a pull request that touches no baseline, or by files that only look like one", () => {
    expect(lint(good, repo, [{ filename: "evals/golden.ts", status: "modified" }, { filename: "evals/recordings/abc.json", status: "removed" }]).problems).toEqual([]);
    expect(baselineChanges([{ filename: "docs/baseline.json", status: "modified" }, { filename: "evals/baselines/notes.md", status: "modified" }, { filename: "src/evals/baseline.json", status: "modified" }])).toEqual([]);
  });

  it("names every baseline file touched, once", () => {
    const files: ChangedFile[] = [{ filename: "evals/naming/baseline-2.json", status: "modified" }, { filename: baseline, status: "modified" }, { filename: "evals/x.json", status: "renamed", previous_filename: baseline }];
    expect(baselineChanges(files)).toEqual(["evals/baseline.json", "evals/naming/baseline-2.json"]);
  });

  it("does not exempt a dependency bot from it", () => {
    const bot: PullRequest = { body: "", labels: [], user: { login: "dependabot[bot]", type: "Bot" } };
    expect(lint(bot, repo, touching("modified"))).toEqual({ exempt: false, problems: refusal, issues: [] });
    expect(lint(bot, repo, touching("added")).exempt).toBe(true);
  });

  it("reads a baseline as the same paths merge-by-tier puts in tier 3", () => {
    for (const p of ["evals/baseline.json", "evals/baseline", "evals/naming/baseline-2026.json"]) {
      expect(BASELINE_PATH.test(p), p).toBe(true);
      expect(tierOfPath(p), p).toBe(3);
    }
    for (const p of ["evals/golden.ts", "evals/recordings/0a.json", "evals/README.md"]) expect(BASELINE_PATH.test(p), p).toBe(false);
  });
});
