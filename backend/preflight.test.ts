import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {
  assessTypeCompatibility,
  blockingFindingsFingerprint,
  detectForeignKeyCycles,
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
