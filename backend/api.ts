import type {IncomingMessage, ServerResponse} from 'node:http';
import sql from 'mssql';
import mysql, {type ResultSetHeader, type RowDataPacket} from 'mysql2/promise';
import {
  DatabaseTargetNotAllowedError,
  connectToDatabase,
  defaultPort,
  getPrimaryKeyColumns,
  quoteMysqlIdent,
  withMysqlConnection,
  withPostgresClient,
  withSqlServerPool,
} from './database.js';
import {inspectTransferPlan} from './preflight.js';
import {
  authenticateRequest,
  consumeRateLimit,
  hasPermission,
  isConnectionOpeningRoute,
  isJsonContentType,
  isOriginAllowed,
  loadAuthConfig,
  parseAllowedOrigins,
  publicErrorMessage,
  rateLimitPerMinute,
  requiredPermission,
  type Principal,
} from './security.js';
import {
  defaultVerificationPolicy,
  parseVerificationPolicy,
  strengthenVerificationPolicy,
  verifyMigrationJob,
} from './verification.js';
import {
  createJob,
  decryptCheckpointKey,
  decryptJobConfiguration,
  encryptCheckpointKey,
  encryptJobConfiguration,
  getAuditEvents,
  getJob,
  listJobs,
  publicJob,
  recordAudit,
  updateJob,
  type ConnectionPayload,
  type JobResult,
  type MigrationJobRecord,
  type TransferJob,
} from '../migrationJobStore.js';

function parseConnectionBody(body: Record<string, unknown>): ConnectionPayload | null {
  const engineValue = String(body.engine ?? 'mysql').toLowerCase();
  const engine = ['mysql', 'mariadb', 'postgresql', 'sqlserver'].includes(engineValue)
    ? engineValue as ConnectionPayload['engine']
    : null;
  if (!engine) return null;
  const host = String(body.host ?? '').trim();
  const rawPort = body.port === undefined || body.port === null || String(body.port).trim() === ''
    ? defaultPort(engine)
    : Number(body.port);
  if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) return null;
  const user = String(body.user ?? '');
  const password = body.password != null ? String(body.password) : '';
  const database = String(body.database ?? '').trim();
  if (!host || !database) return null;
  return {engine, host, port: rawPort, user, password, database};
}

const CONNECTION_REQUIRED_MESSAGE = 'Host, database name, and a port between 1 and 65535 are required.';

/** Raised when a batch committed on the target but its checkpoint could not be persisted. */
class CheckpointPersistError extends Error {}

function errorStatus(error: unknown, fallback: number): number {
  return error instanceof DatabaseTargetNotAllowedError ? error.statusCode : fallback;
}

function parseTableSchemaRequest(
  body: Record<string, unknown>,
): (ConnectionPayload & {table: string}) | null {
  const c = parseConnectionBody(body);
  if (!c) return null;
  const table = String(body.table ?? '').trim();
  if (!table) return null;
  return {...c, table};
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

function mysqlErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as {message: unknown}).message);
  }
  return 'Connection failed.';
}

/** MySQL ER_DUP_ENTRY — explain when target is “empty” but insert still conflicts. */
function duplicateKeyHint(err: unknown): string {
  const errno =
    typeof err === 'object' && err !== null && 'errno' in err
      ? Number((err as {errno: unknown}).errno)
      : NaN;
  if (errno !== 1062) return '';
  return (
    ' If the target table is empty, this usually means the SOURCE has multiple rows with the same value for the column ' +
    'that maps to a UNIQUE field (e.g. two Pizza rows in boxes both mapping to name on the target). ' +
    'Enable Skip duplicate keys (INSERT IGNORE) in the UI, or deduplicate the source data.'
  );
}

function parseOnDuplicate(body: Record<string, unknown>): 'error' | 'ignore' {
  const v = String(body.onDuplicate ?? '').toLowerCase().trim();
  if (v === 'ignore' || v === 'skip') return 'ignore';
  return 'error';
}

type ColumnBinding =
  | {kind: 'source'; sourceColumn: string}
  | {kind: 'literal'; value: string | null};

function parseColumnBindingsFromJobItem(o: Record<string, unknown>): TransferJob | null {
  const sourceTable = String(o.sourceTable ?? '').trim();
  const targetTable = String(o.targetTable ?? '').trim();
  if (!sourceTable || !targetTable) return null;

  const cbRaw = o.columnBindings;
  const cmRaw = o.columnMap;

  let columnBindings: Record<string, ColumnBinding> | null = null;

  if (cbRaw && typeof cbRaw === 'object' && !Array.isArray(cbRaw)) {
    columnBindings = {};
    for (const [tk, raw] of Object.entries(cbRaw as Record<string, unknown>)) {
      const t = tk.trim();
      if (!t) return null;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const kind = String((raw as {kind?: unknown}).kind ?? '').toLowerCase();
      if (kind === 'source') {
        const sc = String((raw as {sourceColumn?: unknown}).sourceColumn ?? '').trim();
        if (!sc) return null;
        columnBindings[t] = {kind: 'source', sourceColumn: sc};
      } else if (kind === 'literal') {
        const v = (raw as {value?: unknown}).value;
        if (v === null || v === undefined) {
          columnBindings[t] = {kind: 'literal', value: null};
        } else {
          columnBindings[t] = {kind: 'literal', value: String(v)};
        }
      } else {
        return null;
      }
    }
  } else if (cmRaw && typeof cmRaw === 'object' && !Array.isArray(cmRaw)) {
    columnBindings = {};
    for (const [k, v] of Object.entries(cmRaw as Record<string, unknown>)) {
      const tk = k.trim();
      const sv = String(v ?? '').trim();
      if (!tk || !sv) return null;
      columnBindings[tk] = {kind: 'source', sourceColumn: sv};
    }
  }

  if (!columnBindings || Object.keys(columnBindings).length === 0) return null;

  let requireSourceNonEmpty: string | undefined;
  const rf = o.rowFilter;
  if (rf !== undefined) {
    if (!rf || typeof rf !== 'object' || Array.isArray(rf)) return null;
    const v = (rf as {requireSourceNonEmpty?: unknown}).requireSourceNonEmpty;
    if (v != null) {
      const s = String(v).trim();
      if (!s) return null;
      requireSourceNonEmpty = s;
    }
  }

  return {
    sourceTable,
    targetTable,
    columnBindings,
    rowFilter: requireSourceNonEmpty ? {requireSourceNonEmpty} : undefined,
  };
}

function parseTransferJobs(body: Record<string, unknown>): TransferJob[] | null {
  const raw = body.jobs;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const jobs: TransferJob[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const parsed = parseColumnBindingsFromJobItem(item as Record<string, unknown>);
    if (!parsed) return null;
    jobs.push(parsed);
  }
  return jobs;
}

function parseTransferConfiguration(body: Record<string, unknown>): {
  source: ConnectionPayload;
  destination: ConnectionPayload;
  jobs: TransferJob[];
} | null {
  const source = parseConnectionBody(
    (body.source && typeof body.source === 'object' && !Array.isArray(body.source)
      ? body.source as Record<string, unknown>
      : {}) ?? {},
  );
  const destination = parseConnectionBody(
    (body.destination && typeof body.destination === 'object' && !Array.isArray(body.destination)
      ? body.destination as Record<string, unknown>
      : {}) ?? {},
  );
  const jobs = parseTransferJobs(body);
  if (!source || !destination || !jobs) return null;
  return {source, destination, jobs};
}

function tuplePredicate(columns: string[]): string {
  return `(${columns.map((column) => quoteMysqlIdent(column, 'source primary key')).join(', ')}) > (${columns.map(() => '?').join(', ')})`;
}

async function runSingleTransferJob(
  jobRecord: MigrationJobRecord,
  jobIndex: number,
  sourceConn: mysql.Connection,
  destConn: mysql.Connection,
  sourceDatabase: string,
  job: TransferJob,
): Promise<JobResult | 'paused' | 'cancelled'> {
  const bindings = job.columnBindings;
  const requireSourceNonEmpty = job.rowFilter?.requireSourceNonEmpty?.trim() || null;
  const qSource = quoteMysqlIdent(job.sourceTable, 'source table');
  const qTarget = quoteMysqlIdent(job.targetTable, 'target table');
  const targetCols = Object.keys(bindings);
  const insertCols = targetCols.map((c) => quoteMysqlIdent(c, 'target column')).join(', ');
  const primaryKeyColumns = await getPrimaryKeyColumns(sourceConn, sourceDatabase, job.sourceTable);
  if (primaryKeyColumns.length === 0) {
    throw new Error(`Source table "${job.sourceTable}" must have a primary key for stable, resumable transfer.`);
  }

  const sourceColsNeeded = [
    ...new Set(
      targetCols
        .map((t) => bindings[t])
        .filter((b): b is {kind: 'source'; sourceColumn: string} => b.kind === 'source')
        .map((b) => b.sourceColumn),
    ),
  ];
  if (requireSourceNonEmpty && !sourceColsNeeded.includes(requireSourceNonEmpty)) {
    sourceColsNeeded.push(requireSourceNonEmpty);
  }
  const selectColumns = [...new Set([...primaryKeyColumns, ...sourceColsNeeded])];
  const selectList = selectColumns.map((column) => quoteMysqlIdent(column, 'source column')).join(', ');
  const orderBy = primaryKeyColumns.map((column) => quoteMysqlIdent(column, 'source primary key')).join(', ');

  const [countRows] = await sourceConn.query<RowDataPacket[]>(`SELECT COUNT(*) AS __cnt FROM ${qSource}`);
  const sourceRows = Number(countRows[0]?.__cnt ?? 0);
  const existing = await getJob(jobRecord.id);
  const existingCheckpoint = existing?.checkpoint?.jobIndex === jobIndex ? existing.checkpoint : null;
  const startedAt = Date.now();
  let processed = existingCheckpoint?.sourceRows ?? 0;
  let inserted = existingCheckpoint?.insertedRows ?? 0;
  let skipped = existingCheckpoint?.skippedRows ?? 0;
  let lastKey = existingCheckpoint ? decryptCheckpointKey(existingCheckpoint.lastKey) : null;
  // After an interruption the first batch past the checkpoint may already be on the target.
  let replayInDoubtBatch = Boolean(jobRecord.inDoubtBatch) && jobIndex === jobRecord.currentJobIndex;

  while (true) {
    const activeJob = await getJob(jobRecord.id);
    if (!activeJob) throw new Error('Migration job disappeared while running.');
    if (activeJob.cancelRequested) return 'cancelled';
    if (activeJob.pauseRequested) return 'paused';
    const where = lastKey ? ` WHERE ${tuplePredicate(primaryKeyColumns)}` : '';
    const params = lastKey ? [...lastKey, jobRecord.batchSize] : [jobRecord.batchSize];
    const [batch] = await sourceConn.query<RowDataPacket[]>(
      `SELECT ${selectList} FROM ${qSource}${where} ORDER BY ${orderBy} LIMIT ?`,
      params,
    );
    if (!Array.isArray(batch) || batch.length === 0) break;

    const rowsToInsert: Record<string, unknown>[] = [];
    for (const row of batch) {
      const r = row as Record<string, unknown>;
      if (requireSourceNonEmpty) {
        const v = r[requireSourceNonEmpty];
        const isEmpty =
          v === null ||
          v === undefined ||
          (typeof v === 'string' && v.trim() === '');
        if (isEmpty) continue;
      }
      rowsToInsert.push(r);
    }

    let batchInserted = 0;
    let batchSkipped = batch.length - rowsToInsert.length;
    if (rowsToInsert.length > 0) {
      const placeholdersRow = '(' + targetCols.map(() => '?').join(',') + ')';
      const allPlaceholders = rowsToInsert.map(() => placeholdersRow).join(',');
      const flat: unknown[] = [];
      for (const r of rowsToInsert) {
        for (const t of targetCols) {
          const b = bindings[t];
          flat.push(b.kind === 'literal' ? b.value : (r[b.sourceColumn] ?? null));
        }
      }
      const useInsertIgnore = jobRecord.onDuplicate === 'ignore' || replayInDoubtBatch;
      await destConn.beginTransaction();
      try {
        const [header] = await destConn.query<ResultSetHeader>(
          `${useInsertIgnore ? 'INSERT IGNORE' : 'INSERT'} INTO ${qTarget} (${insertCols}) VALUES ${allPlaceholders}`,
          flat,
        );
        await destConn.commit();
        batchInserted = useInsertIgnore ? Number(header.affectedRows ?? 0) : rowsToInsert.length;
        batchSkipped += rowsToInsert.length - batchInserted;
      } catch (error) {
        await destConn.rollback();
        throw error;
      }
    }

    processed += batch.length;
    inserted += batchInserted;
    skipped += batchSkipped;
    lastKey = primaryKeyColumns.map((column) => batch[batch.length - 1][column]);
    const replayedInDoubtBatch = replayInDoubtBatch;
    const idempotencyGuaranteed = replayedInDoubtBatch
      ? await targetHasMappedUniqueKey(destConn, jobRecord, job)
      : null;
    try {
      await updateJob(
        jobRecord.id,
        replayedInDoubtBatch ? 'job_in_doubt_batch_replayed' : 'job_batch_committed',
        {
          jobIndex,
          sourceRows: batch.length,
          insertedRows: batchInserted,
          skippedRows: batchSkipped,
          ...(replayedInDoubtBatch ? {idempotencyGuaranteed} : {}),
        },
        (record) => {
          record.checkpoint = {jobIndex, lastKey: encryptCheckpointKey(lastKey!), sourceRows: processed, insertedRows: inserted, skippedRows: skipped};
          record.currentJobIndex = jobIndex;
          record.inDoubtBatch = false;
          record.processedRows = record.results.reduce((sum, result) => sum + result.sourceRows, 0) + processed;
          record.insertedRows = record.results.reduce((sum, result) => sum + result.insertedRows, 0) + inserted;
          record.skippedRows = record.results.reduce((sum, result) => sum + result.skippedRows, 0) + skipped;
        },
      );
    } catch (error) {
      throw new CheckpointPersistError(
        `The batch was committed to the target but its checkpoint could not be saved: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
    replayInDoubtBatch = false;
  }

  return {
    jobIndex,
    sourceTable: job.sourceTable,
    targetTable: job.targetTable,
    sourceRows,
    insertedRows: inserted,
    skippedRows: skipped,
    failedRows: 0,
    updatedRows: 0,
    durationMs: Date.now() - startedAt,
  };
}

/** True when a target PRIMARY/UNIQUE key is fully mapped, so INSERT IGNORE can skip already-applied rows. */
async function targetHasMappedUniqueKey(
  destConn: mysql.Connection,
  jobRecord: MigrationJobRecord,
  job: TransferJob,
): Promise<boolean> {
  const configuration = decryptJobConfiguration(jobRecord);
  const [rows] = await destConn.query<RowDataPacket[]>(
    `SELECT INDEX_NAME AS indexName, COLUMN_NAME AS columnName
     FROM information_schema.STATISTICS
     WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_NAME = ? AND NON_UNIQUE = 0`,
    [configuration.destination.database, job.targetTable],
  );
  const mapped = new Set(Object.keys(job.columnBindings).map((column) => column.toLowerCase()));
  const indexes = new Map<string, string[]>();
  for (const row of rows) {
    const name = String(row.indexName);
    indexes.set(name, [...(indexes.get(name) ?? []), String(row.columnName).toLowerCase()]);
  }
  return [...indexes.values()].some((columns) => columns.every((column) => mapped.has(column)));
}

const activeJobs = new Set<string>();

async function executeMigrationJob(id: string): Promise<void> {
  if (activeJobs.has(id)) return;
  activeJobs.add(id);
  let sourceConn: mysql.Connection | undefined;
  let destConn: mysql.Connection | undefined;
  try {
    let job = await getJob(id);
    if (!job) throw new Error('Migration job was not found.');
    if (job.state !== 'Queued') return;
    await updateJob(id, 'job_validating', {state: 'Validating'}, (record) => {
      record.state = 'Validating';
      record.startedAt = record.startedAt ?? new Date().toISOString();
    });
    job = await getJob(id);
    if (!job) throw new Error('Migration job was not found.');
    const configuration = decryptJobConfiguration(job);
    const {source, destination, jobs: transferJobs} = configuration;
    sourceConn = await connectToDatabase(source);
    destConn = await connectToDatabase(destination);

    const counts: number[] = [];
    for (const transferJob of transferJobs) {
      const table = quoteMysqlIdent(transferJob.sourceTable, 'source table');
      const [rows] = await sourceConn.query<RowDataPacket[]>(`SELECT COUNT(*) AS __cnt FROM ${table}`);
      counts.push(Number(rows[0]?.__cnt ?? 0));
    }
    await updateJob(id, 'job_validated', {state: 'Ready', totalRows: counts.reduce((sum, count) => sum + count, 0)}, (record) => {
      record.state = 'Ready';
      record.totalRows = counts.reduce((sum, count) => sum + count, 0);
    });
    await updateJob(id, 'job_running', {state: 'Running'}, (record) => {
      record.state = 'Running';
    });

    for (let index = job.currentJobIndex; index < transferJobs.length; index += 1) {
      const current = await getJob(id);
      if (!current) throw new Error('Migration job disappeared while running.');
      if (current.cancelRequested) {
        await updateJob(id, 'job_cancelled', {state: 'Cancelled'}, (record) => {
          record.state = 'Cancelled';
          record.cancelRequested = false;
          record.completedAt = new Date().toISOString();
        });
        return;
      }
      if (current.pauseRequested) {
        await updateJob(id, 'job_paused', {state: 'Paused'}, (record) => {
          record.state = 'Paused';
          record.pauseRequested = false;
        });
        return;
      }

      const result = await runSingleTransferJob(
        current,
        index,
        sourceConn,
        destConn,
        source.database,
        transferJobs[index],
      );
      if (result === 'paused' || result === 'cancelled') {
        const state = result === 'paused' ? 'Paused' : 'Cancelled';
        await updateJob(id, result === 'paused' ? 'job_paused' : 'job_cancelled', {state}, (record) => {
          record.state = state;
          record.pauseRequested = false;
          record.cancelRequested = false;
          if (state === 'Cancelled') record.completedAt = new Date().toISOString();
        });
        return;
      }
      await updateJob(id, 'job_table_completed', {
        jobIndex: index,
        sourceRows: result.sourceRows,
        insertedRows: result.insertedRows,
        skippedRows: result.skippedRows,
        durationMs: result.durationMs,
      }, (record) => {
        record.results = [...record.results.filter((item) => item.jobIndex !== result.jobIndex), result];
        record.currentJobIndex = index + 1;
        record.checkpoint = null;
        record.inDoubtBatch = false;
        record.processedRows = record.results.reduce((sum, item) => sum + item.sourceRows, 0);
        record.insertedRows = record.results.reduce((sum, item) => sum + item.insertedRows, 0);
        record.skippedRows = record.results.reduce((sum, item) => sum + item.skippedRows, 0);
      });
      job = await getJob(id);
      if (!job) throw new Error('Migration job disappeared while running.');
    }

    const finalControl = await getJob(id);
    if (!finalControl) throw new Error('Migration job disappeared before completion.');
    if (finalControl.cancelRequested) {
      await updateJob(id, 'job_cancelled', {state: 'Cancelled'}, (record) => {
        record.state = 'Cancelled';
        record.cancelRequested = false;
        record.completedAt = new Date().toISOString();
      });
      return;
    }
    if (finalControl.pauseRequested) {
      await updateJob(id, 'job_paused', {state: 'Paused'}, (record) => {
        record.state = 'Paused';
        record.pauseRequested = false;
      });
      return;
    }
    const verificationPolicy = finalControl.verificationPolicy ?? defaultVerificationPolicy();
    if (verificationPolicy.enabled) {
      await updateJob(id, 'job_verifying', {state: 'Verifying', mode: verificationPolicy.mode}, (record) => {
        record.state = 'Verifying';
      });
      const {report, nextJobState, errorMessage} = await verifyMigrationJob(
        sourceConn,
        destConn,
        source.database,
        destination.database,
        transferJobs,
        finalControl.results,
        finalControl.onDuplicate,
        verificationPolicy,
      );
      if (nextJobState === 'Completed') {
        await updateJob(
          id,
          'job_completed',
          {
            state: 'Completed',
            verificationStatus: report.status,
            verificationMismatches: report.summary.mismatch,
            verificationWarnings: report.summary.warning,
          },
          (record) => {
            record.verification = report;
            record.state = 'Completed';
            record.completedAt = new Date().toISOString();
            record.error = undefined;
          },
        );
      } else if (nextJobState === 'AwaitingApproval') {
        await updateJob(
          id,
          'job_verification_awaiting_approval',
          {
            state: 'AwaitingApproval',
            verificationStatus: report.status,
            verificationMismatches: report.summary.mismatch,
            verificationWarnings: report.summary.warning,
          },
          (record) => {
            record.verification = report;
            record.state = 'AwaitingApproval';
            record.error = undefined;
          },
        );
      } else {
        await updateJob(
          id,
          'job_verification_blocked',
          {
            state: 'Failed',
            verificationStatus: report.status,
            verificationMismatches: report.summary.mismatch,
            verificationWarnings: report.summary.warning,
          },
          (record) => {
            record.verification = report;
            record.state = 'Failed';
            record.error = errorMessage ?? 'Data quality verification blocked completion.';
            record.completedAt = new Date().toISOString();
          },
        );
      }
      return;
    }

    await updateJob(id, 'job_completed', {state: 'Completed'}, (record) => {
      record.state = 'Completed';
      record.completedAt = new Date().toISOString();
      record.error = undefined;
    });
  } catch (error) {
    const message = publicErrorMessage(error, 'Migration job failed.');
    const inDoubt = error instanceof CheckpointPersistError;
    try {
      await updateJob(id, 'job_failed', {state: 'Failed', message, inDoubtBatch: inDoubt}, (record) => {
        record.state = 'Failed';
        record.error = message;
        record.completedAt = new Date().toISOString();
        record.pauseRequested = false;
        record.cancelRequested = false;
        record.inDoubtBatch = Boolean(record.inDoubtBatch) || inDoubt;
      });
    } catch (storeError) {
      console.error(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        event: 'migration_job_state_persist_failed',
        jobId: id,
        message: storeError instanceof Error ? storeError.message : 'Failed to persist job failure.',
      }));
    }
  } finally {
    await destConn?.end().catch((error: unknown) => {
      console.error(JSON.stringify({timestamp: new Date().toISOString(), level: 'warn', event: 'destination_connection_close_failed', jobId: id, message: mysqlErrorMessage(error)}));
    });
    await sourceConn?.end().catch((error: unknown) => {
      console.error(JSON.stringify({timestamp: new Date().toISOString(), level: 'warn', event: 'source_connection_close_failed', jobId: id, message: mysqlErrorMessage(error)}));
    });
    activeJobs.delete(id);
  }
}

const queuedJobIds: string[] = [];
const queuedJobSet = new Set<string>();
let queueWorkerRunning = false;

function enqueueMigrationJob(id: string): void {
  if (activeJobs.has(id) || queuedJobSet.has(id)) return;
  queuedJobIds.push(id);
  queuedJobSet.add(id);
  void drainMigrationQueue();
}

async function drainMigrationQueue(): Promise<void> {
  if (queueWorkerRunning) return;
  queueWorkerRunning = true;
  try {
    while (queuedJobIds.length > 0) {
      const id = queuedJobIds.shift();
      if (!id) continue;
      queuedJobSet.delete(id);
      const job = await getJob(id);
      if (!job || job.state !== 'Queued') continue;
      await executeMigrationJob(id);
    }
  } catch (error) {
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      event: 'migration_queue_failed',
      message: mysqlErrorMessage(error),
    }));
  } finally {
    queueWorkerRunning = false;
    if (queuedJobIds.length > 0) void drainMigrationQueue();
  }
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        settled = true;
        reject(new Error('Request body exceeds the 1 MB limit.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

type GateResult = {ok: true; principal: Principal} | {ok: false};

/**
 * Shared request gate for every /api route in both the standalone server and the Vite adapter:
 * origin allow-list (CSRF), JSON content type, bearer-token authentication, role permission,
 * and rate limiting of routes that open outbound database connections.
 */
function gateApiRequest(req: IncomingMessage, res: ServerResponse, url: string): GateResult {
  const method = req.method ?? 'GET';
  if (!isOriginAllowed(req.headers, parseAllowedOrigins(process.env.CORS_ORIGINS))) {
    sendJson(res, 403, {ok: false, message: 'Origin is not allowed.'});
    return {ok: false};
  }
  if (method === 'POST' && !isJsonContentType(req.headers)) {
    sendJson(res, 415, {ok: false, message: 'Requests must use Content-Type: application/json.'});
    return {ok: false};
  }
  const authentication = authenticateRequest(req.headers, loadAuthConfig());
  if (authentication.ok === false) {
    if (authentication.status === 401) res.setHeader('WWW-Authenticate', 'Bearer realm="databridge"');
    sendJson(res, authentication.status, {ok: false, message: authentication.message});
    return {ok: false};
  }
  const {principal} = authentication;
  const permission = requiredPermission(method, url);
  if (!permission) {
    // Deny by default: every API route must be declared in security.ts ROUTE_PERMISSIONS.
    sendJson(res, 404, {ok: false, message: 'Not found.'});
    return {ok: false};
  }
  if (!hasPermission(principal, permission)) {
    sendJson(res, 403, {ok: false, message: `Your role does not allow this action (requires ${permission}).`});
    return {ok: false};
  }
  if (isConnectionOpeningRoute(method, url)) {
    const client = req.socket.remoteAddress ?? 'unknown';
    const retryAfter = consumeRateLimit(`${principal.name}|${client}`, rateLimitPerMinute());
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      sendJson(res, 429, {ok: false, message: 'Too many database requests. Try again shortly.'});
      return {ok: false};
    }
  }
  return {ok: true, principal};
}

const BLOCKER_APPROVAL_FORBIDDEN = 'Approving blocking preflight findings requires the approver or admin role.';

export function createApiMiddleware() {
  return async (req: IncomingMessage, res: ServerResponse, next: (error?: Error) => void) => {
    const url = (req.url ?? '').split('?')[0];
    if (!url.startsWith('/api/')) {
      next();
      return;
    }
    const gate = gateApiRequest(req, res, url);
    if (gate.ok === false) return;
    const actor = gate.principal.name;
    const canApprove = hasPermission(gate.principal, 'approvals:grant');
    if (req.method === 'GET' && url === '/api/metrics') {
      try {
        const jobs = await listJobs();
        const states = ['Queued', 'Running', 'Verifying', 'AwaitingApproval', 'Paused', 'Failed', 'Completed', 'Cancelled'] as const;
        const totalSourceRows = jobs.reduce((sum, job) => sum + job.results.reduce((rows, result) => rows + result.sourceRows, 0), 0);
        const totalDurationSeconds = jobs.reduce((sum, job) => sum + job.results.reduce((duration, result) => duration + result.durationMs, 0), 0) / 1000;
        const throughput = totalDurationSeconds > 0 ? totalSourceRows / totalDurationSeconds : 0;
        const totalVerificationMismatches = jobs.reduce((sum, job) => sum + (job.verification?.summary.mismatch ?? 0), 0);
        const lines = [
          '# HELP databridge_migration_jobs Number of migration jobs by state.',
          '# TYPE databridge_migration_jobs gauge',
          ...states.map((state) => `databridge_migration_jobs{state="${state}"} ${jobs.filter((job) => job.state === state).length}`),
          '# HELP databridge_migration_job_failures_total Failed migration jobs.',
          '# TYPE databridge_migration_job_failures_total counter',
          `databridge_migration_job_failures_total ${jobs.filter((job) => job.state === 'Failed').length}`,
          '# HELP databridge_migration_rows_total Rows processed by migration jobs.',
          '# TYPE databridge_migration_rows_total counter',
          `databridge_migration_rows_total{kind="processed"} ${jobs.reduce((sum, job) => sum + job.processedRows, 0)}`,
          `databridge_migration_rows_total{kind="inserted"} ${jobs.reduce((sum, job) => sum + job.insertedRows, 0)}`,
          `databridge_migration_rows_total{kind="skipped"} ${jobs.reduce((sum, job) => sum + job.skippedRows, 0)}`,
          '# HELP databridge_migration_verification_mismatches_total Post-transfer verification mismatches detected across jobs.',
          '# TYPE databridge_migration_verification_mismatches_total counter',
          `databridge_migration_verification_mismatches_total ${totalVerificationMismatches}`,
          '# HELP databridge_migration_throughput_rows_per_second Average source rows processed per second across completed table jobs.',
          '# TYPE databridge_migration_throughput_rows_per_second gauge',
          `databridge_migration_throughput_rows_per_second ${throughput.toFixed(3)}`,
          '# HELP databridge_migration_duration_seconds_total Total duration of completed table jobs.',
          '# TYPE databridge_migration_duration_seconds_total counter',
          `databridge_migration_duration_seconds_total ${totalDurationSeconds.toFixed(3)}`,
        ];
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
        res.end(`${lines.join('\n')}\n`);
      } catch (error) {
        sendJson(res, 500, {ok: false, message: mysqlErrorMessage(error)});
      }
      return;
    }

    if (req.method === 'GET' && url === '/api/audit-export') {
      try {
        const events = await getAuditEvents();
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="databridge-audit.json"');
        res.end(JSON.stringify({exportedAt: new Date().toISOString(), events}, null, 2));
      } catch (error) {
        sendJson(res, 500, {ok: false, message: mysqlErrorMessage(error)});
      }
      return;
    }

    if (req.method === 'GET' && url === '/api/migration-jobs') {
      try {
        const jobs = (await listJobs()).map(publicJob);
        sendJson(res, 200, {ok: true, jobs});
      } catch (error) {
        sendJson(res, 500, {ok: false, message: mysqlErrorMessage(error)});
      }
      return;
    }

    const jobMatch = url.match(/^\/api\/migration-jobs\/([0-9a-f-]{36})$/i);
    if (req.method === 'GET' && jobMatch) {
      try {
        const job = await getJob(jobMatch[1]);
        if (!job) sendJson(res, 404, {ok: false, message: 'Migration job was not found.'});
        else sendJson(res, 200, {ok: true, job: publicJob(job)});
      } catch (error) {
        sendJson(res, 500, {ok: false, message: mysqlErrorMessage(error)});
      }
      return;
    }

    const verificationExportMatch = url.match(/^\/api\/migration-jobs\/([0-9a-f-]{36})\/verification$/i);
    if (req.method === 'GET' && verificationExportMatch) {
      try {
        const job = await getJob(verificationExportMatch[1]);
        if (!job) {
          sendJson(res, 404, {ok: false, message: 'Migration job was not found.'});
          return;
        }
        if (!job.verification) {
          sendJson(res, 404, {ok: false, message: 'No verification report is available for this job yet.'});
          return;
        }
        const query = (req.url ?? '').split('?')[1] ?? '';
        const isDownload = new URLSearchParams(query).get('download') === '1';
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (isDownload) {
          res.setHeader('Content-Disposition', `attachment; filename="databridge-verification-${job.id}.json"`);
        }
        res.end(JSON.stringify({ok: true, jobId: job.id, state: job.state, verification: job.verification}, null, 2));
      } catch (error) {
        sendJson(res, 500, {ok: false, message: mysqlErrorMessage(error)});
      }
      return;
    }

    const verificationActionMatch = url.match(/^\/api\/migration-jobs\/([0-9a-f-]{36})\/(verify|approve-verification)$/i);
    if (req.method === 'POST' && verificationActionMatch) {
      try {
        const [, id, rawAction] = verificationActionMatch;
        const action = rawAction.toLowerCase();
        const body = await readJsonBody(req);
        const job = await getJob(id);
        if (!job) {
          sendJson(res, 404, {ok: false, message: 'Migration job was not found.'});
          return;
        }

        if (action === 'approve-verification') {
          if (job.state !== 'AwaitingApproval' || !job.verification) {
            sendJson(res, 409, {
              ok: false,
              message: `Cannot approve verification for a job in ${job.state} state.`,
            });
            return;
          }
          const approvedFingerprint =
            typeof body.approvedMismatchFingerprint === 'string' ? body.approvedMismatchFingerprint : '';
          if (!approvedFingerprint || approvedFingerprint !== job.verification.mismatchFingerprint) {
            sendJson(res, 409, {
              ok: false,
              message: 'Approval fingerprint does not match the current verification report. Review the latest findings before approving.',
              verification: job.verification,
            });
            return;
          }
          const now = new Date().toISOString();
          const updated = await updateJob(
            id,
            'job_verification_approved',
            {
              state: 'Completed',
              mismatchCount: job.verification.summary.mismatch,
              warningCount: job.verification.summary.warning,
              mismatchFingerprint: job.verification.mismatchFingerprint,
            },
            (record) => {
              if (record.verification) {
                record.verification.status = 'approved';
                record.verification.approvedAt = now;
              }
              record.state = 'Completed';
              record.completedAt = now;
              record.error = undefined;
            },
            actor,
          );
          sendJson(res, 200, {ok: true, job: publicJob(updated)});
          return;
        }

        if (
          job.state !== 'Completed' &&
          job.state !== 'AwaitingApproval' &&
          job.state !== 'Failed'
        ) {
          sendJson(res, 409, {
            ok: false,
            message: `Cannot run post-transfer verification for a job in ${job.state} state.`,
          });
          return;
        }
        if (job.results.length === 0) {
          sendJson(res, 409, {
            ok: false,
            message: 'This job has no completed table transfer results to verify.',
          });
          return;
        }
        // A job that failed before every table was transferred must be resumed, not re-verified:
        // verification alone must never turn a partial transfer into a completed migration.
        if (job.state === 'Failed' && (job.results.length < job.jobCount || job.currentJobIndex < job.jobCount)) {
          sendJson(res, 409, {
            ok: false,
            message: 'This job failed before every table was transferred. Resume the transfer instead of re-running verification.',
          });
          return;
        }
        // The stored policy is authoritative; callers may only make it stricter.
        const {policy, relaxations, strengthened} = strengthenVerificationPolicy(
          job.verificationPolicy ?? defaultVerificationPolicy(),
          body.verificationPolicy,
        );
        if (relaxations.length > 0) {
          sendJson(res, 409, {
            ok: false,
            message: `The verification policy cannot be relaxed after the job is created (${relaxations.join(', ')}).`,
          });
          return;
        }
        const configuration = decryptJobConfiguration(job);
        if (
          [configuration.source.engine, configuration.destination.engine].some(
            (engine) => engine === 'postgresql' || engine === 'sqlserver',
          )
        ) {
          sendJson(res, 501, {
            ok: false,
            message: 'PostgreSQL and SQL Server post-transfer verification is not enabled yet.',
          });
          return;
        }
        let sourceConn: mysql.Connection | undefined;
        let destConn: mysql.Connection | undefined;
        try {
          sourceConn = await connectToDatabase(configuration.source);
          destConn = await connectToDatabase(configuration.destination);
          const {report, nextJobState, errorMessage} = await verifyMigrationJob(
            sourceConn,
            destConn,
            configuration.source.database,
            configuration.destination.database,
            configuration.jobs,
            job.results,
            job.onDuplicate,
            policy,
          );
          const updated = await updateJob(
            id,
            'job_reverified',
            {
              state: nextJobState,
              verificationMode: policy.mode,
              policyStrengthened: strengthened,
              verificationStatus: report.status,
              verificationMismatches: report.summary.mismatch,
              verificationWarnings: report.summary.warning,
            },
            (record) => {
              record.verificationPolicy = policy;
              record.verification = report;
              record.state = nextJobState;
              if (nextJobState === 'Completed') {
                record.completedAt = record.completedAt ?? new Date().toISOString();
                record.error = undefined;
              } else if (nextJobState === 'Failed') {
                record.error = errorMessage ?? 'Data quality verification blocked completion.';
                record.completedAt = new Date().toISOString();
              } else {
                record.error = undefined;
              }
            },
            actor,
          );
          sendJson(res, 200, {ok: true, job: publicJob(updated), verification: report});
        } finally {
          await destConn?.end().catch((error: unknown) => {
            console.error(JSON.stringify({timestamp: new Date().toISOString(), level: 'warn', event: 'destination_connection_close_failed', jobId: id, message: mysqlErrorMessage(error)}));
          });
          await sourceConn?.end().catch((error: unknown) => {
            console.error(JSON.stringify({timestamp: new Date().toISOString(), level: 'warn', event: 'source_connection_close_failed', jobId: id, message: mysqlErrorMessage(error)}));
          });
        }
      } catch (error) {
        sendJson(res, errorStatus(error, 500), {ok: false, message: publicErrorMessage(error)});
      }
      return;
    }

    const controlMatch = url.match(/^\/api\/migration-jobs\/([0-9a-f-]{36})\/(pause|cancel|resume)$/i);
    if (req.method === 'POST' && controlMatch) {
      try {
        const [, id, requestedAction] = controlMatch;
        const action = requestedAction.toLowerCase();
        const body = await readJsonBody(req);
        const job = await getJob(id);
        if (!job) {
          sendJson(res, 404, {ok: false, message: 'Migration job was not found.'});
          return;
        }
        if (action === 'pause') {
          if (job.state !== 'Running' && job.state !== 'Queued') {
            sendJson(res, 409, {ok: false, message: `Cannot pause a job in ${job.state} state.`});
            return;
          }
          const updated = await updateJob(id, 'job_pause_requested', {state: job.state}, (record) => {
            if (activeJobs.has(id)) record.pauseRequested = true;
            else record.state = 'Paused';
          }, actor);
          sendJson(res, 202, {ok: true, job: publicJob(updated)});
          return;
        }
        if (action === 'cancel') {
          if (job.state !== 'Running' && job.state !== 'Queued' && job.state !== 'Paused' && job.state !== 'AwaitingApproval') {
            sendJson(res, 409, {ok: false, message: `Cannot cancel a job in ${job.state} state.`});
            return;
          }
          const updated = await updateJob(id, 'job_cancel_requested', {state: job.state}, (record) => {
            if (activeJobs.has(id)) record.cancelRequested = true;
            else {
              record.state = 'Cancelled';
              record.cancelRequested = false;
              record.completedAt = new Date().toISOString();
            }
          }, actor);
          sendJson(res, 202, {ok: true, job: publicJob(updated)});
          return;
        }
        if (job.state !== 'Failed' && job.state !== 'Paused') {
          sendJson(res, 409, {ok: false, message: `Cannot resume a job in ${job.state} state.`});
          return;
        }
        const configuration = decryptJobConfiguration(job);
        if (
          [configuration.source.engine, configuration.destination.engine].some(
            (engine) => engine === 'postgresql' || engine === 'sqlserver',
          )
        ) {
          sendJson(res, 501, {
            ok: false,
            message: 'PostgreSQL and SQL Server transfer execution is not enabled yet.',
          });
          return;
        }
        const duplicatePolicy = parseOnDuplicate(body);
        if (body.allowBlockingFindings === true && !canApprove) {
          sendJson(res, 403, {ok: false, message: BLOCKER_APPROVAL_FORBIDDEN});
          return;
        }
        const preflight = await inspectTransferPlan(
          configuration.source,
          configuration.destination,
          configuration.jobs,
          duplicatePolicy,
        );
        const approvalMatches =
          typeof body.approvedBlockingFingerprint === 'string' &&
          body.approvedBlockingFingerprint === preflight.blockingFingerprint;
        if (preflight.summary.blocking > 0 && (body.allowBlockingFindings !== true || !approvalMatches)) {
          sendJson(res, 409, {
            ok: false,
            message: `Preflight found ${preflight.summary.blocking} blocking finding(s). Review the report and explicitly approve resuming if you accept the risk.`,
            preflight,
          });
          return;
        }
        if (preflight.summary.blocking > 0 && approvalMatches) {
          await recordAudit('migration_preflight_override_approved', {
            action: 'resume',
            blockingFindings: preflight.summary.blocking,
            blockingFingerprint: preflight.blockingFingerprint,
          }, id, actor);
        }
        const updated = await updateJob(id, 'job_resume_requested', {
          onDuplicate: parseOnDuplicate(body),
          inDoubtBatch: Boolean(job.inDoubtBatch),
        }, (record) => {
          record.state = 'Queued';
          record.error = undefined;
          record.completedAt = undefined;
          record.pauseRequested = false;
          record.cancelRequested = false;
          record.onDuplicate = parseOnDuplicate(body);
        }, actor);
        enqueueMigrationJob(id);
        sendJson(res, 202, {ok: true, job: publicJob(updated)});
      } catch (error) {
        sendJson(res, errorStatus(error, 500), {ok: false, message: publicErrorMessage(error)});
      }
      return;
    }

    if (req.method !== 'POST') {
      next();
      return;
    }

    if (url === '/api/test-db-connection') {
      try {
        const body = await readJsonBody(req);
        const c = parseConnectionBody(body);
        if (!c) {
          sendJson(res, 400, {ok: false, message: CONNECTION_REQUIRED_MESSAGE});
          return;
        }

        if (c.engine === 'postgresql') {
          await withPostgresClient(c, async (client) => {
            await client.query('SELECT 1');
          });
        } else if (c.engine === 'sqlserver') {
          await withSqlServerPool(c, async (pool) => {
            await pool.request().query('SELECT 1 AS ok');
          });
        } else {
          await withMysqlConnection(c, async (conn) => {
            const [schemaRows] = await conn.query<RowDataPacket[]>(
              'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE LOWER(SCHEMA_NAME) = LOWER(?) LIMIT 1',
              [c.database],
            );
            if (!Array.isArray(schemaRows) || schemaRows.length === 0) {
              sendJson(res, 400, {ok: false, message: `Unknown database "${c.database}".`});
              return;
            }
            const [dbRows] = await conn.query<RowDataPacket[]>('SELECT DATABASE() AS db');
            const current = dbRows[0]?.db;
            if (typeof current !== 'string' || current.toLowerCase() !== c.database.toLowerCase()) {
              sendJson(res, 400, {ok: false, message: `Could not use database "${c.database}".`});
              return;
            }
            await conn.ping();
          });
        }

        if (res.writableEnded) return;

        await recordAudit('connection_tested', {host: c.host, database: c.database, successful: true}, undefined, actor);
        sendJson(res, 200, {ok: true, message: 'Connection successful.'});
      } catch (err: unknown) {
        if (!res.writableEnded) {
          console.error(JSON.stringify({timestamp: new Date().toISOString(), level: 'warn', event: 'connection_test_failed', actor, message: mysqlErrorMessage(err)}));
          sendJson(res, errorStatus(err, 400), {ok: false, message: publicErrorMessage(err, 'Connection failed.')});
        }
      }
      return;
    }

    if (url === '/api/list-tables') {
      try {
        const body = await readJsonBody(req);
        const c = parseConnectionBody(body);
        if (!c) {
          sendJson(res, 400, {ok: false, message: CONNECTION_REQUIRED_MESSAGE});
          return;
        }

        let tables: Array<{name: string; schema: string; rows: number | null; sizeBytes: number | null}> = [];
        if (c.engine === 'postgresql') {
          await withPostgresClient(c, async (client) => {
            const result = await client.query(
              `SELECT c.relname AS name,
                      COALESCE(s.n_live_tup, 0)::bigint AS rows,
                      COALESCE(pg_total_relation_size(c.oid), 0)::bigint AS sizeBytes
               FROM pg_catalog.pg_class c
               JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
               LEFT JOIN pg_catalog.pg_stat_user_tables s ON s.relid = c.oid
               WHERE n.nspname = 'public' AND c.relkind = 'r'
               ORDER BY c.relname`,
            );
            tables = result.rows.map((row) => ({
              name: String(row.name),
              schema: c.database,
              rows: row.rows == null ? null : Number(row.rows),
              sizeBytes: row.sizebytes == null ? null : Number(row.sizebytes),
            }));
          });
        } else if (c.engine === 'sqlserver') {
          await withSqlServerPool(c, async (pool) => {
            const result = await pool.request().input('databaseName', sql.NVarChar, c.database).query(
              `SELECT t.name AS name,
                      SUM(p.rows) AS rows,
                      SUM(a.total_pages) * 8 * 1024 AS sizeBytes
               FROM sys.tables t
               INNER JOIN sys.indexes i ON t.object_id = i.object_id
               INNER JOIN sys.partitions p ON i.object_id = p.object_id AND i.index_id = p.index_id
               INNER JOIN sys.allocation_units a ON p.partition_id = a.container_id
               WHERE t.is_ms_shipped = 0 AND DB_NAME() = @databaseName
               GROUP BY t.name
               ORDER BY t.name`,
            );
            tables = result.recordset.map((row) => ({
              name: String(row.name),
              schema: c.database,
              rows: row.rows == null ? null : Number(row.rows),
              sizeBytes: row.sizeBytes == null ? null : Number(row.sizeBytes),
            }));
          });
        } else {
          tables = await withMysqlConnection(c, async (conn) => {
            const [rows] = await conn.query<RowDataPacket[]>(
              `SELECT TABLE_NAME AS tableName, TABLE_ROWS AS rowEstimate,
                      (DATA_LENGTH + INDEX_LENGTH) AS sizeBytes
               FROM information_schema.TABLES
               WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_TYPE = 'BASE TABLE'
               ORDER BY TABLE_NAME`,
              [c.database],
            );
            return (rows as RowDataPacket[]).map((r) => ({
              name: String(r.tableName ?? ''),
              schema: c.database,
              rows: r.rowEstimate == null ? null : Number(r.rowEstimate),
              sizeBytes: r.sizeBytes == null ? null : Number(r.sizeBytes),
            }));
          });
        }

        sendJson(res, 200, {ok: true, tables});
      } catch (err: unknown) {
        if (!res.writableEnded) {
          sendJson(res, errorStatus(err, 400), {ok: false, message: publicErrorMessage(err)});
        }
      }
      return;
    }

    if (url === '/api/table-schema') {
      try {
        const body = await readJsonBody(req);
        const reqParsed = parseTableSchemaRequest(body);
        if (!reqParsed) {
          sendJson(res, 400, {
            ok: false,
            message: 'Host, database name, table name, and a port between 1 and 65535 are required.',
          });
          return;
        }

        let columns: Array<{
          ordinal: number;
          columnName: string;
          columnType: string;
          dataType: string;
          isNullable: string;
          columnKey: string;
          columnDefault: string | null;
          extra: string;
          columnComment: string;
        }> = [];
        if (reqParsed.engine === 'postgresql') {
          await withPostgresClient(reqParsed, async (client) => {
            const result = await client.query(
              `SELECT a.attnum AS ordinal, a.attname AS name,
                      pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
                      t.typname AS data_type,
                      CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END AS nullable,
                      pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_value,
                      CASE WHEN i.indisprimary THEN 'PRI' ELSE '' END AS column_key,
                      COALESCE(col_description(a.attrelid, a.attnum), '') AS comment
               FROM pg_catalog.pg_attribute a
               JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
               JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
               JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
               LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
               LEFT JOIN pg_catalog.pg_index i ON i.indrelid = a.attrelid AND i.indisprimary
               WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
               ORDER BY a.attnum`,
              [reqParsed.table],
            );
            columns = result.rows.map((row) => ({
              ordinal: Number(row.ordinal),
              columnName: String(row.name),
              columnType: String(row.type),
              dataType: String(row.data_type),
              isNullable: String(row.nullable),
              columnKey: String(row.column_key),
              columnDefault: row.default_value == null ? null : String(row.default_value),
              extra: '',
              columnComment: String(row.comment ?? ''),
            }));
          });
        } else if (reqParsed.engine === 'sqlserver') {
          await withSqlServerPool(reqParsed, async (pool) => {
            const result = await pool.request().input('tableName', sql.NVarChar, reqParsed.table).query(
              `SELECT c.column_id AS ordinal, c.name AS name,
                      CONCAT(t.name, CASE WHEN c.max_length >= 0 AND t.name IN ('varchar','nvarchar','varbinary') THEN CONCAT('(', CASE WHEN c.max_length = -1 THEN 'max' ELSE CAST(c.max_length AS varchar(20)) END, ')') ELSE '' END) AS type,
                      t.name AS data_type,
                      CASE WHEN c.is_nullable = 1 THEN 'YES' ELSE 'NO' END AS nullable,
                      CASE WHEN pk.column_id IS NULL THEN '' ELSE 'PRI' END AS column_key,
                      dc.definition AS default_value,
                      c.is_identity AS identity_value,
                      COALESCE(ep.value, '') AS comment
               FROM sys.columns c
               JOIN sys.tables tb ON tb.object_id = c.object_id
               JOIN sys.types t ON t.user_type_id = c.user_type_id
               LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
               LEFT JOIN sys.extended_properties ep ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description'
               LEFT JOIN sys.index_columns pkic ON pkic.object_id = c.object_id AND pkic.column_id = c.column_id
               LEFT JOIN sys.indexes pk ON pk.object_id = c.object_id AND pk.index_id = pkic.index_id AND pk.is_primary_key = 1
               WHERE tb.name = @tableName
               ORDER BY c.column_id`,
            );
            columns = result.recordset.map((row) => ({
              ordinal: Number(row.ordinal),
              columnName: String(row.name),
              columnType: String(row.type),
              dataType: String(row.data_type),
              isNullable: String(row.nullable),
              columnKey: String(row.column_key),
              columnDefault: row.default_value == null ? null : String(row.default_value),
              extra: row.identity_value ? 'identity' : '',
              columnComment: String(row.comment ?? ''),
            }));
          });
        } else {
          columns = await withMysqlConnection(reqParsed, async (conn) => {
            const [rows] = await conn.query<RowDataPacket[]>(
              `SELECT ORDINAL_POSITION AS ordinal, COLUMN_NAME AS columnName,
                      COLUMN_TYPE AS columnType, DATA_TYPE AS dataType,
                      IS_NULLABLE AS isNullable, COLUMN_KEY AS columnKey,
                      COLUMN_DEFAULT AS columnDefault, EXTRA AS extra,
                      COLUMN_COMMENT AS columnComment
               FROM information_schema.COLUMNS
               WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_NAME = ?
               ORDER BY ORDINAL_POSITION`,
              [reqParsed.database, reqParsed.table],
            );
            return (rows as RowDataPacket[]).map((row) => ({
              ordinal: Number(row.ordinal ?? 0),
              columnName: String(row.columnName ?? ''),
              columnType: String(row.columnType ?? ''),
              dataType: String(row.dataType ?? ''),
              isNullable: String(row.isNullable ?? ''),
              columnKey: String(row.columnKey ?? ''),
              columnDefault: row.columnDefault == null ? null : String(row.columnDefault),
              extra: String(row.extra ?? ''),
              columnComment: String(row.columnComment ?? ''),
            }));
          });
        }

        sendJson(res, 200, {ok: true, columns});
      } catch (err: unknown) {
        if (!res.writableEnded) {
          sendJson(res, errorStatus(err, 400), {ok: false, message: publicErrorMessage(err)});
        }
      }
      return;
    }

    if (url === '/api/table-foreign-keys') {
      try {
        const body = await readJsonBody(req);
        const reqParsed = parseTableSchemaRequest(body);
        if (!reqParsed) {
          sendJson(res, 400, {
            ok: false,
            message: 'Host, database name, table name, and a port between 1 and 65535 are required.',
          });
          return;
        }

        let foreignKeys: Array<{columnName: string; referencedTable: string; referencedColumn: string}> = [];
        if (reqParsed.engine === 'postgresql') {
          await withPostgresClient(reqParsed, async (client) => {
            const result = await client.query(
              `SELECT kcu.column_name AS "columnName",
                      ccu.table_name AS "referencedTable",
                      ccu.column_name AS "referencedColumn"
               FROM information_schema.table_constraints tc
               JOIN information_schema.key_column_usage kcu
                 ON tc.constraint_name = kcu.constraint_name
                AND tc.table_schema = kcu.table_schema
               JOIN information_schema.constraint_column_usage ccu
                 ON ccu.constraint_name = tc.constraint_name
                AND ccu.table_schema = tc.table_schema
               WHERE tc.constraint_type = 'FOREIGN KEY'
                 AND tc.table_schema = 'public'
                 AND tc.table_name = $1
               ORDER BY kcu.ordinal_position`,
              [reqParsed.table],
            );
            foreignKeys = result.rows;
          });
        } else if (reqParsed.engine === 'sqlserver') {
          await withSqlServerPool(reqParsed, async (pool) => {
            const result = await pool.request().input('tableName', sql.NVarChar, reqParsed.table).query(
              `SELECT c.name AS columnName, rt.name AS referencedTable, rc.name AS referencedColumn
               FROM sys.foreign_key_columns fk
               JOIN sys.columns c ON c.object_id = fk.parent_object_id AND c.column_id = fk.parent_column_id
               JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
               JOIN sys.columns rc ON rc.object_id = fk.referenced_object_id AND rc.column_id = fk.referenced_column_id
               JOIN sys.tables pt ON pt.object_id = fk.parent_object_id
               WHERE pt.name = @tableName
               ORDER BY fk.constraint_column_id`,
            );
            foreignKeys = result.recordset.map((row) => ({
              columnName: String(row.columnName),
              referencedTable: String(row.referencedTable),
              referencedColumn: String(row.referencedColumn),
            }));
          });
        } else {
          foreignKeys = await withMysqlConnection(reqParsed, async (conn) => {
            const [rows] = await conn.query<RowDataPacket[]>(
              `SELECT COLUMN_NAME AS columnName, REFERENCED_TABLE_NAME AS referencedTable,
                      REFERENCED_COLUMN_NAME AS referencedColumn
               FROM information_schema.KEY_COLUMN_USAGE
               WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
               ORDER BY COLUMN_NAME, REFERENCED_TABLE_NAME`,
              [reqParsed.database, reqParsed.table],
            );
            return (rows as RowDataPacket[]).map((row) => ({
              columnName: String(row.columnName ?? ''),
              referencedTable: String(row.referencedTable ?? ''),
              referencedColumn: String(row.referencedColumn ?? ''),
            }));
          });
        }

        sendJson(res, 200, {ok: true, foreignKeys});
      } catch (err: unknown) {
        if (!res.writableEnded) {
          sendJson(res, errorStatus(err, 400), {ok: false, message: publicErrorMessage(err)});
        }
      }
      return;
    }

    if (url === '/api/preflight') {
      try {
        const body = await readJsonBody(req);
        const configuration = parseTransferConfiguration(body);
        if (!configuration) {
          sendJson(res, 400, {
            ok: false,
            message: 'Valid source and destination connections and a non-empty jobs array are required.',
          });
          return;
        }
        if (
          [configuration.source.engine, configuration.destination.engine].some(
            (engine) => engine === 'postgresql' || engine === 'sqlserver',
          )
        ) {
          sendJson(res, 501, {
            ok: false,
            message: 'Read-only preflight and transfer execution are currently implemented for MySQL/MariaDB only. PostgreSQL and SQL Server discovery/connection support is available, but transfer execution is not enabled yet.',
          });
          return;
        }
        const report = await inspectTransferPlan(
          configuration.source,
          configuration.destination,
          configuration.jobs,
          parseOnDuplicate(body),
        );
        sendJson(res, 200, {ok: true, report});
      } catch (error) {
        if (!res.writableEnded) sendJson(res, errorStatus(error, 400), {ok: false, message: publicErrorMessage(error)});
      }
      return;
    }

    if (url === '/api/mapped-transfer') {
      try {
        const body = await readJsonBody(req);
        const configuration = parseTransferConfiguration(body);
        if (!configuration) {
          sendJson(res, 400, {
            ok: false,
            message: 'Valid source and destination connections and a non-empty jobs array are required.',
          });
          return;
        }
        if (
          [configuration.source.engine, configuration.destination.engine].some(
            (engine) => engine === 'postgresql' || engine === 'sqlserver',
          )
        ) {
          sendJson(res, 501, {
            ok: false,
            message: 'PostgreSQL and SQL Server discovery is available, but transfer execution is not enabled until engine-specific preflight and SQL adapters are complete.',
          });
          return;
        }

        const onDuplicate = parseOnDuplicate(body);
        if (body.allowBlockingFindings === true && !canApprove) {
          sendJson(res, 403, {ok: false, message: BLOCKER_APPROVAL_FORBIDDEN});
          return;
        }
        const preflight = await inspectTransferPlan(
          configuration.source,
          configuration.destination,
          configuration.jobs,
          onDuplicate,
        );
        const approvalMatches =
          typeof body.approvedBlockingFingerprint === 'string' &&
          body.approvedBlockingFingerprint === preflight.blockingFingerprint;
        if (preflight.summary.blocking > 0 && (body.allowBlockingFindings !== true || !approvalMatches)) {
          sendJson(res, 409, {
            ok: false,
            message: `Preflight found ${preflight.summary.blocking} blocking finding(s). Review the report and explicitly approve starting the transfer if you accept the risk.`,
            preflight,
          });
          return;
        }

        let batchSize = Number(body.batchSize);
        if (!Number.isFinite(batchSize) || batchSize < 1) batchSize = 500;
        batchSize = Math.min(Math.floor(batchSize), 2000);
        const verificationPolicy = parseVerificationPolicy(body.verificationPolicy);
        const job = await createJob({
          configurationEncrypted: encryptJobConfiguration(configuration),
          jobCount: configuration.jobs.length,
          batchSize,
          onDuplicate,
          verificationPolicy,
          createdBy: actor,
        });
        if (preflight.summary.blocking > 0 && approvalMatches) {
          await recordAudit('migration_preflight_override_approved', {
            action: 'start',
            blockingFindings: preflight.summary.blocking,
            blockingFingerprint: preflight.blockingFingerprint,
          }, job.id, actor);
        }
        await recordAudit('migration_configuration_saved', {
          sourceHost: configuration.source.host,
          sourceDatabase: configuration.source.database,
          destinationHost: configuration.destination.host,
          destinationDatabase: configuration.destination.database,
          jobCount: configuration.jobs.length,
          batchSize,
          duplicatePolicy: onDuplicate,
          verificationEnabled: verificationPolicy.enabled,
          verificationMode: verificationPolicy.mode,
          blockingFindingsApproved: preflight.summary.blocking > 0 && approvalMatches,
          blockingFindingCount: preflight.summary.blocking,
        }, job.id, actor);
        enqueueMigrationJob(job.id);
        sendJson(res, 202, {ok: true, jobId: job.id, state: job.state});
      } catch (err: unknown) {
        if (!res.writableEnded) {
          const message = publicErrorMessage(err);
          const status = message.includes('DATABRIDGE_JOB_ENCRYPTION_KEY') ? 503 : errorStatus(err, 400);
          sendJson(res, status, {ok: false, message});
        }
      }
      return;
    }

    next();
  };
}

