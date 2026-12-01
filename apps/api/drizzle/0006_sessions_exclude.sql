-- At most one session per machine at any instant (PRD 4.3), enforced by the database:
-- same site, same machine, overlapping [opened_at, closed_at) is impossible. An open session
-- (closed_at NULL) is an unbounded range. Needs btree_gist (migration 0000).
ALTER TABLE sessions ADD CONSTRAINT sessions_no_overlap
  EXCLUDE USING gist (site_id WITH =, machine_id WITH =, tstzrange(opened_at, closed_at) WITH &&);
--> statement-breakpoint
-- Sessions are written twice: insert on open, then closed_at / closed_by / close_reason once.
-- Nothing else may change, and sessions are never deleted.
CREATE FUNCTION sessions_close_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'sessions are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.closed_at IS NOT NULL
     OR NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.site_id IS DISTINCT FROM OLD.site_id
     OR NEW.machine_id IS DISTINCT FROM OLD.machine_id
     OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
     OR NEW.operator_id IS DISTINCT FROM OLD.operator_id
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'a session is only ever closed once; nothing else changes' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sessions_close_once BEFORE UPDATE OR DELETE ON sessions
  FOR EACH ROW EXECUTE FUNCTION sessions_close_once();
