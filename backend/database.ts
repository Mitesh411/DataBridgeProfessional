import {lookup} from 'node:dns/promises';
import {readFileSync} from 'node:fs';
import {BlockList, isIP} from 'node:net';
import mysql, {type RowDataPacket} from 'mysql2/promise';
import pg from 'pg';
import sql from 'mssql';
import type {ConnectionPayload, DatabaseEngine} from '../migrationJobStore.js';

const mysqlIdentRegex = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const CONNECT_TIMEOUT_MS = 10_000;

export function quoteMysqlIdent(name: string, label: string): string {
  const identifier = name.trim();
  if (!identifier || !mysqlIdentRegex.test(identifier)) {
    throw new Error(`Invalid ${label} name "${name}". Use letters, digits, and underscores only.`);
  }
  return `\`${identifier}\``;
}

/**
 * Dialect-specific identifier quoting. PostgreSQL and SQL Server discovery uses bound
 * parameters only; this helper is reserved for their upcoming transfer adapters.
 */
export function quoteIdent(connection: ConnectionPayload, name: string, label: string): string {
  const engine = connection.engine ?? 'mysql';
  if (engine === 'postgresql') {
    const identifier = name.trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_$]*$/.test(identifier)) {
      throw new Error(`Invalid ${label} name "${name}". Use letters, digits, underscores, and $ only.`);
    }
    return `"${identifier}"`;
  }
  if (engine === 'sqlserver') {
    const identifier = name.trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_$#]*$/.test(identifier)) {
      throw new Error(`Invalid ${label} name "${name}". Use letters, digits, underscores, $, and # only.`);
    }
    return `[${identifier.replace(/\]/g, ']]')}]`;
  }
  return quoteMysqlIdent(name, label);
}

export function defaultPort(engine: DatabaseEngine): number {
  if (engine === 'postgresql') return 5432;
  if (engine === 'sqlserver') return 1433;
  return 3306;
}

// ---------------------------------------------------------------------------
// Transport security (TLS)
// ---------------------------------------------------------------------------

export type DatabaseTlsMode = 'verify' | 'encrypt-only' | 'disabled';

export function getDatabaseTlsMode(env: NodeJS.ProcessEnv = process.env): DatabaseTlsMode {
  const raw = (env.DATABRIDGE_DB_TLS ?? '').trim().toLowerCase();
  if (!raw) return 'verify';
  if (raw === 'verify' || raw === 'encrypt-only' || raw === 'disabled') return raw;
  throw new Error('DATABRIDGE_DB_TLS must be one of: verify, encrypt-only, disabled.');
}

const caCache = new Map<string, string>();

function readTlsCa(env: NodeJS.ProcessEnv): string | undefined {
  const file = env.DATABRIDGE_DB_TLS_CA_FILE?.trim();
  if (!file) return undefined;
  let ca = caCache.get(file);
  if (ca === undefined) {
    ca = readFileSync(file, 'utf8');
    caCache.set(file, ca);
  }
  return ca;
}

export function mysqlTlsOptions(env: NodeJS.ProcessEnv = process.env): {ssl?: {rejectUnauthorized: boolean; ca?: string}} {
  const mode = getDatabaseTlsMode(env);
  if (mode === 'disabled') return {};
  if (mode === 'encrypt-only') return {ssl: {rejectUnauthorized: false}};
  const ca = readTlsCa(env);
  return {ssl: ca ? {rejectUnauthorized: true, ca} : {rejectUnauthorized: true}};
}

export function postgresTlsOptions(env: NodeJS.ProcessEnv = process.env): false | {rejectUnauthorized: boolean; ca?: string} {
  const mode = getDatabaseTlsMode(env);
  if (mode === 'disabled') return false;
  if (mode === 'encrypt-only') return {rejectUnauthorized: false};
  const ca = readTlsCa(env);
  return ca ? {rejectUnauthorized: true, ca} : {rejectUnauthorized: true};
}

export function sqlServerTlsOptions(env: NodeJS.ProcessEnv = process.env): {
  encrypt: boolean;
  trustServerCertificate: boolean;
  cryptoCredentialsDetails?: {ca: string};
} {
  const mode = getDatabaseTlsMode(env);
  if (mode === 'disabled') return {encrypt: false, trustServerCertificate: false};
  if (mode === 'encrypt-only') return {encrypt: true, trustServerCertificate: true};
  const ca = readTlsCa(env);
  return ca
    ? {encrypt: true, trustServerCertificate: false, cryptoCredentialsDetails: {ca}}
    : {encrypt: true, trustServerCertificate: false};
}

// ---------------------------------------------------------------------------
// Database target allow-list (SSRF protection)
// ---------------------------------------------------------------------------

export class DatabaseTargetNotAllowedError extends Error {
  readonly statusCode = 403;
}

type HostAllowList = {
  allowAny: boolean;
  hostnames: Set<string>;
  suffixes: string[];
  addresses: BlockList;
};

const DEFAULT_ALLOWED_HOSTS = 'localhost,127.0.0.0/8,::1';
const allowListCache = new Map<string, HostAllowList>();

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
}

export function parseAllowedDatabaseHosts(raw: string | undefined): HostAllowList {
  const value = raw?.trim() ? raw : DEFAULT_ALLOWED_HOSTS;
  const cached = allowListCache.get(value);
  if (cached) return cached;
  const list: HostAllowList = {allowAny: false, hostnames: new Set(), suffixes: [], addresses: new BlockList()};
  for (const entryRaw of value.split(',')) {
    const entry = normalizeHost(entryRaw);
    if (!entry) continue;
    if (entry === '*') {
      list.allowAny = true;
      continue;
    }
    const slash = entry.indexOf('/');
    if (slash > 0) {
      const network = entry.slice(0, slash);
      const prefix = Number(entry.slice(slash + 1));
      const family = isIP(network);
      if (!family || !Number.isInteger(prefix) || prefix < 0 || prefix > (family === 4 ? 32 : 128)) {
        throw new Error(`DATABRIDGE_ALLOWED_DB_HOSTS contains an invalid CIDR range: ${entryRaw.trim()}`);
      }
      list.addresses.addSubnet(network, prefix, family === 4 ? 'ipv4' : 'ipv6');
    } else if (isIP(entry)) {
      list.addresses.addAddress(entry, isIP(entry) === 4 ? 'ipv4' : 'ipv6');
    } else if (entry.startsWith('*.') && entry.length > 2) {
      list.suffixes.push(entry.slice(1));
    } else if (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(entry)) {
      list.hostnames.add(entry);
    } else {
      throw new Error(`DATABRIDGE_ALLOWED_DB_HOSTS contains an invalid entry: ${entryRaw.trim()}`);
    }
  }
  allowListCache.set(value, list);
  return list;
}

function addressAllowed(list: HostAllowList, address: string): boolean {
  const family = isIP(address);
  if (!family) return false;
  return list.addresses.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * Rejects database targets outside DATABRIDGE_ALLOWED_DB_HOSTS before any socket is opened.
 * Hostnames that are not listed by name must resolve only to allowed addresses.
 */
export async function assertDatabaseTargetAllowed(
  connection: Pick<ConnectionPayload, 'host'>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const list = parseAllowedDatabaseHosts(env.DATABRIDGE_ALLOWED_DB_HOSTS);
  if (list.allowAny) return;
  const host = normalizeHost(connection.host);
  const denied = () => new DatabaseTargetNotAllowedError(
    `Database host "${connection.host.trim()}" is not permitted by DATABRIDGE_ALLOWED_DB_HOSTS.`,
  );
  if (!host) throw denied();
  if (isIP(host)) {
    if (!addressAllowed(list, host)) throw denied();
    return;
  }
  if (list.hostnames.has(host) || list.suffixes.some((suffix) => host.endsWith(suffix))) return;
  let resolved: Array<{address: string}>;
  try {
    resolved = await lookup(host, {all: true, verbatim: true});
  } catch {
    throw denied();
  }
  if (resolved.length === 0 || !resolved.every((entry) => addressAllowed(list, entry.address))) throw denied();
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

function logCloseFailure(connection: ConnectionPayload, error: unknown): void {
  console.error(JSON.stringify({
    timestamp: new Date().toISOString(),
    level: 'warn',
    event: 'database_connection_close_failed',
    host: connection.host,
    database: connection.database,
    engine: connection.engine ?? 'mysql',
    message: error instanceof Error ? error.message : 'Failed to close database connection.',
  }));
}

export async function connectToDatabase(connection: ConnectionPayload): Promise<mysql.Connection> {
  await assertDatabaseTargetAllowed(connection);
  const database = await mysql.createConnection({
    host: connection.host,
    port: connection.port,
    user: connection.user,
    password: connection.password,
    connectTimeout: CONNECT_TIMEOUT_MS,
    ...mysqlTlsOptions(),
  });
  try {
    await database.query('USE ??', [connection.database]);
    return database;
  } catch (error) {
    await database.end().catch((closeError: unknown) => logCloseFailure(connection, closeError));
    throw error;
  }
}

export async function withMysqlConnection<T>(
  connection: ConnectionPayload,
  fn: (database: mysql.Connection) => Promise<T>,
): Promise<T> {
  const database = await connectToDatabase(connection);
  try {
    return await fn(database);
  } finally {
    await database.end().catch((error: unknown) => logCloseFailure(connection, error));
  }
}

export async function withPostgresClient<T>(
  connection: ConnectionPayload,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  await assertDatabaseTargetAllowed(connection);
  const client = new pg.Client({
    host: connection.host,
    port: connection.port || defaultPort('postgresql'),
    user: connection.user,
    password: connection.password,
    database: connection.database,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    ssl: postgresTlsOptions(),
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch((error: unknown) => logCloseFailure(connection, error));
  }
}

/** Uses a dedicated pool per call; the process-global `sql.connect()` pool is never shared across requests. */
export async function withSqlServerPool<T>(
  connection: ConnectionPayload,
  fn: (pool: sql.ConnectionPool) => Promise<T>,
): Promise<T> {
  await assertDatabaseTargetAllowed(connection);
  const pool = new sql.ConnectionPool({
    server: connection.host,
    port: connection.port || defaultPort('sqlserver'),
    user: connection.user,
    password: connection.password,
    database: connection.database,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    options: sqlServerTlsOptions(),
  });
  await pool.connect();
  try {
    return await fn(pool);
  } finally {
    await pool.close().catch((error: unknown) => logCloseFailure(connection, error));
  }
}

export async function getPrimaryKeyColumns(
  database: mysql.Connection,
  schema: string,
  table: string,
): Promise<string[]> {
  const [rows] = await database.query<RowDataPacket[]>(
    `SELECT COLUMN_NAME AS columnName
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY'
     ORDER BY ORDINAL_POSITION`,
    [schema, table],
  );
  return rows.map((row) => String(row.columnName));
}
