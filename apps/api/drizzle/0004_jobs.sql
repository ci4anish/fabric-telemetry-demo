CREATE TABLE "jobs" (
	"site_id" text NOT NULL,
	"job_id" text NOT NULL,
	"description" text NOT NULL,
	"quantity_ordered_pcs" integer NOT NULL,
	"due_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "jobs_site_id_job_id_pk" PRIMARY KEY("site_id","job_id"),
	CONSTRAINT "jobs_quantity_check" CHECK ("jobs"."quantity_ordered_pcs" > 0)
);
--> statement-breakpoint
CREATE TABLE "operations" (
	"operation_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" text NOT NULL,
	"job_id" text NOT NULL,
	"op_no" integer NOT NULL,
	"name" text NOT NULL,
	"planned_qty_pcs" integer NOT NULL,
	"planned_effort_min" integer NOT NULL,
	CONSTRAINT "operations_job_op_no_key" UNIQUE("site_id","job_id","op_no"),
	CONSTRAINT "operations_site_operation_key" UNIQUE("site_id","operation_id"),
	CONSTRAINT "operations_planned_check" CHECK ("operations"."planned_qty_pcs" > 0 AND "operations"."planned_effort_min" > 0)
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_site_id_sites_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("site_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations" ADD CONSTRAINT "operations_site_id_job_id_jobs_site_id_job_id_fk" FOREIGN KEY ("site_id","job_id") REFERENCES "public"."jobs"("site_id","job_id") ON DELETE no action ON UPDATE no action;