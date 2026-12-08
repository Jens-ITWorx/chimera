'use strict';

const crypto = require('node:crypto');

const DIFF_STATES = Object.freeze(['both', 'psn_only', 'local_only', 'metadata_mismatch', 'unmappable', 'unknown']);

function codedError(code, message) { return Object.assign(new Error(message), { code }); }
function text(value, label, max, required = false, pattern = null) {
  const result = String(value ?? '').trim();
  if ((required && !result) || result.length > max || /[\u0000-\u001f]/.test(result) || (result && pattern && !pattern.test(result))) throw codedError('TROPHY_MAPPING_SCHEMA', `${label} is invalid.`);
  return result;
}
function rows(db, sql, params = {}) {
  const statement = db.prepare(sql);
  try { statement.bind(params); const output = []; while (statement.step()) output.push(statement.getAsObject()); return output; }
  finally { statement.free(); }
}
function hash(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

function createSqliteTrophyMappingRepository({ db, now = Date.now, idFactory = crypto.randomUUID } = {}) {
  if (!db?.run || !db?.prepare) throw new TypeError('A SQLite-compatible database is required.');
  const hydrate = row => row ? {
    id: row.id,
    psnAccountId: row.psn_account_id,
    localProfileId: row.local_profile_id,
    createdAt: row.created_at,
    revokedAt: row.revoked_at || null,
    revision: row.revision,
    mappingHash: row.mapping_hash,
    provenance: JSON.parse(row.provenance_json),
    revocationReason: row.revocation_reason || '',
    active: row.revoked_at == null,
  } : null;
  return Object.freeze({
    create(input = {}) {
      const psnAccountId = text(input.psnAccountId, 'psnAccountId', 64, true, /^[A-Za-z0-9._-]{4,64}$/);
      const localProfileId = text(input.localProfileId, 'localProfileId', 64, true, /^[A-Za-z0-9._-]+$/);
      const reason = text(input.reason, 'mapping reason', 500, true);
      if (input.selectedByUser !== true || input.confirmation !== 'MAP TROPHY ACCOUNT') throw codedError('TROPHY_MAPPING_CONFIRMATION', 'Explicit account mapping confirmation is required.');
      const createdAt = Number(now());
      if (!Number.isSafeInteger(createdAt) || createdAt <= 0) throw codedError('TROPHY_MAPPING_SCHEMA', 'Mapping time is invalid.');
      const provenance = { selectedByUser: true, source: text(input.source || 'user-selection', 'mapping source', 64, true), reason };
      const mappingHash = hash({ psnAccountId, localProfileId, createdAt, provenance });
      const id = text(idFactory(), 'mapping id', 80, true, /^[A-Za-z0-9._-]+$/);
      try {
        db.run(`INSERT INTO trophy_account_mappings
          (id, psn_account_id, local_profile_id, created_at, revision, mapping_hash, provenance_json)
          VALUES (@id, @psn, @local, @created, 1, @hash, @provenance)`, {
          '@id': id, '@psn': psnAccountId, '@local': localProfileId, '@created': createdAt, '@hash': mappingHash, '@provenance': JSON.stringify(provenance),
        });
      } catch (error) {
        if (/UNIQUE/i.test(String(error.message))) throw codedError('TROPHY_MAPPING_AMBIGUOUS', 'An active mapping already uses this PSN account or local profile.');
        throw error;
      }
      return hydrate(rows(db, 'SELECT * FROM trophy_account_mappings WHERE id = @id', { '@id': id })[0]);
    },
    get(id) { return hydrate(rows(db, 'SELECT * FROM trophy_account_mappings WHERE id = @id LIMIT 1', { '@id': String(id || '') })[0]); },
    list() { return rows(db, 'SELECT * FROM trophy_account_mappings ORDER BY created_at, id').map(hydrate); },
    revoke(id, input = {}) {
      const current = hydrate(rows(db, 'SELECT * FROM trophy_account_mappings WHERE id = @id LIMIT 1', { '@id': String(id || '') })[0]);
      if (!current) throw codedError('TROPHY_MAPPING_NOT_FOUND', 'Trophy account mapping was not found.');
      if (!current.active) return current;
      if (input.confirmation !== 'REVOKE TROPHY MAPPING') throw codedError('TROPHY_MAPPING_CONFIRMATION', 'Exact revocation confirmation is required.');
      const reason = text(input.reason, 'revocation reason', 500, true);
      const revokedAt = Number(now());
      db.run(`UPDATE trophy_account_mappings SET revoked_at = @revoked, revision = revision + 1, revocation_reason = @reason WHERE id = @id AND revoked_at IS NULL`,
        { '@revoked': revokedAt, '@reason': reason, '@id': current.id });
      return hydrate(rows(db, 'SELECT * FROM trophy_account_mappings WHERE id = @id', { '@id': current.id })[0]);
    },
    stateHash() {
      const state = rows(db, 'SELECT id, psn_account_id, local_profile_id, created_at, revoked_at, revision, mapping_hash FROM trophy_account_mappings ORDER BY id');
      return hash(state);
    },
  });
}

function requireSnapshotRecord(record, kind) {
  if (!record || record.immutable !== true || !/^[a-f0-9]{64}$/.test(String(record.canonicalSha256 || '')) || !record.snapshot) throw codedError('TROPHY_DIFF_SNAPSHOT', `${kind} snapshot is not immutable evidence.`);
  return record;
}
function titleKey(title) { return `${String(title.npCommunicationId || '').toUpperCase()}:${String(title.platform || '').toUpperCase()}:${String(title.service || '').toLowerCase()}`; }
function trophyKey(trophy) { return `${String(trophy.groupId || '')}:${Number(trophy.trophyId)}`; }

function indexUnique(items, keyOf, label) {
  const index = new Map();
  for (const item of items || []) {
    const key = keyOf(item);
    if (!key || index.has(key)) throw codedError('TROPHY_DIFF_AMBIGUOUS', `${label} contains an ambiguous exact ID.`);
    index.set(key, item);
  }
  return index;
}

function exactMapping(mapping, psn, local) {
  if (!mapping) return { exact: false, reason: 'mapping_missing' };
  if (!mapping.active) return { exact: false, reason: 'mapping_revoked' };
  if (mapping.psnAccountId !== psn.snapshot.account.accountId) return { exact: false, reason: 'psn_account_mismatch' };
  if (mapping.localProfileId !== local.snapshot.profile.profileId) return { exact: false, reason: 'local_profile_mismatch' };
  return { exact: true, reason: '' };
}

function matchingState(psnTrophy, localTrophy, complete) {
  if (!psnTrophy && !localTrophy) return 'unmappable';
  if (!psnTrophy) return localTrophy.earned ? 'local_only' : 'unmappable';
  if (!localTrophy) return complete ? 'unmappable' : 'unknown';
  if (psnTrophy.earned && !localTrophy.earned) return complete ? 'psn_only' : 'unknown';
  if (!psnTrophy.earned && localTrophy.earned) return 'local_only';
  const hashMismatch = psnTrophy.definitionHash && localTrophy.definitionHash && psnTrophy.definitionHash !== localTrophy.definitionHash;
  const timeMismatch = psnTrophy.earned && localTrophy.earned && psnTrophy.earnedDateTime && localTrophy.earnedDateTime && psnTrophy.earnedDateTime !== localTrophy.earnedDateTime;
  if (hashMismatch || timeMismatch) return 'metadata_mismatch';
  return 'both';
}

function createTrophyDiffService({ mappingRepository }) {
  if (!mappingRepository?.get || !mappingRepository?.stateHash) throw new TypeError('A trophy mapping repository is required.');
  return Object.freeze({
    compare({ psnSnapshot, localSnapshot, mappingId } = {}) {
      const psn = requireSnapshotRecord(psnSnapshot, 'PSN');
      const local = requireSnapshotRecord(localSnapshot, 'local');
      const mapping = mappingRepository.get(mappingId);
      const mappingResult = exactMapping(mapping, psn, local);
      const complete = local.snapshot.coverage?.status === 'complete' && local.snapshot.coverage?.canConcludeAbsence === true;
      const psnTitles = indexUnique(psn.snapshot.titles, titleKey, 'PSN titles');
      const localTitles = indexUnique(local.snapshot.titles, titleKey, 'local titles');
      const titleKeys = [...new Set([...psnTitles.keys(), ...localTitles.keys()])].sort();
      const items = [];
      for (const key of titleKeys) {
        const psnTitle = psnTitles.get(key);
        const localTitle = localTitles.get(key);
        const titleExact = Boolean(psnTitle && localTitle);
        const psnTrophies = indexUnique(psnTitle?.trophies || [], trophyKey, 'PSN trophies');
        const localTrophies = indexUnique(localTitle?.trophies || [], trophyKey, 'local trophies');
        const trophyKeys = [...new Set([...psnTrophies.keys(), ...localTrophies.keys()])].sort();
        for (const id of trophyKeys) {
          const source = psnTrophies.get(id) || null;
          const observed = localTrophies.get(id) || null;
          let state;
          if (!mappingResult.exact || !titleExact) state = !complete && !localTitle ? 'unknown' : 'unmappable';
          else state = matchingState(source, observed, complete);
          items.push({
            state,
            titleKey: key,
            npCommunicationId: psnTitle?.npCommunicationId || localTitle?.npCommunicationId || '',
            platform: psnTitle?.platform || localTitle?.platform || '',
            service: psnTitle?.service || localTitle?.service || '',
            groupId: source?.groupId || observed?.groupId || '',
            trophyId: Number(source?.trophyId ?? observed?.trophyId),
            sourceEarned: source?.earned === true,
            localEarned: observed?.earned === true,
            sourceEarnedDateTime: source?.earnedDateTime || null,
            localEarnedDateTime: observed?.earnedDateTime || null,
            exactAccountMapping: mappingResult.exact,
            exactTitleMapping: titleExact,
            exactTrophyMapping: Boolean(source && observed),
            diagnosticName: source?.name || '',
          });
        }
      }
      const counts = Object.fromEntries(DIFF_STATES.map(state => [state, items.filter(item => item.state === state).length]));
      return {
        psnSnapshotId: psn.id,
        localSnapshotId: local.id,
        mappingId: mapping?.id || null,
        mappingRevision: mapping?.revision || null,
        mappingExact: mappingResult.exact,
        mappingReason: mappingResult.reason,
        mappingStateHash: mappingRepository.stateHash(),
        contextHash: hash({ psn: psn.canonicalSha256, local: local.canonicalSha256, mapping: mappingRepository.stateHash() }),
        localCoverage: local.snapshot.coverage,
        items,
        counts,
        readOnly: true,
      };
    },
  });
}

module.exports = { DIFF_STATES, createSqliteTrophyMappingRepository, createTrophyDiffService };