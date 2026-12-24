# Components and Data Contracts

DataBridge Professional is organized around React function components, TypeScript data contracts, shared HTTP middleware, and backend service modules. The frontend is not implemented as an object-oriented class hierarchy; use this page as a component and domain model reference.

## Frontend workflow

The four workflow steps are `connection`, `tables`, `mapping`, and `transfer`. They are coordinated in `src/App.tsx`.

| Area | Responsibility |
|---|---|
| Connection step | Collect source/target engine and connection details; request connection tests |
| Table selection step | Discover tables and retrieve column or foreign-key metadata |
| Column mapping step | Bind target columns to source columns or literals; review schema diffs and deterministic suggestions |
| Transfer step | Run preflight, collect blocker approval, start/poll jobs, request pause/cancel/resume, and run, re-run, download, or approve verification |
| API access control (`src/components/ApiAccessControl.tsx`) | Enter, validate, and clear the API bearer token kept in `sessionStorage` |
| Mapping intelligence | Compare schemas, rank candidate mappings, and optionally remember accepted suggestions in browser storage, scoped by engine, host, database, and table |

## Main data contracts

- `DatabaseEngine`: `mysql`, `mariadb`, `postgresql`, or `sqlserver`.
- `ConnectionPayload`: engine, host, port, user, password, and database.
- `MappingPlan`: source table, target table, target-column bindings, and an optional non-empty-source filter.
- `ColumnBinding`: either `{ kind: 'source', sourceColumn }` or `{ kind: 'literal', value }`.
- `PreflightReport`: timestamp, read-only marker, severity counts, blocker fingerprint, estimates, per-job evidence, and findings.
- `MigrationJobRecord`: lifecycle state, row counters, table results, checkpoint, error state, verification policy and report, `createdBy`, and the `inDoubtBatch` recovery flag; saved connection/mapping configuration is encrypted separately.
- `VerificationPolicy` / `VerificationReport`: drift policy (`advisory`, `require-approval`, `block-completion`) and the reconciliation result with its `mismatchFingerprint`.
- `AuditEvent`: timestamped action, acting principal (`actor`), optional job ID, and scalar event details.
- `Principal`: authenticated token name and roles (`viewer`, `operator`, `approver`, `admin`).

Use the exported types in `src/types.ts`, `migrationJobStore.ts`, and `backend/preflight.ts` as the implementation source of truth. Public job responses omit encrypted configuration and raw checkpoint keys.

## Backend components

- `backend/server.ts`: standalone Express entry point, CORS allowlist, security headers, startup configuration guard, health probes, and built SPA hosting.
- `backend/api.ts`: request gate, shared API route handlers, and job queue/worker coordination (including in-doubt batch replay).
- `backend/security.ts`: token authentication, roles and permissions, origin/content-type checks, rate limiting, and error sanitizing.
- `backend/preflight.ts`: read-only MySQL/MariaDB validation, including foreign-key source identity checks.
- `backend/verification.ts`: read-only post-transfer reconciliation and policy evaluation; policies can only be strengthened after creation.
- `backend/migrate.ts`: programmatic and CLI migration runner.
- `backend/database.ts`: database drivers, host allow-list, TLS options, connection lifecycle, and dialect-specific identifier handling.
- `migrationJobStore.ts`: encrypted job persistence and audit event storage.
- `testDbConnectionPlugin.ts`: Vite adapter that mounts the shared API.

See the [component relationship diagram](../../.github/modernize/assessment/engines/facts/architecture-diagram.md) for the current interaction map and the [OpenAPI contract](../openapi.yaml) for request/response types.
