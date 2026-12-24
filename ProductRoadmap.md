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
- Role-based bearer-token API access with approver-only overrides, actor-attributed audit events, origin/content-type checks, rate limiting, a database host allow-list, and verified database TLS by default.
- Crash recovery that detects in-doubt batches and replays them idempotently where the target has a unique key.
- Multi-engine connection and discovery scaffolding with explicit unsupported-transfer guards.
- Existing architecture and API documentation.

### Product Gaps

1. **Not ready for public production**
   - A standalone backend and container deployment are available with role-based API-token authentication, origin/content-type checks, rate limiting, a database host allow-list, and verified database TLS by default.
   - SSO/OIDC, token expiry, and per-user sessions are not implemented.
   - Credentials are sent in API request bodies and retained in browser state; managed secret references are not implemented.

2. **Limited reliability**
   - Jobs now expose server-side progress, checkpoints, pause/cancel/resume controls, and run history.
   - The JSON job store is single-process only and is not suitable for multiple backend replicas.
   - A crash between target commit and checkpoint persistence is now detected and the in-doubt batch is replayed with `INSERT IGNORE`; this is exactly-once only when the target has a mapped primary/unique key.

3. **Insufficient validation and testing**
   - Read-only preflight now checks schema/mapping compatibility, key conflicts, foreign-key order, and approximate transfer estimates.
   - Table size/row estimates are metadata-based and unique-key checks are bounded; findings can require operator review.
   - Database-backed integration and end-to-end suites are still missing.
   - Unit tests and build/type validation are configured; production database behavior still needs broader automated coverage.

4. **Weak enterprise operations**
   - No persistent migration projects, versioned plans, or team workspaces.
   - Static roles (viewer, operator, approver, admin) gate API actions and approvals; there are no projects, environment-scoped permissions, or multi-step approval workflows.
   - Per-principal rate limiting covers connection-opening routes; there are no workload quotas or concurrency controls.
   - Structured logs, metrics, and audit exports are available but not centralized.

5. **Limited database support**
   - MySQL/MariaDB transfer execution is implemented.
   - PostgreSQL and SQL Server have connection/discovery support only; transfers return `501`.
   - Oracle, Snowflake, and other warehouse targets remain unsupported.

6. **AI is not currently implemented**
   - Unused Gemini dependencies and environment references were removed in roadmap item 0.1.
   - Runtime code does not consume AI capabilities.
   - The current mapping assistant is deterministic; any future AI feature should remain advisory and follow the existing validation and operator-approval gates.

### Target Personas

| Persona | Primary Job to Be Done | Key Pain Today |
|---|---|---|
| Database Administrator (DBA) | Move data between environments without corrupting production | Manual SQL scripts, no repeatable plan, weak verification evidence |
| Data / Platform Engineer | Automate migrations inside CI/CD and infrastructure pipelines | UI-only workflow is hard to version, review, and run headless |
| Migration Operator | Execute, monitor, and recover long-running transfers | Limited alerting, unclear remediation for failures |
| Change Approver / Compliance Lead | Approve risky changes and prove what happened | Audit evidence is not tied to identity, sign-off, or retention policy |
| Engineering Manager | Plan cutovers and report migration status to stakeholders | No cutover plan, forecast, or executive summary |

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

### 0.4 Customer Discovery and Problem Validation

**Priority:** P0 · **Owner:** Product · **Personas:** All

- Interview 8-12 target users across the DBA, Data Engineer, Operator, and Approver personas.
- Validate the top three migration scenarios (environment refresh, platform re-host, engine change) and rank them by frequency and pain.
- Document the ideal customer profile, jobs to be done, and buying triggers.
- Establish a recurring customer advisory group for roadmap review each quarter.

**Exit criteria**

- A validated persona and scenario brief is published in `docs/`.
- Every P0/P1 roadmap item is traced to at least one validated customer problem.
- Items without customer evidence are marked as hypotheses and re-prioritized.

### 0.5 Privacy-Safe Product Analytics and Feedback

**Priority:** P0 · **Owner:** Product + Engineering · **Personas:** All

- Define an event taxonomy for the wizard funnel (connection tested, tables selected, mapping completed, preflight passed, transfer completed, verification passed).
- Make telemetry opt-in and self-hostable; never capture credentials, hostnames, schema names, row data, or mapping literals.
- Add an in-app feedback entry point on the transfer and verification screens.
- Build a baseline dashboard for activation, drop-off by step, and time to first verified transfer.

**Acceptance criteria**

- Telemetry is disabled by default and documented in `.env.example`.
- A privacy review confirms no sensitive field can enter an event payload.
- Funnel baseline metrics are available before Phase 1 work is prioritized.

### 0.6 Headless CLI and Migration Plan-as-Code

**Priority:** P0 · **Owner:** Engineering · **Personas:** Data / Platform Engineer

Builds on the existing `npm run migrate` and `migrate:dry-run` runner.

- Export a migration plan from the UI as versioned JSON and import it back without data loss.
- Publish a JSON Schema for migration plans and validate plans before execution.
- Return stable exit codes for preflight blockers, verification drift, and transfer failure.
- Support credential references via environment variables only; never in plan files.
- Document CI usage examples (GitHub Actions, Azure DevOps, GitLab CI).

**Acceptance criteria**

- A plan created in the UI runs unchanged through the CLI and produces the same preflight and verification results.
- Invalid plans fail fast with actionable schema errors.
- Plan files pass secret scanning with no credentials present.

### 0.7 Release Management and Versioning

**Priority:** P1 · **Owner:** Product + Engineering

- Adopt semantic versioning and a published `CHANGELOG.md`.
- Version the migration plan schema and job store format with documented upgrade paths.
- Define a release checklist covering lint, tests, build, dependency audit, OpenAPI diff, and docs updates.
- Publish release notes written for operators, not only developers.

**Exit criteria**

- Every release has a version, changelog entry, and upgrade note.
- Breaking API or plan-format changes are detected by an OpenAPI/schema diff in CI.

## Phase 1: Security and Migration Reliability

**Target horizon:** 6-14 weeks

### 1.1 Authentication and Authorization

**Delivered (interim):** static bearer tokens configured as SHA-256 hashes (`DATABRIDGE_API_TOKENS`), roles `viewer`/`operator`/`approver`/`admin`, a route-permission table that protects every `/api` endpoint (undeclared routes are denied), approver-only blocker and verification approvals, and the acting principal recorded on every audit event. Anonymous API calls are rejected. **Remaining:** OIDC/SSO, token expiry/rotation, projects, environment permissions, and a Mapper role.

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

**Delivered (interim):** database TLS enforcement for MySQL, PostgreSQL, and SQL Server (`DATABRIDGE_DB_TLS=verify` by default, optional CA bundle), a database host allow-list that blocks internal-network probing, sanitized connection errors, and blank secrets in `.env.example`. **Remaining:** credential references, secret-manager integrations, and SSH tunnelling.

- Add encrypted credential records or integrations with Azure Key Vault, AWS Secrets Manager, or HashiCorp Vault.
- Store credential references rather than raw passwords in migration plans.
- Enforce TLS for database connections.
- Support certificate and SSH configuration for enterprise networks.
- Mask secrets in logs, exports, and API responses.

### 1.5 Exactly-Once Batch Commit and Crash Recovery

**Priority:** P0 · **Owner:** Engineering · **Personas:** Migration Operator, DBA

Closes the known risk that a crash between target commit and checkpoint persistence can replay the last batch.

**Delivered (interim):** restart recovery fails every interrupted state and flags jobs that were `Running` as having an in-doubt batch; resume replays that batch with `INSERT IGNORE` and audits whether a target unique key makes it idempotent. **Remaining:** transactional target-side checkpoints so tables without unique keys are also exactly-once, plus fault-injection tests.

- Persist the batch checkpoint inside the same target transaction as the batch insert (for example, a target-side checkpoint table), or reconcile the last batch by key range on resume.
- Detect interrupted jobs on startup and move them to a review state instead of silently resuming.
- Add fault-injection tests that kill the worker between commit and checkpoint.

**Acceptance criteria**

- Resuming after a forced crash produces zero duplicated or missing rows in automated tests.
- Operators see the interrupted batch range and the recovery action taken in the audit log.

### 1.6 Actionable Error Catalog and Recovery UX

**Priority:** P1 · **Owner:** Product + Design · **Personas:** Migration Operator

- Assign stable error codes to connection, preflight, transfer, and verification failures.
- Show plain-language cause, impact, and recommended next step for each error in the UI and API.
- Link each error code to a remediation page in `docs/`.
- Offer one-click recovery actions where safe (retry batch, resume, re-run preflight).

**Success metrics**

- Reduce median time from failure to recovery by 50%.
- Fewer than 10% of failures require reading server logs to diagnose.

### 1.7 Guided Onboarding and First-Run Experience

**Priority:** P1 · **Owner:** Product + Design · **Personas:** DBA, new evaluators

- Add a "try with sample data" path using the local `compose.mysql.yaml` Source/Destination fixtures.
- Add a first-run checklist covering connection, mapping, preflight, transfer, and verification.
- Improve empty states and contextual help in each wizard step.
- Provide a 10-minute quick-start guide.

**Success metrics**

- New users complete a verified sample migration in under 15 minutes.
- Connection-to-transfer wizard conversion improves against the Phase 0 baseline.

### 1.8 Accessibility and Usability Baseline

**Priority:** P1 · **Owner:** Design + Engineering

- Meet WCAG 2.2 AA for the four-step wizard.
- Provide a keyboard and screen-reader alternative to drag-and-drop column mapping.
- Verify color contrast for findings severity, status badges, and progress indicators.
- Run moderated usability tests with at least five users per release that changes the wizard.

**Acceptance criteria**

- Automated accessibility checks pass with no critical violations.
- The complete migration workflow can be finished using only a keyboard.

## Phase 2: Migration Confidence

**Target horizon:** 14-24 weeks

### 2.4 Persistent Projects and Run History

- Add saved migration projects.
- Store source/target environment references.
- Store mapping plans and job order.
- Add versioned plan revisions.
- Retain run history, logs, preflight reports, and verification results.
- Support cloning and rerunning a previous plan.

### 2.5 Target Schema Generation

**Priority:** P1 · **Owner:** Engineering · **Personas:** DBA, Data Engineer

- Generate a DDL preview for missing target tables, columns, indexes, and foreign keys from the source schema.
- Highlight lossy type conversions before any DDL is applied.
- Require explicit, audited approval before executing schema-changing statements.
- Allow exporting DDL as a reviewable SQL file instead of executing it.

**Acceptance criteria**

- No DDL runs without an approver and an audit event.
- Generated DDL passes preflight with zero schema blockers for supported type families.

### 2.6 Sensitive Data Classification and Masking

**Priority:** P1 · **Owner:** Product + Security · **Personas:** Compliance Lead, DBA

Copying production data into lower environments is a top compliance risk for migration tools.

- Detect likely PII columns (email, phone, name, national ID, payment data) from names, types, and comments without reading row values by default.
- Let operators apply masking rules per column: hash, redact, tokenize, fake, or null.
- Enforce masking policies per environment (for example, "non-production targets must mask PII").
- Include masking decisions in preflight findings and audit exports.

**Acceptance criteria**

- A policy-violating transfer to a non-production target is blocked at preflight.
- Verification checksums account for masked columns without reporting false drift.

### 2.7 Cutover Planning and Go/No-Go Runbooks

**Priority:** P1 · **Owner:** Product · **Personas:** Engineering Manager, Change Approver

- Add a cutover plan with freeze window, owner, rollback criteria, and communication steps.
- Generate a go/no-go checklist from preflight, verification, and approval status.
- Capture named sign-off from approvers before production cutover.
- Produce a stakeholder-ready migration summary report (PDF/Markdown) after completion.

**Success metrics**

- Every production migration has a recorded go/no-go decision and rollback plan.
- Stakeholder status reports require no manual assembly.

### 2.8 Notifications and Alerting

**Priority:** P1 · **Owner:** Engineering · **Personas:** Migration Operator

- Notify on job state changes: started, paused, awaiting approval, failed, completed, verification drift.
- Support email, Slack, Microsoft Teams, and generic signed webhooks.
- Let users subscribe per project and per severity.
- Exclude credentials, row data, and mapping literals from every notification payload.

**Acceptance criteria**

- Operators learn about a failed or `AwaitingApproval` job within one minute without watching the UI.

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

### 4.5 Compliance and Trust Program

**Priority:** P1 · **Owner:** Security + Product · **Personas:** Compliance Lead, enterprise buyers

- Prepare SOC 2 Type II and ISO 27001 readiness evidence.
- Commission an independent penetration test before general availability.
- Publish a security whitepaper, data-flow diagram, and responsible disclosure policy.
- Provide GDPR data processing documentation and data retention controls.

**Exit criteria**

- Security questionnaires can be answered from published, maintained documentation.
- No open critical or high findings from the penetration test at GA.

### 4.6 Packaging, Pricing, and Licensing

**Priority:** P2 · **Owner:** Product + Go-to-Market

- Define editions (for example, Community, Team, Enterprise) mapped to persona value.
- Gate enterprise features (SSO, RBAC, masking policies, compliance exports) behind license-aware feature flags.
- Add usage metering for migrated rows, jobs, and connected environments.
- Validate willingness to pay with at least five design partners before launch.

**Success metrics**

- Paid conversion from design partners.
- Net revenue retention and expansion driven by engine and seat growth.

### 4.7 Distribution and Ecosystem

**Priority:** P2 · **Owner:** Engineering + Go-to-Market

- Publish official container images and a Helm chart.
- List on cloud marketplaces (Azure, AWS, GCP).
- Provide a Terraform provider or module for project and environment configuration.
- Offer integration guides for common platforms (Kubernetes, Azure DevOps, GitHub Actions).

## 5. Workstream Summary

| Phase | Core Work | Primary Customer Value |
|---|---|---|
| 0 | Tests, customer discovery, analytics, CLI/plan-as-code, release management | Validated priorities and trustworthy delivery |
| 1 | Security, credentials, exactly-once recovery, error UX, onboarding, accessibility | Safe production operation and faster adoption |
| 2 | Projects, schema generation, data masking, cutover runbooks, notifications | Migration confidence and compliance |
| 3 | AI mapping and analysis | Faster and safer setup |
| 4 | Databases, teams, scale, compliance, packaging, distribution | Enterprise readiness and commercial growth |

## 6. Product Metrics

### Adoption

- Activated migration projects per month
- Completed migrations per active project
- Wizard conversion from connection to transfer
- Mapping plan reuse rate
- Share of migrations run headless through the CLI or CI

### Efficiency

- Median time to first successful transfer
- Mapping decisions per table
- AI mapping suggestion acceptance rate
- Median time from failure to recovery
- Time to first verified sample migration for new users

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
- Percentage of non-production transfers with PII masking applied
- Percentage of production cutovers with recorded go/no-go sign-off

### Customer Value

- Customer satisfaction (CSAT) after completed migrations
- Net Promoter Score from the customer advisory group
- Roadmap items traced to validated customer problems

### Engineering Quality

- Test coverage for critical mapping and transfer logic
- Change failure rate
- Mean time to detect and recover
- API and browser error rates

## 7. Current Delivery Backlog

This backlog is the prioritized gap list for the next two quarters, ordered by customer impact and risk.

| Rank | Item | Roadmap Ref | Priority |
|---|---|---|---|
| 1 | Complete test-baseline coverage with disposable-database integration tests, browser tests, and CI enforcement | 0.2 | P0 |
| 2 | Run customer discovery and publish validated personas and scenarios | 0.4 | P0 |
| 3 | Complete exactly-once batch commit for targets without unique keys (in-doubt replay is delivered) | 1.5 | P0 |
| 4 | Add OIDC/SSO, token expiry, and managed credential references before public deployment (token RBAC and verified database TLS are delivered) | 1.1, 1.2 | P0 |
| 5 | Productize the CLI with plan export/import and a published plan schema | 0.6 | P0 |
| 6 | Instrument privacy-safe funnel analytics and in-app feedback | 0.5 | P0 |
| 7 | Deliver the actionable error catalog and recovery UX | 1.6 | P1 |
| 8 | Add sensitive data classification and masking policies | 2.6 | P1 |
| 9 | Replace or evolve single-process JSON persistence before multi-instance operation | 2.4 | P1 |
| 10 | Complete PostgreSQL and SQL Server transfer/preflight adapters before claiming multi-engine execution | 4.1 | P2 |

## 8. Key Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Direct database credentials handled by a web service | Credential compromise and misuse | Move credentials to secrets management and require scoped database users |
| AI suggestions are incorrect | Invalid mappings or data loss | Deterministic validation, confidence evidence, human approval, and no autonomous writes |
| Checkpoint and target commit are separate writes | A replayed batch can duplicate rows in targets without a unique key | In-doubt batch replay with `INSERT IGNORE` is delivered; transactional checkpoints remain (1.5) |
| Static API tokens leak or are shared | Unauthorized migrations or approvals | Store only token hashes, scope tokens by role, rotate regularly, and move to OIDC/SSO (1.1) |
| Multi-database complexity | MySQL-specific assumptions can break other engines | Complete dialect-specific transfer adapters and engine tests |
| Monolithic frontend state | Slow delivery and regression risk | Extract components and introduce domain-level state management |
| Database and browser integration coverage is incomplete | Regressions may escape unit tests | Add disposable-database integration and end-to-end tests |
| Credential data in logs or requests | Security breach | Sanitized errors and verified TLS are delivered; secret references and audit review remain |
| PII copied into lower environments | Regulatory exposure and customer trust loss | Data classification and environment masking policies (2.6) |
| Building features without validated demand | Wasted capacity and low adoption | Customer discovery, advisory group, and funnel analytics (0.4, 0.5) |
| Telemetry captures sensitive data | Privacy breach | Opt-in, self-hostable telemetry with an allow-listed event schema and privacy review |
| Poor first-run experience | Evaluators abandon before seeing value | Sample-data onboarding and quick-start guide (1.7) |

## 9. Architecture Evolution

The current architecture is:

```text
React SPA (session-scoped bearer token) -> Vite adapter or standalone Express API
  -> origin, token, role, and rate-limit gate
  -> shared API routes -> preflight, verification, and job worker
  -> allow-listed database hosts over verified TLS
  -> MySQL/MariaDB transfer and single-process JSON job store
```

Future production architecture should add:

```text
React SPA
  -> SSO-authenticated API boundary (static-token RBAC exists today)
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

- OIDC/SSO authentication (static role-based API tokens are delivered)
- Role-based project access
- External credential references
- Credential transport controls (verified database TLS is delivered and on by default)
- Project-level authorization (origin, content-type, rate-limit, and database host allow-list protections are delivered)
- Multi-instance-safe persistent job storage, if horizontal scaling is required
- Integration and end-to-end test coverage for production database workflows

The standalone backend, server-owned jobs, preflight, post-transfer data quality verification, audit events, metrics, and container documentation already exist. AI mapping remains optional and secondary to deterministic validation and operator approval.

## 11. Completed Roadmap Tasks

These items were re-verified against the code and the automated test suite after the code review and security audit (`CODE_REVIEW_AUDIT_REPORT.md`). Each entry notes the defects that were fixed before the item was closed.

### ~~0.1 Remove Unsafe and Unused Scaffolding~~

~~- Remove or clearly scope unused Gemini dependencies and environment references until an AI feature is implemented.~~
~~- Remove unused `ConnectionDetails` and `TableItem` interfaces if they remain unreferenced.~~
~~- Replace placeholder application metadata and generic page titles.~~
~~- Add repository conventions for environment secrets and sample configuration.~~

> Remediation: removed the AI Studio HMR comment, the unused `@` path alias, iframe permission metadata, and dead database helpers. `.env.example` now ships with blank secrets, and `.env` files load only in the server and CLI entry points. The dev server binds to `127.0.0.1`, and `npm run clean` is cross-platform.

### ~~1.3 Real Job Execution Model~~

~~- Add persistent migration jobs and run states (Validating, Ready, Queued, Running, Paused, Failed, Completed, Cancelled).~~
~~- Add server-side cancellation and pause support.~~
~~- Store checkpoints per table and job.~~
~~- Add resumable primary-key keyset pagination.~~
~~- Make retry and rerun behavior explicit and idempotent.~~
~~- Separate transfer execution from the browser request lifetime.~~

> Remediation: restart recovery now fails every interrupted state (previously `Ready` jobs were stranded). Jobs interrupted mid-batch are flagged in-doubt and replayed with `INSERT IGNORE`, with an audit record of whether the replay is idempotent. A checkpoint-persistence failure is also treated as in-doubt. The primary-key lookup is now case-insensitive for the schema name. Exactly-once delivery for targets without unique keys is tracked in 1.5.

### ~~2.1 Dry Runs and Preflight Checks~~

~~- Add read-only dry-run mode.~~
~~- Detect missing source or target tables.~~
~~- Detect missing, extra, incompatible, nullable, and default-mismatched columns.~~
~~- Detect primary and unique-key conflicts.~~
~~- Detect foreign-key cycles and incompatible job order.~~
~~- Estimate transfer size and runtime.~~
~~- Produce actionable blocking and warning findings.~~

> Remediation: the foreign-key source-identity check blocked every standard parent/child mapping, which forced operators to approve blockers routinely. It now validates the child's source column against the source schema's own foreign key. A match passes, a mismatch blocks, and a mapping it cannot confirm produces a warning. Blocker approval now requires the approver role.

### ~~2.2 Schema Diff and Mapping Intelligence~~

~~- Generate source/target schema diffs for added, removed, and changed columns.~~
~~- Suggest mappings from names, type families, comments, primary keys, and foreign keys.~~
~~- Display confidence, evidence, and `none`/`review`/`blocking` conversion risk.~~
~~- Require explicit accept/reject decisions and support bulk acceptance and rejection.~~
~~- Persist operator-approved mappings only for an exact, opt-in source/target scope.~~
~~- Keep deterministic suggestions separate from AI; learned decisions never execute writes or bypass preflight validation.~~

> Remediation: learned-mapping scopes now include the source and target host (`databridge-mapping-v2`), so two servers with the same database and table names never share decisions. Newly approved mappings now appear immediately, without reselecting tables.

### ~~Security Audit Remediation (SEC-01 – SEC-07)~~

~~- SEC-01 (Critical, A05/A06): the Vite dev server binds to `127.0.0.1` instead of `0.0.0.0`, Vite is upgraded to 6.4.6, and the dev middleware enforces the same authentication gate as the standalone backend.~~
~~- SEC-02 (High, A01/A07): bearer-token authentication with role-based permissions on every `/api` route (undeclared routes denied); the backend refuses to start without tokens or with auth disabled on a non-loopback host; audit events record the actor.~~
~~- SEC-03 (High, A01/A04): verification policies can only be strengthened after job creation; partially transferred jobs cannot be verified into `Completed`; the UI no longer sends a policy on re-verify; verification approval requires the approver role.~~
~~- SEC-04 (High, A10): database host allow-list (loopback by default) with DNS-resolution checks, connect timeouts, per-principal rate limiting of connection-opening routes, and sanitized network errors.~~
~~- SEC-05 (High, A06): `mysql2` upgraded to 3.27.0 and Tailwind to 4.3.5 (removing vulnerable transitive `tar`), plus `npm audit fix`; `npm audit` reports 0 vulnerabilities.~~
~~- SEC-06 (High, A02/A05): sample key and passwords removed from `.env.example`; all secret values are blank and the template documents how to generate a key and token hash. Operators who copied the old template must rotate those values.~~
~~- SEC-07 (Medium, A02): verified TLS by default for MySQL, PostgreSQL, and SQL Server, with an optional CA bundle and explicit `encrypt-only`/`disabled` modes for local development; SQL Server discovery uses a per-request connection pool.~~

