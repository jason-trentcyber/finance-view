import {
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/**
 * Accounts the household holds. `class` decides whether a balance adds to or
 * subtracts from net worth. `source` says whether balances arrive from an
 * institution ("synced") or are typed in by a person ("manual").
 */
export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    institution: text("institution").notNull(),
    type: text("type", {
      enum: ["checking", "savings", "credit_card", "brokerage", "retirement", "property", "vehicle", "mortgage", "loan"],
    }).notNull(),
    class: text("class", { enum: ["asset", "liability"] }).notNull(),
    source: text("source", { enum: ["synced", "manual"] }).notNull(),
    /** Last successful update from the institution, or the last manual entry. */
    lastUpdatedAt: timestamp("last_updated_at", { withTimezone: true }).notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    /**
     * Set when the account's history came from the bank's own statement files. Transactions dated on or
     * before this day are the files' to supply; a sync leaves those days alone, so nothing is counted twice.
     */
    historyThrough: date("history_through", { mode: "string" }),
  },
  (t) => [check("accounts_class_ck", sql`${t.class} in ('asset','liability')`)],
);

/**
 * The bank's record, exactly as received. A database trigger (migration 0001)
 * rejects any UPDATE or DELETE of these rows, so no application path can alter
 * the original description, amount, date or reported balance (ADR-0003).
 * Amounts are signed integer cents from the account holder's view: money out
 * of the account is negative.
 */
export const bankTransactions = pgTable(
  "bank_transactions",
  {
    id: serial("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    externalId: text("external_id").notNull(),
    postedOn: date("posted_on", { mode: "string" }).notNull(),
    amountCents: integer("amount_cents").notNull(),
    originalDescription: text("original_description").notNull(),
    originalBalanceCents: integer("original_balance_cents"),
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bank_tx_account_external_uq").on(t.accountId, t.externalId),
    index("bank_tx_posted_idx").on(t.postedOn),
  ],
);

/**
 * Balances at a point in time. Statement balances come from the institution
 * and are immutable like transactions. Manual balances are a person's entry
 * and carry their "as of" date.
 */
export const balances = pgTable(
  "balances",
  {
    id: serial("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    asOf: date("as_of", { mode: "string" }).notNull(),
    balanceCents: integer("balance_cents").notNull(),
    source: text("source", { enum: ["statement", "manual"] }).notNull(),
  },
  (t) => [uniqueIndex("balances_account_asof_uq").on(t.accountId, t.asOf)],
);

/**
 * The class a statement balance's sign was given when it was stored, kept for a balance whose account has
 * since changed class. A sync stores what is owed as a positive amount, so a balance stored while a card
 * was marked as checking has an owned sign. The stored balance is never changed (ADR-0003); reading it
 * through this row gives it the sign its account's current class expects. A balance with no row here was
 * stored under its account's current class. Rows are only added, never changed (migration 0005).
 */
export const balanceClasses = pgTable(
  "balance_classes",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    asOf: date("as_of", { mode: "string" }).notNull(),
    class: text("class", { enum: ["asset", "liability"] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.asOf] }), check("balance_classes_class_ck", sql`${t.class} in ('asset','liability')`)],
);

export const securities = pgTable("securities", {
  symbol: text("symbol").primaryKey(),
  name: text("name").notNull(),
  assetClass: text("asset_class", { enum: ["us_equity", "intl_equity", "bonds", "cash", "target_date"] }).notNull(),
});

/** Holdings as reported by the institution at a valuation date. */
export const holdings = pgTable(
  "holdings",
  {
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    asOf: date("as_of", { mode: "string" }).notNull(),
    symbol: text("symbol")
      .notNull()
      .references(() => securities.symbol),
    quantity: doublePrecision("quantity").notNull(),
    priceCents: integer("price_cents").notNull(),
    valueCents: integer("value_cents").notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.asOf, t.symbol] })],
);

/** Naming rules. Rules run before any provider (ADR-0003). */
export const rules = pgTable("rules", {
  id: serial("id").primaryKey(),
  pattern: text("pattern").notNull(),
  match: text("match", { enum: ["contains", "exact"] }).notNull().default("contains"),
  readableName: text("readable_name").notNull(),
  categoryId: text("category_id").notNull(),
  origin: text("origin", { enum: ["seed", "user"] }).notNull(),
  /** When set, the rule names only a transaction of exactly this signed amount. */
  amountCents: integer("amount_cents"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The readable layer, stored alongside the bank's record and never in it.
 * status: "rule" (a rule named it), "manual" (a person named it),
 * "provider" (a confident provider suggestion), "needs_review" (nothing
 * matched; the transaction stays unnamed and waits in the review queue).
 */
export const annotations = pgTable(
  "annotations",
  {
    transactionId: integer("transaction_id")
      .primaryKey()
      .references(() => bankTransactions.id),
    readableName: text("readable_name"),
    categoryId: text("category_id"),
    status: text("status", { enum: ["rule", "manual", "provider", "needs_review"] }).notNull(),
    ruleId: integer("rule_id"),
  },
  (t) => [index("annotations_status_idx").on(t.status)],
);

/** Pairs of transactions that move money between two of the household's own accounts. */
export const transferLinks = pgTable(
  "transfer_links",
  {
    id: serial("id").primaryKey(),
    outTransactionId: integer("out_transaction_id")
      .notNull()
      .references(() => bankTransactions.id),
    inTransactionId: integer("in_transaction_id")
      .notNull()
      .references(() => bankTransactions.id),
    kind: text("kind", { enum: ["transfer", "card_payment", "contribution"] }).notNull(),
  },
  (t) => [
    uniqueIndex("transfer_out_uq").on(t.outTransactionId),
    uniqueIndex("transfer_in_uq").on(t.inTransactionId),
  ],
);

/**
 * Pairs a person said are not a transfer. Matching never links one again, so
 * the choice survives every later import.
 */
export const transferExclusions = pgTable(
  "transfer_exclusions",
  {
    outTransactionId: integer("out_transaction_id")
      .notNull()
      .references(() => bankTransactions.id),
    inTransactionId: integer("in_transaction_id")
      .notNull()
      .references(() => bankTransactions.id),
  },
  (t) => [primaryKey({ columns: [t.outTransactionId, t.inTransactionId] })],
);

/** What a correction did to a transfer pair, kept so undo can reverse it exactly. */
export interface TransferChange {
  action: "unlink" | "link";
  outTransactionId: number;
  inTransactionId: number;
  kind: "transfer" | "card_payment" | "contribution";
  /** For an unlink: the pair was already excluded from matching, so undo leaves that exclusion in place. */
  excludedBefore?: boolean;
  /**
   * For an unlink: the sides already named as income, spending or a debt payment when it was made, which
   * only a pair linked by hand can have. Undo is refused for a side named that way since, not for these.
   */
  namedBefore?: number[];
}

/** A correction a person made, with enough recorded to undo it exactly. */
export const corrections = pgTable("corrections", {
  id: serial("id").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  summary: text("summary").notNull(),
  ruleId: integer("rule_id"),
  /** The full rule row created by this correction, kept so undo can confirm what it removes. */
  ruleSnapshot: jsonb("rule_snapshot"),
  /** Set when the correction unlinked or linked a transfer pair instead of naming transactions. */
  transferChange: jsonb("transfer_change").$type<TransferChange>(),
  undoneAt: timestamp("undone_at", { withTimezone: true }),
});

export const correctionChanges = pgTable(
  "correction_changes",
  {
    id: serial("id").primaryKey(),
    correctionId: integer("correction_id")
      .notNull()
      .references(() => corrections.id),
    transactionId: integer("transaction_id")
      .notNull()
      .references(() => bankTransactions.id),
    /** The annotation row before the correction, or null when there was none. */
    before: jsonb("before"),
    after: jsonb("after").notNull(),
  },
  (t) => [index("correction_changes_correction_idx").on(t.correctionId)],
);

/** A person's confirm or dismiss on a detected recurring charge, keyed by the series. */
export const recurringDecisions = pgTable("recurring_decisions", {
  seriesKey: text("series_key").primaryKey(),
  decision: text("decision", { enum: ["confirmed", "dismissed"] }).notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * What the household means to spend on a category in a month (#87). One row per
 * category that has an amount; a category with no row has no budget, which is
 * not the same as a budget of zero.
 */
export const budgets = pgTable(
  "budgets",
  {
    categoryId: text("category_id").primaryKey(),
    monthlyCents: integer("monthly_cents").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("budgets_monthly_ck", sql`${t.monthlyCents} > 0`)],
);

/** Dashboard configuration: one row per household. */
export const dashboardSettings = pgTable("dashboard_settings", {
  id: integer("id").primaryKey(),
  widgets: jsonb("widgets").notNull(),
  filter: jsonb("filter").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Small facts about the dataset, such as the synthetic household's "today". */
export const householdMeta = pgTable("household_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
