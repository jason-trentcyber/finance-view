import { z } from "zod";
import type { DashboardConfig } from "@/config/dashboard";
import { getCategory, UNCATEGORIZED } from "@/domain/categories";
import { computeCashflow, movedBetweenOwnAccounts, spendingByCategory, treat, uncategorizedTotals } from "@/domain/cashflow";
import { addDays, addMonths, daysBetween, monthEnd, monthKey, monthsBetween, monthStart, type IsoDate } from "@/domain/dates";
import { accountValues, allocation, ASSET_CLASS_LABELS, latestHoldings, summarize, valuationPeriods, type ChangeSummary } from "@/domain/investments";
import { isInvestmentAccount, type LedgerAccount, type LedgerTransaction } from "@/domain/ledger";
import { balanceAt, computeNetWorth, netWorthOn, type NetWorthPoint } from "@/domain/networth";
import { matchesSearch } from "@/domain/search";
import { freshness } from "@/domain/staleness";
import { periodsInMonths } from "@/server/dashboard";
import type { Ledger } from "@/server/ledger";
import type { RecurringWithDecision } from "@/server/recurring";

/*
 * The MCP tools (ADR-0008 clause 1): each a thin wrapper over the functions the
 * dashboard uses, so every number is one the dashboard shows for the same
 * inputs. Nothing here writes, and nothing here asks a model anything.
 *
 * Text rules (ADR-0008 clauses 3 and 6):
 * - A bank's description is returned only in a field named
 *   `original_description`, as received, and never in text this server writes:
 *   no tool description, note or error message contains bank text.
 * - A portfolio's change is `change_in_value`, split into contributions and
 *   market change. The words for investment performance are not used anywhere
 *   in this file's output.
 */

export const CURRENCY = "USD";

/** The input bounds (ADR-0008 clause 5). Anything past them is refused with a message naming the bound, never clamped. */
export const BOUNDS = { rangeDays: 400, searchChars: 100, pageSize: 200, accountIds: 100 } as const;

/** What the tools read. The demo gives the shared synthetic snapshot; a private instance, a read-only connection. */
export interface McpSource {
  ledger(): Promise<Ledger>;
  config(): Promise<DashboardConfig>;
  recurring(ledger: Ledger): Promise<RecurringWithDecision[]>;
}

/** A refusal the caller can act on. Its message is written by this server and never contains bank text or the input. */
export class ToolInputError extends Error {}

// ---- input schemas ---------------------------------------------------------

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "a date is written YYYY-MM-DD")
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d, "not a calendar date");
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "a month is written YYYY-MM");
const accountIds = z
  .array(z.string().min(1).max(64, "an account id is at most 64 characters"))
  .min(1, "give at least one account id, or leave account_ids out for every account")
  .max(BOUNDS.accountIds, `at most ${BOUNDS.accountIds} account ids`)
  .optional()
  .describe("Only these accounts (ids from the accounts tool). Leave out for every account.");

export const inputSchemas = {
  net_worth: z
    .object({
      from: isoDate.optional().describe(`First date, YYYY-MM-DD. Give both from and to, or neither for the last 12 months. At most ${BOUNDS.rangeDays} days.`),
      to: isoDate.optional().describe("Last date, YYYY-MM-DD."),
      interval: z.enum(["monthly", "daily"]).default("monthly").describe("monthly: one point at the end of each month the range touches (today for the current month), as the dashboard shows. daily: one point per day."),
      account_ids: accountIds,
    })
    .strict(),
  cashflow: z
    .object({
      from: month.optional().describe(`First month, YYYY-MM. Give both from and to, or neither for the last 12 months. At most ${BOUNDS.rangeDays} days from the first day of from to the last day of to.`),
      to: month.optional().describe("Last month, YYYY-MM."),
      account_ids: accountIds,
    })
    .strict(),
  recurring_charges: z
    .object({
      status: z.enum(["active", "stopped", "dismissed", "all"]).default("active").describe("active: charges still arriving and not dismissed, as the dashboard counts them. stopped: no longer arriving. dismissed: a person said they are not recurring. all: every one."),
    })
    .strict(),
  search_transactions: z
    .object({
      query: z
        .string()
        .max(BOUNDS.searchChars, `the search is at most ${BOUNDS.searchChars} characters`)
        .optional()
        .describe(`Text to find in a transaction's name or bank description, or an amount such as 700 or 12.50 (either sign). At most ${BOUNDS.searchChars} characters. Leave out for every transaction.`),
      from: isoDate.optional().describe(`First posting date, YYYY-MM-DD. Give both from and to, or neither for all dates. At most ${BOUNDS.rangeDays} days.`),
      to: isoDate.optional().describe("Last posting date, YYYY-MM-DD."),
      account_ids: accountIds,
      page_size: z
        .number()
        .int()
        .min(1, "the page size is at least 1")
        .max(BOUNDS.pageSize, `the page size is at most ${BOUNDS.pageSize} transactions`)
        .default(50)
        .describe(`Transactions per page, at most ${BOUNDS.pageSize}.`),
      cursor: z.string().max(200).optional().describe("next_cursor from the previous page, for the page after it."),
    })
    .strict(),
  accounts: z.object({ account_ids: accountIds }).strict(),
  investments: z
    .object({
      from: month.optional().describe(`First month, YYYY-MM. Give both from and to, or neither for everything recorded. At most ${BOUNDS.rangeDays} days from the first day of from to the last day of to.`),
      to: month.optional().describe("Last month, YYYY-MM."),
      account_ids: accountIds,
    })
    .strict(),
} as const;

export type ToolName = keyof typeof inputSchemas;
type Input<T extends ToolName> = z.output<(typeof inputSchemas)[T]>;

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  net_worth:
    "Net worth (assets minus debts) on month ends or on each day, from recorded balances only, with each account's balance, whether that balance was entered by hand, and whether the account is stale. Accounts the household left out of net worth are listed and not counted.",
  cashflow:
    "Income, spending and loan payments by month, spending and income by category, how much is not categorised yet, and money moved between the household's own accounts (transfers, card payments, investment contributions), which is neither income nor spending.",
  recurring_charges:
    "Recurring outflows found in the transactions: subscriptions, bills, insurance and loan payments, each with its cadence, last and next expected charge, and any price change.",
  search_transactions: `Transactions, newest first, found by text in their name or bank description, by amount, by date range or by account. A page holds at most ${BOUNDS.pageSize}; next_cursor gives the next page.`,
  accounts: "Each account: its type, whether it is owned or owed, its latest balance, when it last updated, and whether that is stale.",
  investments:
    "Brokerage and retirement accounts: current value, holdings, allocation by asset class, and change in value split into contributions (money the household put in or took out) and market change.",
};

// ---- shared pieces ---------------------------------------------------------

/** Inclusive length of a date range in days, refused past the bound. */
function checkRange(from: IsoDate, to: IsoDate) {
  if (from > to) throw new ToolInputError("from is after to");
  const days = daysBetween(from, to) + 1;
  if (days > BOUNDS.rangeDays) throw new ToolInputError(`the range is ${days} days; the most is ${BOUNDS.rangeDays} days`);
}

function bothOrNeither(from: unknown, to: unknown) {
  if ((from === undefined) !== (to === undefined)) throw new ToolInputError("give both from and to, or neither");
}

function pickAccounts(ledger: Ledger, ids: readonly string[] | undefined): LedgerAccount[] {
  if (!ids) return ledger.accounts;
  const known = new Set(ledger.accounts.map((a) => a.id));
  const unknown = ids.filter((id) => !known.has(id)).length;
  if (unknown) throw new ToolInputError(`${unknown} of the account ids is not an account here; the accounts tool lists them`);
  return ledger.accounts.filter((a) => ids.includes(a.id));
}

function accountFreshness(account: LedgerAccount, today: IsoDate) {
  const f = freshness(account, today);
  return { last_updated_on: f.lastUpdatedOn, days_since_update: f.ageDays, stale_after_days: f.thresholdDays, stale: f.stale };
}

const categoryOf = (id: string | null) => (id ? (getCategory(id)?.name ?? null) : null);

function lastTwelveMonths(today: IsoDate): string[] {
  return monthsBetween(addMonths(monthStart(monthKey(today)), -11), today);
}

function monthRange(input: { from?: string; to?: string }, today: IsoDate): string[] {
  bothOrNeither(input.from, input.to);
  if (input.from === undefined || input.to === undefined) return lastTwelveMonths(today);
  checkRange(monthStart(input.from), monthEnd(input.to));
  return monthsBetween(monthStart(input.from), monthStart(input.to));
}

// ---- the tools -------------------------------------------------------------

function pointOut(p: NetWorthPoint, accounts: readonly LedgerAccount[], today: IsoDate) {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  return {
    date: p.date,
    assets_cents: p.assetsCents,
    liabilities_cents: p.liabilitiesCents,
    net_worth_cents: p.netCents,
    accounts: p.accounts.map((a) => {
      const account = byId.get(a.accountId)!;
      return {
        account_id: a.accountId,
        class: account.class,
        balance_cents: a.balanceCents,
        balance_as_of: a.asOf,
        manual_balance: a.source === "manual",
        balance_carried_forward: a.stale,
        ...accountFreshness(account, today),
      };
    }),
    accounts_without_a_balance: p.missing,
  };
}

export async function netWorth(source: McpSource, input: Input<"net_worth">) {
  const [ledger, config] = await Promise.all([source.ledger(), source.config()]);
  bothOrNeither(input.from, input.to);
  const today = ledger.today;
  const accounts = pickAccounts(ledger, input.account_ids);
  const leftOut = new Set(config.filter.notInNetWorth);
  const counted = accounts.filter((a) => !leftOut.has(a.id));
  let points: NetWorthPoint[];
  if (input.from !== undefined && input.to !== undefined) {
    checkRange(input.from, input.to);
    points =
      input.interval === "daily"
        ? Array.from({ length: daysBetween(input.from, input.to) + 1 }, (_, i) => netWorthOn(counted, ledger.balances, addDays(input.from!, i)))
        : computeNetWorth(counted, ledger.balances, monthsBetween(input.from, input.to), today);
  } else {
    const months = lastTwelveMonths(today);
    points =
      input.interval === "daily"
        ? Array.from({ length: daysBetween(monthStart(months[0]!), today) + 1 }, (_, i) => netWorthOn(counted, ledger.balances, addDays(monthStart(months[0]!), i)))
        : computeNetWorth(counted, ledger.balances, months, today);
  }
  return {
    currency: CURRENCY,
    today,
    interval: input.interval,
    left_out_of_net_worth: accounts.filter((a) => leftOut.has(a.id)).map((a) => a.id),
    points: points.map((p) => pointOut(p, counted, today)),
    note: "From recorded balances only, never interpolated. A debt is a positive amount owed. balance_carried_forward means no balance was recorded in that month and the last one is used.",
  };
}

export async function cashflow(source: McpSource, input: Input<"cashflow">) {
  const ledger = await source.ledger();
  const months = monthRange(input, ledger.today);
  const ids = input.account_ids ? pickAccounts(ledger, input.account_ids).map((a) => a.id) : null;
  const flows = computeCashflow(ledger.transactions, ledger.accounts, months, ids);
  const moved = movedBetweenOwnAccounts(ledger.transactions, ledger.accounts, months, ids);
  const byCategory = (r: Record<string, number>) =>
    Object.entries(r)
      .filter(([, cents]) => cents !== 0)
      .sort((a, b) => b[1] - a[1])
      .map(([id, cents]) => ({ category_id: id, category: id === UNCATEGORIZED.id ? UNCATEGORIZED.name : categoryOf(id), cents }));
  const uncategorized = uncategorizedTotals(flows);
  const sum = (f: (m: (typeof flows)[number]) => number) => flows.reduce((s, m) => s + f(m), 0);
  return {
    currency: CURRENCY,
    months: flows.map((m) => {
      const mv = moved.get(m.month)!;
      return {
        month: m.month,
        income_cents: m.incomeCents,
        spending_cents: m.spendingCents,
        loan_payments_cents: m.debtPaymentsCents,
        net_cents: m.netCents,
        spending_by_category: byCategory(m.spendingByCategory),
        income_by_category: byCategory(m.incomeByCategory),
        moved_between_own_accounts: { transfers_cents: mv.transfersCents, card_payments_cents: mv.cardPaymentsCents, investment_contributions_cents: mv.contributionsCents },
      };
    }),
    totals: { income_cents: sum((m) => m.incomeCents), spending_cents: sum((m) => m.spendingCents), loan_payments_cents: sum((m) => m.debtPaymentsCents), net_cents: sum((m) => m.netCents) },
    spending_by_category: spendingByCategory(flows).map((c) => ({ category_id: c.categoryId, category: c.categoryId === UNCATEGORIZED.id ? UNCATEGORIZED.name : categoryOf(c.categoryId), cents: c.cents })),
    not_categorised_yet: { income_cents: uncategorized.incomeCents, spending_cents: uncategorized.spendingCents },
    note: "Only checking, savings and card accounts count. A transfer between the household's own accounts, a card payment and an investment contribution are neither income nor spending; they are listed under moved_between_own_accounts, counted once on the side the money left. A refund reduces spending. Loan payments are their own line. A transaction not categorised yet counts by its direction until a person names it.",
  };
}

function seriesOut(r: RecurringWithDecision, byTx: ReadonlyMap<number, LedgerTransaction>) {
  const amounts = r.occurrences.map((o) => o.amountCents);
  const last = byTx.get(r.occurrences.at(-1)!.transactionId);
  return {
    readable_name: last?.readableName ?? null,
    original_description: last?.originalDescription ?? null,
    category_id: r.categoryId,
    category: categoryOf(r.categoryId),
    kind: r.kind === "debt" ? "loan_payment" : "spending",
    cadence: r.cadence,
    status: r.status,
    decision: r.decision,
    charges: r.occurrences.length,
    last_charged_on: r.lastDate,
    last_amount_cents: r.lastAmountCents,
    next_expected_on: r.nextExpected,
    price_change: r.priceChange ? { from_cents: r.priceChange.fromCents, to_cents: r.priceChange.toCents, first_charged_on: r.priceChange.firstChargedOn } : null,
    amount_varies: r.amountVaries,
    lowest_cents: Math.min(...amounts),
    highest_cents: Math.max(...amounts),
  };
}

/** The recurring page's groups: active and stopped leave out what a person dismissed. */
export function recurringGroup(all: readonly RecurringWithDecision[], status: Input<"recurring_charges">["status"]) {
  if (status === "all") return [...all];
  if (status === "dismissed") return all.filter((r) => r.decision === "dismissed");
  return all.filter((r) => r.status === status && r.decision !== "dismissed");
}

export async function recurringCharges(source: McpSource, input: Input<"recurring_charges">) {
  const ledger = await source.ledger();
  const all = await source.recurring(ledger);
  const active = recurringGroup(all, "active");
  const byTx = new Map(ledger.transactions.map((t) => [t.id, t]));
  return {
    currency: CURRENCY,
    today: ledger.today,
    status: input.status,
    charges: recurringGroup(all, input.status).map((r) => seriesOut(r, byTx)),
    active_count: active.length,
    active_monthly_equivalent_cents: active.reduce((s, r) => s + (r.cadence === "monthly" ? r.lastAmountCents : Math.round(r.lastAmountCents / 12)), 0),
    note: "Found from the transactions: the same merchant at a steady monthly or yearly interval. A loan payment is listed here but is not spending. original_description is the bank's text for the latest charge, as received.",
  };
}

const CURSOR = /^(\d{4}-\d{2}-\d{2})\|(\d{1,15})$/;

function encodeCursor(t: LedgerTransaction): string {
  return Buffer.from(`${t.postedOn}|${t.id}`).toString("base64url");
}

function decodeCursor(cursor: string): { postedOn: string; id: number } {
  const m = CURSOR.exec(Buffer.from(cursor, "base64url").toString("utf8"));
  if (!m) throw new ToolInputError("the cursor is not one this server gave out; start again without it");
  return { postedOn: m[1]!, id: Number(m[2]) };
}

export async function searchTransactions(source: McpSource, input: Input<"search_transactions">) {
  const ledger = await source.ledger();
  bothOrNeither(input.from, input.to);
  if (input.from !== undefined && input.to !== undefined) checkRange(input.from, input.to);
  const ids = input.account_ids ? new Set(pickAccounts(ledger, input.account_ids).map((a) => a.id)) : null;
  const byId = new Map(ledger.accounts.map((a) => [a.id, a]));
  const q = input.query ?? "";
  // The transactions page's order: oldest first in the ledger, shown newest first.
  const matching = ledger.transactions
    .filter((t) => !ids || ids.has(t.accountId))
    .filter((t) => input.from === undefined || (t.postedOn >= input.from && t.postedOn <= input.to!))
    .filter((t) => matchesSearch(t, q))
    .reverse();
  let start = 0;
  if (input.cursor !== undefined) {
    const c = decodeCursor(input.cursor);
    start = matching.findIndex((t) => t.postedOn < c.postedOn || (t.postedOn === c.postedOn && t.id < c.id));
    if (start < 0) start = matching.length;
  }
  const page = matching.slice(start, start + input.page_size);
  const more = start + page.length < matching.length;
  return {
    currency: CURRENCY,
    total_matches: matching.length,
    transactions: page.map((t) => {
      const account = byId.get(t.accountId);
      const treated = account ? treat(t, account) : null;
      return {
        id: t.id,
        date: t.postedOn,
        account_id: t.accountId,
        amount_cents: t.amountCents,
        original_description: t.originalDescription,
        readable_name: t.readableName,
        category_id: t.categoryId,
        category: categoryOf(t.categoryId),
        needs_review: t.status === "needs_review",
        moved_between_own_accounts: t.transferKind,
        counted_as: !treated ? null : treated.kind === "excluded" ? (treated.reason === "transfer" ? "not counted: moved between own accounts" : "not counted: not a cash account") : treated.kind === "debt" ? "loan payment" : treated.kind,
      };
    }),
    next_cursor: more ? encodeCursor(page.at(-1)!) : null,
    note: "amount_cents is negative for money out. original_description is the bank's text as received; readable_name and category are the household's own layer on top of it.",
  };
}

export async function accounts(source: McpSource, input: Input<"accounts">) {
  const [ledger, config] = await Promise.all([source.ledger(), source.config()]);
  const leftOut = new Set(config.filter.notInNetWorth);
  return {
    currency: CURRENCY,
    today: ledger.today,
    accounts: pickAccounts(ledger, input.account_ids).map((a) => {
      const b = balanceAt(ledger.balances, a.id, ledger.today);
      return {
        account_id: a.id,
        name: a.name,
        institution: a.institution,
        type: a.type,
        class: a.class,
        entered_by_hand: a.source === "manual",
        balance_cents: b?.balanceCents ?? null,
        balance_as_of: b?.asOf ?? null,
        manual_balance: b ? b.source === "manual" : null,
        in_net_worth: !leftOut.has(a.id),
        ...accountFreshness(a, ledger.today),
      };
    }),
    note: "class is asset (owned) or liability (owed, as a positive amount). stale means the account has not updated for longer than stale_after_days, so its balance may be out of date.",
  };
}

const summaryOut = (s: ChangeSummary) => ({
  contributions_cents: s.contributionsCents,
  market_change_cents: s.marketChangeCents,
  change_in_value_cents: s.changeCents,
  valuation_periods: s.periods,
});

export async function investments(source: McpSource, input: Input<"investments">) {
  const ledger = await source.ledger();
  bothOrNeither(input.from, input.to);
  let months: string[] | null = null;
  if (input.from !== undefined && input.to !== undefined) {
    checkRange(monthStart(input.from), monthEnd(input.to));
    months = monthsBetween(monthStart(input.from), monthStart(input.to));
  }
  const accts = pickAccounts(ledger, input.account_ids).filter((a) => isInvestmentAccount(a.type));
  const holdings = latestHoldings(ledger.holdings.filter((h) => accts.some((a) => a.id === h.accountId)));
  const values = accountValues(
    accts.map((a) => a.id),
    holdings,
    ledger.balances,
  );
  const perAccount = accts.map((a) => {
    const all = valuationPeriods(a.id, ledger.balances, ledger.transactions);
    const periods = months ? periodsInMonths(all, months) : all;
    const v = values.find((x) => x.accountId === a.id)!;
    return {
      account: a,
      periods,
      out: {
        account_id: a.id,
        name: a.name,
        institution: a.institution,
        type: a.type,
        value_cents: v.valueCents,
        value_as_of: v.asOf,
        value_from: v.from,
        ...accountFreshness(a, ledger.today),
        change: summaryOut(summarize(periods)),
        valuation_periods: periods.map((p) => ({
          after: p.from,
          through: p.to,
          start_value_cents: p.startCents,
          end_value_cents: p.endCents,
          contributions_cents: p.contributionsCents,
          market_change_cents: p.marketChangeCents,
          change_in_value_cents: p.changeCents,
        })),
      },
    };
  });
  return {
    currency: CURRENCY,
    today: ledger.today,
    range: months ? { from: months[0], to: months.at(-1) } : null,
    accounts: perAccount.map((p) => p.out),
    total_change: summaryOut(summarize(perAccount.flatMap((p) => p.periods))),
    allocation: allocation(holdings).map((x) => ({ asset_class: x.assetClass, label: ASSET_CLASS_LABELS[x.assetClass] ?? x.assetClass, value_cents: x.valueCents, share: x.share })),
    holdings: holdings.map((h) => ({ account_id: h.accountId, symbol: h.symbol, name: h.name, asset_class: h.assetClass, quantity: h.quantity, price_cents: h.priceCents, value_cents: h.valueCents, as_of: h.asOf })),
    note: "change_in_value = contributions + market_change, between recorded valuations. A contribution is money the household moved in (positive) or out (negative): a deposit is a contribution, not market movement. A dividend, interest or a fee inside the account is part of market_change. This is not time-weighted and is not a measure of investment performance.",
  };
}

export const TOOLS = {
  net_worth: netWorth,
  cashflow,
  recurring_charges: recurringCharges,
  search_transactions: searchTransactions,
  accounts,
  investments,
} as const satisfies { [K in ToolName]: (source: McpSource, input: Input<K>) => Promise<unknown> };
