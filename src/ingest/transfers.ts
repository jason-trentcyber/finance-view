import { getCategory, type CategoryKind } from "@/domain/categories";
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
 * - A pair a person has said is not a transfer (`excluded`) is never linked
 *   again; either side may still pair with something else.
 */
export function matchTransfers(
  candidates: readonly TransferCandidate[],
  kindOf: (accountId: string) => AccountKind,
  excluded: (outTransactionId: number, inTransactionId: number) => boolean = () => false,
): TransferPair[] {
  const eligible = candidates.filter((t) => !t.categoryKind || t.categoryKind === "transfer");
  const outs = eligible.filter((t) => t.amountCents < 0 && kindOf(t.accountId) === "deposit");
  const ins = eligible.filter((t) => t.amountCents > 0 && kindOf(t.accountId) !== "other");
  const options: { out: TransferCandidate; inn: TransferCandidate; gap: number }[] = [];
  for (const out of outs) {
    for (const inn of ins) {
      if (inn.accountId === out.accountId || inn.amountCents !== -out.amountCents) continue;
      if (excluded(out.id, inn.id)) continue;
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
    pairs.push({ outTransactionId: out.id, inTransactionId: inn.id, kind: kindOfTransfer(kindOf(inn.accountId)) });
  }
  return pairs.sort((a, b) => a.outTransactionId - b.outTransactionId);
}

function kindOfTransfer(destination: AccountKind): TransferPair["kind"] {
  return destination === "card" ? "card_payment" : destination === "investment" ? "contribution" : "transfer";
}

type Side = Pick<TransferCandidate, "id" | "accountId" | "amountCents">;

/**
 * The pair a person makes by linking two transactions the matcher missed, or
 * the reason the two cannot be one move of money. Dates are the person's
 * call, which is the point: the matcher only looks a few days ahead. The
 * amounts must still be equal and opposite, or the difference would vanish
 * from cashflow.
 */
export function pairByHand(a: Side, b: Side, kindOf: (accountId: string) => AccountKind): TransferPair | string {
  if (a.id === b.id) return "a transaction cannot be paired with itself";
  if (a.accountId === b.accountId) return "both transactions are in the same account";
  if (kindOf(a.accountId) === "other" || kindOf(b.accountId) === "other") return "only bank, card and investment accounts take part in transfers";
  const [out, inn] = a.amountCents < 0 ? [a, b] : [b, a];
  if (!(out.amountCents < 0 && inn.amountCents > 0)) return "a transfer is money out of one account and into another";
  // As in matching: money leaving a card is a purchase, never the outgoing side of a transfer.
  if (kindOf(out.accountId) === "card") return "money leaving a card is a purchase, not a transfer";
  if (inn.amountCents !== -out.amountCents) return "the two amounts are not the same";
  return { outTransactionId: out.id, inTransactionId: inn.id, kind: kindOfTransfer(kindOf(inn.accountId)) };
}

/** Whether a category is one matching never pairs: income, spending or a loan payment. Unnamed and transfer categories are not. */
export function namedOutOfTransfers(categoryId: string | null | undefined): boolean {
  const kind = getCategory(categoryId)?.kind;
  return !!kind && kind !== "transfer";
}

/** How far either side of a transaction to look for its other half when a person links by hand. */
export const HAND_LINK_WINDOW_DAYS = 31;

/**
 * The transactions a person could link to `tx` as its other half: not yet
 * part of a transfer, the same amount the other way, in another account,
 * within a month either side. Nearest date first. As in matching, nothing
 * already named as income, spending or a loan payment is offered, so a card
 * purchase and its reimbursement are never suggested as a transfer. Nor is
 * a transaction the person has already said is not the other half
 * (`notTransferWith`): the pair just rejected must not be the first offered.
 */
export function linkCandidates<T extends Side & { postedOn: IsoDate; transferKind: string | null; categoryId: string | null; notTransferWith?: readonly number[] }>(
  tx: T,
  all: readonly T[],
  kindOf: (accountId: string) => AccountKind,
  limit = 5,
): T[] {
  const eligible = (t: T) => {
    const kind = getCategory(t.categoryId)?.kind;
    return !t.transferKind && (!kind || kind === "transfer");
  };
  if (!eligible(tx)) return [];
  return all
    .filter((o) => eligible(o) && o.amountCents === -tx.amountCents && !tx.notTransferWith?.includes(o.id) && typeof pairByHand(tx, o, kindOf) !== "string")
    .map((o) => ({ o, gap: Math.abs(daysBetween(tx.postedOn, o.postedOn)) }))
    .filter((c) => c.gap <= HAND_LINK_WINDOW_DAYS)
    .sort((x, y) => x.gap - y.gap || x.o.id - y.o.id)
    .slice(0, limit)
    .map((c) => c.o);
}

/**
 * Unlinked transactions by amount, each bucket in the order given, so finding
 * one transaction's possible other sides does not scan the whole history.
 * A bucket is appended to, not copied: many transactions of one amount (a
 * monthly transfer over years) must not make building this quadratic.
 */
export function unlinkedByAmount<T extends { amountCents: number; transferKind: string | null }>(all: readonly T[]): Map<number, T[]> {
  const index = new Map<number, T[]>();
  for (const t of all) {
    if (t.transferKind) continue;
    const bucket = index.get(t.amountCents);
    if (bucket) bucket.push(t);
    else index.set(t.amountCents, [t]);
  }
  return index;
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
