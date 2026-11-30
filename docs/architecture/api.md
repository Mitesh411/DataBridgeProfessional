# REST API Reference

DataBridge Pro uses shared API handlers in `backend/api.ts`, served by the standalone Express service (`backend/server.ts`) and mounted by the Vite adapter (`testDbConnectionPlugin.ts`) during development. The backend explores MySQL schemas and manages asynchronous migration jobs. Connection discovery and job controls use **POST** with JSON payloads; job status, metrics, and audit exports use **GET**.

---

## 📡 Endpoints Overview

### 1. Test Connection
Validates if a connection can be established with the provided credentials.

- **URL**: `/api/test-db-connection`
- **Method**: `POST`
- **Body**:
  ```json
  {
    "host": "localhost",
    "port": 3306,
    "user": "root",
    "password": "",
    "database": "my_source_db"
  }
  ```
- **Responses**:
  - `200 OK`:
    ```json
    { "ok": true, "message": "Connection successful." }
    ```
  - `400 Bad Request`:
    ```json
    { "ok": false, "message": "Access denied for user 'root'@'localhost' (using password: NO)" }
    ```

---

### 2. List Tables
Retrieves a list of base tables from the specified database.

- **URL**: `/api/list-tables`
- **Method**: `POST`
- **Body**:
  ```json
  {
    "host": "localhost",
    "port": 3306,
    "user": "root",
    "password": "",
    "database": "my_source_db"
  }
  ```
- **Responses**:
  - `200 OK`:
    ```json
    {
      "ok": true,
      "tables": [
        {
          "name": "users",
          "schema": "my_source_db",
          "rows": 1250,
          "sizeBytes": 204800
        }
      ]
    }
    ```
  - `400 Bad Request`:
    ```json
    { "ok": false, "message": "Unknown database 'my_source_db'" }
    ```

---

### 3. Fetch Table Schema
Fetches the column definitions for a specific table.

- **URL**: `/api/table-schema`
- **Method**: `POST`
- **Body**:
  ```json
  {
    "host": "localhost",
    "port": 3306,
    "user": "root",
    "password": "",
    "database": "my_source_db",
    "table": "users"
  }
  ```
- **Responses**:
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
  - `400 Bad Request`:
    ```json
    { "ok": false, "message": "Table 'my_source_db.users' doesn't exist" }
    ```

---

### 4. Fetch Table Foreign Keys
Retrieves foreign key constraints for a specific table.

- **URL**: `/api/table-foreign-keys`
- **Method**: `POST`
- **Body**:
  ```json
  {
    "host": "localhost",
    "port": 3306,
    "user": "root",
    "password": "",
    "database": "my_source_db",
    "table": "orders"
  }
  ```
- **Responses**:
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

---

### 5. Execute Mapped Transfer
Creates a durable transfer job after a fresh server-side preflight.

- **URL**: `/api/mapped-transfer`
- **Method**: `POST`
- **Body**:
  ```json
  {
    "source": {
      "host": "localhost",
      "port": 3306,
      "user": "root",
      "password": "",
      "database": "my_source_db"
    },
    "destination": {
      "host": "localhost",
      "port": 3306,
      "user": "root",
      "password": "",
      "database": "my_target_db"
    },
    "jobs": [
      {
        "sourceTable": "users",
        "targetTable": "users",
        "columnBindings": {
          "id": { "kind": "source", "sourceColumn": "id" },
          "status": { "kind": "literal", "value": "active" }
        },
        "rowFilter": { "requireSourceNonEmpty": "email" }
      }
    ],
    "batchSize": 500,
    "onDuplicate": "error",
    "allowBlockingFindings": false
  }
  ```
- **Responses**:
  - `202 Accepted`: returns a job ID; poll `/api/migration-jobs/:id` for status.
  - `409 Conflict`: blocking findings are returned for review. Retry with `allowBlockingFindings: true` only after explicitly approving the risks.

### 6. Read-only Preflight
Inspects source and target schema, mappings, uniqueness, and foreign-key ordering without transferring or changing data.

- **URL**: `/api/preflight`
- **Method**: `POST`
- **Body**: Same `source`, `destination`, `jobs`, and optional `onDuplicate` fields as mapped transfer.
- **Response**: a report with table evidence, estimates, and actionable findings categorized as `blocking`, `warning`, or `info`.
- Database metadata row and size estimates are approximate. Unique-key conflict checks inspect at most 5,000 source rows per target unique index and report when checks are incomplete.

Starting and resuming jobs repeats preflight on the server. An explicit override is required to proceed when blockers remain and is written to the audit log.

### 7. Job Status and Controls
Returns progress for server-owned jobs and supports pause, cancel, and resume operations.

### 8. Observability
Metrics and audit exports for server-owned migration jobs.

---

## ⚙️ Identifier Injection Guards
To prevent SQL injection while dynamically querying table names and schema attributes, strict validations are enforced on dynamic inputs:
- Regex validation check: `/^[a-zA-Z_][a-zA-Z0-9_]*$/`
- Multi-layered escaping: all table and column names are programmatically enclosed in backticks (`` ` ``).
- Strict parameter binding for values (including batch variables).
