# API Reference

The [OpenAPI 3.1 specification](openapi.yaml) is the authoritative machine-readable contract for every implemented route, request schema, response schema, and status code. Open it with a compatible Swagger UI/editor; this repository does not host Swagger UI.

## Hosts

- Vite development/preview: `http://localhost:3000`
- Standalone backend default: `http://127.0.0.1:3001`
- Health endpoints are outside `/api`; all other routes listed below use the `/api` prefix.

## Authentication and request gate

Every `/api/*` request passes the same gate, in this order:

1. **Origin**: a browser `Origin` header must be same-origin (matching the `Host` header) or listed in `CORS_ORIGINS`; otherwise `403`.
2. **Content type**: `POST` bodies must be `application/json`; otherwise `415`.
3. **Authentication**: `Authorization: Bearer <token>` is required; missing or unknown tokens return `401` with `WWW-Authenticate: Bearer`. If the server has no `DATABRIDGE_API_TOKENS` (and `DATABRIDGE_AUTH_DISABLED` is not `true`), requests return `503`.
4. **Authorization**: the token's roles must grant the route's permission; otherwise `403`.
5. **Rate limit**: connection-opening routes (discovery, preflight, job creation, resume, verify) are limited per principal to `DATABRIDGE_RATE_LIMIT_PER_MINUTE` (default 60); excess requests return `429` with `Retry-After`.

| Role | Permissions |
|---|---|
| `viewer` | `jobs:read`, `metrics:read` |
| `operator` | viewer + `discovery`, `jobs:run`, `jobs:control`, `verification:run` |
| `approver` | viewer + `approvals:grant` (verification approval and blocking-preflight overrides) |
| `admin` | every permission, including `audit:export` |

Roles combine with `+` (for example `viewer+approver`). Approving blocking preflight findings on job start/resume additionally requires `approvals:grant`. Every job audit event records the acting principal.

Database hosts in request bodies must match `DATABRIDGE_ALLOWED_DB_HOSTS` (default loopback only); others return `403` before any connection is opened. Database connections use TLS per `DATABRIDGE_DB_TLS` (`verify` by default). Network-level connection errors are returned as a generic message so the API cannot be used to fingerprint internal hosts.

## Endpoint inventory

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health/live` | Standalone process liveness (no authentication) |
| `GET` | `/health/ready` | Standalone encryption-key and job-store readiness (no authentication) |
| `POST` | `/api/test-db-connection` | Test connection details |
| `POST` | `/api/list-tables` | Discover base tables |
| `POST` | `/api/table-schema` | Discover a table's columns |
| `POST` | `/api/table-foreign-keys` | Discover a table's foreign-key references |
| `POST` | `/api/preflight` | Read-only migration-plan checks |
| `POST` | `/api/mapped-transfer` | Create and queue a server-owned job |
| `GET` | `/api/migration-jobs` | List public job summaries |
| `GET` | `/api/migration-jobs/{id}` | Retrieve public job status and progress |
| `POST` | `/api/migration-jobs/{id}/pause` | Request a pause |
| `POST` | `/api/migration-jobs/{id}/cancel` | Request cancellation |
| `POST` | `/api/migration-jobs/{id}/resume` | Revalidate and resume a paused or failed job |
| `GET` | `/api/migration-jobs/{id}/verification` | Retrieve or download (`?download=1`) the post-transfer verification report |
| `POST` | `/api/migration-jobs/{id}/verify` | Run or re-run read-only post-transfer data quality verification |
| `POST` | `/api/migration-jobs/{id}/approve-verification` | Approve verification drift and mark an awaiting job Completed |
| `GET` | `/api/metrics` | Export Prometheus text-format metrics |
| `GET` | `/api/audit-export` | Download the audit event export |

## Engine support

Connection testing and metadata discovery support MySQL, MariaDB, PostgreSQL, and SQL Server. If `engine` is omitted, the API defaults to MySQL. Transfer preflight, job creation, and execution currently support MySQL/MariaDB only. PostgreSQL and SQL Server requests to preflight or transfer operations return `501`.

## Transfer safety and job behavior

- `/api/preflight` performs read-only checks and returns findings with `blocking`, `warning`, or `info` severity.
- Job creation and resume repeat preflight on the server. If blockers remain, the operator must review the returned report and send `allowBlockingFindings: true` with the current `blockingFingerprint` as `approvedBlockingFingerprint`.
- `/api/mapped-transfer` returns `202 Accepted` with a job ID; poll the job endpoint for progress.
- Jobs use MySQL primary-key keyset pagination and pause/cancel at committed batch boundaries.
- Public job responses omit encrypted configuration, credentials, mapping literals, and raw checkpoint keys.
- Post-transfer data quality verification reconciles source/target row counts, inserted/skipped/failed/updated outcomes, primary/unique-key coverage, foreign-key validity, aggregate SHA-256 XOR checksums, and optional sampled-row comparison (up to 500 rows) without exposing raw row values or literals.
- Configurable verification policies (`advisory`, `require-approval`, `block-completion`) control whether drift completes with warnings, pauses in `AwaitingApproval` until an approver approves the current `mismatchFingerprint`, or blocks completion (`Failed`).
- The policy is fixed when the job is created. `POST /verify` re-runs with the stored policy; a supplied `verificationPolicy` may only make it stricter, and any weaker field returns `409`. A `Failed` job can be verified only when every table finished transferring, so re-verification can never mark a partial transfer `Completed`.
- If the backend stops while a batch may be in flight, the job is marked `Failed` with an in-doubt flag. On resume, the first batch is replayed with `INSERT IGNORE`, and the `job_in_doubt_batch_replayed` audit event records whether a target primary/unique key guarantees the replay cannot duplicate rows.
- The default batch size is 500 and the API caps it at 2,000 rows.

## Security limitations

Authentication uses static API tokens; there is no SSO/OIDC, token expiry, or per-user session yet. Database credentials are still sent from the browser in JSON request bodies (credential references are on the roadmap). The job store is single-process JSON, and CORS is not an access-control boundary. Put the service behind TLS and keep it on a private network until SSO and managed credentials are delivered.
