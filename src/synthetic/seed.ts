import { sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { accounts, dashboardSettings, householdMeta, rules, securities } from "@/db/schema";
import { DEFAULT_CONFIG } from "@/config/dashboard";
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

export async function isSeeded(db: Db): Promise<boolean> {
  const rows = await db.select({ n: sql<number>`count(*)::int` }).from(accounts);
  return (rows[0]?.n ?? 0) > 0;
}

/** Loads the synthetic household into an empty database. */
export async function seedSynthetic(db: Db, options: { seed?: number; provider?: NamingProvider } = {}) {
  const household = generateHousehold(options.seed ?? DEFAULT_SEED);
  await db.insert(accounts).values(household.accounts.map((a) => ({ ...a, lastUpdatedAt: new Date(a.lastUpdatedAt) })));
  await db.insert(securities).values(household.securities);
  await db.insert(rules).values(household.rules.map((r) => ({ ...r, match: "contains" as const, origin: "seed" as const })));
  await db.insert(householdMeta).values([
    { key: "as_of", value: household.asOf },
    { key: "seed", value: String(household.seed) },
    { key: "dataset", value: "synthetic" },
  ]);
  await db.insert(dashboardSettings).values({ id: 1, widgets: DEFAULT_CONFIG.widgets, filter: DEFAULT_CONFIG.filter });
  const result = await ingest(db, await new SyntheticSource(household).read(), options.provider ?? defaultNamingProvider());
  return { household, result };
}
