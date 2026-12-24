# Development Guide

## Requirements

- Node.js 18 or newer
- npm 9 or newer
- MySQL or MariaDB instances for transfer testing

PostgreSQL and SQL Server are supported for connection and metadata discovery only; transfer preflight and execution currently require MySQL/MariaDB.

## Setup

From the repository root:

```powershell
npm install
Copy-Item .env.example .env.local
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Set the generated 64-character hexadecimal string as `DATABRIDGE_JOB_ENCRYPTION_KEY` in `.env.local`. Keep the key stable across restarts if existing jobs must remain decryptable. Never commit `.env.local` or share the key.

Configure API access in `.env.local`, either `DATABRIDGE_AUTH_DISABLED=true` (local loopback only) or a token hash:

```powershell
node -e "const c=require('node:crypto');const t=c.randomBytes(32).toString('base64url');console.log('token:',t);console.log('hash: ',c.createHash('sha256').update(t).digest('hex'))"
```

Set `DATABRIDGE_API_TOKENS=local-admin:admin:<hash>` and paste the token into the **API access token** field in the app header. For the local Docker MySQL fixtures (`compose.mysql.yaml`), set `DATABRIDGE_DB_TLS=encrypt-only`.

## Run locally

Start Vite, including the shared API middleware:

```powershell
npm run dev
```

The app is available at `http://localhost:3000`; the dev server binds to `127.0.0.1` only.

To run the standalone API in watch mode:

```powershell
npm run dev:backend
```

The standalone backend defaults to `http://127.0.0.1:3001`. It requires `DATABRIDGE_JOB_ENCRYPTION_KEY` and refuses to start without `DATABRIDGE_API_TOKENS` (or `DATABRIDGE_AUTH_DISABLED=true` on a loopback host).

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Run Vite and its API adapter on port 3000 |
| `npm run dev:backend` | Run the standalone API with watch mode |
| `npm run migrate:dry-run` | Run read-only preflight for `db/migration-plan.json` against `SOURCE_DB_*`/`DEST_DB_*` |
| `npm run migrate` | Run preflight, batched transfer, and verification from the CLI |
| `npm run lint` | Type-check the project with `tsc --noEmit` |
| `npm test` | Run the Node test suite through `tsx` |
| `npm run build` | Build the frontend and compile the standalone backend |
| `npm run build:frontend` | Build the Vite SPA |
| `npm run build:backend` | Compile the backend TypeScript |
| `npm start` | Serve the built SPA and API from the standalone backend |
| `npm run preview` | Preview the frontend production build with Vite |
| `npm run clean` | Remove the frontend `dist` output |

## Project boundaries

- `src/App.tsx` owns the four-step UI and its fetch helpers, which call the API through `apiFetch` in `src/api.ts`.
- `src/mappingIntelligence.ts` contains deterministic schema diffing and mapping suggestions. Approved suggestions are stored in browser local storage only when the operator opts in for the exact source/target engine, host, database, and table scope.
- `backend/api.ts` implements the request gate and the shared HTTP routes.
- `backend/security.ts` implements authentication, roles, origin/content-type checks, and rate limiting. Declare every new route's permission there.
- `backend/verification.ts` performs read-only post-transfer reconciliation; the job's policy can only be strengthened after creation.
- `backend/server.ts` hosts those routes in the standalone Express server and exposes health probes.
- `testDbConnectionPlugin.ts` mounts the shared routes in Vite development/preview.
- `backend/preflight.ts` performs read-only MySQL/MariaDB plan checks. Job start and resume repeat preflight and require current-fingerprint approval for known blockers.
- `migrationJobStore.ts` persists job records and audit events in a single-process JSON store; saved job configuration and checkpoint cursor values are encrypted.
- `docs/openapi.yaml` is the machine-readable API contract. Keep it aligned with route behavior and update [the API reference](api-reference.md) when endpoints change.

## Testing guidance

The configured tests cover job persistence and restart recovery, the API authentication/RBAC/origin/content-type/rate-limit gate, the database host allow-list and TLS modes, verification-policy locking, in-doubt batch replay, standalone health/CORS/security headers, preflight logic (including foreign-key source identity), verification, the migration runner, and deterministic mapping intelligence. API and preflight tests use the in-memory MySQL double in `backend/test-support/mysqlStub.ts` with a temporary data directory, a random encryption key, and synthetic tokens. Live database integration tests and browser end-to-end tests are not configured.

For code changes, run the focused test(s) and the project checks:

```powershell
npm run lint
npm test
npm run build
```

Use disposable database instances for manual discovery and transfer testing. Never place real credentials or database values in test fixtures.

## Security boundary

The API requires a role-based bearer token on every `/api/*` request (`DATABRIDGE_API_TOKENS`); for a loopback-only dev server you may set `DATABRIDGE_AUTH_DISABLED=true`. The UI sends the token entered in the header's **API access token** field (kept in `sessionStorage`) via `apiFetch` in `src/api.ts`; never call `fetch(apiUrl(...))` directly for API routes. Database credentials are still sent from the browser in JSON request bodies, hosts must match `DATABRIDGE_ALLOWED_DB_HOSTS`, and database TLS defaults to `verify` (use `encrypt-only` for local Docker fixtures). CORS is not authentication.
