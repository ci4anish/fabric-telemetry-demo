-- btree_gist lets an EXCLUDE constraint mix equality on text columns with range overlap
-- (sessions: same site and machine, overlapping [opened_at, closed_at)).
CREATE EXTENSION IF NOT EXISTS btree_gist;
