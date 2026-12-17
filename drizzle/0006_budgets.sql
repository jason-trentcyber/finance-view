CREATE TABLE "budgets" (
	"category_id" text PRIMARY KEY NOT NULL,
	"monthly_cents" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budgets_monthly_ck" CHECK ("budgets"."monthly_cents" > 0)
);
