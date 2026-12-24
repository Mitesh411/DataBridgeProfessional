import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {AddressInfo} from 'node:net';
import {test} from 'node:test';
import {hashApiToken} from './security.js';

const ADMIN_TOKEN = 'synthetic-admin-token-for-tests';
const auth = {Authorization: `Bearer ${ADMIN_TOKEN}`};

test('standalone backend exposes health checks and enforces the configured browser origin', async (context) => {
  const originalKey = process.env.DATABRIDGE_JOB_ENCRYPTION_KEY;
  const originalDirectory = process.env.DATABRIDGE_DATA_DIR;
  const originalOrigins = process.env.CORS_ORIGINS;
  const originalTokens = process.env.DATABRIDGE_API_TOKENS;
  const directory = await mkdtemp(path.join(tmpdir(), 'databridge-backend-'));
  process.env.DATABRIDGE_JOB_ENCRYPTION_KEY = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
  process.env.DATABRIDGE_DATA_DIR = directory;
  process.env.CORS_ORIGINS = 'http://localhost:3000';
  process.env.DATABRIDGE_API_TOKENS = `test-admin:admin:${hashApiToken(ADMIN_TOKEN)}`;
  context.after(async () => {
    if (originalKey === undefined) delete process.env.DATABRIDGE_JOB_ENCRYPTION_KEY;
    else process.env.DATABRIDGE_JOB_ENCRYPTION_KEY = originalKey;
    if (originalDirectory === undefined) delete process.env.DATABRIDGE_DATA_DIR;
    else process.env.DATABRIDGE_DATA_DIR = originalDirectory;
    if (originalOrigins === undefined) delete process.env.CORS_ORIGINS;
    else process.env.CORS_ORIGINS = originalOrigins;
    if (originalTokens === undefined) delete process.env.DATABRIDGE_API_TOKENS;
    else process.env.DATABRIDGE_API_TOKENS = originalTokens;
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
  assert.match(readiness.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  assert.equal(readiness.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(readiness.headers.get('x-frame-options'), 'DENY');

  const anonymous = await fetch(`${baseUrl}/api/metrics`);
  assert.equal(anonymous.status, 401);

  const invalidPreflight = await fetch(`${baseUrl}/api/preflight`, {
    method: 'POST',
    // Browsers send Origin on same-origin POSTs; the bundled UI must not be rejected.
    headers: {'Content-Type': 'application/json', Origin: baseUrl, ...auth},
    body: JSON.stringify({}),
  });
  assert.equal(invalidPreflight.status, 400);
  assert.deepEqual(await invalidPreflight.json(), {
    ok: false,
    message: 'Valid source and destination connections and a non-empty jobs array are required.',
  });

  const unsupportedPreflight = await fetch(`${baseUrl}/api/preflight`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', ...auth},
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
  assert.match(allowedPreflight.headers.get('access-control-allow-headers') ?? '', /Authorization/);

  const blockedOrigin = await fetch(`${baseUrl}/api/metrics`, {
    headers: {Origin: 'http://untrusted.invalid', ...auth},
  });
  assert.equal(blockedOrigin.status, 403);
});

test('startup configuration refuses unsafe authentication settings', async () => {
  const {assertSafeStartupConfiguration} = await import('./server.js');
  assert.throws(() => assertSafeStartupConfiguration('0.0.0.0', {DATABRIDGE_AUTH_DISABLED: 'true'}), /loopback/);
  assert.throws(() => assertSafeStartupConfiguration('127.0.0.1', {}), /DATABRIDGE_API_TOKENS/);
  assert.doesNotThrow(() => assertSafeStartupConfiguration('127.0.0.1', {DATABRIDGE_AUTH_DISABLED: 'true', DATABRIDGE_DB_TLS: 'verify'}));
  assert.doesNotThrow(() => assertSafeStartupConfiguration('0.0.0.0', {DATABRIDGE_API_TOKENS: `ops:operator:${'a'.repeat(64)}`}));
});
