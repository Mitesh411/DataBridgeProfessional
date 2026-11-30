# API Architecture

The HTTP contract is implemented once in `backend/api.ts` and is shared by the standalone Express server and Vite development/preview adapter. The machine-readable request, response, and status-code definitions are maintained in [`../openapi.yaml`](../openapi.yaml).

## Hosts

- Vite development and preview: `http://localhost:3000`
- Standalone backend: `http://127.0.0.1:3001` by default
- Standalone health probes use `/health/*`; application routes use `/api/*`.
- For split frontend/backend hosting, set `VITE_API_BASE_URL` when building the frontend and configure exact browser origins with `CORS_ORIGINS`.

## Route groups

- Database connection and metadata discovery: connection test, table list, table schema, and foreign keys.
- Transfer planning: read-only preflight and job creation.
- Job management: list, inspect, pause, cancel, and resume migration jobs.
- Observability: Prometheus text metrics and JSON audit export.
- Standalone health: process liveness and persistent-store readiness.

Connection and discovery support MySQL/MariaDB, PostgreSQL, and SQL Server. Transfer preflight and execution currently support MySQL/MariaDB only; PostgreSQL and SQL Server requests to those operations return `501`.

## Contract maintenance

When route behavior changes, update `backend/api.ts`, the frontend caller/types where applicable, [`../openapi.yaml`](../openapi.yaml), and [`../api-reference.md`](../api-reference.md). Keep success and error status codes aligned with the implementation. Do not put credentials in URLs or return credentials, mapping literals, or raw checkpoint keys from job APIs.

The API has no authentication or authorization. CORS is not authentication; do not expose the service publicly.
