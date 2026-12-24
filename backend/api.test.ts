import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, before, test, type TestContext} from 'node:test';
import {hashApiToken} from './security.js';
import {column, installMysqlStub, type StubDatabase} from './test-support/mysqlStub.js';

// Synthetic, test-only tokens. Only their hashes are configured, as in production.
const TOKENS = {
  viewer: 'test-viewer-token',
  operator: 'test-operator-token',
  approver: 'test-approver-token',
  limited: 'test-rate-limited-token',
};

let server: Server;
let baseUrl = '';
let dataDirectory = '';
let store: typeof import('../migrationJobStore.js');

before(async () => {
  dataDirectory = await mkdtemp(path.join(tmpdir(), 'databridge-api-'));
  process.env.DATABRIDGE_DATA_DIR = dataDirectory;
  process.env.DATABRIDGE_JOB_ENCRYPTION_KEY = randomBytes(32).toString('hex');
  process.env.DATABRIDGE_API_TOKENS = [
    `viewer-user:viewer:${hashApiToken(TOKENS.viewer)}`,
    `operator-user:operator:${hashApiToken(TOKENS.operator)}`,
    `approver-user:approver:${hashApiToken(TOKENS.approver)}`,
    `limited-user:operator:${hashApiToken(TOKENS.limited)}`,
  ].join(',');
  delete process.env.DATABRIDGE_AUTH_DISABLED;
  delete process.env.DATABRIDGE_ALLOWED_DB_HOSTS;
  delete process.env.CORS_ORIGINS;
  store = await import('../migrationJobStore.js');
  const {createApiMiddleware} = await import('./api.js');
  const middleware = createApiMiddleware();
  server = createServer((req, res) => {
    void middleware(req, res, () => {
      res.statusCode = 404;
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dataDirectory, {recursive: true, force: true});
});

function call(pathname: string, options: {token?: string; method?: string; body?: unknown; headers?: Record<string, string>} = {}) {
  const headers: Record<string, string> = {...options.headers};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  return fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    body: options.body === undefined ? undefined : typeof options.body === 'string' ? options.body : JSON.stringify(options.body),
  });
}

const connection = (port: number, database: string) => ({engine: 'mysql' as const, host: '127.0.0.1', port, user: 'u', password: 'p', database});

function sourceDatabase(rows: number): StubDatabase {
  return {
    name: 'source_db',
    tables: {
      people: {
        columns: [column('id', 'int', {columnKey: 'PRI'}), column('name', 'varchar(40)')],
        rows: Array.from({length: rows}, (_, index) => ({id: index + 1, name: `person-${index + 1}`})),
      },
    },
  };
}

function targetDatabase(rows: Array<Record<string, unknown>> = []): StubDatabase {
  return {
    name: 'destination_db',
    tables: {
      people_copy: {columns: [column('id', 'int', {columnKey: 'PRI'}), column('name', 'varchar(40)')], rows},
    },
  };
}

const peopleJob = {
  sourceTable: 'people',
  targetTable: 'people_copy',
  columnBindings: {
    id: {kind: 'source' as const, sourceColumn: 'id'},
    name: {kind: 'source' as const, sourceColumn: 'name'},
  },
};

async function seedJob(
  state: 'Failed' | 'AwaitingApproval' | 'Completed',
  options: {mode?: 'advisory' | 'require-approval' | 'block-completion'; completedTables?: number; inDoubtBatch?: boolean; batchSize?: number} = {},
) {
  const job = await store.createJob({
    configurationEncrypted: store.encryptJobConfiguration({
      source: connection(3307, 'source_db'),
      destination: connection(3308, 'destination_db'),
      jobs: [peopleJob],
    }),
    jobCount: 1,
    batchSize: options.batchSize ?? 500,
    onDuplicate: 'error',
    verificationPolicy: {
      enabled: true,
      mode: options.mode ?? 'advisory',
      sampleComparison: false,
      sampleSize: 25,
      checksumValidation: true,
      foreignKeyValidation: true,
      keyCoverageValidation: true,
    },
  });
  const completed = options.completedTables ?? 1;
  await store.updateJob(job.id, 'test_seed', {}, (record) => {
    record.state = state;
    record.currentJobIndex = completed;
    record.results = completed > 0
      ? [{jobIndex: 0, sourceTable: 'people', targetTable: 'people_copy', sourceRows: 3, insertedRows: 3, skippedRows: 0, durationMs: 5}]
      : [];
    record.inDoubtBatch = options.inDoubtBatch;
    if (state === 'AwaitingApproval') {
      record.verification = {
        generatedAt: new Date().toISOString(),
        readOnly: true,
        policy: record.verificationPolicy!,
        status: 'awaiting_approval',
        mismatchFingerprint: 'f'.repeat(64),
        summary: {mismatch: 1, warning: 0, info: 0, tablesVerified: 1, tablesMatched: 0, tablesWithDrift: 1},
        tables: [],
        findings: [],
      };
    }
  });
  return job.id;
}

async function waitForState(id: string, states: string[]): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const response = await call(`/api/migration-jobs/${id}`, {token: TOKENS.viewer});
    const data = (await response.json()) as {job: Record<string, unknown>};
    if (states.includes(String(data.job.state))) return data.job;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Job ${id} did not reach ${states.join('/')}`);
}

test('API requires authentication and enforces role permissions', async () => {
  const anonymous = await call('/api/migration-jobs');
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get('www-authenticate') ?? '', /Bearer/);

  const invalid = await call('/api/migration-jobs', {token: 'not-a-real-token'});
  assert.equal(invalid.status, 401);

  const viewerList = await call('/api/migration-jobs', {token: TOKENS.viewer});
  assert.equal(viewerList.status, 200);

  const viewerDiscovery = await call('/api/test-db-connection', {token: TOKENS.viewer, body: connection(3307, 'source_db')});
  assert.equal(viewerDiscovery.status, 403);

  const operatorAudit = await call('/api/audit-export', {token: TOKENS.operator});
  assert.equal(operatorAudit.status, 403);

  const undeclared = await call('/api/not-a-route', {token: TOKENS.viewer});
  assert.equal(undeclared.status, 404);

  const original = process.env.DATABRIDGE_API_TOKENS;
  delete process.env.DATABRIDGE_API_TOKENS;
  try {
    const unconfigured = await call('/api/migration-jobs', {token: TOKENS.viewer});
    assert.equal(unconfigured.status, 503);
  } finally {
    process.env.DATABRIDGE_API_TOKENS = original;
  }
});

test('API rejects cross-site origins and non-JSON writes but accepts same-origin requests', async (context: TestContext) => {
  installMysqlStub(context, {3307: sourceDatabase(3)});
  const crossSite = await call('/api/migration-jobs', {token: TOKENS.viewer, headers: {Origin: 'https://attacker.invalid'}});
  assert.equal(crossSite.status, 403);

  const textPlain = await call('/api/test-db-connection', {
    token: TOKENS.operator,
    body: JSON.stringify(connection(3307, 'source_db')),
    headers: {'Content-Type': 'text/plain'},
  });
  assert.equal(textPlain.status, 415);

  const sameOrigin = await call('/api/test-db-connection', {
    token: TOKENS.operator,
    body: connection(3307, 'source_db'),
    headers: {Origin: baseUrl},
  });
  assert.equal(sameOrigin.status, 200);
  assert.equal(((await sameOrigin.json()) as {ok: boolean}).ok, true);

  const audit = await store.getAuditEvents();
  assert.equal(audit.at(-1)?.action, 'connection_tested');
  assert.equal(audit.at(-1)?.actor, 'operator-user');
});

test('API refuses database targets outside the allow-list and rate-limits discovery', async (context: TestContext) => {
  installMysqlStub(context, {3307: sourceDatabase(1)});
  const blocked = await call('/api/test-db-connection', {
    token: TOKENS.operator,
    body: {...connection(3307, 'source_db'), host: '10.1.2.3'},
  });
  assert.equal(blocked.status, 403);
  assert.match(((await blocked.json()) as {message: string}).message, /DATABRIDGE_ALLOWED_DB_HOSTS/);

  const badPort = await call('/api/test-db-connection', {token: TOKENS.operator, body: {...connection(3307, 'source_db'), port: 70000}});
  assert.equal(badPort.status, 400);

  process.env.DATABRIDGE_RATE_LIMIT_PER_MINUTE = '2';
  try {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      statuses.push((await call('/api/test-db-connection', {token: TOKENS.limited, body: connection(3307, 'source_db')})).status);
    }
    assert.deepEqual(statuses, [200, 200, 429]);
  } finally {
    delete process.env.DATABRIDGE_RATE_LIMIT_PER_MINUTE;
  }
});

test('verification cannot complete a partial transfer or relax the stored policy', async (context: TestContext) => {
  installMysqlStub(context, {3307: sourceDatabase(3), 3308: targetDatabase([{id: 1, name: 'person-1'}])});

  const partialId = await seedJob('Failed', {mode: 'block-completion', completedTables: 0});
  await store.updateJob(partialId, 'test_seed_partial', {}, (record) => {
    record.results = [{jobIndex: 0, sourceTable: 'people', targetTable: 'people_copy', sourceRows: 3, insertedRows: 1, skippedRows: 0, durationMs: 1}];
  });
  const partial = await call(`/api/migration-jobs/${partialId}/verify`, {token: TOKENS.operator, body: {verificationPolicy: {mode: 'advisory'}}});
  assert.equal(partial.status, 409);
  assert.equal((await store.getJob(partialId))?.state, 'Failed');

  const awaitingId = await seedJob('AwaitingApproval', {mode: 'require-approval'});
  const relaxed = await call(`/api/migration-jobs/${awaitingId}/verify`, {token: TOKENS.operator, body: {verificationPolicy: {mode: 'advisory'}}});
  assert.equal(relaxed.status, 409);
  assert.match(((await relaxed.json()) as {message: string}).message, /cannot be relaxed/);

  // Re-verification with the stored policy keeps drift in AwaitingApproval (target is missing rows).
  const reverified = await call(`/api/migration-jobs/${awaitingId}/verify`, {token: TOKENS.operator, body: {}});
  assert.equal(reverified.status, 200);
  const reverifiedJob = ((await reverified.json()) as {job: {state: string; verificationPolicy: {mode: string}}}).job;
  assert.equal(reverifiedJob.state, 'AwaitingApproval');
  assert.equal(reverifiedJob.verificationPolicy.mode, 'require-approval');

  // Strengthening is allowed and audited.
  const completedId = await seedJob('Completed', {mode: 'advisory'});
  const stricter = await call(`/api/migration-jobs/${completedId}/verify`, {token: TOKENS.operator, body: {verificationPolicy: {mode: 'block-completion'}}});
  assert.equal(stricter.status, 200);
  const stricterJob = ((await stricter.json()) as {job: {state: string; verificationPolicy: {mode: string}}}).job;
  assert.equal(stricterJob.verificationPolicy.mode, 'block-completion');
  assert.equal(stricterJob.state, 'Failed');
  const audit = (await store.getAuditEvents()).filter((event) => event.jobId === completedId && event.action === 'job_reverified');
  assert.equal(audit.at(-1)?.details.policyStrengthened, true);
});

test('verification approval requires the approver role and records the approver', async () => {
  const id = await seedJob('AwaitingApproval', {mode: 'require-approval'});
  const fingerprint = (await store.getJob(id))?.verification?.mismatchFingerprint;
  const asOperator = await call(`/api/migration-jobs/${id}/approve-verification`, {token: TOKENS.operator, body: {approvedMismatchFingerprint: fingerprint}});
  assert.equal(asOperator.status, 403);

  const asApprover = await call(`/api/migration-jobs/${id}/approve-verification`, {token: TOKENS.approver, body: {approvedMismatchFingerprint: fingerprint}});
  assert.equal(asApprover.status, 200);
  assert.equal((await store.getJob(id))?.state, 'Completed');
  const approval = (await store.getAuditEvents()).find((event) => event.jobId === id && event.action === 'job_verification_approved');
  assert.equal(approval?.actor, 'approver-user');
});

test('resume replays an in-doubt batch idempotently instead of duplicating committed rows', async (context: TestContext) => {
  // Rows 1-2 were committed to the target but the checkpoint was never persisted (simulated crash).
  const target = targetDatabase([{id: 1, name: 'person-1'}, {id: 2, name: 'person-2'}]);
  const statements = installMysqlStub(context, {3307: sourceDatabase(3), 3308: target});
  const id = await seedJob('Failed', {completedTables: 0, inDoubtBatch: true, batchSize: 2});

  const resume = await call(`/api/migration-jobs/${id}/resume`, {token: TOKENS.operator, body: {onDuplicate: 'error'}});
  assert.equal(resume.status, 202);
  const job = await waitForState(id, ['Completed', 'Failed', 'AwaitingApproval']);
  assert.equal(job.state, 'Completed', String(job.error ?? ''));

  const inserts = statements.filter((statement) => statement.port === 3308 && statement.sql.startsWith('INSERT'));
  assert.match(inserts[0].sql, /^INSERT IGNORE INTO/);
  assert.match(inserts[1].sql, /^INSERT INTO/);
  assert.deepEqual(target.tables.people_copy.rows?.map((row) => row.id), [1, 2, 3]);

  const replay = (await store.getAuditEvents()).find((event) => event.jobId === id && event.action === 'job_in_doubt_batch_replayed');
  assert.equal(replay?.details.idempotencyGuaranteed, true);
  assert.equal((await store.getJob(id))?.inDoubtBatch, false);
});

test('approving blocking preflight findings requires the approver role', async () => {
  const response = await call('/api/mapped-transfer', {
    token: TOKENS.operator,
    body: {
      source: connection(3307, 'source_db'),
      destination: connection(3308, 'destination_db'),
      jobs: [peopleJob],
      allowBlockingFindings: true,
      approvedBlockingFingerprint: 'a'.repeat(64),
    },
  });
  assert.equal(response.status, 403);
});
