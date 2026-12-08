'use strict';

const crypto = require('crypto');

const STATES = new Set(['compatible', 'incompatible', 'workaround', 'unknown']);
const SEVERITIES = new Set(['info', 'warning', 'critical']);
const CONFIDENCE = new Set(['low', 'medium', 'high']);
const DOCUMENT_KEYS = new Set(['schemaVersion', 'revision', 'findings']);
const FINDING_KEYS = new Set(['key', 'titleId', 'version', 'firmware', 'loaders', 'storage', 'formats', 'state', 'severity', 'explanation', 'confidence']);
const RANGE_KEYS = new Set(['min', 'max']);
const DEFAULT_LIMITS = Object.freeze({ bytes: 512 * 1024, findings: 1_000, listItems: 32, maxAgeMs: 7 * 24 * 60 * 60 * 1_000, timeoutMs: 10_000 });

function codedError(code, message) {
  return Object.assign(new Error(message), { code });
}

function plainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw codedError('COMPATIBILITY_SCHEMA', `${label} must be an object.`);
  return value;
}

function knownKeys(value, allowed, label) {
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw codedError('COMPATIBILITY_EXECUTABLE_FIELD', `${label} contains unsupported field ${key}.`);
}

function boundedText(value, label, max, required = false) {
  const output = String(value ?? '').trim();
  if ((required && !output) || output.length > max || /[\u0000-\u001f]/.test(output)) throw codedError('COMPATIBILITY_SCHEMA', `${label} is invalid.`);
  return output;
}

function normalizeRange(value, label) {
  if (value == null) return { min: '', max: '' };
  const input = plainObject(value, label);
  knownKeys(input, RANGE_KEYS, label);
  const range = { min: boundedText(input.min, `${label}.min`, 32), max: boundedText(input.max, `${label}.max`, 32) };
  for (const version of Object.values(range)) if (version && !/^\d+(?:\.\d+){0,3}$/.test(version)) throw codedError('COMPATIBILITY_SCHEMA', `${label} has an invalid version.`);
  return range;
}

function normalizeList(value, label, limits) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > limits.listItems) throw codedError('COMPATIBILITY_LIMIT', `${label} exceeds its item limit.`);
  return [...new Set(value.map(item => boundedText(item, label, 64, true).toLowerCase()))];
}

function normalizeFinding(value, index, limits) {
  const input = plainObject(value, `findings[${index}]`);
  knownKeys(input, FINDING_KEYS, `findings[${index}]`);
  const titleId = boundedText(input.titleId, 'titleId', 16, true).toUpperCase();
  if (titleId !== '*' && !/^(?:CUSA|PPSA)\d{5}$/.test(titleId)) throw codedError('COMPATIBILITY_SCHEMA', 'titleId is invalid.');
  const state = boundedText(input.state, 'state', 16, true).toLowerCase();
  const severity = boundedText(input.severity ?? 'info', 'severity', 16, true).toLowerCase();
  const confidence = boundedText(input.confidence ?? 'medium', 'confidence', 16, true).toLowerCase();
  if (!STATES.has(state) || !SEVERITIES.has(severity) || !CONFIDENCE.has(confidence)) throw codedError('COMPATIBILITY_SCHEMA', 'Finding classification is invalid.');
  const finding = {
    key: boundedText(input.key, 'finding key', 96, true), titleId,
    version: normalizeRange(input.version, 'version'), firmware: normalizeRange(input.firmware, 'firmware'),
    loaders: normalizeList(input.loaders, 'loaders', limits), storage: normalizeList(input.storage, 'storage', limits), formats: normalizeList(input.formats, 'formats', limits),
    state, severity, explanation: boundedText(input.explanation, 'explanation', 2_000, true), confidence,
  };
  finding.conflictKey = crypto.createHash('sha256').update(JSON.stringify({ titleId, version: finding.version, firmware: finding.firmware, loaders: finding.loaders, storage: finding.storage, formats: finding.formats })).digest('hex');
  return finding;
}

function parseDocument(payload, limits = DEFAULT_LIMITS) {
  let bytes;
  if (Buffer.isBuffer(payload) || payload instanceof Uint8Array) bytes = Buffer.from(payload);
  else if (typeof payload === 'string') bytes = Buffer.from(payload, 'utf8');
  else bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  if (!bytes.length || bytes.length > limits.bytes) throw codedError('COMPATIBILITY_LIMIT', 'Provider document exceeds the byte limit.');
  let input;
  try { input = plainObject(JSON.parse(bytes.toString('utf8')), 'document'); } catch (error) {
    if (error.code) throw error;
    throw codedError('COMPATIBILITY_SCHEMA', 'Provider document is not valid JSON.');
  }
  knownKeys(input, DOCUMENT_KEYS, 'document');
  if (input.schemaVersion !== 1) throw codedError('COMPATIBILITY_SCHEMA', 'Unsupported compatibility schema version.');
  if (!Array.isArray(input.findings) || input.findings.length > limits.findings) throw codedError('COMPATIBILITY_LIMIT', 'Provider finding limit exceeded.');
  const findings = input.findings.map((finding, index) => normalizeFinding(finding, index, limits));
  if (new Set(findings.map(item => item.key)).size !== findings.length) throw codedError('COMPATIBILITY_SCHEMA', 'Finding keys must be unique per provider revision.');
  return { document: { schemaVersion: 1, revision: boundedText(input.revision, 'revision', 128, true), findings }, evidenceSha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

function validateSourceUrl(value) {
  let url;
  try { url = new URL(value); } catch (_) { throw codedError('COMPATIBILITY_SOURCE', 'Provider source URL is invalid.'); }
  const host = url.hostname.toLowerCase();
  const privateHost = host === 'localhost' || host.endsWith('.local') || host === '::1' || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) || /^172\.(?:1[6-9]|2\d|3[01])\./.test(host);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || privateHost) throw codedError('COMPATIBILITY_SOURCE', 'Provider source must be a public HTTPS URL.');
  return url.href;
}

function rows(db, sql, params = {}) {
  const statement = db.prepare(sql);
  try {
    statement.bind(params);
    const output = [];
    while (statement.step()) output.push(statement.getAsObject());
    return output;
  } finally { statement.free(); }
}

function createSqliteCompatibilityRepository({ db }) {
  if (db?.saveCompatibilitySnapshot && db?.getCompatibilitySnapshot && db?.listCompatibilitySnapshots) {
    return { save: snapshot => db.saveCompatibilitySnapshot(snapshot), latest: providerId => db.getCompatibilitySnapshot(providerId), list: () => db.listCompatibilitySnapshots() };
  }
  if (!db?.run || !db?.prepare) throw new TypeError('A SQLite-compatible database is required.');
  const hydrate = row => {
    if (!row) return null;
    const findings = rows(db, 'SELECT finding_json FROM compatibility_findings WHERE provider_snapshot_id = @id ORDER BY id', { '@id': row.id }).map(item => JSON.parse(item.finding_json));
    return { providerId: row.provider_id, revision: row.revision, sourceUrl: row.source_url, evidenceSha256: row.evidence_sha256, fetchedAt: row.fetched_at, schemaVersion: row.schema_version, findings };
  };
  return {
    save(snapshot) {
      db.run('BEGIN IMMEDIATE');
      try {
        db.run('DELETE FROM compatibility_provider_snapshots WHERE provider_id = @providerId', { '@providerId': snapshot.providerId });
        db.run(`INSERT INTO compatibility_provider_snapshots (provider_id, revision, source_url, evidence_sha256, fetched_at, schema_version, document_json)
          VALUES (@providerId, @revision, @sourceUrl, @hash, @fetchedAt, 1, @document)`, { '@providerId': snapshot.providerId, '@revision': snapshot.revision, '@sourceUrl': snapshot.sourceUrl, '@hash': snapshot.evidenceSha256, '@fetchedAt': snapshot.fetchedAt, '@document': JSON.stringify({ schemaVersion: 1, revision: snapshot.revision }) });
        const snapshotId = rows(db, 'SELECT last_insert_rowid() AS id')[0].id;
        for (const finding of snapshot.findings) db.run(`INSERT INTO compatibility_findings
          (provider_snapshot_id, finding_key, title_id, state, severity, confidence, explanation, conflict_key, applicability_json, finding_json)
          VALUES (@snapshotId, @key, @titleId, @state, @severity, @confidence, @explanation, @conflictKey, @applicability, @finding)`, {
          '@snapshotId': snapshotId, '@key': finding.key, '@titleId': finding.titleId, '@state': finding.state, '@severity': finding.severity, '@confidence': finding.confidence, '@explanation': finding.explanation, '@conflictKey': finding.conflictKey,
          '@applicability': JSON.stringify({ version: finding.version, firmware: finding.firmware, loaders: finding.loaders, storage: finding.storage, formats: finding.formats }), '@finding': JSON.stringify(finding),
        });
        db.run('COMMIT');
        return hydrate(rows(db, 'SELECT * FROM compatibility_provider_snapshots WHERE id = @id', { '@id': snapshotId })[0]);
      } catch (error) { try { db.run('ROLLBACK'); } catch (_) {} throw error; }
    },
    latest(providerId) { return hydrate(rows(db, 'SELECT * FROM compatibility_provider_snapshots WHERE provider_id = @providerId LIMIT 1', { '@providerId': providerId })[0]); },
    list() { return rows(db, 'SELECT * FROM compatibility_provider_snapshots ORDER BY provider_id').map(hydrate); },
  };
}

function compareVersions(left, right) {
  const a = String(left || '').split('.').map(Number); const b = String(right || '').split('.').map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) { const difference = (a[index] || 0) - (b[index] || 0); if (difference) return Math.sign(difference); }
  return 0;
}

function rangeMatches(value, range) {
  if (!range.min && !range.max) return true;
  if (!value || !/^\d+(?:\.\d+){0,3}$/.test(String(value))) return false;
  return (!range.min || compareVersions(value, range.min) >= 0) && (!range.max || compareVersions(value, range.max) <= 0);
}

function listMatches(value, accepted) { return !accepted.length || Boolean(value && accepted.includes(String(value).toLowerCase())); }

async function defaultFetchDocument(provider, limits) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), limits.timeoutMs);
  try {
    const response = await fetch(provider.sourceUrl, { signal: controller.signal, redirect: 'error', headers: { accept: 'application/json' } });
    if (!response.ok) throw codedError('COMPATIBILITY_FETCH', `Provider returned HTTP ${response.status}.`);
    const length = Number(response.headers.get('content-length') || 0);
    if (length > limits.bytes) throw codedError('COMPATIBILITY_LIMIT', 'Provider response exceeds the byte limit.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > limits.bytes) throw codedError('COMPATIBILITY_LIMIT', 'Provider response exceeds the byte limit.');
    return bytes;
  } finally { clearTimeout(timeout); }
}

function createCompatibilityProviderService({ repository, providers, fetchDocument = defaultFetchDocument, now = Date.now, limits: overrides = {} }) {
  if (!repository?.save || !repository?.latest || !repository?.list) throw new TypeError('A compatibility repository is required.');
  const limits = Object.freeze({ ...DEFAULT_LIMITS, ...overrides });
  const configured = new Map((providers || []).map(provider => {
    const id = boundedText(provider.id, 'provider id', 64, true);
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) throw codedError('COMPATIBILITY_SOURCE', 'Provider id is invalid.');
    return [id, Object.freeze({ id, sourceUrl: validateSourceUrl(provider.sourceUrl) })];
  }));
  async function refresh(providerId) {
    const provider = configured.get(String(providerId));
    if (!provider) throw codedError('COMPATIBILITY_SOURCE', 'Provider is not allowlisted.');
    let payload;
    try { payload = await fetchDocument(provider, limits); } catch (error) {
      const cached = repository.latest(provider.id);
      if (!cached) throw codedError('COMPATIBILITY_FETCH', `Provider unavailable: ${error.message}`);
      return { ...cached, offline: true, stale: Number(now()) - cached.fetchedAt > limits.maxAgeMs, refreshError: boundedText(error.message, 'refresh error', 240) };
    }
    const parsed = parseDocument(payload, limits);
    return { ...repository.save({ providerId: provider.id, sourceUrl: provider.sourceUrl, revision: parsed.document.revision, evidenceSha256: parsed.evidenceSha256, fetchedAt: Number(now()), findings: parsed.document.findings }), offline: false, stale: false };
  }
  function merge(context = {}) {
    const titleId = boundedText(context.titleId, 'titleId', 16, true).toUpperCase();
    const findings = repository.list().flatMap(snapshot => snapshot.findings
      .filter(finding => (finding.titleId === '*' || finding.titleId === titleId)
        && rangeMatches(context.version, finding.version) && rangeMatches(context.firmware, finding.firmware)
        && listMatches(context.loader, finding.loaders) && listMatches(context.storage, finding.storage) && listMatches(context.format, finding.formats))
      .map(finding => ({ ...finding, providerId: snapshot.providerId, revision: snapshot.revision, sourceUrl: snapshot.sourceUrl, evidenceSha256: snapshot.evidenceSha256, fetchedAt: snapshot.fetchedAt })));
    const groups = new Map();
    for (const finding of findings) { if (!groups.has(finding.conflictKey)) groups.set(finding.conflictKey, []); groups.get(finding.conflictKey).push(finding); }
    const conflicts = [...groups.entries()].filter(([, items]) => new Set(items.map(item => item.state)).size > 1).map(([conflictGroup, items]) => ({ conflictGroup, states: [...new Set(items.map(item => item.state))].sort(), providers: [...new Set(items.map(item => item.providerId))].sort() }));
    const conflictKeys = new Set(conflicts.map(item => item.conflictGroup));
    return { titleId, findings: findings.map(finding => ({ ...finding, conflictGroup: conflictKeys.has(finding.conflictKey) ? finding.conflictKey : null })), conflicts, resolvedAutomatically: false };
  }
  return { refresh, merge, cached: providerId => repository.latest(String(providerId)), providers: () => [...configured.values()] };
}

module.exports = { createCompatibilityProviderService, createSqliteCompatibilityRepository, parseDocument, validateSourceUrl };
