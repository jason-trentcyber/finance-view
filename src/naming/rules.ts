export interface RuleLike {
  id: number;
  pattern: string;
  match: "contains" | "exact";
  readableName: string;
  categoryId: string;
  origin: "seed" | "user";
}

/**
 * Upper case, with the "*" and "#" that card processors scatter through
 * descriptions read as spaces and runs of whitespace collapsed, so
 * "SQ *MRKT STALL" and "SQ MRKT  STALL" read the same to a rule.
 */
export function normalizeDescription(description: string): string {
  return description.toUpperCase().replace(/[*#]/g, " ").replace(/\s+/g, " ").trim();
}

export function ruleMatches(rule: Pick<RuleLike, "pattern" | "match">, description: string): boolean {
  const d = normalizeDescription(description);
  const p = normalizeDescription(rule.pattern);
  if (p.length === 0) return false;
  return rule.match === "exact" ? d === p : d.includes(p);
}

/**
 * The rule that names a description, or undefined. A person's rule beats a
 * seed rule, an exact rule beats a contains rule, a longer pattern beats a
 * shorter one, and a newer rule beats an older one.
 */
export function findRule<R extends RuleLike>(rules: readonly R[], description: string): R | undefined {
  let best: R | undefined;
  for (const r of rules) {
    if (!ruleMatches(r, description)) continue;
    if (!best || compare(r, best) < 0) best = r;
  }
  return best;
}

function compare(a: RuleLike, b: RuleLike): number {
  const rank = (r: RuleLike) => [r.origin === "user" ? 0 : 1, r.match === "exact" ? 0 : 1, -normalizeDescription(r.pattern).length, -r.id];
  const ra = rank(a);
  const rb = rank(b);
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
  return 0;
}
