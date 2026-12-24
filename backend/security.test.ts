import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  authenticateRequest,
  consumeRateLimit,
  hashApiToken,
  hasPermission,
  isConnectionOpeningRoute,
  isJsonContentType,
  isOriginAllowed,
  loadAuthConfig,
  publicErrorMessage,
  requiredPermission,
} from './security.js';

const OPERATOR_TOKEN = 'synthetic-operator-token';
const VIEWER_TOKEN = 'synthetic-viewer-token';

function tokenEnv(): NodeJS.ProcessEnv {
  return {
    DATABRIDGE_API_TOKENS: [
      `ops:operator:${hashApiToken(OPERATOR_TOKEN)}`,
      `audit-team:viewer+approver:${hashApiToken(VIEWER_TOKEN)}`,
    ].join(','),
  };
}

test('token configuration parses roles and rejects malformed entries', () => {
  const config = loadAuthConfig(tokenEnv());
  assert.equal(config.mode, 'tokens');
  assert.equal(loadAuthConfig({}).mode, 'unconfigured');
  assert.equal(loadAuthConfig({DATABRIDGE_AUTH_DISABLED: 'true'}).mode, 'disabled');
  assert.throws(() => loadAuthConfig({DATABRIDGE_API_TOKENS: 'ops:superuser:' + 'a'.repeat(64)}), /invalid role/);
  assert.throws(() => loadAuthConfig({DATABRIDGE_API_TOKENS: 'ops:operator:not-a-hash'}), /SHA-256/);
  assert.throws(() => loadAuthConfig({DATABRIDGE_API_TOKENS: 'ops-only'}), /format/);
});

test('bearer authentication resolves principals and permissions', () => {
  const config = loadAuthConfig(tokenEnv());
  const operator = authenticateRequest({authorization: `Bearer ${OPERATOR_TOKEN}`}, config);
  assert.equal(operator.ok, true);
  if (operator.ok) {
    assert.equal(operator.principal.name, 'ops');
    assert.equal(hasPermission(operator.principal, 'jobs:run'), true);
    assert.equal(hasPermission(operator.principal, 'approvals:grant'), false);
    assert.equal(hasPermission(operator.principal, 'audit:export'), false);
  }
  const combined = authenticateRequest({authorization: `bearer ${VIEWER_TOKEN}`}, config);
  assert.equal(combined.ok && hasPermission(combined.principal, 'approvals:grant'), true);
  assert.equal(combined.ok && hasPermission(combined.principal, 'jobs:run'), false);

  const missing = authenticateRequest({}, config);
  assert.deepEqual(missing.ok === false && missing.status, 401);
  const wrong = authenticateRequest({authorization: 'Bearer nope'}, config);
  assert.deepEqual(wrong.ok === false && wrong.status, 401);
  const unconfigured = authenticateRequest({authorization: `Bearer ${OPERATOR_TOKEN}`}, loadAuthConfig({}));
  assert.deepEqual(unconfigured.ok === false && unconfigured.status, 503);
});

test('every API route maps to the intended permission', () => {
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  assert.equal(requiredPermission('GET', '/api/metrics'), 'metrics:read');
  assert.equal(requiredPermission('GET', '/api/audit-export'), 'audit:export');
  assert.equal(requiredPermission('GET', `/api/migration-jobs/${id}/verification`), 'jobs:read');
  assert.equal(requiredPermission('POST', `/api/migration-jobs/${id}/verify`), 'verification:run');
  assert.equal(requiredPermission('POST', `/api/migration-jobs/${id}/approve-verification`), 'approvals:grant');
  assert.equal(requiredPermission('POST', `/api/migration-jobs/${id}/resume`), 'jobs:control');
  assert.equal(requiredPermission('POST', '/api/test-db-connection'), 'discovery');
  assert.equal(requiredPermission('POST', '/api/mapped-transfer'), 'jobs:run');
  assert.equal(requiredPermission('GET', '/api/unknown'), null);
  assert.equal(isConnectionOpeningRoute('POST', `/api/migration-jobs/${id}/resume`), true);
  assert.equal(isConnectionOpeningRoute('POST', `/api/migration-jobs/${id}/verify`), true);
  assert.equal(isConnectionOpeningRoute('POST', `/api/migration-jobs/${id}/pause`), false);
  assert.equal(isConnectionOpeningRoute('GET', '/api/migration-jobs'), false);
});

test('origin gate allows same-origin and configured origins only', () => {
  assert.equal(isOriginAllowed({host: '127.0.0.1:3001'}, []), true);
  assert.equal(isOriginAllowed({host: '127.0.0.1:3001', origin: 'http://127.0.0.1:3001'}, []), true);
  assert.equal(isOriginAllowed({host: '127.0.0.1:3001', origin: 'https://evil.invalid'}, []), false);
  assert.equal(isOriginAllowed({host: 'api.internal', origin: 'https://ui.internal'}, ['https://ui.internal']), true);
  assert.equal(isOriginAllowed({host: 'api.internal', origin: 'null'}, []), false);
  assert.equal(isJsonContentType({'content-type': 'application/json; charset=utf-8'}), true);
  assert.equal(isJsonContentType({'content-type': 'text/plain'}), false);
});

test('rate limiter and error sanitizer behave predictably', () => {
  const now = 1_000_000;
  assert.equal(consumeRateLimit('k', 2, now), 0);
  assert.equal(consumeRateLimit('k', 2, now + 1), 0);
  assert.ok(consumeRateLimit('k', 2, now + 2) > 0);
  assert.equal(consumeRateLimit('k', 2, now + 60_000), 0);

  assert.match(publicErrorMessage(Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:3306'), {code: 'ECONNREFUSED'})), /Could not reach/);
  assert.doesNotMatch(publicErrorMessage(Object.assign(new Error('connect ETIMEDOUT 10.0.0.5:22'), {code: 'ETIMEDOUT'})), /10\.0\.0\.5/);
  assert.equal(publicErrorMessage(new Error('Unknown database')), 'Unknown database');
});
