-- The bank's record is immutable (ADR-0003). Transactions and statement
-- balances are append-only: an UPDATE, DELETE or TRUNCATE fails in the
-- database itself, whichever application path attempts it.

CREATE OR REPLACE FUNCTION reject_bank_record_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'bank record is immutable: % on % is not allowed', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER bank_transactions_immutable
  BEFORE UPDATE OR DELETE ON bank_transactions
  FOR EACH ROW EXECUTE FUNCTION reject_bank_record_change();
--> statement-breakpoint
CREATE TRIGGER bank_transactions_no_truncate
  BEFORE TRUNCATE ON bank_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_bank_record_change();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION reject_statement_balance_change() RETURNS trigger AS $$
BEGIN
  IF OLD.source = 'statement' THEN
    RAISE EXCEPTION 'bank record is immutable: % of a statement balance is not allowed', TG_OP
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.source = 'statement' THEN
    RAISE EXCEPTION 'bank record is immutable: a manual balance cannot become a statement balance'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER balances_statement_immutable
  BEFORE UPDATE OR DELETE ON balances
  FOR EACH ROW EXECUTE FUNCTION reject_statement_balance_change();
--> statement-breakpoint
CREATE TRIGGER balances_no_truncate
  BEFORE TRUNCATE ON balances
  FOR EACH STATEMENT EXECUTE FUNCTION reject_bank_record_change();
