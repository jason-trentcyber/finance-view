CREATE TABLE "balance_classes" (
	"account_id" text NOT NULL,
	"as_of" date NOT NULL,
	"class" text NOT NULL,
	CONSTRAINT "balance_classes_account_id_as_of_pk" PRIMARY KEY("account_id","as_of"),
	CONSTRAINT "balance_classes_class_ck" CHECK ("balance_classes"."class" in ('asset','liability'))
);
--> statement-breakpoint
ALTER TABLE "balance_classes" ADD CONSTRAINT "balance_classes_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- A row says which sign a stored statement balance carries. Changing or removing one would silently
-- flip that balance, so rows are only added, like the balances they describe (migration 0001).
CREATE OR REPLACE FUNCTION reject_balance_class_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'the class a balance was stored under is fixed: % on % is not allowed', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER balance_classes_immutable
  BEFORE UPDATE OR DELETE ON balance_classes
  FOR EACH ROW EXECUTE FUNCTION reject_balance_class_change();
--> statement-breakpoint
CREATE TRIGGER balance_classes_no_truncate
  BEFORE TRUNCATE ON balance_classes
  FOR EACH STATEMENT EXECUTE FUNCTION reject_balance_class_change();
