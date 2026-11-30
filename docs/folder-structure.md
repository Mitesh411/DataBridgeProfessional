# Repository Structure

This guide describes the main source, documentation, test, and deployment files in the current repository.

```text
.
|-- src/
|   |-- App.tsx
|   |-- api.ts
|   |-- mappingIntelligence.ts
|   |-- types.ts
|   |-- main.tsx
|   `-- index.css
|-- backend/
|   |-- api.ts
|   |-- database.ts
|   |-- preflight.ts
|   |-- server.ts
|   `-- *.test.ts
|-- docs/
|   |-- architecture/
|   |-- openapi.yaml
|   |-- api-reference.md
|   `-- guides and reference documents
|-- migrationJobStore.ts
|-- migrationJobStore.test.ts
|-- testDbConnectionPlugin.ts
|-- vite.config.ts
|-- tsconfig.json
|-- tsconfig.server.json
|-- Dockerfile
|-- compose.yaml
|-- .env.example
`-- package.json
```

## Application code

- `src/App.tsx` contains the four-step React wizard, UI state, and feature components.
- `src/api.ts` builds same-origin or configured API URLs.
- `src/mappingIntelligence.ts` contains deterministic schema diffs, mapping suggestions, and opt-in browser-local saved suggestions.
- `src/types.ts` contains frontend API, workflow, database metadata, and mapping types.
- `backend/api.ts` implements the shared HTTP API routes.
- `backend/database.ts` owns engine-specific connection lifecycle, default ports, and identifier handling.
- `backend/preflight.ts` performs read-only MySQL/MariaDB migration-plan checks.
- `backend/server.ts` provides the standalone Express server, health probes, CORS allowlist, and built SPA hosting.
- `testDbConnectionPlugin.ts` mounts the shared API in Vite development and preview.
- `migrationJobStore.ts` persists job records and audit events in a single-process JSON store; saved configuration and checkpoint cursor values are encrypted.

## Tests and documentation

- `migrationJobStore.test.ts` and `backend/*.test.ts` cover persistence, server behavior, preflight, and database helpers.
- `src/mappingIntelligence.test.ts` covers deterministic mapping logic.
- `docs/openapi.yaml` is the machine-readable API contract.
- `docs/architecture/` contains architecture, API, persistence, and component references.
- `ProductRoadmap.md` tracks delivered foundations and remaining roadmap work.
- `AGENTS.md` documents repository conventions and validation requirements.

PostgreSQL and SQL Server are currently supported for connection and metadata discovery only; transfer preflight and execution support MySQL/MariaDB.
