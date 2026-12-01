-- Confirmations are additive (PRD 8.2): corrections are new (negative) rows, never edits.
CREATE TRIGGER operation_confirmations_insert_only BEFORE UPDATE OR DELETE ON operation_confirmations
  FOR EACH ROW EXECUTE FUNCTION forbid_insert_only_changes();
