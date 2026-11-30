import { treat } from "./cashflow";
import { addMonths, daysBetween, type IsoDate } from "./dates";
import type { LedgerAccount, LedgerTransaction } from "./ledger";

export type Cadence = "monthly" | "annual";

const CADENCES: Record<Cadence, { minDays: number; maxDays: number; minOccurrences: number; months: number; stoppedAfterDays: number }> = {
  // Monthly charges move a few days with weekends and month lengths.
  monthly: { minDays: 25, maxDays: 35, minOccurrences: 3, months: 1, stoppedAfterDays: 45 },
  annual: { minDays: 350, maxDays: 380, minOccurrences: 2, months: 12, stoppedAfterDays: 400 },
};

export interface RecurringSeries {
  /** Stable across re-detection, so a confirm or dismiss attaches to it. */
  key: string;
  name: string;
  categoryId: string | null;
  kind: "spending" | "debt";
  cadence: Cadence;
  occurrences: { date: IsoDate; amountCents: number; transactionId: number }[];
  lastDate: IsoDate;
  lastAmountCents: number;
  /** null when the charge has stopped: a stopped charge does not project a next date. */
  nextExpected: IsoDate | null;
  status: "active" | "stopped";
  /** Set when a steady price changed to a new steady price. */
  priceChange: { fromCents: number; toCents: number; firstChargedOn: IsoDate } | null;
  /** The amount differs from charge to charge, like a utility bill. */
  amountVaries: boolean;
}

/** Strips reference numbers and card-terminal noise so repeated charges from one merchant group together. */
export function merchantKey(tx: Pick<LedgerTransaction, "readableName" | "originalDescription">): string {
  if (tx.readableName) return tx.readableName.trim().toLowerCase();
  return tx.originalDescription
    .toUpperCase()
    .replace(/[#*]\S*/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/\d/.test(w))
    .join(" ")
    .toLowerCase();
}

function detectCadence(dates: readonly IsoDate[]): Cadence | null {
  const gaps = dates.slice(1).map((d, i) => daysBetween(dates[i]!, d));
  for (const cadence of ["monthly", "annual"] as const) {
    const c = CADENCES[cadence];
    if (dates.length >= c.minOccurrences && gaps.every((g) => g >= c.minDays && g <= c.maxDays)) return cadence;
  }
  return null;
}

function priceChangeOf(amounts: readonly number[], dates: readonly IsoDate[]): RecurringSeries["priceChange"] {
  // The latest point where the amount changed.
  let i = amounts.length - 1;
  while (i > 0 && amounts[i] === amounts[i - 1]) i--;
  if (i === 0) return null;
  const before = amounts.slice(0, i);
  const after = amounts.slice(i);
  const steady = (xs: readonly number[]) => xs.every((x) => x === xs[0]);
  // A price change is one steady price replaced by another, after at least two charges at the old price.
  if (before.length < 2 || !steady(before) || !steady(after)) return null;
  return { fromCents: before[0]!, toCents: after[0]!, firstChargedOn: dates[i]! };
}

/**
 * Finds every recurring outflow: subscriptions, utilities, insurance, and loan
 * and mortgage payments. Loan payments are found here even though cashflow does
 * not count them as spending. Transfers between the household's own accounts,
 * including card payments, are never recurring charges.
 */
export function detectRecurring(transactions: readonly LedgerTransaction[], accounts: readonly LedgerAccount[], today: IsoDate): RecurringSeries[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const groups = new Map<string, { tx: LedgerTransaction; kind: "spending" | "debt" }[]>();
  for (const tx of transactions) {
    const account = byId.get(tx.accountId);
    if (!account || tx.amountCents >= 0 || tx.postedOn > today) continue;
    const t = treat(tx, account);
    if (t.kind !== "spending" && t.kind !== "debt") continue;
    const key = merchantKey(tx);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), { tx, kind: t.kind }]);
  }

  const out: RecurringSeries[] = [];
  for (const [key, items] of groups) {
    items.sort((a, b) => (a.tx.postedOn < b.tx.postedOn ? -1 : a.tx.postedOn > b.tx.postedOn ? 1 : a.tx.id - b.tx.id));
    const dates = items.map((i) => i.tx.postedOn);
    const cadence = detectCadence(dates);
    if (!cadence) continue;
    const amounts = items.map((i) => -i.tx.amountCents);
    const last = items.at(-1)!.tx;
    const c = CADENCES[cadence];
    const stopped = daysBetween(last.postedOn, today) > c.stoppedAfterDays;
    const priceChange = priceChangeOf(amounts, dates);
    out.push({
      key: `${cadence}:${key}`,
      name: last.readableName ?? key,
      categoryId: last.categoryId,
      kind: items.at(-1)!.kind,
      cadence,
      occurrences: items.map((i) => ({ date: i.tx.postedOn, amountCents: -i.tx.amountCents, transactionId: i.tx.id })),
      lastDate: last.postedOn,
      lastAmountCents: -last.amountCents,
      nextExpected: stopped ? null : addMonths(last.postedOn, c.months),
      status: stopped ? "stopped" : "active",
      priceChange,
      amountVaries: !priceChange && new Set(amounts).size > 1,
    });
  }
  return out.sort((a, b) => (a.status === b.status ? b.lastAmountCents - a.lastAmountCents : a.status === "active" ? -1 : 1));
}
