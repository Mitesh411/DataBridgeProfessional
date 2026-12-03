export type Step = 'connection' | 'tables' | 'mapping' | 'transfer';

export type DatabaseEngine = 'mysql' | 'mariadb' | 'postgresql' | 'sqlserver';

/** How each target column gets its value for INSERT. */
export type ColumnBinding =
  | { kind: 'source'; sourceColumn: string }
  | { kind: 'literal'; value: string | null };

/** One source → target table transfer: each target column maps from source or a fixed value (e.g. mandatory fields with no source). */
export type MappingPlan = {
  sourceTable: string;
  targetTable: string;
  columnBindings: Record<string, ColumnBinding>;
  /**
   * Optional filter to avoid inserting "empty" child rows.
   * When set, a source row is inserted only if this source column is non-empty.
   */
  rowFilter?: { requireSourceNonEmpty?: string };
};

export type QueuedMappingPlan = MappingPlan & { id: string };

/** Row from GET /api/list-tables (MySQL base tables in the selected database/schema). */
export interface MysqlTableRow {
  name: string;
  schema: string;
  rows: number | null;
  sizeBytes: number | null;
}

/** One foreign key column from POST /api/table-foreign-keys (information_schema.KEY_COLUMN_USAGE). */
export interface MysqlForeignKeyRow {
  columnName: string;
  referencedTable: string;
  referencedColumn: string;
}

/** Column from POST /api/table-schema (information_schema.COLUMNS). */
export interface MysqlColumnSchema {
  ordinal: number;
  columnName: string;
  columnType: string;
  dataType: string;
  isNullable: string;
  columnKey: string;
  columnDefault: string | null;
  extra: string;
  columnComment: string;
}

export interface PreflightFinding {
  id: string;
  severity: 'blocking' | 'warning' | 'info';
  title: string;
  detail: string;
  remediation: string;
  jobIndex?: number;
  sourceTable?: string;
  targetTable?: string;
  column?: string;
}

export interface PreflightTableEvidence {
  host: string;
  database: string;
  table: string;
  exists: boolean;
  estimatedRows: number | null;
  estimatedBytes: number | null;
  primaryKeyColumns: string[];
}

export interface PreflightReport {
  generatedAt: string;
  readOnly: true;
  summary: {blocking: number; warning: number; info: number};
  blockingFingerprint: string;
  estimates: {
    rows: number | null;
    sourceBytes: number | null;
    runtimeSeconds: number | null;
    throughputRowsPerSecond: number | null;
  };
  jobs: Array<{
    jobIndex: number;
    source: PreflightTableEvidence;
    target: PreflightTableEvidence;
  }>;
  findings: PreflightFinding[];
}

export type VerificationPolicyMode = 'advisory' | 'require-approval' | 'block-completion';

export interface VerificationPolicy {
  enabled: boolean;
  mode: VerificationPolicyMode;
  sampleComparison: boolean;
  sampleSize: number;
  checksumValidation: boolean;
  foreignKeyValidation: boolean;
  keyCoverageValidation: boolean;
}

export interface VerificationFinding {
  id: string;
  severity: 'mismatch' | 'warning' | 'info';
  category: 'row_count' | 'key_coverage' | 'foreign_key' | 'checksum' | 'sample_comparison' | 'policy';
  title: string;
  detail: string;
  remediation: string;
  jobIndex?: number;
  sourceTable?: string;
  targetTable?: string;
  column?: string;
}

export interface KeyCoverageResult {
  indexName: string;
  columns: string[];
  isPrimary: boolean;
  mapped: boolean;
  sourceDistinctCount: number | null;
  targetDistinctCount: number | null;
  coveragePercent: number | null;
  missingKeyCount: number | null;
  status: 'matched' | 'mismatch' | 'unmapped';
}

export interface ForeignKeyValidityResult {
  columnName: string;
  referencedTable: string;
  referencedColumn: string;
  orphanCount: number;
  valid: boolean;
}

export interface ChecksumComparisonResult {
  status: 'matched' | 'mismatch' | 'skipped';
  algorithm: 'sha256-xor-128';
  sourceChecksum: string | null;
  targetChecksum: string | null;
  note?: string;
}

export interface SampleComparisonResult {
  status: 'matched' | 'mismatch' | 'skipped';
  sampleSizeRequested: number;
  sampledRows: number;
  matchedRows: number;
  missingInTarget: number;
  mismatchedRows: number;
  mismatchedColumns: Array<{column: string; mismatchCount: number}>;
  note?: string;
}

export interface TableVerificationReport {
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
}

export type VerificationReportStatus =
  | 'passed'
  | 'drift_detected'
  | 'awaiting_approval'
  | 'approved'
  | 'failed'
  | 'skipped';

export interface VerificationReport {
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
}
