# DataBridge Professional

DataBridge Professional is a React and Node.js migration workspace for configuring MySQL/MariaDB data transfers. It provides a guided four-step UI, server-owned migration jobs, read-only preflight checks, schema diffing, mapping suggestions, and job-level audit and metrics.

**Audience:** database engineers, migration operators, and developers maintaining the application.

## Features

- Four-step migration workflow: database connection, table selection, column mapping, and transfer.
- Source/target table discovery and schema previews.
- Drag-and-drop and fixed-value column mappings.
- Deterministic schema diffs and ranked mapping suggestions with confidence and conversion-risk evidence.
- Individual, bulk, and opt-in project-scoped mapping decisions.
- Read-only preflight reports for missing tables or columns, key conflicts, foreign-key order, type/nullability/default risks, and transfer estimates.
- Server-owned MySQL/MariaDB jobs with batched inserts, checkpoints, pause, cancel, and resume controls.
- Durable JSON job/audit storage, Prometheus metrics, audit export, liveness probes, and readiness probes.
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
    Wizard --> RuntimeChoice
    RuntimeChoice --> SharedApi
    SharedApi --> Discovery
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

PostgreSQL and SQL Server support connection and schema discovery only. Transfer preflight and execution currently support MySQL and MariaDB. Job configurations are encrypted at rest; the JSON job store is single-process.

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

Start the Vite application:

```powershell
npm run dev
```

Open `http://localhost:3000`.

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
- `GET /api/metrics`
- `GET /api/audit-export`

See the [OpenAPI 3.1 specification](docs/openapi.yaml) for the machine-readable API contract. It can be opened in a compatible Swagger UI or editor; this repository does not host a Swagger UI. The [API reference](docs/api-reference.md) provides additional operational notes.

### Container

Set `DATABRIDGE_JOB_ENCRYPTION_KEY` in the environment, then run:

```powershell
docker compose up --build
```

Compose publishes the service only on `127.0.0.1:3001` and stores job state in a named volume.

## Configuration

The `.env.example` template defines:

- `DATABRIDGE_JOB_ENCRYPTION_KEY`: Required 64-character hexadecimal key for encrypted credentials and migration configuration.
- `DATABRIDGE_DATA_DIR`: Optional job, checkpoint, and audit directory. Default: `.databridge-data`.
- `HOST`: Standalone listener host. Default: `127.0.0.1`.
- `PORT`: Standalone listener port. Default: `3001`.
- `CORS_ORIGINS`: Exact comma-separated browser origins for a separately hosted frontend.
- `VITE_API_BASE_URL`: Frontend build-time API origin. Leave empty for same-origin hosting.

Keep `.env.local` and the encryption key out of source control. Keep the key stable across restarts or saved jobs cannot be decrypted.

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

The current test suite covers job persistence, standalone health/CORS behavior, preflight rules, database identifier/port behavior, and deterministic mapping intelligence.

## Known Gaps and Safety Notes

- The API has no authentication or authorization and forwards database credentials from the browser.
- MySQL and database TLS options are not fully managed; use the service only on a trusted network until security work is complete.
- The JSON store is single-process and is not suitable for horizontally scaled replicas.
- PostgreSQL and SQL Server support discovery but do not yet support mapped transfer execution or engine-specific preflight.
- Oracle, Snowflake, and other warehouse targets are not implemented.
- Post-transfer reconciliation is not implemented.
- A crash between a committed target batch and checkpoint persistence may require manual review before resume.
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
- Do not expose the standalone backend publicly until authentication, authorization, credential management, and MySQL/database TLS are implemented.
- Browse the [documentation index](docs/index.md) for architecture, development, operations, and API references.
- Review [ProductRoadmap.md](ProductRoadmap.md) for completed foundations and remaining roadmap work.
