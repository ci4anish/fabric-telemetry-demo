CREATE TABLE "operators" (
	"site_id" text NOT NULL,
	"operator_id" text NOT NULL,
	"name" text NOT NULL,
	"badge_code" text NOT NULL,
	CONSTRAINT "operators_site_id_operator_id_pk" PRIMARY KEY("site_id","operator_id"),
	CONSTRAINT "operators_badge_key" UNIQUE("site_id","badge_code")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"session_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" text NOT NULL,
	"machine_id" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"operator_id" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" text,
	"close_reason" text,
	CONSTRAINT "sessions_closed_after_opened" CHECK ("sessions"."closed_at" IS NULL OR "sessions"."closed_at" >= "sessions"."opened_at"),
	CONSTRAINT "sessions_close_fields" CHECK (("sessions"."closed_at" IS NULL) = ("sessions"."closed_by" IS NULL) AND ("sessions"."closed_at" IS NULL) = ("sessions"."close_reason" IS NULL)),
	CONSTRAINT "sessions_close_reason_check" CHECK ("sessions"."close_reason" IN ('operator', 'replaced_by_new_scan', 'supervisor'))
);
--> statement-breakpoint
ALTER TABLE "operators" ADD CONSTRAINT "operators_site_id_sites_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("site_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_site_id_machine_id_machines_site_id_machine_id_fk" FOREIGN KEY ("site_id","machine_id") REFERENCES "public"."machines"("site_id","machine_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_site_id_operation_id_operations_site_id_operation_id_fk" FOREIGN KEY ("site_id","operation_id") REFERENCES "public"."operations"("site_id","operation_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_site_id_operator_id_operators_site_id_operator_id_fk" FOREIGN KEY ("site_id","operator_id") REFERENCES "public"."operators"("site_id","operator_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sessions_machine_idx" ON "sessions" USING btree ("site_id","machine_id","opened_at");--> statement-breakpoint
CREATE INDEX "sessions_operation_idx" ON "sessions" USING btree ("site_id","operation_id");