# Security Posture Notes

This is an implementation-oriented summary of known security boundaries, not a penetration test, independent STRIDE assessment, or assurance that the service is secure. It reflects the current repository design; verify behavior again after security-sensitive changes.

## Current controls

- Database access is performed server-side. Identifiers are validated and quoted for the selected dialect, and SQL values use parameter binding.
- Request JSON is limited to 1 MiB. Transfer batches default to 500 rows and are capped at 2,000.
- Read-only MySQL/MariaDB preflight checks mappings and known constraints. Job creation and resume repeat preflight; blocking overrides must match the current fingerprint and are recorded as audit events.
- Jobs use MySQL primary-key keyset pagination. Pause and cancel take effect at batch boundaries, and progress/checkpoints are persisted after committed batches.
- Saved job connection/mapping configuration and checkpoint cursor keys are encrypted with AES-256-GCM. Public job responses omit configuration and raw cursor keys.
- Database connections used by transfer jobs are closed in cleanup paths. Audit events and Prometheus metrics are available.

## Known security boundaries

- The API has no authentication or authorization. Anyone who can reach it can submit requests using credentials supplied in request bodies. CORS is not an access-control boundary.
- The application does not configure verified TLS/SSL for database drivers. SQL Server currently disables encryption and trusts the server certificate.
- Raw database error messages can be returned to API clients. Structured logs and audit details can include operational identifiers such as host, database, and table names; never include passwords or mapping values in diagnostics.
- The JSON persistence layer is single-process. It does not provide multi-instance coordination, tamper-evident audit storage, or retention management.
- There is no post-transfer reconciliation or configured database/browser integration test suite.

## Release guidance

Keep the backend on a trusted private network. Before public or multi-tenant deployment, implement and validate authentication, authorization, managed credential references, verified database TLS, protected audit retention, and an appropriate multi-instance persistence strategy. Run security testing against the deployed configuration; this document is not a substitute.
