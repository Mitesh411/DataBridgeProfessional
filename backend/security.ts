import {createHash, timingSafeEqual} from 'node:crypto';
import type {IncomingHttpHeaders} from 'node:http';

// ---------------------------------------------------------------------------
// Roles and permissions
// ---------------------------------------------------------------------------

export const ROLES = ['viewer', 'operator', 'approver', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | 'jobs:read'
  | 'metrics:read'
  | 'discovery'
  | 'jobs:run'
  | 'jobs:control'
  | 'verification:run'
  | 'approvals:grant'
  | 'audit:export';

const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  viewer: ['jobs:read', 'metrics:read'],
  operator: ['jobs:read', 'metrics:read', 'discovery', 'jobs:run', 'jobs:control', 'verification:run'],
  approver: ['jobs:read', 'metrics:read', 'approvals:grant'],
  admin: ['jobs:read', 'metrics:read', 'discovery', 'jobs:run', 'jobs:control', 'verification:run', 'approvals:grant', 'audit:export'],
};

export type Principal = {
  name: string;
  roles: Role[];
  permissions: ReadonlySet<Permission>;
};

export function hasPermission(principal: Principal, permission: Permission): boolean {
  return principal.permissions.has(permission);
}

function principalFor(name: string, roles: Role[]): Principal {
  return {name, roles, permissions: new Set(roles.flatMap((role) => ROLE_PERMISSIONS[role]))};
}

// ---------------------------------------------------------------------------
// Token configuration
// ---------------------------------------------------------------------------

type TokenEntry = {name: string; roles: Role[]; hash: Buffer};

export type AuthConfig =
  | {mode: 'disabled'}
  | {mode: 'unconfigured'}
  | {mode: 'tokens'; tokens: TokenEntry[]};

export function hashApiToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

const authConfigCache = new Map<string, AuthConfig>();

/**
 * DATABRIDGE_API_TOKENS holds comma- or newline-separated `name:role[+role]:sha256hex` entries.
 * Only SHA-256 hashes of tokens are configured; raw tokens are never stored server-side.
 */
export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  if ((env.DATABRIDGE_AUTH_DISABLED ?? '').trim().toLowerCase() === 'true') return {mode: 'disabled'};
  const raw = (env.DATABRIDGE_API_TOKENS ?? '').trim();
  if (!raw) return {mode: 'unconfigured'};
  const cached = authConfigCache.get(raw);
  if (cached) return cached;
  const tokens: TokenEntry[] = [];
  for (const entryRaw of raw.split(/[,\n]/)) {
    const entry = entryRaw.trim();
    if (!entry) continue;
    const [name, rolesRaw, hash, ...rest] = entry.split(':');
    if (rest.length > 0 || !name || !rolesRaw || !hash) {
      throw new Error('DATABRIDGE_API_TOKENS entries must use the format name:role[+role]:sha256hex.');
    }
    if (!/^[A-Za-z0-9._@-]{1,64}$/.test(name)) {
      throw new Error(`DATABRIDGE_API_TOKENS contains an invalid principal name: ${name}`);
    }
    const roles = rolesRaw.split('+').map((role) => role.trim().toLowerCase());
    if (roles.length === 0 || roles.some((role) => !(ROLES as readonly string[]).includes(role))) {
      throw new Error(`DATABRIDGE_API_TOKENS entry "${name}" has an invalid role. Use: ${ROLES.join(', ')}.`);
    }
    if (!/^[a-fA-F0-9]{64}$/.test(hash)) {
      throw new Error(`DATABRIDGE_API_TOKENS entry "${name}" must use a 64-character SHA-256 hex hash.`);
    }
    tokens.push({name, roles: [...new Set(roles)] as Role[], hash: Buffer.from(hash, 'hex')});
  }
  if (tokens.length === 0) return {mode: 'unconfigured'};
  const config: AuthConfig = {mode: 'tokens', tokens};
  authConfigCache.set(raw, config);
  return config;
}

export const LOCAL_DEVELOPMENT_PRINCIPAL = principalFor('local-development', ['admin']);

export type AuthenticationResult =
  | {ok: true; principal: Principal}
  | {ok: false; status: 401 | 503; message: string};

export function authenticateRequest(headers: IncomingHttpHeaders, config: AuthConfig): AuthenticationResult {
  if (config.mode === 'disabled') return {ok: true, principal: LOCAL_DEVELOPMENT_PRINCIPAL};
  if (config.mode === 'unconfigured') {
    return {
      ok: false,
      status: 503,
      message: 'API authentication is not configured. Set DATABRIDGE_API_TOKENS, or DATABRIDGE_AUTH_DISABLED=true for loopback-only local development.',
    };
  }
  const header = headers.authorization ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) return {ok: false, status: 401, message: 'Authentication is required.'};
  const presented = Buffer.from(hashApiToken(match[1]), 'hex');
  let matched: TokenEntry | undefined;
  for (const entry of config.tokens) {
    if (timingSafeEqual(presented, entry.hash) && !matched) matched = entry;
  }
  if (!matched) return {ok: false, status: 401, message: 'The access token is invalid.'};
  return {ok: true, principal: principalFor(matched.name, matched.roles)};
}

// ---------------------------------------------------------------------------
// Route permissions
// ---------------------------------------------------------------------------

const JOB_ID = '[0-9a-f-]{36}';
const ROUTE_PERMISSIONS: Array<{method: string; pattern: RegExp; permission: Permission}> = [
  {method: 'GET', pattern: /^\/api\/metrics$/, permission: 'metrics:read'},
  {method: 'GET', pattern: /^\/api\/audit-export$/, permission: 'audit:export'},
  {method: 'GET', pattern: /^\/api\/migration-jobs$/, permission: 'jobs:read'},
  {method: 'GET', pattern: new RegExp(`^/api/migration-jobs/${JOB_ID}(/verification)?$`, 'i'), permission: 'jobs:read'},
  {method: 'POST', pattern: new RegExp(`^/api/migration-jobs/${JOB_ID}/verify$`, 'i'), permission: 'verification:run'},
  {method: 'POST', pattern: new RegExp(`^/api/migration-jobs/${JOB_ID}/approve-verification$`, 'i'), permission: 'approvals:grant'},
  {method: 'POST', pattern: new RegExp(`^/api/migration-jobs/${JOB_ID}/(pause|cancel|resume)$`, 'i'), permission: 'jobs:control'},
  {method: 'POST', pattern: /^\/api\/(test-db-connection|list-tables|table-schema|table-foreign-keys|preflight)$/, permission: 'discovery'},
  {method: 'POST', pattern: /^\/api\/mapped-transfer$/, permission: 'jobs:run'},
];

/** Returns the permission a known API route requires, or null for unknown routes. */
export function requiredPermission(method: string, path: string): Permission | null {
  return ROUTE_PERMISSIONS.find((route) => route.method === method && route.pattern.test(path))?.permission ?? null;
}

/** Routes that open outbound database connections from caller-supplied targets. */
export function isConnectionOpeningRoute(method: string, path: string): boolean {
  return method === 'POST' && (
    /^\/api\/(test-db-connection|list-tables|table-schema|table-foreign-keys|preflight|mapped-transfer)$/.test(path)
    || /^\/api\/migration-jobs\/[^/]+\/(resume|verify)$/.test(path)
  );
}

// ---------------------------------------------------------------------------
// Origin and content-type gate (CSRF protection)
// ---------------------------------------------------------------------------

export function parseAllowedOrigins(raw: string | undefined): string[] {
  const origins = (raw ?? '').split(',').map((origin) => origin.trim()).filter(Boolean);
  for (const origin of origins) {
    const parsed = new URL(origin);
    if (parsed.origin !== origin || !['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error(`CORS_ORIGINS contains an invalid origin: ${origin}`);
    }
  }
  return origins;
}

/** Same-origin requests (Origin host equals the Host header) and configured CORS origins are allowed. */
export function isOriginAllowed(headers: IncomingHttpHeaders, allowedOrigins: string[]): boolean {
  const origin = headers.origin;
  if (!origin) return true;
  if (allowedOrigins.includes(origin)) return true;
  try {
    return Boolean(headers.host) && new URL(origin).host === headers.host;
  } catch {
    return false;
  }
}

export function isJsonContentType(headers: IncomingHttpHeaders): boolean {
  const contentType = (headers['content-type'] ?? '').toLowerCase();
  return contentType === 'application/json' || contentType.startsWith('application/json;');
}

// ---------------------------------------------------------------------------
// Rate limiting for connection-opening routes
// ---------------------------------------------------------------------------

const rateWindows = new Map<string, {windowStart: number; count: number}>();

export function rateLimitPerMinute(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.DATABRIDGE_RATE_LIMIT_PER_MINUTE ?? 60);
  return Number.isInteger(value) && value > 0 ? Math.min(value, 10_000) : 60;
}

/** Fixed one-minute window per client key. Returns seconds to wait, or 0 when allowed. */
export function consumeRateLimit(key: string, limit: number, now = Date.now()): number {
  if (rateWindows.size > 10_000) {
    for (const [candidate, window] of rateWindows) {
      if (now - window.windowStart >= 60_000) rateWindows.delete(candidate);
    }
  }
  const current = rateWindows.get(key);
  if (!current || now - current.windowStart >= 60_000) {
    rateWindows.set(key, {windowStart: now, count: 1});
    return 0;
  }
  if (current.count >= limit) return Math.max(1, Math.ceil((current.windowStart + 60_000 - now) / 1000));
  current.count += 1;
  return 0;
}

// ---------------------------------------------------------------------------
// Error sanitization
// ---------------------------------------------------------------------------

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET',
  'EAI_AGAIN', 'EPIPE', 'ESOCKET', 'ETIMEOUT', 'PROTOCOL_CONNECTION_LOST',
]);

/**
 * Collapses network-level failures into one message so responses cannot be used to
 * fingerprint internal hosts and ports. Other errors keep their message.
 */
export function publicErrorMessage(error: unknown, fallback = 'Request failed.'): string {
  if (typeof error === 'object' && error !== null) {
    const code = (error as {code?: unknown}).code;
    if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) {
      return 'Could not reach the database server. Check the host, port, allow-list, and TLS settings.';
    }
    if ('message' in error) return String((error as {message: unknown}).message);
  }
  return fallback;
}
