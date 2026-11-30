# Operations Guide

This document covers deployment, configuration, and production considerations for DataBridge Pro.

## 🚀 Deployment

### Production Build

To create a production-ready bundle, run:

```bash
npm run build
```

This will generate an optimized `dist/` directory containing the static assets.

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

**Security gate:** the API has no authentication/authorization and forwards database credentials from the browser. It also does not configure TLS to MySQL. Keep it on a trusted private network until roadmap items 1.1 and 1.2 are implemented. CORS is not authentication.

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

### Transfer Batch Size

The batch size for data transfers is currently set by the frontend and capped by the API layer.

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
- SQL Server TLS and PostgreSQL SSL options are deployment configuration; add explicit certificate verification and authentication modes before production use.

## Container

The root `Dockerfile` builds the frontend and compiled backend, then starts the Node.js service as an unprivileged user. `compose.yaml` publishes only to loopback and persists the job directory in a named volume. The runtime image contains production dependencies only.

## 🔄 CI/CD Pipeline

A recommended CI/CD workflow should include:

1. **Linting**: Run `npm run lint` to ensure type safety.
2. **Build**: Run `npm run build` to verify the build process.
3. **Deployment**: Upload the `dist/` directory to your hosting provider.

Example GitHub Actions step:

```yaml
- name: Install dependencies
  run: npm install

- name: Run type check
  run: npm run lint

- name: Build project
  run: npm run build
```

## 🛡 Security and Maintenance

- **Database Access**: Ensure the production environment where the API is hosted has network access (whitelisted IPs) to both the source and target databases.
- **SSL/TLS**: Always use SSL/TLS connections for database traffic, especially when migrating data across public networks.
- **Logs**: Monitor structured backend events for transfer failures, batch outcomes, and connection timeouts.
