-- The event store, ingest receipts and parked events are insert-only (PRD 1.3, 1.4, 1.5).
-- The app connects as the table owner, so REVOKE would not apply; a trigger enforces it.
CREATE FUNCTION forbid_insert_only_changes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is insert-only: % is not allowed; corrections are new rows', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER telemetry_events_insert_only BEFORE UPDATE OR DELETE ON telemetry_events
  FOR EACH ROW EXECUTE FUNCTION forbid_insert_only_changes();
--> statement-breakpoint
CREATE TRIGGER ingest_receipts_insert_only BEFORE UPDATE OR DELETE ON ingest_receipts
  FOR EACH ROW EXECUTE FUNCTION forbid_insert_only_changes();
--> statement-breakpoint
CREATE TRIGGER parked_events_insert_only BEFORE UPDATE OR DELETE ON parked_events
  FOR EACH ROW EXECUTE FUNCTION forbid_insert_only_changes();
--> statement-breakpoint
CREATE TRIGGER telemetry_events_no_truncate BEFORE TRUNCATE ON telemetry_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_insert_only_changes();
