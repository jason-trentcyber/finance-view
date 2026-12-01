import { formatMonth } from "@/domain/dates";
import { buildDashboard } from "./dashboard";
import { getDb } from "./db";
import { loadLedger } from "./ledger";
import { getRecurring } from "./recurring";
import { getDashboardConfig } from "./settings";

/**
 * The dashboard's numbers under its saved filter. The dashboard and the detail
 * pages behind its widgets read the same thing, so a widget and its page agree.
 */
export async function loadDashboard() {
  const db = await getDb();
  const [ledger, config] = await Promise.all([loadLedger(db), getDashboardConfig(db)]);
  const d = buildDashboard(ledger, config, await getRecurring(db, ledger));
  const filtered = config.filter.accountIds !== null;
  const summary = `${formatMonth(d.months[0]!)} to ${formatMonth(d.months.at(-1)!)} · ${filtered ? `${d.accountIds.size} of ${ledger.accounts.length} accounts` : "all accounts"}`;
  return { db, ledger, config, d, summary };
}
