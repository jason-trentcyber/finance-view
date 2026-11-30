import { daysBetween, type IsoDate } from "./dates";
import type { LedgerAccount } from "./ledger";

/**
 * How old an account's last update may be before it is marked stale. A synced
 * account refreshes daily (ADR-0003), so a week without an update means the
 * connection or import has stopped. A manual entry is typed in by a person
 * now and then, so it gets longer.
 */
export const STALE_AFTER_DAYS = { synced: 7, manual: 180 } as const;

export interface Freshness {
  lastUpdatedOn: IsoDate;
  ageDays: number;
  thresholdDays: number;
  stale: boolean;
}

export function freshness(account: Pick<LedgerAccount, "lastUpdatedAt" | "source">, today: IsoDate): Freshness {
  const lastUpdatedOn = account.lastUpdatedAt.slice(0, 10);
  const ageDays = Math.max(0, daysBetween(lastUpdatedOn, today));
  const thresholdDays = STALE_AFTER_DAYS[account.source];
  return { lastUpdatedOn, ageDays, thresholdDays, stale: ageDays > thresholdDays };
}

export function describeAge(days: number): string {
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  return `${Math.round(days / 30)} months ago`;
}
