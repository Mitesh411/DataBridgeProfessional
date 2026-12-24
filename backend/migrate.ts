import dotenv from 'dotenv';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import mysql, {type ResultSetHeader, type RowDataPacket} from 'mysql2/promise';
import {connectToDatabase, getPrimaryKeyColumns, quoteMysqlIdent} from './database.js';
import {inspectTransferPlan, type PreflightReport} from './preflight.js';
import {
  parseVerificationPolicy,
  verifyMigrationJob,
  type VerificationPolicy,
  type VerificationReport,
} from './verification.js';
import type {ConnectionPayload, JobResult, TransferJob} from '../migrationJobStore.js';

export type MigrationPlanFile = {
  batchSize: number;
  onDuplicate: 'error' | 'ignore';
  verificationPolicy: VerificationPolicy;
  jobs: TransferJob[];
};

export type DatabaseMigrationOptions = {
  source: ConnectionPayload;
  destination: ConnectionPayload;
  jobs: TransferJob[];
  batchSize?: number;
  onDuplicate?: 'error' | 'ignore';
  verificationPolicy?: Partial<VerificationPolicy>;
  allowBlockingFindings?: boolean;
  dryRun?: boolean;
};

export type MigrationRunSummary = {
  ok: boolean;
  dryRun: boolean;
  preflight: PreflightReport;
  results: JobResult[];
  verification?: VerificationReport;
  nextJobState?: 'Completed' | 'AwaitingApproval' | 'Failed';
  error?: string;
};

export function parseMigrationPlan(raw: unknown): MigrationPlanFile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Migration plan must be a JSON object.');
  }
  const input = raw as Record<string, unknown>;
  if (!Array.isArray(input.jobs) || input.jobs.length === 0) {
    throw new Error('Migration plan must contain a non-empty "jobs" array.');
  }

  const jobs: TransferJob[] = input.jobs.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Migration job #${index + 1} must be an object.`);
    }
    const jobObj = item as Record<string, unknown>;
    const sourceTable = String(jobObj.sourceTable ?? '').trim();
    const targetTable = String(jobObj.targetTable ?? '').trim();
    if (!sourceTable || !targetTable) {
      throw new Error(`Migration job #${index + 1} requires both sourceTable and targetTable.`);
    }
    if (!jobObj.columnBindings || typeof jobObj.columnBindings !== 'object' || Array.isArray(jobObj.columnBindings)) {
      throw new Error(`Migration job #${index + 1} requires a columnBindings object.`);
    }

    const columnBindings: TransferJob['columnBindings'] = {};
    for (const [targetColRaw, bindingRaw] of Object.entries(jobObj.columnBindings as Record<string, unknown>)) {
      const targetCol = targetColRaw.trim();
      if (!targetCol || !bindingRaw || typeof bindingRaw !== 'object' || Array.isArray(bindingRaw)) {
        throw new Error(`Invalid column binding for "${targetColRaw}" in job #${index + 1}.`);
      }
      const binding = bindingRaw as Record<string, unknown>;
      const kind = String(binding.kind ?? '').toLowerCase();
      if (kind === 'source') {
        const sourceColumn = String(binding.sourceColumn ?? '').trim();
        if (!sourceColumn) {
          throw new Error(`Source column binding for "${targetCol}" in job #${index + 1} is empty.`);
        }
        columnBindings[targetCol] = {kind: 'source', sourceColumn};
      } else if (kind === 'literal') {
        const value = binding.value === null || binding.value === undefined ? null : String(binding.value);
        columnBindings[targetCol] = {kind: 'literal', value};
      } else {
        throw new Error(`Unsupported binding kind "${kind}" for "${targetCol}" in job #${index + 1}.`);
      }
    }
    if (Object.keys(columnBindings).length === 0) {
      throw new Error(`Migration job #${index + 1} must define at least one column binding.`);
    }

    let rowFilter: TransferJob['rowFilter'];
    if (jobObj.rowFilter !== undefined) {
      if (!jobObj.rowFilter || typeof jobObj.rowFilter !== 'object' || Array.isArray(jobObj.rowFilter)) {
        throw new Error(`Invalid rowFilter in job #${index + 1}.`);
      }
      const col = String((jobObj.rowFilter as {requireSourceNonEmpty?: unknown}).requireSourceNonEmpty ?? '').trim();
      if (col) rowFilter = {requireSourceNonEmpty: col};
    }

    return {sourceTable, targetTable, columnBindings, rowFilter};
  });

  const rawBatchSize = Number(input.batchSize ?? 500);
  const batchSize = Number.isFinite(rawBatchSize)
    ? Math.max(1, Math.min(2000, Math.floor(rawBatchSize)))
    : 500;
  const rawDuplicate = String(input.onDuplicate ?? 'error').toLowerCase().trim();
  const onDuplicate: 'error' | 'ignore' = rawDuplicate === 'ignore' || rawDuplicate === 'skip' ? 'ignore' : 'error';
  const verificationPolicy = parseVerificationPolicy(input.verificationPolicy);

  return {batchSize, onDuplicate, verificationPolicy, jobs};
}

export function buildConnectionFromEnv(
  prefix: 'SOURCE_DB' | 'DEST_DB',
  env: NodeJS.ProcessEnv = process.env,
): ConnectionPayload {
  const host = String(env[`${prefix}_HOST`] ?? '127.0.0.1').trim();
  const defaultPort = prefix === 'SOURCE_DB' ? 3307 : 3308;
  const port = Number(env[`${prefix}_PORT`]) || defaultPort;
  const user = String(env[`${prefix}_USER`] ?? '').trim();
  const password = String(env[`${prefix}_PASSWORD`] ?? '');
  const database = String(env[`${prefix}_NAME`] ?? (prefix === 'SOURCE_DB' ? 'source_db' : 'destination_db')).trim();

  if (!host || !user || !database) {
    throw new Error(`Missing required ${prefix}_HOST, ${prefix}_USER, or ${prefix}_NAME environment variables.`);
  }
  return {engine: 'mysql', host, port, user, password, database};
}

function tuplePredicate(columns: string[]): string {
  return `(${columns.map((column) => quoteMysqlIdent(column, 'source primary key')).join(', ')}) > (${columns.map(() => '?').join(', ')})`;
}

export async function migrateTableWithConnections(
  sourceConn: mysql.Connection,
  destConn: mysql.Connection,
  sourceDatabase: string,
  job: TransferJob,
  jobIndex: number,
  options: {batchSize: number; onDuplicate: 'error' | 'ignore'},
): Promise<JobResult> {
  const qSource = quoteMysqlIdent(job.sourceTable, 'source table');
  const qTarget = quoteMysqlIdent(job.targetTable, 'target table');
  const targetCols = Object.keys(job.columnBindings);
  const insertCols = targetCols.map((col) => quoteMysqlIdent(col, 'target column')).join(', ');
  const primaryKeyColumns = await getPrimaryKeyColumns(sourceConn, sourceDatabase, job.sourceTable);
  if (primaryKeyColumns.length === 0) {
    throw new Error(`Source table "${job.sourceTable}" must have a primary key for stable keyset pagination.`);
  }

  const requireSourceNonEmpty = job.rowFilter?.requireSourceNonEmpty?.trim() || null;
  const sourceColsNeeded = [
    ...new Set(
      targetCols
        .map((targetCol) => job.columnBindings[targetCol])
        .filter((binding): binding is {kind: 'source'; sourceColumn: string} => binding.kind === 'source')
        .map((binding) => binding.sourceColumn),
    ),
  ];
  if (requireSourceNonEmpty && !sourceColsNeeded.includes(requireSourceNonEmpty)) {
    sourceColsNeeded.push(requireSourceNonEmpty);
  }
  const selectColumns = [...new Set([...primaryKeyColumns, ...sourceColsNeeded])];
  const selectList = selectColumns.map((col) => quoteMysqlIdent(col, 'source column')).join(', ');
  const orderBy = primaryKeyColumns.map((col) => quoteMysqlIdent(col, 'source primary key')).join(', ');

  const [countRows] = await sourceConn.query<RowDataPacket[]>(`SELECT COUNT(*) AS __cnt FROM ${qSource}`);
  const sourceRows = Number(countRows[0]?.__cnt ?? 0);

  const startedAt = Date.now();
  let insertedRows = 0;
  let skippedRows = 0;
  let lastKey: unknown[] | null = null;

  while (true) {
    const whereClause = lastKey ? ` WHERE ${tuplePredicate(primaryKeyColumns)}` : '';
    const params = lastKey ? [...lastKey, options.batchSize] : [options.batchSize];
    const [batch] = await sourceConn.query<RowDataPacket[]>(
      `SELECT ${selectList} FROM ${qSource}${whereClause} ORDER BY ${orderBy} LIMIT ?`,
      params,
    );
    if (!Array.isArray(batch) || batch.length === 0) break;

    const rowsToInsert: Record<string, unknown>[] = [];
    for (const row of batch) {
      const record = row as Record<string, unknown>;
      if (requireSourceNonEmpty) {
        const value = record[requireSourceNonEmpty];
        const isEmpty =
          value === null ||
          value === undefined ||
          (typeof value === 'string' && value.trim() === '');
        if (isEmpty) continue;
      }
      rowsToInsert.push(record);
    }

    let batchInserted = 0;
    let batchSkipped = batch.length - rowsToInsert.length;

    if (rowsToInsert.length > 0) {
      const placeholdersRow = `(${targetCols.map(() => '?').join(',')})`;
      const allPlaceholders = rowsToInsert.map(() => placeholdersRow).join(',');
      const flatParams: unknown[] = [];
      for (const row of rowsToInsert) {
        for (const targetCol of targetCols) {
          const binding = job.columnBindings[targetCol];
          flatParams.push(binding.kind === 'literal' ? binding.value : (row[binding.sourceColumn] ?? null));
        }
      }

      await destConn.beginTransaction();
      try {
        const verb = options.onDuplicate === 'ignore' ? 'INSERT IGNORE' : 'INSERT';
        const [header] = await destConn.query<ResultSetHeader>(
          `${verb} INTO ${qTarget} (${insertCols}) VALUES ${allPlaceholders}`,
          flatParams,
        );
        await destConn.commit();
        batchInserted = options.onDuplicate === 'ignore' ? Number(header.affectedRows ?? 0) : rowsToInsert.length;
        batchSkipped += rowsToInsert.length - batchInserted;
      } catch (error) {
        await destConn.rollback();
        throw error;
      }
    }

    insertedRows += batchInserted;
    skippedRows += batchSkipped;
    lastKey = primaryKeyColumns.map((col) => batch[batch.length - 1][col]);
  }

  return {
    jobIndex,
    sourceTable: job.sourceTable,
    targetTable: job.targetTable,
    sourceRows,
    insertedRows,
    skippedRows,
    failedRows: 0,
    updatedRows: 0,
    durationMs: Date.now() - startedAt,
  };
}

export async function runDatabaseMigration(options: DatabaseMigrationOptions): Promise<MigrationRunSummary> {
  const batchSize = Math.max(1, Math.min(2000, Math.floor(options.batchSize ?? 500)));
  const onDuplicate = options.onDuplicate ?? 'error';
  const verificationPolicy = parseVerificationPolicy(options.verificationPolicy);

  const preflight = await inspectTransferPlan(options.source, options.destination, options.jobs, onDuplicate);
  if (options.dryRun) {
    return {
      ok: preflight.summary.blocking === 0,
      dryRun: true,
      preflight,
      results: [],
    };
  }
  if (preflight.summary.blocking > 0 && !options.allowBlockingFindings) {
    return {
      ok: false,
      dryRun: false,
      preflight,
      results: [],
      error: `Preflight found ${preflight.summary.blocking} blocking finding(s). Resolve them or pass --allow-blocking.`,
    };
  }

  let sourceConn: mysql.Connection | undefined;
  let destConn: mysql.Connection | undefined;
  try {
    sourceConn = await connectToDatabase(options.source);
    destConn = await connectToDatabase(options.destination);

    const results: JobResult[] = [];
    for (let jobIndex = 0; jobIndex < options.jobs.length; jobIndex += 1) {
      const result = await migrateTableWithConnections(
        sourceConn,
        destConn,
        options.source.database,
        options.jobs[jobIndex],
        jobIndex,
        {batchSize, onDuplicate},
      );
      results.push(result);
    }

    if (!verificationPolicy.enabled) {
      return {
        ok: true,
        dryRun: false,
        preflight,
        results,
        nextJobState: 'Completed',
      };
    }

    const {report, nextJobState, errorMessage} = await verifyMigrationJob(
      sourceConn,
      destConn,
      options.source.database,
      options.destination.database,
      options.jobs,
      results,
      onDuplicate,
      verificationPolicy,
    );

    return {
      ok: nextJobState === 'Completed',
      dryRun: false,
      preflight,
      results,
      verification: report,
      nextJobState,
      error: errorMessage,
    };
  } finally {
    await destConn?.end().catch(() => undefined);
    await sourceConn?.end().catch(() => undefined);
  }
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  let planPath = path.resolve(process.cwd(), 'db/migration-plan.json');
  let dryRun = false;
  let allowBlockingFindings = false;

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--plan' && args[i + 1]) {
      planPath = path.resolve(process.cwd(), args[i + 1]);
      i += 1;
    } else if (args[i] === '--dry-run') {
      dryRun = true;
    } else if (args[i] === '--allow-blocking') {
      allowBlockingFindings = true;
    }
  }

  const rawPlan = JSON.parse(await readFile(planPath, 'utf8')) as unknown;
  const plan = parseMigrationPlan(rawPlan);
  const source = buildConnectionFromEnv('SOURCE_DB');
  const destination = buildConnectionFromEnv('DEST_DB');

  const summary = await runDatabaseMigration({
    source,
    destination,
    jobs: plan.jobs,
    batchSize: plan.batchSize,
    onDuplicate: plan.onDuplicate,
    verificationPolicy: plan.verificationPolicy,
    allowBlockingFindings,
    dryRun,
  });

  console.log(JSON.stringify(summary, null, 2));
  if (!summary.ok) {
    process.exitCode = 1;
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  dotenv.config({quiet: true});
  runCli().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Database migration failed.';
    console.error(JSON.stringify({ok: false, message}));
    process.exitCode = 1;
  });
}
