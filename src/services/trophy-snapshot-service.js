'use strict';

const crypto = require('node:crypto');

const CAPABILITIES = Object.freeze(['list-titles', 'list-trophies', 'earned-timestamps']);
const DEFAULT_LIMITS = Object.freeze({ bytes: 2 * 1024 * 1024, titles: 1000, groupsPerTitle: 256, trophiesPerTitle: 5000, trophiesTotal: 25000, warnings: 100, pages: 20, pageSize: 100, minIntervalMs: 250 });
const ROOT_KEYS = new Set(['schemaVersion', 'provider', 'account', 'context', 'fetchedAt', 'titles', 'warnings', 'signature']);
const PROVIDER_KEYS = new Set(['id', 'version']);
const ACCOUNT_KEYS = new Set(['accountId', 'onlineId']);
const CONTEXT_KEYS = new Set(['region', 'language']);
const TITLE_KEYS = new Set(['npCommunicationId', 'titleId', 'contentId', 'name', 'platform', 'service', 'groups', 'trophies']);
const GROUP_KEYS = new Set(['groupId', 'name']);
const TROPHY_KEYS = new Set(['groupId', 'trophyId', 'name', 'grade', 'hidden', 'earned', 'earnedDateTime', 'progress', 'definitionHash']);
const GRADES = new Set(['platinum', 'gold', 'silver', 'bronze', 'unknown']);
const TOKEN_KEY = 'trophy.psn.readonly.access-token';

function codedError(code, message) { return Object.assign(new Error(message), { code }); }
function plainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw codedError('TROPHY_SCHEMA', `${label} must be an object.`);
  return value;
}
function knownKeys(value, allowed, label) {
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw codedError('TROPHY_SCHEMA', `${label} contains unsupported field ${key}.`);
}
function boundedText(value, label, max, { required = false, pattern = null } = {}) {
  const output = String(value ?? '').trim();
  if ((required && !output) || output.length > max || /[\u0000-\u001f]/.test(output) || (pattern && output && !pattern.test(output))) throw codedError('TROPHY_SCHEMA', `${label} is invalid.`);
  return output;
}
function isoTimestamp(value, label) {
  const raw = boundedText(value, label, 40, { required: true });
  const time = Date.parse(raw);
  if (!Number.isSafeInteger(time) || time <= 0) throw codedError('TROPHY_SCHEMA', `${label} is invalid.`);
  return new Date(time).toISOString();
}

function normalizeGroup(value, titleIndex, groupIndex) {
  const input = plainObject(value, `titles[${titleIndex}].groups[${groupIndex}]`);
  knownKeys(input, GROUP_KEYS, `titles[${titleIndex}].groups[${groupIndex}]`);
  return { groupId: boundedText(input.groupId, 'groupId', 64, { required: true, pattern: /^[A-Za-z0-9._-]+$/ }), name: boundedText(input.name, 'group name', 256) };
}

function normalizeTrophy(value, titleIndex, trophyIndex) {
  const input = plainObject(value, `titles[${titleIndex}].trophies[${trophyIndex}]`);
  knownKeys(input, TROPHY_KEYS, `titles[${titleIndex}].trophies[${trophyIndex}]`);
  const trophyId = Number(input.trophyId);
  const progress = Number(input.progress);
  const grade = boundedText(input.grade, 'grade', 16, { required: true }).toLowerCase();
  if (!Number.isSafeInteger(trophyId) || trophyId < 0 || trophyId > 99999) throw codedError('TROPHY_SCHEMA', 'trophyId is invalid.');
  if (!Number.isSafeInteger(progress) || progress < 0 || progress > 100) throw codedError('TROPHY_SCHEMA', 'Trophy progress is invalid.');
  if (!GRADES.has(grade) || typeof input.hidden !== 'boolean' || typeof input.earned !== 'boolean') throw codedError('TROPHY_SCHEMA', 'Trophy classification is invalid.');
  let earnedDateTime = null;
  if (input.earned) earnedDateTime = isoTimestamp(input.earnedDateTime, 'earnedDateTime');
  else if (input.earnedDateTime != null) throw codedError('TROPHY_SCHEMA', 'Unearned trophies cannot contain an earned timestamp.');
  return {
    groupId: boundedText(input.groupId, 'groupId', 64, { required: true, pattern: /^[A-Za-z0-9._-]+$/ }),
    trophyId,
    name: boundedText(input.name, 'trophy name', 256),
    grade,
    hidden: input.hidden,
    earned: input.earned,
    earnedDateTime,
    progress,
    definitionHash: boundedText(input.definitionHash, 'definitionHash', 64, { pattern: /^[a-f0-9]{64}$/i }).toLowerCase() || null,
  };
}

function normalizeTitle(value, index, limits) {
  const input = plainObject(value, `titles[${index}]`);
  knownKeys(input, TITLE_KEYS, `titles[${index}]`);
  const platform = boundedText(input.platform, 'platform', 8, { required: true }).toUpperCase();
  const service = boundedText(input.service, 'service', 16, { required: true }).toLowerCase();
  if (!new Set(['PS3', 'PS4', 'PS5', 'PSVITA']).has(platform)
    || !new Set(['trophy', 'trophy2']).has(service)
    || (platform === 'PS5' ? service !== 'trophy2' : service !== 'trophy')) throw codedError('TROPHY_SCHEMA', 'Title platform/service is invalid.');
  if (!Array.isArray(input.groups) || input.groups.length > limits.groupsPerTitle) throw codedError('TROPHY_LIMIT', 'Trophy group limit exceeded.');
  if (!Array.isArray(input.trophies) || input.trophies.length > limits.trophiesPerTitle) throw codedError('TROPHY_LIMIT', 'Per-title trophy limit exceeded.');
  const groups = input.groups.map((group, groupIndex) => normalizeGroup(group, index, groupIndex)).sort((a, b) => a.groupId.localeCompare(b.groupId));
  if (new Set(groups.map(group => group.groupId)).size !== groups.length) throw codedError('TROPHY_SCHEMA', 'Trophy group IDs must be unique per title.');
  const groupIds = new Set(groups.map(group => group.groupId));
  const trophies = input.trophies.map((trophy, trophyIndex) => normalizeTrophy(trophy, index, trophyIndex)).sort((a, b) => a.groupId.localeCompare(b.groupId) || a.trophyId - b.trophyId);
  for (const trophy of trophies) if (!groupIds.has(trophy.groupId)) throw codedError('TROPHY_SCHEMA', 'Every trophy must reference a declared group.');
  if (new Set(trophies.map(trophy => `${trophy.groupId}:${trophy.trophyId}`)).size !== trophies.length) throw codedError('TROPHY_SCHEMA', 'Trophy IDs must be unique per group.');
  return {
    npCommunicationId: boundedText(input.npCommunicationId, 'npCommunicationId', 64, { required: true, pattern: /^[A-Z0-9._-]+$/i }).toUpperCase(),
    titleId: boundedText(input.titleId, 'titleId', 10, { pattern: /^(?:CUSA|PPSA)\d{5}$/i }).toUpperCase(),
    contentId: boundedText(input.contentId, 'contentId', 64),
    name: boundedText(input.name, 'title name', 256),
    platform,
    service,
    groups,
    trophies,
  };
}

function payloadBytes(payload, maxBytes) {
  let bytes;
  try {
    if (Buffer.isBuffer(payload) || payload instanceof Uint8Array) bytes = Buffer.from(payload);
    else if (typeof payload === 'string') bytes = Buffer.from(payload, 'utf8');
    else bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  } catch (_) { throw codedError('TROPHY_SCHEMA', 'Snapshot is not valid JSON.'); }
  if (!bytes.length || bytes.length > maxBytes) throw codedError('TROPHY_LIMIT', 'Snapshot byte limit exceeded.');
  return bytes;
}

function parseTrophySnapshot(payload, overrides = {}) {
  const limits = Object.freeze({ ...DEFAULT_LIMITS, ...overrides });
  const bytes = payloadBytes(payload, limits.bytes);
  let input;
  try { input = plainObject(JSON.parse(bytes.toString('utf8')), 'snapshot'); } catch (error) {
    if (error.code) throw error;
    throw codedError('TROPHY_SCHEMA', 'Snapshot is not valid JSON.');
  }
  knownKeys(input, ROOT_KEYS, 'snapshot');
  if (input.schemaVersion !== 1) throw codedError('TROPHY_SCHEMA', 'Unsupported trophy snapshot schema version.');
  const providerInput = plainObject(input.provider, 'provider');
  const accountInput = plainObject(input.account, 'account');
  const contextInput = plainObject(input.context, 'context');
  knownKeys(providerInput, PROVIDER_KEYS, 'provider');
  knownKeys(accountInput, ACCOUNT_KEYS, 'account');
  knownKeys(contextInput, CONTEXT_KEYS, 'context');
  if (!Array.isArray(input.titles) || input.titles.length > limits.titles) throw codedError('TROPHY_LIMIT', 'Title limit exceeded.');
  const titles = input.titles.map((title, index) => normalizeTitle(title, index, limits)).sort((a, b) => a.npCommunicationId.localeCompare(b.npCommunicationId) || a.service.localeCompare(b.service));
  if (new Set(titles.map(title => `${title.npCommunicationId}:${title.service}`)).size !== titles.length) throw codedError('TROPHY_SCHEMA', 'Title trophy sets must be unique.');
  const trophyCount = titles.reduce((total, title) => total + title.trophies.length, 0);
  if (trophyCount > limits.trophiesTotal) throw codedError('TROPHY_LIMIT', 'Total trophy limit exceeded.');
  const warningInput = input.warnings == null ? [] : input.warnings;
  if (!Array.isArray(warningInput) || warningInput.length > limits.warnings) throw codedError('TROPHY_LIMIT', 'Warning limit exceeded.');
  const snapshot = {
    schemaVersion: 1,
    provider: {
      id: boundedText(providerInput.id, 'provider id', 64, { required: true, pattern: /^[A-Za-z0-9][A-Za-z0-9._-]*$/ }),
      version: boundedText(providerInput.version, 'provider version', 64, { required: true }),
    },
    account: {
      accountId: boundedText(accountInput.accountId, 'accountId', 64, { required: true, pattern: /^[A-Za-z0-9._-]{4,64}$/ }),
      onlineId: boundedText(accountInput.onlineId, 'onlineId', 16, { required: true, pattern: /^[A-Za-z0-9_-]{3,16}$/ }),
    },
    context: {
      region: boundedText(contextInput.region, 'region', 2, { required: true, pattern: /^[A-Z]{2}$/i }).toUpperCase(),
      language: boundedText(contextInput.language, 'language', 35, { required: true, pattern: /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/ }),
    },
    fetchedAt: isoTimestamp(input.fetchedAt, 'fetchedAt'),
    titles,
    warnings: [...new Set(warningInput.map(warning => boundedText(warning, 'warning', 500, { required: true })))].sort(),
  };
  const canonicalJson = JSON.stringify(snapshot);
  return { snapshot, canonicalJson, canonicalSha256: crypto.createHash('sha256').update(canonicalJson).digest('hex'), titleCount: titles.length, trophyCount };
}

function rows(db, sql, params = {}) {
  if (typeof db.runReadOnlySqlWithParams === 'function') return db.runReadOnlySqlWithParams(sql, params);
  const statement = db.prepare(sql);
  try { statement.bind(params); const output = []; while (statement.step()) output.push(statement.getAsObject()); return output; }
  finally { statement.free(); }
}

function createSqliteTrophySnapshotRepository({ db }) {
  const native = Boolean(db?.run && db?.prepare);
  const chimera = Boolean(db?.runReadOnlySqlWithParams && db?.runMutatingSqlWithParams);
  if (!native && !chimera) throw new TypeError('A SQLite-compatible database is required.');
  const mutate = (sql, params) => chimera ? db.runMutatingSqlWithParams(sql, params) : db.run(sql, params);
  const hydrate = row => row ? {
    id: row.id,
    canonicalSha256: row.canonical_sha256,
    importedAt: row.imported_at,
    titleCount: row.title_count,
    trophyCount: row.trophy_count,
    snapshot: JSON.parse(row.snapshot_json),
    provenance: JSON.parse(row.provenance_json),
    immutable: true,
  } : null;
  const page = (input = {}) => {
    const limit = Math.max(1, Math.min(100, Number(input.limit) || 50));
    const offset = Math.max(0, Math.min(1_000_000, Number(input.offset) || 0));
    const accountId = String(input.accountId || '').trim();
    const where = accountId ? 'WHERE account_id = @account' : '';
    const params = accountId ? { '@account': accountId, '@limit': limit, '@offset': offset } : { '@limit': limit, '@offset': offset };
    const total = Number(rows(db, `SELECT COUNT(*) AS total FROM trophy_psn_snapshots ${where}`, params)[0]?.total || 0);
    const items = rows(db, `SELECT * FROM trophy_psn_snapshots ${where} ORDER BY fetched_at DESC, id LIMIT @limit OFFSET @offset`, params).map(hydrate);
    return { items, total, limit, offset, hasMore: offset + items.length < total };
  };
  return {
    save(parsed, provenance = {}) {
      const existing = rows(db, 'SELECT * FROM trophy_psn_snapshots WHERE canonical_sha256 = @hash LIMIT 1', { '@hash': parsed.canonicalSha256 })[0];
      if (existing) return hydrate(existing);
      const importedAt = Number(provenance.importedAt);
      if (!Number.isSafeInteger(importedAt) || importedAt <= 0) throw codedError('TROPHY_PROVENANCE', 'Import time is invalid.');
      const id = `psn-${parsed.canonicalSha256}`;
      const safeProvenance = {
        kind: boundedText(provenance.kind, 'provenance kind', 32, { required: true, pattern: /^[a-z0-9-]+$/ }),
        importedAt,
        filename: boundedText(provenance.filename, 'filename', 200),
        requestCount: Number.isSafeInteger(provenance.requestCount) && provenance.requestCount >= 0 ? provenance.requestCount : 0,
      };
      mutate(`INSERT INTO trophy_psn_snapshots
        (id, canonical_sha256, schema_version, provider_id, provider_version, account_id, online_id, region, language, fetched_at, imported_at, title_count, trophy_count, snapshot_json, provenance_json, warnings_json)
        VALUES (@id, @hash, 1, @providerId, @providerVersion, @accountId, @onlineId, @region, @language, @fetchedAt, @importedAt, @titleCount, @trophyCount, @snapshot, @provenance, @warnings)`, {
        '@id': id, '@hash': parsed.canonicalSha256, '@providerId': parsed.snapshot.provider.id, '@providerVersion': parsed.snapshot.provider.version,
        '@accountId': parsed.snapshot.account.accountId, '@onlineId': parsed.snapshot.account.onlineId, '@region': parsed.snapshot.context.region,
        '@language': parsed.snapshot.context.language, '@fetchedAt': Date.parse(parsed.snapshot.fetchedAt), '@importedAt': importedAt,
        '@titleCount': parsed.titleCount, '@trophyCount': parsed.trophyCount, '@snapshot': parsed.canonicalJson,
        '@provenance': JSON.stringify(safeProvenance), '@warnings': JSON.stringify(parsed.snapshot.warnings),
      });
      return hydrate(rows(db, 'SELECT * FROM trophy_psn_snapshots WHERE id = @id LIMIT 1', { '@id': id })[0]);
    },
    get(value) { return hydrate(rows(db, 'SELECT * FROM trophy_psn_snapshots WHERE id = @value OR canonical_sha256 = @value LIMIT 1', { '@value': String(value || '') })[0]); },
    page,
    list(input = {}) { return page(input).items; },
  };
}

function maskAccountId(value) { const text = String(value || ''); return text.length > 4 ? `${'*'.repeat(Math.min(12, text.length - 4))}${text.slice(-4)}` : '****'; }
function snapshotPublicModel(record) {
  if (!record) return null;
  return {
    id: record.id, canonicalSha256: record.canonicalSha256, provider: record.snapshot.provider,
    account: { accountId: maskAccountId(record.snapshot.account.accountId), onlineId: record.snapshot.account.onlineId },
    context: record.snapshot.context, fetchedAt: record.snapshot.fetchedAt, importedAt: record.importedAt,
    titleCount: record.titleCount, trophyCount: record.trophyCount, warnings: record.snapshot.warnings,
    immutable: true, readOnly: true,
  };
}

function createJsonTrophySnapshotProvider({ repository, now = Date.now, limits = {} }) {
  if (!repository?.save || !repository?.get || !repository?.list) throw new TypeError('A trophy snapshot repository is required.');
  return Object.freeze({
    id: 'json-import', capabilities: CAPABILITIES,
    authenticateOrImport(payload, options = {}) { return repository.save(parseTrophySnapshot(payload, limits), { kind: 'json-import', importedAt: Number(now()), filename: boundedText(options.filename, 'filename', 200) }); },
    fetchSnapshot(selector) { return repository.get(selector); },
    sanitizePublicModel(record) { return record ? snapshotPublicModel(record) : { id: 'json-import', capabilities: CAPABILITIES, readOnly: true, authenticated: false }; },
    revoke() { return { revoked: true, snapshotsRetained: true }; },
  });
}

function createAuthorizedPsnTrophyProvider({ repository, secrets, fetchPage, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), limits: overrides = {}, providerVersion = '1' }) {
  if (!repository?.save || !repository?.get || !repository?.list) throw new TypeError('A trophy snapshot repository is required.');
  if (!secrets?.set || !secrets?.get || !secrets?.has) throw new TypeError('An encrypted secrets store is required.');
  if (typeof fetchPage !== 'function') throw new TypeError('A read-only PSN page provider is required.');
  const limits = Object.freeze({ ...DEFAULT_LIMITS, ...overrides });
  let lastRequestAt = null;
  async function waitForRateLimit() {
    const current = Number(now());
    if (lastRequestAt != null) { const wait = Math.max(0, limits.minIntervalMs - (current - lastRequestAt)); if (wait) await sleep(wait); }
    lastRequestAt = Number(now());
  }
  return Object.freeze({
    id: 'authorized-psn-readonly', capabilities: CAPABILITIES,
    authenticateOrImport(credentials = {}) {
      const token = boundedText(credentials.accessToken, 'access token', 4096, { required: true });
      if (token.length < 16) throw codedError('TROPHY_AUTH', 'Access token is invalid.');
      secrets.set(TOKEN_KEY, token);
      return { id: 'authorized-psn-readonly', authenticated: true, readOnly: true, capabilities: CAPABILITIES };
    },
    async fetchSnapshot(options = {}) {
      if (!secrets.has(TOKEN_KEY)) throw codedError('TROPHY_AUTH', 'Read-only PSN provider is not authenticated.');
      const accessToken = secrets.get(TOKEN_KEY);
      const accountId = boundedText(options.accountId, 'accountId', 64, { required: true, pattern: /^[A-Za-z0-9._-]{4,64}$/ });
      const onlineId = boundedText(options.onlineId, 'onlineId', 16, { required: true, pattern: /^[A-Za-z0-9_-]{3,16}$/ });
      const seenCursors = new Set();
      const titles = [];
      const warnings = [];
      let cursor = null;
      let requestCount = 0;
      do {
        await waitForRateLimit();
        const page = plainObject(await fetchPage({ method: 'GET', cursor, limit: limits.pageSize, accessToken }), 'provider page');
        requestCount += 1;
        if (!Array.isArray(page.titles) || page.titles.length > limits.pageSize) throw codedError('TROPHY_LIMIT', 'Provider page exceeds its title limit.');
        titles.push(...page.titles);
        if (Array.isArray(page.warnings)) warnings.push(...page.warnings);
        const next = page.nextCursor == null ? null : boundedText(page.nextCursor, 'next cursor', 256, { required: true });
        if (next && (seenCursors.has(next) || requestCount >= limits.pages)) throw codedError('TROPHY_LIMIT', 'Provider pagination exceeded its bounded request limit.');
        if (next) seenCursors.add(next);
        cursor = next;
      } while (cursor);
      const parsed = parseTrophySnapshot({
        schemaVersion: 1, provider: { id: 'authorized-psn-readonly', version: providerVersion },
        account: { accountId, onlineId }, context: { region: options.region, language: options.language },
        fetchedAt: new Date(Number(now())).toISOString(), titles, warnings,
      }, limits);
      return repository.save(parsed, { kind: 'provider-fetch', importedAt: Number(now()), requestCount });
    },
    sanitizePublicModel(record) {
      return record ? snapshotPublicModel(record) : { id: 'authorized-psn-readonly', authenticated: secrets.has(TOKEN_KEY), readOnly: true, capabilities: CAPABILITIES, limits: { pages: limits.pages, pageSize: limits.pageSize, minIntervalMs: limits.minIntervalMs } };
    },
    revoke() { secrets.set(TOKEN_KEY, ''); return { revoked: true, snapshotsRetained: true }; },
  });
}

module.exports = { CAPABILITIES, createAuthorizedPsnTrophyProvider, createJsonTrophySnapshotProvider, createSqliteTrophySnapshotRepository, parseTrophySnapshot, snapshotPublicModel };
