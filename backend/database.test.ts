import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  DatabaseTargetNotAllowedError,
  assertDatabaseTargetAllowed,
  defaultPort,
  getDatabaseTlsMode,
  mysqlTlsOptions,
  parseAllowedDatabaseHosts,
  postgresTlsOptions,
  quoteIdent,
  sqlServerTlsOptions,
} from './database.js';

test('database engine defaults and identifier quoting are dialect-specific', () => {
  assert.equal(defaultPort('mysql'), 3306);
  assert.equal(defaultPort('mariadb'), 3306);
  assert.equal(defaultPort('postgresql'), 5432);
  assert.equal(defaultPort('sqlserver'), 1433);

  assert.equal(quoteIdent({engine: 'mysql', host: 'db', port: 3306, user: 'u', password: 'p', database: 'd'}, 'orders', 'table'), '`orders`');
  assert.equal(quoteIdent({engine: 'postgresql', host: 'db', port: 5432, user: 'u', password: 'p', database: 'd'}, 'orders', 'table'), '"orders"');
  assert.equal(quoteIdent({engine: 'sqlserver', host: 'db', port: 1433, user: 'u', password: 'p', database: 'd'}, 'orders', 'table'), '[orders]');
});

test('database TLS defaults to verified encryption for every engine', () => {
  assert.equal(getDatabaseTlsMode({}), 'verify');
  assert.deepEqual(mysqlTlsOptions({}), {ssl: {rejectUnauthorized: true}});
  assert.deepEqual(postgresTlsOptions({}), {rejectUnauthorized: true});
  assert.deepEqual(sqlServerTlsOptions({}), {encrypt: true, trustServerCertificate: false});

  assert.deepEqual(mysqlTlsOptions({DATABRIDGE_DB_TLS: 'encrypt-only'}), {ssl: {rejectUnauthorized: false}});
  assert.deepEqual(sqlServerTlsOptions({DATABRIDGE_DB_TLS: 'encrypt-only'}), {encrypt: true, trustServerCertificate: true});
  assert.deepEqual(mysqlTlsOptions({DATABRIDGE_DB_TLS: 'disabled'}), {});
  assert.equal(postgresTlsOptions({DATABRIDGE_DB_TLS: 'disabled'}), false);
  assert.throws(() => getDatabaseTlsMode({DATABRIDGE_DB_TLS: 'sometimes'}), /DATABRIDGE_DB_TLS/);
});

test('database target allow-list defaults to loopback and supports hosts, wildcards, IPs, and CIDRs', async () => {
  await assertDatabaseTargetAllowed({host: '127.0.0.1'}, {});
  await assertDatabaseTargetAllowed({host: 'localhost'}, {});
  await assertDatabaseTargetAllowed({host: '[::1]'}, {});
  await assert.rejects(assertDatabaseTargetAllowed({host: '10.0.0.8'}, {}), DatabaseTargetNotAllowedError);
  await assert.rejects(assertDatabaseTargetAllowed({host: '169.254.169.254'}, {}), DatabaseTargetNotAllowedError);

  const env = {DATABRIDGE_ALLOWED_DB_HOSTS: 'db.internal, *.corp.example, 10.20.0.0/16, 192.0.2.10'};
  await assertDatabaseTargetAllowed({host: 'DB.internal'}, env);
  await assertDatabaseTargetAllowed({host: 'mysql.eu.corp.example'}, env);
  await assertDatabaseTargetAllowed({host: '10.20.4.7'}, env);
  await assertDatabaseTargetAllowed({host: '192.0.2.10'}, env);
  await assert.rejects(assertDatabaseTargetAllowed({host: '10.21.0.1'}, env), DatabaseTargetNotAllowedError);
  await assert.rejects(assertDatabaseTargetAllowed({host: '127.0.0.1'}, env), DatabaseTargetNotAllowedError);
  // .invalid never resolves (RFC 2606), so an unlisted hostname is denied without network access.
  await assert.rejects(assertDatabaseTargetAllowed({host: 'unlisted.invalid'}, env), DatabaseTargetNotAllowedError);

  await assertDatabaseTargetAllowed({host: '10.99.0.1'}, {DATABRIDGE_ALLOWED_DB_HOSTS: '*'});
  assert.throws(() => parseAllowedDatabaseHosts('10.0.0.0/99'), /CIDR/);
  assert.throws(() => parseAllowedDatabaseHosts('bad host!'), /invalid entry/);
});
