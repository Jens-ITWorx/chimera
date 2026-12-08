'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 1024 * 1024;
const MAX_FILES = 1000;
const GRADES = new Set(['platinum', 'gold', 'silver', 'bronze']);

function exact(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function string(value, maximum, required = true) {
  if (typeof value !== 'string' || (required && !value) || value.length > maximum || /[\0\r]/.test(value))
    throw new Error('Trophy definition package text is invalid.');
  return value;
}
function parsePackage(input) {
  const bytes = Buffer.from(typeof input === 'string' ? input : JSON.stringify(input ?? null), 'utf8');
  if (bytes.length < 2 || bytes.length > MAX_BYTES) throw new Error('Trophy definition package size is invalid.');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Trophy definition package JSON is invalid.'); }
  if (!exact(value, ['schema', 'schemaVersion', 'catalogKey', 'revision', 'game', 'trophies']) ||
      value.schema !== 'chimera-trophy-definition' || value.schemaVersion !== 1 ||
      !/^np:[a-f0-9]{32}$/.test(value.catalogKey) || !exact(value.game, ['title', 'description', 'trophyCount']) ||
      !Array.isArray(value.trophies) || value.game.trophyCount !== value.trophies.length ||
      value.trophies.length < 1 || value.trophies.length > 128)
    throw new Error('Trophy definition package shape is invalid.');
  const trophies = value.trophies.map((item, index) => {
    if (!exact(item, ['id', 'grade', 'groupId', 'hidden', 'name', 'description']) || item.id !== index ||
        !GRADES.has(item.grade) || !Number.isSafeInteger(item.groupId) || typeof item.hidden !== 'boolean')
      throw new Error('Trophy definition package row is invalid.');
    return { id: index, grade: item.grade, groupId: item.groupId, hidden: item.hidden,
      name: string(item.name, 127), description: string(item.description, 255, false) };
  });
  return { schema: value.schema, schemaVersion: 1, catalogKey: value.catalogKey,
    revision: string(value.revision, 80), game: { title: string(value.game.title, 127),
      description: string(value.game.description, 255, false), trophyCount: trophies.length }, trophies };
}

function createImportedTrophyDefinitionService({ root }) {
  if (!path.isAbsolute(root)) throw new TypeError('An absolute trophy definition root is required.');
  fs.mkdirSync(root, { recursive: true, mode: 0o750 });
  const read = file => parsePackage(fs.readFileSync(file, 'utf8'));
  const records = () => {
    const files = fs.readdirSync(root, { withFileTypes: true }).filter(item => item.isFile() && /^[a-f0-9]{64}\.json$/.test(item.name));
    if (files.length > MAX_FILES) throw new Error('Imported trophy definition file limit exceeded.');
    const latest = new Map();
    for (const item of files) {
      const file = path.join(root, item.name), stat = fs.statSync(file);
      if (stat.size < 2 || stat.size > MAX_BYTES) throw new Error('Stored trophy definition size is invalid.');
      const value = read(file), digest = item.name.slice(0, -5), previous = latest.get(value.catalogKey);
      if (!previous || stat.mtimeMs > previous.importedAt) latest.set(value.catalogKey, { value, digest, importedAt: stat.mtimeMs });
    }
    return latest;
  };
  const list = () => {
    const games = [...records().values()].map(({ value, digest, importedAt }) => ({ catalogKey: value.catalogKey,
      catalogSha256: digest, game: value.game, trophies: value.trophies, revision: value.revision, importedAt: new Date(importedAt).toISOString() }))
      .sort((a, b) => a.game.title.localeCompare(b.game.title));
    return { available: true, readOnly: true, persisted: true, count: games.length, games };
  };
  return Object.freeze({
    list,
    resolve(input = {}) {
      const catalogKey = String(input.catalogKey || '');
      const record = records().get(catalogKey);
      if (!record) return null;
      return Object.freeze({ immutable: true, catalogKey: record.value.catalogKey, revision: record.value.revision,
        canonicalSha256: record.digest, game: { ...record.value.game, releaseDate: null },
        trophies: record.value.trophies.map(item => ({ ...item, earned: false, earnedDateTime: null, releaseDate: null })) });
    },
    importPackage(input) {
      const value = parsePackage(input), canonical = JSON.stringify(value);
      const digest = crypto.createHash('sha256').update(canonical).digest('hex');
      const target = path.join(root, `${digest}.json`);
      if (!fs.existsSync(target)) {
        const temporary = path.join(root, `.${digest}.${process.pid}.tmp`);
        fs.writeFileSync(temporary, `${canonical}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        fs.renameSync(temporary, target);
      }
      return { imported: true, digest, title: value.game.title, trophyCount: value.game.trophyCount, catalog: list() };
    }
  });
}

module.exports = { MAX_BYTES, createImportedTrophyDefinitionService, parsePackage };
