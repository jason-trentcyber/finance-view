import type { Db } from "@/db/client";
import { DatabaseSafetyError } from "@/db/safety";
import { visitorConfig, visitorRecurring, type BaseSnapshot } from "@/demo/visitor-state";
import { getRecurring } from "@/server/recurring";
import { loadLedger } from "@/server/ledger";
import { getDashboardConfig } from "@/server/settings";
import type { McpSource } from "./tools";

/**
 * The demo's source: the shared, frozen snapshot of the synthetic household
 * and nothing else (ADR-0008 clause 7). It takes no visitor, so no visitor's
 * corrections, rules, decisions or settings can reach an answer. Refuses a
 * snapshot that does not carry the synthetic marker.
 */
export function demoSource(base: BaseSnapshot): McpSource {
  if ((base as { dataset?: unknown }).dataset !== "synthetic") {
    throw new DatabaseSafetyError("The demo's MCP endpoint serves only the synthetic household, and the loaded data is not marked synthetic.");
  }
  return {
    ledger: async () => base.ledger,
    config: async () => visitorConfig(base, undefined),
    recurring: async (ledger) => visitorRecurring(base, undefined, ledger),
  };
}

/** A database's source, for a connection opened read-only (src/db/read-only.ts). It only runs SELECTs. */
export function dbSource(db: Db): McpSource {
  return {
    ledger: () => loadLedger(db),
    config: () => getDashboardConfig(db),
    recurring: (ledger) => getRecurring(db, ledger),
  };
}
