'use strict';

const crypto = require('node:crypto');

const MODES = new Set(['synthetic_unlock', 'timestamp_edit']);
const STRATEGIES = new Set(['balanced', 'story_first', 'completionist']);
const GRADES = new Set(['bronze', 'silver', 'gold', 'platinum']);
const MAX_TROPHIES = 256;
const MAX_SELECTION = 128;

function codedError(code, message, details = {}) { return Object.assign(new Error(message), { code, ...details }); }
function hash(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function freeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value); for (const item of Object.values(value)) freeze(item); return value;
}
function text(value, label, maximum, pattern = null) {
  const output = String(value ?? '').trim();
  if (!output || output.length > maximum || /[\0\r\n]/.test(output) || (pattern && !pattern.test(output)))
    throw codedError('TROPHY_PROGRESSION_INPUT', `${label} is invalid.`);
  return output;
}
function instant(value, label) {
  const milliseconds = Date.parse(String(value || ''));
  if (!Number.isFinite(milliseconds)) throw codedError('TROPHY_PROGRESSION_TIME', `${label} is invalid.`);
  return milliseconds;
}
function optionalInstant(value, label) { return value == null || value === '' ? null : instant(value, label); }
function iso(milliseconds) { return new Date(Math.trunc(milliseconds)).toISOString(); }
function groupKey(value) {
  if (Number.isSafeInteger(value)) return String(value);
  return text(value ?? 'default', 'groupId', 64, /^[A-Za-z0-9._-]+$/);
}
function phase(item) {
  if (item.grade === 'platinum') return 99;
  const words = `${item.name} ${item.description}`.toLowerCase();
  if (/tutorial|prologue|first |first$|begin|started|start |arrival|intro/.test(words)) return 0;
  if (/chapter|mission|quest|boss|story/.test(words)) return 2;
  if (/finish|complete the (?:game|story)|ending|finale|final boss/.test(words)) return 3;
  if (/collect all|all (?:the )?|maximum|max level|master|completion|100%/.test(words)) return 4;
  return 2;
}
function groupOrder(value) {
  if (value === '0' || value === 'default' || value === '-1') return 0;
  const number = Number(value); return Number.isFinite(number) ? number + 1 : 1000;
}
function compareTrophies(a, b) {
  return (a.grade === 'platinum') - (b.grade === 'platinum') || groupOrder(a.groupId) - groupOrder(b.groupId) ||
    phase(a) - phase(b) || a.id - b.id;
}
function durationWeight(item, strategy) {
  const base = { bronze: 1, silver: 1.7, gold: 2.5, platinum: 0.8 }[item.grade] || 1;
  const late = phase(item) >= 4 ? (strategy === 'completionist' ? 3 : 2) : 1;
  const story = phase(item) === 2 && strategy === 'story_first' ? 1.8 : 1;
  return base * late * story;
}
function normalizeCatalog(input) {
  if (!input || input.immutable !== true || !/^[a-f0-9]{64}$/.test(String(input.canonicalSha256 || '')) ||
      !Array.isArray(input.trophies) || input.trophies.length < 1 || input.trophies.length > MAX_TROPHIES)
    throw codedError('TROPHY_PROGRESSION_CATALOG', 'An exact immutable trophy catalog is required.');
  const catalogKey = text(input.catalogKey, 'catalogKey', 100, /^[A-Za-z0-9][A-Za-z0-9:._-]+$/);
  const seen = new Set();
  const trophies = input.trophies.map(item => {
    const id = Number(item?.id);
    if (!Number.isSafeInteger(id) || id < 0 || id > 99999 || seen.has(id) || !GRADES.has(String(item?.grade || '').toLowerCase()))
      throw codedError('TROPHY_PROGRESSION_CATALOG', 'The trophy catalog contains an invalid or duplicate row.');
    seen.add(id);
    const earned = item.earned === true;
    const earnedAt = earned ? optionalInstant(item.earnedDateTime, `original timestamp for trophy ${id}`) : null;
    return {
      id, groupId: groupKey(item.groupId), grade: String(item.grade).toLowerCase(),
      name: text(item.name || `Trophy ${id}`, 'trophy name', 127), description: String(item.description || '').slice(0, 255),
      hidden: item.hidden === true, earned, earnedDateTime: earnedAt == null ? null : iso(earnedAt),
      releaseDate: item.releaseDate ? iso(instant(item.releaseDate, `release date for trophy ${id}`)) : null,
    };
  });
  return freeze({
    immutable: true, catalogKey, revision: text(input.revision || 'unknown', 'catalog revision', 80), canonicalSha256: input.canonicalSha256,
    game: { title: text(input.game?.title, 'game title', 127), releaseDate: input.game?.releaseDate ? iso(instant(input.game.releaseDate, 'game release date')) : null },
    trophies,
  });
}

function createMemoryTrophyProgressionPlanRepository() {
  const values = new Map();
  return Object.freeze({
    save(plan) { if (!values.has(plan.id)) values.set(plan.id, freeze(clone(plan))); return values.get(plan.id); },
    get(id) { return values.get(String(id || '')) || null; },
    list({ limit = 25 } = {}) { return [...values.values()].slice(-Math.max(1, Math.min(100, Number(limit) || 25))).reverse(); },
  });
}

function rows(db, sql, params = {}) {
  if (typeof db.runReadOnlySqlWithParams === 'function') return db.runReadOnlySqlWithParams(sql, params);
  const statement = db.prepare(sql);
  try {
    statement.bind(params); const output = [];
    while (statement.step()) output.push(statement.getAsObject());
    return output;
  } finally { statement.free(); }
}

function createSqliteTrophyProgressionPlanRepository({ db } = {}) {
  const native = Boolean(db?.run && db?.prepare);
  const chimera = Boolean(db?.runReadOnlySqlWithParams && db?.runMutatingSqlWithParams);
  if (!native && !chimera) throw new TypeError('A SQLite-compatible database is required.');
  const mutate = (sql, params) => chimera ? db.runMutatingSqlWithParams(sql, params) : db.run(sql, params);
  const hydrate = row => row ? freeze(JSON.parse(row.plan_json)) : null;
  return Object.freeze({
    save(plan) {
      const existing = rows(db, 'SELECT plan_json FROM trophy_progression_plans WHERE id = @id LIMIT 1', { '@id': plan.id })[0];
      if (existing) return hydrate(existing);
      mutate(`INSERT INTO trophy_progression_plans
        (id, plan_sha256, mode, catalog_key, catalog_sha256, created_at, item_count, plan_json)
        VALUES (@id, @hash, @mode, @catalog, @catalogHash, @created, @count, @json)`, {
        '@id': plan.id, '@hash': plan.planSha256, '@mode': plan.mode, '@catalog': plan.catalog.key,
        '@catalogHash': plan.catalog.sha256, '@created': plan.createdAt, '@count': plan.items.length, '@json': JSON.stringify(plan),
      });
      return hydrate(rows(db, 'SELECT plan_json FROM trophy_progression_plans WHERE id = @id LIMIT 1', { '@id': plan.id })[0]);
    },
    get(id) { return hydrate(rows(db, 'SELECT plan_json FROM trophy_progression_plans WHERE id = @id LIMIT 1', { '@id': String(id || '') })[0]); },
    list({ limit = 25 } = {}) {
      const bounded = Math.max(1, Math.min(100, Number(limit) || 25));
      return rows(db, `SELECT plan_json FROM trophy_progression_plans ORDER BY created_at DESC, id LIMIT ${bounded}`).map(hydrate);
    },
  });
}

function createTrophyProgressionPlanner({ repository, catalogProvider, now = Date.now } = {}) {
  if (!repository?.save || !repository?.get || !repository?.list) throw new TypeError('A progression plan repository is required.');
  if (typeof catalogProvider?.resolve !== 'function') throw new TypeError('An immutable trophy catalog provider is required.');

  async function create(input = {}) {
    const catalogKey = text(input.catalogKey, 'catalogKey', 100, /^[A-Za-z0-9][A-Za-z0-9:._-]+$/);
    const catalog = normalizeCatalog(await catalogProvider.resolve({ catalogKey }));
    if (catalog.catalogKey !== catalogKey) throw codedError('TROPHY_PROGRESSION_CATALOG', 'The resolved catalog identity does not match the request.');
    const mode = String(input.mode || ''); if (!MODES.has(mode)) throw codedError('TROPHY_PROGRESSION_INPUT', 'Progression mode is invalid.');
    const strategy = String(input.strategy || 'balanced'); if (!STRATEGIES.has(strategy)) throw codedError('TROPHY_PROGRESSION_INPUT', 'Progression strategy is invalid.');
    const requested = Array.isArray(input.trophyIds) ? input.trophyIds.map(Number) : [];
    if (!requested.length || requested.length > MAX_SELECTION || requested.some(id => !Number.isSafeInteger(id)) || new Set(requested).size !== requested.length)
      throw codedError('TROPHY_PROGRESSION_SELECTION', 'Select between one and 128 unique catalog trophies.');
    const byId = new Map(catalog.trophies.map(item => [item.id, item]));
    if (requested.some(id => !byId.has(id))) throw codedError('TROPHY_PROGRESSION_SELECTION', 'The selection contains a trophy outside the immutable catalog.');
    const selected = new Set(requested);
    if (mode === 'synthetic_unlock' && requested.some(id => byId.get(id).earned))
      throw codedError('TROPHY_PROGRESSION_SELECTION', 'Synthetic unlock plans accept only currently locked trophies.');
    if (mode === 'timestamp_edit' && requested.some(id => !byId.get(id).earned || !byId.get(id).earnedDateTime))
      throw codedError('TROPHY_PROGRESSION_ORIGINAL', 'Timestamp edits require an exact original local timestamp for every selected trophy.');

    const current = Number(now());
    const start = instant(input.startDateTime, 'startDateTime'); const end = instant(input.endDateTime, 'endDateTime');
    if (end > current) throw codedError('TROPHY_PROGRESSION_FUTURE', 'A progression plan may never contain future time.');
    if (start >= end) throw codedError('TROPHY_PROGRESSION_TIME', 'The progression window must have a start before its end.');
    const relevantReleaseDates = [catalog.game.releaseDate, ...requested.map(id => byId.get(id).releaseDate)].filter(Boolean).map(Date.parse);
    const latestRelease = relevantReleaseDates.length ? Math.max(...relevantReleaseDates) : null;
    if (latestRelease != null && start < latestRelease) throw codedError('TROPHY_PROGRESSION_RELEASE', 'The progression window starts before the game or selected DLC was released.');
    const minimumIntervalMinutes = Number(input.minimumIntervalMinutes ?? 30);
    if (!Number.isSafeInteger(minimumIntervalMinutes) || minimumIntervalMinutes < 1 || minimumIntervalMinutes > 10080)
      throw codedError('TROPHY_PROGRESSION_INPUT', 'The minimum interval must be between one minute and seven days.');
    const minimumGap = minimumIntervalMinutes * 60_000;

    const ordered = [...catalog.trophies].sort(compareTrophies);
    const rank = new Map(ordered.map((item, index) => [item.id, index]));
    const selectedItems = ordered.filter(item => selected.has(item.id));
    const minimumSelectedRank = Math.min(...selectedItems.map(item => rank.get(item.id)));
    const maximumSelectedRank = Math.max(...selectedItems.map(item => rank.get(item.id)));
    const originalAnchors = ordered.filter(item => item.earned && !selected.has(item.id) && item.earnedDateTime)
      .map(item => ({ rank: rank.get(item.id), time: Date.parse(item.earnedDateTime), trophyId: item.id }));
    for (const anchor of originalAnchors) {
      if ((anchor.time <= start && anchor.rank > minimumSelectedRank) || (anchor.time >= end && anchor.rank < maximumSelectedRank))
        throw codedError('TROPHY_PROGRESSION_ANCHORS', 'An existing earned timestamp contradicts the requested historical window and trophy order.');
    }
    const anchors = originalAnchors.filter(anchor => anchor.time > start && anchor.time < end).sort((a, b) => a.rank - b.rank);
    for (let index = 1; index < anchors.length; index += 1) if (anchors[index].time <= anchors[index - 1].time)
      throw codedError('TROPHY_PROGRESSION_ANCHORS', 'Existing earned timestamps contradict the deterministic trophy order.');
    anchors.unshift({ rank: -1, time: start - minimumGap, boundary: 'start' });
    anchors.push({ rank: ordered.length, time: end + minimumGap, boundary: 'end' });

    const proposed = new Map();
    for (let anchorIndex = 0; anchorIndex < anchors.length - 1; anchorIndex += 1) {
      const left = anchors[anchorIndex], right = anchors[anchorIndex + 1];
      const segment = selectedItems.filter(item => rank.get(item.id) > left.rank && rank.get(item.id) < right.rank);
      if (!segment.length) continue;
      const span = right.time - left.time;
      const required = minimumGap * (segment.length + 1);
      if (span < required) throw codedError('TROPHY_PROGRESSION_WINDOW', 'The historical window is too small for the selected minimum interval and fixed timestamps.');
      const flexible = span - required;
      const weights = [...segment.map(item => durationWeight(item, strategy)), 1];
      const totalWeight = weights.reduce((sum, value) => sum + value, 0);
      let cursor = left.time;
      for (let index = 0; index < segment.length; index += 1) {
        cursor += minimumGap + flexible * (weights[index] / totalWeight);
        proposed.set(segment[index].id, Math.trunc(cursor));
      }
    }
    if (proposed.size !== selectedItems.length) throw codedError('TROPHY_PROGRESSION_ANCHORS', 'The selected trophies cannot be placed around the fixed historical anchors.');

    const items = selectedItems.map((item, ordinal) => ({
      ordinal, trophyId: item.id, groupId: item.groupId, grade: item.grade, name: item.name, hidden: item.hidden,
      operation: mode, originalEarned: item.earned, originalEarnedDateTime: item.earnedDateTime,
      proposedEarned: true, proposedEarnedDateTime: iso(proposed.get(item.id)), timestampKind: 'synthetic-estimate',
      confidence: { level: 'estimated', method: 'catalog-order-and-bounded-weighted-spacing', strategy },
    }));
    if (items.some(item => Date.parse(item.proposedEarnedDateTime) > current)) throw codedError('TROPHY_PROGRESSION_FUTURE', 'Generated progression unexpectedly entered the future.');

    const core = {
      schemaVersion: 1, mode, synthetic: true,
      catalog: { key: catalog.catalogKey, revision: catalog.revision, sha256: catalog.canonicalSha256, title: catalog.game.title },
      provenance: { psnImportRequired: false, source: 'immutable-local-trophy-catalog', timestampSource: 'generated-estimate' },
      window: { startDateTime: iso(start), endDateTime: iso(end), minimumIntervalMinutes, latestApplicableReleaseDate: latestRelease == null ? null : iso(latestRelease) },
      strategy, items,
      originalValuesPreserved: true, psnWriteCapability: false,
      liveApply: { available: false, status: 'blocked_external', reason: 'No version-pinned PS5 adapter currently proves exact historical timestamp writes, verified rollback and post-scan.' },
      createdAt: current,
    };
    const planSha256 = hash(core);
    const confirmationPhrase = mode === 'timestamp_edit'
      ? `EDIT LOCAL TROPHY TIMES ${items.length} ${catalog.game.title}`
      : `APPLY LOCAL PROGRESSION ${items.length} ${catalog.game.title}`;
    return repository.save({ ...core, id: `trophy-progression-${planSha256}`, planSha256, confirmationPhrase });
  }

  return Object.freeze({
    status: () => ({ available: true, planningOnly: true, psnImportRequired: false, liveApplyAvailable: false, modes: [...MODES], strategies: [...STRATEGIES] }),
    create,
    get: input => repository.get(text(input?.id, 'plan id', 100, /^trophy-progression-[a-f0-9]{64}$/)),
    list: input => repository.list({ limit: Math.max(1, Math.min(100, Number(input?.limit) || 25)) }),
    apply: async () => { throw codedError('TROPHY_PROGRESSION_APPLY_UNAVAILABLE', 'Live progression apply is unavailable until a version-pinned adapter proves exact timestamp write, backup, rollback and post-scan.'); },
  });
}

module.exports = {
  compareTrophies,
  createMemoryTrophyProgressionPlanRepository,
  createSqliteTrophyProgressionPlanRepository,
  createTrophyProgressionPlanner,
  normalizeCatalog,
};
