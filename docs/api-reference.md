# API Reference

This document describes the API endpoints implemented in `backend/api.ts`. They are hosted by the standalone Express service (`backend/server.ts`) and mounted by Vite during development (`testDbConnectionPlugin.ts`). Database discovery and job creation use JSON `POST` requests; job status, metrics, and audit exports use `GET`.

The machine-readable OpenAPI 3.1 contract is [openapi.yaml](openapi.yaml). Keep it synchronized with the implemented routes, payloads, and response codes.

## 📡 Base URL

During development, the API is available at `http://localhost:3000/api` through Vite. The standalone service defaults to `http://127.0.0.1:3001/api`. Set `VITE_API_BASE_URL` at frontend build time to use a separately hosted API; configure its exact origin in backend `CORS_ORIGINS`.

Health endpoints are available outside the `/api` prefix: `GET /health/live` and `GET /health/ready`.

---

## 🔐 Connections

Database discovery endpoints receive connection details in the request body. Credentials are encrypted before being saved with a migration job and are not returned by the job APIs.

### Common Connection Object
```json
{
  "engine": "mysql" | "mariadb" | "postgresql" | "sqlserver",
  "host": "localhost",
  "port": 3306,
  "user": "root",
  "password": "password",
  "database": "my_db"
}
```
Engine-specific default ports are MySQL/MariaDB `3306`, PostgreSQL `5432`, and SQL Server `1433`. PostgreSQL and SQL Server support connection testing plus table, column, and foreign-key discovery. Transfer execution remains limited to MySQL/MariaDB until engine-specific bulk transfer/preflight adapters are complete.

---

## 🚀 Endpoints

### 1. Test Database Connection
Validates if a connection can be established with the provided credentials.

- **URL**: `/test-db-connection`
- **Method**: `POST`
- **Payload**: `Connection Object`
- **Response**:
  - `200 OK`: `{ "ok": true, "message": "Connection successful." }`
  - `400 Bad Request`: `{ "ok": false, "message": "Error message details" }`

### 2. List Tables
Retrieves a list of base tables from the specified database.

- **URL**: `/list-tables`
- **Method**: `POST`
- **Payload**: `Connection Object`
- **Response**:
  - `200 OK`:
    ```json
    {
      "ok": true,
      "tables": [
        {
          "name": "users",
          "schema": "my_db",
          "rows": 1250,
          "sizeBytes": 204800
        }
      ]
    }
    ```

### 3. Table Schema
Fetches the column definitions for a specific table.

- **URL**: `/table-schema`
- **Method**: `POST`
- **Payload**: `Connection Object` + `"table": "table_name"`
- **Response**:
  - `200 OK`:
    ```json
    {
      "ok": true,
      "columns": [
        {
          "ordinal": 1,
          "columnName": "id",
          "columnType": "int(11)",
          "dataType": "int",
          "isNullable": "NO",
          "columnKey": "PRI",
          "columnDefault": null,
          "extra": "auto_increment",
          "columnComment": ""
        }
      ]
    }
    ```

### 4. Table Foreign Keys
Retrieves foreign key constraints for a specific table.

- **URL**: `/table-foreign-keys`
- **Method**: `POST`
- **Payload**: `Connection Object` + `"table": "table_name"`
- **Response**:
  - `200 OK`:
    ```json
    {
      "ok": true,
      "foreignKeys": [
        {
          "columnName": "user_id",
          "referencedTable": "users",
          "referencedColumn": "id"
        }
      ]
    }
    ```

### 5. Mapped Transfer
Creates a persistent server-side migration job after a fresh server-side preflight. The HTTP request returns immediately; poll the job endpoint for actual row progress.

- **URL**: `/mapped-transfer`
- **Method**: `POST`
- **Payload**:
  ```json
  {
    "source": { "Connection Object" },
    "destination": { "Connection Object" },
    "jobs": [
      {
        "sourceTable": "src_users",
        "targetTable": "tgt_users",
        "columnBindings": {
          "id": { "kind": "source", "sourceColumn": "uid" },
          "status": { "kind": "literal", "value": "active" }
        },
        "rowFilter": { "requireSourceNonEmpty": "email" }
      }
    ],
    "batchSize": 500,
    "onDuplicate": "error" | "ignore",
    "allowBlockingFindings": false,
    "approvedBlockingFingerprint": ""
  }
  ```
- **Response**:
  - `202 Accepted`:
    ```json
    {
      "ok": true,
      "jobId": "uuid",
      "state": "Queued"
    }
    ```
  - `409 Conflict`: preflight found blocking findings. The response includes a `preflight` report; retry only after reviewing and explicitly setting `allowBlockingFindings` to `true` and echoing that report's `blockingFingerprint` as `approvedBlockingFingerprint`. The server rejects stale approvals if the blocker set changes.
  - `503 Service Unavailable`: `DATABRIDGE_JOB_ENCRYPTION_KEY` is missing or invalid.

### 6. Read-only Preflight
Checks the proposed source/target mappings and constraints without inserting, updating, or deleting data.

- **URL**: `/preflight`
- **Method**: `POST`
- **Payload**: `source`, `destination`, `jobs`, and optional `onDuplicate` using the same shapes as Mapped Transfer.
- **Response**: `{ "ok": true, "report": { "generatedAt", "readOnly": true, "blockingFingerprint", "summary", "estimates", "jobs", "findings" } }`.
- Findings have `blocking`, `warning`, or `info` severity, evidence references, and a suggested remediation. The report includes table existence, approximate source row/size estimates, primary keys, column/type/nullability/default differences, unique-key conflicts, and foreign-key ordering/cycle checks.
- Unique-key reads are bounded to 5,000 source rows per target unique index; when the scan cannot be conclusive it reports a blocking finding instead of claiming the plan is clear. Table row counts and sizes are estimates from MySQL metadata.
- Runtime estimates use completed transfer throughput and are unavailable until there is run history.

The UI requires a fresh preflight before starting. The server repeats validation when creating or resuming a job; blocking findings require explicit approval. Approved overrides are recorded in the audit log.

### 7. Job Status and Controls

- **Status**: `GET /migration-jobs/:id` returns state, row counts, checkpoint summary, failures, and completed table results. Credentials, mapping literals, and raw keyset cursor values are not returned.
- **List**: `GET /migration-jobs` returns persisted job summaries without connection credentials or mapping configuration.
- **Pause, cancel, resume**: `POST /migration-jobs/:id/pause`, `/cancel`, and `/resume`. Controls take effect after the current database batch. Resume accepts `{ "onDuplicate": "error" | "ignore", "allowBlockingFindings": false, "approvedBlockingFingerprint": "" }`; blockers returned by server-side preflight require an explicit, current-report approval before resume.
- States: Draft, Validating, Ready, Queued, Running, Paused, Failed, Completed, Cancelled.
- The source table must have a primary key; the service orders and checkpoints by primary-key keyset.

### 8. Observability

- **Metrics**: `GET /metrics` returns Prometheus text-format job counts, row counters, failures, throughput, and durations.
- **Audit export**: `GET /audit-export` returns a downloadable JSON document of durable configuration and run events. Events exclude credentials and row values.

The standalone service and Vite plugin expose the same API paths and response shapes. The service is not safe for public access until authentication/authorization and credential transport/security roadmap work is complete; CORS is not an access-control boundary.

---

## ⚠️ Error Handling

Validation and database errors return a JSON body containing a descriptive `message`; job execution errors are reflected in the persisted job's `Failed` state and `error` field. Common errors include:
- `ER_ACCESS_DENIED_ERROR`: Invalid credentials.
- `ER_BAD_DB_ERROR`: Database does not exist.
- `ER_NO_SUCH_TABLE`: Table not found during schema retrieval or transfer.
- `ER_DUP_ENTRY`: Primary key or unique constraint violation (if `onDuplicate` is set to `error`).
