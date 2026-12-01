import { describe, expect, it } from "vitest";
import { lint, linkedIssues, modelLine, type PullRequest } from "./pr-lint";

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
