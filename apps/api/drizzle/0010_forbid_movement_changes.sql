-- The stock journal is truly append-only (PRD 5.2). The app connects as the table owner, so REVOKE
-- would not apply; this trigger refuses every UPDATE and DELETE. Corrections are reversal rows.
CREATE FUNCTION forbid_movement_changes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock_movements is append-only: % is not allowed; reverse the command instead', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER forbid_movement_changes BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION forbid_movement_changes();
--> statement-breakpoint
CREATE TRIGGER forbid_movement_truncate BEFORE TRUNCATE ON stock_movements
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_movement_changes();
