CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"institution" text NOT NULL,
	"type" text NOT NULL,
	"class" text NOT NULL,
	"source" text NOT NULL,
	"last_updated_at" timestamp with time zone NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "accounts_class_ck" CHECK ("accounts"."class" in ('asset','liability'))
);
--> statement-breakpoint
CREATE TABLE "annotations" (
	"transaction_id" integer PRIMARY KEY NOT NULL,
	"readable_name" text,
	"category_id" text,
	"status" text NOT NULL,
	"rule_id" integer
);
--> statement-breakpoint
CREATE TABLE "balances" (
	"id" serial PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"as_of" date NOT NULL,
	"balance_cents" integer NOT NULL,
	"source" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bank_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"external_id" text NOT NULL,
	"posted_on" date NOT NULL,
	"amount_cents" integer NOT NULL,
	"original_description" text NOT NULL,
	"original_balance_cents" integer,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "correction_changes" (
	"id" serial PRIMARY KEY NOT NULL,
	"correction_id" integer NOT NULL,
	"transaction_id" integer NOT NULL,
	"before" jsonb,
	"after" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "corrections" (
	"id" serial PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"summary" text NOT NULL,
	"rule_id" integer,
	"rule_snapshot" jsonb,
	"undone_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "dashboard_settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"widgets" jsonb NOT NULL,
	"filter" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "holdings" (
	"account_id" text NOT NULL,
	"as_of" date NOT NULL,
	"symbol" text NOT NULL,
	"quantity" double precision NOT NULL,
	"price_cents" integer NOT NULL,
	"value_cents" integer NOT NULL,
	CONSTRAINT "holdings_account_id_as_of_symbol_pk" PRIMARY KEY("account_id","as_of","symbol")
);
--> statement-breakpoint
CREATE TABLE "household_meta" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recurring_decisions" (
	"series_key" text PRIMARY KEY NOT NULL,
	"decision" text NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"pattern" text NOT NULL,
	"match" text DEFAULT 'contains' NOT NULL,
	"readable_name" text NOT NULL,
	"category_id" text NOT NULL,
	"origin" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "securities" (
	"symbol" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"asset_class" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transfer_links" (
	"id" serial PRIMARY KEY NOT NULL,
	"out_transaction_id" integer NOT NULL,
	"in_transaction_id" integer NOT NULL,
	"kind" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "annotations" ADD CONSTRAINT "annotations_transaction_id_bank_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."bank_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balances" ADD CONSTRAINT "balances_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD CONSTRAINT "bank_transactions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "correction_changes" ADD CONSTRAINT "correction_changes_correction_id_corrections_id_fk" FOREIGN KEY ("correction_id") REFERENCES "public"."corrections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "correction_changes" ADD CONSTRAINT "correction_changes_transaction_id_bank_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."bank_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_symbol_securities_symbol_fk" FOREIGN KEY ("symbol") REFERENCES "public"."securities"("symbol") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_links" ADD CONSTRAINT "transfer_links_out_transaction_id_bank_transactions_id_fk" FOREIGN KEY ("out_transaction_id") REFERENCES "public"."bank_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_links" ADD CONSTRAINT "transfer_links_in_transaction_id_bank_transactions_id_fk" FOREIGN KEY ("in_transaction_id") REFERENCES "public"."bank_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "annotations_status_idx" ON "annotations" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "balances_account_asof_uq" ON "balances" USING btree ("account_id","as_of");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_tx_account_external_uq" ON "bank_transactions" USING btree ("account_id","external_id");--> statement-breakpoint
CREATE INDEX "bank_tx_posted_idx" ON "bank_transactions" USING btree ("posted_on");--> statement-breakpoint
CREATE INDEX "correction_changes_correction_idx" ON "correction_changes" USING btree ("correction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transfer_out_uq" ON "transfer_links" USING btree ("out_transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transfer_in_uq" ON "transfer_links" USING btree ("in_transaction_id");