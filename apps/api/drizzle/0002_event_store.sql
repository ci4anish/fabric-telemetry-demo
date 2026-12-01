CREATE TABLE "ingest_receipts" (
	"receipt_id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ingest_receipts_receipt_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"site_id" text,
	"machine_id" text,
	"status" text NOT NULL,
	"count" integer NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ingest_receipts_status_check" CHECK ("ingest_receipts"."status" IN ('accepted', 'duplicate', 'conflict', 'quarantined', 'rejected')),
	CONSTRAINT "ingest_receipts_count_check" CHECK ("ingest_receipts"."count" > 0)
);
--> statement-breakpoint
CREATE TABLE "parked_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "parked_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"site_id" text,
	"kind" text NOT NULL,
	"event_id" uuid,
	"machine_id" text,
	"reason" text NOT NULL,
	"errors" jsonb,
	"raw" jsonb NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "parked_events_kind_check" CHECK ("parked_events"."kind" IN ('quarantined', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "telemetry_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"schema_version" smallint NOT NULL,
	"site_id" text NOT NULL,
	"machine_id" text NOT NULL,
	"adapter_instance_id" text NOT NULL,
	"source_sequence" bigint NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"signal" text NOT NULL,
	"value" jsonb NOT NULL,
	"unit" text NOT NULL,
	"quality" text NOT NULL,
	"mapping_version" text NOT NULL,
	"payload_hash" "bytea" NOT NULL,
	CONSTRAINT "telemetry_events_signal_check" CHECK ("telemetry_events"."signal" IN ('state', 'parts_count', 'heartbeat')),
	CONSTRAINT "telemetry_events_quality_check" CHECK ("telemetry_events"."quality" IN ('good', 'uncertain', 'bad'))
);
--> statement-breakpoint
ALTER TABLE "telemetry_events" ADD CONSTRAINT "telemetry_events_site_id_machine_id_machines_site_id_machine_id_fk" FOREIGN KEY ("site_id","machine_id") REFERENCES "public"."machines"("site_id","machine_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingest_receipts_site_idx" ON "ingest_receipts" USING btree ("site_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "parked_events_event_id_key" ON "parked_events" USING btree ("event_id") WHERE "parked_events"."event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "parked_events_site_idx" ON "parked_events" USING btree ("site_id","received_at");--> statement-breakpoint
CREATE INDEX "telemetry_events_timeline_idx" ON "telemetry_events" USING btree ("site_id","machine_id","observed_at","source_sequence");--> statement-breakpoint
CREATE INDEX "telemetry_events_signal_idx" ON "telemetry_events" USING btree ("site_id","machine_id","signal","observed_at","source_sequence");