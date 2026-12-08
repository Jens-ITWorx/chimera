'use strict';

const crypto = require('node:crypto');

const LOCAL_CAPABILITIES = Object.freeze(['profile-identity', 'list-title-sets', 'list-earned-trophies', 'earned-timestamps']);
const CAPABILITY_SET = new Set(LOCAL_CAPABILITIES);
const COVERAGE = new Set(['complete', 'partial', 'inaccessible']);
const LIMITS = Object.freeze({ bytes: 2 * 1024 * 1024, titles: 1000, trophiesPerTitle: 5000, totalTrophies: 25000, scopes: 256 });
const ROOT_KEYS = new Set(['schemaVersion', 'provider', 'profile', 'coverage', 'observedAt', 'titles']);
const PROVIDER_KEYS = new Set(['id', 'version', 'firmware', 'capabilities']);
const PROFILE_KEYS = new Set(['profileId', 'localUserId', 'accountId']);
const COVERAGE_KEYS = new Set(['status', 'completedScopes', 'failedScopes']);
const TITLE_KEYS = new Set(['npCommunicationId', 'titleId', 'platform', 'service', 'trophies']);
const TROPHY_KEYS = new Set(['groupId', 'trophyId', 'earned', 'earnedDateTime', 'definitionHash']);

function codedError(code, message) { return Object.assign(new Error(message), { code }); }
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw codedError('LOCAL_TROPHY_SCHEMA', `${label} must be an object.`);
  return value;
}
function keys(value, allowed, label) { for (const key of Object.keys(value)) if (!allowed.has(key)) throw codedError('LOCAL_TROPHY_SCHEMA', `${label} contains unsupported field ${key}.`); }
function text(value, label, max, required = false, pattern = null) {
  const result = String(value ?? '').trim();
  if ((required && !result) || result.length > max || /[\u0000-\u001f]/.test(result) || (result && pattern && !pattern.test(result))) throw codedError('LOCAL_TROPHY_SCHEMA', `${label} is invalid.`);
  return result;
}
function timestamp(value, label) {
  const raw = text(value, label, 40, true);
  const time = Date.parse(raw);
  if (!Number.isSafeInteger(time) || time <= 0) throw codedError('LOCAL_TROPHY_SCHEMA', `${label} is invalid.`);
  return new Date(time).toISOString();
}
function bytes(payload, maximum) {
  let result;
  try {
    if (Buffer.isBuffer(payload) || payload instanceof Uint8Array) result = Buffer.from(payload);
    else if (typeof payload === 'string') result = Buffer.from(payload, 'utf8');
    else result = Buffer.from(JSON.stringify(payload), 'utf8');
  } catch (_) { throw codedError('LOCAL_TROPHY_SCHEMA', 'Local snapshot is not valid JSON.'); }
  if (!result.length || result.length > maximum) throw codedError('LOCAL_TROPHY_LIMIT', 'Local snapshot byte limit exceeded.');
  return result;
}
function scopeList(value, label, limits) {
  if (!Array.isArray(value) || value.length > limits.scopes) throw codedError('LOCAL_TROPHY_LIMIT', `${label} exceeds its limit.`);
  return [...new Set(value.map(item => text(item, label, 128, true)))].sort();
}

function normalizeTrophy(value, titleIndex, trophyIndex, hasTimestamps) {
  const input = object(value, `titles[${titleIndex}].trophies[${trophyIndex}]`);
  keys(input, TROPHY_KEYS, `titles[${titleIndex}].trophies[${trophyIndex}]`);
  const trophyId = Number(input.trophyId);
  if (!Number.isSafeInteger(trophyId) || trophyId < 0 || trophyId > 99999 || typeof input.earned !== 'boolean') throw codedError('LOCAL_TROPHY_SCHEMA', 'Local trophy identity/state is invalid.');
  let earnedDateTime = null;
  if (input.earned && input.earnedDateTime != null) earnedDateTime = timestamp(input.earnedDateTime, 'earnedDateTime');
  if (input.earned && hasTimestamps && !earnedDateTime) throw codedError('LOCAL_TROPHY_SCHEMA', 'Timestamp-capable providers must include earned timestamps.');
  if (!input.earned && input.earnedDateTime != null) throw codedError('LOCAL_TROPHY_SCHEMA', 'Unearned local trophies cannot have an earned timestamp.');
  return {
    groupId: text(input.groupId, 'groupId', 64, true, /^[A-Za-z0-9._-]+$/),
    trophyId,
    earned: input.earned,
    earnedDateTime,
    definitionHash: text(input.definitionHash, 'definitionHash', 64, false, /^[a-f0-9]{64}$/i).toLowerCase() || null,
  };
}

function normalizeTitle(value, index, limits, hasTimestamps) {
  const input = object(value, `titles[${index}]`);
  keys(input, TITLE_KEYS, `titles[${index}]`);
  const platform = text(input.platform, 'platform', 8, true).toUpperCase();
  const service = text(input.service, 'service', 16, true).toLowerCase();
  if (!['PS4', 'PS5'].includes(platform) || !['trophy', 'trophy2'].includes(service) || (platform === 'PS5' && service !== 'trophy2')) throw codedError('LOCAL_TROPHY_SCHEMA', 'Local title platform/service is invalid.');
  if (!Array.isArray(input.trophies) || input.trophies.length > limits.trophiesPerTitle) throw codedError('LOCAL_TROPHY_LIMIT', 'Per-title local trophy limit exceeded.');
  const trophies = input.trophies.map((item, trophyIndex) => normalizeTrophy(item, index, trophyIndex, hasTimestamps)).sort((a, b) => a.groupId.localeCompare(b.groupId) || a.trophyId - b.trophyId);
  if (new Set(trophies.map(item => `${item.groupId}:${item.trophyId}`)).size !== trophies.length) throw codedError('LOCAL_TROPHY_SCHEMA', 'Local trophy IDs must be unique per group.');
  return {
    npCommunicationId: text(input.npCommunicationId, 'npCommunicationId', 64, true, /^[A-Z0-9._-]+$/i).toUpperCase(),
    titleId: text(input.titleId, 'titleId', 10, false, /^(?:CUSA|PPSA)\d{5}$/i).toUpperCase(),
    platform,
    service,
    trophies,
  };
}

function parseLocalTrophySnapshot(payload, overrides = {}) {
  const limits = Object.freeze({ ...LIMITS, ...overrides });
  const raw = bytes(payload, limits.bytes);
  let input;
  try { input = object(JSON.parse(raw.toString('utf8')), 'local snapshot'); } catch (error) {
    if (error.code) throw error;
    throw codedError('LOCAL_TROPHY_SCHEMA', 'Local snapshot is not valid JSON.');
  }
  keys(input, ROOT_KEYS, 'local snapshot');
  if (input.schemaVersion !== 1) throw codedError('LOCAL_TROPHY_SCHEMA', 'Unsupported local trophy snapshot schema.');
  const providerInput = object(input.provider, 'provider');
  const profileInput = object(input.profile, 'profile');
  const coverageInput = object(input.coverage, 'coverage');
  keys(providerInput, PROVIDER_KEYS, 'provider');
  keys(profileInput, PROFILE_KEYS, 'profile');
  keys(coverageInput, COVERAGE_KEYS, 'coverage');
  if (!Array.isArray(providerInput.capabilities) || providerInput.capabilities.length > LOCAL_CAPABILITIES.length) throw codedError('LOCAL_TROPHY_SCHEMA', 'Provider capabilities are invalid.');
  const capabilities = [...new Set(providerInput.capabilities.map(item => text(item, 'capability', 64, true)))].sort();
  if (capabilities.some(item => !CAPABILITY_SET.has(item)) || !capabilities.includes('profile-identity') || !capabilities.includes('list-title-sets') || !capabilities.includes('list-earned-trophies')) throw codedError('LOCAL_TROPHY_SCHEMA', 'Provider lacks required read capabilities.');
  const coverageStatus = text(coverageInput.status, 'coverage status', 16, true).toLowerCase();
  if (!COVERAGE.has(coverageStatus)) throw codedError('LOCAL_TROPHY_SCHEMA', 'Coverage status is invalid.');
  const completedScopes = scopeList(coverageInput.completedScopes, 'completed scopes', limits);
  const failedScopes = scopeList(coverageInput.failedScopes, 'failed scopes', limits);
  if (coverageStatus === 'complete' && failedScopes.length) throw codedError('LOCAL_TROPHY_SCHEMA', 'Complete coverage cannot contain failed scopes.');
  if (coverageStatus === 'inaccessible' && completedScopes.length) throw codedError('LOCAL_TROPHY_SCHEMA', 'Inaccessible coverage cannot contain completed scopes.');
  if (!Array.isArray(input.titles) || input.titles.length > limits.titles) throw codedError('LOCAL_TROPHY_LIMIT', 'Local title limit exceeded.');
  const hasTimestamps = capabilities.includes('earned-timestamps');
  const titles = input.titles.map((title, index) => normalizeTitle(title, index, limits, hasTimestamps)).sort((a, b) => a.npCommunicationId.localeCompare(b.npCommunicationId) || a.service.localeCompare(b.service));
  if (new Set(titles.map(item => `${item.npCommunicationId}:${item.service}`)).size !== titles.length) throw codedError('LOCAL_TROPHY_SCHEMA', 'Local title sets must be unique.');
  const trophyCount = titles.reduce((total, title) => total + title.trophies.length, 0);
  if (trophyCount > limits.totalTrophies) throw codedError('LOCAL_TROPHY_LIMIT', 'Total local trophy limit exceeded.');
  const snapshot = {
    schemaVersion: 1,
    provider: {
      id: text(providerInput.id, 'provider id', 64, true, /^[A-Za-z0-9][A-Za-z0-9._-]*$/),
      version: text(providerInput.version, 'provider version', 64, true),
      firmware: text(providerInput.firmware, 'firmware', 32, true, /^[A-Za-z0-9._-]+$/),
      capabilities,
    },
    profile: {
      profileId: text(profileInput.profileId, 'profileId', 64, true, /^[A-Za-z0-9._-]+$/),
      localUserId: text(profileInput.localUserId, 'localUserId', 64, true, /^[A-Za-z0-9._-]+$/),
      accountId: text(profileInput.accountId, 'accountId', 64, false, /^[A-Za-z0-9._-]{4,64}$/) || null,
    },
    coverage: { status: coverageStatus, completedScopes, failedScopes, canConcludeAbsence: coverageStatus === 'complete' },
    observedAt: timestamp(input.observedAt, 'observedAt'),
    titles,
  };
  const canonicalJson = JSON.stringify(snapshot);
  return {
    snapshot,
    canonicalJson,
    canonicalSha256: crypto.createHash('sha256').update(canonicalJson).digest('hex'),
    rawSha256: crypto.createHash('sha256').update(raw).digest('hex'),
    titleCount: titles.length,
    trophyCount,
  };
}

function rows(db, sql, params = {}) {
  const statement = db.prepare(sql);
  try { statement.bind(params); const output = []; while (statement.step()) output.push(statement.getAsObject()); return output; }
  finally { statement.free(); }
}
function createSqliteLocalTrophyRepository({ db }) {
  if (!db?.run || !db?.prepare) throw new TypeError('A SQLite-compatible database is required.');
  const hydrate = row => row ? {
    id: row.id, canonicalSha256: row.canonical_sha256, rawSha256: row.raw_sha256, capturedAt: row.captured_at,
    snapshot: JSON.parse(row.snapshot_json), provenance: JSON.parse(row.provenance_json), immutable: true,
  } : null;
  const page = (input = {}) => {
    const limit = Math.max(1, Math.min(100, Number(input.limit) || 50));
    const offset = Math.max(0, Math.min(1_000_000, Number(input.offset) || 0));
    const profileId = String(input.profileId || '').trim();
    const where = profileId ? 'WHERE profile_id = @profile' : '';
    const params = profileId ? { '@profile': profileId, '@limit': limit, '@offset': offset } : { '@limit': limit, '@offset': offset };
    const total = Number(rows(db, `SELECT COUNT(*) AS total FROM trophy_local_snapshots ${where}`, params)[0]?.total || 0);
    const items = rows(db, `SELECT * FROM trophy_local_snapshots ${where} ORDER BY observed_at DESC, id LIMIT @limit OFFSET @offset`, params).map(hydrate);
    return { items, total, limit, offset, hasMore: offset + items.length < total };
  };
  return {
    save(parsed, provenance = {}) {
      const existing = rows(db, 'SELECT * FROM trophy_local_snapshots WHERE canonical_sha256 = @hash LIMIT 1', { '@hash': parsed.canonicalSha256 })[0];
      if (existing) return hydrate(existing);
      const capturedAt = Number(provenance.capturedAt);
      if (!Number.isSafeInteger(capturedAt) || capturedAt <= 0) throw codedError('LOCAL_TROPHY_PROVENANCE', 'Capture time is invalid.');
      const id = `local-${parsed.canonicalSha256}`;
      const safeProvenance = { kind: text(provenance.kind, 'provenance kind', 32, true, /^[a-z0-9-]+$/), capturedAt };
      const snapshot = parsed.snapshot;
      db.run(`INSERT INTO trophy_local_snapshots
        (id, canonical_sha256, raw_sha256, schema_version, provider_id, provider_version, firmware, profile_id, local_user_id, account_id, coverage_status, observed_at, captured_at, title_count, trophy_count, snapshot_json, provenance_json)
        VALUES (@id, @canonical, @raw, 1, @providerId, @providerVersion, @firmware, @profileId, @localUserId, @accountId, @coverage, @observedAt, @capturedAt, @titleCount, @trophyCount, @snapshot, @provenance)`, {
        '@id': id, '@canonical': parsed.canonicalSha256, '@raw': parsed.rawSha256, '@providerId': snapshot.provider.id, '@providerVersion': snapshot.provider.version,
        '@firmware': snapshot.provider.firmware, '@profileId': snapshot.profile.profileId, '@localUserId': snapshot.profile.localUserId,
        '@accountId': snapshot.profile.accountId, '@coverage': snapshot.coverage.status, '@observedAt': Date.parse(snapshot.observedAt), '@capturedAt': capturedAt,
        '@titleCount': parsed.titleCount, '@trophyCount': parsed.trophyCount, '@snapshot': parsed.canonicalJson, '@provenance': JSON.stringify(safeProvenance),
      });
      return hydrate(rows(db, 'SELECT * FROM trophy_local_snapshots WHERE id = @id', { '@id': id })[0]);
    },
    get(value) { return hydrate(rows(db, 'SELECT * FROM trophy_local_snapshots WHERE id = @value OR canonical_sha256 = @value LIMIT 1', { '@value': String(value || '') })[0]); },
    page,
    list(input = {}) { return page(input).items; },
  };
}

function masked(value) { const input = String(value || ''); return input ? `${'*'.repeat(Math.min(12, Math.max(4, input.length - 4)))}${input.slice(-4)}` : null; }
function localSnapshotPublicModel(record) {
  if (!record) return null;
  const snapshot = record.snapshot;
  return {
    id: record.id, canonicalSha256: record.canonicalSha256, rawSha256: record.rawSha256,
    provider: snapshot.provider, profile: { profileId: masked(snapshot.profile.profileId), localUserId: masked(snapshot.profile.localUserId), accountId: masked(snapshot.profile.accountId) },
    coverage: snapshot.coverage, observedAt: snapshot.observedAt, titleCount: snapshot.titles.length,
    trophyCount: snapshot.titles.reduce((sum, title) => sum + title.trophies.length, 0), readOnly: true, immutable: true,
  };
}

function createSimulatedLocalTrophyProvider({ repository, now = Date.now, limits = {} }) {
  if (!repository?.save || !repository?.get || !repository?.list) throw new TypeError('A local trophy repository is required.');
  return Object.freeze({
    id: 'local-trophy-simulator', capabilities: LOCAL_CAPABILITIES,
    status() { return { id: 'local-trophy-simulator', available: true, simulated: true, readOnly: true, capabilities: LOCAL_CAPABILITIES }; },
    fetchSnapshot(payload) { return repository.save(parseLocalTrophySnapshot(payload, limits), { kind: 'simulator', capturedAt: Number(now()) }); },
    snapshot(selector) { return repository.get(selector); },
    sanitizePublicModel(record) { return record ? localSnapshotPublicModel(record) : this.status(); },
  });
}

function createUnsupportedLocalTrophyProvider({ firmware = 'unknown', reason = 'No stable version-pinned read-only local trophy adapter is available.' } = {}) {
  const publicStatus = Object.freeze({ id: 'local-trophy-live', available: false, simulated: false, readOnly: true, firmware: text(firmware, 'firmware', 32, true), reason: text(reason, 'reason', 500, true), capabilities: [] });
  return Object.freeze({
    id: 'local-trophy-live', capabilities: Object.freeze([]),
    status() { return publicStatus; },
    fetchSnapshot() { throw codedError('LOCAL_TROPHY_UNSUPPORTED', publicStatus.reason); },
    sanitizePublicModel() { return publicStatus; },
  });
}

module.exports = { LOCAL_CAPABILITIES, createSimulatedLocalTrophyProvider, createSqliteLocalTrophyRepository, createUnsupportedLocalTrophyProvider, localSnapshotPublicModel, parseLocalTrophySnapshot };