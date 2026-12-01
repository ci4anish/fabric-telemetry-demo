# Steelview set B — implementation plan

Source of truth: [../PRD.md](../PRD.md) (section numbers below refer to it). UX drafts: [ux/](ux/README.md).

Rules for whoever implements this:
- Small steps, in order. Each step ends with its **Verify** check passing; then set its status and fill **Result** (what was verified, any deviation from the PRD).
- Status: `[ ]` not started, `[~]` in progress, `[x]` done.
- One commit per step (or a few small ones), so every change can be read as a diff.
- Ask the user before starting a new layer: before phase 8 (UI), phase 9 (deploy) and phase 10 (animation).
- Any new library, service or infra choice not in PRD 11.0b: ask first.
- Secrets only in git-ignored `.env`.
- Money and mass: `numeric` in Postgres, strings over the wire, `decimal.js` in code. Never `number`.

---

## Phase 0 — Repository and walking skeleton

### 0.1 Repository `[x]`
Repo https://github.com/ci4anish/fabric-telemetry-demo; its root holds the code (`apps/`, `packages/`), `PRD.md`, `docs/` and `CLAUDE.md`.
**Verify:** `git remote -v` shows the GitHub repo; first commit pushed.
**Result:** 2026-12-01: PRD, plan, lessons, UX drafts and CLAUDE.md pushed to `main`. The brief and job-description PDFs are git-ignored.

### 0.2 Workspaces scaffold `[x]`
npm workspaces: `apps/api` (NestJS on Fastify), `apps/web` (React + Vite + TypeScript + Tailwind), `packages/shared` (zod schemas, types), `packages/simulator` (plain TS, no DOM or Node APIs in its core). Shared tsconfig, Prettier, minimal ESLint.
**Verify:** `npm run build` builds all four packages; `apps/web` imports a type from `packages/shared`.
**Result:** 2026-12-01: `npm run build` builds shared, simulator, api and web; `apps/web/src/App.tsx` imports `type Signal` and `SIGNALS` from `@steelview/shared` and type-checks. Versions pinned to established lines (NestJS 11, TypeScript 5.9, Vite 7, Vitest 3, ESLint 9, Tailwind 4) rather than the newest majors. Shared and simulator compile to CommonJS for Node; the web consumes both from source through a Vite alias, so the browser bundle never touches the CommonJS build. The simulator's tsconfig has `lib: ES2022` and no `types`, so DOM or Node APIs in its core fail to compile.

### 0.3 Docker and one-command start `[x]`
Multi-stage Dockerfile: builds web and api; the api serves the built web as static files. `docker-compose.yml`: `db` (Postgres 16) + `app`; `GET /healthz` checks the DB connection.
**Verify:** from a fresh clone, `docker compose up` → `curl /healthz` = 200 and `/` serves the React page.
**Result:** 2026-12-01: `docker compose up` → `/healthz` 200 `{"status":"ok","db":"ok"}` (503 when the DB is unreachable), `/` and client routes such as `/sites/x` serve the React page, unknown `/v1/*` → 404 JSON. Stages: `deps` (npm ci) → `test` / `build` → `prod-deps` (`npm prune --omit=dev`, offline) → `runtime` (non-root, ~330 MB). Libraries added beyond PRD 11.0b, both required by listed choices: `pg` (the Postgres driver under Drizzle) and `@fastify/static` (the api serves the built web). In the agent sandbox, npm inside `docker build` needs the egress proxy's CA, so the image was built there with a scratch-only Dockerfile copy that adds the CA; the committed Dockerfile is the plain one a reviewer runs.

### 0.4 Database plumbing `[x]`
Drizzle + drizzle-kit; migrations applied on app start; first migration enables `btree_gist`. Injectable `Clock` provider (system clock in prod, settable clock in tests).
**Verify:** start on an empty DB applies migrations; a second start is a no-op; a test swaps the clock.
**Result:** 2026-12-01: first start on an empty database applied `0000_btree_gist` (extension present), a second start logged the same single recorded migration and changed nothing; `src/db/migrate.test.ts` re-runs the migrator and checks the journal is unchanged. Migrations run under a Postgres advisory lock, so parallel test workers or two starts cannot race. `Clock` (interface, `systemClock`, `FakeClock`) lives in `packages/shared`, because the simulator and fixture tests need the same clock; the api injects it under the `CLOCK` token and `src/health/health.test.ts` swaps it for a `FakeClock` (committed with 0.5, which adds the test runner).

### 0.5 Test command `[x]`
Vitest in api and packages; compose `test` service with its own Postgres, running all tests. Known trap: NestJS decorators need decorator metadata, which Vitest's default transform (esbuild) does not emit; use `unplugin-swc` (budget about an hour). The same suite also runs without Docker via `npm test` against any Postgres given in `DATABASE_URL` (cloud agent environments may have no Docker).
**Verify:** `docker compose run --rm test` runs a trivial unit test and a trivial DB test, both green, from a fresh clone; `DATABASE_URL=… npm test` does the same against a local Postgres.
**Result:** 2026-12-01: `docker compose run --rm test` starts `test-db` (Postgres 16 on tmpfs, compose profile `test`) and runs shared, simulator and api suites: all green; `DATABASE_URL=postgres://…/steelview_test npm test` gives the same result against the sandbox's local Postgres 16. `unplugin-swc` + `@swc/core` provide decorator metadata (no surprises, well under the hour budget). A Vitest global setup applies migrations once; tests isolate by creating their own site instead of truncating (PRD 10.4). `@nestjs/testing` added as a dev dependency (part of NestJS). Without `DATABASE_URL` the api suite stops with a message naming both ways to run it. Amended 2026-12-02: `run --rm` left the separate `test-db` container running. The `test` image is now `postgres:16-alpine` with Node 22 copied in (same Alpine release), and `scripts/test-in-container.sh` starts a throwaway Postgres inside the test container, runs `npm test`, stops it and returns the suite's exit code; the `test-db` service is gone. Checked from a fresh clone: all suites green, exit 0, zero containers afterwards in any state; with a deliberately failing test, exit 1 and still zero containers.

### 0.6 SSE spike `[x]`
`GET /v1/sites/:site/stream` (SSE) sending a heartbeat event every 2 s from a `@nestjs/schedule` interval.
**Verify:** `curl -N` receives an event every 2 s for 5 minutes without a drop. (The same check is repeated on Railway in 9.1; doing an early deploy here is optional and needs the user's Railway setup.)
**Result:** 2026-12-01: `curl -N /v1/sites/demo/stream` against the built api for 300 s: 151 `heartbeat` events, intervals 1.993–2.012 s, no drop. One `@Interval` (`@nestjs/schedule`) fans out to per-site RxJS subjects; a site's subject exists only while it has clients. No early Railway deploy (needs the owner's setup; repeated in 9.1). The automated SSE test comes with the real stream in 7.1.

---

## Phase 1 — Registry and demo sites (PRD 1.6, 1.7, 10.3)

### 1.1 Registry `[x]`
Tables `sites`, `machines` (incl. nullable `max_parts_per_minute`, `null` = no plausibility check; heartbeat interval). **Every business identifier is unique within its site, not globally** (PRD 10.3): `machine_id`, `job_id`, `lot_id`, `operator_id` are keyed `(site_id, id)` in every table that holds them, and the sessions `EXCLUDE` constraint includes `site_id`; `event_id` (a UUID) stays globally unique. Signals are a zod enum in `packages/shared` (`state | parts_count | heartbeat`, with value type and unit), not a table. Endpoints to create a site and register its machines; read endpoints.
**Verify:** integration test creates a site with four machines and reads them back; a second site can register the same machine ids.
**Result:** 2026-12-01: `src/sites/sites.test.ts` creates a site, registers cutter-01, cutter-02, welder-01, paint-01 and reads them back (list and site endpoints); a second and third site register the same ids. Also: the same id twice on one site → 409 `MACHINE_EXISTS` with nothing inserted; unknown site → 404; bad body → 400 `VALIDATION_FAILED`. Endpoints: `POST /v1/sites`, `GET /v1/sites/:site`, `POST|GET /v1/sites/:site/machines`. `machines` is keyed `(site_id, machine_id)`. Signals in `packages/shared/src/signals.ts` as a zod enum with value shape and unit per signal. Not fixed by the PRD, chosen here: the unit of `state` is `state` and of `heartbeat` is `none` (only `parts_count = count` is specified); all three units are enforced on ingest, which is the stricter reading.

### 1.2 Demo sites `[x]`
`POST /v1/sites` creates a site with `created_at` and scenario name; the SSE stream and every read endpoint are scoped by site (PRD 10.3).
**Verify:** two sites created in parallel with the same machine ids keep fully separate events, sessions and stock.
**Result:** 2026-12-01: `POST /v1/sites` stores `created_at` (from the injected clock) and the scenario name and generates the id (`run-<8 hex>`). `src/sites/site-isolation.test.ts` creates two sites in parallel with the same machine ids and checks scenario, `created_at` and machines stay apart. The test was extended as each part landed and now also covers events and ingest receipts (phase 2), jobs, operators and sessions (phase 4: the same machine, job and operator ids in two sites, a scan on one never closes a session on the other), and materials, lots, idempotency keys and stock balances (phase 6: the same key and lot id received in parallel on both sites). Closed with phase 6. Scoping rule used from here on (the PRD paths are kept, not redesigned): site-prefixed paths where the plan names them (`/v1/sites/:site/…`); for the PRD's unprefixed paths, writes carry `site_id` in the body (the ingest envelope already does) and reads take `?site=`.

---

## Phase 2 — Ingest (PRD 1)

### 2.1 Event store schema `[x]`
`telemetry_events` (PK `event_id`, both timeline indexes), `ingest_receipts`, `parked_events` (`kind` quarantined / rejected, `UNIQUE (event_id) WHERE event_id IS NOT NULL`). zod envelope schema in `packages/shared`.
**Verify:** migration applies; schema matches PRD 1.3–1.7.
**Result:** 2026-12-01: migrations `0002_event_store` and `0003_insert_only_event_tables` apply; `src/ingest/schema.test.ts` checks the columns of all three tables against PRD 1.3–1.5, the PK on `event_id`, both timeline indexes, the partial unique index on `parked_events.event_id`, no foreign keys on `parked_events`, and that UPDATE/DELETE of a real row fails. Envelope schema in `packages/shared/src/ingest.ts` (`schema_version` 1, strict object). Deviations, all from PRD 10.3 or the stricter reading: both timeline indexes lead with `site_id` (ids are per site) and `(site_id, machine_id)` references `machines`; `parked_events` gets a nullable `site_id` (as written in the event, no FK) so the per-site page can list them; CHECK constraints on `signal`, `quality`, receipt `status` and parked `kind`; the insert-only rule of CLAUDE.md is enforced by a trigger on all three tables, like the stock journal's.

### 2.2 `POST /v1/ingest` `[x]`
Per-event validation: envelope, then per-signal `value` shape (zod discriminated union, PRD 1.6); malformed, wrong value shape and `observed_at` > now + 1 min → rejected; in-batch duplicates removed by `event_id` before the insert; one `ingest_receipts` row per machine and status; unknown signal or unregistered machine → quarantined; `mapping_version` stored as plain text, never validated; batch `INSERT … ON CONFLICT (event_id) DO NOTHING RETURNING`; for events not inserted, compare `payload_hash` with the stored row (`duplicate` or `conflict` + warning log); `payload_hash` excludes `event_id` and `received_at`; response after COMMIT with a status per event.
Implementation notes: compute `payload_hash` over a canonical form (keys sorted, no whitespace), otherwise the same payload with another field order is a false `conflict`; look up the not-inserted events in one query (`WHERE event_id = ANY($1)`), not one by one.
**Verify:** one test per row of PRD 1.4 (duplicate, conflict, accepted); `parts_count = "abc"` and `-3` rejected, unknown `state` value rejected; the same event twice in one batch stored once with one `accepted` and one `duplicate`; receipts sum to the per-event statuses; one per quarantine reason (unknown signal, unknown machine); a replayed quarantined or rejected event creates no second `parked_events` row; a malformed event does not fail the rest of the batch; the same batch sent twice in parallel stores each event once.
**Result:** 2026-12-01: `src/ingest/ingest.test.ts` (15 tests) covers every Verify item: accepted / duplicate / conflict (warning logged, stored row unchanged); `"abc"`, `-3` and `DANCING` rejected; `observed_at` 1 min + 1 ms ahead rejected, exactly 1 min accepted; the same event twice in one batch stored once (`accepted` + `duplicate`), a different copy in the same batch → `conflict`; receipts per machine and status sum to the response's counts; unknown signal and unknown machine quarantined; replayed quarantined/rejected events add no parked row; `42`, `null` and a broken envelope rejected while the valid event in the same batch is accepted; the same 50-event batch twice in parallel stores 50 rows, each event `accepted` once and `duplicate` once. A request without an `events` array (or an empty one) is a 400 for the whole request: there are no events to answer per event. Choices within the PRD: check order envelope → future clock → unknown signal → value shape → registered machine; inserts are sorted by `event_id` so overlapping parallel batches cannot deadlock; `payload_hash` normalises `observed_at` to UTC milliseconds before hashing (same instant, other spelling = duplicate); `received_at` comes from the injected clock; `site_id`/`machine_id` of a parked event are taken from the raw event when readable. 1.2's isolation test now also covers events and receipts.

---

## Phase 3 — Timeline, counting, freshness (PRD 2, 3)

### 3.1 `buildTimeline` (pure) `[x]`
In `apps/api` (or `packages/shared` if the web needs it): state intervals, counter segments with verdicts (`baseline` / `reset` / `counted`) and flags (`gap`, `implausible`), ignoring `quality != good`; clock-anomaly flags (PRD 1.3). Counted parts are never changed by people.
**Verify:** unit tests, one per rule in PRD 2.7; the brief fixture's events in random order with duplicates, 200 times → always 42 and the same state intervals.
**Result:** 2026-12-01: `apps/api/src/telemetry/build-timeline.ts` (kept in the api: the web only renders its JSON). 15 unit tests: brief fixture → 0→…→40 counted 40 + 40→2 reset 2 = 42 with RUNNING 09:05–09:31 / STOPPED 09:31–09:32 / RUNNING from 09:32; the same events shuffled with ~30% extra copies 200 times → 42, identical intervals and segments; reset; overflow as reset; bad reading ignored (24, 99 bad, 32 → +8) and listed; gap counted and flagged (30 s is not a gap, 31 s is); implausible counted and flagged, off with `null`, exactly at the limit not flagged; repeated state → no new interval; baseline and initial state from before the range; `[from, to)`; flagged segments keep their parts; both clock anomalies. The brief's script is not in the repo, so the fixture is reconstructed from PRD 2.7 (readings every 5 min from 09:05, restart at 09:31, link cut 09:32–10:07, reading 2 at 09:35 buffered, the 09:20 reading twice, heartbeats every 10 s). Readings of the conservative kind: a `state` event with quality ≠ good is not applied to the intervals either (it is listed as uncertain, like a counter reading); silence is measured inside the range only (the range start counts as the last observation), so a hole that straddles `from` is not seen, which avoids flagging every segment whose baseline lies before `from` (only the three queries of PRD 2.7 are read). The function deduplicates by `event_id` and sorts itself, so its result never depends on input order. Amended 2026-12-02: the fixture now follows the brief's text in PRD 10.4 (a RUNNING observed at 09:30 delivered after the STOPPED of 09:31, the reading 2 observed at 09:32, and the whole set delivered twice for the full replay); still 42, same intervals, 200 shuffles. Amended 2026-12-02 (query 4): silence is no longer measured from the range start; the last observation before `from` seeds it, so a gap straddling `from` is flagged and heartbeats running up to `from` are not (unit tests for both, and for `lastSeenAt` seeded when the range is silent).

### 3.2 Timeline read API `[x]`
The four queries of PRD 2.7; `GET /v1/machines/:id/timeline?from&to`.
**Verify:** integration test with stored events returns the same result as the pure function.
**Result:** 2026-12-01: `src/telemetry/timeline.test.ts` ingests the brief fixture (with the 09:20 reading twice) through `POST /v1/ingest`, reads `GET /v1/machines/cutter-01/timeline?site=…&from=09:00&to=10:10` and gets exactly `buildTimeline` over the same events (42 parts); another test checks queries 2 and 3 (baseline and initial state before `from`, a bad reading before `from` skipped). The response also carries the machine's all-time ingest receipts (for the "duplicates received, added 0" line of PRD 9.1). Defaults when `from`/`to` are omitted: the last 24 h ending at now + 1 min (ingest accepts `observed_at` up to 1 min ahead, so nothing stored falls outside). `site` is a required query parameter (PRD 10.3). Gap threshold = 3 × the machine's `heartbeat_interval_s`. Fixed on the way: heartbeat values (`null`) were written as SQL NULL; they are now stored as JSON `null` (regression test in the ingest suite). Amended 2026-12-02: PRD 2.7 now has a fourth query, the last event of any signal and quality before `from`, which seeds `lastSeenAt` (and the silence measurement), so a gap that began before the range is seen; tested over stored events (08:59:00 → 09:00:20 silence read from 09:00 → `gap`, 80 s, the same verdict as reading from 08:00; a range without events reports the last observation before it).

### 3.3 Machine status read model `[x]`
Per site, per machine: current state (latest `state` by `observed_at`), freshness `LIVE` / `STALE` / `NO DATA`, `last_seen_at`, data-quality badge; `LATERAL` lookups on the `(machine_id, signal, observed_at, source_sequence)` index.
**Verify:** with the test clock: registered machine without events → `NO DATA`; event at T → `LIVE` until T + 30 s, then `STALE`; replayed old events do not make it `LIVE`.
**Result:** 2026-12-01: `src/telemetry/machine-status.test.ts` with the fake clock: no events → `NO DATA` (no state shown); heartbeat at T → `LIVE` at T + 30 s, `STALE` at T + 30.001 s; a 200-event backlog of 35-minute-old heartbeats leaves the machine `STALE`, one fresh heartbeat makes it `LIVE`; current state is the latest good `state` by `observed_at` even when it arrived first, and `state_since` is the first report of that value (a repeated report does not move it); badge "suspect since" the first non-good reading after the last good one, cleared by the next good reading. One SQL statement per site with `LEFT JOIN LATERAL … ORDER BY observed_at DESC, source_sequence DESC LIMIT 1` on the `(site_id, machine_id, signal, observed_at, source_sequence)` index. Exposed as `GET /v1/sites/:site/machine-status` (the live stream reuses it in 7.1). Stale threshold = 3 × the machine's heartbeat interval (30 s for the demo's 10 s).

---

## Phase 4 — Jobs, sessions, attribution, progress (PRD 4, 8)

### 4.1 Jobs `[x]`
`jobs`, `operations` (planned qty, planned effort); `POST /v1/jobs` with operations.
**Verify:** integration test creates J-100 with ops 10/20/30 and reads it back.
**Result:** 2026-12-01: `src/jobs/jobs.test.ts` creates J-100 (50 pcs, cutting 60 / welding 240 / painting 120 min) and reads it back via `GET /v1/jobs/J-100?site=…`; the same id twice on a site → 409 `JOB_EXISTS`, another site may reuse it, duplicate `op_no` → 400, unknown job → 404. `jobs` keyed `(site_id, job_id)`; `operations` has a UUID `operation_id`, `UNIQUE (site_id, job_id, op_no)` and `UNIQUE (site_id, operation_id)` so sessions and confirmations can reference an operation together with its site. Job and routing are inserted in one transaction. A repeated create is a 409, not an idempotent replay (the conservative choice; the PRD gives jobs no idempotency key).

### 4.2 Sessions `[x]`
`operators`, `sessions` with the `EXCLUDE` constraint; open (server time; auto-closes the open session on that machine and returns `closed_previous`), close; `closed_by`, `close_reason`.
**Verify:** opening again with the same machine, operation and operator returns the open session and closes nothing; auto-close test; two parallel opens on one machine never produce overlapping sessions; close sets server time.
**Result:** 2026-12-01: `src/sessions/sessions.test.ts`: a repeated scan (same machine, operation, operator) → 200 with the open session, one row; a scan with another job or operator → 201 and `closed_previous` (closed at the scan time, `closed_by` = the scanning operator, `replaced_by_new_scan`); 10 rounds of three parallel scans on one machine → all succeed, no overlapping pair, exactly one open session; a direct overlapping INSERT is refused by `sessions_no_overlap`; close sets server time and `closed_by`, a second close returns it unchanged (`already_closed: true`, 200). Opens lock the machine row (`FOR UPDATE`) so scans on one machine are serialised; the `EXCLUDE USING gist (site_id WITH =, machine_id WITH =, tstzrange(opened_at, closed_at) WITH &&)` is the database's guarantee. Trigger `sessions_close_once`: a session may only be closed once and never deleted (PRD 4.1: written twice). The scan body is `{ site_id, machine_id, job_id, op_no, operator_id }`, what a badge + traveler scan carries; a time in the body is a 400 (server time only). Operators: `POST /v1/sites/:site/operators`, keyed `(site_id, operator_id)`, badge unique per site. `fastify` added as a dev dependency for its reply type (already the runtime under the Nest adapter). The "open > 12 h" badge is computed with the machine status in 4.3.

### 4.3 Attribution and reconciliation list `[x]`
Counted parts per session / operation; `session_boundary` flag (parts > 0); read-only reconciliation list computed at read time (last 24 h: `no_session`, `gap`, `implausible`, `session_boundary`), each item carrying what an operation confirmation would be prefilled with.
Implementation note: run `buildTimeline` once per machine over the window, then assign each segment to the session that contains the `observed_at` of its **later** reading (none → `no_session`). `counted(operation)` and the `no_session` items then come from the same attribution code and cannot disagree.
**Verify:** tests for: boundary segment credited to the later reading and flagged; parts without a session listed and credited to no operation; a gap and an implausible increase listed with their counted parts unchanged; the list has no write endpoint.
**Result:** 2026-12-01: pure `attribute()` and `reconciliationItems()` in `src/telemetry/attribution.ts`, used by every count (per session, per operation, the live rows) and by the list, as the implementation note asks. `attribution.test.ts` (5 unit tests) and `src/production/reconciliation.test.ts` (one shift through the real API): 4 parts before any session → one `no_session` interval credited to no operation, prefill without an operation; the 08:10→08:15 segment straddling J-100's open → credited to J-100 (the later reading) and flagged `session_boundary` (3 parts), a 0-part straddle is not flagged; a 10-minute silence → `gap` with its 10 parts; +500 in 1 min at max 10/min → `implausible` with its 500 parts; J-100 op 10 counts 3 + 10 + 10 + 500 = 523; POST/PUT/PATCH/DELETE on the list → 404. `GET /v1/sites/:site/reconciliation` (last 24 h, ending now + 1 min), no-session items first, then newest first. Choices: consecutive unattributed segments are merged into one `no_session` interval (listed when its parts > 0); `gap` and `implausible` segments are listed even with 0 parts (PRD 2.3 lists every gap); a segment with several flags yields one item per flag. `GET /v1/sites/:site/machine-status` now also carries the machine's open session (job, op, operator, parts counted, `possibly_incomplete` while not LIVE, `open_over_12h` badge, tested with the injected clock).

### 4.4 Progress `[x]`
`operation_confirmations` (additive, negative rows correct); `GET /v1/jobs/:id/progress` (confirmed %, estimate % capped at 99, per-operation details, "possibly incomplete" when the session's machine is stale).
**Verify:** PRD 8.3 example gives 11.4% confirmed and 12.0% estimate; estimate never reaches 100% without confirmations.
**Result:** 2026-12-01: `src/production/progress.test.ts` (pure, decimal.js) and `progress.integration.test.ts` (real API): the brief fixture counts 42 on J-100 op 10; with 40 confirmed → `confirmed_pct "11.4"`, `estimate_pct "12.0"`; all three operations counted far beyond plan with no confirmation → estimate `"99.0"`; effort weighting (cutting done only = 14.3 %); confirmations add up (40 + 10), a negative row needs a reason and corrects (−5 → 45), a total below 0 → 409 `NEGATIVE_CONFIRMED_TOTAL`, UPDATE refused by the insert-only trigger; "possibly incomplete" with `stale_machines: ["cutter-01"]` while cutter-01 is stale during the outage (40 counted), cleared after the replay and a fresh heartbeat (42). `POST /v1/operation-confirmations` (body carries `site_id` and `operation_id`, `confirmed_at` = server time) and `GET /v1/jobs/:id/progress?site=…`; percentages are one-decimal strings rounded half-up. Readings chosen: the estimate is `max(confirmed, min(estimate, 99))`, so it never shows less than the confirmed figure and is 100 only when the job is fully confirmed; a negative correction needs a `reason`; a `session_id` given with a confirmation must belong to the same operation (422). The reconciliation items now carry `confirmed_so_far_pcs` of their operation.

---

## Phase 5 — Simulator core and the brief's telemetry fixture (PRD 10)

### 5.1 Simulator engine `[x]`
`packages/simulator`: scenario engine with an injectable clock and transport (fetch); gateway that collects events and sends one batch per second (PRD 10.1), with buffer, link cut / restore, replay, restart (new `adapter_instance_id`); brief fixture script for cutter-01.
**Verify:** unit tests: buffered events are replayed in full; restart resets `source_sequence`; a gateway never sends more than one batch per second.
**Result:** 2026-12-01: `packages/simulator/src/gateway.test.ts`: 210 heartbeats buffered while the link is cut go out as one batch, in order, after restore; restart → new `adapter_instance_id`, sequence 1; ten flushes within a second → one request, the next only after 1000 ms of clock time, and none while a slow request is in flight; a 503 or a lost response keeps the batch and the resend carries the same event ids; duplicate burst, unknown signal and malformed event; the scheduler runs tasks in time order on the fake clock. Parts: `ApiClient` (public endpoints only, over an injected `fetch`), `Gateway` (buffer, one batch per second, cut/restore, lost response, restart, duplicate burst, shuffle, unknown signal, malformed), `Scheduler` (discrete events on a `SimClock`: real timers in the browser, a fake clock that jumps in fixture tests), and `scheduleBriefFixture` for cutter-01 (the reconstruction described in 3.1, now as a script: the 09:20 reading sent twice in one batch; the 09:32 batch reaches the server but its response is lost, so the 10:07 replay repeats it). No DOM or Node APIs: `fetch`, `setTimeout` and `crypto.randomUUID` are declared minimally and injectable. Tests resolve `@steelview/shared` from source, so they need no build. Amended 2026-12-02: `holdBack` / `releaseHeldBack` (an observation delivered after later ones) and `replaySince` (re-send every observation since a time, delivered or still buffered, each once), with a unit test; the brief script now follows PRD 10.4 verbatim (see 5.2).

### 5.2 Fixture test (telemetry) `[x]`
Simulator in Node against the real API and DB, fake clock, fresh site: plays the brief script with its literal timestamps (09:00 …), moving the injected clock step by step; no speed-up.
**Verify:** 42 parts attributed to J-100 op 10, exactly once; cutter-01 `STALE` during the 35-min gap and `LIVE` after; no duplicate rows in the event store (row count = distinct observations).
**Result:** 2026-12-01: `apps/api/src/fixtures/brief-telemetry.fixture.test.ts`: the simulator's `ApiClient` over real HTTP (`app.listen(0)` + Node `fetch`) against the real api and Postgres, a fresh site created through the API, one `FakeClock` shared by the api and the simulator and moved task by task from 08:55 to 10:07:30 (literal times, no speed-up). Results: J-100 op 10 counts 42 (baseline, five × +8, reset +2) and the reconciliation list is empty; cutter-01 is `NO DATA` when the session opens at 09:00, `LIVE` at every step until the link is cut, `STALE` at every step from the cut to the restore (09:40: last seen 09:32:00), `LIVE` at the end with last seen 10:07:20; 415 stored rows = 415 distinct observations; the gateway heard 3 `duplicate`s (09:20 reading twice + the replayed 09:32 batch) and 0 conflicts; at most one batch per second. The 09:32 batch is stored although its response was lost: the gateway only ever learns `duplicate` for it, which the test asserts too. Runs in ~1.3 s. Amended 2026-12-02, script rebuilt from the verbatim fixture now in PRD 10.4: the RUNNING observed at 09:30 is held back and delivered at 09:31:01, after the 09:31 STOPPED (checked by `received_at`; the state intervals are unchanged, RUNNING 09:05–09:31, STOPPED 09:31–09:32, RUNNING from 09:32); RUNNING and the counter's 2 are observed and delivered at 09:32, then the link drops; heartbeats are observed and buffered during the 35 minutes; at 10:07 every event from 09:00 onwards is replayed in one batch (all 404 observations up to 10:07:00), then heartbeats resume. Same results: 42 on J-100 op 10 with an empty reconciliation list; LIVE until the cut (last seen 09:32:00), STALE at every step of the outage, LIVE at the end (last seen 10:07:20); stored rows = distinct observations; the gateway heard `duplicate` for everything delivered before the cut plus the 09:20 repeat, and no conflict. The lost-response step of the earlier reconstruction is gone (the full replay covers re-delivery). Not stated by the brief, chosen here: no counter readings after 09:32.

---

## Phase 6 — Stock ledger (PRD 5, 6, 7)

### 6.1 Ledger schema `[x]`
`materials`, `lots`, `stock_commands`, `stock_movements` (index `(lot_id)`); trigger `forbid_movement_changes`; `UNIQUE (reverses_movement_id)`. No balance table: balances are sums over the journal (PRD 5.2).
**Verify:** UPDATE or DELETE on a movement fails; the derived balance of a lot equals the sum of its movements.
**Result:** 2026-12-01: `src/stock/ledger-schema.test.ts`: UPDATE and DELETE of a movement fail with the `forbid_movement_changes` trigger (TRUNCATE too); `StockRepository.balances()` for P-7 equals the SQL sums of its movements (1 pc, held 0 after a hold and a release, 353.250 kg, 423.90) and a lot without movements is all zero; a second reversal of the same movement hits `UNIQUE (reverses_movement_id)`; no balance table exists. Types per PRD 5.5: `numeric(12,3)` kg, `numeric(14,2)` money, `numeric(10,1)` mm, density `numeric(10,3)`; sums come back as strings. Every business id is keyed with its site (`materials`, `lots`, and the movement/lot/job FKs are `(site_id, id)`); `stock_commands` is unique on `(site_id, idempotency_key)` so two runs can use the same readable keys. Added for the database's own guard: CHECKs on lot kind and shape (a plate has dimensions and no parent, a part batch has a parent and a job) and on movement type. Pure ledger arithmetic (`src/stock/ledger.ts`: masses, rounding half-up, `applyDrafts`, `violations`) lives next to it for 6.2.

### 6.2 Commands `[x]`
`runStockCommand` (idempotency; lock the touched lots `FOR UPDATE` in `lot_id` order; sum their movements; check invariants in TypeScript → 409; insert movements; stored result) and the commands built on it: receive (body per PRD 5.7: mass from dimensions × density, value = mass × price), reserve, release, issue, consume, scrap, hold, release_hold, reverse (whole command).
Implementation note: a retry with the same key while the first transaction is still open blocks on the unique index of `stock_commands` and, after the first commits, hits the uniqueness (or `ON CONFLICT DO NOTHING` returns no row). Catch that path and return the stored result, never a 500; if the first transaction rolled back, the retry simply proceeds.
**Verify:** same key → stored result, nothing applied twice; same key + different request → 422; reversal rules of PRD 5.6 (409 cases, at most once); after the test suite no lot has a negative `available`.
**Result:** 2026-12-01: `src/stock/stock-commands.test.ts` (9 tests): receive P-7 → 353.250 kg, 423.90 EUR; on-hold receive needs a reason, is not available until `release_hold`; the same key → 201 with the stored body and `Idempotent-Replay: true`, no new movement; same key + another body or another command type → 422 `IDEMPOTENCY_KEY_REUSED`; six parallel requests with one key → one command, six identical 201s, never a 500 (the retry waits on `UNIQUE (site_id, idempotency_key)` and reads the committed result); a refused command stores nothing, so its key can be retried; reserve / issue (no deltas when already reserved for the job, reserves otherwise) / release (409 `NOT_RESERVED_FOR_JOB`) / consume (on hand, reservation, mass and value to the job) / scrap (mass to the `SCRAP-S355` bin at value 0, refused while held) / hold. PRD 5.6: reversal = negated movements with `reverses_movement_id`; reversing a reserved plate's receipt → 409 with the broken rule; a second reversal → 409 `ALREADY_REVERSED`; reversing a reversal → 422; two parallel reversals → one 201, one 409. The global teardown of the api suite sums every lot of every site and fails the run if any bucket or `available` is negative (checked: it exits 1 on a deliberately broken lot). Decisions: `Idempotency-Key` header required (400 otherwise); keys are unique per site; command bodies carry `site_id` and an optional `created_by` (default `api`); `reserve`/`release`/`issue` take `qty_pcs` (default 1); unknown job → 422 `UNKNOWN_JOB`, unknown lot → 404. **Ambiguity:** PRD 5.6's example re-receives "P-9" after reversing it, but 5.7 says a received `lot_id` must be new and lots never change (the wrong 10 mm dimensions stay on P-9). Conservative reading: P-9 keeps a zero balance and the right plate is received under a new lot id (tested as P-9b, 282.600 kg).

### 6.3 Reservation fixture `[x]`
**Verify:** two parallel reservations of P-7 (separate connections, different keys) → one 201, one 409; P-7's derived `reserved = 1`; one `reserve` movement.
**Result:** 2026-12-01: `apps/api/src/fixtures/reservation.fixture.test.ts`: P-7 received, then two reservations (J-100 and J-101, different keys) sent with `Promise.all`; each runs in its own transaction on its own pooled connection. Exactly one 201 and one 409 `INSUFFICIENT_STOCK`; P-7 derived `on_hand 1 / reserved 1 / available 0`; exactly one `reserve` movement. The race is repeated on 10 fresh sites per run. The weakness PRD 6.1 names remains: `Promise.all` makes an overlap likely, not certain (no test-only `pg_sleep` was added).

### 6.4 Cutting `[x]`
`transform` per PRD 7: validation, masses from geometry, independent scrap mass, ±1% reconciliation (difference into scrap), cost split (remnant at area value, jobs share the rest, largest remainder), lineage, outputs as new lots.
Implementation note: derive output lot ids from the command (e.g. `J-100-B-<short command_id>`) so two parallel cuts can never try to create the same lot id; if a lot id is ever taken anyway, map the primary-key violation to a clear 409, not a 500.
**Verify:** PRD 7.5 tests: mass reconciles within 1%; command's mass and value deltas sum to 0; shares 199.84 / 111.02 / 113.04; lineage and heat; repeat with the same key changes nothing; second cut → 409; scrap off by > 1% → 422.
**Result:** 2026-12-01: pure `planCut` / `largestRemainder` (`src/stock/transform.ts`, 3 unit tests) and `apps/api/src/fixtures/cutting.fixture.test.ts` (6 tests, real API): cutting P-7 (reserved for J-100) gives J-100 batch 141.300 kg / 199.84, J-101 batch 78.500 kg / 111.02, remnant 1500 × 800 94.200 kg / 113.04, scrap bin +39.250 kg / 0.00; the command's mass and value deltas both sum to 0; P-7 ends at 0 with its reservation released; every new lot has parent P-7, heat H-2026-0412, S355, 10 mm; movements sorted by `lot_id`; the same key → identical body, no new movements or lots; a second cut → 409 `INPUT_CONSUMED`; two parallel cuts → one 201, one 409; scrap 30.000 kg → 422 `MASS_MISMATCH` (difference 9.250 kg, tolerance 3.533 kg) with nothing written (no command, lot or movement), scrap 37.000 kg → accepted with the 2.250 kg difference added to the scrap; held input → 409; unknown job, two remnants, a remnant larger than the input, no part batch → 422; a remnant can be cut again. Output lot ids derive from the command: `J-100-B-<8 hex of command_id>`, `P-7-R-<…>`, so parallel cuts never clash (a clash would be a 409 `LOT_EXISTS`). Choices: the input's mass and value are its derived balance after the lock; a cut needs at least one part batch (PRD 7: plate → part batches for one or more jobs), otherwise there is nobody to carry the non-remnant cost; the input's release of its reservation carries the reserving job, so per-job reservations stay right.

---

## Phase 7 — Live stream (PRD 3.3, 9.1)

### 7.1 SSE per site `[x]`
Snapshot on connect, then one 2 s ticker per site with connected clients: recompute the site's rows (machines with state and freshness, job progress, ingest counters and parked events, reconciliation list), diff against the last sent state, push only changed rows (PRD 3.3). Writers do not notify anything.
**Verify:** integration test with an SSE client: a change arrives within 5 s of an ingest; 20 ingest batches within one tick cause one recomputation and one push; with the test clock moved 31 s, a `STALE` transition is pushed without any new event; a site with no connected client is not recomputed.
**Result:** 2026-12-01: `apps/api/src/live/live.test.ts` over real HTTP with an SSE client: a new client gets a `snapshot` with every row (`machine:<id>`, `job:<id>`, `ingest`, `reconciliation`); with the real 2 s ticker a change arrives within 5 s of an ingest (three rounds); 20 ingest batches cause no recomputation or push by themselves, then one tick → one recomputation, one `changes` event carrying only `machine:cutter-01` and `ingest`; a tick with nothing new sends only a `heartbeat`; the clock moved 31 s → the `STALE` transition is pushed with no new event; an unwatched site is never recomputed and a site whose last client left stops being recomputed; two clients of one site share one recomputation; another site's changes never reach them; unknown site → 404. Also checked by hand with `curl -N` against the built api. Design: one interval registered through `@nestjs/schedule`'s `SchedulerRegistry` (`LIVE_TICK_MS`, default 2000; tests set 0 and call `tick()`); per site an RxJS subject, a client count and the last pushed rows (as JSON, compared per row); snapshot and ticks are serialised per site, so a client never receives an older row after a newer one; a site whose recomputation is still running is skipped by the next tick. Writers notify nothing. Deviation found while testing: the reconciliation list's window bounds move with the clock, which would make that row "change" every tick; the live row carries the items and `window_hours: 24` instead of `from`/`to` (the REST endpoint keeps them). The 0.6 heartbeat spike is replaced by this service.

---

## Phase 8 — Frontend without animation (ask the user before starting)

### 8.1 Page layout and Steelview column `[ ]`
Layout A (PRD 9.1): simulator column left, vertical API strip, product column right, machines on the floor aligned with their table rows, "Hide simulator" gives the product the full width; no animation yet. Tailwind tokens from the UX draft; machine table with an expandable row per machine showing its timeline (state intervals, counter segments with verdicts and flags, uncertain readings greyed, summary line with duplicates received and added 0; PRD 9.1), job progress, ingest results with the latest parked events, read-only reconciliation list (no-session item first) with "Confirm operation…" opening a prefilled operation-confirmation form (the only human write); TanStack Query + `EventSource`; connection-lost banner; `NO DATA`; a simple CSS flash on rows the server changed (the real motion is phase 10); below ~1100 px the simulator starts collapsed and the product takes the width; works at phone width.
**Verify:** with events posted by curl, the page updates within 5 s; killing the API shows the banner; restart recovers.
**Result:**

### 8.2 Start and run bar `[ ]`
No site in the URL: scenario picker + Start (creates a site, navigates to `/sites/<id>`). Simulating here: site id, Stop, Hide / show simulator. Site opened without a running simulation (reload, shared link): server state + "Start new".
**Verify:** two browsers start at the same time and get two independent factories; reloading a simulating tab shows that site going stale and offers Start new.
**Result:**

### 8.3 Simulator in the browser `[ ]`
Gateways batch events and send once a second (PRD 10.1). Normal shift (jobs created via API, operators open sessions, machines run, confirmations with a few rejects, heartbeats) and Brief fixture; disturbances on a chosen machine; scenarios play faster than real time but every timestamp is real (PRD 10.1); demo machines registered with `max_parts_per_minute = null`.
**Verify:** a 10-minute normal shift runs without console errors; each gateway sends at most one ingest request per second; the product column's numbers match what the simulator sent; the brief fixture ends with 42 on J-100 op 10, and cutter-01's expanded row explains it (40 counted, 40→2 reset +2, the replay's duplicates added 0).
**Result:**

---

## Phase 9 — Deploy and hand-in (ask the user before starting)

### 9.1 Railway `[ ]`
Railway project from the GitHub repo + Railway Postgres; env vars; one always-on instance.
Needs the owner's setup first: Railway account and project linked to the GitHub repo, with a Railway Postgres; the agent provides the Dockerfile, start command and the list of env vars.
**Verify:** public URL: press Start, the page updates live for 10 minutes; SSE survives the Railway proxy.
**Result:**

### 9.2 README and clean-copy check `[ ]`
README ≤ 2 pages (how to run, key decisions, and only the five topics of PRD 11.2; the full backlog stays in the PRD). Zip the repo, unzip into a fresh folder, run `docker compose up` and `docker compose run --rm test`.
**Verify:** both commands work from the unzipped copy on a machine without Node.
**Result:**

---

## Phase 10 — Animation, last (ask the user before starting)

Built only after the demo is deployed and handed in (phase 9), so there is always a finished result; the animation improves it.

### 10.1 Animation review harness `[ ]`
Tooling to see and judge motion, built before the animation itself:
- **Storyboard route** `/dev/storyboard` (dev builds only): plays each motion beat in isolation with a seeded simulator and a controllable clock (play, pause, step, 0.25× speed). Beats: job arrives, job splits into operations, operator carries a token to a machine, machine runs and emits events, link cut and buffer fills, restore and buffer drains (duplicates grey), event drops through the API strip, server cell flashes, machine goes stale, run starts and stops.
- **Playwright capture script** (`npm run motion:capture`): for every beat, screenshots every 100 ms into a **contact sheet** (one image with a grid of frames, labelled with time), plus a video (`recordVideo`) of the beat and of a 2-minute normal shift with disturbances. Output in `artifacts/motion/` (git-ignored; uploaded as CI artifacts).
- **Frame-time probe:** during the 2-minute run, log `requestAnimationFrame` deltas and long tasks; report p95 frame time and long tasks over 50 ms.
- Key-frame **screenshot baselines** (`toHaveScreenshot`) for the end state of each beat, to catch regressions later.
**Verify:** `npm run motion:capture` produces a contact sheet and a video per beat and a frame-time report.
**Result:**

### 10.2 Conveyor animation (Motion) `[ ]`
The user asked for it to be as beautiful as possible; take the time it needs. New job card enters; splits into operation tokens; operator token travels to the machine (shared-layout transitions); machine ring pulses while RUNNING; packets leave the gateway and cross the API strip left to right into the product row they change; buffer drains in a burst on restore, duplicates grey; product rows flash on change. Respects `prefers-reduced-motion`.

Draft motion rules, to revisit with the owner before starting (PRD 9.2): animate **one packet per gateway batch** (batches go out once a second) with a count ("×12"), duplicates as a grey "×20 dup" packet; heartbeats do not fly (the gateway's link light blinks); a rising counter ticks on the machine; while the link is cut packets pile up in the buffer, and on restore the buffer drains as a short burst; at most ~6 packets in flight, extra ones merge into a flying packet's count; server rows flash at most once per 2 s tick.

Review rubric (the implementer checks every point on the contact sheets and videos from 10.1, iterates until all pass, then asks the user):
1. **Causality is readable:** every token visibly travels from where it comes from to where it goes; nothing appears or vanishes without a source or destination.
2. **Timing:** enters and exits 200–350 ms, travel 400–700 ms, cell flash ~600 ms; one easing family (springs with shared settings) everywhere.
3. **Calm under load:** at most a handful of tokens move at once; bursts aggregate ("×12") instead of flooding; a busy normal shift is still readable.
4. **No jank:** no layout shift of the table or panels while tokens move; no overlap or clipping; text stays legible.
5. **Honest:** motion in the product column starts only when the server pushed a change (never from simulator state).
6. **Consistent with the UX drafts:** colours, type and spacing from `docs/ux/`.
7. **Performance:** p95 frame time ≤ 20 ms and no long tasks over 50 ms during the 2-minute run on a laptop.
8. **Responsive and accessible:** works at 1280 px and 390 px wide; with `prefers-reduced-motion` state changes show as fades or instant swaps, no travel.
**Verify:** all eight rubric points pass on the 10.1 captures; contact sheets and videos attached to the PR; the user approves after watching the videos and the live page.
**Result:**

### 10.3 Redeploy `[ ]`
**Verify:** the live link shows the animation; `docker compose up` and the test command still pass from a fresh copy.
**Result:**
