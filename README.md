# DataBridge Professional

DataBridge Professional is a React and Node.js migration workspace for configuring MySQL/MariaDB data transfers. It provides a guided four-step UI, server-owned migration jobs, read-only preflight checks, schema diffing, mapping suggestions, post-transfer verification, role-based API access, and job-level audit and metrics.

**Audience:** database engineers, migration operators, and developers maintaining the application.

## Features

- Four-step migration workflow: database connection, table selection, column mapping, and transfer.
- Source/target table discovery and schema previews.
- Drag-and-drop and fixed-value column mappings.
- Deterministic schema diffs and ranked mapping suggestions with confidence and conversion-risk evidence.
- Individual, bulk, and opt-in mapping decisions remembered per exact source/target engine, host, database, and table.
- Read-only preflight reports for missing tables or columns, key conflicts, foreign-key order, type/nullability/default risks, and transfer estimates.
- Post-transfer data quality verification with row counts, key coverage, foreign-key orphan checks, aggregate SHA-256 XOR checksums, optional sampled-row comparison, downloadable JSON reports, and configurable drift policies (`advisory`, `require-approval`, `block-completion`).
- Server-owned MySQL/MariaDB jobs with batched inserts, checkpoints, pause, cancel, and resume controls, plus a CLI migration runner for two separate MySQL databases.
- Durable JSON job/audit storage, Prometheus metrics, audit export, liveness probes, and readiness probes.
- Role-based bearer-token API access (`viewer`, `operator`, `approver`, `admin`), approver-only overrides, and the acting principal recorded on every audit event.
- Origin and content-type checks, per-principal rate limiting, a database host allow-list, verified database TLS by default, and browser security headers.
- Crash recovery that replays an in-doubt batch with `INSERT IGNORE` and audits whether the replay is idempotent.
- Standalone Express backend plus a Vite development adapter.
- PostgreSQL and SQL Server connection, table, column, and foreign-key discovery; transfer execution is not yet enabled for them.

## Functional Flow

The diagram follows a migration from connection setup through mapping, preflight, background execution, and job monitoring. Vite development and the standalone Express server both mount the same API routes.

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart TD
    Operator(("Migration operator"))
    subgraph Client["Browser application"]
        Wizard["React migration wizard"]
        MapLogic["Schema diff and mapping suggestions"]
        LocalMappings[("Approved mappings in local storage")]
    end
    subgraph Runtime["API runtime"]
        RuntimeChoice["Vite adapter or standalone Express"]
        AuthGate["Origin, token, role, and rate-limit gate"]
        Denied["Rejected with 401, 403, 415, or 429"]
        SharedApi["Shared API routes"]
        Discovery["Connection and schema discovery"]
        Preflight["Read-only preflight"]
        EngineGate["Transfer engine supported"]
        Review["Review current findings"]
        StartRequest["Submit plan and current approval"]
        ServerGate["Server repeats preflight"]
        Queue["Queued migration job"]
        Worker["Background batch worker"]
        Status["Job status and controls"]
        Unsupported["PostgreSQL and SQL Server transfer returns 501"]
        ExpressHealth["Standalone Express health handlers"]
    end
    subgraph Persistence["Local persistence and databases"]
        JobStore[("JSON jobs, encrypted config and cursors, audit")]
        SourceDb[("MySQL or MariaDB source")]
        TargetDb[("MySQL or MariaDB target")]
    end
    subgraph Observability["Health and observability"]
        Health["Liveness and readiness probes"]
        Metrics["Prometheus metrics endpoint"]
        Audit["Audit export endpoint"]
    end

    Operator --> Wizard
    Wizard -->|"Bearer token"| RuntimeChoice
    RuntimeChoice --> AuthGate
    AuthGate -->|"Allowed"| SharedApi
    AuthGate -->|"Denied"| Denied
    SharedApi -->|"Allow-listed hosts over TLS"| Discovery
    Discovery --> Wizard
    Wizard --> MapLogic
    MapLogic --> LocalMappings
    LocalMappings --> MapLogic
    MapLogic --> Wizard
    Wizard --> Preflight
    Preflight --> EngineGate
    EngineGate -->|"MySQL or MariaDB"| Review
    EngineGate -->|"PostgreSQL or SQL Server"| Unsupported
    Review -->|"clear or approved"| StartRequest
    Review -->|"decline or edit plan"| Wizard
    StartRequest --> SharedApi
    SharedApi --> ServerGate
    ServerGate -->|"Clear or approved"| Queue
    ServerGate -->|"New or unapproved blockers"| Review
    Review -->|"approve current fingerprint"| StartRequest
    Queue --> Worker
    Worker -->|"Keyset reads"| SourceDb
    Worker -->|"Committed batches"| TargetDb
    Worker -->|"Persist progress"| JobStore
    Worker --> Status
    Wizard -->|"Poll or control job"| Status
    Status --> JobStore
    SharedApi --> Metrics
    Metrics --> JobStore
    SharedApi --> Audit
    Audit --> JobStore
    Health --> ExpressHealth
    ExpressHealth --> RuntimeChoice
```

PostgreSQL and SQL Server support connection and schema discovery only. Transfer preflight and execution currently support MySQL and MariaDB. Every `/api` request passes the authentication gate; health probes do not. Job configurations are encrypted at rest; the JSON job store is single-process.

See the detailed [application architecture and component relationships](.github/modernize/assessment/engines/facts/architecture-diagram.md).

## Installation

### Prerequisites

- Node.js 18 or newer
- npm 9 or newer
- Access to source and destination MySQL/MariaDB databases for transfer execution

### Local setup

From the repository root:

```powershell
npm install
Copy-Item .env.example .env.local
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Set the generated 64-character hexadecimal value as `DATABRIDGE_JOB_ENCRYPTION_KEY` in `.env.local`.

Configure API access in `.env.local`. For a local-only dev server (bound to `127.0.0.1`) you may set `DATABRIDGE_AUTH_DISABLED=true`; otherwise generate a token and store only its hash:

```powershell
node -e "const c=require('node:crypto');const t=c.randomBytes(32).toString('base64url');console.log('token:',t);console.log('hash: ',c.createHash('sha256').update(t).digest('hex'))"
```

Set `DATABRIDGE_API_TOKENS=local-admin:admin:<hash>` and paste the token into the **API access token** field in the app header. For local Docker MySQL fixtures, also set `DATABRIDGE_DB_TLS=encrypt-only` (the default `verify` requires a trusted database certificate).

Start the Vite application:

```powershell
npm run dev
```

Open `http://localhost:3000` (the dev server binds to `127.0.0.1` only).

To run the standalone API and app instead:

```powershell
npm run build
npm start
```

The standalone service defaults to `http://127.0.0.1:3001`.

## Usage

### Create a migration plan

1. On **Database Connection**, select an engine and enter the source and destination credentials.
2. Test both connections.
3. On **Table Listing**, select source and target tables.
4. On **Column Mapping**, bind source columns or fixed/literal values to target columns.
5. Review schema diffs and mapping suggestions, then accept or reject them as needed.
6. Add mappings to the transfer queue when migrating more than one table; reorder jobs for foreign-key dependencies.
7. On **Data Transfer**, run the read-only preflight, review blockers, and start or resume the server-owned job.

### Standalone backend

Run the backend with watch mode:

```powershell
npm run dev:backend
```

Every `/api/*` call requires `Authorization: Bearer <token>`; health probes are unauthenticated. Roles: `viewer` (read jobs and metrics), `operator` (discovery, run/control jobs, re-run verification), `approver` (approve blockers and verification drift), and `admin` (everything, including audit export).

Useful endpoints:

- `GET /health/live`
- `GET /health/ready`
- `POST /api/preflight`
- `POST /api/mapped-transfer`
- `GET /api/migration-jobs`
- `GET /api/migration-jobs/:id`
- `POST /api/migration-jobs/:id/pause`
- `POST /api/migration-jobs/:id/cancel`
- `POST /api/migration-jobs/:id/resume`
- `GET /api/migration-jobs/:id/verification`
- `POST /api/migration-jobs/:id/verify`
- `POST /api/migration-jobs/:id/approve-verification`
- `GET /api/metrics`
- `GET /api/audit-export`

See the [OpenAPI 3.1 specification](docs/openapi.yaml) for the machine-readable API contract. It can be opened in a compatible Swagger UI or editor; this repository does not host a Swagger UI. The [API reference](docs/api-reference.md) provides additional operational notes.

### Container

Set `DATABRIDGE_JOB_ENCRYPTION_KEY` and `DATABRIDGE_API_TOKENS` in the environment (plus `DATABRIDGE_ALLOWED_DB_HOSTS` for your database hosts), then run:

```powershell
docker compose up --build
```

Compose publishes the service only on `127.0.0.1:3001` and stores job state in a named volume.

## How to Run Locally

Use this local setup to spin up two separate MySQL 8.0 instances (**Source Database** and **Destination Database**) and execute a full preflight, batched transfer, and post-transfer verification via either the CLI runner or the DataBridge web UI.

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart TD
    Dev(("Developer"))
    Env["Configure .env and .env.local secrets, API access, and DB TLS mode"]
    Compose["docker compose -f compose.mysql.yaml up -d"]

    subgraph LocalDbs["Separate Local MySQL 8.0 Instances"]
        SourceInit["db/source/init.sql"]
        SourceMysql[("Source Database: 127.0.0.1:3307 / source_db")]
        DestInit["db/destination/init.sql"]
        DestMysql[("Destination Database: 127.0.0.1:3308 / destination_db")]
    end

    subgraph CliFlow["Option A: CLI Migration Runner"]
        PlanFile["db/migration-plan.json"]
        DryRun["npm run migrate:dry-run"]
        RunMigrate["npm run migrate"]
        MigrateEngine["backend/migrate.ts"]
    end

    subgraph UiFlow["Option B: Web UI Wizard"]
        StartUi["npm run dev (port 3000) or npm start (port 3001)"]
        WizardSteps["Connect -> Select Tables -> Map Columns -> Transfer"]
        ApiRoutes["Shared /api/* endpoints"]
    end

    subgraph QualityGates["Validation and Verification"]
        PreflightGate["Read-only Preflight (backend/preflight.ts)"]
        BatchTransfer["Keyset-Paginated Transactional Batches"]
        VerifyGate["Post-Transfer Verification (backend/verification.ts)"]
        ReportOut["JSON Verification Report and Drift Policy Gate"]
    end

    Dev --> Env
    Env --> Compose
    Compose --> SourceInit
    Compose --> DestInit
    SourceInit -->|"Seeds customers, products, orders, order_items"| SourceMysql
    DestInit -->|"Creates empty target_* schema"| DestMysql

    Dev -->|"CLI workflow"| PlanFile
    PlanFile --> DryRun
    DryRun -->|"Preflight only"| PreflightGate
    PlanFile --> RunMigrate
    RunMigrate --> MigrateEngine
    MigrateEngine --> PreflightGate

    Dev -->|"Browser workflow"| StartUi
    StartUi --> WizardSteps
    WizardSteps --> ApiRoutes
    ApiRoutes --> PreflightGate

    PreflightGate -->|"Reads metadata"| SourceMysql
    PreflightGate -->|"Reads metadata"| DestMysql
    PreflightGate -->|"No unapproved blockers"| BatchTransfer
    BatchTransfer -->|"Keyset SELECT"| SourceMysql
    BatchTransfer -->|"Parameterized INSERT / INSERT IGNORE"| DestMysql
    BatchTransfer --> VerifyGate
    VerifyGate -->|"Row counts, keys, FKs, checksums, samples"| SourceMysql
    VerifyGate -->|"Row counts, keys, FKs, checksums, samples"| DestMysql
    VerifyGate --> ReportOut
```

### Step-by-step local run

1. **Install dependencies and create local environment files**:

```powershell
npm install
Copy-Item .env.example .env.local
Copy-Item .env.example .env
```

2. **Generate an encryption key and configure local database passwords**:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Set `DATABRIDGE_JOB_ENCRYPTION_KEY` and either `DATABRIDGE_API_TOKENS` or `DATABRIDGE_AUTH_DISABLED=true` in `.env.local`, and set `SOURCE_DB_PASSWORD`, `MYSQL_SOURCE_ROOT_PASSWORD`, `DEST_DB_PASSWORD`, and `MYSQL_DEST_ROOT_PASSWORD` in `.env` (or your shell environment). The local containers use self-signed certificates, so set `DATABRIDGE_DB_TLS=encrypt-only` in both files. The default database allow-list (`localhost,127.0.0.0/8,::1`) already covers the local containers. Never commit `.env` or `.env.local`.

3. **Start the two separate MySQL databases**:

```powershell
docker compose -f compose.mysql.yaml up -d
```

- **Source Database**: `127.0.0.1:3307`, database `source_db`, seeded with `customers`, `products`, `orders`, and `order_items` via [db/source/init.sql](db/source/init.sql).
- **Destination Database**: `127.0.0.1:3308`, database `destination_db`, initialized with `target_customers`, `target_products`, `target_orders`, and `target_order_items` via [db/destination/init.sql](db/destination/init.sql).

4. **Run the migration via CLI** (uses [db/migration-plan.json](db/migration-plan.json)):

```powershell
npm run migrate:dry-run
npm run migrate
```

5. **Or run the migration via the Web UI**:

```powershell
npm run dev
```

Open `http://localhost:3000`, enter the Source (`127.0.0.1:3307`, `source_db`) and Destination (`127.0.0.1:3308`, `destination_db`) connections, map tables/columns, run read-only preflight, start the transfer, and review or download the post-transfer verification report.

6. **Tear down local MySQL containers when finished**:

```powershell
docker compose -f compose.mysql.yaml down -v
```

## Configuration

The `.env.example` template defines:

- `DATABRIDGE_JOB_ENCRYPTION_KEY`: Required 64-character hexadecimal key for encrypted credentials and migration configuration.
- `DATABRIDGE_DATA_DIR`: Optional job, checkpoint, and audit directory. Default: `.databridge-data`.
- `HOST`: Standalone listener host. Default: `127.0.0.1`.
- `PORT`: Standalone listener port. Default: `3001`.
- `DATABRIDGE_API_TOKENS`: Required (unless auth is disabled). Comma- or newline-separated `name:role[+role]:sha256hex` entries; only token hashes are stored.
- `DATABRIDGE_AUTH_DISABLED`: `true` grants admin to every request. Allowed only when the server binds to a loopback host. Default: `false`.
- `DATABRIDGE_ALLOWED_DB_HOSTS`: Database hosts the API may connect to (hostnames, `*.suffix`, IPs, CIDRs, or `*`). Default: `localhost,127.0.0.0/8,::1`.
- `DATABRIDGE_RATE_LIMIT_PER_MINUTE`: Per-principal limit for connection-opening routes. Default: `60`.
- `DATABRIDGE_DB_TLS`: `verify` (default), `encrypt-only`, or `disabled` for MySQL, PostgreSQL, and SQL Server connections.
- `DATABRIDGE_DB_TLS_CA_FILE`: Optional PEM CA bundle for verifying database certificates.
- `CORS_ORIGINS`: Exact comma-separated browser origins for a separately hosted frontend. Same-origin requests are always allowed.
- `VITE_API_BASE_URL`: Frontend build-time API origin. Leave empty for same-origin hosting.
- `SOURCE_DB_HOST`, `SOURCE_DB_PORT`, `SOURCE_DB_NAME`, `SOURCE_DB_USER`, `SOURCE_DB_PASSWORD`, `MYSQL_SOURCE_ROOT_PASSWORD`: Source MySQL instance settings used by `compose.mysql.yaml` and `npm run migrate`.
- `DEST_DB_HOST`, `DEST_DB_PORT`, `DEST_DB_NAME`, `DEST_DB_USER`, `DEST_DB_PASSWORD`, `MYSQL_DEST_ROOT_PASSWORD`: Destination MySQL instance settings used by `compose.mysql.yaml` and `npm run migrate`.

Keep `.env.local`, the encryption key, and API tokens out of source control. Keep the key stable across restarts or saved jobs cannot be decrypted. If an earlier copy of `.env.example` was used to create your local files, rotate the encryption key and database passwords: older templates shipped sample values.

## Tech Stack

- React 19
- TypeScript
- Vite
- Tailwind CSS
- Motion
- Lucide React
- Node.js
- Express
- `mysql2/promise`
- `pg`
- `mssql`
- Docker and Docker Compose

## Validation

```powershell
npm run lint
npm test
npm run build
npm run preview
```

The current test suite covers job persistence and restart recovery, API authentication/RBAC/origin/content-type/rate-limit gates, the database host allow-list and TLS modes, verification-policy locking, in-doubt batch replay, standalone health/CORS/security headers, preflight rules (including foreign-key source identity), post-transfer data quality verification, programmatic/CLI migration execution, and deterministic mapping intelligence. API tests use an in-memory MySQL test double; no live database integration suite is configured.

## Known Gaps and Safety Notes

- Authentication uses static role-based API tokens; SSO/OIDC, token expiry, and per-user sessions are not implemented.
- Database credentials are still entered in the browser and forwarded to the API; credential references/secret-manager integration is not implemented.
- The JSON store is single-process and is not suitable for horizontally scaled replicas.
- PostgreSQL and SQL Server support discovery but do not yet support mapped transfer execution or engine-specific preflight.
- Oracle, Snowflake, and other warehouse targets are not implemented.
- Post-transfer reconciliation is implemented for MySQL/MariaDB with row counts, key coverage, foreign-key validity, aggregate checksums, optional sampled-row comparison, and configurable drift policies.
- After a crash between a committed target batch and checkpoint persistence, resume replays that batch with `INSERT IGNORE`. This is idempotent only when the target has a mapped primary or unique key; the audit log records which case applied.
- Database integration and browser end-to-end suites are not configured.
- No license file is currently included.

## Contributing

Contributions should follow the repository rules in [AGENTS.md](AGENTS.md).

Before submitting a change:

1. Read the relevant frontend, API, database, type, and documentation files.
2. Keep credentials and secrets out of source control and logs.
3. Update affected API documentation and shared types.
4. Add focused tests for behavior changes.
5. Run `npm run lint`, `npm test`, and `npm run build`.
6. Include UI screenshots for visible workflow changes.

## Notes

- Use disposable databases for API and transfer testing.
- Do not expose the standalone backend publicly until SSO and managed credential references are implemented; keep it behind a TLS reverse proxy on a private network.
- Browse the [documentation index](docs/index.md) for architecture, development, operations, and API references.
- Review [ProductRoadmap.md](ProductRoadmap.md) for completed foundations and remaining roadmap work.
