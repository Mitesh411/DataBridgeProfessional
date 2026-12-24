import {createHash} from 'node:crypto';
import mysql, {type RowDataPacket} from 'mysql2/promise';
import {getPrimaryKeyColumns, quoteMysqlIdent} from './database.js';
import type {JobResult, TransferJob} from '../migrationJobStore.js';

export type VerificationPolicyMode = 'advisory' | 'require-approval' | 'block-completion';

export type VerificationPolicy = {
  enabled: boolean;
  mode: VerificationPolicyMode;
  sampleComparison: boolean;
  sampleSize: number;
  checksumValidation: boolean;
  foreignKeyValidation: boolean;
  keyCoverageValidation: boolean;
};

export type VerificationSeverity = 'mismatch' | 'warning' | 'info';

export type VerificationCategory =
  | 'row_count'
  | 'key_coverage'
  | 'foreign_key'
  | 'checksum'
  | 'sample_comparison'
  | 'policy';

export type VerificationFinding = {
  id: string;
  severity: VerificationSeverity;
  category: VerificationCategory;
  title: string;
  detail: string;
  remediation: string;
  jobIndex?: number;
  sourceTable?: string;
  targetTable?: string;
  column?: string;
};

export type KeyCoverageResult = {
  indexName: string;
  columns: string[];
  isPrimary: boolean;
  mapped: boolean;
  sourceDistinctCount: number | null;
  targetDistinctCount: number | null;
  coveragePercent: number | null;
  missingKeyCount: number | null;
  status: 'matched' | 'mismatch' | 'unmapped';
};

export type ForeignKeyValidityResult = {
  columnName: string;
  referencedTable: string;
  referencedColumn: string;
  orphanCount: number;
  valid: boolean;
};

export type ChecksumComparisonResult = {
  status: 'matched' | 'mismatch' | 'skipped';
  algorithm: 'sha256-xor-128';
  sourceChecksum: string | null;
  targetChecksum: string | null;
  note?: string;
};

export type SampleComparisonResult = {
  status: 'matched' | 'mismatch' | 'skipped';
  sampleSizeRequested: number;
  sampledRows: number;
  matchedRows: number;
  missingInTarget: number;
  mismatchedRows: number;
  mismatchedColumns: Array<{column: string; mismatchCount: number}>;
  note?: string;
};

export type TableVerificationReport = {
  jobIndex: number;
  sourceTable: string;
  targetTable: string;
  rowCounts: {
    sourceRows: number;
    expectedSourceRows: number;
    targetRows: number;
    insertedRows: number;
    skippedRows: number;
    failedRows: number;
    updatedRows: number;
    rowDelta: number;
  };
  keyCoverage: KeyCoverageResult[];
  foreignKeyValidity: ForeignKeyValidityResult[];
  checksum: ChecksumComparisonResult;
  sampleComparison: SampleComparisonResult;
  status: 'matched' | 'drift_detected';
};

export type VerificationReportStatus =
  | 'passed'
  | 'drift_detected'
  | 'awaiting_approval'
  | 'approved'
  | 'failed'
  | 'skipped';

export type VerificationReport = {
  generatedAt: string;
  readOnly: true;
  policy: VerificationPolicy;
  status: VerificationReportStatus;
  mismatchFingerprint: string;
  approvedAt?: string;
  summary: {
    mismatch: number;
    warning: number;
    info: number;
    tablesVerified: number;
    tablesMatched: number;
    tablesWithDrift: number;
  };
  tables: TableVerificationReport[];
  findings: VerificationFinding[];
};

const MAX_SAMPLE_SIZE = 500;
const DEFAULT_SAMPLE_SIZE = 25;
const NULL_SENTINEL = '__DATABRIDGE_NULL__';

export function defaultVerificationPolicy(): VerificationPolicy {
  return {
    enabled: true,
    mode: 'advisory',
    sampleComparison: false,
    sampleSize: DEFAULT_SAMPLE_SIZE,
    checksumValidation: true,
    foreignKeyValidation: true,
    keyCoverageValidation: true,
  };
}

export function parseVerificationPolicy(raw: unknown): VerificationPolicy {
  const defaults = defaultVerificationPolicy();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }
  const input = raw as Record<string, unknown>;
  const enabled = typeof input.enabled === 'boolean' ? input.enabled : defaults.enabled;
  const rawMode = String(input.mode ?? defaults.mode).toLowerCase().trim();
  const mode: VerificationPolicyMode =
    rawMode === 'require-approval' || rawMode === 'block-completion' || rawMode === 'advisory'
      ? rawMode
      : defaults.mode;
  const sampleComparison =
    typeof input.sampleComparison === 'boolean' ? input.sampleComparison : defaults.sampleComparison;
  const parsedSampleSize = Number(input.sampleSize);
  const sampleSize = Number.isFinite(parsedSampleSize)
    ? Math.max(0, Math.min(MAX_SAMPLE_SIZE, Math.floor(parsedSampleSize)))
    : defaults.sampleSize;
  const checksumValidation =
    typeof input.checksumValidation === 'boolean' ? input.checksumValidation : defaults.checksumValidation;
  const foreignKeyValidation =
    typeof input.foreignKeyValidation === 'boolean' ? input.foreignKeyValidation : defaults.foreignKeyValidation;
  const keyCoverageValidation =
    typeof input.keyCoverageValidation === 'boolean' ? input.keyCoverageValidation : defaults.keyCoverageValidation;

  return {
    enabled,
    mode,
    sampleComparison,
    sampleSize: sampleComparison ? Math.max(1, sampleSize) : sampleSize,
    checksumValidation,
    foreignKeyValidation,
    keyCoverageValidation,
  };
}

const MODE_STRENGTH: Record<VerificationPolicyMode, number> = {
  advisory: 0,
  'require-approval': 1,
  'block-completion': 2,
};

/**
 * Merges a re-verification request into a job's stored policy. Requests may only make the
 * policy stricter (stronger mode, additional checks, larger samples); any attempt to relax
 * a stored setting is reported in `relaxations` and must be rejected by the caller.
 */
export function strengthenVerificationPolicy(
  stored: VerificationPolicy,
  requestedRaw: unknown,
): {policy: VerificationPolicy; relaxations: string[]; strengthened: boolean} {
  const base: VerificationPolicy = {...stored, enabled: true};
  if (requestedRaw === undefined || requestedRaw === null) {
    return {policy: base, relaxations: [], strengthened: false};
  }
  const requested = parseVerificationPolicy({...(requestedRaw as Record<string, unknown>), enabled: true});
  const raw = typeof requestedRaw === 'object' && !Array.isArray(requestedRaw) ? requestedRaw as Record<string, unknown> : {};
  const relaxations: string[] = [];
  if ('mode' in raw && MODE_STRENGTH[requested.mode] < MODE_STRENGTH[base.mode]) relaxations.push(`mode (stored: ${base.mode})`);
  const checks = ['checksumValidation', 'foreignKeyValidation', 'keyCoverageValidation', 'sampleComparison'] as const;
  for (const check of checks) {
    if (check in raw && base[check] && !requested[check]) relaxations.push(check);
  }
  if ('sampleSize' in raw && base.sampleComparison && requested.sampleSize < base.sampleSize) {
    relaxations.push(`sampleSize (stored: ${base.sampleSize})`);
  }
  const merged: VerificationPolicy = {
    enabled: true,
    mode: MODE_STRENGTH[requested.mode] > MODE_STRENGTH[base.mode] ? requested.mode : base.mode,
    checksumValidation: base.checksumValidation || requested.checksumValidation,
    foreignKeyValidation: base.foreignKeyValidation || requested.foreignKeyValidation,
    keyCoverageValidation: base.keyCoverageValidation || requested.keyCoverageValidation,
    sampleComparison: base.sampleComparison || requested.sampleComparison,
    sampleSize: Math.max(base.sampleComparison ? base.sampleSize : 0, requested.sampleComparison ? requested.sampleSize : 0) || base.sampleSize,
  };
  const strengthened = JSON.stringify(merged) !== JSON.stringify(base);
  return {policy: merged, relaxations, strengthened};
}

export function computeMismatchFingerprint(findings: VerificationFinding[]): string {
  const mismatches = findings
    .filter((finding) => finding.severity === 'mismatch')
    .map((finding) => ({
      id: finding.id,
      category: finding.category,
      jobIndex: finding.jobIndex ?? null,
      sourceTable: finding.sourceTable ?? null,
      targetTable: finding.targetTable ?? null,
      column: finding.column ?? null,
      detail: finding.detail,
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return createHash('sha256').update(JSON.stringify(mismatches)).digest('hex');
}

function normalizeComparableValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return value.toString('hex');
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function compareRowValues(expected: unknown, actual: unknown): boolean {
  const left = normalizeComparableValue(expected);
  const right = normalizeComparableValue(actual);
  if (left === right) return true;
  if (left === null || right === null) return false;
  const leftNum = Number(left);
  const rightNum = Number(right);
  if (
    left.trim() !== '' &&
    right.trim() !== '' &&
    Number.isFinite(leftNum) &&
    Number.isFinite(rightNum) &&
    leftNum === rightNum
  ) {
    return true;
  }
  return false;
}

export type TableVerificationInput = {
  jobIndex: number;
  sourceTable: string;
  targetTable: string;
  onDuplicate: 'error' | 'ignore';
  sharedTargetTable: boolean;
  sourceRows: number;
  expectedSourceRows: number;
  targetRows: number;
  insertedRows: number;
  skippedRows: number;
  failedRows: number;
  updatedRows: number;
  keyCoverage: KeyCoverageResult[];
  foreignKeyValidity: ForeignKeyValidityResult[];
  checksum: ChecksumComparisonResult;
  sampleComparison: SampleComparisonResult;
};

export function evaluateTableVerification(input: TableVerificationInput): {
  tableReport: TableVerificationReport;
  findings: VerificationFinding[];
} {
  const findings: VerificationFinding[] = [];
  const prefix = `job-${input.jobIndex}`;
  const rowDelta = input.targetRows - input.expectedSourceRows;

  const accountedRows = input.insertedRows + input.skippedRows + input.failedRows;
  if (input.sourceRows !== accountedRows) {
    findings.push({
      id: `${prefix}-row-accounting-mismatch`,
      severity: 'mismatch',
      category: 'row_count',
      title: 'Row transfer accounting mismatch',
      detail: `Source table "${input.sourceTable}" currently has ${input.sourceRows.toLocaleString()} row(s), but transfer accounted for ${accountedRows.toLocaleString()} (${input.insertedRows.toLocaleString()} inserted, ${input.skippedRows.toLocaleString()} skipped, ${input.failedRows.toLocaleString()} failed).`,
      remediation: 'Verify whether source rows changed during transfer or whether a batch was skipped, then re-run verification.',
      jobIndex: input.jobIndex,
      sourceTable: input.sourceTable,
      targetTable: input.targetTable,
    });
  }

  if (input.failedRows > 0) {
    findings.push({
      id: `${prefix}-failed-rows`,
      severity: 'mismatch',
      category: 'row_count',
      title: 'Failed rows recorded during transfer',
      detail: `${input.failedRows.toLocaleString()} row(s) failed to transfer into "${input.targetTable}".`,
      remediation: 'Inspect job errors and source data, fix constraint or type issues, and re-run the affected table.',
      jobIndex: input.jobIndex,
      sourceTable: input.sourceTable,
      targetTable: input.targetTable,
    });
  }

  if (input.targetRows < input.insertedRows) {
    findings.push({
      id: `${prefix}-target-row-deficit`,
      severity: 'mismatch',
      category: 'row_count',
      title: 'Target row count is lower than inserted row count',
      detail: `Target table "${input.targetTable}" has ${input.targetRows.toLocaleString()} row(s), fewer than the ${input.insertedRows.toLocaleString()} row(s) reported as inserted.`,
      remediation: 'Check for concurrent deletes, triggers, or cascade actions on the target table.',
      jobIndex: input.jobIndex,
      sourceTable: input.sourceTable,
      targetTable: input.targetTable,
    });
  } else if (input.onDuplicate === 'error' && input.targetRows < input.expectedSourceRows) {
    findings.push({
      id: `${prefix}-missing-target-rows`,
      severity: 'mismatch',
      category: 'row_count',
      title: 'Target table is missing expected rows',
      detail: `Expected at least ${input.expectedSourceRows.toLocaleString()} eligible row(s) in "${input.targetTable}", but found ${input.targetRows.toLocaleString()}.`,
      remediation: 'Inspect row filters, duplicate handling, or concurrent modifications and reconcile missing rows.',
      jobIndex: input.jobIndex,
      sourceTable: input.sourceTable,
      targetTable: input.targetTable,
    });
  } else if (input.targetRows > input.expectedSourceRows) {
    findings.push({
      id: `${prefix}-extra-target-rows`,
      severity: input.sharedTargetTable ? 'info' : 'warning',
      category: 'row_count',
      title: input.sharedTargetTable
        ? 'Target table receives rows from multiple jobs'
        : 'Target table has more rows than expected from this source',
      detail: `Target table "${input.targetTable}" has ${input.targetRows.toLocaleString()} row(s) versus ${input.expectedSourceRows.toLocaleString()} eligible source row(s) from "${input.sourceTable}".`,
      remediation: input.sharedTargetTable
        ? 'Multiple jobs in this migration write to this target table; review combined row totals and key coverage.'
        : 'Confirm whether preexisting target rows were intended to remain.',
      jobIndex: input.jobIndex,
      sourceTable: input.sourceTable,
      targetTable: input.targetTable,
    });
  }

  for (const keyResult of input.keyCoverage) {
    if (keyResult.status === 'mismatch') {
      findings.push({
        id: `${prefix}-key-coverage-${keyResult.indexName}`,
        severity: 'mismatch',
        category: 'key_coverage',
        title: `${keyResult.isPrimary ? 'Primary' : 'Unique'} key coverage drift (${keyResult.indexName})`,
        detail: `Index "${keyResult.indexName}" (${keyResult.columns.join(', ')}) covered ${keyResult.targetDistinctCount?.toLocaleString() ?? '0'} of ${keyResult.sourceDistinctCount?.toLocaleString() ?? '0'} distinct source key(s) (${keyResult.coveragePercent?.toFixed(1) ?? '0.0'}%, ${keyResult.missingKeyCount?.toLocaleString() ?? '0'} missing).`,
        remediation: 'Check skipped duplicates, row filters, or missing target rows for the mapped key columns.',
        jobIndex: input.jobIndex,
        sourceTable: input.sourceTable,
        targetTable: input.targetTable,
        column: keyResult.columns.join(', '),
      });
    } else if (keyResult.status === 'unmapped') {
      findings.push({
        id: `${prefix}-key-unmapped-${keyResult.indexName}`,
        severity: 'info',
        category: 'key_coverage',
        title: `${keyResult.isPrimary ? 'Primary' : 'Unique'} key not directly mapped (${keyResult.indexName})`,
        detail: `Target index "${keyResult.indexName}" (${keyResult.columns.join(', ')}) includes columns not mapped from source columns, so key-level coverage was skipped.`,
        remediation: 'Map key columns from source if you want deterministic key-coverage verification.',
        jobIndex: input.jobIndex,
        sourceTable: input.sourceTable,
        targetTable: input.targetTable,
        column: keyResult.columns.join(', '),
      });
    }
  }

  for (const fk of input.foreignKeyValidity) {
    if (!fk.valid) {
      findings.push({
        id: `${prefix}-fk-orphan-${fk.columnName}-${fk.referencedTable}`,
        severity: 'mismatch',
        category: 'foreign_key',
        title: `Orphaned foreign-key references on ${fk.columnName}`,
        detail: `${fk.orphanCount.toLocaleString()} row(s) in "${input.targetTable}.${fk.columnName}" reference missing "${fk.referencedTable}.${fk.referencedColumn}" parent rows.`,
        remediation: 'Ensure parent tables are migrated first with matching identity mappings, and remove or repair orphaned child rows.',
        jobIndex: input.jobIndex,
        sourceTable: input.sourceTable,
        targetTable: input.targetTable,
        column: fk.columnName,
      });
    }
  }

  if (input.checksum.status === 'mismatch') {
    findings.push({
      id: `${prefix}-checksum-mismatch`,
      severity: 'mismatch',
      category: 'checksum',
      title: 'Aggregate checksum mismatch',
      detail: `Aggregate SHA-256 XOR checksum for mapped columns did not match between "${input.sourceTable}" and "${input.targetTable}".${input.checksum.note ? ` ${input.checksum.note}` : ''}`,
      remediation: 'Inspect type coercions, truncation, preexisting target rows, or skipped duplicates using sampled-row comparison.',
      jobIndex: input.jobIndex,
      sourceTable: input.sourceTable,
      targetTable: input.targetTable,
    });
  } else if (input.checksum.status === 'skipped' && input.checksum.note) {
    findings.push({
      id: `${prefix}-checksum-skipped`,
      severity: 'info',
      category: 'checksum',
      title: 'Aggregate checksum skipped',
      detail: input.checksum.note,
      remediation: 'Enable checksum validation or verify when target table holds only the migrated dataset.',
      jobIndex: input.jobIndex,
      sourceTable: input.sourceTable,
      targetTable: input.targetTable,
    });
  }

  if (input.sampleComparison.status === 'mismatch') {
    const columnSummary = input.sampleComparison.mismatchedColumns
      .map((item) => `${item.column} (${item.mismatchCount})`)
      .join(', ');
    findings.push({
      id: `${prefix}-sample-mismatch`,
      severity: 'mismatch',
      category: 'sample_comparison',
      title: 'Sampled-row comparison detected drift',
      detail: `Out of ${input.sampleComparison.sampledRows} sampled row(s), ${input.sampleComparison.missingInTarget} were missing in "${input.targetTable}" and ${input.sampleComparison.mismatchedRows} had value differences${columnSummary ? ` in columns: ${columnSummary}` : ''}.`,
      remediation: 'Review column mappings, data type conversions, and truncation risks for the affected columns.',
      jobIndex: input.jobIndex,
      sourceTable: input.sourceTable,
      targetTable: input.targetTable,
      column: input.sampleComparison.mismatchedColumns[0]?.column,
    });
  } else if (input.sampleComparison.status === 'skipped' && input.sampleComparison.note) {
    findings.push({
      id: `${prefix}-sample-skipped`,
      severity: 'info',
      category: 'sample_comparison',
      title: 'Sampled-row comparison skipped',
      detail: input.sampleComparison.note,
      remediation: 'Map the target primary key from a source column to enable deterministic sampled-row lookups.',
      jobIndex: input.jobIndex,
      sourceTable: input.sourceTable,
      targetTable: input.targetTable,
    });
  }

  const hasMismatch = findings.some((finding) => finding.severity === 'mismatch');
  return {
    tableReport: {
      jobIndex: input.jobIndex,
      sourceTable: input.sourceTable,
      targetTable: input.targetTable,
      rowCounts: {
        sourceRows: input.sourceRows,
        expectedSourceRows: input.expectedSourceRows,
        targetRows: input.targetRows,
        insertedRows: input.insertedRows,
        skippedRows: input.skippedRows,
        failedRows: input.failedRows,
        updatedRows: input.updatedRows,
        rowDelta,
      },
      keyCoverage: input.keyCoverage,
      foreignKeyValidity: input.foreignKeyValidity,
      checksum: input.checksum,
      sampleComparison: input.sampleComparison,
      status: hasMismatch ? 'drift_detected' : 'matched',
    },
    findings,
  };
}

export function evaluateVerificationOutcome(
  policy: VerificationPolicy,
  tables: TableVerificationReport[],
  findings: VerificationFinding[],
  generatedAt = new Date().toISOString(),
): {
  report: VerificationReport;
  nextJobState: 'Completed' | 'AwaitingApproval' | 'Failed';
  errorMessage?: string;
} {
  const mismatch = findings.filter((finding) => finding.severity === 'mismatch').length;
  const warning = findings.filter((finding) => finding.severity === 'warning').length;
  const info = findings.filter((finding) => finding.severity === 'info').length;
  const tablesWithDrift = tables.filter((table) => table.status === 'drift_detected').length;
  const tablesMatched = tables.length - tablesWithDrift;
  const mismatchFingerprint = computeMismatchFingerprint(findings);

  let status: VerificationReportStatus = 'passed';
  let nextJobState: 'Completed' | 'AwaitingApproval' | 'Failed' = 'Completed';
  let errorMessage: string | undefined;

  if (!policy.enabled) {
    status = 'skipped';
  } else if (mismatch > 0) {
    if (policy.mode === 'block-completion') {
      status = 'failed';
      nextJobState = 'Failed';
      errorMessage = `Data quality verification blocked completion: ${mismatch} unresolved mismatch(es) detected across ${tablesWithDrift} table(s).`;
    } else if (policy.mode === 'require-approval') {
      status = 'awaiting_approval';
      nextJobState = 'AwaitingApproval';
    } else {
      status = 'drift_detected';
      nextJobState = 'Completed';
    }
  }

  return {
    report: {
      generatedAt,
      readOnly: true,
      policy,
      status,
      mismatchFingerprint,
      summary: {
        mismatch,
        warning,
        info,
        tablesVerified: tables.length,
        tablesMatched,
        tablesWithDrift,
      },
      tables,
      findings,
    },
    nextJobState,
    errorMessage,
  };
}

function buildSourceFilterClause(requireSourceNonEmpty?: string): string {
  const column = requireSourceNonEmpty?.trim();
  if (!column) return '';
  const quoted = quoteMysqlIdent(column, 'source filter column');
  return ` WHERE ${quoted} IS NOT NULL AND TRIM(CAST(${quoted} AS CHAR)) <> ''`;
}

async function readUniqueIndexes(
  connection: mysql.Connection,
  database: string,
  table: string,
): Promise<Array<{indexName: string; columns: string[]; isPrimary: boolean}>> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT INDEX_NAME AS indexName, COLUMN_NAME AS columnName, SEQ_IN_INDEX AS seq
     FROM information_schema.STATISTICS
     WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_NAME = ? AND NON_UNIQUE = 0
     ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
    [database, table],
  );
  const grouped = new Map<string, string[]>();
  for (const row of rows) {
    const indexName = String(row.indexName ?? '');
    const columnName = String(row.columnName ?? '');
    if (!indexName || !columnName) continue;
    const list = grouped.get(indexName) ?? [];
    list.push(columnName);
    grouped.set(indexName, list);
  }
  return [...grouped.entries()].map(([indexName, columns]) => ({
    indexName,
    columns,
    isPrimary: indexName === 'PRIMARY',
  }));
}

async function readForeignKeys(
  connection: mysql.Connection,
  database: string,
  table: string,
): Promise<Array<{columnName: string; referencedTable: string; referencedColumn: string}>> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT COLUMN_NAME AS columnName, REFERENCED_TABLE_NAME AS referencedTable,
            REFERENCED_COLUMN_NAME AS referencedColumn
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
     ORDER BY COLUMN_NAME, REFERENCED_TABLE_NAME`,
    [database, table],
  );
  return rows.map((row) => ({
    columnName: String(row.columnName ?? ''),
    referencedTable: String(row.referencedTable ?? ''),
    referencedColumn: String(row.referencedColumn ?? ''),
  }));
}

async function computeAggregateChecksum(
  connection: mysql.Connection,
  table: string,
  expressions: string[],
  params: unknown[],
  whereClause: string,
): Promise<string> {
  const qTable = quoteMysqlIdent(table, 'table');
  const rowPayload = `CONCAT_WS('|', ${expressions.join(', ')})`;
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT
       LPAD(LOWER(HEX(COALESCE(BIT_XOR(CAST(CONV(SUBSTRING(SHA2(${rowPayload}, 256), 1, 16), 16, 10) AS UNSIGNED)), 0))), 16, '0') AS part1,
       LPAD(LOWER(HEX(COALESCE(BIT_XOR(CAST(CONV(SUBSTRING(SHA2(${rowPayload}, 256), 17, 16), 16, 10) AS UNSIGNED)), 0))), 16, '0') AS part2
     FROM ${qTable}${whereClause}`,
    [...params, ...params],
  );
  const part1 = String(rows[0]?.part1 ?? '0000000000000000');
  const part2 = String(rows[0]?.part2 ?? '0000000000000000');
  return `${part1}${part2}`;
}

async function runSampledRowComparison(
  sourceConn: mysql.Connection,
  destConn: mysql.Connection,
  sourceDatabase: string,
  destDatabase: string,
  job: TransferJob,
  sampleSize: number,
): Promise<SampleComparisonResult> {
  if (sampleSize <= 0) {
    return {
      status: 'skipped',
      sampleSizeRequested: 0,
      sampledRows: 0,
      matchedRows: 0,
      missingInTarget: 0,
      mismatchedRows: 0,
      mismatchedColumns: [],
      note: 'Sample size was set to 0.',
    };
  }

  const targetPkCols = await getPrimaryKeyColumns(destConn, destDatabase, job.targetTable);
  const sourcePkCols = await getPrimaryKeyColumns(sourceConn, sourceDatabase, job.sourceTable);
  if (targetPkCols.length === 0) {
    return {
      status: 'skipped',
      sampleSizeRequested: sampleSize,
      sampledRows: 0,
      matchedRows: 0,
      missingInTarget: 0,
      mismatchedRows: 0,
      mismatchedColumns: [],
      note: `Target table "${job.targetTable}" has no primary key for deterministic sampled-row lookup.`,
    };
  }

  const pkMappings: Array<{targetColumn: string; sourceColumn: string}> = [];
  for (const targetPk of targetPkCols) {
    const binding = job.columnBindings[targetPk];
    if (!binding || binding.kind !== 'source') {
      return {
        status: 'skipped',
        sampleSizeRequested: sampleSize,
        sampledRows: 0,
        matchedRows: 0,
        missingInTarget: 0,
        mismatchedRows: 0,
        mismatchedColumns: [],
        note: `Target primary key column "${targetPk}" is not mapped from a source column.`,
      };
    }
    pkMappings.push({targetColumn: targetPk, sourceColumn: binding.sourceColumn});
  }

  const targetCols = Object.keys(job.columnBindings);
  const sourceColsNeeded = [
    ...new Set([
      ...sourcePkCols,
      ...pkMappings.map((item) => item.sourceColumn),
      ...targetCols
        .map((targetCol) => job.columnBindings[targetCol])
        .filter((binding): binding is {kind: 'source'; sourceColumn: string} => binding.kind === 'source')
        .map((binding) => binding.sourceColumn),
    ]),
  ];

  const qSource = quoteMysqlIdent(job.sourceTable, 'source table');
  const qTarget = quoteMysqlIdent(job.targetTable, 'target table');
  const sourceSelect = sourceColsNeeded.map((column) => quoteMysqlIdent(column, 'source column')).join(', ');
  const orderCols = (sourcePkCols.length > 0 ? sourcePkCols : pkMappings.map((item) => item.sourceColumn))
    .map((column) => quoteMysqlIdent(column, 'source primary key'))
    .join(', ');
  const filterWhere = buildSourceFilterClause(job.rowFilter?.requireSourceNonEmpty);

  const [sampleSourceRows] = await sourceConn.query<RowDataPacket[]>(
    `SELECT ${sourceSelect} FROM ${qSource}${filterWhere} ORDER BY ${orderCols} LIMIT ?`,
    [sampleSize],
  );

  if (sampleSourceRows.length === 0) {
    return {
      status: 'matched',
      sampleSizeRequested: sampleSize,
      sampledRows: 0,
      matchedRows: 0,
      missingInTarget: 0,
      mismatchedRows: 0,
      mismatchedColumns: [],
    };
  }

  const targetSelect = targetCols.map((column) => quoteMysqlIdent(column, 'target column')).join(', ');
  const targetLookupWhere = pkMappings
    .map((item) => `${quoteMysqlIdent(item.targetColumn, 'target primary key')} = ?`)
    .join(' AND ');

  let matchedRows = 0;
  let missingInTarget = 0;
  let mismatchedRows = 0;
  const mismatchCounts = new Map<string, number>();

  for (const sourceRow of sampleSourceRows) {
    const keyParams = pkMappings.map((item) => sourceRow[item.sourceColumn] ?? null);
    const [targetRows] = await destConn.query<RowDataPacket[]>(
      `SELECT ${targetSelect} FROM ${qTarget} WHERE ${targetLookupWhere} LIMIT 1`,
      keyParams,
    );
    const targetRow = targetRows[0];
    if (!targetRow) {
      missingInTarget += 1;
      continue;
    }

    let rowHasMismatch = false;
    for (const targetCol of targetCols) {
      const binding = job.columnBindings[targetCol];
      const expected = binding.kind === 'literal' ? binding.value : (sourceRow[binding.sourceColumn] ?? null);
      const actual = targetRow[targetCol] ?? null;
      if (!compareRowValues(expected, actual)) {
        rowHasMismatch = true;
        mismatchCounts.set(targetCol, (mismatchCounts.get(targetCol) ?? 0) + 1);
      }
    }
    if (rowHasMismatch) mismatchedRows += 1;
    else matchedRows += 1;
  }

  const mismatchedColumns = [...mismatchCounts.entries()]
    .map(([column, mismatchCount]) => ({column, mismatchCount}))
    .sort((a, b) => b.mismatchCount - a.mismatchCount || a.column.localeCompare(b.column));

  return {
    status: missingInTarget > 0 || mismatchedRows > 0 ? 'mismatch' : 'matched',
    sampleSizeRequested: sampleSize,
    sampledRows: sampleSourceRows.length,
    matchedRows,
    missingInTarget,
    mismatchedRows,
    mismatchedColumns,
  };
}

export async function verifyMigrationJob(
  sourceConn: mysql.Connection,
  destConn: mysql.Connection,
  sourceDatabase: string,
  destDatabase: string,
  transferJobs: TransferJob[],
  results: JobResult[],
  onDuplicate: 'error' | 'ignore',
  policy: VerificationPolicy,
): Promise<{
  report: VerificationReport;
  nextJobState: 'Completed' | 'AwaitingApproval' | 'Failed';
  errorMessage?: string;
}> {
  if (!policy.enabled) {
    return evaluateVerificationOutcome(policy, [], []);
  }

  const targetCountsByTable = new Map<string, number>();
  for (const job of transferJobs) {
    targetCountsByTable.set(job.targetTable, (targetCountsByTable.get(job.targetTable) ?? 0) + 1);
  }

  const tableReports: TableVerificationReport[] = [];
  const allFindings: VerificationFinding[] = [];

  for (let jobIndex = 0; jobIndex < transferJobs.length; jobIndex += 1) {
    const job = transferJobs[jobIndex];
    const result = results.find((item) => item.jobIndex === jobIndex);
    const qSource = quoteMysqlIdent(job.sourceTable, 'source table');
    const qTarget = quoteMysqlIdent(job.targetTable, 'target table');
    const filterWhere = buildSourceFilterClause(job.rowFilter?.requireSourceNonEmpty);

    const [sourceCountRows] = await sourceConn.query<RowDataPacket[]>(`SELECT COUNT(*) AS __cnt FROM ${qSource}`);
    const sourceRows = Number(sourceCountRows[0]?.__cnt ?? 0);

    let expectedSourceRows = sourceRows;
    if (filterWhere) {
      const [filteredCountRows] = await sourceConn.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS __cnt FROM ${qSource}${filterWhere}`,
      );
      expectedSourceRows = Number(filteredCountRows[0]?.__cnt ?? 0);
    }

    const [targetCountRows] = await destConn.query<RowDataPacket[]>(`SELECT COUNT(*) AS __cnt FROM ${qTarget}`);
    const targetRows = Number(targetCountRows[0]?.__cnt ?? 0);

    const keyCoverage: KeyCoverageResult[] = [];
    if (policy.keyCoverageValidation) {
      const uniqueIndexes = await readUniqueIndexes(destConn, destDatabase, job.targetTable);
      for (const index of uniqueIndexes) {
        const mappedSourceCols: string[] = [];
        let allMappedFromSource = true;
        for (const col of index.columns) {
          const binding = job.columnBindings[col];
          if (binding && binding.kind === 'source') {
            mappedSourceCols.push(binding.sourceColumn);
          } else {
            allMappedFromSource = false;
            break;
          }
        }
        if (!allMappedFromSource) {
          keyCoverage.push({
            indexName: index.indexName,
            columns: index.columns,
            isPrimary: index.isPrimary,
            mapped: false,
            sourceDistinctCount: null,
            targetDistinctCount: null,
            coveragePercent: null,
            missingKeyCount: null,
            status: 'unmapped',
          });
          continue;
        }

        const sourceKeyExpr = mappedSourceCols.map((col) => quoteMysqlIdent(col, 'source key column')).join(', ');
        const targetKeyExpr = index.columns.map((col) => quoteMysqlIdent(col, 'target key column')).join(', ');
        const [srcDistinctRows] = await sourceConn.query<RowDataPacket[]>(
          `SELECT COUNT(DISTINCT ${sourceKeyExpr}) AS __cnt FROM ${qSource}${filterWhere}`,
        );
        const [dstDistinctRows] = await destConn.query<RowDataPacket[]>(
          `SELECT COUNT(DISTINCT ${targetKeyExpr}) AS __cnt FROM ${qTarget}`,
        );
        const sourceDistinctCount = Number(srcDistinctRows[0]?.__cnt ?? 0);
        const targetDistinctCount = Number(dstDistinctRows[0]?.__cnt ?? 0);
        const missingKeyCount = Math.max(0, sourceDistinctCount - targetDistinctCount);
        const coveragePercent =
          sourceDistinctCount === 0
            ? 100
            : Math.min(100, Number(((targetDistinctCount / sourceDistinctCount) * 100).toFixed(2)));
        keyCoverage.push({
          indexName: index.indexName,
          columns: index.columns,
          isPrimary: index.isPrimary,
          mapped: true,
          sourceDistinctCount,
          targetDistinctCount,
          coveragePercent,
          missingKeyCount,
          status: missingKeyCount > 0 ? 'mismatch' : 'matched',
        });
      }
    }

    const foreignKeyValidity: ForeignKeyValidityResult[] = [];
    if (policy.foreignKeyValidation) {
      const fks = await readForeignKeys(destConn, destDatabase, job.targetTable);
      for (const fk of fks) {
        const qFkCol = quoteMysqlIdent(fk.columnName, 'foreign key column');
        const qRefTable = quoteMysqlIdent(fk.referencedTable, 'referenced table');
        const qRefCol = quoteMysqlIdent(fk.referencedColumn, 'referenced column');
        const [orphanRows] = await destConn.query<RowDataPacket[]>(
          `SELECT COUNT(*) AS __cnt
           FROM ${qTarget} AS __child
           LEFT JOIN ${qRefTable} AS __parent
             ON __child.${qFkCol} = __parent.${qRefCol}
           WHERE __child.${qFkCol} IS NOT NULL AND __parent.${qRefCol} IS NULL`,
        );
        const orphanCount = Number(orphanRows[0]?.__cnt ?? 0);
        foreignKeyValidity.push({
          columnName: fk.columnName,
          referencedTable: fk.referencedTable,
          referencedColumn: fk.referencedColumn,
          orphanCount,
          valid: orphanCount === 0,
        });
      }
    }

    let checksum: ChecksumComparisonResult;
    if (!policy.checksumValidation) {
      checksum = {
        status: 'skipped',
        algorithm: 'sha256-xor-128',
        sourceChecksum: null,
        targetChecksum: null,
        note: 'Aggregate checksum validation is disabled by verification policy.',
      };
    } else {
      const targetCols = Object.keys(job.columnBindings).sort();
      const sourceExprs: string[] = [];
      const sourceParams: unknown[] = [];
      const targetExprs: string[] = [];

      for (const targetCol of targetCols) {
        const binding = job.columnBindings[targetCol];
        const qTargetCol = quoteMysqlIdent(targetCol, 'target column');
        targetExprs.push(`COALESCE(CAST(${qTargetCol} AS CHAR), '${NULL_SENTINEL}')`);
        if (binding.kind === 'source') {
          const qSourceCol = quoteMysqlIdent(binding.sourceColumn, 'source column');
          sourceExprs.push(`COALESCE(CAST(${qSourceCol} AS CHAR), '${NULL_SENTINEL}')`);
        } else if (binding.value === null) {
          sourceExprs.push(`'${NULL_SENTINEL}'`);
        } else {
          sourceExprs.push(`COALESCE(CAST(? AS CHAR), '${NULL_SENTINEL}')`);
          sourceParams.push(binding.value);
        }
      }

      const sourceChecksum = await computeAggregateChecksum(sourceConn, job.sourceTable, sourceExprs, sourceParams, filterWhere);
      const targetChecksum = await computeAggregateChecksum(destConn, job.targetTable, targetExprs, [], '');
      const matched = sourceChecksum === targetChecksum;
      checksum = {
        status: matched ? 'matched' : 'mismatch',
        algorithm: 'sha256-xor-128',
        sourceChecksum,
        targetChecksum,
        note: matched
          ? undefined
          : targetRows !== expectedSourceRows
            ? 'Target row count differs from eligible source rows, which affects full-table aggregate checksums.'
            : undefined,
      };
    }

    const sampleComparison: SampleComparisonResult = policy.sampleComparison
      ? await runSampledRowComparison(sourceConn, destConn, sourceDatabase, destDatabase, job, policy.sampleSize)
      : {
          status: 'skipped',
          sampleSizeRequested: 0,
          sampledRows: 0,
          matchedRows: 0,
          missingInTarget: 0,
          mismatchedRows: 0,
          mismatchedColumns: [],
        };

    const {tableReport, findings} = evaluateTableVerification({
      jobIndex,
      sourceTable: job.sourceTable,
      targetTable: job.targetTable,
      onDuplicate,
      sharedTargetTable: (targetCountsByTable.get(job.targetTable) ?? 1) > 1,
      sourceRows,
      expectedSourceRows,
      targetRows,
      insertedRows: result?.insertedRows ?? 0,
      skippedRows: result?.skippedRows ?? 0,
      failedRows: result?.failedRows ?? 0,
      updatedRows: result?.updatedRows ?? 0,
      keyCoverage,
      foreignKeyValidity,
      checksum,
      sampleComparison,
    });

    tableReports.push(tableReport);
    allFindings.push(...findings);
  }

  return evaluateVerificationOutcome(policy, tableReports, allFindings);
}
