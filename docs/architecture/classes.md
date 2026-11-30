# Components and Data Contracts

DataBridge Professional is organized around React function components, TypeScript data contracts, shared HTTP middleware, and backend service modules. The frontend is not implemented as an object-oriented class hierarchy; use this page as a component and domain model reference.

## Frontend workflow

The four workflow steps are `connection`, `tables`, `mapping`, and `transfer`. They are coordinated in `src/App.tsx`.

| Area | Responsibility |
|---|---|
| Connection step | Collect source/target engine and connection details; request connection tests |
| Table selection step | Discover tables and retrieve column or foreign-key metadata |
| Column mapping step | Bind target columns to source columns or literals; review schema diffs and deterministic suggestions |
| Transfer step | Run preflight, collect blocker approval, start/poll jobs, and request pause/cancel/resume |
| Mapping intelligence | Compare schemas, rank candidate mappings, and optionally remember accepted suggestions in browser storage |

## Main data contracts

- `DatabaseEngine`: `mysql`, `mariadb`, `postgresql`, or `sqlserver`.
- `ConnectionPayload`: engine, host, port, user, password, and database.
- `MappingPlan`: source table, target table, target-column bindings, and an optional non-empty-source filter.
- `ColumnBinding`: either `{ kind: 'source', sourceColumn }` or `{ kind: 'literal', value }`.
- `PreflightReport`: timestamp, read-only marker, severity counts, blocker fingerprint, estimates, per-job evidence, and findings.
- `MigrationJobRecord`: lifecycle state, row counters, table results, checkpoint, and error state; saved connection/mapping configuration is encrypted separately.
- `AuditEvent`: timestamped action, optional job ID, and scalar event details.

Use the exported types in `src/types.ts`, `migrationJobStore.ts`, and `backend/preflight.ts` as the implementation source of truth. Public job responses omit encrypted configuration and raw checkpoint keys.

## Backend components

- `backend/server.ts`: standalone Express entry point, CORS allowlist, health probes, and built SPA hosting.
- `backend/api.ts`: shared API route handlers and job queue/worker coordination.
- `backend/preflight.ts`: read-only MySQL/MariaDB validation.
- `backend/database.ts`: database drivers, connection lifecycle, and dialect-specific identifier handling.
- `migrationJobStore.ts`: encrypted job persistence and audit event storage.
- `testDbConnectionPlugin.ts`: Vite adapter that mounts the shared API.

See the [component relationship diagram](../../.github/modernize/assessment/engines/facts/architecture-diagram.md) for the current interaction map and the [OpenAPI contract](../openapi.yaml) for request/response types.
