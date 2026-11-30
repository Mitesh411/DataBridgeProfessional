# Operations Guide

This guide covers deployment, configuration, and operational limits for DataBridge Professional.

## 🚀 Deployment

### Build

Build the browser assets and compile the standalone backend:

```bash
npm run build
```

The frontend assets are written to `dist/`; the compiled backend is written under `build/server/`. The standalone service serves the SPA and API from one origin.

### Standalone Backend

The Express service runs independently of Vite and serves the production SPA and API on the same origin. Build and start it locally with:

```bash
npm run build
npm start
```

By default, the backend binds to `127.0.0.1:3001`. Configure `HOST` and `PORT` as needed. For a separate frontend/API origin, set `VITE_API_BASE_URL` during frontend build and list the exact frontend origin(s) in `CORS_ORIGINS` (comma-separated).

Container deployment:

```bash
docker compose up --build
```

Set `DATABRIDGE_JOB_ENCRYPTION_KEY` in the environment before starting. The Compose service binds to loopback port 3001 and stores job data in a named volume. Put it behind a TLS reverse proxy for browser access.

**Security gate:** the API has no authentication/authorization and receives database credentials from the browser. The application does not configure verified TLS for database connections. Keep it on a trusted private network until authentication, authorization, managed credential handling, and database TLS are implemented. CORS is not authentication.

## ⚙️ Configuration Options

### Environment Variables

Set these variables for the standalone backend and local Vite development:

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABRIDGE_JOB_ENCRYPTION_KEY` | Yes | - | 64-hex-character key used for AES-256-GCM encryption of credentials and migration configuration saved in job state. |
| `DATABRIDGE_DATA_DIR` | No | `.databridge-data` | Durable JSON job, checkpoint, and audit store. Use one server process only. |
| `HOST` | No | `127.0.0.1` | Standalone backend bind host. The container sets this to `0.0.0.0` internally. |
| `PORT` | No | `3001` | Standalone backend port. |
| `CORS_ORIGINS` | No | empty | Comma-separated exact allowed origins for a separate browser frontend; wildcards are not supported. |
| `VITE_API_BASE_URL` | No | same origin | Frontend build-time API base URL for a separately hosted backend. |

### Transfer batch size

The frontend currently submits batches of 500 rows; the API applies a default of 500 and caps the configured size at 2,000 rows.

- **Default**: 500 rows
- **Maximum**: 2000 rows (capped by the API)

## Jobs, metrics, and audit

- Job state is persisted in `<DATABRIDGE_DATA_DIR>/state.json`; connection credentials and migration mappings are encrypted with AES-256-GCM and excluded from API responses and audit events.
- A checkpoint is saved after every destination batch commits. Resume uses a stable primary-key keyset cursor; source tables without a primary key are rejected.
- A process restart marks a previously active job as failed and retains its latest checkpoint. Review the target before resuming: a crash between target commit and checkpoint persistence can replay one batch. `INSERT IGNORE` only avoids duplicates when the target has matching unique constraints.
- Pause, cancel, and resume take effect at batch boundaries. The API does not provide user authentication/authorization; restrict access to a trusted local network.
- `GET /api/metrics` exposes job-state counts and processed/inserted/skipped row counters in Prometheus text format.
- `GET /api/audit-export` downloads structured, durable job/configuration events in JSON.

The JSON store is a single-process implementation. It does not provide multi-instance coordination, tamper-evident audit storage, retention policies, or production authorization.

## Health probes

- `GET /health/live` returns 200 while the process is serving requests.
- `GET /health/ready` returns 200 when the encryption key is valid and the persistent job store is accessible; otherwise it returns 503.

## Preflight checks

`POST /api/preflight` performs read-only metadata and bounded key checks and returns actionable `blocking`, `warning`, and `info` findings plus approximate row/size/runtime estimates. It does not insert, update, or delete database records. The API repeats the checks before job creation and resume; blockers require an explicit `allowBlockingFindings: true` approval, which is recorded in the audit events. Unique-key checks are limited to 5,000 source rows per target unique index and report when the scan is incomplete.

## Database engine support

- MySQL and MariaDB use `mysql2/promise` for connection testing, discovery, transfer execution, transactions, and keyset checkpoints.
- PostgreSQL uses `pg` for connection testing and public-schema table, column, and foreign-key discovery.
- SQL Server uses `mssql`/Tedious for connection testing and table, column, and foreign-key discovery.
- PostgreSQL and SQL Server are not yet enabled for mapped transfer execution or engine-specific preflight. The API returns `501 Not Implemented` instead of constructing unsupported SQL.
- The application does not expose verified TLS/SSL configuration for any database driver. SQL Server currently connects with encryption disabled and certificate trust enabled; do not send database traffic over an untrusted network.

## Container

The root `Dockerfile` builds the frontend and compiled backend, then starts the Node.js service as an unprivileged user. `compose.yaml` publishes only to loopback and persists the job directory in a named volume. The runtime image contains production dependencies only.

## CI/CD

No CI workflow is currently configured in the repository. A future pipeline should include:

1. Install the lockfile dependencies with `npm ci`.
2. Run `npm run lint`, `npm test`, and `npm run build`.
3. Deploy the standalone service with its built frontend and persistent job storage.

Example CI commands:

```powershell
npm ci
npm run lint
npm test
npm run build
```

## 🛡 Security and Maintenance

- **Database Access**: Ensure the production environment where the API is hosted has network access (whitelisted IPs) to both the source and target databases.
- **Database transport**: The application does not configure verified database TLS. Keep database traffic on a trusted private network until driver-level certificate verification is implemented.
- **Logs**: Monitor structured backend events for transfer failures, batch outcomes, and connection timeouts.
