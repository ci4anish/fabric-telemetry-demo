#!/bin/sh
# Runs the whole test suite inside the `test` container (docker compose run --rm test) against a
# throwaway Postgres 16 started in the same container. When the container exits, nothing is left
# running: there is no separate database container to stop.
set -eu

export PGDATA=/tmp/pgdata
su-exec postgres initdb -D "$PGDATA" -U steelview --auth=trust --encoding=UTF8 >/dev/null
# fsync off: a test database is thrown away, durability buys nothing here
su-exec postgres pg_ctl -D "$PGDATA" -l /tmp/postgres.log -w \
  -o "-c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off" start >/dev/null
su-exec postgres createdb -h 127.0.0.1 -U steelview steelview_test

export DATABASE_URL=postgres://steelview@127.0.0.1:5432/steelview_test
status=0
npm test || status=$?

su-exec postgres pg_ctl -D "$PGDATA" -m fast stop >/dev/null
exit "$status"
