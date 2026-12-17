import type { Db } from "@/db/client";
import { accounts, budgets, dashboardSettings, householdMeta, rules, securities } from "@/db/schema";
import { DEFAULT_CONFIG } from "@/config/dashboard";
import { SYNTHETIC_MARKER } from "@/db/safety";
import { ingest, type IngestionSource } from "@/ingest/ingest";
import { defaultNamingProvider, type NamingProvider } from "@/naming/provider";
import { DEFAULT_SEED, generateHousehold, type SyntheticHousehold } from "./household";

/** The synthetic household as an ingestion source, the same interface file import will use. */
export class SyntheticSource implements IngestionSource {
  readonly id = "synthetic";
  constructor(private readonly household: SyntheticHousehold) {}
  async read() {
    return {
      transactions: this.household.transactions,
      balances: this.household.balances,
      holdings: this.household.holdings,
    };
  }
}

/** The synthetic household's monthly budgets: some categories have one and some, on purpose, do not. */
export const SYNTHETIC_BUDGETS = [
  { categoryId: "groceries", monthlyCents: 800_00 },
  { categoryId: "dining", monthlyCents: 250_00 },
  { categoryId: "transport", monthlyCents: 200_00 },
  { categoryId: "utilities", monthlyCents: 300_00 },
  { categoryId: "subscriptions", monthlyCents: 60_00 },
] as const;

/** Loads the synthetic household into an empty database. Callers go through ensureSynthetic, which checks the opt-in. */
export async function seedSynthetic(db: Db, options: { seed?: number; provider?: NamingProvider } = {}) {
  const household = generateHousehold(options.seed ?? DEFAULT_SEED);
  await db.insert(accounts).values(household.accounts.map((a) => ({ ...a, lastUpdatedAt: new Date(a.lastUpdatedAt) })));
  await db.insert(securities).values(household.securities);
  await db.insert(rules).values(household.rules.map((r) => ({ ...r, match: "contains" as const, origin: "seed" as const })));
  await db.insert(householdMeta).values([
    { key: "as_of", value: household.asOf },
    { key: "seed", value: String(household.seed) },
    // The marker that lets db:reset touch a DATABASE_URL database (src/db/safety.ts).
    SYNTHETIC_MARKER,
  ]);
  await db.insert(dashboardSettings).values({ id: 1, widgets: DEFAULT_CONFIG.widgets, filter: DEFAULT_CONFIG.filter });
  await db.insert(budgets).values([...SYNTHETIC_BUDGETS]);
  const result = await ingest(db, await new SyntheticSource(household).read(), options.provider ?? defaultNamingProvider());
  return { household, result };
}
