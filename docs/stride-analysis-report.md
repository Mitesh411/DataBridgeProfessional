# Security Posture Notes

This is an implementation-oriented summary of known security boundaries, not a penetration test, independent STRIDE assessment, or assurance that the service is secure. It reflects the current repository design; verify behavior again after security-sensitive changes.

## Current controls

- Database access is performed server-side. Identifiers are validated and quoted for the selected dialect, and SQL values use parameter binding.
- Request JSON is limited to 1 MiB. Transfer batches default to 500 rows and are capped at 2,000.
- Read-only MySQL/MariaDB preflight checks mappings and known constraints. Job creation and resume repeat preflight; blocking overrides must match the current fingerprint and are recorded as audit events.
- Jobs use MySQL primary-key keyset pagination. Pause and cancel take effect at batch boundaries, and progress/checkpoints are persisted after committed batches.
- Saved job connection/mapping configuration and checkpoint cursor keys are encrypted with AES-256-GCM. Public job responses omit configuration and raw cursor keys.
- Database connections used by transfer jobs are closed in cleanup paths. Audit events and Prometheus metrics are available.
- Every `/api` request requires a bearer token. Only SHA-256 token hashes are configured, and they are compared in constant time. Roles (`viewer`, `operator`, `approver`, `admin`) gate each route, undeclared routes are refused, and audit events record the acting principal. The backend refuses to start without tokens, or with auth disabled on a non-loopback host.
- Cross-site requests are blocked by an Origin check (same-origin or `CORS_ORIGINS`) and a JSON content-type requirement. The standalone server sends a Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy, and HSTS over HTTPS.
- Outbound database connections are restricted to `DATABRIDGE_ALLOWED_DB_HOSTS` (loopback by default), with DNS-resolution checks, connect timeouts, a per-principal rate limit, and sanitized network errors.
- Database connections use TLS with certificate verification by default (`DATABRIDGE_DB_TLS=verify`) for MySQL, PostgreSQL, and SQL Server. SQL Server discovery uses a per-request connection pool.
- Blocker overrides and verification-drift approvals require the approver role. Verification policies can only be strengthened after job creation, and partially transferred jobs cannot be verified into `Completed`.
- Post-transfer reconciliation compares row counts, key coverage, foreign keys, aggregate checksums, and optional samples.

## Known security boundaries

- Authentication uses static, non-expiring API tokens; SSO/OIDC, per-user sessions, and token rotation tooling are not implemented. A leaked token grants its roles until it is removed from configuration.
- Database credentials are still entered in the browser and sent in request bodies; credential references and secret-manager integrations are not implemented. CORS is not an access-control boundary.
- `DATABRIDGE_DB_TLS=encrypt-only` or `disabled` weakens transport security and must be limited to local development.
- Non-network database error messages (for example, unknown database or permission errors) are still returned to authenticated API clients. Structured logs and audit details can include operational identifiers such as host, database, and table names; never include passwords or mapping values in diagnostics.
- The JSON persistence layer is single-process. It does not provide multi-instance coordination, tamper-evident audit storage, or retention management.
- The in-doubt batch replay is idempotent only when the target has a mapped primary/unique key.
- There is no live database or browser integration test suite; API tests use an in-memory MySQL double.

## Release guidance

Keep the backend on a private network behind a TLS reverse proxy, and keep `DATABRIDGE_DB_TLS=verify` and a narrow `DATABRIDGE_ALLOWED_DB_HOSTS` in every shared environment. Before public or multi-tenant deployment, implement and validate SSO/OIDC, project-level authorization, managed credential references, protected audit retention, and an appropriate multi-instance persistence strategy. Run security testing against the deployed configuration; this document is not a substitute.
