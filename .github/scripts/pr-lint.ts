// Provenance check for every pull request (docs/AI-GOVERNANCE.md, "Provenance"):
// one linked issue, exactly one `agent:*` label, and a non-empty `Model:` line.
// Dependency-update bots are exempt; their identity is their provenance.
//
// It also holds the rule that an eval baseline is only raised by the maintainer (issue #3, check 5): a pull
// request that changes or removes a baseline file needs the `agent:human` label. Nobody is exempt from that.
//
// Usage: node .github/scripts/pr-lint.ts <pr-number>   (needs GH_TOKEN and GITHUB_REPOSITORY)

import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const EXEMPT_BOTS = ["dependabot[bot]", "renovate[bot]"];

export interface PullRequest {
  body: string | null;
  labels: { name: string }[];
  user: { login: string; type: string };
}

/** Text inside HTML comments is template guidance, not content. */
export function stripComments(body: string): string {
  return body.replace(/<!--[\s\S]*?(-->|$)/g, "");
}

/** Issue numbers the body closes with a GitHub closing keyword, as `#n` or as a link to this repository's issue. */
export function linkedIssues(body: string, repo: string): number[] {
  const text = stripComments(body);
  const repoRe = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+(?:#|(?:${repoRe})#|https://github\.com/${repoRe}/issues/)(\d+)\b`,
    "gi",
  );
  return [...new Set([...text.matchAll(re)].map((m) => Number(m[1])))];
}

/** The value of the first `Model:` line, or "" when there is none or it is empty. */
export function modelLine(body: string): string {
  const m = stripComments(body).match(/^[ \t>*_-]*Model:[ \t*_]*(.*?)[ \t*_]*$/im);
  return m?.[1]?.trim() ?? "";
}

/** A file a pull request touches, as GitHub lists it. */
export interface ChangedFile {
  filename: string;
  /** "added", "modified", "removed", "renamed", "copied", "changed" or "unchanged". */
  status: string;
  previous_filename?: string;
}

/** An eval baseline: the same paths `.github/scripts/tier.ts` puts in tier 3 as "eval baselines". */
export const BASELINE_PATH = /^evals\/(.*\/)?baseline[^/]*$/;
export const HUMAN_LABEL = "agent:human";

/**
 * The baseline files this pull request changes in a way only the maintainer may. Adding one that was not there is
 * the first baseline and is allowed under any label. Anything else that touches one is not: a modification, a
 * removal, and a rename or copy on either side, since a rename away removes it and a rename onto the path replaces it.
 */
export function baselineChanges(files: readonly ChangedFile[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    if (BASELINE_PATH.test(f.filename) && f.status !== "added") out.add(f.filename);
    if (f.previous_filename && BASELINE_PATH.test(f.previous_filename)) out.add(f.previous_filename);
  }
  return [...out].sort();
}

export interface LintResult {
  exempt: boolean;
  problems: string[];
  /** Issue numbers to confirm exist; checked against the API by the caller. */
  issues: number[];
}

export function lint(pr: PullRequest, repo: string, files: readonly ChangedFile[] = []): LintResult {
  const problems: string[] = [];
  const baselines = baselineChanges(files);
  if (baselines.length && !pr.labels.some((l) => l.name === HUMAN_LABEL)) {
    problems.push(`This pull request changes or removes an eval baseline (${baselines.join(", ")}). A baseline is only raised by the maintainer: that needs the ${HUMAN_LABEL} label.`);
  }
  if (pr.user.type === "Bot" && EXEMPT_BOTS.includes(pr.user.login)) return { exempt: problems.length === 0, problems, issues: [] };
  const body = pr.body ?? "";

  const issues = linkedIssues(body, repo);
  if (issues.length === 0) problems.push('No linked issue. Add a line such as "Closes #12" to the body.');
  else if (issues.length > 1) problems.push(`One issue per pull request; the body closes ${issues.map((n) => `#${n}`).join(", ")}.`);

  const agent = pr.labels.map((l) => l.name).filter((n) => n.startsWith("agent:"));
  if (agent.length !== 1) {
    problems.push(
      `Exactly one agent:* label is required; found ${agent.length}${agent.length ? ` (${agent.join(", ")})` : ""}. Use agent:claude-code, agent:hermes or agent:human.`,
    );
  }

  if (!modelLine(body)) problems.push('No model named. Add a "Model: <model that wrote the change>" line to the body.');

  return { exempt: false, problems, issues };
}

async function gh(path: string, token: string): Promise<Response> {
  return fetch(`https://api.github.com/${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
  });
}

// GitHub lists at most 3000 files for a pull request. A list that long is treated as incomplete.
export const FILE_LIST_LIMIT = 3000;

async function listFiles(repo: string, pr: number, token: string): Promise<ChangedFile[]> {
  const files: ChangedFile[] = [];
  for (let page = 1; ; page++) {
    const res = await gh(`repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`, token);
    if (!res.ok) throw new Error(`listing files of #${pr}: HTTP ${res.status}`);
    const batch = (await res.json()) as ChangedFile[];
    files.push(...batch);
    if (batch.length < 100) return files;
  }
}

async function main() {
  const number = Number(process.argv[2]);
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN;
  if (!number || !repo || !token) throw new Error("usage: GH_TOKEN=… GITHUB_REPOSITORY=owner/name node .github/scripts/pr-lint.ts <pr>");

  // Read the pull request now rather than from the event, so a re-run sees the current labels and body.
  const res = await gh(`repos/${repo}/pulls/${number}`, token);
  if (!res.ok) throw new Error(`reading #${number}: HTTP ${res.status}`);
  const pr = (await res.json()) as PullRequest;
  const files = await listFiles(repo, number, token);
  const result = lint(pr, repo, files);
  if (files.length >= FILE_LIST_LIMIT) result.problems.push(`This pull request lists ${files.length} files, which may not be all of them, so whether it touches an eval baseline cannot be checked.`);

  for (const n of result.issues.length === 1 ? result.issues : []) {
    const r = await gh(`repos/${repo}/issues/${n}`, token);
    const issue = r.ok ? ((await r.json()) as { pull_request?: unknown }) : null;
    if (!issue) result.problems.push(`The linked issue #${n} does not exist in ${repo}.`);
    else if (issue.pull_request) result.problems.push(`#${n} is a pull request, not an issue.`);
  }

  const lines = result.exempt
    ? [`Exempt: opened by ${pr.user.login}.`]
    : result.problems.length
      ? ["PR lint failed:", ...result.problems.map((p) => `- ${p}`)]
      : [`PR lint passed: closes #${result.issues[0]}, label ${pr.labels.find((l) => l.name.startsWith("agent:"))?.name}, Model: ${modelLine(pr.body ?? "")}.`];
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  for (const p of result.problems) console.log(`::error title=PR lint::${p}`);
  if (result.problems.length) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
