# Steelview · factory telemetry and material ledger (set B)

Machines on a simulated shop floor send telemetry through gateways; Steelview counts parts per job
operation, shows which machines it can still hear, and keeps an append-only stock ledger with safe
reservations and plate cutting. The page shows both sides: the simulator (left) talks to the
backend only through the public API, and the product (right) shows only what the server pushes.

Live demo: <https://steelviewapi-production.up.railway.app> · Full product decisions: [PRD.md](PRD.md) · Order of work and what
each step verified: [docs/IMPLEMENTATION-PLAN.md](docs/IMPLEMENTATION-PLAN.md)

## Run it

Only Docker is needed.

```bash
docker compose up            # db + app on http://localhost:3000 → pick a scenario → Start
docker compose run --rm test # every test, with its own throwaway Postgres inside the container
```

**After pulling new code, rebuild before running again**: Compose reuses images it already has.

```bash
docker compose build test    # then: docker compose run --rm test
docker compose up --build    # the app
```

Without Docker: Node 22 and a Postgres 16 database, then `npm ci`, `DATABASE_URL=postgres://… npm test`,
or `npm run build && DATABASE_URL=… npm start`. Each test creates its own site; nothing is truncated.

**Two scenarios.** *Normal shift*: orders arrive, operators scan them onto machines, machines run,
operators confirm with a few rejects; disturb any machine (cut the network, replay, restart the
machine or the gateway, duplicates, shuffled delivery, unknown signal, malformed event). *Brief
fixture*: cutter-01 plays the take-home script (a duplicate, a late out-of-order state, a counter
reset, a 35-minute outage with a full replay) and ends with **42 parts on J-100 · op 10**; expand
cutter-01's row to see why (0→…→40 = 40, 40→2 reset +2, duplicates added 0). Every Start creates a
site of its own, so two reviewers never share a factory.

## How it works

- **Ingest** (`POST /v1/ingest`): at-least-once delivery, exactly-once effect. `event_id` is the
  primary key; a batch is inserted with `ON CONFLICT DO NOTHING`, and a payload hash tells a true
  `duplicate` from a `conflict`. Unknown signals and machines are quarantined, malformed events
  rejected, each event on its own: one bad event never fails a batch. Duplicates are not stored but
  are counted.
- **Counting**: one pure function, `buildTimeline`, over events ordered by `observed_at`. Readings
  that are not `good` are ignored; a lower reading is a reset; gaps and implausible jumps are
  counted *and* flagged. Parts go to the session open at their later reading (a time join, no
  session id in events). What a person knows is an additive **operation confirmation**; telemetry is
  never corrected, and job progress shows confirmed % and a separate estimate capped at 99 %.
- **Stock**: an insert-only journal (a trigger refuses UPDATE/DELETE); balances are sums. Every
  command goes through one helper: idempotency key, lots locked `FOR UPDATE` in `lot_id` order,
  balances read after the lock, invariants checked, then movements written. Two parallel reservations
  of P-7: one 201, one 409. Cutting reconciles mass within 1 % and splits cost by area, to the cent.
  Scrap is booked at value 0 into one bin per material; per-currency bins would be needed if scrap
  ever carried value.
- **Money and mass**: `numeric` in Postgres, strings over the wire, `decimal.js` in code.

## Five things you may ask

1. **Gateway clock.** Order trusts the gateway's `observed_at` (NTP time), with `source_sequence`
   only as a tie-break inside one adapter run. Clock anomalies are flagged, never corrected:
   `observed_at` more than 1 min ahead is rejected, time going back inside a run and overlapping
   runs are reported on the timeline. Hardening path: a persisted gateway boot number, so
   `(boot, sequence)` gives an order that does not depend on clocks.
2. **Compute on read.** Only raw events are stored; timelines, counts, freshness and the
   reconciliation list are computed when read, so a late event is simply part of the next read (no
   rewind, no drift). At demo volume that is cheap. When reads get expensive (years of history,
   hundreds of machines) the next step is stored projections with a rewind from the earliest late
   event, verified by "rewind equals rebuild" tests.
3. **One instance.** The live page uses SSE; every 2 s one ticker recomputes the rows of each site
   that has a viewer and pushes only what changed (stale machines included, which no write could
   announce). Fan-out is in-process, so exactly one backend instance runs. Several instances would
   share change notices through Postgres `LISTEN/NOTIFY`; a real fleet of gateways would ingest via
   MQTT.
4. **Demo speed.** Scenarios play faster than real time (×60) but every timestamp is real, so
   staleness, sessions and ages compare real times. A consequence: parts appear faster than any real
   machine could make them, so the plausibility check (`max_parts_per_minute`) is switched off for
   demo machines; it is in the product and covered by tests. In the browser's brief fixture the link
   outage lasts at least 60 s of real time, so cutter-01 is visibly stale for about 30 s.
5. **Authentication.** None in the demo. Next: a per-gateway API key bound to its site, checked
   against the `site_id` of every event, and user sign-in for the confirmation form.

## Known risks

- The hosted demo has no rate limits, and a site with hundreds of jobs makes each 2 s live tick
  expensive (300 jobs × 50 operations pushed it to ~6 s), because progress is recomputed per job
  per tick; the fix is the stored projections of point 2.

## Deploy (Railway)

`railway.json` configures the service: build from the `Dockerfile`, health check `GET /healthz`
(200 only when the database answers), one replica, never sleeping; migrations run when the app
starts. Add a Railway Postgres to the project and set one variable on the app service:
`DATABASE_URL = ${{Postgres.DATABASE_URL}}`. Railway provides `PORT`.

## Layout

`apps/api` NestJS on Fastify, Drizzle migrations in `apps/api/drizzle` · `apps/web` React + Vite +
Tailwind · `packages/shared` zod schemas and types · `packages/simulator` gateways and scenarios
(plain TypeScript, runs in the browser and in the fixture tests).
