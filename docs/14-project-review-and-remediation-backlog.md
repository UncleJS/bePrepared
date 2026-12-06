# 14 — Project Review and Remediation Backlog

![License](https://img.shields.io/badge/license-CC_BY--NC--SA_4.0-lightgrey?style=flat-square)
![Doc Type](https://img.shields.io/badge/doc-remediation_backlog-orange?style=flat-square)
![Status](https://img.shields.io/badge/status-active-brightgreen?style=flat-square)
![Updated](https://img.shields.io/badge/updated-2026--03--10-informational?style=flat-square)

---

## Table of Contents

1. [Status Key](#status-key)
2. [A) Security Findings](#a-security-findings)
3. [B) Quality, Testing, and CI/CD](#b-quality-testing-and-cicd)
4. [C) Architecture and Code Health](#c-architecture-and-code-health)
5. [D) Documentation Accuracy](#d-documentation-accuracy)
6. [E) Deep-Dive Queue (for future sessions)](#e-deep-dive-queue-for-future-sessions)
7. [F) Post Deep-Dive Implementation Queue](#f-post-deep-dive-implementation-queue)
8. [Notes](#notes)
9. [G) Post-Review Session 2 Improvements](#g-post-review-session-2-improvements)
10. [H) Production A+ hardening (2026-10-09)](#h-production-a-hardening-2026-10-09)
11. [I) Production gap fixes (2026-10-09)](#i-production-gap-fixes-2026-10-09)
12. [J) Close remaining production gaps (2026-10-09)](#j-close-remaining-production-gaps-2026-10-09)

> Persistent checklist from the full-repo review. Keep this file as the working index for future deep dives.

---

## Status Key

[↑ TOC](#table-of-contents)

- `[ ]` Pending
- `[~]` In progress
- `[x]` Completed
- Priority: `P0` (urgent) to `P3` (nice-to-have)

---

## A) Security Findings

[↑ TOC](#table-of-contents)

### P0

- [x] **Secrets hygiene audit**: verified `.env` is ignored and not tracked in current git history (`git log --all -- .env` returned no commits).
- [x] **Remove default admin credential risk**: seeds now reject `SEED_ADMIN_PASSWORD=changeme`, require explicit seed password in production, and generate one-time random password in non-production when unset.
- [x] **Add login rate limiting**: throttle `POST /auth/login` to mitigate brute-force and credential stuffing.

### P1

- [x] **Remove BFF proxy / simplify auth model**: frontend is a pure Vite SPA; API token is stored in `localStorage` via `AuthContext` and sent as `Authorization: Bearer` on all private API requests; no server-side session or BFF route handler.
- [x] **Lock auth kill switch**: production startup now fails if `AUTH_ENABLED=false`.
- [x] **Harden household cookie**: set `Secure` where applicable and review write model for admin context switching.

### P2

- [x] **Reduce stale privilege risk**: globally re-verify authenticated users against DB on each private request; admin demotion now applies immediately.
- [x] **Swagger exposure policy**: `/docs` now requires auth in production, and Swagger Try-It-Out is disabled in production.
- [x] **phpMyAdmin exposure policy**: removed phpMyAdmin Quadlet service and host port exposure from default deployment.
- [x] **CORS production validation**: enforce explicit trusted origins and startup checks (no wildcard; localhost blocked in production unless explicitly overridden).
- [x] **Payload constraints**: added route-level max length and numeric bounds across auth, household, module, task, inventory, equipment, maintenance, settings, planning, and alerts endpoints.

---

## B) Quality, Testing, and CI/CD

[↑ TOC](#table-of-contents)

### P0

- [x] **Create baseline API tests**: added auth token/scope tests, planning calculation tests, and critical CRUD coverage for tasks route create/update/progress validation.
- [x] **Create baseline frontend tests**: added utility tests (household/session helpers, timestamp/date behavior), middleware auth/path guards, and page-render smoke coverage for login/dashboard/tasks routes.

### P1

- [x] **Add CI pipeline**: GitHub Actions workflow added for pull requests/main push (lint, type-check, build, tests).
- [x] **Standardize lint/format config**: workspace lint/typecheck scripts are standardized, Mermaid markdown linting is wired in, and repository formatter policy/scripts are now defined via Prettier config + ignore + `format`/`format:check` scripts.

---

## C) Architecture and Code Health

[↑ TOC](#table-of-contents)

### P1

- [x] **Refactor large frontend pages**: `tasks`, `inventory`, and `equipment` pages are split into focused modules with extracted forms/rows plus dedicated data/action hooks.
- [x] **Deduplicate category management**: shared backend category-access helpers and unified frontend category management UI component implemented.
- [x] **Strengthen enum validation**: removed loose enum casts in routes and tightened scenario path params with explicit schema validation.

### P2

- [x] **Add transactions** for multi-step write flows (archive/reassign/audit).
- [x] **Clarify `task_dependencies` lifecycle**: implemented dependency APIs and completion-time enforcement in task progress routes.

---

## D) Documentation Accuracy

[↑ TOC](#table-of-contents)

### P0

- [x] **Fix runtime ports and service map** across docs (frontend/API/phpMyAdmin).
- [x] **Document actual auth model**: custom `AuthContext` + `localStorage` JWT bearer tokens; direct API calls from Vite SPA; no NextAuth, no BFF proxy.
- [x] **Align API contract doc with implemented routes** (`/modules/:slug`, alerts endpoints, category endpoints).

### P1

- [x] **Align alert model docs** with current schema (`upcoming|due|overdue`, read/resolved lifecycle).
- [x] **Align worker behavior docs** with currently implemented jobs.
- [x] **Fix quickstart command sequencing** for workspace-aware migration/seed commands.

---

## E) Deep-Dive Queue (for future sessions)

[↑ TOC](#table-of-contents)

- [x] **Deep dive #1: Authentication and session architecture** (documented in `docs/15-deep-dive-auth-session-architecture.md`)
- [x] **Deep dive #2: API authorization and household scoping** (documented in `docs/16-deep-dive-api-authorization-household-scoping.md`)
- [x] **Deep dive #3: Alert generation logic and escalation correctness** (documented in `docs/17-deep-dive-alert-generation-escalation.md`)
- [x] **Deep dive #4: Data model constraints, indexes, and FK strategy** (documented in `docs/18-deep-dive-data-model-indexes-fk-strategy.md`)
- [x] **Deep dive #5: Frontend maintainability refactor plan** (documented in `docs/19-deep-dive-frontend-maintainability-plan.md`)
- [x] **Deep dive #6: Deployment hardening with Podman/Quadlet** (documented in `docs/20-deep-dive-deployment-hardening-podman-quadlet.md`)

---

## F) Post Deep-Dive Implementation Queue

[↑ TOC](#table-of-contents)

### P1

- [x] **Add alert severity/escalation unit coverage** in worker (`computeAlertSeverity`, monotonic escalation checks).

### P2

- [x] **Add worker-level idempotency/escalation test coverage** for repeated candidate runs against fixture sequences.
- [x] **Add worker run metrics counters** (inserted/escalated/skipped/errors per category) to support operations visibility.
- [x] **Add deployment post-restart verification script** for service status and basic endpoint checks.
- [x] **Document recurring backup-restore drill cadence** with pass/fail criteria in operations docs.
- [x] **Document degraded-mode recovery runbook** for DB/API/worker/frontend restart sequencing.
- [x] **Split shared deploy env into service-scoped env files** (`scripts/split-env.sh` → `.env.db` / `.env.api` / `.env.worker` / `.env.frontend`; Quadlets load the matching file).

---

## Notes

[↑ TOC](#table-of-contents)

- This backlog intentionally separates discovery from implementation.
- Use this file as the single checkpoint before each deep-dive sprint.
- Update status markers during execution to keep continuity across sessions.

---

## G) Post-Review Session 2 Improvements

[↑ TOC](#table-of-contents)

Applied as a full codebase sweep on 2026-03-06. All 20 API tests continued passing after changes. Typecheck remained clean (0 errors).

### P1

- [x] **Structured JSON logger** (`api/src/lib/logger.ts`): thin `logger.info/warn/error` writing one JSON line per call to stdout/stderr; replaces all runtime `console.*` across API and worker.
- [x] **Replace `as any` with non-null assertion `!`** in `api/src/routes/tasks/index.ts` on `query.readinessLevel` and `query.scenario`; values are guaranteed valid by Elysia schema before the handler runs.
- [x] **`AlertCategory` union type** in `api/src/lib/alertJobs.ts`: matches the DB enum (`expiry | replacement | maintenance | low_stock | task_due | policy`), eliminating the `as any` cast in `upsertAlert`.
- [x] **Batched alert-policy DB queries** in `api/src/lib/alertJobs.ts`: replaced two separate `getUpcomingDays()` / `getGraceDays()` calls (4 round-trips/household) with a single `getAlertPolicyForHousehold()` helper using `inArray` for both keys in 2 parallel queries.
- [x] **Batched policy-engine DB queries** in `api/src/lib/policyEngine.ts`: removed `resolveKey()` (up to 12 sequential round-trips per planning call); replaced with `resolvePolicy()` using 3 parallel `findMany()` + `inArray` calls, resolving all 4 keys in-memory.
- [x] **`SELECT 1` DB health probe** in `api/src/index.ts`: `/health` now executes a live DB check and returns HTTP 503 on failure instead of always returning 200.
- [x] **Remove weak DB credential defaults** in `api/src/db/client.ts`: `user`, `password`, and `database` no longer fall back to the hardcoded string `"beprepared"`; the process will fail fast if env vars are unset.
- [x] **`setInterval` stale-entry cleanup** in `api/src/routes/auth/index.ts`: the `loginAttempts` Map is now swept every 5 minutes via `.unref()`'d interval to prevent unbounded memory growth.

---

## H) Production A+ hardening (2026-10-09)

[↑ TOC](#table-of-contents)

- [x] Alert active key includes category so expiry and replacement can both exist for one lot.
- [x] Worker heartbeat is skipped when alert jobs throw or record errors, and ticks do not overlap.
- [x] Household archive is admin-only. `activeProfileId` must belong to the household. Lots require an in-household item.
- [x] Password change requires the current password and bumps `credentialsVersion`, which invalidates older bearer tokens.
- [x] Startup rejects short and placeholder auth secrets outside test. Login rate limit keys on username and ignores `X-Forwarded-For` unless `TRUST_PROXY=true`.
- [x] Prod Quadlet `EnvironmentFile` is templated with `%%REPO_DIR%%` and substituted at install.
- [x] List routes for alerts, inventory, and the policy audit log cap at 500 rows (`DEFAULT_LIST_LIMIT`).
- [x] Reference seed is separate from the demo household. Re-running the demo seed does not reset the admin password or admin flag.
- [x] LAN exposure still needs an external TLS proxy. See `docs/11-operations-podman.md`.

---

## I) Production gap fixes (2026-10-09)

[↑ TOC](#table-of-contents)

- [x] Localhost production installs set `ALLOW_LOCALHOST_CORS_IN_PRODUCTION=true`. Pod ports bind to `127.0.0.1`.
- [x] `update.sh` builds images, stops API and worker, migrates, then restarts the pod.
- [x] `GET /live` is liveness (process only, no DB ping, so a DB outage does not restart the API). `GET /health` stays seeded-module readiness. Quadlet kills on `/live` only.
- [x] `uninstall.sh --yes` keeps images. `backup.sh` uses `--single-transaction` and rejects an empty file.
- [x] Prod images use `oven/bun:1.3.8-alpine`, matching CI.
- [x] Alert status filters and inventory lots are applied before the row cap. Audit log is newest-first.
- [x] Archiving an item archives its lots. Alert upserts refresh `dueAtUTC`. Grace fallback is 3 days.
- [x] Non-admins cannot use an archived household. The last admin cannot be demoted. Login no longer runs alert jobs.
- [x] Equipment archived loads cannot leave the list spinner up. Failed household loads clear the previous household. Every signed-in user can edit their profile.

---

## J) Close remaining production gaps (2026-10-09)

[↑ TOC](#table-of-contents)

- [x] Real body byte cap: POST/PUT/PATCH require a finite `Content-Length` ≤ 1 MB (rejects missing/chunked).
- [x] List caps + `X-Truncated` on equipment, task progress, maintenance, inventory expiring/lots, and related lists.
- [x] Last-admin demote/archive uses a transaction with a locked admin count.
- [x] Migration `0013`: active policy uniqueness, scenario-bound profile uniqueness, FKs, maintenance scan index.
- [x] Soft-delete mutations return 404 when no active row matched; alert reconcile resolves stale entities; `GET_LOCK` serializes `runAllJobs`.
- [x] Frontend generation/`key={householdId}` guards for settings, planning, dashboard, AlertBadge, CategoryManager; lot qty / callbackUrl / cookie sync polish.
- [x] Service-scoped env files, `restore.sh`, status `/live`+`/health`, MariaDB `11.4`, CI Containerfile builds, worker health `-mmin` from interval.

---

_Content licensed under CC BY-NC-SA 4.0._
