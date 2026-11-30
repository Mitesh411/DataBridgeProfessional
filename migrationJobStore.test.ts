import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

test('persists encrypted job configuration and redacts cursor values from public job data', async (context) => {
  const originalKey = process.env.DATABRIDGE_JOB_ENCRYPTION_KEY;
  const originalDirectory = process.env.DATABRIDGE_DATA_DIR;
  const directory = await mkdtemp(path.join(tmpdir(), 'databridge-jobs-'));
  process.env.DATABRIDGE_JOB_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.DATABRIDGE_DATA_DIR = directory;
  context.after(async () => {
    await rm(directory, {recursive: true, force: true});
    if (originalKey === undefined) delete process.env.DATABRIDGE_JOB_ENCRYPTION_KEY;
    else process.env.DATABRIDGE_JOB_ENCRYPTION_KEY = originalKey;
    if (originalDirectory === undefined) delete process.env.DATABRIDGE_DATA_DIR;
    else process.env.DATABRIDGE_DATA_DIR = originalDirectory;
  });

  const store = await import('./migrationJobStore.js');
  const configuration = {
    source: {host: 'localhost', port: 3306, user: 'user', password: 'private-password', database: 'source_db'},
    destination: {host: 'localhost', port: 3306, user: 'user', password: 'private-password', database: 'target_db'},
    jobs: [{
      sourceTable: 'users',
      targetTable: 'users',
      columnBindings: {
        id: {kind: 'source' as const, sourceColumn: 'id'},
        token: {kind: 'literal' as const, value: 'private-literal'},
      },
    }],
  };
  const job = await store.createJob({
    configurationEncrypted: store.encryptJobConfiguration(configuration),
    jobCount: configuration.jobs.length,
    batchSize: 10,
    onDuplicate: 'error',
  });
  const cursor = ['private-cursor-value'];
  const pausedJob = await store.updateJob(job.id, 'job_batch_committed', {sourceRows: 10}, (record) => {
    record.state = 'Paused';
    record.checkpoint = {
      jobIndex: 0,
      lastKey: store.encryptCheckpointKey(cursor),
      sourceRows: 10,
      insertedRows: 10,
      skippedRows: 0,
    };
  });
  const storedState = await readFile(path.join(directory, 'state.json'), 'utf8');
  const publicData = JSON.stringify(store.publicJob(pausedJob));

  assert.deepEqual(store.decryptJobConfiguration(pausedJob), configuration);
  assert.deepEqual(store.decryptCheckpointKey(pausedJob.checkpoint!.lastKey), cursor);
  assert.equal(storedState.includes('private-password'), false);
  assert.equal(storedState.includes('private-literal'), false);
  assert.equal(storedState.includes('private-cursor-value'), false);
  assert.equal(publicData.includes('configurationEncrypted'), false);
  assert.equal(publicData.includes('private-cursor-value'), false);
  assert.equal(pausedJob.state, 'Paused');

  const [iv, authTag, encodedCiphertext] = pausedJob.configurationEncrypted.split('.');
  const ciphertext = Buffer.from(encodedCiphertext, 'base64');
  ciphertext[0] ^= 1;
  const tampered = [iv, authTag, ciphertext.toString('base64')].join('.');
  assert.throws(() => store.decryptJobConfiguration({...pausedJob, configurationEncrypted: tampered}));
});
