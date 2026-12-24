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

By default, the backend binds to `127.0.0.1:3001`. Configure `HOST` and `PORT` as needed. Same-origin browser requests are always accepted. For a separate frontend/API origin, set `VITE_API_BASE_URL` during frontend build and list the exact frontend origin(s) in `CORS_ORIGINS` (comma-separated).

The backend refuses to start when no API tokens are configured, or when `DATABRIDGE_AUTH_DISABLED=true` is combined with a non-loopback `HOST`. Generate a token and its hash with:

```bash
node -e "const t=require('crypto').randomBytes(32).toString('base64url');console.log('token:',t);console.log('hash: ',require('crypto').createHash('sha256').update(t).digest('hex'))"
```

Configure only the hash (`DATABRIDGE_API_TOKENS=ops-team:operator:<hash>`), hand the token to the operator, and enter it in the UI's **API access token** field (it is kept in `sessionStorage` for the tab only).

Container deployment:

```bash
docker compose up --build
```

Set `DATABRIDGE_JOB_ENCRYPTION_KEY` and `DATABRIDGE_API_TOKENS` in the environment before starting. The Compose service binds to loopback port 3001 and stores job data in a named volume. Put it behind a TLS reverse proxy for browser access.

**Security gate:** the API requires role-based bearer tokens and verifies database TLS by default, but it still receives database credentials from the browser and has no SSO or token expiry. Keep it on a private network behind a TLS reverse proxy until SSO and managed credential references are implemented. CORS is not authentication.

## ⚙️ Configuration Options

### Environment Variables

Set these variables for the standalone backend and local Vite development:

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABRIDGE_JOB_ENCRYPTION_KEY` | Yes | - | 64-hex-character key used for AES-256-GCM encryption of credentials and migration configuration saved in job state. |
| `DATABRIDGE_DATA_DIR` | No | `.databridge-data` | Durable JSON job, checkpoint, and audit store. Use one server process only. |
| `HOST` | No | `127.0.0.1` | Standalone backend bind host. The container sets this to `0.0.0.0` internally. |
| `PORT` | No | `3001` | Standalone backend port. |
| `DATABRIDGE_API_TOKENS` | Yes, unless auth is disabled | - | Comma- or newline-separated `name:role[+role]:sha256hex` entries. Roles: `viewer`, `operator`, `approver`, `admin`. Only token hashes are stored. |
| `DATABRIDGE_AUTH_DISABLED` | No | `false` | `true` grants every request the admin role. Accepted only when the server binds to a loopback host; intended for local development. |
| `DATABRIDGE_ALLOWED_DB_HOSTS` | No | `localhost,127.0.0.0/8,::1` | Database hosts the API may connect to: hostnames, `*.suffix` wildcards, IP addresses, CIDR ranges, or `*` for any. Hostnames not listed must resolve only to allowed addresses. |
| `DATABRIDGE_RATE_LIMIT_PER_MINUTE` | No | `60` | Per-principal limit for connection-opening routes. |
| `DATABRIDGE_DB_TLS` | No | `verify` | Database transport: `verify` (TLS with certificate verification), `encrypt-only` (TLS without verification), or `disabled` (plaintext; local development only). |
| `DATABRIDGE_DB_TLS_CA_FILE` | No | system CAs | PEM CA bundle used to verify database certificates. |
| `CORS_ORIGINS` | No | empty | Comma-separated exact allowed origins for a separate browser frontend; same-origin requests are always allowed and wildcards are not supported. |
| `VITE_API_BASE_URL` | No | same origin | Frontend build-time API base URL for a separately hosted backend. |

### Transfer batch size

The frontend currently submits batches of 500 rows; the API applies a default of 500 and caps the configured size at 2,000 rows.

- **Default**: 500 rows
- **Maximum**: 2000 rows (capped by the API)

## Jobs, metrics, and audit

- Job state is persisted in `<DATABRIDGE_DATA_DIR>/state.json`; connection credentials and migration mappings are encrypted with AES-256-GCM and excluded from API responses and audit events.
- A checkpoint is saved after every destination batch commits. Resume uses a stable primary-key keyset cursor; source tables without a primary key are rejected.
- A process restart marks every interrupted job (`Validating`, `Ready`, `Queued`, `Running`, `Verifying`) as failed and retains its latest checkpoint. A job that was `Running` is flagged as having an in-doubt batch; on resume its first batch is replayed with `INSERT IGNORE` and the `job_in_doubt_batch_replayed` audit event records whether a target primary/unique key makes the replay idempotent. Without such a key, review the target for duplicates before resuming.
- Pause, cancel, and resume take effect at batch boundaries and require the `jobs:control` permission. Every audit event records the acting principal (or `system`).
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
- All three drivers honour `DATABRIDGE_DB_TLS`. The default `verify` mode requires TLS with certificate verification (MySQL `ssl.rejectUnauthorized`, PostgreSQL `ssl`, SQL Server `encrypt` without `trustServerCertificate`). Use `DATABRIDGE_DB_TLS_CA_FILE` for private CAs. The local Docker Compose MySQL fixtures need `encrypt-only` or `disabled`.
- SQL Server discovery uses a dedicated connection pool per request, so concurrent requests can never share or close another request's connection.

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
- **Database transport**: Keep `DATABRIDGE_DB_TLS=verify` outside local development. The backend logs a warning at startup when verification is relaxed.
- **Database targets**: Set `DATABRIDGE_ALLOWED_DB_HOSTS` to the exact database hosts or subnets the service may reach; the loopback default prevents the API from being used to probe internal networks.
- **Browser hardening**: The standalone server sends a Content-Security-Policy, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, a strict referrer policy, and HSTS when served over HTTPS.
- **Logs**: Monitor structured backend events for transfer failures, batch outcomes, and connection timeouts.
