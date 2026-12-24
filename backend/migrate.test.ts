import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import type mysql from 'mysql2/promise';
import {
  buildConnectionFromEnv,
  migrateTableWithConnections,
  parseMigrationPlan,
} from './migrate.js';

test('parseMigrationPlan validates the repository migration plan and bounds batchSize', async () => {
  const raw = JSON.parse(await readFile(path.resolve(process.cwd(), 'db/migration-plan.json'), 'utf8')) as unknown;
  const plan = parseMigrationPlan(raw);

  assert.equal(plan.jobs.length, 4);
  assert.equal(plan.jobs[0].sourceTable, 'customers');
  assert.equal(plan.jobs[0].targetTable, 'target_customers');
  assert.equal(plan.jobs[3].sourceTable, 'order_items');
  assert.equal(plan.batchSize, 500);
  assert.equal(plan.onDuplicate, 'ignore');
  assert.equal(plan.verificationPolicy.enabled, true);

  const bounded = parseMigrationPlan({
    batchSize: 99999,
    jobs: [
      {
        sourceTable: 'a',
        targetTable: 'b',
        columnBindings: {id: {kind: 'source', sourceColumn: 'id'}},
      },
    ],
  });
  assert.equal(bounded.batchSize, 2000);

  assert.throws(() => parseMigrationPlan({jobs: []}), /non-empty "jobs" array/i);
});

test('buildConnectionFromEnv resolves defaults and validates required fields', () => {
  const source = buildConnectionFromEnv('SOURCE_DB', {SOURCE_DB_USER: 'test_user'});
  assert.equal(source.host, '127.0.0.1');
  assert.equal(source.port, 3307);
  assert.equal(source.database, 'source_db');
  assert.equal(source.engine, 'mysql');

  const dest = buildConnectionFromEnv('DEST_DB', {DEST_DB_USER: 'test_user'});
  assert.equal(dest.port, 3308);
  assert.equal(dest.database, 'destination_db');

  assert.throws(() => buildConnectionFromEnv('SOURCE_DB', {}), /Missing required SOURCE_DB/i);
});

test('migrateTableWithConnections paginates by primary key, applies row filters and literals, and commits batches', async () => {
  const sourceRows = [
    {id: 1, full_name: 'Alice', email: 'alice@example.com'},
    {id: 2, full_name: '   ', email: 'empty@example.com'},
    {id: 3, full_name: 'Bob', email: 'bob@example.com'},
  ];

  let batchCalls = 0;
  const sourceConn = {
    async query(sql: string, params?: unknown[]) {
      if (sql.includes('information_schema.KEY_COLUMN_USAGE')) {
        return [[{columnName: 'id'}]];
      }
      if (sql.startsWith('SELECT COUNT(*)')) {
        return [[{__cnt: sourceRows.length}]];
      }
      batchCalls += 1;
      if (batchCalls === 1) {
        return [sourceRows.slice(0, 2)];
      }
      if (batchCalls === 2) {
        assert.deepEqual(params, [2, 2]);
        return [sourceRows.slice(2)];
      }
      return [[]];
    },
  } as unknown as mysql.Connection;

  const insertedBatches: Array<{sql: string; params: unknown[]}> = [];
  let commits = 0;
  const destConn = {
    async beginTransaction() {},
    async commit() {
      commits += 1;
    },
    async rollback() {
      throw new Error('rollback should not be called');
    },
    async query(sql: string, params: unknown[]) {
      insertedBatches.push({sql, params});
      return [{affectedRows: params.length / 4}];
    },
  } as unknown as mysql.Connection;

  const result = await migrateTableWithConnections(
    sourceConn,
    destConn,
    'source_db',
    {
      sourceTable: 'customers',
      targetTable: 'target_customers',
      columnBindings: {
        id: {kind: 'source', sourceColumn: 'id'},
        customer_name: {kind: 'source', sourceColumn: 'full_name'},
        email: {kind: 'source', sourceColumn: 'email'},
        migrated_from: {kind: 'literal', value: 'source_db'},
      },
      rowFilter: {requireSourceNonEmpty: 'full_name'},
    },
    0,
    {batchSize: 2, onDuplicate: 'ignore'},
  );

  assert.equal(result.sourceRows, 3);
  assert.equal(result.insertedRows, 2);
  assert.equal(result.skippedRows, 1);
  assert.equal(commits, 2);
  assert.equal(insertedBatches.length, 2);
  assert.match(insertedBatches[0].sql, /^INSERT IGNORE INTO `target_customers`/);
  assert.deepEqual(insertedBatches[0].params, [1, 'Alice', 'alice@example.com', 'source_db']);
  assert.deepEqual(insertedBatches[1].params, [3, 'Bob', 'bob@example.com', 'source_db']);
});
