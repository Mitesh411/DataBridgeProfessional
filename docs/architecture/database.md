# Persistence and Database Architecture

DataBridge Professional does not use a PostgreSQL operational database. Migration state and audit events are stored in a local JSON file; MySQL-family databases are the current transfer source and target.

## Application persistence

The store is implemented in `migrationJobStore.ts`. It writes one `state.json` file under `.databridge-data` by default, or under the directory configured by `DATABRIDGE_DATA_DIR`.

| Stored record | Main information | Protection and limitations |
|---|---|---|
| Migration job | ID, state, timestamps, batch policy, counters, table results, error, current checkpoint, verification policy/report, creator, and in-doubt batch flag | Single-process JSON store; not suitable for multiple backend replicas |
| Job configuration | Source and destination connection settings plus table mappings | AES-256-GCM encrypted with `DATABRIDGE_JOB_ENCRYPTION_KEY` |
| Checkpoint | Job index, source/inserted/skipped row counters, and keyset cursor | Cursor key is encrypted; public API omits raw cursor data |
| Audit event | ID, time, action, acting principal, optional job ID, and scalar detail fields | Persisted in the same JSON store and emitted as structured logs; not tamper-evident or retention-managed |
| Approved mapping suggestion | Source/target column choice and acceptance time | Optional browser local storage, scoped to the exact source/target engine, host, database, and table pair (`databridge-mapping-v2`); it is not a server-side project mapping store |

The encryption key must be exactly 64 hexadecimal characters and remain stable across restarts if stored jobs are to remain decryptable. Never commit or log it. The standalone backend requires a valid key during startup and in the readiness check.

## External database connections

| Engine | Driver | Current capability |
|---|---|---|
| MySQL | `mysql2/promise` | Connection test, discovery, read-only preflight, and transfer execution |
| MariaDB | `mysql2/promise` | Connection test, discovery, read-only preflight, and transfer execution |
| PostgreSQL | `pg` | Connection test and public-schema table, column, and foreign-key discovery |
| SQL Server | `mssql` | Connection test and table, column, and foreign-key discovery |

PostgreSQL and SQL Server do not yet support transfer preflight or execution; those requests return `501`.

All drivers connect only to hosts allowed by `DATABRIDGE_ALLOWED_DB_HOSTS` (loopback by default) and use TLS per `DATABRIDGE_DB_TLS`: `verify` (default, certificate verification, optional `DATABRIDGE_DB_TLS_CA_FILE`), `encrypt-only`, or `disabled`. SQL Server discovery opens a dedicated connection pool per request.

## Transfer data model

A transfer request holds the connection configuration and a non-empty ordered `jobs` list. Each job maps one source table to one target table. Target-column bindings either select a source column or supply a literal string/null value. An optional row filter skips source rows whose specified column is null, undefined, or an empty string.

Execution requires a source primary key and uses keyset pagination. Target inserts run in batches and commit before a checkpoint is persisted. Pause, cancel, and resume act at committed batch boundaries. If the process stops between a target commit and its checkpoint write, restart recovery marks the job `Failed` with an in-doubt batch. Resume replays that batch with `INSERT IGNORE` and audits whether a mapped target primary/unique key guarantees no duplicates; for targets without such a key, inspect the target before resuming.

For table evidence, blocker fingerprints, and API response schemas, see the [preflight implementation](../../backend/preflight.ts) and [OpenAPI contract](../openapi.yaml).
