import type { LedgerTransaction } from "./ledger";

type Status = LedgerTransaction["status"];

/** A transaction named by the built-in merchant list or, on an instance with hosted naming on, by a model (ADR-0013): a guess a person has not checked. */
export function isGuess(t: { status: Status }): boolean {
  return t.status === "provider";
}

/** A transaction nothing named, waiting in the review queue. A guess is not waiting. */
export function isWaitingForReview(t: { status: Status }): boolean {
  return t.status === "needs_review";
}

/** The short text beside a transaction's name in a list, or null for a row a rule named. */
export function statusLabel(status: Status): string | null {
  if (status === "provider") return "guess";
  if (status === "manual") return "corrected";
  return null;
}

/** How a transaction got its name and category, in words, for the edit dialog. */
export function namedBy(status: Status): string {
  switch (status) {
    case "provider":
      return "A guess from the built-in list of well-known merchants or, on an instance with hosted naming switched on, from a model. Nobody has checked it; saving makes it yours.";
    case "rule":
      return "Named by a rule.";
    case "manual":
      return "Named by hand.";
    default:
      return "Not named yet.";
  }
}
