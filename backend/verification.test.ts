import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  compareRowValues,
  computeMismatchFingerprint,
  defaultVerificationPolicy,
  evaluateTableVerification,
  evaluateVerificationOutcome,
  parseVerificationPolicy,
  type TableVerificationInput,
} from './verification.js';

function cleanTableInput(overrides: Partial<TableVerificationInput> = {}): TableVerificationInput {
  return {
    jobIndex: 0,
    sourceTable: 'users',
    targetTable: 'app_users',
    onDuplicate: 'error',
    sharedTargetTable: false,
    sourceRows: 100,
    expectedSourceRows: 100,
    targetRows: 100,
    insertedRows: 100,
    skippedRows: 0,
    failedRows: 0,
    updatedRows: 0,
    keyCoverage: [
      {
        indexName: 'PRIMARY',
        columns: ['id'],
        isPrimary: true,
        mapped: true,
        sourceDistinctCount: 100,
        targetDistinctCount: 100,
        coveragePercent: 100,
        missingKeyCount: 0,
        status: 'matched',
      },
    ],
    foreignKeyValidity: [
      {
        columnName: 'org_id',
        referencedTable: 'organizations',
        referencedColumn: 'id',
        orphanCount: 0,
        valid: true,
      },
    ],
    checksum: {
      status: 'matched',
      algorithm: 'sha256-xor-128',
      sourceChecksum: '0123456789abcdef0123456789abcdef',
      targetChecksum: '0123456789abcdef0123456789abcdef',
    },
    sampleComparison: {
      status: 'matched',
      sampleSizeRequested: 25,
      sampledRows: 25,
      matchedRows: 25,
      missingInTarget: 0,
      mismatchedRows: 0,
      mismatchedColumns: [],
    },
    ...overrides,
  };
}

test('parseVerificationPolicy bounds sample sizes and validates policy modes', () => {
  assert.deepEqual(parseVerificationPolicy(undefined), defaultVerificationPolicy());
  assert.deepEqual(
    parseVerificationPolicy({
      enabled: true,
      mode: 'require-approval',
      sampleComparison: true,
      sampleSize: 9999,
      checksumValidation: false,
    }),
    {
      enabled: true,
      mode: 'require-approval',
      sampleComparison: true,
      sampleSize: 500,
      checksumValidation: false,
      foreignKeyValidation: true,
      keyCoverageValidation: true,
    },
  );
  assert.equal(parseVerificationPolicy({mode: 'invalid-mode'}).mode, 'advisory');
  assert.equal(parseVerificationPolicy({sampleComparison: true, sampleSize: 0}).sampleSize, 1);
});

test('compareRowValues normalizes numeric, boolean, date, buffer, and null values', () => {
  assert.equal(compareRowValues(null, undefined), true);
  assert.equal(compareRowValues(42, '42'), true);
  assert.equal(compareRowValues('12.50', 12.5), true);
  assert.equal(compareRowValues(true, 1), true);
  assert.equal(compareRowValues(new Date('2026-01-01T00:00:00.000Z'), '2026-01-01T00:00:00.000Z'), true);
  assert.equal(compareRowValues(Buffer.from('ab', 'hex'), Buffer.from('ab', 'hex')), true);
  assert.equal(compareRowValues('alice', 'bob'), false);
  assert.equal(compareRowValues('0', null), false);
});

test('evaluateTableVerification passes cleanly when counts, keys, foreign keys, checksum, and samples match', () => {
  const {tableReport, findings} = evaluateTableVerification(cleanTableInput());
  assert.equal(tableReport.status, 'matched');
  assert.equal(findings.length, 0);
  assert.equal(tableReport.rowCounts.rowDelta, 0);
});

test('evaluateTableVerification reports row, key coverage, foreign-key orphan, checksum, and sample drift', () => {
  const {tableReport, findings} = evaluateTableVerification(
    cleanTableInput({
      sourceRows: 100,
      expectedSourceRows: 100,
      targetRows: 95,
      insertedRows: 96,
      skippedRows: 2,
      failedRows: 1,
      keyCoverage: [
        {
          indexName: 'PRIMARY',
          columns: ['id'],
          isPrimary: true,
          mapped: true,
          sourceDistinctCount: 100,
          targetDistinctCount: 95,
          coveragePercent: 95,
          missingKeyCount: 5,
          status: 'mismatch',
        },
      ],
      foreignKeyValidity: [
        {
          columnName: 'org_id',
          referencedTable: 'organizations',
          referencedColumn: 'id',
          orphanCount: 3,
          valid: false,
        },
      ],
      checksum: {
        status: 'mismatch',
        algorithm: 'sha256-xor-128',
        sourceChecksum: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        targetChecksum: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
      sampleComparison: {
        status: 'mismatch',
        sampleSizeRequested: 25,
        sampledRows: 25,
        matchedRows: 22,
        missingInTarget: 2,
        mismatchedRows: 1,
        mismatchedColumns: [{column: 'email', mismatchCount: 1}],
      },
    }),
  );

  assert.equal(tableReport.status, 'drift_detected');
  const categories = new Set(findings.filter((f) => f.severity === 'mismatch').map((f) => f.category));
  assert.equal(categories.has('row_count'), true);
  assert.equal(categories.has('key_coverage'), true);
  assert.equal(categories.has('foreign_key'), true);
  assert.equal(categories.has('checksum'), true);
  assert.equal(categories.has('sample_comparison'), true);
});

test('evaluateVerificationOutcome enforces advisory, require-approval, and block-completion policies', () => {
  const {tableReport, findings} = evaluateTableVerification(
    cleanTableInput({
      checksum: {
        status: 'mismatch',
        algorithm: 'sha256-xor-128',
        sourceChecksum: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        targetChecksum: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
    }),
  );

  const advisory = evaluateVerificationOutcome(
    {...defaultVerificationPolicy(), mode: 'advisory'},
    [tableReport],
    findings,
  );
  assert.equal(advisory.nextJobState, 'Completed');
  assert.equal(advisory.report.status, 'drift_detected');

  const requireApproval = evaluateVerificationOutcome(
    {...defaultVerificationPolicy(), mode: 'require-approval'},
    [tableReport],
    findings,
  );
  assert.equal(requireApproval.nextJobState, 'AwaitingApproval');
  assert.equal(requireApproval.report.status, 'awaiting_approval');

  const blockCompletion = evaluateVerificationOutcome(
    {...defaultVerificationPolicy(), mode: 'block-completion'},
    [tableReport],
    findings,
  );
  assert.equal(blockCompletion.nextJobState, 'Failed');
  assert.equal(blockCompletion.report.status, 'failed');
  assert.match(blockCompletion.errorMessage ?? '', /blocked completion/i);

  assert.equal(
    computeMismatchFingerprint(findings),
    computeMismatchFingerprint([...findings, {
      id: 'extra-info',
      severity: 'info',
      category: 'row_count',
      title: 'Info only',
      detail: 'Does not change mismatch fingerprint.',
      remediation: 'None.',
    }]),
  );
});
