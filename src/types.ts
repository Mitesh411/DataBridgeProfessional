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
