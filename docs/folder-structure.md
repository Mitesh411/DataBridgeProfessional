# Repository Structure

This guide describes the main source, documentation, test, and deployment files in the current repository.

```text
.
|-- src/
|   |-- App.tsx
|   |-- api.ts
|   |-- components/
|   |   `-- ApiAccessControl.tsx
|   |-- mappingIntelligence.ts
|   |-- types.ts
|   |-- main.tsx
|   `-- index.css
|-- backend/
|   |-- api.ts
|   |-- database.ts
|   |-- migrate.ts
|   |-- preflight.ts
|   |-- security.ts
|   |-- server.ts
|   |-- verification.ts
|   |-- test-support/
|   |   `-- mysqlStub.ts
|   `-- *.test.ts
|-- db/
|   |-- source/init.sql
|   |-- destination/init.sql
|   `-- migration-plan.json
|-- docs/
|   |-- architecture/
|   |-- openapi.yaml
|   |-- api-reference.md
|   `-- guides and reference documents
|-- migrationJobStore.ts
|-- migrationJobStore.test.ts
|-- migrationJobStore.recovery.test.ts
|-- testDbConnectionPlugin.ts
|-- vite.config.ts
|-- tsconfig.json
|-- tsconfig.server.json
|-- Dockerfile
|-- compose.yaml
|-- compose.mysql.yaml
|-- .env.example
`-- package.json
```

## Application code

- `src/App.tsx` contains the four-step React wizard, UI state, and feature components.
- `src/api.ts` builds same-origin or configured API URLs, stores the API token in `sessionStorage`, and provides `apiFetch` and authenticated file downloads.
- `src/components/ApiAccessControl.tsx` is the header control for entering and validating the API token.
- `src/mappingIntelligence.ts` contains deterministic schema diffs, mapping suggestions, and opt-in browser-local saved suggestions.
- `src/types.ts` contains frontend API, workflow, database metadata, and mapping types.
- `backend/api.ts` implements the request gate and the shared HTTP API routes.
- `backend/security.ts` implements token authentication, roles, origin/content-type checks, rate limiting, and error sanitizing.
- `backend/database.ts` owns engine-specific connection lifecycle, host allow-list, TLS options, default ports, and identifier handling.
- `backend/preflight.ts` performs read-only MySQL/MariaDB migration-plan checks.
- `backend/verification.ts` performs read-only post-transfer data quality reconciliation.
- `backend/migrate.ts` is the programmatic and CLI migration runner (`npm run migrate`, `npm run migrate:dry-run`).
- `backend/server.ts` provides the standalone Express server, health probes, CORS allowlist, security headers, startup guard, and built SPA hosting.
- `compose.mysql.yaml` and `db/` provide two local MySQL 8.0 instances with fixture schemas and a sample migration plan.
- `testDbConnectionPlugin.ts` mounts the shared API in Vite development and preview.
- `migrationJobStore.ts` persists job records and audit events in a single-process JSON store; saved configuration and checkpoint cursor values are encrypted.

## Tests and documentation

- `migrationJobStore.test.ts`, `migrationJobStore.recovery.test.ts`, and `backend/*.test.ts` cover persistence and restart recovery, the API security gate and RBAC, server behavior, preflight, verification, the migration runner, and database allow-list/TLS helpers.
- `backend/test-support/mysqlStub.ts` is an in-memory MySQL test double (excluded from the production build).
- `src/mappingIntelligence.test.ts` covers deterministic mapping logic.
- `docs/openapi.yaml` is the machine-readable API contract.
- `docs/architecture/` contains architecture, API, persistence, and component references.
- `ProductRoadmap.md` tracks delivered foundations and remaining roadmap work.
- `AGENTS.md` documents repository conventions and validation requirements.

PostgreSQL and SQL Server are currently supported for connection and metadata discovery only; transfer preflight and execution support MySQL/MariaDB.
