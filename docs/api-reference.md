# API Reference

The [OpenAPI 3.1 specification](openapi.yaml) is the authoritative machine-readable contract for every implemented route, request schema, response schema, and status code. Open it with a compatible Swagger UI/editor; this repository does not host Swagger UI.

## Hosts

- Vite development/preview: `http://localhost:3000`
- Standalone backend default: `http://127.0.0.1:3001`
- Health endpoints are outside `/api`; all other routes listed below use the `/api` prefix.

## Endpoint inventory

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health/live` | Standalone process liveness |
| `GET` | `/health/ready` | Standalone encryption-key and job-store readiness |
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
- Configurable verification policies (`advisory`, `require-approval`, `block-completion`) control whether drift completes with warnings, pauses in `AwaitingApproval` until an operator approves the current `mismatchFingerprint`, or blocks completion (`Failed`).
- The default batch size is 500 and the API caps it at 2,000 rows.

## Security limitations

There is no API authentication or authorization. Database credentials are sent from the browser in JSON request bodies. The standalone backend does not configure verified database TLS, the job store is single-process JSON, and CORS is not an access-control boundary. Keep the service on a trusted network until the remaining security and storage work is complete.
