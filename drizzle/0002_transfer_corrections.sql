CREATE TABLE "transfer_exclusions" (
	"out_transaction_id" integer NOT NULL,
	"in_transaction_id" integer NOT NULL,
	CONSTRAINT "transfer_exclusions_out_transaction_id_in_transaction_id_pk" PRIMARY KEY("out_transaction_id","in_transaction_id")
);
--> statement-breakpoint
ALTER TABLE "corrections" ADD COLUMN "transfer_change" jsonb;--> statement-breakpoint
ALTER TABLE "transfer_exclusions" ADD CONSTRAINT "transfer_exclusions_out_transaction_id_bank_transactions_id_fk" FOREIGN KEY ("out_transaction_id") REFERENCES "public"."bank_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_exclusions" ADD CONSTRAINT "transfer_exclusions_in_transaction_id_bank_transactions_id_fk" FOREIGN KEY ("in_transaction_id") REFERENCES "public"."bank_transactions"("id") ON DELETE no action ON UPDATE no action;