import { formatMonth } from "@/domain/dates";
import { buildDashboard } from "./dashboard";
import { getHousehold } from "./household";

/**
 * The dashboard's numbers under its saved filter. The dashboard and the detail
 * pages behind its widgets read the same thing, so a widget and its page agree.
 * In the demo this is the current visitor's view (ADR-0005).
 */
export async function loadDashboard() {
  const household = await getHousehold();
  const [ledger, config] = await Promise.all([household.ledger(), household.config()]);
  const d = buildDashboard(ledger, config, await household.recurring(ledger));
  const filtered = config.filter.accountIds !== null;
  const summary = `${formatMonth(d.months[0]!)} to ${formatMonth(d.months.at(-1)!)} · ${filtered ? `${d.accountIds.size} of ${ledger.accounts.length} accounts` : "all accounts"}`;
  return { ledger, config, d, summary, mayChange: household.mayChange, syncSummary: await household.syncSummary() };
}
