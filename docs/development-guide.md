# Development Guide

This guide provides detailed instructions for setting up the development environment, understanding the tech stack, and working with the codebase.

## 🛠 Tech Stack

- **Frontend**: React 19, TypeScript
- **Build Tool**: Vite
- **Styling**: Tailwind CSS
- **Animation**: Framer Motion
- **Icons**: Lucide React
- **Database Driver**: `mysql2/promise` (Node.js)

## 🚀 Environment Setup

### 1. Installation

Install all project dependencies:

```bash
npm install
```

### 2. Configuration

DataBridge Pro uses environment variables for configuration. Create a `.env.local` file:

```bash
cp .env.example .env.local
```

| Variable | Description |
| --- | --- |
| `DATABRIDGE_JOB_ENCRYPTION_KEY` | Required. 32-byte hexadecimal key for encrypting saved job credentials. Keep it stable and secret. |
| `DATABRIDGE_DATA_DIR` | Optional. Directory for durable job checkpoints and audit events. Defaults to `.databridge-data`. |
| `HOST` / `PORT` | Standalone server bind address. Defaults to `127.0.0.1:3001`. |
| `CORS_ORIGINS` | Exact comma-separated browser origins for a separate frontend; wildcard origins are not accepted. |
| `VITE_API_BASE_URL` | Optional frontend build-time API base URL; leave empty for same-origin requests. |

### 3. Running the App

Start the development server:

```bash
npm run dev
```

The server runs on `http://localhost:3000` by default.

## 📜 Available Scripts

- `npm run dev`: Starts the Vite development server with HMR and API plugin.
- `npm run dev:backend`: Starts the standalone API in watch mode.
- `npm run build`: Builds the SPA and compiles the standalone backend.
- `npm run build:frontend` / `npm run build:backend`: Build each component separately.
- `npm start`: Starts the compiled standalone service outside Vite.
- `npm run preview`: Previews the production build locally.
- `npm run lint`: Runs TypeScript type checking (`tsc --noEmit`).
- `npm run clean`: Removes the `dist/` folder.

## 🏗 Development Workflow

### Working with the API

The API implementation is in `backend/api.ts`; database connection and identifier helpers are in `backend/database.ts`; the durable job and credential store is `migrationJobStore.ts`. The Vite adapter in `testDbConnectionPlugin.ts` mounts the shared API middleware for local development and preview.

- **Modifying Endpoints**: Edit `backend/api.ts`; both runtime modes use these same routes.
- **Frontend Integration**: Use `apiUrl()` in `src/api.ts` for fetches so `VITE_API_BASE_URL` works consistently.
- **Standalone backend**: Set the encryption key in `.env.local`, then run `npm run dev:backend` or `npm run build && npm start`.

Transfers run as server-owned jobs instead of holding a browser request open. The plugin persists each committed batch checkpoint and progress state, then allows pause, cancel, and resume at batch boundaries. The persistent JSON store is single-process only; do not run multiple server instances against it. The standalone API still has no user authentication or MySQL TLS; do not expose it publicly before those controls are implemented.

Before starting or resuming a transfer, the UI and backend run a read-only preflight. It checks tables, mapped columns, type/nullability/default risks, source primary keys, target unique conflicts, and foreign-key order/cycles. Estimates use MySQL table metadata and completed-run throughput; row/size estimates may be approximate, and unique-key checks are bounded to 5,000 source rows per target unique index. Blocking findings prevent job creation/resume unless an operator explicitly approves the risk; overrides are written to the audit log.

The Mapping step generates a deterministic source/target schema diff and ranked source-column suggestions. Confidence includes normalized-name, type-family, comment, primary-key, and foreign-key evidence. Every suggestion exposes a conversion risk and requires accept/reject operator action; bulk acceptance and rejection are available. Operators may opt in to remembering approved mappings only for the exact source/target engine, database, and table pair. Saved mappings remain suggestions and must pass normal preflight validation; the implementation does not use AI models.

### Adding New Components

- Place shared UI components in a new `src/components` directory (if expanding the project).
- Use Tailwind CSS for styling to maintain consistency with the existing enterprise design system.
- Ensure all new props and state variables are properly typed in `types.ts`.

## 🧪 Testing

### Manual Verification
1. Open the **Database Connection** step.
2. Enter valid MySQL credentials.
3. Verify that the "Test Connection" button returns a success message.
4. Proceed through the wizard to ensure table listing and mapping work as expected.

### Type Checking
Always run the lint script before committing changes to catch potential type mismatches:

```bash
npm run lint
```
