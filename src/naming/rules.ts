export interface RuleLike {
  id: number;
  pattern: string;
  match: "contains" | "exact";
  readableName: string;
  categoryId: string;
  origin: "seed" | "user";
  /** When set, the rule names only a transaction of exactly this signed amount. Absent or null means any amount. */
  amountCents?: number | null;
}

/**
 * Upper case, with the "*" and "#" that card processors scatter through
 * descriptions read as spaces and runs of whitespace collapsed, so
 * "SQ *MRKT STALL" and "SQ MRKT  STALL" read the same to a rule.
 */
export function normalizeDescription(description: string): string {
  return description.toUpperCase().replace(/[*#]/g, " ").replace(/\s+/g, " ").trim();
}

/** Whether the rule names a transaction with this description and this signed amount. */
export function ruleMatches(rule: Pick<RuleLike, "pattern" | "match" | "amountCents">, description: string, amountCents: number): boolean {
  if (rule.amountCents != null && rule.amountCents !== amountCents) return false;
  const d = normalizeDescription(description);
  const p = normalizeDescription(rule.pattern);
  if (p.length === 0) return false;
  return rule.match === "exact" ? d === p : d.includes(p);
}

/**
 * The rule that names a description, or undefined. A person's rule beats a
 * seed rule, a rule for one amount beats a rule for any amount, an exact rule
 * beats a contains rule, a longer pattern beats a shorter one, and a newer
 * rule beats an older one.
 */
export function findRule<R extends RuleLike>(rules: readonly R[], description: string, amountCents: number): R | undefined {
  let best: R | undefined;
  for (const r of rules) {
    if (!ruleMatches(r, description, amountCents)) continue;
    if (!best || compare(r, best) < 0) best = r;
  }
  return best;
}

function compare(a: RuleLike, b: RuleLike): number {
  const rank = (r: RuleLike) => [r.origin === "user" ? 0 : 1, r.amountCents != null ? 0 : 1, r.match === "exact" ? 0 : 1, -normalizeDescription(r.pattern).length, -r.id];
  const ra = rank(a);
  const rb = rank(b);
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
  return 0;
}
