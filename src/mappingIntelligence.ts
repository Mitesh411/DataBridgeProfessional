import type {MysqlColumnSchema, MysqlForeignKeyRow} from './types';

export type SchemaDiffItem = {
  status: 'added' | 'removed' | 'changed';
  columnName: string;
  source?: MysqlColumnSchema;
  target?: MysqlColumnSchema;
  changes: string[];
};

export type MappingSuggestion = {
  targetColumn: string;
  sourceColumn: string;
  confidence: number;
  explanation: string[];
  conversionRisk: 'none' | 'review' | 'blocking';
};

export type ApprovedMapping = {
  targetColumn: string;
  sourceColumn: string;
  acceptedAt: string;
};

export type MappingScopeEndpoint = {
  engine: string;
  host: string;
  database: string;
  table: string;
};

/**
 * Learned mappings are keyed by the exact source and target server, database, and table,
 * so two servers that share database or table names never share learned decisions.
 */
export function mappingLearningScope(source: MappingScopeEndpoint, target: MappingScopeEndpoint): string {
  const part = (endpoint: MappingScopeEndpoint) => [
    endpoint.engine,
    endpoint.host.trim().toLowerCase(),
    endpoint.database,
    endpoint.table,
  ].map((value) => encodeURIComponent(value)).join(':');
  return ['databridge-mapping-v2', part(source), part(target)].join('|');
}

export function loadApprovedMappings(scope: string): ApprovedMapping[] {
  if (typeof window === 'undefined') return [];
  try {
    const value = JSON.parse(window.localStorage.getItem(scope) ?? '[]') as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is ApprovedMapping =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as ApprovedMapping).targetColumn === 'string' &&
      typeof (item as ApprovedMapping).sourceColumn === 'string',
    );
  } catch {
    return [];
  }
}

export function saveApprovedMapping(scope: string, suggestion: MappingSuggestion): void {
  if (typeof window === 'undefined') return;
  const approved = loadApprovedMappings(scope).filter(
    (item) => item.targetColumn !== suggestion.targetColumn,
  );
  approved.push({
    targetColumn: suggestion.targetColumn,
    sourceColumn: suggestion.sourceColumn,
    acceptedAt: new Date().toISOString(),
  });
  window.localStorage.setItem(scope, JSON.stringify(approved));
}

function normalizedName(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({length: b.length + 1}, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min(
        current[j],
        previous[j] + 1,
        current[j - 1] + 1,
      );
    }
    previous = current;
  }
  return previous[b.length];
}

function nameSimilarity(sourceName: string, targetName: string): number {
  const source = normalizedName(sourceName);
  const target = normalizedName(targetName);
  if (!source || !target) return 0;
  if (source === target) return 100;
  const distance = levenshtein(source, target);
  const longest = Math.max(source.length, target.length);
  return Math.max(0, Math.round((1 - distance / longest) * 100));
}

function typeFamily(type: string): string {
  const normalized = type.toLowerCase().split('(')[0].trim();
  if (['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint', 'decimal', 'numeric', 'float', 'double', 'real', 'serial', 'bigserial'].includes(normalized)) return 'number';
  if (['char', 'varchar', 'nvarchar', 'tinytext', 'text', 'mediumtext', 'longtext', 'enum', 'set'].includes(normalized)) return 'text';
  if (['date', 'datetime', 'timestamp', 'datetime2', 'smalldatetime', 'time'].includes(normalized)) return 'time';
  if (['binary', 'varbinary', 'tinyblob', 'blob', 'mediumblob', 'longblob', 'bytea', 'image'].includes(normalized)) return 'binary';
  return normalized;
}

function commentSimilarity(source: MysqlColumnSchema, target: MysqlColumnSchema): number {
  const sourceWords = new Set(source.columnComment.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const targetWords = new Set(target.columnComment.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  if (!sourceWords.size || !targetWords.size) return 0;
  let overlap = 0;
  for (const word of sourceWords) if (targetWords.has(word)) overlap += 1;
  return overlap >= 2 ? Math.min(80, 50 + overlap * 10) : 0;
}

export function diffSchemas(sourceColumns: MysqlColumnSchema[], targetColumns: MysqlColumnSchema[]): SchemaDiffItem[] {
  const sourceByName = new Map(sourceColumns.map((column) => [column.columnName.toLowerCase(), column]));
  const targetByName = new Map(targetColumns.map((column) => [column.columnName.toLowerCase(), column]));
  const diff: SchemaDiffItem[] = [];
  for (const source of sourceColumns) {
    const key = source.columnName.toLowerCase();
    const target = targetByName.get(key);
    if (!target) {
      diff.push({status: 'removed', columnName: source.columnName, source, changes: ['Column exists in source but not target']});
      continue;
    }
    const changes: string[] = [];
    if (source.columnType.toLowerCase() !== target.columnType.toLowerCase()) changes.push(`Type: ${source.columnType} → ${target.columnType}`);
    if (source.isNullable !== target.isNullable) changes.push(`Nullability: ${source.isNullable} → ${target.isNullable}`);
    if (source.columnDefault !== target.columnDefault) changes.push(`Default: ${source.columnDefault ?? 'NULL'} → ${target.columnDefault ?? 'NULL'}`);
    if (changes.length) diff.push({status: 'changed', columnName: target.columnName, source, target, changes});
  }
  for (const target of targetColumns) {
    if (!sourceByName.has(target.columnName.toLowerCase())) {
      diff.push({status: 'added', columnName: target.columnName, target, changes: ['Column exists in target but not source']});
    }
  }
  return diff;
}

export function suggestMappings(
  sourceColumns: MysqlColumnSchema[],
  targetColumns: MysqlColumnSchema[],
  targetForeignKeys: MysqlForeignKeyRow[] = [],
  approvedMappings: ApprovedMapping[] = [],
): MappingSuggestion[] {
  const used = new Set<string>();
  const suggestions: MappingSuggestion[] = [];

  for (const target of targetColumns) {
    const approved = approvedMappings.find(
      (mapping) => mapping.targetColumn.toLowerCase() === target.columnName.toLowerCase(),
    );
    if (approved) {
      const source = sourceColumns.find(
        (column) => column.columnName.toLowerCase() === approved.sourceColumn.toLowerCase(),
      );
      if (source && !used.has(source.columnName)) {
        const sourceFamily = typeFamily(source.dataType);
        const targetFamily = typeFamily(target.dataType);
        const exactType = source.dataType.toLowerCase() === target.dataType.toLowerCase();
        const binaryMismatch = (sourceFamily === 'binary') !== (targetFamily === 'binary');
        used.add(source.columnName);
        suggestions.push({
          targetColumn: target.columnName,
          sourceColumn: source.columnName,
          confidence: 100,
          explanation: ['Previously approved for this exact source/target table scope'],
          conversionRisk: binaryMismatch ? 'blocking' : exactType ? 'none' : 'review',
        });
        continue;
      }
    }
    let best: MysqlColumnSchema | null = null;
    let bestScore = 0;
    let evidence: string[] = [];

    for (const source of sourceColumns) {
      if (used.has(source.columnName)) continue;
      const scoreParts: Array<[number, string]> = [];
      const nameScore = nameSimilarity(source.columnName, target.columnName);
      if (normalizedName(source.columnName) === normalizedName(target.columnName)) {
        scoreParts.push([55, 'Exact normalized column name']);
      } else if (nameScore >= 80) {
        scoreParts.push([Math.round(nameScore * 0.45), `Column names are similar (${nameScore}% text similarity)`]);
      }

      if (source.columnKey.includes('PRI') && target.columnKey.includes('PRI')) {
        scoreParts.push([25, 'Both columns are primary keys']);
      } else if (source.columnKey && target.columnKey) {
        scoreParts.push([15, 'Both columns participate in source/target keys']);
      }

      if (source.dataType.toLowerCase() === target.dataType.toLowerCase()) {
        scoreParts.push([15, `Same data type: ${source.dataType}`]);
      } else if (typeFamily(source.dataType) === typeFamily(target.dataType)) {
        scoreParts.push([8, `Compatible type family: ${source.dataType} → ${target.dataType}`]);
      }

      const commentScore = commentSimilarity(source, target);
      if (commentScore > 0) scoreParts.push([12, 'Matching terminology appears in column comments']);

      const fk = targetForeignKeys.find((item) => item.columnName.toLowerCase() === target.columnName.toLowerCase());
      if (fk && normalizedName(source.columnName) === normalizedName(fk.referencedColumn)) {
        scoreParts.push([30, `Foreign key points to ${fk.referencedTable}.${fk.referencedColumn}`]);
      }

      const score = Math.min(100, scoreParts.reduce((sum, [points]) => sum + points, 0));
      if (score > bestScore) {
        bestScore = score;
        best = source;
        evidence = scoreParts.map(([, reason]) => reason);
      }
    }

    if (best && bestScore >= 55) {
      used.add(best.columnName);
      const sourceFamily = typeFamily(best.dataType);
      const targetFamily = typeFamily(target.dataType);
      const exactType = best.dataType.toLowerCase() === target.dataType.toLowerCase();
      const binaryMismatch = (sourceFamily === 'binary') !== (targetFamily === 'binary');
      const conversionRisk = binaryMismatch
        ? 'blocking'
        : exactType
          ? 'none'
          : sourceFamily === targetFamily
            ? 'review'
            : 'blocking';
      suggestions.push({
        targetColumn: target.columnName,
        sourceColumn: best.columnName,
        confidence: bestScore,
        explanation: evidence,
        conversionRisk,
      });
    }
  }
  return suggestions;
}
