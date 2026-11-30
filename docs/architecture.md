# System Architecture

This document outlines the high-level design and architectural components of DataBridge Pro.

## 🏗 High-Level Overview

DataBridge Pro has a React/Vite frontend and a standalone Express backend. Development can run the shared API middleware in Vite, while production runs the backend independently and can serve the built SPA from the same origin.

### Architectural Diagram

```mermaid
%%{init: {'theme': 'base', 'themeVariables': { 'primaryColor': '#2196F3', 'primaryTextColor': '#FFFFFF', 'primaryBorderColor': '#1976D2', 'lineColor': '#212121', 'secondaryColor': '#4CAF50', 'tertiaryColor': '#FF9800', 'mainBkg': '#F5F5F5', 'nodeBorder': '#BDBDBD' }}}%%
graph TD
    subgraph Client_Side [Frontend - React 19]
        UI[User Interface]
        State[State Management - React Hooks]
        Wiz[Migration Wizard Engine]
    end

    subgraph Backend_Service [Standalone Node.js Service]
        Server[backend/server.ts]
        API[backend/api.ts]
        Database[backend/database.ts]
        Jobs[migrationJobStore.ts]
    end

    subgraph External_Systems [Database Layer]
        SourceDB[(Source MySQL)]
        TargetDB[(Target MySQL)]
    end

    UI --> Wiz
    Wiz --> State
    Wiz -- HTTP /api/* --> Server
    Server --> API
    API --> Database
    API --> Jobs
    Database -- mysql2/promise --> SourceDB
    Database -- mysql2/promise --> TargetDB
```

## 🧩 Core Components

### 1. Frontend Layer (React)
- **Wizard Engine**: Orchestrates the 4-step migration workflow (`connection`, `tables`, `mapping`, `transfer`).
- **State Management**: Uses React's `useState` and `useMemo` to track connection strings, selected tables, and mapping configurations.
- **UI Components**: Built with Tailwind CSS and Framer Motion for a responsive and interactive user experience.

### 2. Backend Service
- **`backend/server.ts`**: Standalone Express entry point, health/readiness endpoints, exact-origin CORS configuration, static frontend hosting, and graceful shutdown.
- **`backend/api.ts`**: Shared `/api/*` handlers for discovery, migration jobs, controls, metrics, and audit exports.
- **`backend/database.ts`**: MySQL connection lifecycle and strict identifier quoting helpers.
- **`testDbConnectionPlugin.ts`**: Thin Vite adapter that mounts the same API handlers during development and preview.
- **`migrationJobStore.ts`**: Durable single-process JSON job state, encrypted configuration, and audit events.

### 3. Database Driver (`mysql2`)
- Handles all low-level communication with MySQL instances.
- Supports asynchronous operations and connection pooling (managed per-request in the current implementation).

## 🔄 Service Interactions

### Connection Validation
1. User enters credentials in the UI.
2. Frontend sends a `POST` request to `/api/test-db-connection`.
3. Shared API middleware establishes a temporary connection to verify reachability and database existence.
4. Success/Failure is returned to the UI.

### Data Mapping and Transfer
1. UI fetches schema details via `/api/table-schema`.
2. User defines mappings which are stored in the frontend state.
3. Upon initiation, the frontend submits the migration plan to `/api/mapped-transfer`.
4. The backend queues a durable server-owned job and executes committed batches:
    - Reads from Source DB.
    - Applies mappings and filters.
    - Performs `INSERT` (or `INSERT IGNORE`) into Target DB.
5. The frontend polls job state to display row progress and control the job.

## 🚀 Runtime and Deployment

- `npm run dev` runs the Vite app and API plugin on port 3000.
- `npm run dev:backend` runs the standalone API in watch mode on loopback port 3001.
- `npm run build` builds the SPA and compiles the standalone backend to `build/server/`.
- `npm start` starts the compiled server outside Vite; it serves `dist/` and listens on `HOST`/`PORT`.
- `Dockerfile` and `compose.yaml` provide a single-origin container deployment and persistent job volume.
- `GET /health/live` is the liveness probe; `GET /health/ready` verifies the encryption key and job store.

The backend remains unauthenticated, uses a single-process JSON store, and does not configure MySQL TLS. Do not expose it publicly until authentication, credential references, and TLS controls are implemented.

## 🛡 Security Considerations

- **Server-Side Execution**: Database queries run in the standalone backend or Vite development process; credentials are sent from the browser to the configured API origin.
- **Identifier Quoting**: The database module validates and quotes MySQL identifiers before constructing SQL statements.
- **Batched Processing**: Transfers are performed in configurable batches (default 500 rows) to manage memory and prevent long-running transaction timeouts.
- **Deployment Boundary**: CORS restricts browser origins but does not authenticate callers. Use a private network/TLS reverse proxy until the authentication roadmap work is complete.
