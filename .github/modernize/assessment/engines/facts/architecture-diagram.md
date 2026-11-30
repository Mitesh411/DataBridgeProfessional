# Architecture Diagram

DataBridge Professional is a browser-based migration workspace backed by a shared HTTP API that runs either in Vite development middleware or as a standalone Express service. The diagrams show the application boundaries and the main interactions from setup through persisted migration execution.

## Application Architecture

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart TD
    Browser(("Web browser"))
    subgraph ClientApp["Presentation layer"]
        ReactApp["React 19 and TypeScript wizard"]
        MappingLogic["Schema diff and mapping suggestions"]
        MappingStore[("Browser local storage")]
    end
    subgraph HttpApi["HTTP API layer"]
        ViteAdapter["Vite development adapter"]
        ExpressServer["Standalone Express server"]
        SharedRoutes["Shared API middleware"]
        PreflightCheck["Read-only preflight"]
        MigrationWorker["Background migration worker"]
        ObservabilityApi["Metrics and audit routes"]
        HealthRoutes["Standalone health routes"]
    end
    subgraph DataLayer["Persistence and database layer"]
        JobStore[("JSON jobs and audit store")]
        MysqlSource[("MySQL or MariaDB source")]
        MysqlTarget[("MySQL or MariaDB target")]
        PostgresDb[("PostgreSQL discovery")]
        SqlServerDb[("SQL Server discovery")]
    end

    Browser --> ReactApp
    ReactApp --> MappingLogic
    MappingLogic --> MappingStore
    MappingStore --> MappingLogic
    ReactApp --> ViteAdapter
    ReactApp --> ExpressServer
    ViteAdapter --> SharedRoutes
    ExpressServer --> SharedRoutes
    ExpressServer --> HealthRoutes
    SharedRoutes --> PreflightCheck
    SharedRoutes --> MigrationWorker
    SharedRoutes --> ObservabilityApi
    SharedRoutes -->|"connection and discovery"| PostgresDb
    SharedRoutes -->|"connection and discovery"| SqlServerDb
    SharedRoutes -->|"connection and discovery"| MysqlSource
    PreflightCheck -->|"read-only checks"| MysqlSource
    PreflightCheck -->|"read-only checks"| MysqlTarget
    MigrationWorker -->|"keyset reads"| MysqlSource
    MigrationWorker -->|"batch writes"| MysqlTarget
    MigrationWorker --> JobStore
    ObservabilityApi --> JobStore
```

### Technology Stack Summary

| Layer | Technology | Version | Purpose |
|---|---|---|---|
| Browser UI | React | 19 | Four-step migration workflow and job monitoring |
| Browser language | TypeScript | ~5.8.2 | Typed UI, shared API models, and server code |
| Frontend build and development | Vite | ^6.2.0 | SPA build and API middleware adapter |
| UI styling | Tailwind CSS | ^4.1.14 | Responsive application styling |
| Standalone API | Node.js and Express | Node.js 18+; Express ^5.3.0 | Production-process HTTP API and health checks |
| MySQL access | mysql2/promise | ^3.20.0 | MySQL and MariaDB discovery, preflight, and transfer |
| PostgreSQL discovery | pg | ^8.23.1 | Connection and schema discovery |
| SQL Server discovery | mssql | ^12.8.3 | Connection and schema discovery |
| Durable job state | JSON files | Application-managed | Persist jobs, checkpoints, and audit events |
| Container packaging | Docker Compose | Project configuration | Local service deployment and persistent volume |

### Data Storage & External Services

The standalone backend persists migration jobs, audit events, checkpoints, and encrypted connection/mapping configuration as JSON under `.databridge-data` or `DATABRIDGE_DATA_DIR`; keyset cursor values are encrypted separately. MySQL and MariaDB are supported for read-only preflight and batched transfer execution. PostgreSQL and SQL Server currently support connection and metadata discovery only. Accepted mapping suggestions are optionally stored in browser local storage, scoped to the exact source and target engine, database, and table pair. No external API or message broker is required.

### Key Architectural Decisions

- One shared API middleware serves both Vite development and the standalone Express backend.
- Transfer execution is server-owned and uses queued jobs, keyset pagination, and committed-batch checkpoints; job persistence is single-process JSON storage.
- Preflight is read-only, and blocking overrides must match the current report fingerprint and are audited.

## Component Relationships

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart LR
    subgraph cPresentation["Presentation"]
        cWizard["Migration wizard"]
        cConnection["Connection step"]
        cTables["Table selection step"]
        cMapping["Column mapping step"]
        cTransfer["Transfer and monitoring step"]
        cMappingLogic["Mapping intelligence"]
        cApiClient["Frontend API URL helper"]
    end
    subgraph cRuntime["HTTP and application services"]
        cVite["Vite API adapter"]
        cExpress["Standalone Express server"]
        cRoutes["Shared API routes"]
        cPreflight["Preflight service"]
        cWorker["Job queue and transfer worker"]
        cDatabase["Database connection adapters"]
        cJobStore["Job, checkpoint, and audit store"]
        cObservability["Metrics and audit handlers"]
        cHealth["Standalone health probes"]
    end

    cWizard --> cConnection
    cWizard --> cTables
    cWizard --> cMapping
    cWizard --> cTransfer
    cMapping --> cMappingLogic
    cConnection --> cApiClient
    cTables --> cApiClient
    cMapping --> cApiClient
    cTransfer --> cApiClient
    cApiClient --> cVite
    cApiClient --> cExpress
    cVite --> cRoutes
    cExpress --> cRoutes
    cRoutes --> cPreflight
    cRoutes --> cWorker
    cRoutes --> cDatabase
    cRoutes --> cJobStore
    cRoutes --> cObservability
    cExpress --> cHealth
    cPreflight --> cDatabase
    cWorker --> cDatabase
    cWorker --> cJobStore
    cObservability --> cJobStore
```

### Component Inventory

| Component | Layer | Type | Responsibility |
|---|---|---|---|
| Migration wizard | Presentation | React application | Owns workflow state and coordinates the four migration steps |
| Connection step | Presentation | UI feature | Tests source and destination credentials |
| Table selection step | Presentation | UI feature | Lists tables and requests schema and foreign-key metadata |
| Column mapping step | Presentation | UI feature | Displays schema differences, suggestions, and source or literal bindings |
| Mapping intelligence | Presentation | TypeScript module | Produces deterministic schema diffs and ranked suggestions |
| Transfer and monitoring step | Presentation | UI feature | Runs preflight, starts jobs, polls status, and requests controls |
| Frontend API URL helper | Presentation | TypeScript utility | Builds same-origin or configured API URLs |
| Vite API adapter | HTTP runtime | Development adapter | Mounts shared API routes in Vite development and preview |
| Standalone Express server | HTTP runtime | Server entry point | Applies CORS policy, exposes health checks, and mounts shared routes |
| Shared API routes | Application services | HTTP middleware | Validates requests, handles discovery and job operations, and formats responses |
| Preflight service | Application services | Validation service | Checks mappings and constraints without changing database data |
| Job queue and transfer worker | Application services | Background execution | Processes MySQL and MariaDB batches and applies pause, cancel, and resume |
| Database connection adapters | Data access | Database integration | Opens and closes supported engine connections and performs discovery or transfer queries |
| Job, checkpoint, and audit store | Infrastructure | JSON persistence | Stores job records, audit events, and encrypted configuration and cursor values |
| Metrics and audit handlers | Infrastructure | HTTP handlers | Exposes Prometheus metrics and the downloadable audit export |
| Standalone health probes | Infrastructure | HTTP handlers | Exposes process liveness and job-store readiness |
