import {createHash} from 'node:crypto';
import mysql, {type RowDataPacket} from 'mysql2/promise';
import {connectToDatabase, quoteMysqlIdent} from './database.js';
import {getCompletedTransferHistory, type ConnectionPayload, type TransferJob} from '../migrationJobStore.js';

export type PreflightSeverity = 'blocking' | 'warning' | 'info';

export type PreflightFinding = {
  id: string;
  severity: PreflightSeverity;
  title: string;
  detail: string;
  remediation: string;
  jobIndex?: number;
  sourceTable?: string;
  targetTable?: string;
  column?: string;
};

export type PreflightTableEvidence = {
  host: string;
  database: string;
  table: string;
  exists: boolean;
  estimatedRows: number | null;
  estimatedBytes: number | null;
  primaryKeyColumns: string[];
};

export type PreflightReport = {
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
};

export type PreflightSchemaColumn = {
  columnName: string;
  columnType: string;
  dataType: string;
  isNullable: string;
  columnKey: string;
  columnDefault: string | null;
  extra: string;
};

type TableProfile = {
  estimatedRows: number | null;
  estimatedBytes: number | null;
  columns: PreflightSchemaColumn[];
};

type UniqueIndexColumn = {indexName: string; columnName: string; sequence: number};
type ForeignKey = {columnName: string; referencedTable: string; referencedColumn: string};
const UNIQUE_SCAN_LIMIT = 5000;
const UNIQUE_SCAN_PAGE_SIZE = 200;

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function normalizeType(type: string): string {
  return type.toLowerCase().split('(')[0].trim();
}

function typeFamily(dataType: string): 'numeric' | 'text' | 'temporal' | 'binary' | 'json' | 'other' {
  const type = normalizeType(dataType);
  if (['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint', 'decimal', 'numeric', 'float', 'double', 'real', 'bit', 'bool', 'boolean', 'year'].includes(type)) {
    return 'numeric';
  }
  if (['char', 'varchar', 'tinytext', 'text', 'mediumtext', 'longtext', 'enum', 'set'].includes(type)) return 'text';
  if (['date', 'datetime', 'timestamp', 'time'].includes(type)) return 'temporal';
  if (['binary', 'varbinary', 'tinyblob', 'blob', 'mediumblob', 'longblob'].includes(type)) return 'binary';
  if (type === 'json') return 'json';
  return 'other';
}

function typeCompatibility(source: PreflightSchemaColumn, target: PreflightSchemaColumn): {
  severity: PreflightSeverity;
  detail: string;
} | null {
  const sourceType = normalizeType(source.dataType);
  const targetType = normalizeType(target.dataType);
  if (sourceType === targetType && source.columnType.toLowerCase() === target.columnType.toLowerCase()) return null;

  const sourceFamily = typeFamily(source.dataType);
  const targetFamily = typeFamily(target.dataType);
  const incompatible =
    (sourceFamily === 'binary' && targetFamily !== 'binary') ||
    (targetFamily === 'binary' && sourceFamily !== 'binary');
  if (incompatible) {
    return {
      severity: 'blocking',
      detail: `Source type ${source.columnType} cannot be safely mapped to binary target type ${target.columnType}.`,
    };
  }

  const sourceLength = source.columnType.match(/\((\d+)(?:,(\d+))?\)/);
  const targetLength = target.columnType.match(/\((\d+)(?:,(\d+))?\)/);
  if (sourceLength && targetLength) {
    const sourceCapacity = Number(sourceLength[1]);
    const targetCapacity = Number(targetLength[1]);
    const sourceScale = Number(sourceLength[2] ?? 0);
    const targetScale = Number(targetLength[2] ?? 0);
    if (targetCapacity < sourceCapacity || targetScale < sourceScale) {
      return {
        severity: 'warning',
        detail: `Target type ${target.columnType} may truncate or round values from source type ${source.columnType}.`,
      };
    }
  }

  if (sourceFamily !== targetFamily || sourceType !== targetType) {
    return {
      severity: 'warning',
      detail: `Source type ${source.columnType} is converted to target type ${target.columnType}; verify value ranges and conversion behavior.`,
    };
  }
  return null;
}

async function readTableProfile(
  connection: mysql.Connection,
  database: string,
  table: string,
): Promise<TableProfile | null> {
  const [tableRows] = await connection.query<RowDataPacket[]>(
    `SELECT TABLE_ROWS AS estimatedRows, DATA_LENGTH + INDEX_LENGTH AS estimatedBytes
     FROM information_schema.TABLES
     WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_NAME = ? AND TABLE_TYPE = 'BASE TABLE'`,
    [database, table],
  );
  if (!tableRows[0]) return null;

  const [columnRows] = await connection.query<RowDataPacket[]>(
    `SELECT COLUMN_NAME AS columnName, COLUMN_TYPE AS columnType, DATA_TYPE AS dataType,
       IS_NULLABLE AS isNullable, COLUMN_KEY AS columnKey, COLUMN_DEFAULT AS columnDefault,
       EXTRA AS extra
     FROM information_schema.COLUMNS
     WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_NAME = ?
     ORDER BY ORDINAL_POSITION`,
    [database, table],
  );
  return {
    estimatedRows: nullableNumber(tableRows[0].estimatedRows),
    estimatedBytes: nullableNumber(tableRows[0].estimatedBytes),
    columns: columnRows.map((row) => ({
      columnName: String(row.columnName),
      columnType: String(row.columnType),
      dataType: String(row.dataType),
      isNullable: String(row.isNullable),
      columnKey: String(row.columnKey ?? ''),
      columnDefault: row.columnDefault === null || row.columnDefault === undefined ? null : String(row.columnDefault),
      extra: String(row.extra ?? ''),
    })),
  };
}

async function readUniqueIndexes(
  connection: mysql.Connection,
  database: string,
  table: string,
): Promise<Map<string, string[]>> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT INDEX_NAME AS indexName, COLUMN_NAME AS columnName, SEQ_IN_INDEX AS sequence
     FROM information_schema.STATISTICS
     WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_NAME = ? AND NON_UNIQUE = 0
     ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
    [database, table],
  );
  const indexes = new Map<string, UniqueIndexColumn[]>();
  for (const row of rows) {
    const name = String(row.indexName);
    const columns = indexes.get(name) ?? [];
    columns.push({
      indexName: name,
      columnName: String(row.columnName),
      sequence: Number(row.sequence),
    });
    indexes.set(name, columns);
  }
  return new Map(
    [...indexes.entries()].map(([name, columns]) => [
      name,
      columns.sort((a, b) => a.sequence - b.sequence).map((column) => column.columnName),
    ]),
  );
}

async function readForeignKeys(
  connection: mysql.Connection,
  database: string,
  table: string,
): Promise<ForeignKey[]> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT COLUMN_NAME AS columnName, REFERENCED_TABLE_NAME AS referencedTable,
       REFERENCED_COLUMN_NAME AS referencedColumn
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
     ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION`,
    [database, table],
  );
  return rows.map((row) => ({
    columnName: String(row.columnName),
    referencedTable: String(row.referencedTable),
    referencedColumn: String(row.referencedColumn),
  }));
}

function filterSql(job: TransferJob): string {
  const column = job.rowFilter?.requireSourceNonEmpty?.trim();
  if (!column) return '';
  const quoted = quoteMysqlIdent(column, 'source filter column');
  return ` WHERE ${quoted} IS NOT NULL AND ${quoted} <> ''`;
}

async function hasUniqueConflict(
  sourceConnection: mysql.Connection,
  destinationConnection: mysql.Connection,
  sourceTable: string,
  targetTable: string,
  job: TransferJob,
  targetIndexColumns: string[],
): Promise<'source-duplicate' | 'target-conflict' | 'target-check-incomplete' | null> {
  const bindings = targetIndexColumns.map((column) =>
    Object.entries(job.columnBindings).find(([name]) => name.toLowerCase() === column.toLowerCase())?.[1],
  );
  if (bindings.some((binding) => !binding || (binding.kind === 'literal' && binding.value === null))) return null;

  const projectionParams: unknown[] = [];
  const projection = targetIndexColumns.map((targetColumn, index) => {
    const binding = bindings[index];
    if (binding.kind === 'source') {
      return `${quoteMysqlIdent(binding.sourceColumn, 'source column')} AS ${quoteMysqlIdent(`__key_${index}`, 'preflight alias')}`;
    }
    projectionParams.push(binding.value);
    return `? AS ${quoteMysqlIdent(`__key_${index}`, 'preflight alias')}`;
  });
  const aliases = targetIndexColumns.map((_, index) => `incoming.${quoteMysqlIdent(`__key_${index}`, 'preflight alias')}`);
  const groupedColumns = aliases.join(', ');
  const noNullKeys = aliases.map((alias) => `COUNT(${alias}) = COUNT(*)`).join(' AND ');
  const source = quoteMysqlIdent(sourceTable, 'source table');
  const target = quoteMysqlIdent(targetTable, 'target table');
  const derivedTable = `(SELECT ${projection.join(', ')} FROM ${source}${filterSql(job)} LIMIT ?) AS incoming`;
  const [duplicates] = await sourceConnection.query<RowDataPacket[]>(
    `SELECT 1 FROM ${derivedTable}
     GROUP BY ${groupedColumns}
     HAVING COUNT(*) > 1 AND ${noNullKeys}
     LIMIT 1`,
    [...projectionParams, UNIQUE_SCAN_LIMIT + 1],
  );
  if (duplicates.length > 0) return 'source-duplicate';
  const [unscannedSourceRows] = await sourceConnection.query<RowDataPacket[]>(
    `SELECT 1 FROM ${source}${filterSql(job)} LIMIT 1 OFFSET ?`,
    [UNIQUE_SCAN_LIMIT],
  );
  const sourceScanIncomplete = unscannedSourceRows.length > 0;

  for (let offset = 0; offset < UNIQUE_SCAN_LIMIT; offset += UNIQUE_SCAN_PAGE_SIZE) {
    const [values] = await sourceConnection.query<RowDataPacket[]>(
      `SELECT DISTINCT ${projection.join(', ')} FROM ${source}${filterSql(job)}
       ORDER BY ${aliases.map((alias) => alias.slice('incoming.'.length)).join(', ')}
       LIMIT ? OFFSET ?`,
      [...projectionParams, UNIQUE_SCAN_PAGE_SIZE, offset],
    );
    if (values.length === 0) return sourceScanIncomplete ? 'target-check-incomplete' : null;
    const candidates = values
      .map((row) => targetIndexColumns.map((_, index) => row[`__key_${index}`]))
      .filter((valuesForKey) => valuesForKey.every((value) => value !== null && value !== undefined));
    if (candidates.length > 0) {
      const targetColumns = targetIndexColumns.map((column) => quoteMysqlIdent(column, 'target column'));
      const tuplePredicate = targetColumns.length === 1
        ? `${targetColumns[0]} IN (${candidates.map(() => '?').join(', ')})`
        : `(${targetColumns.join(', ')}) IN (${candidates.map(() => `(${targetColumns.map(() => '?').join(', ')})`).join(', ')})`;
      const [conflicts] = await destinationConnection.query<RowDataPacket[]>(
        `SELECT 1 FROM ${target} WHERE ${tuplePredicate} LIMIT 1`,
        candidates.flat(),
      );
      if (conflicts.length > 0) return 'target-conflict';
    }
    if (values.length < UNIQUE_SCAN_PAGE_SIZE) return sourceScanIncomplete ? 'target-check-incomplete' : null;
  }

  const [remaining] = await sourceConnection.query<RowDataPacket[]>(
    `SELECT 1 FROM (
       SELECT DISTINCT ${projection.join(', ')} FROM ${source}${filterSql(job)}
     ) AS incoming LIMIT 1 OFFSET ?`,
    [...projectionParams, UNIQUE_SCAN_LIMIT],
  );
  return remaining.length > 0 || sourceScanIncomplete ? 'target-check-incomplete' : null;
}

function addFinding(
  findings: PreflightFinding[],
  finding: Omit<PreflightFinding, 'id'>,
): void {
  findings.push({...finding, id: `${finding.severity}-${findings.length + 1}`});
}

export function detectForeignKeyCycles(
  dependencies: Array<{child: number; parent: number}>,
  jobs: TransferJob[],
): string[][] {
  const adjacency = new Map<number, number[]>();
  for (const {child, parent} of dependencies) {
    const children = adjacency.get(child) ?? [];
    children.push(parent);
    adjacency.set(child, children);
  }
  const states = new Map<number, 'visiting' | 'visited'>();
  const stack: number[] = [];
  const cycles: string[][] = [];
  const visit = (node: number) => {
    if (states.get(node) === 'visited') return;
    if (states.get(node) === 'visiting') {
      const start = stack.indexOf(node);
      if (start >= 0) {
        const cycle = [...stack.slice(start), node].map((index) => jobs[index].targetTable);
        if (!cycles.some((existing) => existing.join('|') === cycle.join('|'))) cycles.push(cycle);
      }
      return;
    }
    states.set(node, 'visiting');
    stack.push(node);
    for (const parent of adjacency.get(node) ?? []) visit(parent);
    stack.pop();
    states.set(node, 'visited');
  };
  for (let index = 0; index < jobs.length; index += 1) visit(index);
  return cycles;
}

function summarize(findings: PreflightFinding[]): PreflightReport['summary'] {
  return findings.reduce(
    (summary, finding) => {
      summary[finding.severity] += 1;
      return summary;
    },
    {blocking: 0, warning: 0, info: 0},
  );
}

export function blockingFindingsFingerprint(findings: PreflightFinding[]): string {
  const blockers = findings
    .filter((finding) => finding.severity === 'blocking')
    .map((finding) => [
      finding.id,
      finding.title,
      finding.detail,
      finding.remediation,
      finding.jobIndex ?? null,
      finding.sourceTable ?? null,
      finding.targetTable ?? null,
      finding.column ?? null,
    ])
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return createHash('sha256').update(JSON.stringify(blockers)).digest('hex');
}

export function assessTypeCompatibility(source: PreflightSchemaColumn, target: PreflightSchemaColumn) {
  return typeCompatibility(source, target);
}

export async function inspectTransferPlan(
  source: ConnectionPayload,
  destination: ConnectionPayload,
  jobs: TransferJob[],
  onDuplicate: 'error' | 'ignore',
): Promise<PreflightReport> {
  const findings: PreflightFinding[] = [];
  const jobEvidence: PreflightReport['jobs'] = [];
  const dependencies: Array<{child: number; parent: number}> = [];
  const rowEstimates: Array<number | null> = [];
  const byteEstimates: Array<number | null> = [];
  const sourceConnection = await connectToDatabase(source);

  try {
    const destinationConnection = await connectToDatabase(destination);
    try {
      for (let jobIndex = 0; jobIndex < jobs.length; jobIndex += 1) {
        const job = jobs[jobIndex];
        const [sourceProfile, targetProfile] = await Promise.all([
          readTableProfile(sourceConnection, source.database, job.sourceTable),
          readTableProfile(destinationConnection, destination.database, job.targetTable),
        ]);
        const sourcePrimaryKey = sourceProfile?.columns.filter((column) => column.columnKey === 'PRI').map((column) => column.columnName) ?? [];
        jobEvidence.push({
          jobIndex,
          source: {
            host: source.host,
            database: source.database,
            table: job.sourceTable,
            exists: sourceProfile !== null,
            estimatedRows: sourceProfile?.estimatedRows ?? null,
            estimatedBytes: sourceProfile?.estimatedBytes ?? null,
            primaryKeyColumns: sourcePrimaryKey,
          },
          target: {
            host: destination.host,
            database: destination.database,
            table: job.targetTable,
            exists: targetProfile !== null,
            estimatedRows: targetProfile?.estimatedRows ?? null,
            estimatedBytes: targetProfile?.estimatedBytes ?? null,
            primaryKeyColumns: targetProfile?.columns.filter((column) => column.columnKey === 'PRI').map((column) => column.columnName) ?? [],
          },
        });
        rowEstimates.push(sourceProfile?.estimatedRows ?? null);
        byteEstimates.push(sourceProfile?.estimatedBytes ?? null);

        if (!sourceProfile) {
          addFinding(findings, {
            severity: 'blocking',
            title: 'Source table is missing',
            detail: `Source table "${source.database}.${job.sourceTable}" does not exist.`,
            remediation: 'Select an existing source table or correct the connection/database.',
            jobIndex,
            sourceTable: job.sourceTable,
            targetTable: job.targetTable,
          });
        }
        if (!targetProfile) {
          addFinding(findings, {
            severity: 'blocking',
            title: 'Target table is missing',
            detail: `Target table "${destination.database}.${job.targetTable}" does not exist.`,
            remediation: 'Create the target table or select an existing target table.',
            jobIndex,
            sourceTable: job.sourceTable,
            targetTable: job.targetTable,
          });
        }
        if (!sourceProfile || !targetProfile) continue;

        const sourceColumns = new Map(sourceProfile.columns.map((column) => [column.columnName.toLowerCase(), column]));
        const targetColumns = new Map(targetProfile.columns.map((column) => [column.columnName.toLowerCase(), column]));
        const mappedSourceColumns = new Set<string>();
        if (sourcePrimaryKey.length === 0) {
          addFinding(findings, {
            severity: 'blocking',
            title: 'Source primary key is required',
            detail: `Source table "${job.sourceTable}" has no primary key; the transfer cannot use stable keyset pagination.`,
            remediation: 'Add a primary key to the source table before transferring it.',
            jobIndex,
            sourceTable: job.sourceTable,
            targetTable: job.targetTable,
          });
        }

        for (const [targetName, binding] of Object.entries(job.columnBindings)) {
          const targetColumn = targetColumns.get(targetName.toLowerCase());
          if (!targetColumn) {
            addFinding(findings, {
              severity: 'blocking',
              title: 'Mapped target column is missing',
              detail: `Target column "${targetName}" does not exist in "${job.targetTable}".`,
              remediation: 'Refresh target schema metadata and update the column mapping.',
              jobIndex,
              sourceTable: job.sourceTable,
              targetTable: job.targetTable,
              column: targetName,
            });
            continue;
          }

          let sourceColumn: PreflightSchemaColumn | undefined;
          if (binding.kind === 'source') {
            sourceColumn = sourceColumns.get(binding.sourceColumn.toLowerCase());
            if (!sourceColumn) {
              addFinding(findings, {
                severity: 'blocking',
                title: 'Mapped source column is missing',
                detail: `Source column "${binding.sourceColumn}" does not exist in "${job.sourceTable}".`,
                remediation: 'Refresh source schema metadata and update the column mapping.',
                jobIndex,
                sourceTable: job.sourceTable,
                targetTable: job.targetTable,
                column: targetName,
              });
              continue;
            }
            mappedSourceColumns.add(sourceColumn.columnName.toLowerCase());
            const compatibility = typeCompatibility(sourceColumn, targetColumn);
            if (compatibility) {
              addFinding(findings, {
                severity: compatibility.severity,
                title: compatibility.severity === 'blocking' ? 'Incompatible column types' : 'Review column type conversion',
                detail: `${job.sourceTable}.${sourceColumn.columnName} → ${job.targetTable}.${targetColumn.columnName}: ${compatibility.detail}`,
                remediation: 'Choose compatible source/target types or apply a deliberate transformation before transfer.',
                jobIndex,
                sourceTable: job.sourceTable,
                targetTable: job.targetTable,
                column: targetName,
              });
            }
            if (sourceColumn.columnDefault !== targetColumn.columnDefault) {
              addFinding(findings, {
                severity: 'warning',
                title: 'Column defaults differ',
                detail: `Defaults differ for "${sourceColumn.columnName}" and "${targetColumn.columnName}". Mapped values are inserted explicitly, so the target default will not be used for this column.`,
                remediation: 'Confirm the mapped values are intended, or align the defaults if the target should preserve source defaults.',
                jobIndex,
                sourceTable: job.sourceTable,
                targetTable: job.targetTable,
                column: targetName,
              });
            }
            const filterColumn = job.rowFilter?.requireSourceNonEmpty?.toLowerCase();
            if (targetColumn.isNullable === 'NO' && sourceColumn.isNullable === 'YES' && filterColumn !== sourceColumn.columnName.toLowerCase()) {
              addFinding(findings, {
                severity: 'blocking',
                title: 'Nullable source maps to required target',
                detail: `Nullable source column "${sourceColumn.columnName}" maps to NOT NULL target column "${targetColumn.columnName}".`,
                remediation: 'Filter or transform null source values, choose a nullable target column, or provide a non-null literal.',
                jobIndex,
                sourceTable: job.sourceTable,
                targetTable: job.targetTable,
                column: targetName,
              });
            }
          } else if (binding.value === null && targetColumn.isNullable === 'NO') {
            addFinding(findings, {
              severity: 'blocking',
              title: 'Null literal maps to required target',
              detail: `A null literal maps to NOT NULL target column "${targetColumn.columnName}".`,
              remediation: 'Provide a non-null literal or make the target column nullable.',
              jobIndex,
              sourceTable: job.sourceTable,
              targetTable: job.targetTable,
              column: targetName,
            });
          }
        }

        const filterColumn = job.rowFilter?.requireSourceNonEmpty?.trim();
        if (filterColumn && !sourceColumns.has(filterColumn.toLowerCase())) {
          addFinding(findings, {
            severity: 'blocking',
            title: 'Row filter column is missing',
            detail: `Row filter column "${filterColumn}" does not exist in source table "${job.sourceTable}".`,
            remediation: 'Select an existing source column for the non-empty row filter.',
            jobIndex,
            sourceTable: job.sourceTable,
            targetTable: job.targetTable,
          });
        }

        const mappedTargetColumns = new Set(Object.keys(job.columnBindings).map((column) => column.toLowerCase()));
        const unmappedTargetColumns = targetProfile.columns.filter((column) => !mappedTargetColumns.has(column.columnName.toLowerCase()));
        const requiredUnmappedColumns = unmappedTargetColumns.filter(
          (column) => column.isNullable === 'NO' && column.columnDefault === null && !column.extra.toLowerCase().includes('auto_increment'),
        );
        for (const column of requiredUnmappedColumns) {
          addFinding(findings, {
            severity: 'blocking',
            title: 'Required target column is unmapped',
            detail: `Target column "${column.columnName}" is NOT NULL, has no default, and is not mapped.`,
            remediation: 'Map a source column or literal, or make the target column nullable or defaulted.',
            jobIndex,
            sourceTable: job.sourceTable,
            targetTable: job.targetTable,
            column: column.columnName,
          });
        }
        if (unmappedTargetColumns.length > requiredUnmappedColumns.length) {
          addFinding(findings, {
            severity: 'info',
            title: 'Target columns are not mapped',
            detail: `${unmappedTargetColumns.length - requiredUnmappedColumns.length} target column(s) are omitted; MySQL will apply their defaults or NULL values.`,
            remediation: 'Review omitted columns and confirm that their defaults or nullable definitions are intentional.',
            jobIndex,
            sourceTable: job.sourceTable,
            targetTable: job.targetTable,
          });
        }

        const unmappedSourceColumns = sourceProfile.columns.filter((column) => !mappedSourceColumns.has(column.columnName.toLowerCase()));
        if (unmappedSourceColumns.length > 0) {
          addFinding(findings, {
            severity: 'info',
            title: 'Source columns will be omitted',
            detail: `${unmappedSourceColumns.length} source column(s) are not included in this mapping.`,
            remediation: 'Add mappings for any source data that must be preserved.',
            jobIndex,
            sourceTable: job.sourceTable,
            targetTable: job.targetTable,
          });
        }

        const foreignKeys = await readForeignKeys(destinationConnection, destination.database, job.targetTable);
        let sourceForeignKeys: ForeignKey[] | undefined;
        for (const foreignKey of foreignKeys) {
          const parentIndex = jobs.findIndex((candidate) => candidate.targetTable.toLowerCase() === foreignKey.referencedTable.toLowerCase());
          if (foreignKey.referencedTable.toLowerCase() === job.targetTable.toLowerCase()) continue;
          if (parentIndex < 0) {
            addFinding(findings, {
              severity: 'blocking',
              title: 'Foreign-key parent job is missing',
              detail: `Target "${job.targetTable}.${foreignKey.columnName}" references "${foreignKey.referencedTable}.${foreignKey.referencedColumn}", but no job targets that parent table.`,
              remediation: 'Add a mapping for the referenced parent table before transferring this child table.',
              jobIndex,
              sourceTable: job.sourceTable,
              targetTable: job.targetTable,
              column: foreignKey.columnName,
            });
            continue;
          }
          dependencies.push({child: jobIndex, parent: parentIndex});
          if (parentIndex > jobIndex) {
            addFinding(findings, {
              severity: 'blocking',
              title: 'Foreign-key job order is invalid',
              detail: `Job ${jobIndex + 1} targets "${job.targetTable}" before job ${parentIndex + 1} targets referenced parent "${foreignKey.referencedTable}".`,
              remediation: 'Move the parent-table job before this child-table job.',
              jobIndex,
              sourceTable: job.sourceTable,
              targetTable: job.targetTable,
              column: foreignKey.columnName,
            });
          }
          const parentJob = jobs[parentIndex];
          const childBinding = Object.entries(job.columnBindings)
            .find(([column]) => column.toLowerCase() === foreignKey.columnName.toLowerCase())?.[1];
          const parentBinding = Object.entries(parentJob.columnBindings)
            .find(([column]) => column.toLowerCase() === foreignKey.referencedColumn.toLowerCase())?.[1];
          if (childBinding?.kind !== 'source') continue;
          if (parentBinding?.kind !== 'source') {
            addFinding(findings, {
              severity: 'blocking',
              title: 'Foreign-key parent key is not mapped from source',
              detail: `Parent key "${foreignKey.referencedTable}.${foreignKey.referencedColumn}" is not mapped from a source column, so migrated child references in "${job.targetTable}.${foreignKey.columnName}" will not match the new parent keys.`,
              remediation: 'Map the parent key from its source identity column so parent and child keys are preserved together.',
              jobIndex,
              sourceTable: job.sourceTable,
              targetTable: job.targetTable,
              column: foreignKey.columnName,
            });
            continue;
          }
          // The child's source column must reference the source column that feeds the parent key.
          // This is confirmed from the source schema's own foreign-key metadata, not by column names.
          sourceForeignKeys ??= await readForeignKeys(sourceConnection, source.database, job.sourceTable);
          const sourceReference = sourceForeignKeys.find(
            (candidate) => candidate.columnName.toLowerCase() === childBinding.sourceColumn.toLowerCase(),
          );
          const sameIdentity = childBinding.sourceColumn.toLowerCase() === parentBinding.sourceColumn.toLowerCase() &&
            job.sourceTable.toLowerCase() === parentJob.sourceTable.toLowerCase();
          if (sameIdentity) continue;
          if (!sourceReference) {
            addFinding(findings, {
              severity: 'warning',
              title: 'Foreign-key source identity cannot be confirmed',
              detail: `Source column "${job.sourceTable}.${childBinding.sourceColumn}" has no foreign key in the source schema, so DataBridge cannot confirm that it references "${parentJob.sourceTable}.${parentBinding.sourceColumn}", which feeds "${foreignKey.referencedTable}.${foreignKey.referencedColumn}".`,
              remediation: 'Confirm that the child and parent source columns carry the same identity values, or add the foreign key to the source schema.',
              jobIndex,
              sourceTable: job.sourceTable,
              targetTable: job.targetTable,
              column: foreignKey.columnName,
            });
            continue;
          }
          if (
            sourceReference.referencedTable.toLowerCase() !== parentJob.sourceTable.toLowerCase() ||
            sourceReference.referencedColumn.toLowerCase() !== parentBinding.sourceColumn.toLowerCase()
          ) {
            addFinding(findings, {
              severity: 'blocking',
              title: 'Foreign-key source identity does not match',
              detail: `Source column "${job.sourceTable}.${childBinding.sourceColumn}" references "${sourceReference.referencedTable}.${sourceReference.referencedColumn}", but parent key "${foreignKey.referencedTable}.${foreignKey.referencedColumn}" is mapped from "${parentJob.sourceTable}.${parentBinding.sourceColumn}".`,
              remediation: 'Map the parent key from the source column that the child foreign key references, or remap the child foreign-key column.',
              jobIndex,
              sourceTable: job.sourceTable,
              targetTable: job.targetTable,
              column: foreignKey.columnName,
            });
          }
        }

        const uniqueIndexes = await readUniqueIndexes(destinationConnection, destination.database, job.targetTable);
        for (const [indexName, columns] of uniqueIndexes) {
          if (!columns.every((column) =>
            Object.keys(job.columnBindings).some((mappedColumn) => mappedColumn.toLowerCase() === column.toLowerCase()),
          )) continue;
          try {
            const conflict = await hasUniqueConflict(
              sourceConnection,
              destinationConnection,
              job.sourceTable,
              job.targetTable,
              job,
              columns,
            );
            if (!conflict) continue;
            const severity: PreflightSeverity = onDuplicate === 'ignore' ? 'warning' : 'blocking';
            const conflictDescription = conflict === 'source-duplicate'
              ? 'multiple source rows map to the same unique key'
              : conflict === 'target-conflict'
                ? 'a mapped key already exists in the target'
                : 'the source exceeded the bounded read-only scan limit before all target conflicts could be checked';
            addFinding(findings, {
              severity,
              title: conflict === 'target-check-incomplete'
                ? 'Unique-key check is incomplete'
                : onDuplicate === 'ignore'
                  ? 'Rows may be skipped by unique constraints'
                  : 'Unique-key conflict detected',
              detail: `Index "${indexName}" on "${job.targetTable}" may conflict because ${conflictDescription}.`,
              remediation: conflict === 'target-check-incomplete'
                ? 'Review the remaining source rows for target conflicts or split this transfer into smaller plans.'
                : onDuplicate === 'ignore'
                ? 'Review the affected unique key; INSERT IGNORE will skip conflicting rows.'
                : 'Deduplicate or remap the source values, clear the target where appropriate, or explicitly approve running with this blocker.',
              jobIndex,
              sourceTable: job.sourceTable,
              targetTable: job.targetTable,
            });
          } catch (error) {
            const diagnostic = error instanceof Error ? ` ${error.message}` : '';
            const severity: PreflightSeverity = onDuplicate === 'ignore' ? 'warning' : 'blocking';
            addFinding(findings, {
              severity,
              title: severity === 'blocking' ? 'Unique-key check is incomplete' : 'Unique-key check could not be completed',
              detail: `The read-only conflict check for index "${indexName}" could not be completed.${diagnostic}`,
              remediation: 'Check database permissions and query limits, then review this unique constraint manually.',
              jobIndex,
              sourceTable: job.sourceTable,
              targetTable: job.targetTable,
            });
          }
        }
      }

      for (const cycle of detectForeignKeyCycles(dependencies, jobs)) {
        addFinding(findings, {
          severity: 'blocking',
          title: 'Foreign-key dependency cycle detected',
          detail: `The target job dependencies contain a cycle: ${cycle.join(' → ')}.`,
          remediation: 'Break the target foreign-key cycle or use a migration strategy that temporarily handles cyclic constraints.',
        });
      }
    } finally {
      await destinationConnection.end();
    }
  } finally {
    await sourceConnection.end();
  }

  const estimatedRows = rowEstimates.length === 0 || rowEstimates.some((estimate) => estimate === null)
    ? null
    : rowEstimates.reduce<number>((sum, estimate) => sum + (estimate ?? 0), 0);
  const estimatedBytes = byteEstimates.length === 0 || byteEstimates.some((estimate) => estimate === null)
    ? null
    : byteEstimates.reduce<number>((sum, estimate) => sum + (estimate ?? 0), 0);
  const history = await getCompletedTransferHistory();
  const throughput = history ? history.rows / history.seconds : null;
  if (throughput === null) {
    addFinding(findings, {
      severity: 'info',
      title: 'Runtime estimate unavailable',
      detail: 'No completed transfer history is available to estimate runtime.',
      remediation: 'Use the first transfer as a baseline; later preflight reports will estimate time from observed throughput.',
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    summary: summarize(findings),
    blockingFingerprint: blockingFindingsFingerprint(findings),
    estimates: {
      rows: estimatedRows,
      sourceBytes: estimatedBytes,
      runtimeSeconds: estimatedRows !== null && throughput !== null && throughput > 0 ? estimatedRows / throughput : null,
      throughputRowsPerSecond: throughput,
    },
    jobs: jobEvidence,
    findings,
  };
}
