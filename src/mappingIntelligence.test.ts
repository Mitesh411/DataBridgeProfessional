import assert from 'node:assert/strict';
import {test} from 'node:test';
import {diffSchemas, mappingLearningScope, suggestMappings} from './mappingIntelligence';
import type {MysqlColumnSchema, MysqlForeignKeyRow} from './types';

function column(
  columnName: string,
  dataType: string,
  columnType = dataType,
  overrides: Partial<MysqlColumnSchema> = {},
): MysqlColumnSchema {
  return {
    ordinal: 1,
    columnName,
    dataType,
    columnType,
    isNullable: 'YES',
    columnKey: '',
    columnDefault: null,
    extra: '',
    columnComment: '',
    ...overrides,
  };
}

test('schema diff identifies added, removed, and changed columns', () => {
  const source = [
    column('id', 'int', 'int', {columnKey: 'PRI'}),
    column('full_name', 'varchar', 'varchar(100)', {columnComment: 'customer name'}),
  ];
  const target = [
    column('id', 'bigint', 'bigint', {columnKey: 'PRI'}),
    column('email_address', 'varchar', 'varchar(255)'),
  ];
  const diff = diffSchemas(source, target);

  assert.deepEqual(
    diff.map((item) => item.status),
    ['changed', 'removed', 'added'],
  );
  assert.ok(diff.some((item) => item.status === 'changed' && item.changes.some((change) => change.includes('Type'))));
});

test('mapping suggestions are deterministic and include evidence and confidence', () => {
  const source = [
    column('id', 'int', 'int', {columnKey: 'PRI'}),
    column('email', 'varchar', 'varchar(255)', {columnComment: 'customer email'}),
  ];
  const target = [
    column('user_id', 'int', 'int', {columnKey: 'PRI'}),
    column('email', 'varchar', 'varchar(255)', {columnComment: 'customer email'}),
  ];
  const foreignKeys: MysqlForeignKeyRow[] = [{
    columnName: 'user_id',
    referencedTable: 'users',
    referencedColumn: 'id',
  }];

  const suggestions = suggestMappings(source, target, foreignKeys);
  assert.ok(suggestions.length >= 1);
  assert.equal(suggestions.find((item) => item.targetColumn === 'email')?.sourceColumn, 'email');
  assert.ok(suggestions.every((item) => item.confidence >= 55));
  assert.ok(suggestions.every((item) => item.explanation.length > 0));
});

test('mapping suggestions surface binary and family conversion risk', () => {
  const source = [column('payload', 'binary', 'binary(16)')];
  const target = [column('payload', 'varchar', 'varchar(100)')];
  const suggestion = suggestMappings(source, target)[0];
  assert.equal(suggestion?.conversionRisk, 'blocking');
});

test('mapping learning scopes separate hosts, databases, engines, and table pairs', () => {
  const target = {engine: 'mysql', host: 'target.internal', database: 'target_a', table: 'users'};
  const first = mappingLearningScope({engine: 'mysql', host: 'db1.internal', database: 'source_a', table: 'users'}, target);
  const otherDatabase = mappingLearningScope({engine: 'mysql', host: 'db1.internal', database: 'source_b', table: 'users'}, target);
  const otherHost = mappingLearningScope({engine: 'mysql', host: 'db2.internal', database: 'source_a', table: 'users'}, target);
  const otherEngine = mappingLearningScope({engine: 'mariadb', host: 'db1.internal', database: 'source_a', table: 'users'}, target);
  assert.equal(new Set([first, otherDatabase, otherHost, otherEngine]).size, 4);
  assert.equal(first, mappingLearningScope({engine: 'mysql', host: 'DB1.internal ', database: 'source_a', table: 'users'}, target));
  assert.match(first, /^databridge-mapping-v2\|/);
});
