import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { recurringDecisions } from "@/db/schema";
import { detectRecurring, type RecurringSeries } from "@/domain/recurring";
import type { Ledger } from "./ledger";

export type RecurringWithDecision = RecurringSeries & { decision: "confirmed" | "dismissed" | null };

export async function getRecurring(db: Db, ledger: Ledger): Promise<RecurringWithDecision[]> {
  const decisions = await db.select().from(recurringDecisions);
  return withDecisions(ledger, new Map(decisions.map((d) => [d.seriesKey, d.decision])));
}

/** The recurring series found in a ledger, each with the decision recorded for it, if any. */
export function withDecisions(ledger: Ledger, decisions: ReadonlyMap<string, "confirmed" | "dismissed" | null>): RecurringWithDecision[] {
  return detectRecurring(ledger.transactions, ledger.accounts, ledger.today).map((s) => ({ ...s, decision: decisions.get(s.key) ?? null }));
}

/**
 * The recurring page's groups. Active and stopped leave out what a person
 * dismissed; the dashboard's widget counts the active group.
 */
export function recurringGroup(all: readonly RecurringWithDecision[], status: "active" | "stopped" | "dismissed" | "all"): RecurringWithDecision[] {
  if (status === "all") return [...all];
  if (status === "dismissed") return all.filter((r) => r.decision === "dismissed");
  return all.filter((r) => r.status === status && r.decision !== "dismissed");
}

/** What the charges come to a month: a yearly charge counts a twelfth. */
export function monthlyEquivalent(charges: readonly RecurringWithDecision[]): number {
  return charges.reduce((s, r) => s + (r.cadence === "monthly" ? r.lastAmountCents : Math.round(r.lastAmountCents / 12)), 0);
}

export const decisionInput = z
  .object({
    seriesKey: z.string().min(3).max(200),
    decision: z.enum(["confirmed", "dismissed"]).nullable(),
  })
  .strict();

/** Records a confirm or dismiss for a detected series; null clears it. */
export async function setRecurringDecision(db: Db, input: z.input<typeof decisionInput>) {
  const { seriesKey, decision } = decisionInput.parse(input);
  if (decision === null) {
    await db.delete(recurringDecisions).where(eq(recurringDecisions.seriesKey, seriesKey));
    return;
  }
  await db
    .insert(recurringDecisions)
    .values({ seriesKey, decision })
    .onConflictDoUpdate({ target: recurringDecisions.seriesKey, set: { decision, decidedAt: new Date() } });
}
