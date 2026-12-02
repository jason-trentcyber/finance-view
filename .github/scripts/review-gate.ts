// Decides whether the review agent runs for a pull_request_target event (issue #19).
//
// A review spends the maintainer's model credential. pull_request_target fires for a pull request from a
// fork without anyone approving it, so a fork is reviewed only when the maintainer asks for it by adding
// the `review:ok` label, which takes triage access to add. The label is a request for one review of the
// current commit: it is removed as that review starts, and any later push, reopen or other event finds
// the pull request waiting again. Reviews are started by the label being added, never by it being present.
//
// Run by .github/workflows/review.yml from main's copy of this file, never a pull request's.
// Usage: node .github/scripts/review-gate.ts   (reads ACTION, LABEL, LABELS, HEAD_REPO, GITHUB_REPOSITORY)

import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const OPT_IN_LABEL = "review:ok";

export interface GateInput {
  /** The pull_request_target action: opened, synchronize, reopened, ready_for_review, labeled. */
  action: string;
  /** For `labeled`, the label that was just added. */
  label?: string;
  /** Labels on the pull request when the event fired. */
  labels: readonly string[];
  /** `owner/name` of the repository the change comes from. Missing when the fork has been deleted. */
  headRepo?: string | null;
  /** `owner/name` of this repository. */
  baseRepo: string;
}

export interface Gate {
  /** Run the review, and spend. */
  review: boolean;
  /** Remove the opt-in label from the pull request. */
  clear: boolean;
  /** Set the "Review agent" status to pending, so the required check is neither passed nor missing. */
  waiting: boolean;
}

export function gate(i: GateInput): Gate {
  // GitHub compares label names without regard to case, in its own expressions and when it keeps them unique.
  const isOptIn = (l: string | undefined) => l?.toLowerCase() === OPT_IN_LABEL;
  const present = i.labels.some(isOptIn);
  if (i.action === "labeled") {
    // Any other label is not a review request, on a fork or on a branch of this repository.
    if (!isOptIn(i.label)) return { review: false, clear: false, waiting: false };
    return { review: true, clear: true, waiting: false };
  }
  // Anything that is not provably this repository is a fork, a deleted one included.
  const fork = !i.headRepo || i.headRepo !== i.baseRepo;
  if (!fork) return { review: true, clear: present, waiting: false };
  return { review: false, clear: present, waiting: true };
}

function main() {
  const baseRepo = process.env.GITHUB_REPOSITORY;
  const action = process.env.ACTION;
  if (!baseRepo || !action) throw new Error("review-gate needs ACTION and GITHUB_REPOSITORY");
  const labels = JSON.parse(process.env.LABELS || "[]") as unknown;
  if (!Array.isArray(labels) || labels.some((l) => typeof l !== "string")) throw new Error("LABELS is not a JSON list of label names");
  const g = gate({ action, label: process.env.LABEL || undefined, labels: labels as string[], headRepo: process.env.HEAD_REPO || null, baseRepo });
  console.log(`action=${action} from=${process.env.HEAD_REPO || "(deleted fork)"}: ${JSON.stringify(g)}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `review=${g.review}\nclear=${g.clear}\nwaiting=${g.waiting}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e: unknown) {
    // No outputs are written, so no later step runs and no status is set: the required check stays missing.
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
