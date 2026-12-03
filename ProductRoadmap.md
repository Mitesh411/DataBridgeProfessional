# DataBridge Professional Product Roadmap

## 1. Product Vision

Make database migration safer, faster, and more accessible for engineering and operations teams. DataBridge Professional should evolve from a guided MySQL/MariaDB migration utility into a governed, observable migration platform that supports repeatable planning, verified execution, recovery, and auditability.

### North Star

Enable teams to complete a verified data migration with less manual SQL, lower operational risk, and full visibility from discovery through post-transfer validation.

### Target Outcomes

- Reduce migration setup time.
- Prevent avoidable data loss and mapping errors.
- Detect migration drift before and after transfer.
- Give operators clear control over retries, pauses, and failures.
- Provide enterprise-grade security and audit evidence.
- Expand from MySQL/MariaDB transfer execution to a multi-engine migration platform.

## 2. Current Product Assessment

### Strengths

- Clear four-step migration workflow: connection, table selection, mapping, and transfer.
- Useful source/target table discovery and MySQL schema metadata.
- Drag-and-drop and automatic column mapping assistance.
- Literal-value and source-column binding types.
- Transfer queuing with reorder support.
- Foreign-key dependency checks and duplicate-key handling.
- Batched inserts, server-owned resumable jobs, checkpoints, audit events, and metrics.
- Read-only preflight with schema, mapping, uniqueness, dependency, and transfer-estimate findings.
- Post-transfer data quality verification with row-count reconciliation, key coverage, foreign-key validity, aggregate checksums, optional sampled-row comparison, downloadable JSON reports, and configurable drift policies (`advisory`, `require-approval`, `block-completion`).
- Multi-engine connection and discovery scaffolding with explicit unsupported-transfer guards.
- Existing architecture and API documentation.

### Product Gaps

1. **Not ready for public production**
   - A standalone backend and container deployment are available, but authentication and authorization are not implemented.
   - Credentials are sent in API request bodies and retained in browser state.
   - MySQL TLS and managed secret references are not enforced.

2. **Limited reliability**
   - Jobs now expose server-side progress, checkpoints, pause/cancel/resume controls, and run history.
   - The JSON job store is single-process only and is not suitable for multiple backend replicas.
   - A crash between target commit and checkpoint persistence can replay the last batch; recovery needs stronger idempotency guarantees.

3. **Insufficient validation and testing**
   - Read-only preflight now checks schema/mapping compatibility, key conflicts, foreign-key order, and approximate transfer estimates.
   - Table size/row estimates are metadata-based and unique-key checks are bounded; findings can require operator review.
   - Database-backed integration and end-to-end suites are still missing.
   - Unit tests and build/type validation are configured; production database behavior still needs broader automated coverage.

4. **Weak enterprise operations**
   - No persistent migration projects, versioned plans, or team workspaces.
   - No role-based access or governed approval workflow.
   - No rate limiting or workload controls.
   - Structured logs, metrics, and audit exports are available but not centralized.

5. **Limited database support**
   - MySQL/MariaDB transfer execution is implemented.
   - PostgreSQL and SQL Server have connection/discovery support only; transfers return `501`.
   - Oracle, Snowflake, and other warehouse targets remain unsupported.

6. **AI is not currently implemented**
   - Unused Gemini dependencies and environment references were removed in roadmap item 0.1.
   - Runtime code does not consume AI capabilities.
   - The current mapping assistant is deterministic; any future AI feature should remain advisory and follow the existing validation and operator-approval gates.

## 3. Strategic Priorities

| Priority | Strategic Outcome | Rationale |
|---|---|---|
| P0 | Production security and architecture | Enterprise adoption cannot proceed without authentication, isolation, secret management, and a deployable backend |
| P0 | Migration reliability and verification | Data correctness and resumability are the core product promise |
| P0 | Automated quality gates | Correctness must be demonstrable before and after transfer |
| P1 | Persistent project and run management | Users need repeatable migrations and audit-ready history |
| P1 | Optional AI-assisted mapping | AI may reduce setup effort after deterministic schema analysis exists |
| P1 | Enterprise integration | SSO, RBAC, secrets, webhooks, and observability enable teams |
| P2 | Multi-database transfer execution | Broader engine support expands the addressable market |
| P2 | Advanced collaboration | Teams need shared plans, review, approvals, and environments |

## 4. Recommended Delivery Roadmap

## Phase 0: Foundations and Risk Reduction

**Target horizon:** 0-6 weeks

### 0.2 Establish Test Baseline

- Node's test runner and `tsx` cover job persistence, API health/CORS behavior, preflight, verification, database helpers, and mapping intelligence.
- Add focused frontend component tests, disposable-database integration coverage, and browser end-to-end coverage.
- Add automated CI checks for type checking, tests, builds, and dependency auditing.

**Exit criteria**

- Critical behavior has focused unit coverage; real database and browser workflows remain unverified automatically.
- Add CI enforcement for the configured type-check, test, and build commands.
- A local and CI test procedure is documented.

## Phase 1: Security and Migration Reliability

**Target horizon:** 6-14 weeks

### 1.1 Authentication and Authorization

- Add sign-in using OIDC or SSO.
- Add users, roles, projects, and environment permissions.
- Define roles such as Viewer, Mapper, Operator, Approver, and Administrator.
- Protect every API endpoint.
- Never send database passwords from the browser in plaintext API bodies.

**Acceptance criteria**

- Anonymous API calls are rejected.
- Credentials and API sessions are isolated per user/project.
- Sensitive operations require authorization.
- Audit events identify the acting user.

### 1.2 Secure Credential Management

- Add encrypted credential records or integrations with Azure Key Vault, AWS Secrets Manager, or HashiCorp Vault.
- Store credential references rather than raw passwords in migration plans.
- Enforce TLS for database connections.
- Support certificate and SSH configuration for enterprise networks.
- Mask secrets in logs, exports, and API responses.

## Phase 2: Migration Confidence

**Target horizon:** 14-24 weeks

### 2.4 Persistent Projects and Run History

- Add saved migration projects.
- Store source/target environment references.
- Store mapping plans and job order.
- Add versioned plan revisions.
- Retain run history, logs, preflight reports, and verification results.
- Support cloning and rerunning a previous plan.

## Phase 3: AI-Assisted Operations

**Target horizon:** 24-36 weeks

### 3.1 AI Mapping Assistant

Use AI as an advisor, not an autonomous executor.

- Explain mapping candidates.
- Suggest transformations for names and types.
- Detect likely semantic mismatches.
- Recommend required literal values or filters.
- Generate human-readable migration summaries.

**Guardrails**

- AI output must include confidence and evidence.
- Human approval is required for schema-changing or data-changing actions.
- Deterministic validation remains the source of truth.
- Prompts and logs must exclude credentials and unnecessary row data.

### 3.2 AI Migration Analyst

- Summarize preflight risks and transfer failures.
- Compare source and target profiles.
- Recommend job ordering and batch sizing.
- Explain duplicate and foreign-key errors.
- Generate a post-migration report.

**Success metrics**

- Shorter mapping time.
- Higher mapping acceptance rate.
- Fewer repeated operator questions.
- No autonomous write operation based solely on AI output.

### 3.3 AI Governance

- Track model/provider, prompt version, and response metadata.
- Add opt-in or policy controls.
- Redact sensitive schema and data fields.
- Provide disablement for private or regulated environments.
- Add evaluation datasets and quality thresholds.

## Phase 4: Enterprise Scale and Ecosystem

**Target horizon:** 36+ weeks

### 4.1 Multi-Database Support

Implemented foundations:

- Engine selection and engine-specific default ports in the UI.
- PostgreSQL and SQL Server connection plus table, column, and foreign-key discovery.
- Dialect-specific identifier quoting and package drivers.
- Explicit `501` transfer guards for engines without a completed bulk-transfer adapter.

Remaining work:

1. PostgreSQL bulk transfer execution, keyset pagination, unique checks, and preflight.
2. SQL Server bulk transfer execution, keyset pagination, unique checks, and preflight.
3. Oracle and Snowflake/warehouse discovery and transfer adapters.
4. Engine-specific type mapping, TLS/SSL verification, authentication modes, and transaction semantics.

### 4.2 Team and Workflow Collaboration

- Shared workspaces and environments
- Mapping plan review and approval
- Change comments and annotations
- Run scheduling
- Environment promotion
- Webhooks and CI/CD integration
- Ticket and incident integrations

### 4.3 Advanced Transfer Capabilities

- Incremental and delta migration
- Change data capture
- Parallel table jobs with dependency-aware scheduling
- Configurable source and target batch size
- Row-level transformation plugins
- Date, encoding, and timezone transformations
- Upsert and merge strategies
- Snapshot and rollback plans where technically feasible

### 4.4 Enterprise Platform Features

- Tenant isolation
- Data residency controls
- Policy-based environments
- Cost and throughput forecasting
- Quota and concurrency controls
- Disaster recovery
- Backup and restore of migration state
- Audit export and retention policies

## 5. Workstream Summary

| Phase | Core Work | Primary Customer Value |
|---|---|---|
| 0 | Cleanup, tests, deployable backend | Trustworthy development and CI |
| 1 | Security, credentials, jobs, observability | Safe production operation |
| 2 | Dry runs, diffing, reconciliation | Migration confidence |
| 3 | AI mapping and analysis | Faster and safer setup |
| 4 | Databases, teams, scale | Enterprise readiness |

## 6. Product Metrics

### Adoption

- Activated migration projects per month
- Completed migrations per active project
- Wizard conversion from connection to transfer
- Mapping plan reuse rate

### Efficiency

- Median time to first successful transfer
- Mapping decisions per table
- AI mapping suggestion acceptance rate
- Median time from failure to recovery

### Reliability

- Transfer completion rate
- Retry success rate
- Checkpoint resume success rate
- Reconciliation pass rate
- Critical or blocking preflight findings per run

### Safety

- Data mismatch rate
- Duplicate or orphaned row rate
- Unauthorized access attempts
- Secret exposure findings
- Percentage of runs with audit evidence

### Engineering Quality

- Test coverage for critical mapping and transfer logic
- Change failure rate
- Mean time to detect and recover
- API and browser error rates

## 7. Current Delivery Backlog

This backlog is a current gap list; foundational items already delivered in Phases 0-2 are tracked as completed below.

1. Complete test-baseline coverage with disposable-database integration tests, browser tests, and CI enforcement.
2. Add authentication, authorization, managed credential references, and verified database TLS before public deployment.
3. Replace or evolve single-process JSON persistence before multi-instance operation.
4. Complete PostgreSQL and SQL Server transfer/preflight adapters before claiming multi-engine execution.

## 8. Key Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Direct database credentials handled by a web service | Credential compromise and misuse | Move credentials to secrets management and require scoped database users |
| AI suggestions are incorrect | Invalid mappings or data loss | Deterministic validation, confidence evidence, human approval, and no autonomous writes |
| Checkpoint and target commit are separate writes | A process failure can cause a batch to be replayed on resume | Require review after a crash and improve idempotency/reconciliation |
| Multi-database complexity | MySQL-specific assumptions can break other engines | Complete dialect-specific transfer adapters and engine tests |
| Monolithic frontend state | Slow delivery and regression risk | Extract components and introduce domain-level state management |
| Database and browser integration coverage is incomplete | Regressions may escape unit tests | Add disposable-database integration and end-to-end tests |
| Credential data in logs or requests | Security breach | Schema-level redaction, secret references, TLS, and audit review |

## 9. Architecture Evolution

The current architecture is:

```text
React SPA -> Vite adapter or standalone Express API
  -> shared API routes -> preflight and job worker
  -> MySQL/MariaDB transfer and single-process JSON job store
```

Future production architecture should add:

```text
React SPA
  -> Authenticated API boundary
  -> Migration Orchestrator
  -> Project and Run Store
  -> Validation Engine
  -> Job Queue
  -> Database Adapters
  -> Secrets Manager
  -> Audit and Metrics Stores
```

This separation enables authentication, resumable jobs, database isolation, observability, reconciliation, and future engine adapters.

## 10. Recommended MVP for a Secure Production Release

Public production exposure remains blocked until at least these gaps are addressed:

- OIDC/SSO authentication
- Role-based project access
- External credential references
- Verified database TLS and credential transport controls
- Project-level authorization and request protections
- Multi-instance-safe persistent job storage, if horizontal scaling is required
- Integration and end-to-end test coverage for production database workflows

The standalone backend, server-owned jobs, preflight, post-transfer data quality verification, audit events, metrics, and container documentation already exist. AI mapping remains optional and secondary to deterministic validation and operator approval.

## 11. Completed Roadmap Tasks

### ~~0.1 Remove Unsafe and Unused Scaffolding~~

~~- Remove or clearly scope unused Gemini dependencies and environment references until an AI feature is implemented.~~
~~- Remove unused `ConnectionDetails` and `TableItem` interfaces if they remain unreferenced.~~
~~- Replace placeholder application metadata and generic page titles.~~
~~- Add repository conventions for environment secrets and sample configuration.~~

~~**Exit criteria**~~

~~- No unused AI or secret scaffolding is misleading users.~~
~~- Production and development configuration are clearly separated.~~
~~- Repository documentation matches implemented features.~~

### ~~0.3 Introduce a Production Backend~~

~~- Port Vite middleware logic to a standalone Express, Fastify, or equivalent service.~~
~~- Split API, database, job, and credential responsibilities into clear modules.~~
~~- Add health, readiness, and liveness endpoints.~~
~~- Support deployed frontend and backend configurations.~~
~~- Document local development and production deployment separately.~~

~~**Exit criteria**~~

~~- A deployable backend runs outside Vite development mode.~~
~~- API contracts are generated or documented from types.~~
~~- Container and deployment assets are available.~~

### ~~1.3 Real Job Execution Model~~

~~- Add persistent migration jobs and run states:~~
~~  - Draft~~
~~  - Validating~~
~~  - Ready~~
~~  - Queued~~
~~  - Running~~
~~  - Paused~~
~~  - Failed~~
~~  - Completed~~
~~  - Cancelled~~
~~- Add server-side cancellation and pause support.~~
~~- Store checkpoints per table and job.~~
~~- Add resumable offset or primary-key keyset pagination.~~
~~- Make retry and rerun behavior explicit and idempotent.~~
~~- Separate transfer execution from the browser request lifetime.~~

~~**Success metrics**~~

~~- Transfers survive backend restart or network interruption.~~
~~- Operators can resume or retry without duplicate application where constraints allow.~~
~~- Failed jobs retain the exact checkpoint and failure reason.~~

### ~~1.4 Observability and Audit~~

~~- Emit structured logs for connection, validation, job, table, and row-level outcomes.~~
~~- Track source and target row counts, throughput, duration, failures, and skipped rows.~~
~~- Add durable audit events for configuration changes and run actions.~~
~~- Add metrics and alert hooks for Prometheus, OpenTelemetry, or the hosting platform.~~
~~- Provide exportable audit summaries.~~

### ~~2.1 Dry Runs and Preflight Checks~~

~~- Add read-only dry-run mode.~~
~~- Detect missing source or target tables.~~
~~- Detect missing, extra, incompatible, nullable, and default-mismatched columns.~~
~~- Detect primary and unique-key conflicts.~~
~~- Detect foreign-key cycles and incompatible job order.~~
~~- Estimate transfer size and runtime.~~
~~- Produce actionable blocking and warning findings.~~

~~**Acceptance criteria**~~

~~- A run cannot execute known-blocking findings unless explicitly approved.~~
~~- Preflight report includes source/target evidence and remediation guidance.~~

### ~~2.2 Schema Diff and Mapping Intelligence~~

~~Implemented deterministic foundations:~~

~~- Generate source/target schema diffs for added, removed, and changed columns.~~
~~- Suggest mappings from names, type families, comments, primary keys, and foreign keys.~~
~~- Display confidence, evidence, and `none`/`review`/`blocking` conversion risk.~~
~~- Require explicit accept/reject decisions and support bulk acceptance.~~
~~- Support bulk rejection and per-suggestion decisions.~~
~~- Persist operator-approved mappings only for an exact, opt-in source/target engine/database/table scope.~~
~~- Keep deterministic suggestions separate from AI; learned decisions never execute writes or bypass preflight validation.~~

### ~~2.3 Data Quality Verification~~

~~- Add post-transfer reconciliation:~~
~~  - Source row count~~
~~  - Target row count~~
~~  - Inserted, skipped, failed, and updated rows~~
~~  - Primary and unique-key coverage~~
~~  - Foreign-key validity~~
~~  - Aggregate checksum or hash validation~~
~~- Add optional sampled-row comparison.~~
~~- Report drift and unresolved mismatches.~~
~~- Add configurable verification policies that block completion or require approval.~~

~~**Success metrics**~~

~~- Fewer duplicate, orphaned, or missing rows.~~
~~- Operators can prove transfer completeness.~~
~~- Mapping defects are detected before irreversible execution.~~
