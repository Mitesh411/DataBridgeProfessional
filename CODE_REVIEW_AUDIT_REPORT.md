# DataBridge Professional — Code Review & Security Audit Report

| Item | Value |
|---|---|
| Audit date | 2026-12-24 |
| Repository state | `main` @ `ef799c1` plus uncommitted working-tree changes (`.env.example`, `AGENTS.md`, `README.md`, `package.json`, `ProductRoadmap.md`, and new `backend/migrate.ts`, `backend/migrate.test.ts`, `compose.mysql.yaml`, `db/`) |
| Audit type | Audit only: no application code, configuration, or lint settings were changed |
| Roadmap reference | `ProductRoadmap.md` (see note below) |
| Reviewer role | Senior Lead Developer / Software Architect / Security Reviewer |

> **Roadmap reference note.** The requested file `bugmagnet_ai_product_roadmap.md` does not exist in this repository. This audit uses the project roadmap `ProductRoadmap.md` instead. Its completed tasks (struck through) were removed from the working copy earlier in this session, so the completed-task list was taken from the committed version (`git show HEAD:ProductRoadmap.md`, section 11): **0.1, 0.3, 1.3, 1.4, 2.1, 2.2, 2.3**.

> **Secrets handling.** This report names files and line numbers where secret material appears but never reproduces the values.

---

## A. Executive Summary

| Dimension | Rating | Summary |
|---|---|---|
| **Overall project health** | **5 / 10** | The architecture is coherent, the code type-checks, and the 19 unit tests pass. However, several verified defects break core promises: preflight correctness, governance of verification policies, and same-origin deployment. |
| **Code quality** | Fair | Code is consistent, type-annotated, uses parameterized values, and validates identifiers. But TypeScript `strict` mode is off, there is no ESLint/formatter, the two main files are very large (`backend/api.ts` 1,440 lines, `src/App.tsx` 3,687 lines), the transfer engine is duplicated, and there is dead code. |
| **Security** | **Poor for any shared or networked use** | No authentication on any endpoint (documented as a known limitation). The dev server binds `0.0.0.0` and runs a Vite version with critical advisories. Caller-supplied host/port allows SSRF and internal port scanning. The verification policy can be bypassed by one unauthenticated call. `.env.example` (uncommitted) holds real-looking secrets. A direct dependency (`mysql2`) has a high-severity SQL injection advisory. |
| **Performance** | Fair for small data, poor at scale | The JSON job store rewrites the entire store (all jobs plus an unbounded audit log) on every committed batch. Verification runs full-table scans synchronously inside an HTTP request. Sampled-row comparison is N+1. |
| **Testing** | Weak | 19/19 tests pass, with 54.6% line coverage of the backend and shared modules measured via Node's coverage tool. The frontend has 0 tests. The job worker, job-control endpoints, full preflight run, and database-backed verification are effectively untested (`backend/api.ts` 37.5% line coverage). No integration or E2E tests and no CI. |
| **Production readiness** | **Not ready** | Blocked by missing authentication/authorization, no TLS for database connections, an unauthenticated SSRF-capable API, a single-process JSON store, and the verified defects BUG-01 through BUG-04. |

**Headline verified defects (reproduced during this audit):**

1. **BUG-01:** Preflight flags *every* conventional foreign-key mapping (child `customer_id` → parent `id`) as a **blocking** "source identity mismatch". The repository's own `db/migration-plan.json` yields 3 false blockers, so `npm run migrate` refuses to run it without `--allow-blocking`.
2. **BUG-02 / SEC-03:** One unauthenticated `POST /api/migration-jobs/:id/verify` with `{"verificationPolicy":{"mode":"advisory"}}` turns a **Failed, half-transferred** job into **Completed**. It also moves an **AwaitingApproval** job to Completed **without** the fingerprint approval.
3. **BUG-03:** The UI's own "Re-run verification" button sends the UI's local policy, which defaults to `advisory`, so normal operator use silently downgrades `block-completion`/`require-approval` jobs.
4. **BUG-04:** In the standalone single-origin deployment (`npm start` / Docker) with the documented default `CORS_ORIGINS=` (empty), the server rejects same-origin POST requests that carry an `Origin` header with **403**. Browsers send that header on POST requests, so the bundled UI cannot make API calls.

---

## B. Project Overview

### Technology stack

| Layer | Technology (installed version) |
|---|---|
| Frontend | React 19.0.0, Vite 6.2.0, Tailwind CSS 4.1.14, `motion` 12.23.24, `lucide-react` 0.546.0, TypeScript ~5.8.3 |
| Backend | Node.js (v24.20.0 on audit host; Dockerfile uses Node 22), Express 5, `mysql2` 3.20.0 installed (lockfile says 3.23.1), `pg` 8.x, `mssql` 12.x, `dotenv` |
| Persistence | Single JSON file `.databridge-data/state.json`; AES-256-GCM encrypted job configuration |
| Tooling | `tsx` test runner (Node built-in `node:test`), `tsc --noEmit` as "lint" |
| Deployment | Multi-stage `Dockerfile` (non-root, healthcheck), `compose.yaml` (binds `127.0.0.1:3001`), `compose.mysql.yaml` (two local MySQL 8.0 instances) |

### Architecture overview

```text
Browser SPA (src/App.tsx — wizard: connection → tables → mapping → transfer)
  └─ fetch /api/* (credentials in JSON body, every request)
      ├─ Vite dev/preview: testDbConnectionPlugin.ts → backend/api.ts (no Origin check)
      └─ Standalone: backend/server.ts (Express: CORS gate, health) → backend/api.ts
            ├─ discovery routes (MySQL / PostgreSQL / SQL Server, inline per engine)
            ├─ backend/preflight.ts (read-only checks, MySQL only)
            ├─ in-process queue + job worker (keyset batches, checkpoints)
            ├─ backend/verification.ts (post-transfer reconciliation)
            └─ migrationJobStore.ts (JSON store, audit log, AES-GCM)
CLI: backend/migrate.ts (preflight → transfer → verify, env-based credentials)
```

### Major modules

| Module | Lines | Responsibility |
|---|---|---|
| `backend/api.ts` | 1,440 | Request parsing, all routes, job queue and worker, per-engine discovery SQL |
| `backend/preflight.ts` | 752 | Schema/mapping/key/FK checks, blocker fingerprint |
| `backend/verification.ts` | 943 | Row counts, key coverage, FK orphans, checksums, sampling, policy evaluation |
| `backend/migrate.ts` | 376 | CLI/programmatic runner (new, uncommitted) |
| `backend/database.ts` | 165 | MySQL connection, identifier quoting, unused multi-engine helpers |
| `backend/server.ts` | 126 | Express app, CORS gate, health probes, SPA hosting |
| `migrationJobStore.ts` | 346 | Persistence, encryption, audit log, restart recovery |
| `src/App.tsx` | 3,687 | Entire UI: all steps, fetch helpers, polling, approval flows |
| `src/mappingIntelligence.ts` | 252 | Deterministic schema diff and mapping suggestions, opt-in learning (localStorage) |

---

## C. Roadmap Completion Verification

Status legend: **Verified Complete**, **Partially Implemented**, **Incorrectly Implemented**, **Not Implemented**, **Unable to Verify**.

| Roadmap Task | Implementation Status | Evidence | Issues Identified | Assessment |
|---|---|---|---|---|
| **0.1 Remove Unsafe and Unused Scaffolding** | Partially Implemented | No Gemini/`@google` packages in `package.json`. `ConnectionDetails`/`TableItem` not found anywhere in `src/` or `backend/`. Title set in `index.html`. `.env.example` exists. `DEADCODE.md` records the cleanup. | AI Studio leftovers remain: `vite.config.ts:23-25` (`DISABLE_HMR` comment with corrupted characters), `metadata.json` (`requestFramePermissions`). New dead code in `backend/database.ts:8-10,106-165` (CQ-03). The "environment secrets convention" is violated by the working-tree `.env.example`, which contains a real-looking encryption key and passwords (SEC-06). "Documentation matches implemented features" fails for `CORS_ORIGINS` (BUG-04). | The original removals were done, but the exit criteria "no misleading secret scaffolding" and "docs match features" are not currently met. |
| **0.3 Introduce a Production Backend** | Partially Implemented | `backend/server.ts` (Express, `/health/live`, `/health/ready`), `Dockerfile` (non-root, healthcheck), `compose.yaml`, `docs/openapi.yaml` covers all 18 routes. `backend/server.test.ts` passes. | Same-origin deployment broken by the CORS gate (BUG-04, verified). API, job worker and discovery are not split into modules: `api.ts` mixes them all (CQ-02). No security headers (SEC-09, verified). No graceful shutdown or drain of running jobs (ARCH-03). OpenAPI is written by hand, not generated from types. | A deployable server exists, but its default single-origin configuration cannot serve the bundled UI's API calls. |
| **1.3 Real Job Execution Model** | Partially Implemented | States in `migrationJobStore.ts:24-35`. Server-side worker `api.ts:190-529`. Keyset pagination `api.ts:186-244`. Encrypted checkpoint per batch `api.ts:292-303`. Pause/cancel/resume `api.ts:838-931`. Restart marks active jobs Failed with checkpoint preserved (`migrationJobStore.ts:166-183`). Store test passes. | "Retry/rerun idempotent" is not met: a crash between commit and checkpoint replays a batch (BUG-08). A job is stuck if the process dies in `Ready` state (BUG-12). The `Draft` state is never used. "Transfers survive backend restart" only via manual resume. The worker and control endpoints have no tests (TEST-01). | Core model works. Idempotency and recovery guarantees from the success criteria are not met. |
| **1.4 Observability and Audit** | Partially Implemented | Structured JSON logs (`migrationJobStore.ts:220-228`), durable audit events, `GET /api/metrics` (Prometheus text), `GET /api/audit-export`. | No alert hooks or OpenTelemetry integration. No row-level outcome logging. `*_total` "counters" are recomputed from current state and can go down (ARCH-04). Audit events have no actor identity (no auth). Audit log is unbounded with no retention (PERF-01). | Logs, metrics and export exist. Alerting/OTel and correct counter semantics are missing. |
| **2.1 Dry Runs and Preflight Checks** | Partially Implemented (contains an incorrect blocking check) | `backend/preflight.ts` checks missing tables/columns, types, nullability, defaults, required unmapped columns, unique conflicts (bounded), FK order and cycles, estimates. Server enforces fingerprint-bound approval on start (`api.ts:1390-1400`) and resume (`api.ts:900-916`). | **BUG-01 (verified):** the FK "source identity" rule raises false **blocking** findings for standard FK mappings, so operators must routinely "approve" blockers, which undermines the acceptance criterion. Case-sensitivity inconsistency (BUG-13). The full `inspectTransferPlan` run has no automated test (TEST-01). | Feature-complete on paper, but one rule makes valid plans fail preflight. |
| **2.2 Schema Diff and Mapping Intelligence** | Verified Complete (logic). UI not exercised in a browser. | `src/mappingIntelligence.ts`; 4 passing unit tests. Accept/reject per suggestion and in bulk (`App.tsx:1672-1720, 2042-2054`). Learning is opt-in (`mappingLearningEnabled`, `App.tsx:1667, 1717`) and scoped by engine/database/table (`mappingIntelligence.ts:25-43`). | Minor: the learning scope omits host, so two servers with the same database/table names share learned mappings. `approvedMappings` memo (`App.tsx:1550-1553`) does not refresh after saving. | Meets the stated requirements. |
| **2.3 Data Quality Verification** | Partially Implemented | `backend/verification.ts`: row counts, key coverage, FK orphans, SHA-256/XOR checksum, sampled rows (bounded 1–500), three policies, mismatch fingerprint. Approval endpoint `api.ts:709-748`. 5 passing unit tests for the pure evaluation logic. | **Policy bypass (SEC-03/BUG-02, verified)** and **UI-induced downgrade (BUG-03)**. "Failed" and "updated" row counts are hard-coded to 0 (BUG-10). Key coverage compares counts, not key sets (BUG-11). Checksum collision and false-positive modes (BUG-14). The database-backed path (`verifyMigrationJob`, sampling) is untested (TEST-01). | The governance requirement ("block completion or require approval") can be defeated, so the feature does not yet deliver its core promise. |

**Roadmap implementation accuracy:** 1 of 7 completed tasks verified complete (14%). 6 of 7 are partially implemented. None is entirely missing.

---

## D. Code Quality & Linting Findings

**Commands executed:** `npm run lint` (`tsc --noEmit`) → **exit 0, no errors**. `npm run build` → **exit 0**. No ESLint, Prettier, or other linter/formatter is configured, so only type-checking could be run.

| ID | Severity | Location | Description | Technical impact | Recommended solution |
|---|---|---|---|---|---|
| CQ-01 | Medium | `backend/migrate.ts:132-246` vs `backend/api.ts:186-317` | The keyset transfer loop (`tuplePredicate`, batch select, row filter, INSERT/INSERT IGNORE, accounting) is duplicated almost line for line. | Fixes (e.g., BUG-08 idempotency) must be made twice, and the copies will drift. The CLI already lacks checkpoints and pause. | Extract one `transferTable()` engine with optional checkpoint/pause callbacks, used by both the worker and the CLI. |
| CQ-02 | Medium | `backend/api.ts` (1,440 lines), `src/App.tsx` (3,687 lines) | `api.ts` mixes regex routing, body parsing, the job queue and worker, and three engines' discovery SQL inline. `App.tsx` holds every step component, 8 fetch helpers, and 6 copies of the connection-payload builder (`App.tsx:346-353, 375-383, 405-413, 458-465, 529-544, 583-598`). | High change risk. Hard to test (worker is not exported). Merge conflicts. | Split into `routes/`, `jobs/worker.ts`, `adapters/{mysql,postgres,sqlserver}.ts`, and `src/components/*` with one `toConnectionPayload()` helper. |
| CQ-03 | Low | `backend/database.ts:8-10, 20-43, 106-165` | `connectByEngine`, `withDatabaseConnection`, `closeDatabaseConnection`, `getEngine`, `DatabaseConnection` are not used by production code. `quoteIdent`/`defaultPort` are used only by `database.test.ts`. Meanwhile `api.ts` builds `pg.Client`/`sql.connect` inline 8 times. | Dead code gives false confidence (the test covers helpers that production never calls). | Route discovery through `withDatabaseConnection`, or delete the unused helpers. |
| CQ-04 | Low | `preflight.ts:173-222` & `verification.ts:519-565`; `App.tsx:491-516` | `readUniqueIndexes`/`readForeignKeys` are implemented twice with different ordering. `MigrationJobStatus` and the job-state union are re-declared in `App.tsx` instead of `src/types.ts` (contrary to AGENTS.md). | Type drift between API and UI. | Share metadata readers and move API response types to `src/types.ts`. |
| CQ-05 | Medium | `tsconfig.json` (no `"strict"`), `tsconfig.json:28-31` | TypeScript `strict` is **off** (no `strictNullChecks`/`noImplicitAny`). `**/*.test.ts` is **excluded** from `npm run lint`, so test files are never type-checked. No ESLint (no unused-import, floating-promise, or hooks-rules checks). | "Lint passes" is a weak signal. AGENTS.md's "no `any`" rule cannot be enforced. | Enable `strict` incrementally. Add ESLint (`@typescript-eslint`, `react-hooks`, `no-floating-promises`). Type-check tests with a separate tsconfig. |
| CQ-06 | Low | `vite.config.ts:23-25`, `vite.config.ts:18-22`, `metadata.json`, `package.json` (`clean`) | AI Studio leftovers and a corrupted-character comment ("modify�file"). Unused `@` alias. `clean` uses `rm -rf` (fails in Windows shells). | Misleading configuration; portability. | Remove the leftovers. Use `rimraf` or `node -e "fs.rmSync(...)"`. |
| CQ-07 | Low | `backend/api.ts:567-592` | `readJsonBody` casts any JSON value to `Record<string, unknown>`. A `null` body causes a `TypeError` whose internal message is returned as a 400. Arrays are accepted. | Inconsistent error contract. | Reject non-object JSON with a fixed 400 message. |
| CQ-08 | Low | `backend/api.ts:26-39` | `parseConnectionBody` does not bound `port` to 1–65535, silently defaults invalid ports via `Number(...) \|\|`, and does not trim `user`. | Confusing driver errors; violates "bound numeric inputs". | Validate port range and return 400 on invalid input. |
| CQ-09 | Informational | All backend files | Logging is ad-hoc `console.*(JSON.stringify(...))` repeated about 20 times, with no logger, levels config, or correlation/job IDs on request logs. | Harder centralized logging. | Introduce a small logger (e.g., pino) with request IDs and redaction. |

---

## E. Security Audit Findings

Evidence types: **Executed** = reproduced during this audit; **Code** = established by reading the source; **Advisory** = reported by `npm audit`; **Library** = depends on documented third-party behavior and was not reproduced.

| ID | Severity | Category (OWASP 2021) | Affected components | Evidence |
|---|---|---|---|---|
| SEC-01 | **Critical** | A05 Misconfiguration / A06 Vulnerable components | `package.json:7` (`vite --host=0.0.0.0`), `testDbConnectionPlugin.ts`, `vite@6.2.0` | Executed (`npm audit`) + Code |
| SEC-02 | High | A01 Broken access control / A07 Auth failures | All routes in `backend/api.ts:594-1438` | Code (also documented as a known limitation) |
| SEC-03 | High | A01 / A04 Insecure design | `backend/api.ts:750-823` | **Executed** (probe) |
| SEC-04 | High | A10 SSRF | `backend/api.ts:26-39, 938-1001, 1004-1323` | Code |
| SEC-05 | High | A06 Vulnerable components | `mysql2` (direct, runtime), `vite` (direct, dev), transitive packages | Advisory |
| SEC-06 | High | A02 / A05 Sensitive data exposure | `.env.example:4, 27, 28, 34, 35` (uncommitted) | Code |
| SEC-07 | Medium | A02 Cryptographic failures | `backend/database.ts:45-51, 128`; `backend/api.ts:948-950, 958-965, 1015-1017, 1040-1043, 1118-1121, 1157-1161, 1246-1249, 1274-1278` | Code |
| SEC-08 | Medium | A01 (CSRF) | `testDbConnectionPlugin.ts`, `backend/api.ts:567-592` | Code |
| SEC-09 | Medium | A05 Misconfiguration | `backend/server.ts:22-83` | **Executed** (probe) |
| SEC-10 | Medium | A04 Insecure design | `backend/api.ts:958, 1040, 1157, 1274`; `backend/database.ts:122` | Code + Library |
| SEC-11 | Low | A09 / information disclosure | `backend/api.ts:57-63, 998, 1088, 1226, 1319, 1355, 1430` | Code |
| SEC-12 | Low | A02 | `migrationJobStore.ts:101-126` | Code |
| SEC-13 | Low | Resource exhaustion | `backend/api.ts:567-592`; `backend/server.ts` | Code |
| SEC-14 | Informational | A04 | `preflight.ts:357-372`, `verification.ts:180-194`, `api.ts:717-726` | Code |
| SEC-15 | Low | Test hygiene / secret exposure | `backend/server.ts:8`, `backend/server.test.ts` | **Executed**: test output shows `injected env (15) from .env.local,.env` |

### Details

**SEC-01: Network-exposed dev server with critical Vite advisories and an unprotected API (Critical)**
- *Finding:* `npm run dev` binds to all interfaces (`--host=0.0.0.0`). Installed `vite@6.2.0` matches 18 advisories rated **critical** by `npm audit`, including "Network-exposed development server permits remote code execution" (GHSA-p4f5-76q4-ffq7), multiple `server.fs.deny` bypasses (one Windows-specific, GHSA-93m4-6634-74q7), arbitrary file read via the dev-server WebSocket (GHSA-p9ff-h696-f583), and cross-origin script execution through custom middleware (GHSA-9jrq-w75r-8gcw). The Vite adapter mounts the whole API **without** the Origin check that `server.ts` applies.
- *Impact:* Anyone on the same network (café, office, VPN) can reach the API and, per the advisories, potentially read files or execute code on the developer's machine. That machine holds `.env`, `.env.local`, and the job store encryption key. Any website the developer visits can also POST to `http://localhost:3000/api/*` (see SEC-08).
- *Remediation:* Upgrade `vite` to ≥ 6.4.6 (within the current `^6` range, per `npm outdated`). Change the dev script to bind `127.0.0.1` by default, with an explicit opt-in for LAN. Apply the same Origin/Content-Type gate in the Vite adapter.

**SEC-02: No authentication or authorization (High)**
- *Finding:* Every endpoint, including job creation (which writes to any database whose credentials the caller provides), cancel, resume, approve-verification, `GET /api/audit-export` and `GET /api/metrics`, is anonymous. Approval events have no actor.
- *Impact:* Anyone who can reach the port can run data-changing migrations, cancel or approve other users' jobs, and download the audit trail (hosts, database names, actions).
- *Remediation:* Roadmap 1.1: OIDC/SSO, role-based checks (Operator, Approver), actor identity on every audit event. Until then, bind to localhost only and put the service behind an authenticating reverse proxy.

**SEC-03: Verification policy can be overridden by the caller (High, verified)**
- *Finding:* `POST /api/migration-jobs/:id/verify` accepts `body.verificationPolicy` and **replaces** the job's stored policy (`api.ts:780-782, 809`). It also accepts jobs in `Failed` and `AwaitingApproval` states (`api.ts:750-754`). With `mode: "advisory"`, mismatches still produce `nextJobState = 'Completed'`.
- *Reproduction (executed with a stubbed MySQL driver and a throwaway data directory and key):* job A was `Failed` after table 1 of 2 with policy `block-completion`; job B was `AwaitingApproval` with policy `require-approval`. Posting `{"verificationPolicy":{"mode":"advisory"}}` returned **HTTP 200, `state: "Completed"`, `verification.status: "drift_detected"`, 2 mismatches** for **both** jobs. Neither job needed the mismatch fingerprint.
- *Impact:* The `block-completion`/`require-approval` controls in roadmap 2.3 can be defeated with one anonymous request (and by the UI itself, see BUG-03). The audit log records only `job_reverified`, not a policy override.
- *Remediation:* Make the stored policy immutable after job creation. Allow only *stricter* policy changes, or require an authorized, audited override. Never move a job from `Failed`-by-transfer or `AwaitingApproval` to `Completed` through `/verify`. Only re-verification of `Completed` jobs, or the fingerprint approval endpoint, should change state.

**SEC-04: Server-side request forgery and internal network scanning (High)**
- *Finding:* `test-db-connection`, `list-tables`, `table-schema`, `table-foreign-keys`, `preflight`, and `mapped-transfer` open outbound TCP connections to any caller-supplied `host:port`. There is no allow-list, no rate limit, and raw driver errors come back (`ECONNREFUSED` vs timeout vs handshake errors).
- *Impact:* An attacker who reaches the API (see SEC-01/02/08) can map internal hosts and ports from the server's network position, brute-force database credentials, and probe cloud metadata-adjacent services.
- *Remediation:* Add a configurable host/CIDR allow-list for database targets, per-client rate limiting, connection timeouts, and generic error messages. Longer term, use server-side credential references (roadmap 1.2) instead of free-form host input.

**SEC-05: Vulnerable dependencies (High)**
- *Finding (from `npm audit`, 11 vulnerable packages: 1 critical, 6 high, 2 moderate, 2 low):* direct runtime dependency **`mysql2`**: "SQL injection under the server's `NO_BACKSLASH_ESCAPES` SQL mode" (GHSA-f763-mv98-7rv9, affects ≤ 3.24.6). The app relies on `mysql2` client-side value escaping (`connection.query(sql, params)` everywhere), so a source or target server running with `NO_BACKSLASH_ESCAPES` is exposed. Also `vite` (critical, see SEC-01) and transitive `tar`, `postcss`, `browserslist`, `nanoid`, `source-map-js` (high), plus `semver` and `baseline-browser-mapping` (moderate) and `esbuild` and `@babel/core` (low). `npm audit` reports a fix available for all of them.
- *Remediation:* Upgrade `mysql2` to a patched release (> 3.24.6; `npm outdated` "wanted" is 3.27.0) and `vite` to ≥ 6.4.6, then run `npm audit fix`. Consider server-side prepared statements (`execute`) for value binding. Add `npm audit --audit-level=high` to CI.

**SEC-06: Secret material in `.env.example` (High)**
- *Finding:* The working-tree `.env.example` (modified, not yet committed) sets `DATABRIDGE_JOB_ENCRYPTION_KEY` to a concrete 64-hex-character value (line 4) and concrete passwords for `SOURCE_DB_PASSWORD`, `MYSQL_SOURCE_ROOT_PASSWORD`, `DEST_DB_PASSWORD`, `MYSQL_DEST_ROOT_PASSWORD` (lines 27, 28, 34, 35). `.gitignore` explicitly un-ignores this file (`!.env.example`), so the next `git add -A` would commit it. This contradicts AGENTS.md ("Passwords must be supplied via environment variables and never hardcoded") and the comment in the same file.
- *Impact:* Anyone who copies the template gets a **publicly known** encryption key, which decrypts every stored job credential in any store created with it. Weak shared database passwords would be reused.
- *Remediation:* Revert those values to empty placeholders before committing. If this key was ever used for a real store, rotate it and treat stored credentials as exposed. Add secret scanning (e.g., gitleaks) as a pre-commit and CI gate.

**SEC-07: Database connections without transport security (Medium)**
- MySQL connections set no `ssl` option (`database.ts:46-51`). SQL Server forces `encrypt: false, trustServerCertificate: true` in 5 places. PostgreSQL clients set no `ssl`. Credentials and row data travel in clear text across networks. *Remediation:* Make TLS the default, with CA verification configurable per connection (roadmap 1.2), and refuse `trustServerCertificate` outside development.

**SEC-08: Cross-origin request forgery against the dev API (Medium)**
- The Vite adapter applies no Origin check, and `readJsonBody` parses any body regardless of `Content-Type`. A web page can therefore send a "simple" `text/plain` POST (no CORS preflight) to `localhost:3000/api/*` to cancel or resume jobs, approve fingerprints read from earlier responses, or trigger SSRF. The standalone server's Origin gate blocks this in production mode. *Remediation:* Require `Content-Type: application/json` and apply the Origin allow-list in the shared middleware rather than only in `server.ts`.

**SEC-09: Missing HTTP security headers and rate limiting (Medium, verified)**
- A probe of `/health/live` on `createBackendApp()` returned **no** `Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Strict-Transport-Security`, or `Referrer-Policy`. No rate limiting exists anywhere. *Remediation:* Add `helmet` (or equivalent headers) with a strict CSP for the SPA, and per-IP or per-user rate limits on connection-opening routes.

**SEC-10: SQL Server global connection pool shared across requests (Medium, library-dependent)**
- `sql.connect(config)` in `mssql` returns a **process-global** pool. Concurrent SQL Server requests with different credentials can share one pool, so request B may run on request A's connection and database. One request's `pool.close()` also closes the pool under another in-flight request. *Remediation:* Use `new sql.ConnectionPool(config).connect()` per request (or a keyed pool) and close only that instance. Not reproduced: no SQL Server was available.

**SEC-11: Raw driver errors returned to clients (Low):** messages such as access-denied errors with user@host, DNS failures, and internal hostnames reach the caller unchanged. Map them to stable error codes and log details server-side with redaction.

**SEC-12: Encryption design gaps (Low):** AES-256-GCM with a random 96-bit IV is correct. However, ciphertexts are not bound to their job (no associated data), so stored blobs can be swapped between jobs. There is no key versioning or rotation path. *Remediation:* Use the job ID as AES-GCM associated data and add a key-ID prefix to support rotation.

**SEC-13: Request resource controls (Low):** after the 1 MB limit is exceeded, the request is not destroyed, so the client can keep streaming. There are no server request timeouts and no connect timeouts beyond driver defaults. *Remediation:* Call `req.destroy()` on overflow. Set `server.requestTimeout` and `headersTimeout` and driver `connectTimeout`.

**SEC-14: "Approval" is not authorization (Informational):** blocker and mismatch fingerprints are issued by the server and simply echoed back by the client. Without identity, "explicit approval" proves only that the client read the response. This is acceptable as an integrity check but should not be described as an approval control until SEC-02 is fixed. Preflight is "read-only" because its statements are SELECTs. It is not database-enforced (no `START TRANSACTION READ ONLY` or read-only account).

**SEC-15: Tests load real environment files (Low):** `server.ts:8` runs `dotenv.config({path: ['.env.local', '.env']})` at import time. The test run printed `injected env (15) from .env.local,.env`, so developer secrets enter the test process and test results depend on local files. *Remediation:* Load dotenv only in the CLI entry point, or skip it when `NODE_ENV=test`.

**Positive security observations:** values are parameterized throughout. Identifiers are checked against `^[a-zA-Z_][a-zA-Z0-9_]*$` before being backtick-quoted (`database.ts:6-18`). Job configurations and checkpoint keys are encrypted at rest, and the store file is written with mode `0600`. `publicJob` strips the configuration and raw checkpoint keys (verified by test). Credentials are not written to logs or browser storage (only the job ID is stored in `localStorage`). The container runs as non-root. Both compose files bind to `127.0.0.1`. React escapes all rendered metadata, and no `dangerouslySetInnerHTML` was found.

---

## F. Performance & Scalability Findings

| ID | Severity | Location | Finding | Recommendation |
|---|---|---|---|---|
| PERF-01 | High | `migrationJobStore.ts:198-206, 291-308`; `api.ts:292-303` | Every committed batch calls `updateJob`, which serializes and rewrites **the entire store**: all historical jobs including verification reports, plus the **unbounded** audit array. Each `getJob` (called before every batch, `api.ts:235`) also waits for the write queue and `structuredClone`s the job. Write cost grows with total history, so long-lived installations slow down on every batch. | Move to SQLite or PostgreSQL (roadmap item for multi-instance), or at least append-only audit (JSON Lines) and per-job files. Keep the pause/cancel flags in memory. Add audit retention. |
| PERF-02 | Medium | `src/App.tsx:605` | The UI hard-codes `batchSize: 500`; the 1–2000 server bound is not exposed to operators. | Expose batch size in the UI with server-side bounds. |
| PERF-03 | Medium | `api.ts:224, 342-346`; `verification.ts:763-892`; `api.ts:786-823` | `COUNT(*)` runs on every source table at validation **and again** per table. Verification runs `COUNT(*)`, `COUNT(DISTINCT …)`, FK anti-joins, and `SHA2` over every row of source and target, **synchronously inside the HTTP request** for `/verify`, with no timeout or throttling, against what is often a production source. | Run verification as a background job phase (reusing the queue). Make full-table checks opt-in or sampled for large tables. Use metadata row estimates where exactness is not required. |
| PERF-04 | Medium | `verification.ts:689-694` | Sampled-row comparison issues **one query per sampled row** (N+1, up to 500 round trips). | Fetch target rows in one `WHERE (pk…) IN (…)` query per chunk. |
| PERF-05 | Low | `preflight.ts:273-296` | Unique-conflict scanning uses `DISTINCT … ORDER BY … LIMIT/OFFSET`, up to 25 pages per unique index, sequentially per job. OFFSET pagination cost grows quadratically. | Keyset-paginate the DISTINCT scan, or compare via a temporary table or hashed key set. |
| PERF-06 | Low | `api.ts` discovery routes; `App.tsx:1071-1096` | A new TCP connection per discovery request; no pooling. The table list refetches whenever `sourceA`/`destB` object identity changes. | Add short-lived pools per connection fingerprint, debounce, and cache metadata per step. |
| PERF-07 | Low | `api.ts:531-565` | A single in-process serial queue: one long migration blocks all others, with no concurrency limits or priorities. | Use a job queue with bounded concurrency (also needed for ARCH-01). |
| PERF-08 | Informational | `npm run build` output | A single JS chunk of 430.44 kB (126.73 kB gzip). Acceptable, but `App.tsx` is not code-split. | Lazy-load the step components after the CQ-02 split. |
| PERF-09 | Informational | `api.ts:186-188` | Composite primary keys use a row-constructor predicate `(a,b) > (?,?)`. Older MySQL/MariaDB versions may not use the index range efficiently. | Benchmark on target versions, or expand to `a > ? OR (a = ? AND b > ?)`. |

---

## G. Bug & Functional Defect Report

| ID | Severity | Location | Evidence |
|---|---|---|---|
| BUG-01 | High | `backend/preflight.ts:634-649` | **Executed** |
| BUG-02 | High | `backend/api.ts:750-823` | **Executed** (same root cause as SEC-03) |
| BUG-03 | High | `src/App.tsx:2437-2445, 2659-2679, 3432` | Code |
| BUG-04 | High | `backend/server.ts:26-31`; `docs/operations.md:26, 50` | **Executed** (server side) |
| BUG-05 | Medium | `backend/api.ts:1137` | Code |
| BUG-06 | Medium | `backend/api.ts:1172-1180` | Code |
| BUG-07 | Medium | `backend/api.ts:1046-1055` | Code |
| BUG-08 | Medium | `backend/api.ts:273-303` | Code (known risk, listed in the roadmap risk table) |
| BUG-09 | Medium | `src/App.tsx:340-424, 1071-1096` | Code |
| BUG-10 | Medium | `backend/api.ts:313-314`; `backend/migrate.ts:242-243` | Code |
| BUG-11 | Medium | `backend/verification.ts:807-831` | Code |
| BUG-12 | Low | `migrationJobStore.ts:169`; `api.ts:347-353, 862, 877` | Code |
| BUG-13 | Low | `database.ts:99`; `preflight.ts:144, 154`; `api.ts:974, 1072` vs `1304` | Code |
| BUG-14 | Low | `verification.ts:567-586, 843-849` | Code |
| BUG-15 | Low | `src/App.tsx:176-188, 283` | Code |
| BUG-16 | Low | `verification.ts:626, 784` | Code |
| BUG-17 | Low | `backend/api.ts:1027, 1138, 1252-1267` | Code |

**BUG-01: Preflight raises false blocking "Foreign-key source identity does not match" findings**
- *Scenario (executed):* I ran the real `inspectTransferPlan` against a stubbed MySQL driver that returns the schemas from `db/source/init.sql` and `db/destination/init.sql`, using `db/migration-plan.json`.
- *Expected:* 0 blockers. The plan maps `target_orders.customer_id ← customer_id` and `target_customers.id ← id`, which is the standard identity-preserving mapping.
- *Actual:* `summary.blocking = 3`:
  - `target_orders.customer_id` ↔ `target_customers.id`
  - `target_order_items.order_id` ↔ `target_orders.id`
  - `target_order_items.product_id` ↔ `target_products.id`
- *Cause:* the rule compares the child's source column **name** (`customer_id`) with the parent's source column name (`id`). These almost never match, because an FK column and the referenced PK column have different names.
- *Impact:* `npm run migrate` exits with an error on the shipped sample plan unless `--allow-blocking` is passed. In the UI, operators must approve "blockers" for almost every relational plan, which trains them to rubber-stamp real blockers.
- *Fix:* Derive the parent's identity source from the *source* schema's FK metadata. Check that the child's source FK column references the source table/column that maps to the parent's target key. Downgrade to a warning when that cannot be determined.

**BUG-02: `/verify` completes failed or unapproved jobs**
- See SEC-03 for the reproduction.
- *Expected:* a job that failed mid-transfer stays `Failed` (resume required), and `AwaitingApproval` requires the fingerprint.
- *Actual:* both became `Completed` (HTTP 200).
- *Impact:* job history and metrics report a successful migration while one table was never transferred.

**BUG-03: The UI downgrades verification policy on re-run**
- *Scenario:* start a job with policy `block-completion`. Reload the page (local policy state resets to `mode: 'advisory'`, `App.tsx:2439`), or leave the selector on advisory. Click "Re-run verification".
- *Expected:* the job's configured policy is used.
- *Actual:* `postVerifyJob(jobId, {...verificationPolicy, enabled: true})` (`App.tsx:2664`) sends the UI state, and the server persists it (`api.ts:809`). Drift then completes the job.
- *Fix:* send no policy on re-verify (server falls back to `job.verificationPolicy`), and fix SEC-03 server-side.

**BUG-04: Standalone single-origin deployment rejects same-origin API calls**
- *Scenario (executed):* `createBackendApp()` with `CORS_ORIGINS=''` (the documented default for a shared origin); POST `/api/test-db-connection` with `Origin` equal to the server's own origin.
- *Expected:* request processed.
- *Actual:* **403** `{"ok":false,"message":"Origin is not allowed."}`. The same request without an `Origin` header reaches the handler (400 validation).
- *Why it matters:* per the Fetch standard, browsers attach `Origin` to POST requests, including same-origin ones, so the bundled SPA served by `npm start` or Docker cannot call the API unless the deployment lists its own origin. The docs say `CORS_ORIGINS` is only for a *separate* frontend (`docs/operations.md:26, 50`). Not exercised in a real browser during this audit.
- *Fix:* treat the request's own origin (derived from `Host` and the protocol, or a configured `PUBLIC_ORIGIN`) as allowed. Add a regression test.

**BUG-05: PostgreSQL schema marks every column as primary key.** The join `LEFT JOIN pg_index i ON i.indrelid = a.attrelid AND i.indisprimary` lacks `AND a.attnum = ANY(i.indkey)`. Every column of a table with a PK gets `columnKey = 'PRI'`, which affects mapping suggestions and key display. Not executed (no PostgreSQL available).

**BUG-06: SQL Server schema returns duplicate columns.** `LEFT JOIN sys.index_columns pkic` matches every index containing the column, not just the PK, so a column in N indexes appears N times. There is also no schema filter, so same-named tables in different schemas are merged. `max_length` is in bytes, so `nvarchar(50)` shows as `(100)`.

**BUG-07: SQL Server row counts are inflated.** `SUM(p.rows)` across all indexes counts each row once per index. Filter on `i.index_id IN (0,1)` for row counts.

**BUG-08: Batch replay after a crash.** The destination `COMMIT` (`api.ts:279`) and checkpoint persistence (`api.ts:292`) are separate. A crash in between replays the batch on resume. In `error` mode that fails with a duplicate key; in `ignore` mode the skipped counts are wrong. The roadmap acknowledges this risk. *Fix:* store the checkpoint in a target-side table within the same transaction, or reconcile the last key range on resume.

**BUG-09: The table step can hang on network errors.** `fetchMysqlTableList`, `fetchMysqlTableSchema` and `fetchMysqlForeignKeys` have no `try/catch`. When `fetch` rejects (API down, CORS 403 failure, offline), `Promise.all` rejects inside the effect at `App.tsx:1077`. The result is an unhandled promise rejection, `isLoading` stays `true`, and no error message is shown.

**BUG-10: "Failed" and "updated" row accounting is fabricated.** `failedRows: 0` and `updatedRows: 0` are hard-coded. A failing batch aborts the whole job instead of being counted. Roadmap 2.3 claims reconciliation of "inserted, skipped, failed, and updated rows". *Fix:* implement real accounting, or remove the fields from the report and docs.

**BUG-11: Key coverage compares counts, not keys.** `missingKeyCount = max(0, sourceDistinct − targetDistinct)`, with coverage capped at 100%. Pre-existing target rows can hide missing migrated keys entirely (e.g., 10 source keys, 10 different target keys gives "100% matched"). *Fix:* compare key sets, using hashed key aggregates or a chunked anti-join.

**BUG-12: Job stuck in `Ready`.** Restart recovery converts only `Running`, `Queued`, `Validating` and `Verifying` jobs. A crash between `job_validated` and `job_running` leaves the job `Ready` forever: resume needs `Failed`/`Paused` and cancel does not accept `Ready`.

**BUG-13: Case-sensitivity inconsistency.** The connection test and table listing match the schema with `LOWER(...)`, but PK lookup, preflight profiles and FK discovery use exact `TABLE_SCHEMA = ?`. A database name entered in a different case passes the connection test, then preflight reports tables "missing" or with "no primary key".

**BUG-14: Checksum reliability.**
- XOR aggregation cancels out pairs of identical row hashes, so duplicates are invisible.
- `CONCAT_WS('|', …)` is ambiguous when values contain `|`.
- `CAST(… AS CHAR)` gives different text for compatible types (decimal scale, datetime precision, collation), so false mismatches can appear.
- Composite FKs are orphan-checked one column at a time.

*Fix:* use a length-prefixed encoding, add a row count into the hash, normalize per type family, and check composite FKs as tuples.

**BUG-15: UI layout and navigation.**
- The fixed footer width `w-[calc(100%-16rem)]` assumes an expanded sidebar, so it misaligns when the sidebar is collapsed (`w-20`).
- Sidebar step buttons allow jumping straight to Mapping or Transfer without a connection or selections (`App.tsx:176-188`), bypassing the guard on the Next button.

**BUG-16: Sampling skipped because of case.** Sampling and key coverage look up `job.columnBindings[targetPk]` by exact case, while preflight matching is case-insensitive. A mapping keyed `ID` against a PK named `id` skips sampling with a misleading note.

**BUG-17: PostgreSQL/SQL Server discovery scope.**
- PostgreSQL is hard-coded to the `public` schema.
- The PostgreSQL FK query via `constraint_column_usage` produces a cross product for composite FKs.
- SQL Server ignores schemas.

Multi-schema databases are therefore misreported.

---

## H. Testing & Coverage Assessment

### Commands executed

| Command | Result |
|---|---|
| `npm run lint` | Exit 0; no type errors (test files excluded by tsconfig) |
| `npm test` | Exit 0; **19 tests, 19 pass, 0 fail**, about 10.5 s |
| `npm run build` | Exit 0; frontend bundle and server compile succeeded |
| `npx tsx --test --experimental-test-coverage …` (same 7 test files, test files excluded from coverage) | Exit 0; coverage below |
| `npm audit --json` | Exit 1; 11 vulnerabilities (1 critical, 6 high, 2 moderate, 2 low) |
| `npm ls` / `npm outdated` | `mysql2@3.20.0 invalid: "^3.23.1"` (node_modules out of sync with the lockfile) |
| Probe scripts (scratchpad, not added to repo) | BUG-01, BUG-02/SEC-03, BUG-04, SEC-09 reproduced as described |

### Line coverage (Node built-in coverage; `src/App.tsx` is not imported by any test, so it has 0%)

| File | Line % | Branch % | Funcs % |
|---|---|---|---|
| `backend/api.ts` | 37.50 | 44.00 | 26.53 |
| `backend/database.ts` | 53.94 | 80.00 | 58.33 |
| `backend/migrate.ts` | 78.19 | 64.38 | 85.00 |
| `backend/preflight.ts` | 40.69 | 82.50 | 54.55 |
| `backend/server.ts` | 61.90 | 73.68 | 54.55 |
| `backend/verification.ts` | 61.72 | 78.95 | 69.57 |
| `migrationJobStore.ts` | 90.46 | 64.29 | 73.53 |
| `src/mappingIntelligence.ts` | 80.16 | 81.08 | 78.95 |
| **All covered files** | **54.64** | **69.63** | **58.42** |

### Coverage by type

| Type | Status |
|---|---|
| Unit | Present for pure helpers (type compatibility, cycles, fingerprints, policy parsing, evaluation, mapping intelligence, store encryption/redaction, plan parsing) |
| API | Partial: only health, CORS, invalid/unsupported preflight (`server.test.ts`). No tests for discovery, mapped-transfer, job control, verify/approve, metrics, audit export. |
| Integration (real database) | **None.** `compose.mysql.yaml` exists but no test uses it. |
| End-to-end / browser | **None** |
| Frontend component | **None** (3,687-line `App.tsx` untested) |
| Auth | Not applicable (no auth exists) |
| CI enforcement | **None.** No workflow files; `dependabot.yml` is invalid (DEP-01). |

### Testing findings

| ID | Severity | Finding |
|---|---|---|
| TEST-01 | High | The critical paths are untested: `executeMigrationJob`/`runSingleTransferJob` (checkpoint, pause/cancel at batch boundaries, failure persistence), resume preflight gate, `/verify` and `/approve-verification` state machine, full `inspectTransferPlan` and `hasUniqueConflict`, `verifyMigrationJob` database path and sampling, PostgreSQL/SQL Server discovery SQL. BUG-01, BUG-02, BUG-04, BUG-05, BUG-06 and BUG-07 would each have been caught by one targeted test. |
| TEST-02 | Low | No coverage tooling or threshold in `package.json`. Test files are excluded from type-checking (CQ-05). `server.test.ts` loads real `.env` files (SEC-15). |

### Missing test scenarios (prioritized)

1. Job state machine: start → pause → resume; cancel while Running, Queued, AwaitingApproval; restart recovery from each active state, including `Ready`.
2. `/verify` must not move `Failed` or `AwaitingApproval` jobs to `Completed`; the stored policy cannot be downgraded.
3. Preflight on `db/migration-plan.json` against `compose.mysql.yaml` reports **0 blockers**.
4. Same-origin POST with an `Origin` header succeeds when `CORS_ORIGINS` is empty.
5. Duplicate handling: `onDuplicate=error` reports a duplicate-key failure with the checkpoint preserved; `ignore` reports correct skipped counts.
6. Crash between commit and checkpoint (fault injection), then resume without duplicates.
7. Malformed payloads: `null` body, array body, oversized body, invalid port, invalid identifiers (`a-b`, backtick, unicode).
8. PostgreSQL/SQL Server discovery against containers: composite PKs and FKs, multi-schema, columns in multiple indexes.
9. Frontend: connection test error rendering, table step offline handling (BUG-09), preflight approval gating, verification re-run.

---

## I. Architecture & Maintainability Review

| ID | Severity | Weakness | Recommendation |
|---|---|---|---|
| ARCH-01 | Medium | **Single-process state.** The JSON store (`migrationJobStore.ts`), the in-memory queue and `activeJobs` (`api.ts:319, 531-565`) assume exactly one process. The Vite dev server and `npm run dev:backend` pointed at the same `.databridge-data` will overwrite each other's writes (no file lock). Horizontal scaling is impossible. | Use a transactional store (SQLite for single node, PostgreSQL for multi-node) with a lease-based job claim. Add a file lock in the interim. |
| ARCH-02 | Medium | **No database adapter abstraction.** Engine support is `if/else` blocks inside route handlers (8 inline `pg`/`mssql` connections). The worker, preflight and verification are typed to `mysql.Connection`. Adding PostgreSQL/SQL Server transfer (roadmap 4.1) would mean duplicating each subsystem. | Define an `EngineAdapter` interface (connect, listTables, describe, foreignKeys, uniqueIndexes, keysetSelect, bulkInsert, checksum) and implement it per engine. Routes and engines then depend only on the interface. |
| ARCH-03 | Low | **No graceful shutdown.** `server.close()` (`server.ts:103-110`) neither stops the worker nor waits for the current batch. Running jobs are marked `Failed` on the next boot. | On SIGTERM, set pause on active jobs, wait for the batch boundary (bounded), then exit. |
| ARCH-04 | Low | **Metric semantics.** `databridge_migration_job_failures_total`, `…_rows_total` and `…_duration_seconds_total` are declared `counter` but computed from current store state, so they decrease when a failed job is resumed or the store is pruned. All metrics are recomputed from the whole store on each scrape. | Use real monotonic counters incremented on events. Keep gauges for state counts. |
| (cross-ref) | — | Monolithic files (CQ-02), duplicated engine (CQ-01), weak typing gates (CQ-05) | See section D. |

**Strengths to preserve:**
- One API implementation shared by Vite and Express.
- Clear separation of preflight and verification engines with pure, testable evaluation functions.
- Fingerprint-bound approvals as an integrity primitive.
- Encrypted job configuration.
- Keyset pagination with batch-boundary controls.
- A thorough OpenAPI contract covering all 18 routes.

---

## J. Dependency & Configuration Review

| ID | Severity | Item | Finding | Recommendation |
|---|---|---|---|---|
| (SEC-05) | High | `mysql2` (runtime) | High advisory (≤ 3.24.6). Installed 3.20.0 differs from the lockfile's 3.23.1. | Upgrade (wanted 3.27.0), then `npm ci`. |
| (SEC-01/05) | Critical | `vite` 6.2.0 (dev) | Critical advisories; fix within `^6` (6.4.6). | Upgrade. |
| (SEC-05) | High/Mod/Low | Transitive: `tar`, `postcss`, `browserslist`, `nanoid`, `source-map-js`, `semver`, `baseline-browser-mapping`, `esbuild`, `@babel/core` | Mostly in the build-tool chain; `fixAvailable: true` for all. | `npm audit fix`; re-audit. |
| DEP-01 | Medium | `.github/dependabot.yml` | `package-ecosystem: ""`. The configuration is invalid, so Dependabot version updates do not run. | Set `package-ecosystem: "npm"`; add `docker` and `github-actions` ecosystems. |
| DEP-02 | Medium | CI | No workflow runs lint, test, build, audit or secret scanning on pushes or PRs. | Add a GitHub Actions workflow running `npm ci`, `lint`, `test`, `build`, `npm audit --audit-level=high`, gitleaks. |
| DEP-03 | Low | `node_modules` vs `package-lock.json` | `npm ls` reports `mysql2@3.20.0 invalid` (`ELSPROBLEMS`). Local results may differ from CI and Docker (`npm ci`). | Run `npm ci` locally. |
| DEP-04 | Low | `compose.mysql.yaml` healthcheck | `mysqladmin … -p"$MYSQL_ROOT_PASSWORD"` puts the root password on the command line inside the container (visible in the process list). | Use a `--defaults-extra-file` or `MYSQL_PWD` in the healthcheck environment. |
| DEP-05 | Informational | `package.json` | No `engines` field (docs say Node 18+; Dockerfile uses 22; Express 5 needs ≥ 18). React, `motion` and `lucide` sit in `devDependencies` (fine because the SPA is pre-built, but unusual). `version: 0.0.0`. | Add `"engines": {"node": ">=18"}`; adopt semver (roadmap 0.7). |
| (SEC-06) | High | `.env.example` | Concrete key and passwords (uncommitted). | Blank the values; rotate if used. |
| (CQ-05) | Medium | `tsconfig.json` | `strict` off; tests excluded from type-check. | Enable `strict` gradually. |
| (CQ-06) | Low | `vite.config.ts`, `metadata.json` | AI Studio leftovers, corrupted comment, unused alias. | Clean up. |

**Configuration positives:** `.gitignore`/`.dockerignore` exclude `.env*`, the data directory and build output. The server validates `PORT` and each `CORS_ORIGINS` entry at startup. `compose.yaml` requires the encryption key via `:?`. Database containers bind to loopback only.

---

## K. Production Readiness Checklist

| Area | Item | Status |
|---|---|---|
| Security | Authentication (OIDC/SSO) on all endpoints | ❌ |
| Security | Role-based authorization; actor on audit events | ❌ |
| Security | Verification/preflight governance cannot be bypassed by the caller | ❌ (SEC-03) |
| Security | Database TLS enforced with certificate verification | ❌ (SEC-07) |
| Security | SSRF controls (target allow-list, rate limits) | ❌ (SEC-04) |
| Security | Security headers / CSP | ❌ (SEC-09) |
| Security | No high/critical dependency advisories | ❌ (SEC-05) |
| Security | No secrets in tracked templates; secret scanning | ❌ (SEC-06) |
| Security | Parameterized SQL and identifier validation | ✅ |
| Security | Credentials encrypted at rest; not logged or returned | ✅ (key handling needs AAD/rotation, SEC-12) |
| Reliability | Exactly-once batch commit / crash-safe resume | ❌ (BUG-08) |
| Reliability | Restart recovery covers all intermediate states | ⚠️ (BUG-12) |
| Reliability | Graceful shutdown at batch boundary | ❌ (ARCH-03) |
| Reliability | Multi-instance-safe persistence | ❌ (ARCH-01) |
| Correctness | Preflight free of false blockers on standard schemas | ❌ (BUG-01) |
| Correctness | Accurate verification (key sets, failed/updated rows, checksum) | ⚠️ (BUG-10/11/14) |
| Performance | Store write cost independent of history size | ❌ (PERF-01) |
| Performance | Verification off the request path, bounded load on source | ❌ (PERF-03) |
| Testing | Integration tests against real databases | ❌ |
| Testing | API state-machine tests | ❌ |
| Testing | Frontend / E2E tests | ❌ |
| Testing | Unit tests pass | ✅ (19/19) |
| Deployment | Standalone server, container, healthchecks | ✅ |
| Deployment | Same-origin deployment works with defaults | ❌ (BUG-04) |
| Deployment | CI pipeline with quality gates | ❌ (DEP-02) |
| Monitoring | Structured logs | ✅ |
| Monitoring | Prometheus metrics with correct semantics | ⚠️ (ARCH-04) |
| Monitoring | Alerting / OpenTelemetry | ❌ |
| Monitoring | Audit retention policy | ❌ |

---

## L. Prioritized Remediation Roadmap

### P0: Critical, fix immediately

| # | Recommendation | Findings | Complexity | Affected modules |
|---|---|---|---|---|
| 1 | Blank the secret values in `.env.example` before committing; rotate the key if it was ever used; add secret scanning | SEC-06 | Low | `.env.example`, CI |
| 2 | Upgrade `vite` (≥ 6.4.6) and `mysql2` (patched > 3.24.6), run `npm audit fix`, then `npm ci` | SEC-01, SEC-05, DEP-03 | Low | `package.json`, `package-lock.json` |
| 3 | Bind the dev server to `127.0.0.1` by default; apply the Origin and `Content-Type: application/json` gate in the shared middleware | SEC-01, SEC-08 | Low | `package.json`, `backend/api.ts`, `testDbConnectionPlugin.ts` |
| 4 | Lock the verification policy at job creation; forbid `/verify` from completing `Failed`/`AwaitingApproval` jobs; stop the UI sending a policy on re-run; audit any override | SEC-03, BUG-02, BUG-03 | Medium | `backend/api.ts`, `src/App.tsx`, `docs/openapi.yaml` |
| 5 | Fix the FK source-identity rule (use source FK metadata; downgrade to warning when unknown) | BUG-01 | Medium | `backend/preflight.ts` |

### P1: High, fix before production release

| # | Recommendation | Findings | Complexity | Affected modules |
|---|---|---|---|---|
| 6 | Authentication (OIDC) and RBAC on every route; actor identity on audit events | SEC-02, SEC-14 | High | `backend/server.ts`, `backend/api.ts`, store, UI |
| 7 | Allow same-origin requests by default; add regression test; correct docs | BUG-04 | Low | `backend/server.ts`, `docs/operations.md` |
| 8 | Database target allow-list, rate limiting, timeouts, generic error messages | SEC-04, SEC-11, SEC-13 | Medium | `backend/api.ts`, `backend/database.ts` |
| 9 | TLS by default for MySQL/PostgreSQL/SQL Server with CA verification | SEC-07 | Medium | `backend/database.ts`, `backend/api.ts` |
| 10 | Security headers (helmet, CSP) | SEC-09 | Low | `backend/server.ts` |
| 11 | Replace the JSON store (SQLite/PostgreSQL) or at minimum use append-only audit and per-job files; audit retention | PERF-01, ARCH-01 | High | `migrationJobStore.ts` |
| 12 | Exactly-once batch checkpointing; recover `Ready` state | BUG-08, BUG-12 | Medium | `backend/api.ts`, `migrationJobStore.ts` |
| 13 | Integration test suite on `compose.mysql.yaml`; API state-machine tests; CI workflow; valid Dependabot | TEST-01, DEP-01, DEP-02 | Medium | `backend/*.test.ts`, `.github/` |
| 14 | Use per-request `mssql` pools | SEC-10 | Low | `backend/api.ts`, `backend/database.ts` |

### P2: Medium, next development cycle

| # | Recommendation | Findings | Complexity | Affected modules |
|---|---|---|---|---|
| 15 | Fix PostgreSQL PK flag, SQL Server duplicate columns and row counts, schema scoping | BUG-05, BUG-06, BUG-07, BUG-17 | Low–Medium | `backend/api.ts` |
| 16 | Real failed/updated accounting; key-set coverage; robust checksum encoding | BUG-10, BUG-11, BUG-14, BUG-16 | Medium | `backend/verification.ts`, worker |
| 17 | Move verification to a background job phase; batch sampled-row lookups; avoid duplicate `COUNT(*)` | PERF-03, PERF-04 | Medium | `backend/verification.ts`, `backend/api.ts` |
| 18 | Extract a shared transfer engine; split `api.ts` and `App.tsx`; add an engine adapter interface | CQ-01, CQ-02, ARCH-02 | High | backend, `src/` |
| 19 | Enable TS `strict`, add ESLint, type-check tests | CQ-05, TEST-02 | Medium | `tsconfig*.json`, `package.json` |
| 20 | Frontend error handling for discovery fetches; guard sidebar navigation | BUG-09, BUG-15 | Low | `src/App.tsx` |
| 21 | Consistent schema case handling | BUG-13 | Low | `database.ts`, `preflight.ts`, `api.ts` |
| 22 | Expose batch size in the UI | PERF-02 | Low | `src/App.tsx` |

### P3: Low, long-term improvements

| # | Recommendation | Findings | Complexity | Affected modules |
|---|---|---|---|---|
| 23 | Remove dead helpers and leftover scaffolding; deduplicate metadata readers and API types | CQ-03, CQ-04, CQ-06 | Low | `database.ts`, `vite.config.ts`, `metadata.json`, `src/types.ts` |
| 24 | Stricter body and port validation | CQ-07, CQ-08 | Low | `backend/api.ts` |
| 25 | AES-GCM associated data and key rotation | SEC-12 | Medium | `migrationJobStore.ts` |
| 26 | Correct Prometheus counter semantics; OpenTelemetry; graceful shutdown | ARCH-03, ARCH-04 | Medium | `backend/server.ts`, `backend/api.ts` |
| 27 | Keyset-paginate unique-conflict scans; connection pooling; queue concurrency | PERF-05, PERF-06, PERF-07, PERF-09 | Medium | `preflight.ts`, `api.ts` |
| 28 | Logger abstraction; dotenv only in entry points; healthcheck password handling; `engines` field | CQ-09, SEC-15, DEP-04, DEP-05 | Low | backend, `compose.mysql.yaml`, `package.json` |

---

## M. Final Assessment

**Overall codebase health:** **5 / 10**. The design is solid and security-conscious in its fundamentals (parameterization, identifier validation, encryption at rest, fingerprinted approvals, keyset resumability). It is held back by verified correctness and governance defects, missing authentication and TLS, a store that does not scale, and thin test coverage of the riskiest code.

**Roadmap implementation accuracy:** **1 of 7** completed tasks verified complete (2.2). **6 of 7** partially implemented (0.1, 0.3, 1.3, 1.4, 2.1, 2.3). 2.1 contains an incorrect blocking rule, and 2.3's governance guarantee can be bypassed. The roadmap's "completed" status overstates delivery.

**Findings by severity (61 total):**

| Severity | Count | IDs |
|---|---|---|
| Critical | 1 | SEC-01 |
| High | 11 | SEC-02, SEC-03, SEC-04, SEC-05, SEC-06, BUG-01, BUG-02, BUG-03, BUG-04, PERF-01, TEST-01 |
| Medium | 21 | SEC-07, SEC-08, SEC-09, SEC-10, BUG-05, BUG-06, BUG-07, BUG-08, BUG-09, BUG-10, BUG-11, CQ-01, CQ-02, CQ-05, PERF-02, PERF-03, PERF-04, ARCH-01, ARCH-02, DEP-01, DEP-02 |
| Low | 23 | SEC-11, SEC-12, SEC-13, SEC-15, BUG-12, BUG-13, BUG-14, BUG-15, BUG-16, BUG-17, CQ-03, CQ-04, CQ-06, CQ-07, CQ-08, PERF-05, PERF-06, PERF-07, ARCH-03, ARCH-04, DEP-03, DEP-04, TEST-02 |
| Informational | 5 | SEC-14, CQ-09, PERF-08, PERF-09, DEP-05 |

Verification basis: 7 findings were reproduced by execution (SEC-01 via `npm audit`, SEC-03/BUG-02, SEC-09, SEC-15, BUG-01, BUG-04, plus the dependency findings via `npm audit` and `npm ls`). 1 finding depends on documented library behavior and was not reproduced (SEC-10). All others were established by code inspection, with file and line evidence.

**Critical blockers:**
1. Unauthenticated, network-reachable API with SSRF capability (SEC-01, SEC-02, SEC-04).
2. Verification governance bypass (SEC-03, BUG-02, BUG-03).
3. False preflight blockers on standard relational plans (BUG-01).
4. Same-origin deployment broken by default (BUG-04).
5. Secret values staged in `.env.example` (SEC-06).
6. Vulnerable `vite`/`mysql2` (SEC-05).

**Production readiness verdict:** **NOT READY.** It is suitable only for single-user use on a trusted local machine after the P0 items are fixed. Public or shared deployment additionally requires all P1 items, in particular authentication, TLS, SSRF controls, and a transactional job store.

**Recommended next steps:**
1. Today: revert the `.env.example` secrets, upgrade `vite`/`mysql2`, bind the dev server to loopback.
2. This sprint: fix SEC-03/BUG-02/BUG-03 and BUG-01, each with a regression test; fix BUG-04; add a CI workflow and a valid Dependabot config.
3. Next sprint: add the integration suite on `compose.mysql.yaml` (job state machine, duplicate handling, crash recovery); start roadmap 1.1/1.2 (auth, credential references, TLS).
4. Following cycle: replace the JSON store; extract the transfer engine and engine adapters; enable TypeScript `strict` and ESLint.
5. Update `ProductRoadmap.md` to reflect the partial status of 0.1, 0.3, 1.3, 1.4, 2.1 and 2.3.

---

### Appendix: audit scope and limitations

- **Fully reviewed:** `backend/api.ts`, `backend/server.ts`, `backend/database.ts`, `backend/preflight.ts`, `backend/verification.ts`, `backend/migrate.ts`, `migrationJobStore.ts`, `testDbConnectionPlugin.ts`, `src/api.ts`, `src/main.tsx`, the first 75 lines of `src/mappingIntelligence.ts`, all config files (`package.json`, `tsconfig*.json`, `vite.config.ts`, `Dockerfile`, `compose*.yaml`, `.gitignore`, `.dockerignore`, `.env.example`, `.github/dependabot.yml`, `metadata.json`, `index.html`), `db/` fixtures, and all test files (structure and key assertions).
- **Partially reviewed:** `src/App.tsx`. Lines 1–720, 1030–1120, 1540–1560, 1660–1720 and 2425–2700 were read in full; the remainder was reviewed with targeted searches (storage, `dangerouslySetInnerHTML`, effects, timers, fetch, verification wiring). Line-level UI defects in unread regions may exist. `src/mappingIntelligence.ts` lines 75–252 are covered by passing unit tests but were not read line by line.
- **Not reviewed:** `src/index.css` (styling only), `src/types.ts` (beyond cross-references), `docs/*` beyond targeted checks (`CORS_ORIGINS`, OpenAPI route list), `resources/stride-threat-model-report.md`, `docs/stride-analysis-report.md`, `.github/modernize/**` (generated assessment documentation, not executable).
- **Could not be executed:** database integration tests and the manual UI flow (Docker daemon not running, so `compose.mysql.yaml` could not be started; no PostgreSQL or SQL Server available). PostgreSQL/SQL Server findings (BUG-05/06/07/17, SEC-10) are therefore code-inspection based. The Snyk CLI is not installed on this host, so dependency scanning used `npm audit`. No ESLint/Prettier is configured, so no style linting was possible without changing configuration, which the audit rules prohibit.
- **Probes:** BUG-01, BUG-02/SEC-03, BUG-04 and SEC-09 were reproduced with temporary scripts in the session scratchpad (outside the repository). They used stubbed MySQL responses, throwaway data directories, and randomly generated throwaway encryption keys. No repository file was modified apart from creating this report.

## Appendix: Remediation Status (2026-12-24)

These fixes were applied after the audit. Each one was verified by running `npm run lint` (exit 0), `npm test` (39/39 pass), `npm run build` (exit 0) and `npm audit` (0 vulnerabilities), plus a smoke test of the compiled standalone server.

| Finding | Status | Verification |
|---|---|---|
| SEC-01 | Fixed | Dev server bound to `127.0.0.1`; Vite 6.4.6; the dev middleware uses the shared auth gate |
| SEC-02 | Fixed (static tokens; SSO remains on the roadmap as 1.1) | `backend/security.test.ts`, `backend/api.test.ts` (401/403/503, role checks, actor in audit), server startup guard test |
| SEC-03 / BUG-02 / BUG-03 | Fixed | `api.test.ts`: partial Failed job returns 409, relaxing the policy returns 409, strengthening is audited, approval requires the approver role; the UI sends no policy on re-verify |
| SEC-04 | Fixed | `database.test.ts` allow-list cases; `api.test.ts` disallowed host returns 403 and the rate limit returns 429 |
| SEC-05 | Fixed | `npm audit`: 0 vulnerabilities (`mysql2` 3.27.0, `vite` 6.4.6, Tailwind 4.3.5) |
| SEC-06 | Fixed | `.env.example` secrets blank; **rotate any key or passwords copied from the old template** |
| SEC-07 | Fixed | `database.test.ts` TLS mode cases (`verify` default for all three drivers) |
| SQL Server global pool | Fixed | Per-request `ConnectionPool`; code change only, no SQL Server available to test against |
| BUG-01 | Fixed | `preflight.test.ts`: the standard FK plan produces no identity blockers; mismatch blocks; unconfirmable mapping warns |
| BUG-04 / SEC-09 | Fixed | `server.test.ts`: same-origin POST with an Origin header is accepted; CSP, nosniff and frame-deny headers present |
| 1.3 recovery gaps | Fixed (interim) | `migrationJobStore.recovery.test.ts`; `api.test.ts` in-doubt replay uses `INSERT IGNORE` with no duplicates |
| 2.2 scope and memo issues | Fixed | `mappingIntelligence.test.ts` host-scoped keys; memo refreshes after a save |

Not addressed in this pass: BUG-05/06/07 (PostgreSQL/SQL Server discovery SQL), BUG-10/11/14 (verification metric depth), and the remaining medium and low items. A Snyk Code scan could not be run because no Snyk tool or CLI was available in this environment.
