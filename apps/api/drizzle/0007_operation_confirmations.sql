CREATE TABLE "operation_confirmations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "operation_confirmations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"site_id" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"good_pcs" integer NOT NULL,
	"rejected_pcs" integer DEFAULT 0 NOT NULL,
	"session_id" uuid,
	"reason" text,
	"confirmed_by" text NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "operation_confirmations_not_empty" CHECK ("operation_confirmations"."good_pcs" <> 0 OR "operation_confirmations"."rejected_pcs" <> 0)
);
--> statement-breakpoint
ALTER TABLE "operation_confirmations" ADD CONSTRAINT "operation_confirmations_session_id_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("session_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_confirmations" ADD CONSTRAINT "operation_confirmations_site_id_operation_id_operations_site_id_operation_id_fk" FOREIGN KEY ("site_id","operation_id") REFERENCES "public"."operations"("site_id","operation_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operation_confirmations_operation_idx" ON "operation_confirmations" USING btree ("site_id","operation_id");