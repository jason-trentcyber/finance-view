import type { CategoryKind } from "@/domain/categories";
import { daysBetween, type IsoDate } from "@/domain/dates";

export interface TransferCandidate {
  id: number;
  accountId: string;
  postedOn: IsoDate;
  amountCents: number;
  /** The kind of the category a rule already gave it, if any. */
  categoryKind?: CategoryKind | null;
}

export type AccountKind = "deposit" | "card" | "investment" | "other";

export interface TransferPair {
  outTransactionId: number;
  inTransactionId: number;
  kind: "transfer" | "card_payment" | "contribution";
}

/** How many days after money leaves one account it may arrive in another. */
export const TRANSFER_WINDOW_DAYS = 5;

/**
 * Finds money that left one of the household's accounts and arrived in
 * another: the same amount, out of a deposit account, into a different
 * account within a few days.
 *
 * - Closest dates pair first, across all candidates, so an unrelated payment
 *   of the same amount a few days earlier cannot take the real one's partner.
 * - A transaction a rule has already named as income, spending or a loan
 *   payment is never a transfer.
 * - A card purchase is never the outgoing side, so a purchase on one card and
 *   a refund on another cannot be mistaken for a transfer.
 * - Each transaction is used at most once.
 */
export function matchTransfers(
  candidates: readonly TransferCandidate[],
  kindOf: (accountId: string) => AccountKind,
): TransferPair[] {
  const eligible = candidates.filter((t) => !t.categoryKind || t.categoryKind === "transfer");
  const outs = eligible.filter((t) => t.amountCents < 0 && kindOf(t.accountId) === "deposit");
  const ins = eligible.filter((t) => t.amountCents > 0 && kindOf(t.accountId) !== "other");
  const options: { out: TransferCandidate; inn: TransferCandidate; gap: number }[] = [];
  for (const out of outs) {
    for (const inn of ins) {
      if (inn.accountId === out.accountId || inn.amountCents !== -out.amountCents) continue;
      const gap = daysBetween(out.postedOn, inn.postedOn);
      if (gap >= 0 && gap <= TRANSFER_WINDOW_DAYS) options.push({ out, inn, gap });
    }
  }
  options.sort((a, b) => a.gap - b.gap || (a.out.postedOn < b.out.postedOn ? -1 : a.out.postedOn > b.out.postedOn ? 1 : 0) || a.out.id - b.out.id || a.inn.id - b.inn.id);
  const used = new Set<number>();
  const pairs: TransferPair[] = [];
  for (const { out, inn } of options) {
    if (used.has(out.id) || used.has(inn.id)) continue;
    used.add(out.id);
    used.add(inn.id);
    const destination = kindOf(inn.accountId);
    pairs.push({
      outTransactionId: out.id,
      inTransactionId: inn.id,
      kind: destination === "card" ? "card_payment" : destination === "investment" ? "contribution" : "transfer",
    });
  }
  return pairs.sort((a, b) => a.outTransactionId - b.outTransactionId);
}

export function accountKind(type: string): AccountKind {
  switch (type) {
    case "checking":
    case "savings":
      return "deposit";
    case "credit_card":
      return "card";
    case "brokerage":
    case "retirement":
      return "investment";
    default:
      return "other";
  }
}
