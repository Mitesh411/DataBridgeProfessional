import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import type {JobState, MigrationJobRecord} from './migrationJobStore.js';

function storedJob(state: JobState): MigrationJobRecord {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    state,
    createdAt: now,
    updatedAt: now,
    configurationEncrypted: 'placeholder',
    jobCount: 1,
    batchSize: 500,
    onDuplicate: 'error',
    totalRows: 10,
    processedRows: 0,
    insertedRows: 0,
    skippedRows: 0,
    currentJobIndex: 0,
    checkpoint: null,
    results: [],
    pauseRequested: false,
    cancelRequested: false,
  };
}

test('restart recovery fails every intermediate state and flags batches that may be in flight', async (context) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'databridge-recovery-'));
  process.env.DATABRIDGE_DATA_DIR = directory;
  process.env.DATABRIDGE_JOB_ENCRYPTION_KEY = randomBytes(32).toString('hex');
  context.after(() => rm(directory, {recursive: true, force: true}));

  const jobs = {
    ready: storedJob('Ready'),
    running: storedJob('Running'),
    validating: storedJob('Validating'),
    verifying: storedJob('Verifying'),
    paused: storedJob('Paused'),
    completed: storedJob('Completed'),
  };
  await writeFile(path.join(directory, 'state.json'), JSON.stringify({jobs: Object.values(jobs), audit: []}), 'utf8');

  const store = await import('./migrationJobStore.js');
  await store.initializeJobStore();

  const stateOf = async (job: MigrationJobRecord) => store.getJob(job.id);
  assert.equal((await stateOf(jobs.ready))?.state, 'Failed');
  assert.equal((await stateOf(jobs.ready))?.inDoubtBatch, false);
  assert.equal((await stateOf(jobs.running))?.state, 'Failed');
  assert.equal((await stateOf(jobs.running))?.inDoubtBatch, true);
  assert.equal((await stateOf(jobs.validating))?.state, 'Failed');
  assert.equal((await stateOf(jobs.verifying))?.inDoubtBatch, false);
  assert.equal((await stateOf(jobs.paused))?.state, 'Paused');
  assert.equal((await stateOf(jobs.completed))?.state, 'Completed');

  const interrupted = (await store.getAuditEvents()).filter((event) => event.action === 'job_interrupted');
  assert.equal(interrupted.length, 4);
  assert.ok(interrupted.every((event) => event.actor === 'system'));
});
