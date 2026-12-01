/**
 * Calendar dates are ISO strings ("2026-03-31") throughout. They are compared
 * as strings and converted with UTC arithmetic only, so no time zone can move
 * a transaction into another day or month.
 */
export type IsoDate = string;

const DAY_MS = 86_400_000;

function toUtc(d: IsoDate): number {
  const [y, m, day] = d.split("-").map(Number);
  return Date.UTC(y!, m! - 1, day!);
}

function fromUtc(ms: number): IsoDate {
  return new Date(ms).toISOString().slice(0, 10);
}

export function isoDate(y: number, m: number, d: number): IsoDate {
  return fromUtc(Date.UTC(y, m - 1, d));
}

export function addDays(d: IsoDate, n: number): IsoDate {
  return fromUtc(toUtc(d) + n * DAY_MS);
}

export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Adds calendar months, keeping the day of month where it exists and clamping otherwise. */
export function addMonths(d: IsoDate, n: number, dayOfMonth?: number): IsoDate {
  const [y, m, day] = d.split("-").map(Number);
  const total = y! * 12 + (m! - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return isoDate(ny, nm, Math.min(dayOfMonth ?? day!, daysInMonth(ny, nm)));
}

/** "2026-03" */
export function monthKey(d: IsoDate): string {
  return d.slice(0, 7);
}

export function monthStart(key: string): IsoDate {
  return `${key}-01`;
}

export function monthEnd(key: string): IsoDate {
  const [y, m] = key.split("-").map(Number);
  return isoDate(y!, m!, daysInMonth(y!, m!));
}

/** Month keys from the month of `from` to the month of `to`, inclusive. */
export function monthsBetween(from: IsoDate, to: IsoDate): string[] {
  const out: string[] = [];
  let cur = monthStart(monthKey(from));
  const last = monthKey(to);
  while (monthKey(cur) <= last) {
    out.push(monthKey(cur));
    cur = addMonths(cur, 1);
  }
  return out;
}

export function minDate(a: IsoDate, b: IsoDate): IsoDate {
  return a < b ? a : b;
}

export function formatMonth(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

export function formatDate(d: IsoDate): string {
  return new Date(toUtc(d)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** Month and day only, "Dec 14": for a date weeks away, where the year is clear from today. */
export function formatDayMonth(d: IsoDate): string {
  return new Date(toUtc(d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}
