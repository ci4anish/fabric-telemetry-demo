CREATE TABLE "machines" (
	"site_id" text NOT NULL,
	"machine_id" text NOT NULL,
	"name" text NOT NULL,
	"max_parts_per_minute" integer,
	"heartbeat_interval_s" integer DEFAULT 10 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "machines_site_id_machine_id_pk" PRIMARY KEY("site_id","machine_id")
);
--> statement-breakpoint
CREATE TABLE "sites" (
	"site_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"scenario" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_site_id_sites_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("site_id") ON DELETE no action ON UPDATE no action;