import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {column as stubColumn, installMysqlStub, type StubDatabase} from './test-support/mysqlStub.js';
import {
  assessTypeCompatibility,
  blockingFindingsFingerprint,
  detectForeignKeyCycles,
  inspectTransferPlan,
  type PreflightSchemaColumn,
  type PreflightFinding,
} from './preflight.js';
import type {TransferJob} from '../migrationJobStore.js';
import {getCompletedTransferHistory} from '../migrationJobStore.js';

function column(dataType: string, columnType: string): PreflightSchemaColumn {
  return {
    columnName: 'value',
    dataType,
    columnType,
    isNullable: 'NO',
    columnKey: '',
    columnDefault: null,
    extra: '',
  };
}

test('preflight recognizes unsafe binary conversions and narrower targets', () => {
  assert.equal(assessTypeCompatibility(column('int', 'int'), column('varbinary', 'varbinary(16)'))?.severity, 'blocking');
  assert.equal(assessTypeCompatibility(column('varchar', 'varchar(80)'), column('varchar', 'varchar(20)'))?.severity, 'warning');
  assert.equal(assessTypeCompatibility(column('int', 'int'), column('int', 'int')), null);
});

test('preflight detects dependency cycles across transfer jobs', () => {
  const jobs: TransferJob[] = [
    {sourceTable: 'source_a', targetTable: 'accounts', columnBindings: {}},
    {sourceTable: 'source_b', targetTable: 'orders', columnBindings: {}},
  ];

  assert.deepEqual(
    detectForeignKeyCycles([{child: 0, parent: 1}, {child: 1, parent: 0}], jobs),
    [['accounts', 'orders', 'accounts']],
  );
  assert.deepEqual(detectForeignKeyCycles([{child: 1, parent: 0}], jobs), []);
});

test('blocking approval fingerprint changes when blocker evidence changes', () => {
  const blocker: PreflightFinding = {
    id: 'blocking-1',
    severity: 'blocking',
    title: 'Source table is missing',
    detail: 'Source table "source_db.users" does not exist.',
    remediation: 'Select an existing source table.',
    sourceTable: 'users',
  };
  assert.equal(blockingFindingsFingerprint([blocker]), blockingFindingsFingerprint([{...blocker}]));
  assert.notEqual(blockingFindingsFingerprint([blocker]), blockingFindingsFingerprint([{...blocker, detail: 'Table was restored.'}]));
});

test('preflight history lookup does not initialize or write the job store', async () => {
  const originalDirectory = process.env.DATABRIDGE_DATA_DIR;
  const directory = await mkdtemp(path.join(tmpdir(), 'databridge-preflight-'));
  process.env.DATABRIDGE_DATA_DIR = directory;
  try {
    assert.equal(await getCompletedTransferHistory(), null);
    await assert.rejects(readFile(path.join(directory, 'state.json')), {code: 'ENOENT'});
  } finally {
    if (originalDirectory === undefined) delete process.env.DATABRIDGE_DATA_DIR;
    else process.env.DATABRIDGE_DATA_DIR = originalDirectory;
    await rm(directory, {recursive: true, force: true});
  }
});

// ---------------------------------------------------------------------------
// Full preflight runs against an in-memory MySQL double (synthetic schemas only).
// ---------------------------------------------------------------------------

function sampleSourceDatabase(): StubDatabase {
  return {
    name: 'source_db',
    tables: {
      customers: {columns: [stubColumn('id', 'int', {columnKey: 'PRI'}), stubColumn('full_name', 'varchar(120)'), stubColumn('email', 'varchar(180)')]},
      orders: {
        columns: [stubColumn('id', 'int', {columnKey: 'PRI'}), stubColumn('customer_id', 'int'), stubColumn('order_status', 'varchar(32)')],
        foreignKeys: [{columnName: 'customer_id', referencedTable: 'customers', referencedColumn: 'id'}],
      },
      audit_log: {columns: [stubColumn('id', 'int', {columnKey: 'PRI'}), stubColumn('actor_id', 'int')]},
    },
  };
}

function sampleTargetDatabase(): StubDatabase {
  return {
    name: 'destination_db',
    tables: {
      target_customers: {columns: [stubColumn('id', 'int', {columnKey: 'PRI'}), stubColumn('customer_name', 'varchar(120)'), stubColumn('email', 'varchar(180)')]},
      target_orders: {
        columns: [stubColumn('id', 'int', {columnKey: 'PRI'}), stubColumn('customer_id', 'int'), stubColumn('status', 'varchar(32)')],
        foreignKeys: [{columnName: 'customer_id', referencedTable: 'target_customers', referencedColumn: 'id'}],
      },
    },
  };
}

const customersJob: TransferJob = {
  sourceTable: 'customers',
  targetTable: 'target_customers',
  columnBindings: {
    id: {kind: 'source', sourceColumn: 'id'},
    customer_name: {kind: 'source', sourceColumn: 'full_name'},
    email: {kind: 'source', sourceColumn: 'email'},
  },
};

function ordersJob(sourceTable: string, customerSourceColumn: string): TransferJob {
  return {
    sourceTable,
    targetTable: 'target_orders',
    columnBindings: {
      id: {kind: 'source', sourceColumn: 'id'},
      customer_id: {kind: 'source', sourceColumn: customerSourceColumn},
      ...(sourceTable === 'orders' ? {status: {kind: 'source' as const, sourceColumn: 'order_status'}} : {status: {kind: 'literal' as const, value: 'imported'}}),
    },
  };
}

async function runPreflight(context: TestContext, jobs: TransferJob[]) {
  const directory = await mkdtemp(path.join(tmpdir(), 'databridge-preflight-run-'));
  const originalDirectory = process.env.DATABRIDGE_DATA_DIR;
  process.env.DATABRIDGE_DATA_DIR = directory;
  context.after(async () => {
    if (originalDirectory === undefined) delete process.env.DATABRIDGE_DATA_DIR;
    else process.env.DATABRIDGE_DATA_DIR = originalDirectory;
    await rm(directory, {recursive: true, force: true});
  });
  installMysqlStub(context, {3307: sampleSourceDatabase(), 3308: sampleTargetDatabase()});
  const connection = (port: number, database: string) => ({engine: 'mysql' as const, host: '127.0.0.1', port, user: 'u', password: 'p', database});
  return inspectTransferPlan(connection(3307, 'source_db'), connection(3308, 'destination_db'), jobs, 'error');
}

test('preflight accepts standard foreign-key mappings confirmed by source schema metadata', async (context) => {
  const report = await runPreflight(context, [customersJob, ordersJob('orders', 'customer_id')]);
  const identityFindings = report.findings.filter((finding) => finding.title.startsWith('Foreign-key'));
  assert.deepEqual(identityFindings, []);
  assert.equal(report.summary.blocking, 0);
});

test('preflight blocks child keys whose source reference does not feed the parent key', async (context) => {
  // Source orders.customer_id references customers.id, but the parent key is fed from customers.email.
  const parentFedByEmail: TransferJob = {
    ...customersJob,
    columnBindings: {...customersJob.columnBindings, id: {kind: 'source', sourceColumn: 'email'}},
  };
  const report = await runPreflight(context, [parentFedByEmail, ordersJob('orders', 'customer_id')]);
  const finding = report.findings.find((item) => item.title === 'Foreign-key source identity does not match');
  assert.equal(finding?.severity, 'blocking');
  assert.match(finding?.detail ?? '', /customers\.id/);
});

test('preflight warns when the source schema cannot confirm a foreign-key identity', async (context) => {
  const report = await runPreflight(context, [customersJob, ordersJob('audit_log', 'actor_id')]);
  const finding = report.findings.find((item) => item.title === 'Foreign-key source identity cannot be confirmed');
  assert.equal(finding?.severity, 'warning');
  assert.equal(report.findings.some((item) => item.title === 'Foreign-key source identity does not match'), false);
});

test('preflight blocks foreign keys whose parent key is not mapped from source', async (context) => {
  const parentWithLiteralKey: TransferJob = {
    ...customersJob,
    columnBindings: {...customersJob.columnBindings, id: {kind: 'literal', value: '1'}},
  };
  const report = await runPreflight(context, [parentWithLiteralKey, ordersJob('orders', 'customer_id')]);
  const finding = report.findings.find((item) => item.title === 'Foreign-key parent key is not mapped from source');
  assert.equal(finding?.severity, 'blocking');
});
