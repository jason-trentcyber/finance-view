import { eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import { dashboardSettings } from "@/db/schema";
import { dashboardConfigSchema, DEFAULT_CONFIG, normalizeConfig, type DashboardConfig } from "@/config/dashboard";

export async function getDashboardConfig(db: Db): Promise<DashboardConfig> {
  const [row] = await db.select().from(dashboardSettings).where(eq(dashboardSettings.id, 1));
  return row ? normalizeConfig({ widgets: row.widgets, filter: row.filter }) : DEFAULT_CONFIG;
}

/** Validates and stores the whole configuration. Unknown widgets or fields are refused. */
export async function saveDashboardConfig(db: Db, input: unknown): Promise<DashboardConfig> {
  const config = normalizeConfig(dashboardConfigSchema.parse(input));
  await db
    .insert(dashboardSettings)
    .values({ id: 1, widgets: config.widgets, filter: config.filter })
    .onConflictDoUpdate({ target: dashboardSettings.id, set: { widgets: config.widgets, filter: config.filter, updatedAt: new Date() } });
  return config;
}
