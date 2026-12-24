# API Architecture

The HTTP contract is implemented once in `backend/api.ts` and is shared by the standalone Express server and Vite development/preview adapter. The machine-readable request, response, and status-code definitions are maintained in [`../openapi.yaml`](../openapi.yaml).

## Hosts

- Vite development and preview: `http://localhost:3000` (bound to `127.0.0.1`)
- Standalone backend: `http://127.0.0.1:3001` by default
- Standalone health probes use `/health/*`; application routes use `/api/*`.
- For split frontend/backend hosting, set `VITE_API_BASE_URL` when building the frontend and configure exact browser origins with `CORS_ORIGINS`.

## Route groups

- Database connection and metadata discovery: connection test, table list, table schema, and foreign keys.
- Transfer planning: read-only preflight and job creation.
- Job management: list, inspect, pause, cancel, and resume migration jobs.
- Verification: retrieve/download, run or re-run, and approve post-transfer data quality reports.
- Observability: Prometheus text metrics and JSON audit export.
- Standalone health: process liveness and persistent-store readiness.

Connection and discovery support MySQL/MariaDB, PostgreSQL, and SQL Server. Transfer preflight and execution currently support MySQL/MariaDB only; PostgreSQL and SQL Server requests to those operations return `501`.

## Contract maintenance

When route behavior changes, update `backend/api.ts`, the frontend caller/types where applicable, [`../openapi.yaml`](../openapi.yaml), and [`../api-reference.md`](../api-reference.md). Keep success and error status codes aligned with the implementation. Do not put credentials in URLs or return credentials, mapping literals, or raw checkpoint keys from job APIs.

## Request gate and security

`createApiMiddleware` runs one gate before any `/api` handler, in both the standalone server and the Vite adapter:

1. Origin check: same-origin or `CORS_ORIGINS` only (`403`).
2. `POST` bodies must be `application/json` (`415`).
3. Bearer-token authentication against `DATABRIDGE_API_TOKENS` hashes (`401`; `503` when no tokens are configured).
4. Role permission from the route table in `backend/security.ts` (`403`); undeclared routes return `404`.
5. Per-principal rate limit for connection-opening routes, including resume and verify (`429` with `Retry-After`).

Handlers then check the database host allow-list (`DATABRIDGE_ALLOWED_DB_HOSTS`, `403`) and connect with the configured TLS mode (`DATABRIDGE_DB_TLS`). Connection errors are sanitized with `publicErrorMessage`. Audit events record the acting principal.

When adding a route, declare its permission in `ROUTE_PERMISSIONS`, mark it as connection-opening if it reaches a database, and document the gate responses in OpenAPI.

Tokens are static (no SSO or expiry) and database credentials still arrive in request bodies. CORS is not authentication; do not expose the service publicly.
