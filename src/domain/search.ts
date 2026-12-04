/**
 * The amount a search is asking for, or null when the search is not an
 * amount. "$700", "700" and "1,234" ask for those whole dollars with any
 * cents; "700.00" and "12.5" ask for that amount to the cent. The sign is
 * ignored: a search for 700 finds 700 in and 700 out.
 */
export function amountQuery(q: string): { fromCents: number; toCents: number } | null {
  const m = /^[-+]?\s*\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(q.trim());
  if (!m) return null;
  const dollars = Number(m[1]!.replace(/,/g, ""));
  if (!Number.isSafeInteger(dollars * 100)) return null;
  if (m[2] === undefined) return { fromCents: dollars * 100, toCents: dollars * 100 + 99 };
  const cents = dollars * 100 + Number(m[2].padEnd(2, "0"));
  return { fromCents: cents, toCents: cents };
}

/** Whether a transaction matches a search: by its name, by the bank's description, or by its amount. */
export function matchesSearch(t: { originalDescription: string; readableName: string | null; amountCents: number }, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  if (t.originalDescription.toLowerCase().includes(needle) || (t.readableName ?? "").toLowerCase().includes(needle)) return true;
  const amount = amountQuery(needle);
  if (!amount) return false;
  const size = Math.abs(t.amountCents);
  return size >= amount.fromCents && size <= amount.toCents;
}
