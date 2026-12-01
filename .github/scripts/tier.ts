// The merge tier of a pull request, decided by the paths it touches (docs/AI-GOVERNANCE.md, "Merging by risk").
// Tier 1 merges itself on green checks; tiers 2 and 3 wait for the maintainer.
//
// Run by .github/workflows/merge-by-tier.yml from main's copy of this file, never a pull request's.
// Usage: node .github/scripts/tier.ts <pr-number>   (needs GH_TOKEN and GITHUB_REPOSITORY)

import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type Tier = 1 | 2 | 3;

/** Auth, real-data handling, ingestion, infrastructure, `.claude/`, `.github/`, ADRs, the governance document, eval baselines. */
const TIER_3: RegExp[] = [
  /^\.claude\//,
  /^\.github\//,
  /^docs\/adr\//,
  /^docs\/AI-GOVERNANCE\.md$/,
  // Infrastructure
  /^deploy\//,
  /^scripts\/deploy\//,
  /^scripts\/check-container\.sh$/,
  /^Dockerfile$/,
  /^\.dockerignore$/,
  // Real-data handling: the database, its migrations and connection settings
  /^drizzle\//,
  /^drizzle\.config\.ts$/,
  /^src\/db\//,
  /^src\/server\/db\.ts$/,
  /^env\.example$/,
  // Ingestion
  /^src\/ingest\//,
  // Auth (none yet; these are where it will live)
  /^src\/auth\//,
  /^src\/(middleware|proxy)\.ts$/,
  // Eval baselines
  /^evals\/(.*\/)?baseline[^/]*$/,
];

/** Documentation and copy. Anything under docs/ that is not tier 3, plus the README. */
const TIER_1: RegExp[] = [/^docs\//, /^README\.md$/];

export function tierOfPath(path: string): Tier {
  if (TIER_3.some((re) => re.test(path))) return 3;
  if (TIER_1.some((re) => re.test(path))) return 1;
  return 2;
}

export interface ChangedFile {
  filename: string;
  previous_filename?: string;
}

/** The highest tier among every path touched, both sides of a rename included. No files at all is not tier 1. */
export function tierOfChange(files: readonly ChangedFile[]): Tier {
  if (files.length === 0) return 2;
  let tier: Tier = 1;
  for (const f of files) {
    for (const p of [f.filename, f.previous_filename]) {
      if (p) tier = Math.max(tier, tierOfPath(p)) as Tier;
    }
  }
  return tier;
}

// GitHub lists at most 3000 files for a pull request. A list that long is treated as incomplete.
export const FILE_LIST_LIMIT = 3000;

async function listFiles(repo: string, pr: number, token: string): Promise<ChangedFile[]> {
  const files: ChangedFile[] = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`https://api.github.com/repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
    });
    if (!res.ok) throw new Error(`listing files of #${pr}: HTTP ${res.status}`);
    const batch = (await res.json()) as ChangedFile[];
    files.push(...batch);
    if (batch.length < 100) return files;
  }
}

async function main() {
  const pr = Number(process.argv[2]);
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN;
  if (!pr || !repo || !token) throw new Error("usage: GH_TOKEN=… GITHUB_REPOSITORY=owner/name node .github/scripts/tier.ts <pr>");
  const files = await listFiles(repo, pr, token);
  const tier: Tier = files.length >= FILE_LIST_LIMIT ? 3 : tierOfChange(files);
  const lines = files.map((f) => {
    const t = Math.max(tierOfPath(f.filename), f.previous_filename ? tierOfPath(f.previous_filename) : 1);
    return `| ${t} | \`${f.previous_filename ? `${f.previous_filename} → ` : ""}${f.filename}\` |`;
  });
  const summary = [`### Merge tier ${tier}`, "", `${files.length} changed file(s).`, "", "| Tier | Path |", "|---|---|", ...lines, ""].join("\n");
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tier=${tier}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
