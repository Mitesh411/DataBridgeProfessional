import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultPort, quoteIdent} from './database.js';

test('database engine defaults and identifier quoting are dialect-specific', () => {
  assert.equal(defaultPort('mysql'), 3306);
  assert.equal(defaultPort('mariadb'), 3306);
  assert.equal(defaultPort('postgresql'), 5432);
  assert.equal(defaultPort('sqlserver'), 1433);

  assert.equal(quoteIdent({engine: 'mysql', host: 'db', port: 3306, user: 'u', password: 'p', database: 'd'}, 'orders', 'table'), '`orders`');
  assert.equal(quoteIdent({engine: 'postgresql', host: 'db', port: 5432, user: 'u', password: 'p', database: 'd'}, 'orders', 'table'), '"orders"');
  assert.equal(quoteIdent({engine: 'sqlserver', host: 'db', port: 1433, user: 'u', password: 'p', database: 'd'}, 'orders', 'table'), '[orders]');
});
