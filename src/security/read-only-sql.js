'use strict';

const MAX_SQL_LENGTH = 16 * 1024;

// SQLite PRAGMA is not inherently read-only: forms such as
// `PRAGMA user_version = 1` mutate database state. Keep this list deliberately
// small and limited to schema/runtime inspection used by Chimera's DB viewer.
const ARGUMENT_PRAGMAS = new Set([
  'foreign_key_list',
  'index_info',
  'index_list',
  'index_xinfo',
  'table_info',
  'table_xinfo',
]);

const SCALAR_PRAGMAS = new Set([
  'compile_options',
  'database_list',
  'encoding',
  'foreign_keys',
  'function_list',
  'module_list',
  'pragma_list',
]);

const FORBIDDEN_TOKENS = /\b(?:alter|analyze|attach|create|delete|detach|drop|insert|load_extension|reindex|replace|update|vacuum|writefile)\b/i;

function maskSql(sql) {
  let masked = '';
  let state = 'normal';

  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index];
    const next = sql[index + 1];

    if (state === 'line-comment') {
      if (char === '\n' || char === '\r') { state = 'normal'; masked += char; }
      else masked += ' ';
      continue;
    }
    if (state === 'block-comment') {
      if (char === '*' && next === '/') { masked += '  '; index += 1; state = 'normal'; }
      else masked += ' ';
      continue;
    }
    if (state === 'single-quote') {
      if (char === "'" && next === "'") { masked += '  '; index += 1; }
      else if (char === "'") { masked += ' '; state = 'normal'; }
      else masked += ' ';
      continue;
    }
    if (state === 'double-quote') {
      if (char === '"' && next === '"') { masked += '  '; index += 1; }
      else if (char === '"') { masked += ' '; state = 'normal'; }
      else masked += ' ';
      continue;
    }
    if (state === 'backtick') {
      if (char === '`') { masked += ' '; state = 'normal'; }
      else masked += ' ';
      continue;
    }
    if (state === 'bracket') {
      if (char === ']') { masked += ' '; state = 'normal'; }
      else masked += ' ';
      continue;
    }

    if (char === '-' && next === '-') { masked += '  '; index += 1; state = 'line-comment'; continue; }
    if (char === '/' && next === '*') { masked += '  '; index += 1; state = 'block-comment'; continue; }
    if (char === "'") { masked += ' '; state = 'single-quote'; continue; }
    if (char === '"') { masked += ' '; state = 'double-quote'; continue; }
    if (char === '`') { masked += ' '; state = 'backtick'; continue; }
    if (char === '[') { masked += ' '; state = 'bracket'; continue; }
    masked += char;
  }

  if (!['normal', 'line-comment'].includes(state)) throw new Error('De SQL-query bevat een onafgesloten quote of commentaarblok.');
  return masked;
}

function normalizeSingleStatement(sql) {
  if (typeof sql !== 'string') throw new Error('Een SQL-query als tekst is vereist.');
  const value = sql.trim();
  if (!value) throw new Error('Een SQL-query is vereist.');
  if (Buffer.byteLength(value, 'utf8') > MAX_SQL_LENGTH) throw new Error('De SQL-query is te lang.');

  const masked = maskSql(value).trim();
  const semicolons = [];
  for (let index = 0; index < masked.length; index += 1) if (masked[index] === ';') semicolons.push(index);
  if (semicolons.length > 1 || (semicolons.length === 1 && masked.slice(semicolons[0] + 1).trim())) {
    throw new Error('Slechts één SQL-statement is toegestaan.');
  }
  return { value: value.replace(/;\s*$/, '').trim(), masked: masked.replace(/;\s*$/, '').trim() };
}

function assertReadOnlySql(sql) {
  const { value, masked } = normalizeSingleStatement(sql);
  const firstKeyword = masked.match(/^([a-z]+)/i)?.[1]?.toLowerCase();

  if (firstKeyword === 'pragma') {
    // Quoted identifiers are intentionally rejected. They are unnecessary for
    // Chimera's fixed table names and make assignment detection ambiguous.
    const match = masked.match(/^pragma\s+(?:(?:main|temp)\.)?([a-z_][a-z0-9_]*)(?:\s*\(\s*([a-z_][a-z0-9_]*)\s*\))?\s*$/i);
    if (!match) throw new Error('Alleen expliciet toegestane read-only PRAGMA-query’s zijn toegestaan.');
    const name = match[1].toLowerCase();
    const argument = match[2];
    if (argument ? !ARGUMENT_PRAGMAS.has(name) : !SCALAR_PRAGMAS.has(name)) {
      throw new Error(`PRAGMA ${name} is niet beschikbaar in read-only modus.`);
    }
    return value;
  }

  if (firstKeyword !== 'select' && firstKeyword !== 'with') {
    throw new Error('Alleen één read-only SELECT, WITH of toegestane PRAGMA is toegestaan.');
  }
  if (FORBIDDEN_TOKENS.test(masked) || /\bpragma\b/i.test(masked)) {
    throw new Error('De SQL-query bevat een bewerking die niet read-only is.');
  }
  return value;
}

module.exports = {
  ARGUMENT_PRAGMAS,
  MAX_SQL_LENGTH,
  SCALAR_PRAGMAS,
  assertReadOnlySql,
  maskSql,
};
