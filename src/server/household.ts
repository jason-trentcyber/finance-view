import "server-only";
import { eq } from "drizzle-orm";
import { annotations } from "@/db/schema";
import type { DashboardConfig } from "@/config/dashboard";
import type { IsoDate } from "@/domain/dates";
import { isMarkedSynthetic } from "@/db/safety";
import { visitorBudgets, visitorConfig, visitorCorrections, visitorLedger, visitorRecurring } from "@/demo/visitor-state";
import { requireMember } from "@/auth/request";
import { getBudgets } from "./budgets";
import { listCorrections } from "./corrections";
import { getDb } from "./db";
import { currentVisitor, demoBase, isDemo } from "./demo";
import { getToday, loadLedger, type Ledger } from "./ledger";
import { getRecurring, type RecurringWithDecision } from "./recurring";
import { getDashboardConfig } from "./settings";

type CorrectionRow = Awaited<ReturnType<typeof listCorrections>>[number];

/** Everything a page reads: the household's data, or in the demo, the current visitor's view of it. */
export interface Household {
  /** Whether the person asking may change anything: false for a viewer (#61). Pages leave out the controls of someone who may not. */
  mayChange: boolean;
  ledger(): Promise<Ledger>;
  config(): Promise<DashboardConfig>;
  recurring(ledger: Ledger): Promise<RecurringWithDecision[]>;
  /** The monthly amount set for each category that has one, in cents. */
  budgets(): Promise<ReadonlyMap<string, number>>;
  corrections(limit: number): Promise<Pick<CorrectionRow, "id" | "summary" | "undoneAt">[]>;
  reviewCount(): Promise<number>;
  today(): Promise<IsoDate>;
  /** Whether this is the synthetic household: always in the demo, otherwise when the database carries the seed's marker. */
  synthetic(): Promise<boolean>;
  /** When the banks were last synced and whether the last attempt worked, or null when the app does not sync by itself (#60). */
  syncSummary(): Promise<string | null>;
}

/**
 * With login on (ADR-0012) this is where every page asks who the request is from:
 * without a valid session it goes to the sign-in page and nothing is read.
 */
export async function getHousehold(): Promise<Household> {
  const { mayChange } = await requireMember();
  if (isDemo()) {
    const [base, visitor] = await Promise.all([demoBase(), currentVisitor()]);
    const ledger = () => visitorLedger(base, visitor);
    return {
      mayChange,
      ledger: async () => ledger(),
      config: async () => visitorConfig(base, visitor),
      recurring: async (l) => visitorRecurring(base, visitor, l),
      budgets: async () => visitorBudgets(base, visitor),
      corrections: async (limit) => visitorCorrections(visitor, limit),
      reviewCount: async () => ledger().transactions.filter((t) => t.status === "needs_review").length,
      today: async () => base.ledger.today,
      synthetic: async () => true,
      syncSummary: async () => null,
    };
  }
  const db = await getDb();
  return {
    mayChange,
    ledger: () => loadLedger(db),
    config: () => getDashboardConfig(db),
    recurring: (l) => getRecurring(db, l),
    budgets: () => getBudgets(db),
    corrections: (limit) => listCorrections(db, limit),
    reviewCount: () => db.$count(annotations, eq(annotations.status, "needs_review")),
    today: () => getToday(db),
    synthetic: () => isMarkedSynthetic(db),
    // Left out of the demo's bundle by the build flag, as in instrumentation.ts (ADR-0006 clause 1).
    syncSummary: async () => {
      if (process.env.NEXT_PUBLIC_FV_BUILD === "demo") return null;
      const { loadSyncSummary } = await import("@/ingest/auto-sync");
      return loadSyncSummary(db);
    },
  };
}
