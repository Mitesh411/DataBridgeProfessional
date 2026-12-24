import {createCipheriv, createDecipheriv, randomBytes, randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {VerificationPolicy, VerificationReport} from './backend/verification.js';

export type TransferJob = {
  sourceTable: string;
  targetTable: string;
  columnBindings: Record<string, {kind: 'source'; sourceColumn: string} | {kind: 'literal'; value: string | null}>;
  rowFilter?: {requireSourceNonEmpty?: string};
};

export type DatabaseEngine = 'mysql' | 'mariadb' | 'postgresql' | 'sqlserver';

export type ConnectionPayload = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  engine?: DatabaseEngine;
};

export type JobState =
  | 'Draft'
  | 'Validating'
  | 'Ready'
  | 'Queued'
  | 'Running'
  | 'Verifying'
  | 'AwaitingApproval'
  | 'Paused'
  | 'Failed'
  | 'Completed'
  | 'Cancelled';

export type JobResult = {
  jobIndex: number;
  sourceTable: string;
  targetTable: string;
  sourceRows: number;
  insertedRows: number;
  skippedRows: number;
  failedRows?: number;
  updatedRows?: number;
  durationMs: number;
};

export type MigrationJobRecord = {
  id: string;
  state: JobState;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  configurationEncrypted: string;
  jobCount: number;
  batchSize: number;
  onDuplicate: 'error' | 'ignore';
  verificationPolicy?: VerificationPolicy;
  verification?: VerificationReport;
  totalRows: number;
  processedRows: number;
  insertedRows: number;
  skippedRows: number;
  currentJobIndex: number;
  checkpoint: {jobIndex: number; lastKey: string; sourceRows: number; insertedRows: number; skippedRows: number} | null;
  results: JobResult[];
  error?: string;
  pauseRequested: boolean;
  cancelRequested: boolean;
  /**
   * True when the batch after the last checkpoint may already be committed to the target
   * (process stopped between target COMMIT and checkpoint persistence). The next run replays
   * that one batch with INSERT IGNORE so it is not applied twice where unique keys exist.
   */
  inDoubtBatch?: boolean;
  /** Principal that created the job. */
  createdBy?: string;
};

export type AuditEvent = {
  id: string;
  timestamp: string;
  action: string;
  jobId?: string;
  actor?: string;
  details: Record<string, string | number | boolean | null>;
};

type StoreData = {jobs: MigrationJobRecord[]; audit: AuditEvent[]};

function getDataDirectory(): string {
  return path.resolve(process.env.DATABRIDGE_DATA_DIR || '.databridge-data');
}

function getStorePath(): string {
  return path.join(getDataDirectory(), 'state.json');
}
const INTERRUPTIBLE_STATES = new Set<JobState>(['Validating', 'Ready', 'Queued', 'Running', 'Verifying']);

let store: StoreData | undefined;
let initialization: Promise<void> | undefined;
let writeQueue: Promise<void> = Promise.resolve();

function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(operation);
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

function encryptionKey(): Buffer {
  const value = process.env.DATABRIDGE_JOB_ENCRYPTION_KEY ?? '';
  if (!/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new Error('DATABRIDGE_JOB_ENCRYPTION_KEY must be configured as 64 hexadecimal characters.');
  }
  return Buffer.from(value, 'hex');
}

function encryptValue(value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), ciphertext.toString('base64')].join('.');
}

function decryptValue<T>(encrypted: string): T {
  const [iv, tag, ciphertext] = encrypted.split('.');
  if (!iv || !tag || !ciphertext) throw new Error('Stored job credentials are malformed.');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  const payload = Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(payload) as T;
}

export function encryptJobConfiguration(configuration: {
  source: ConnectionPayload;
  destination: ConnectionPayload;
  jobs: TransferJob[];
}): string {
  return encryptValue(configuration);
}

export function decryptJobConfiguration(job: MigrationJobRecord): {
  source: ConnectionPayload;
  destination: ConnectionPayload;
  jobs: TransferJob[];
} {
  return decryptValue(job.configurationEncrypted);
}

export function encryptCheckpointKey(values: unknown[]): string {
  return encryptValue(values);
}

export function decryptCheckpointKey(value: string): unknown[] {
  return decryptValue(value);
}

async function ensureInitialized(): Promise<void> {
  if (!initialization) {
    initialization = serialized(async () => {
      const dataDirectory = getDataDirectory();
      const storePath = getStorePath();
      await mkdir(dataDirectory, {recursive: true});
      try {
        const content = await readFile(storePath, 'utf8');
        store = JSON.parse(content) as StoreData;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        store = {jobs: [], audit: []};
      }

      const now = new Date().toISOString();
      const interruptedJobs: MigrationJobRecord[] = [];
      for (const job of store.jobs) {
        if (INTERRUPTIBLE_STATES.has(job.state)) {
          const batchMayBeInFlight = job.state === 'Running';
          job.state = 'Failed';
          job.error = 'The server restarted while this job was active. Resume it after reviewing the last committed checkpoint.';
          job.inDoubtBatch = Boolean(job.inDoubtBatch) || batchMayBeInFlight;
          job.pauseRequested = false;
          job.cancelRequested = false;
          job.updatedAt = now;
          store.audit.push({
            id: randomUUID(),
            timestamp: now,
            action: 'job_interrupted',
            jobId: job.id,
            actor: 'system',
            details: {state: 'Failed', inDoubtBatch: job.inDoubtBatch},
          });
          interruptedJobs.push(job);
        }
      }
      await persist();
      for (const job of interruptedJobs) {
        console.log(JSON.stringify({
          timestamp: now,
          level: 'warn',
          event: 'job_interrupted',
          jobId: job.id,
          state: job.state,
        }));
      }
    });
  }
  await initialization;
}

async function persist(): Promise<void> {
  if (!store) throw new Error('Migration job store has not been initialized.');
  const dataDirectory = getDataDirectory();
  const storePath = getStorePath();
  await mkdir(dataDirectory, {recursive: true});
  const temporaryPath = `${storePath}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(store), {encoding: 'utf8', mode: 0o600});
  await rename(temporaryPath, storePath);
}

function recordAuditUnsafe(action: string, details: AuditEvent['details'], jobId?: string, actor = 'system'): AuditEvent {
  const event: AuditEvent = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    action,
    jobId,
    actor,
    details,
  };
  store!.audit.push(event);
  return event;
}

function logAuditEvent(event: AuditEvent): void {
  console.log(JSON.stringify({
    timestamp: event.timestamp,
    level: event.action === 'job_failed' || event.action.endsWith('_failed') ? 'error' : 'info',
    event: event.action,
    jobId: event.jobId,
    actor: event.actor,
    ...event.details,
  }));
}

export async function createJob(
  input: Omit<MigrationJobRecord, 'id' | 'createdAt' | 'updatedAt' | 'state' | 'totalRows' | 'processedRows' | 'insertedRows' | 'skippedRows' | 'currentJobIndex' | 'checkpoint' | 'results' | 'pauseRequested' | 'cancelRequested'>,
): Promise<MigrationJobRecord> {
  await ensureInitialized();
  return serialized(async () => {
    const now = new Date().toISOString();
    const job: MigrationJobRecord = {
      ...input,
      id: randomUUID(),
      state: 'Queued',
      createdAt: now,
      updatedAt: now,
      totalRows: 0,
      processedRows: 0,
      insertedRows: 0,
      skippedRows: 0,
      currentJobIndex: 0,
      checkpoint: null,
      results: [],
      pauseRequested: false,
      cancelRequested: false,
    };
    store!.jobs.push(job);
    const event = recordAuditUnsafe('job_queued', {state: job.state, jobCount: job.jobCount}, job.id, input.createdBy ?? 'system');
    await persist();
    logAuditEvent(event);
    return structuredClone(job);
  });
}

export async function getJob(id: string): Promise<MigrationJobRecord | undefined> {
  await ensureInitialized();
  await writeQueue;
  const job = store!.jobs.find((candidate) => candidate.id === id);
  return job ? structuredClone(job) : undefined;
}

export async function listJobs(): Promise<MigrationJobRecord[]> {
  await ensureInitialized();
  await writeQueue;
  return structuredClone([...store!.jobs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
}

export async function getCompletedTransferHistory(): Promise<{rows: number; seconds: number} | null> {
  let data = store;
  if (!data) {
    try {
      data = JSON.parse(await readFile(getStorePath(), 'utf8')) as StoreData;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
  const completedResults = data.jobs
    .filter((job) => job.state === 'Completed')
    .flatMap((job) => job.results);
  const rows = completedResults.reduce((sum, result) => sum + result.sourceRows, 0);
  const seconds = completedResults.reduce((sum, result) => sum + result.durationMs, 0) / 1000;
  return seconds > 0 ? {rows, seconds} : null;
}

export async function updateJob(
  id: string,
  action: string,
  details: AuditEvent['details'],
  update: (job: MigrationJobRecord) => void,
  actor = 'system',
): Promise<MigrationJobRecord> {
  await ensureInitialized();
  return serialized(async () => {
    const job = store!.jobs.find((candidate) => candidate.id === id);
    if (!job) throw new Error('Migration job was not found.');
    update(job);
    job.updatedAt = new Date().toISOString();
    const event = recordAuditUnsafe(action, details, id, actor);
    await persist();
    logAuditEvent(event);
    return structuredClone(job);
  });
}

export async function recordAudit(
  action: string,
  details: AuditEvent['details'],
  jobId?: string,
  actor = 'system',
): Promise<void> {
  await ensureInitialized();
  await serialized(async () => {
    const event = recordAuditUnsafe(action, details, jobId, actor);
    await persist();
    logAuditEvent(event);
  });
}

export async function getAuditEvents(): Promise<AuditEvent[]> {
  await ensureInitialized();
  await writeQueue;
  return structuredClone(store!.audit);
}

export async function initializeJobStore(): Promise<void> {
  encryptionKey();
  await ensureInitialized();
}

export function publicJob(job: MigrationJobRecord) {
  const {configurationEncrypted: _configuration, checkpoint, ...safeJob} = job;
  const safeCheckpoint = checkpoint
    ? {
        jobIndex: checkpoint.jobIndex,
        sourceRows: checkpoint.sourceRows,
        insertedRows: checkpoint.insertedRows,
        skippedRows: checkpoint.skippedRows,
      }
    : null;
  Object.assign(safeJob, {checkpoint: safeCheckpoint});
  return safeJob;
}
