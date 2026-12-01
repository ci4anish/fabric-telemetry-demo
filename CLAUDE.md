# Steelview set B — factory telemetry and material ledger

A take-home for a full-stack role (Lumina, "Steelview": an operating system for a steel fabrication shop). Reviewers run `docker compose up` and the test command on a clean machine, then judge the concept, how the screen handles errors and stale data, and the README.

## Sources of truth

- [PRD.md](PRD.md): what to build and why. Every decision there was agreed with the owner; do not redesign it.
- [docs/IMPLEMENTATION-PLAN.md](docs/IMPLEMENTATION-PLAN.md): the order of work, with a **Verify** check per step.
- [docs/ux/](docs/ux/README.md): static UX drafts of the Machines page.
- [docs/SYSTEM-DESIGN-LESSONS.md](docs/SYSTEM-DESIGN-LESSONS.md): the owner's study notes (Ukrainian); background only.

## How to work

- Follow the plan step by step. A step is done when its **Verify** passes. Then set its status (`[ ]` → `[x]`, `[~]` while in progress) and fill its **Result** line: what you verified, and any deviation from the PRD with the reason.
- Small commits, one step at a time, so each change reads as a diff. Work on a branch per phase and open a PR to `main`; merge it yourself once the phase's tests are green, unless the phase says to ask.
- **Stop and ask the owner** before phase 8 (UI), before phase 9 (deploy) and before phase 10 (animation), and before adding any library, service or infra not listed in PRD 11.0b.
- If the PRD is ambiguous, pick the more conservative reading, note it in the step's **Result** and in the PR description. If it blocks the work, stop and ask.
- Code, comments, commits and docs in English. The owner may write in Ukrainian.

## Rules that must not bend

- Money and mass: `numeric` in Postgres, strings over the wire, `decimal.js` in code. Never `number`, never float.
- Every measurement has an explicit unit in its name (`mass_kg`, `thickness_mm`, `on_hand_pcs`); all timestamps UTC.
- `telemetry_events` and `stock_movements` are insert-only. Corrections are new rows.
- Invariants live in the database where they can (unique and partial unique indexes, `EXCLUDE`, the append-only trigger). Stock availability is the exception: balances are derived, so `runStockCommand` locks the lots and checks it in code (PRD 5.2).
- The backend has no simulation mode. The simulator, tests and real gateways use only the public APIs.
- Times come from the injected `Clock`, so tests control time.
- Secrets only in git-ignored `.env` files.

## Environment

- Target commands: `docker compose up` and `docker compose run --rm test`.
- Where Docker is not available (e.g. a cloud agent sandbox), run Postgres 16 locally and use `DATABASE_URL=… npm test`; both paths must stay green.
- Motion review (plan step 10.1) needs Playwright with Chromium (`npx playwright install --with-deps chromium`). Look at the contact sheets yourself: they are images, open them and judge against the rubric in step 10.2.
- The brief and job-description PDFs are not in the repo; the PRD carries everything needed from them.
