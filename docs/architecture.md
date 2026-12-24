# System Architecture

DataBridge Professional is a React SPA backed by one shared API middleware. The API can run inside Vite for development/preview or in the standalone Express server for deployment.

## Runtime boundaries

1. `src/App.tsx` provides the connection, table discovery, mapping, and transfer workflow.
2. `src/api.ts` builds requests for the configured API origin and attaches the bearer token (`apiFetch`).
3. Vite development/preview uses `testDbConnectionPlugin.ts`; standalone deployment uses `backend/server.ts`.
4. Both runtime modes mount `backend/api.ts`, which gates every request through `backend/security.ts` and delegates to `backend/database.ts`, `backend/preflight.ts`, `backend/verification.ts`, and `migrationJobStore.ts`.
5. MySQL/MariaDB support connection discovery, read-only preflight, and transfer execution. PostgreSQL and SQL Server currently support connection and metadata discovery only; preflight and transfer return `501` for those engines.
6. Server-owned jobs run in a single-process queue. Job configuration and checkpoint keys are encrypted in the JSON store; status, metrics, and audit exports are exposed through API routes.

Every `/api/*` request passes a shared gate in `backend/security.ts` (origin check, JSON content type, bearer-token authentication, role permission, and a per-principal rate limit on connection-opening routes). Database connections are restricted to `DATABRIDGE_ALLOWED_DB_HOSTS` and use TLS per `DATABRIDGE_DB_TLS` (`verify` by default). Tokens are static and SSO is not implemented; database credentials still come from the browser. JSON persistence is single-process. Keep the service on a private network behind TLS; CORS is not an access-control boundary.

## Diagrams and contracts

- The [README functional-flow diagram](../README.md#functional-flow) follows the user workflow, preflight, execution, and monitoring.
- The [detailed architecture diagram](../.github/modernize/assessment/engines/facts/architecture-diagram.md) shows application layers and component relationships.
- The [OpenAPI contract](openapi.yaml) defines implemented endpoints, schemas, and response codes.
- The [API reference](api-reference.md) summarizes API routes and operational boundaries.
- The [persistence architecture](architecture/database.md) documents the actual job store and external database roles.

## Build and runtime

- `npm run dev` starts Vite on `127.0.0.1:3000` with its API adapter.
- `npm run dev:backend` starts the standalone API in watch mode on `127.0.0.1:3001`.
- `npm run build` builds the frontend and compiles the backend.
- `npm start` serves the built SPA and API from the standalone backend.
- `npm run migrate` / `npm run migrate:dry-run` run the CLI migration runner against `SOURCE_DB_*` and `DEST_DB_*`.
- `GET /health/live` and `GET /health/ready` are unauthenticated standalone-server health probes.

See [operations.md](operations.md) for environment settings, deployment constraints, and job persistence behavior.
