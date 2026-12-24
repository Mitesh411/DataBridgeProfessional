# AGENTS.md

## Purpose

This repository is **DataBridge Professional**, a React 19 and Vite application for designing and executing data migrations through a guided four-step UI. MySQL/MariaDB transfer execution is implemented today; PostgreSQL and SQL Server connection/discovery adapters are implemented with transfer execution guarded until engine-specific SQL/preflight support is complete.

Use this document as the default operating guide for implementation, debugging, review, documentation, and validation work.

## Repository at a Glance

- Frontend entry point: `src/main.tsx`
- Main application and wizard UI: `src/App.tsx`
- Shared TypeScript types: `src/types.ts`
- Global styles and Tailwind theme: `src/index.css`
- Frontend API URL, bearer-token storage, `apiFetch`, and authenticated downloads: `src/api.ts`
- Header API access-token control: `src/components/ApiAccessControl.tsx`
- Vite configuration: `vite.config.ts`
- Standalone backend: `backend/server.ts`
- Shared HTTP API routes and request gate: `backend/api.ts`
- Authentication, RBAC, origin/content-type checks, rate limiting, and error sanitizing: `backend/security.ts`
- Read-only preflight engine: `backend/preflight.ts`
- Post-transfer data quality verification engine: `backend/verification.ts`
- Programmatic and CLI MySQL migration runner: `backend/migrate.ts`
- Database connections, host allow-list, TLS options, identifier utilities, and engine default ports: `backend/database.ts`
- In-memory MySQL test double for API/preflight tests: `backend/test-support/mysqlStub.ts`
- Local two-database MySQL Docker Compose setup and SQL fixtures: `compose.mysql.yaml`, `db/source/init.sql`, `db/destination/init.sql`, `db/migration-plan.json`
- Database engine and API metadata types: `migrationJobStore.ts`, `src/types.ts`
- Vite development adapter: `testDbConnectionPlugin.ts`
- Durable job and audit store: `migrationJobStore.ts`
- Project documentation: `docs/`
- OpenAPI contract: `docs/openapi.yaml`
- Package scripts and dependencies: `package.json`
- Environment template: `.env.example`
- Audit and known cleanup notes: `DEADCODE.md`

## Primary Architecture

The application consists of a browser SPA and a standalone Express API. Vite development/preview mounts the same API middleware using a thin plugin adapter.

```text
src/main.tsx
  -> src/App.tsx
  -> React state and fetch calls
  -> /api/* endpoints
  -> backend/server.ts (or Vite -> testDbConnectionPlugin.ts)
  -> backend/api.ts (gate: origin -> JSON -> bearer auth -> role -> rate limit)
  -> backend/security.ts
  -> backend/database.ts (allow-list + TLS)
  -> mysql2/promise for MySQL/MariaDB transfer
  -> pg and mssql for PostgreSQL and SQL Server discovery
  -> persisted migration jobs, checkpoints, and audit events
```

The four migration steps are:

1. Database connection
2. Source and target table listing/selection
3. Column mapping
4. Server-owned transfer jobs with row progress and controls

The step state and step union are defined in `src/App.tsx` and `src/types.ts`. Keep them synchronized when changing the workflow.

## Technology Rules

- Use React 19 function components and hooks.
- Use TypeScript; do not introduce `any`.
- Preserve ES2022 module and browser settings.
- Use the existing `fetch()` and JSON API conventions.
- Use `lucide-react` for icons.
- Use Tailwind CSS utility classes and the theme variables in `src/index.css`.
- Use `motion/react` for animation, matching existing imports.
- Use `mysql2/promise`, `pg`, or `mssql` only for server-side database operations.
- Keep database credentials out of source control and logs.
- Do not use Node-only modules in browser code.
- Do not place executable database logic in React components.

## Source Layout and Ownership

### `src/App.tsx`

This is a large, intentionally consolidated UI file. It contains:

- Top-level wizard state
- Connection forms
- Table selection
- Column mapping
- Foreign-key validation
- Transfer controls
- Local fetch and response helpers
- Step-specific components

Before editing, identify the relevant component and helper. Preserve existing state types and API payload shapes.

### `src/types.ts`

Update this file for shared frontend types. Distinguish between:

- UI state types
- API response types
- Mapping and binding types
- Database metadata types

Keep domain types aligned with the middleware payload and response shapes.

### `backend/server.ts`

Standalone Express server and production entry point. It also exposes health probes, serves the built SPA, sends CSP and browser security headers, and refuses to start when API tokens are missing or when `DATABRIDGE_AUTH_DISABLED=true` is combined with a non-loopback `HOST`. `.env` files are loaded only in the entry-point block.

### `backend/security.ts`

Static bearer-token authentication (`DATABRIDGE_API_TOKENS` holds `name:role[+role]:sha256hex`; only hashes are configured, compared with `timingSafeEqual`), the role map (`viewer`, `operator`, `approver`, `admin`), the route-to-permission table, same-origin/CORS origin checks, JSON content-type checks, the per-principal rate limiter, and `publicErrorMessage` (collapses network errors so internal hosts cannot be fingerprinted). Every new API route must be added to `requiredPermission`; unknown `/api` routes are denied.

### `backend/api.ts`

Shared HTTP/API boundary for the standalone backend and Vite development middleware.

### `backend/preflight.ts`

Read-only MySQL/MariaDB schema, mapping, key-conflict, and dependency checks shared by the preflight endpoint and the server-side job-start/resume gate. Approval is bound to the returned blocker fingerprint and audited.

### `backend/verification.ts`

Read-only post-transfer MySQL/MariaDB data quality reconciliation engine. Compares source/target row counts, inserted/skipped/failed/updated outcomes, primary/unique-key coverage, foreign-key validity (orphan checks), aggregate SHA-256 XOR checksums, and optional sampled-row comparisons (bounded 1–500 rows) without returning raw row values or mapping literals. Evaluates configurable verification policies (`advisory`, `require-approval`, `block-completion`) and produces a deterministic `mismatchFingerprint` for operator approval.

### `backend/migrate.ts`

Programmatic and CLI migration runner (`npm run migrate`, `npm run migrate:dry-run`) that connects to separate Source and Destination MySQL databases, runs `inspectTransferPlan` preflight checks, executes keyset-paginated transactional batch inserts using parameterized SQL and validated identifiers, runs `verifyMigrationJob` post-transfer reconciliation, and closes connections in `finally` blocks.

### `db/` and `compose.mysql.yaml`

Local two-instance MySQL 8.0 Docker Compose configuration (`mysql-source` on `127.0.0.1:3307` and `mysql-destination` on `127.0.0.1:3308`) with `db/source/init.sql`, `db/destination/init.sql`, and `db/migration-plan.json`. Passwords must be supplied via environment variables and never hardcoded.

### `src/mappingIntelligence.ts`

Deterministic schema diffing and mapping suggestions. It uses names, type families, comments, keys, and foreign keys; it does not use AI or persist learning unless the exact source/target engine/database/table scope opts in. Learned mappings remain suggestions and must pass normal preflight validation.

### `backend/database.ts`

Owns engine-specific connection setup/cleanup, default ports, identifier quoting helpers, the database host allow-list (`DATABRIDGE_ALLOWED_DB_HOSTS`, loopback by default; hostnames must resolve only to allowed addresses), and TLS options (`DATABRIDGE_DB_TLS` = `verify` | `encrypt-only` | `disabled`, CA from `DATABRIDGE_DB_TLS_CA_FILE`). Always open connections through `connectToDatabase`, `withMysqlConnection`, `withPostgresClient`, or `withSqlServerPool` so the allow-list and TLS apply; SQL Server uses a per-request `ConnectionPool`, never the global `mssql` pool. PostgreSQL and SQL Server are currently supported for connection and metadata discovery only; transfer preflight and execution remain MySQL/MariaDB-only.

### `testDbConnectionPlugin.ts`

Thin Vite adapter that mounts the shared `backend/api.ts` handlers in development/preview.

Rules:

- Validate every request body before opening a connection.
- Accept `mysql`, `mariadb`, `postgresql`, or `sqlserver`; an omitted engine defaults to `mysql`.
- Use dialect-specific identifier quoting and parameter syntax.
- Return `501` when preflight or transfer execution is requested for PostgreSQL or SQL Server.
- Return JSON consistently.
- Check the database host allow-list before connecting and apply the configured TLS mode.
- Return sanitized error messages (`publicErrorMessage`) for connection failures.
- Validate and quote identifiers for the active database dialect.
- Never concatenate unchecked table or column names into SQL.
- Close connections in `finally` blocks.
- Persist job failure details and completed table results when a batch fails.
- Cap batch sizes and bound numeric inputs.
- Use parameterized SQL for values.
- Do not log passwords or full connection payloads.

### `src/index.css`

Add reusable visual tokens and utilities here. Avoid creating unrelated global overrides.

### `docs/`

Update directly related documentation when changing:

- UI workflow behavior
- API endpoints or payloads
- environment variables
- architecture
- deployment requirements
- folder structure

## API Contract

All API endpoints live under `/api`; use POST with JSON bodies for connection discovery, job creation, and job control.

Existing endpoints:

- `/api/test-db-connection`
- `/api/list-tables`
- `/api/table-schema`
- `/api/table-foreign-keys`
- `/api/preflight`
- `/api/mapped-transfer`
- `GET /api/migration-jobs` and `GET /api/migration-jobs/:id`
- `POST /api/migration-jobs/:id/pause`, `/cancel`, and `/resume`
- `GET /api/migration-jobs/:id/verification` (supports `?download=1`)
- `POST /api/migration-jobs/:id/verify`
- `POST /api/migration-jobs/:id/approve-verification`
- `GET /api/metrics`
- `GET /api/audit-export`

The standalone Express server also exposes `GET /health/live` and `GET /health/ready` outside the `/api` prefix; they are unauthenticated.

Every `/api/*` request requires `Authorization: Bearer <token>` and passes the shared gate: disallowed browser Origin -> `403`, non-JSON POST -> `415`, missing/invalid token -> `401`, no tokens configured -> `503`, missing role permission -> `403`, rate limit on connection-opening routes -> `429`. Audit events record the acting principal (`actor`). Frontend code must call API routes through `apiFetch` (and `downloadApiFile` for downloads) in `src/api.ts`, never plain links or `fetch(apiUrl(...))`.

For API changes:

1. Update middleware parsing and SQL behavior.
2. Update frontend fetch helpers and result types.
3. Update `src/types.ts` if shared shapes change.
4. Update `docs/openapi.yaml` to match every affected request, response, and status code; treat it as the machine-readable API contract.
5. Keep `docs/api-reference.md` aligned and link to the OpenAPI contract when API behavior changes.
6. Verify success and error responses.
7. Verify credentials are not returned or logged.
8. Keep preflight queries read-only; starting and resuming jobs must enforce blocker approval on the server.
9. Assign the new route a permission in `backend/security.ts` and document `401`/`403`/`415`/`429`/`503` responses in OpenAPI.

`/api/mapped-transfer` returns `202 Accepted` with a job ID; poll the job status endpoint. The JSON persistence layer is single-process only and is not production-ready.

Preserve the `ok`, `message`, and endpoint-specific response conventions unless a breaking change is explicitly required.

## Mapping and Transfer Rules

The core mapping model is a source table to a target table with column bindings:

- `source`: value comes from a source column
- `literal`: value is a fixed string or `null`

A transfer job may also contain a source-row filter.

Preserve these invariants:

- Source and target table names must be validated.
- Target column bindings must match target metadata.
- Foreign-key parent jobs must precede child jobs.
- Parent and child mappings must use the same source identity column when preserving IDs.
- Run the read-only preflight before starting; the backend repeats checks before job creation and resume.
- Known blocking findings require explicit approval bound to the current blocker fingerprint by a caller with `approvals:grant`, and approved overrides are audited with the approver.
- Foreign-key identity checks compare the child's source column with the source schema's own foreign key: a matching source FK passes, a source FK to a different table/column blocks, and an unconfirmable mapping warns.
- Post-transfer data quality verification policies (`advisory`, `require-approval`, `block-completion`) govern whether drift completes with findings, pauses in `AwaitingApproval` until fingerprint-bound approval is submitted by an approver, or blocks completion (`Failed`).
- The verification policy is fixed at job creation. `POST /verify` may only strengthen it (`strengthenVerificationPolicy`); relaxations return `409`, and a `Failed` job with unfinished tables cannot be verified. The UI must not send a policy on re-verification.
- Restart recovery marks `Validating`, `Ready`, `Queued`, `Running`, and `Verifying` jobs `Failed`; `Running` jobs get `inDoubtBatch`, and resume replays that first batch with `INSERT IGNORE` and audits `job_in_doubt_batch_replayed` with `idempotencyGuaranteed`.
- Batch size must remain between 1 and 2000.
- `onDuplicate=ignore` should use `INSERT IGNORE`.
- `onDuplicate=error` must report duplicate-key failures normally.
- Transfer failures should preserve the current table checkpoint and completed table results.
- Pause, cancel, and resume only at committed batch boundaries.
- Require a source primary key and use keyset pagination for resumable execution.
- Persist job checkpoints and audit events under `.databridge-data` (or `DATABRIDGE_DATA_DIR`).
- Encrypt saved migration configuration with `DATABRIDGE_JOB_ENCRYPTION_KEY`; never return credentials, mapping literals, or raw checkpoint keys from APIs.

Do not add generated database credentials or real database values to fixtures or tests.

## State and UI Conventions

- Keep the migration workflow in the existing step union: `connection`, `tables`, `mapping`, `transfer`.
- Keep loading, success, and error states explicit.
- Disable or guard actions while asynchronous operations are pending.
- Preserve persisted partial results and descriptive job errors.
- Trim connection and table values before requests.
- Convert API failures into user-visible messages.
- Maintain responsive behavior and keyboard/accessibility basics.
- Avoid introducing custom component libraries; reuse existing Tailwind patterns.

When extracting a new component:

- Place it in `src/components/` if the project grows beyond the current monolithic structure.
- Add a colocated or exported prop type.
- Avoid unrelated file moves.
- Update imports from `src/App.tsx`.

## Environment and Security

Never commit `.env`, `.env.local`, credentials, secrets, or real connection strings.

Supported environment-template values include:

- `DATABRIDGE_JOB_ENCRYPTION_KEY` (required for job persistence)
- `DATABRIDGE_DATA_DIR` (optional store location)
- `DATABRIDGE_API_TOKENS` (required unless auth is disabled; `name:role[+role]:sha256hex`, hashes only)
- `DATABRIDGE_AUTH_DISABLED` (`true` only for a loopback-bound local dev server)
- `DATABRIDGE_ALLOWED_DB_HOSTS` (database host allow-list; default `localhost,127.0.0.0/8,::1`)
- `DATABRIDGE_RATE_LIMIT_PER_MINUTE` (default `60`)
- `DATABRIDGE_DB_TLS` (`verify` default, `encrypt-only`, `disabled`) and `DATABRIDGE_DB_TLS_CA_FILE`
- `HOST`, `PORT`, `CORS_ORIGINS`, `VITE_API_BASE_URL`
- `SOURCE_DB_HOST`, `SOURCE_DB_PORT`, `SOURCE_DB_NAME`, `SOURCE_DB_USER`, `SOURCE_DB_PASSWORD`, `MYSQL_SOURCE_ROOT_PASSWORD` (optional local Source MySQL settings for `compose.mysql.yaml` and `npm run migrate`)
- `DEST_DB_HOST`, `DEST_DB_PORT`, `DEST_DB_NAME`, `DEST_DB_USER`, `DEST_DB_PASSWORD`, `MYSQL_DEST_ROOT_PASSWORD` (optional local Destination MySQL settings for `compose.mysql.yaml` and `npm run migrate`)

Security requirements:

- Never expose database passwords in browser URLs or build output.
- Do not log database credential objects.
- Parameterize SQL values.
- Validate table and column identifiers.
- Use strict engine-specific identifier validation.
- Prefer least-privilege database users.
- Validate and bound batch sizes and transfer payloads.
- Treat database metadata and error text as untrusted display input.
- Never store raw API tokens in configuration, fixtures, or logs; configure SHA-256 hashes only.
- Keep `.env.example` secrets blank.

For production changes, do not assume Vite middleware is a production backend. Update or add a standalone service and deployment configuration instead.

The API uses static role-based bearer tokens. SSO/OIDC, token expiry, and managed credential references are not implemented, so keep the service on a private network behind a TLS reverse proxy; do not expose it publicly.

The standalone backend is deployable independently of Vite, but is not yet safe for public production exposure: SSO and credential-management work remain outstanding. CORS is not authentication. Job storage is a single-process JSON store and must not be shared by multiple backend replicas.

## Package and Script Usage

Use npm and the existing scripts:

```powershell
npm install
npm run dev
npm run dev:backend
npm run migrate:dry-run
npm run migrate
npm run lint
npm test
npm run build
npm start
npm run preview
```

Script definitions:

- `npm run dev`: Vite at `http://localhost:3000`, bound to `127.0.0.1` only
- `npm run dev:backend`: standalone API with watch mode at `http://127.0.0.1:3001`
- `npm run migrate:dry-run`: run read-only preflight against `SOURCE_DB_*` and `DEST_DB_*` using `db/migration-plan.json`
- `npm run migrate`: run preflight, keyset-paginated batched transfer, and post-transfer verification from Source DB to Destination DB
- `docker compose -f compose.mysql.yaml up -d`: start separate local Source (`127.0.0.1:3307`) and Destination (`127.0.0.1:3308`) MySQL 8.0 containers
- `npm run lint`: TypeScript type checking (`tsc --noEmit`)
- `npm run build`: frontend production bundle plus compiled standalone backend
- `npm start`: serve the compiled SPA/API outside Vite
- `docker compose up --build`: containerized service with a persistent job volume
- `npm run preview`: preview the production build
- `npm run clean`: remove `dist`

Node.js 18+ is the documented minimum.

Do not change package-manager style or dependencies casually. If a dependency is required, update `package.json` and `package-lock.json` together.

## Validation Requirements

Minimum validation for every code change:

```powershell
npm run lint
npm test
npm run build
```

Run the smallest relevant manual flow for UI or API changes.

### Frontend Change

1. Start `npm run dev`.
2. Open `http://localhost:3000`.
3. Exercise the affected step.
4. Verify loading, success, error, and responsive states.
5. Confirm browser console and network payloads contain no secrets.

### Database/API Change

1. Use a disposable local or test MySQL database.
2. Test connection success and failure.
3. Test table listing and schema discovery.
4. Test foreign-key retrieval.
5. Test source-to-target mapping.
6. Test literal bindings and row filters.
7. Test normal insert and duplicate handling.
8. Test invalid names and malformed payloads.
9. Confirm connections close after success and failure.

Tests use Node's built-in test runner via `tsx`. API, preflight, and worker tests use the in-memory MySQL double in `backend/test-support/mysqlStub.ts` (mocking `mysql.createConnection`) with a temporary `DATABRIDGE_DATA_DIR`, a random encryption key, and synthetic test-only tokens. No live database integration or end-to-end suite is configured. Do not claim tests pass unless the relevant commands were actually run.

### Standalone Backend

1. Configure `DATABRIDGE_JOB_ENCRYPTION_KEY` and `DATABRIDGE_API_TOKENS` (or `DATABRIDGE_AUTH_DISABLED=true` on loopback).
2. Run `npm run build && npm start`, then check `/health/live`, `/health/ready`, and `/api/metrics` (with a bearer token).
3. Configure `VITE_API_BASE_URL` at frontend build time and exact browser origins in `CORS_ORIGINS` for split frontend/backend hosting.
4. Keep the service private until SSO and credential references are implemented; keep `DATABRIDGE_DB_TLS=verify` outside local development.

## Change Workflow

For each task:

1. Read the relevant component, helper, type, and API endpoint.
2. Reproduce or describe the issue before changing code.
3. Make the smallest complete fix.
4. Update directly affected types and docs.
5. Run type checking and build.
6. Perform focused manual verification.
7. Report changed files and verification results.

Keep unrelated existing modifications untouched. Do not delete files or refactor large sections without a specific requirement.

## Common Pitfalls

- Do not put database credentials directly into frontend source or `fetch()` examples.
- Do not assume all MySQL identifiers are plain simple names.
- Do not build SQL by interpolating unchecked identifiers.
- Do not change the API payload without updating frontend response handling.
- Do not hardcode a separate step model instead of using `Step`.
- Do not assume CORS protects the backend from unauthorized callers; authorization comes from the bearer-token gate.
- Do not add an API route without a permission in `requiredPermission`, and do not open database connections that bypass the allow-list/TLS helpers.
- Do not let `/verify` relax a stored verification policy or complete a partially transferred job.
- Do not deploy the standalone API publicly until SSO, credential management, and TLS requirements are met.
- Do not add a dependency for functionality already provided by React, TypeScript, Vite, or existing packages.
- Do not treat a successful HTTP response as a transfer success unless `ok === true`.
- Do not ignore foreign-key job ordering and source identity consistency.
- Do not leave pending requests or connections running after component or plugin failures.

## Commit and Pull Request Guidance

Use clear conventional commit prefixes when making commits:

- `feat:`
- `fix:`
- `docs:`
- `refactor:`
- `test:`
- `chore:`

Pull request summaries should include:

- Purpose and affected workflow/API
- UI or API behavior changes
- Database or migration risk
- Validation commands and manual test coverage
- Screenshots for visible UI changes

If creating a commit, include the required Copilot co-author trailer:

```text
Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
```
