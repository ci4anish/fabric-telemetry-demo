CREATE TABLE "lots" (
	"site_id" text NOT NULL,
	"lot_id" text NOT NULL,
	"kind" text NOT NULL,
	"material_id" text NOT NULL,
	"heat_number" text,
	"parent_lot_id" text,
	"thickness_mm" numeric(10, 1),
	"length_mm" numeric(10, 1),
	"width_mm" numeric(10, 1),
	"job_id" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "lots_site_id_lot_id_pk" PRIMARY KEY("site_id","lot_id"),
	CONSTRAINT "lots_kind_check" CHECK ("lots"."kind" IN ('plate', 'remnant', 'part_batch', 'scrap')),
	CONSTRAINT "lots_shape_check" CHECK (CASE "lots"."kind"
            WHEN 'plate' THEN "lots"."parent_lot_id" IS NULL AND "lots"."thickness_mm" > 0 AND "lots"."length_mm" > 0 AND "lots"."width_mm" > 0
            WHEN 'remnant' THEN "lots"."parent_lot_id" IS NOT NULL AND "lots"."thickness_mm" > 0 AND "lots"."length_mm" > 0 AND "lots"."width_mm" > 0
            WHEN 'part_batch' THEN "lots"."parent_lot_id" IS NOT NULL AND "lots"."job_id" IS NOT NULL AND "lots"."thickness_mm" > 0
            ELSE true END)
);
--> statement-breakpoint
CREATE TABLE "materials" (
	"site_id" text NOT NULL,
	"material_id" text NOT NULL,
	"grade" text NOT NULL,
	"density_kg_per_m3" numeric(10, 3) NOT NULL,
	CONSTRAINT "materials_site_id_material_id_pk" PRIMARY KEY("site_id","material_id"),
	CONSTRAINT "materials_density_check" CHECK ("materials"."density_kg_per_m3" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_commands" (
	"command_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"type" text NOT NULL,
	"request_hash" "bytea" NOT NULL,
	"result" jsonb,
	"status_code" integer,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "stock_commands_idempotency_key" UNIQUE("site_id","idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"movement_id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_movements_movement_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"site_id" text NOT NULL,
	"command_id" uuid NOT NULL,
	"type" text NOT NULL,
	"lot_id" text NOT NULL,
	"job_id" text,
	"d_on_hand_pcs" integer DEFAULT 0 NOT NULL,
	"d_reserved_pcs" integer DEFAULT 0 NOT NULL,
	"d_held_pcs" integer DEFAULT 0 NOT NULL,
	"d_on_hand_kg" numeric(12, 3) DEFAULT '0' NOT NULL,
	"d_value" numeric(14, 2) DEFAULT '0' NOT NULL,
	"currency" text NOT NULL,
	"reverses_movement_id" bigint,
	"reason" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "stock_movements_reverses_key" UNIQUE("reverses_movement_id"),
	CONSTRAINT "stock_movements_type_check" CHECK (type IN ('receive', 'reserve', 'release', 'issue', 'consume', 'transform', 'scrap', 'hold', 'release_hold'))
);
--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_site_id_material_id_materials_site_id_material_id_fk" FOREIGN KEY ("site_id","material_id") REFERENCES "public"."materials"("site_id","material_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_site_id_parent_lot_id_lots_site_id_lot_id_fk" FOREIGN KEY ("site_id","parent_lot_id") REFERENCES "public"."lots"("site_id","lot_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_site_id_job_id_jobs_site_id_job_id_fk" FOREIGN KEY ("site_id","job_id") REFERENCES "public"."jobs"("site_id","job_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "materials" ADD CONSTRAINT "materials_site_id_sites_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("site_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_commands" ADD CONSTRAINT "stock_commands_site_id_sites_site_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("site_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_command_id_stock_commands_command_id_fk" FOREIGN KEY ("command_id") REFERENCES "public"."stock_commands"("command_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_site_id_lot_id_lots_site_id_lot_id_fk" FOREIGN KEY ("site_id","lot_id") REFERENCES "public"."lots"("site_id","lot_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_site_id_job_id_jobs_site_id_job_id_fk" FOREIGN KEY ("site_id","job_id") REFERENCES "public"."jobs"("site_id","job_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_reverses_movement_id_stock_movements_movement_id_fk" FOREIGN KEY ("reverses_movement_id") REFERENCES "public"."stock_movements"("movement_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_movements_lot_idx" ON "stock_movements" USING btree ("site_id","lot_id");--> statement-breakpoint
CREATE INDEX "stock_movements_command_idx" ON "stock_movements" USING btree ("command_id");