import type {TestContext} from 'node:test';
import mysql from 'mysql2/promise';

/**
 * In-memory MySQL test double for API, preflight, worker, and verification tests.
 * It answers the information_schema, keyset, INSERT, COUNT, and checksum statements that the
 * backend issues; anything else returns an empty result set. Test data is synthetic.
 */
export type StubColumn = {
  columnName: string;
  columnType: string;
  isNullable?: 'YES' | 'NO';
  columnKey?: string;
  columnDefault?: string | null;
  extra?: string;
};

export type StubTable = {
  columns: StubColumn[];
  foreignKeys?: Array<{columnName: string; referencedTable: string; referencedColumn: string}>;
  uniqueIndexes?: Array<{indexName: string; columns: string[]}>;
  rows?: Array<Record<string, unknown>>;
};

export type StubDatabase = {name: string; tables: Record<string, StubTable>};

export type StubStatement = {port: number; sql: string; params: unknown[]};

export function column(columnName: string, columnType: string, options: Partial<StubColumn> = {}): StubColumn {
  return {columnName, columnType, isNullable: 'NO', columnKey: '', columnDefault: null, extra: '', ...options};
}

function primaryKey(table: StubTable): string[] {
  return table.columns.filter((item) => item.columnKey === 'PRI').map((item) => item.columnName);
}

function tableFrom(sql: string, database: StubDatabase): StubTable | undefined {
  const match = /FROM `(\w+)`/.exec(sql) ?? /INTO `(\w+)`/.exec(sql);
  return match ? database.tables[match[1]] : undefined;
}

function compareKeys(left: unknown[], right: unknown[]): number {
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] as number | string;
    const b = right[index] as number | string;
    if (a < b) return -1;
    if (a > b) return 1;
  }
  return 0;
}

function query(database: StubDatabase, sql: string, params: unknown[]): unknown[] {
  const text = sql.replace(/\s+/g, ' ').trim();
  const tableName = String(params[1] ?? '');
  const metaTable = database.tables[tableName];

  if (text.startsWith('USE ')) return [];
  if (text.includes('information_schema.SCHEMATA')) return [{SCHEMA_NAME: database.name}];
  if (text.startsWith('SELECT DATABASE()')) return [{db: database.name}];
  if (text.includes('information_schema.TABLES') && text.includes('TABLE_NAME = ?')) {
    return metaTable ? [{estimatedRows: metaTable.rows?.length ?? 0, estimatedBytes: 16384}] : [];
  }
  if (text.includes('information_schema.COLUMNS')) {
    return (metaTable?.columns ?? []).map((item, index) => ({
      ordinal: index + 1,
      columnName: item.columnName,
      columnType: item.columnType,
      dataType: item.columnType.split('(')[0],
      isNullable: item.isNullable ?? 'NO',
      columnKey: item.columnKey ?? '',
      columnDefault: item.columnDefault ?? null,
      extra: item.extra ?? '',
      columnComment: '',
    }));
  }
  if (text.includes('KEY_COLUMN_USAGE') && text.includes("CONSTRAINT_NAME = 'PRIMARY'")) {
    return metaTable ? primaryKey(metaTable).map((columnName) => ({columnName})) : [];
  }
  if (text.includes('KEY_COLUMN_USAGE') && text.includes('REFERENCED_TABLE_NAME IS NOT NULL')) {
    return metaTable?.foreignKeys ?? [];
  }
  if (text.includes('information_schema.STATISTICS')) {
    if (!metaTable) return [];
    const indexes = [{indexName: 'PRIMARY', columns: primaryKey(metaTable)}, ...(metaTable.uniqueIndexes ?? [])];
    return indexes.flatMap((index) => index.columns.map((columnName, position) => ({
      indexName: index.indexName,
      columnName,
      sequence: position + 1,
      seq: position + 1,
    })));
  }

  const table = tableFrom(text, database);
  if (/^SELECT COUNT\(\*\) AS __cnt FROM `\w+`$/.test(text)) return [{__cnt: table?.rows?.length ?? 0}];
  if (text.startsWith('SELECT COUNT(*) AS __cnt FROM') && text.includes('LEFT JOIN')) return [{__cnt: 0}];
  if (text.startsWith('SELECT COUNT(DISTINCT')) return [{__cnt: table?.rows?.length ?? 0}];
  if (text.includes('BIT_XOR')) return [{part1: '0000000000000000', part2: '0000000000000000'}];

  if (table && /^SELECT `.+` FROM `\w+`( WHERE \(.+\) > \(.+\))? ORDER BY .+ LIMIT \?$/.test(text)) {
    const keys = primaryKey(table);
    const hasCursor = text.includes(' WHERE ');
    const limit = Number(params[params.length - 1]);
    const cursor = hasCursor ? params.slice(0, keys.length) : null;
    return [...(table.rows ?? [])]
      .sort((a, b) => compareKeys(keys.map((key) => a[key]), keys.map((key) => b[key])))
      .filter((row) => !cursor || compareKeys(keys.map((key) => row[key]), cursor) > 0)
      .slice(0, limit)
      .map((row) => ({...row}));
  }

  const insert = /^INSERT( IGNORE)? INTO `(\w+)` \(([^)]+)\) VALUES/.exec(text);
  if (insert && table) {
    const ignore = Boolean(insert[1]);
    const columns = insert[3].split(',').map((item) => item.trim().replace(/`/g, ''));
    const keys = primaryKey(table);
    table.rows ??= [];
    let affectedRows = 0;
    for (let offset = 0; offset < params.length; offset += columns.length) {
      const row = Object.fromEntries(columns.map((name, index) => [name, params[offset + index]]));
      const duplicate = table.rows.some((existing) => keys.every((key) => existing[key] === row[key]));
      if (duplicate) {
        if (ignore) continue;
        throw Object.assign(new Error(`Duplicate entry for key 'PRIMARY'`), {errno: 1062, code: 'ER_DUP_ENTRY'});
      }
      table.rows.push(row);
      affectedRows += 1;
    }
    return {affectedRows} as unknown as unknown[];
  }
  return [];
}

/** Replaces mysql.createConnection for the test; connections are routed by port. */
export function installMysqlStub(
  context: TestContext,
  databasesByPort: Record<number, StubDatabase>,
): StubStatement[] {
  const statements: StubStatement[] = [];
  context.mock.method(mysql, 'createConnection', async (options: {port: number}) => {
    const database = databasesByPort[options.port];
    if (!database) throw Object.assign(new Error('connect ECONNREFUSED'), {code: 'ECONNREFUSED'});
    return {
      async query(sql: string, params: unknown[] = []) {
        statements.push({port: options.port, sql, params});
        return [query(database, sql, params), []];
      },
      async beginTransaction() {},
      async commit() {},
      async rollback() {},
      async ping() {},
      async end() {},
    };
  });
  return statements;
}
