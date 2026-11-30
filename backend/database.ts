import mysql, {type RowDataPacket} from 'mysql2/promise';
import pg from 'pg';
import sql from 'mssql';
import type {ConnectionPayload, DatabaseEngine} from '../migrationJobStore.js';

const mysqlIdentRegex = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function getEngine(connection: ConnectionPayload): DatabaseEngine {
  return connection.engine ?? 'mysql';
}

export function quoteMysqlIdent(name: string, label: string): string {
  const identifier = name.trim();
  if (!identifier || !mysqlIdentRegex.test(identifier)) {
    throw new Error(`Invalid ${label} name "${name}". Use letters, digits, and underscores only.`);
  }
  return `\`${identifier}\``;
}

export function quoteIdent(connection: ConnectionPayload, name: string, label: string): string {
  const engine = getEngine(connection);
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

export async function connectToDatabase(connection: ConnectionPayload): Promise<mysql.Connection> {
  const database = await mysql.createConnection({
    host: connection.host,
    port: connection.port,
    user: connection.user,
    password: connection.password,
  });
  try {
    await database.query('USE ??', [connection.database]);
    return database;
  } catch (error) {
    await database.end().catch((closeError: unknown) => {
      console.error(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'warn',
        event: 'database_connection_close_failed',
        host: connection.host,
        database: connection.database,
        message: closeError instanceof Error ? closeError.message : 'Failed to close database connection.',
      }));
    });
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
    await database.end().catch((error: unknown) => {
      console.error(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'warn',
        event: 'database_connection_close_failed',
        host: connection.host,
        database: connection.database,
        message: error instanceof Error ? error.message : 'Failed to close database connection.',
      }));
    });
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
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY'
     ORDER BY ORDINAL_POSITION`,
    [schema, table],
  );
  return rows.map((row) => String(row.columnName));
}

export type DatabaseConnection = mysql.Connection | pg.Client | sql.ConnectionPool;

export async function connectByEngine(connection: ConnectionPayload): Promise<DatabaseConnection> {
  const engine = getEngine(connection);
  if (engine === 'postgresql') {
    const client = new pg.Client({
      host: connection.host,
      port: connection.port || 5432,
      user: connection.user,
      password: connection.password,
      database: connection.database,
    });
    await client.connect();
    return client;
  }
  if (engine === 'sqlserver') {
    const pool = await sql.connect({
      server: connection.host,
      port: connection.port || 1433,
      user: connection.user,
      password: connection.password,
      database: connection.database,
      options: {encrypt: false, trustServerCertificate: true},
    });
    return pool;
  }
  return connectToDatabase(connection);
}

export async function closeDatabaseConnection(connection: DatabaseConnection): Promise<void> {
  if ('end' in connection && typeof connection.end === 'function') {
    await connection.end();
    return;
  }
  if ('close' in connection && typeof connection.close === 'function') {
    await connection.close();
  }
}

export async function withDatabaseConnection<T>(
  connection: ConnectionPayload,
  fn: (database: DatabaseConnection) => Promise<T>,
): Promise<T> {
  const database = await connectByEngine(connection);
  try {
    return await fn(database);
  } finally {
    await closeDatabaseConnection(database).catch((error: unknown) => {
      console.error(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'warn',
        event: 'database_connection_close_failed',
        host: connection.host,
        database: connection.database,
        engine: getEngine(connection),
        message: error instanceof Error ? error.message : 'Failed to close database connection.',
      }));
    });
  }
}
