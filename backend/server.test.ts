import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {AddressInfo} from 'node:net';
import {test} from 'node:test';

test('standalone backend exposes health checks and enforces the configured browser origin', async (context) => {
  const originalKey = process.env.DATABRIDGE_JOB_ENCRYPTION_KEY;
  const originalDirectory = process.env.DATABRIDGE_DATA_DIR;
  const originalOrigins = process.env.CORS_ORIGINS;
  const directory = await mkdtemp(path.join(tmpdir(), 'databridge-backend-'));
  process.env.DATABRIDGE_JOB_ENCRYPTION_KEY = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
  process.env.DATABRIDGE_DATA_DIR = directory;
  process.env.CORS_ORIGINS = 'http://localhost:3000';
  context.after(async () => {
    if (originalKey === undefined) delete process.env.DATABRIDGE_JOB_ENCRYPTION_KEY;
    else process.env.DATABRIDGE_JOB_ENCRYPTION_KEY = originalKey;
    if (originalDirectory === undefined) delete process.env.DATABRIDGE_DATA_DIR;
    else process.env.DATABRIDGE_DATA_DIR = originalDirectory;
    if (originalOrigins === undefined) delete process.env.CORS_ORIGINS;
    else process.env.CORS_ORIGINS = originalOrigins;
    await rm(directory, {recursive: true, force: true});
  });

  const {createBackendApp} = await import('./server.js');
  const server = createBackendApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    server.close();
    await once(server, 'close');
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const liveness = await fetch(`${baseUrl}/health/live`);
  assert.equal(liveness.status, 200);
  assert.deepEqual(await liveness.json(), {ok: true, status: 'live'});

  const readiness = await fetch(`${baseUrl}/health/ready`);
  assert.equal(readiness.status, 200);
  assert.deepEqual(await readiness.json(), {ok: true, status: 'ready'});

  const invalidPreflight = await fetch(`${baseUrl}/api/preflight`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({}),
  });
  assert.equal(invalidPreflight.status, 400);
  assert.deepEqual(await invalidPreflight.json(), {
    ok: false,
    message: 'Valid source and destination connections and a non-empty jobs array are required.',
  });

  const unsupportedPreflight = await fetch(`${baseUrl}/api/preflight`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      source: {engine: 'postgresql', host: 'localhost', port: 5432, user: 'u', password: 'p', database: 'db'},
      destination: {engine: 'postgresql', host: 'localhost', port: 5432, user: 'u', password: 'p', database: 'db'},
      jobs: [{sourceTable: 'users', targetTable: 'users', columnBindings: {id: {kind: 'source', sourceColumn: 'id'}}}],
    }),
  });
  assert.equal(unsupportedPreflight.status, 501);

  const allowedPreflight = await fetch(`${baseUrl}/api/metrics`, {
    method: 'OPTIONS',
    headers: {Origin: 'http://localhost:3000'},
  });
  assert.equal(allowedPreflight.status, 204);
  assert.equal(allowedPreflight.headers.get('access-control-allow-origin'), 'http://localhost:3000');

  const blockedOrigin = await fetch(`${baseUrl}/api/metrics`, {
    headers: {Origin: 'http://untrusted.invalid'},
  });
  assert.equal(blockedOrigin.status, 403);
});
