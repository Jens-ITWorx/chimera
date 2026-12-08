'use strict';

const crypto = require('node:crypto');

const TIMESTAMP_POLICIES = Object.freeze(['preserve_exact', 'preserve_date_only', 'current_time_only', 'unsupported']);
const REQUIRED_CAPABILITIES = Object.freeze(['local-trophy-reconstruction', 'verified-backup', 'post-verification', 'preserve-exact-timestamp']);

function codedError(code, message, details = {}) { return Object.assign(new Error(message), { code, ...details }); }
function text(value, label, max, required = false, pattern = null) {
  const result = String(value ?? '').trim();
  if ((required && !result) || result.length > max || /[\u0000-\u001f]/.test(result) || (result && pattern && !pattern.test(result))) throw codedError('TROPHY_PLAN_SCHEMA', `${label} is invalid.`);
  return result;
}
function hash(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function rows(db, sql, params = {}) {
  const statement = db.prepare(sql);
  try { statement.bind(params); const output = []; while (statement.step()) output.push(statement.getAsObject()); return output; }
  finally { statement.free(); }
}
function selectionKey(value) {
  return [String(value.npCommunicationId || '').toUpperCase(), String(value.platform || '').toUpperCase(), String(value.service || '').toLowerCase(), String(value.groupId || ''), Number(value.trophyId)].join(':');
}
function requireSnapshot(record, kind) {
  if (!record || record.immutable !== true || !record.id || !/^[a-f0-9]{64}$/.test(String(record.canonicalSha256 || ''))) throw codedError('TROPHY_PLAN_SNAPSHOT', `${kind} snapshot is not immutable evidence.`);
  return record;
}
function normalizeAdapter(input = {}) {
  const timestampPolicy = text(input.timestampPolicy, 'timestamp policy', 32, true);
  if (!TIMESTAMP_POLICIES.includes(timestampPolicy)) throw codedError('TROPHY_PLAN_ADAPTER', 'Adapter timestamp policy is invalid.');
  const capabilities = [...new Set((Array.isArray(input.capabilities) ? input.capabilities : []).map(item => text(item, 'adapter capability', 64, true)))].sort();
  const firmwares = [...new Set((Array.isArray(input.firmwares) ? input.firmwares : []).map(item => text(item, 'adapter firmware', 32, true)))].sort();
  const services = [...new Set((Array.isArray(input.services) ? input.services : []).map(item => text(item, 'adapter service', 16, true)))].sort();
  return {
    id: text(input.id, 'adapter id', 64, true, /^[A-Za-z0-9][A-Za-z0-9._-]*$/),
    version: text(input.version, 'adapter version', 64, true),
    timestampPolicy,
    capabilities,
    firmwares,
    services,
  };
}
function normalizeSelection(value) {
  const trophyId = Number(value?.trophyId);
  if (!Number.isSafeInteger(trophyId) || trophyId < 0 || trophyId > 99999) throw codedError('TROPHY_PLAN_ARBITRARY_ID', 'Selected trophy ID is invalid.');
  return {
    npCommunicationId: text(value.npCommunicationId, 'npCommunicationId', 64, true, /^[A-Z0-9._-]+$/i).toUpperCase(),
    platform: text(value.platform, 'platform', 8, true).toUpperCase(),
    service: text(value.service, 'service', 16, true).toLowerCase(),
    groupId: text(value.groupId, 'groupId', 64, true, /^[A-Za-z0-9._-]+$/),
    trophyId,
  };
}

function createSqliteTrophyPlanRepository({ db }) {
  if (!db?.run || !db?.prepare) throw new TypeError('A SQLite-compatible database is required.');
  const hydrate = row => row ? { ...JSON.parse(row.plan_json), immutable: true } : null;
  return Object.freeze({
    save(plan) {
      const existing = rows(db, 'SELECT * FROM trophy_reconstruction_plans WHERE idempotency_key = @key LIMIT 1', { '@key': plan.idempotencyKey })[0];
      if (existing) return hydrate(existing);
      db.run(`INSERT INTO trophy_reconstruction_plans
        (id, plan_sha256, idempotency_key, psn_snapshot_id, psn_snapshot_hash, local_snapshot_id, local_snapshot_hash, mapping_id, mapping_revision, mapping_state_hash, context_hash, adapter_id, adapter_version, timestamp_policy, created_at, expires_at, item_count, plan_json)
        VALUES (@id, @planHash, @key, @psnId, @psnHash, @localId, @localHash, @mappingId, @mappingRevision, @mappingState, @context, @adapterId, @adapterVersion, @timestampPolicy, @created, @expires, @count, @json)`, {
        '@id': plan.id, '@planHash': plan.planSha256, '@key': plan.idempotencyKey, '@psnId': plan.psnSnapshot.id, '@psnHash': plan.psnSnapshot.sha256,
        '@localId': plan.localSnapshot.id, '@localHash': plan.localSnapshot.sha256, '@mappingId': plan.mapping.id, '@mappingRevision': plan.mapping.revision,
        '@mappingState': plan.mapping.stateHash, '@context': plan.contextHash, '@adapterId': plan.adapter.id, '@adapterVersion': plan.adapter.version,
        '@timestampPolicy': plan.adapter.timestampPolicy, '@created': plan.createdAt, '@expires': plan.expiresAt, '@count': plan.items.length, '@json': JSON.stringify(plan),
      });
      return hydrate(rows(db, 'SELECT * FROM trophy_reconstruction_plans WHERE id = @id', { '@id': plan.id })[0]);
    },
    get(value) { return hydrate(rows(db, 'SELECT * FROM trophy_reconstruction_plans WHERE id = @value OR plan_sha256 = @value OR idempotency_key = @value LIMIT 1', { '@value': String(value || '') })[0]); },
    list() { return rows(db, 'SELECT * FROM trophy_reconstruction_plans ORDER BY created_at DESC, id').map(hydrate); },
  });
}

function createTrophyReconstructionPlanService({ repository, now = Date.now, maxTtlMs = 24 * 60 * 60 * 1000 }) {
  if (!repository?.save || !repository?.get || !repository?.list) throw new TypeError('A trophy plan repository is required.');
  function assess({ psnSnapshot, localSnapshot, diff, selections, adapter } = {}) {
    const psn = requireSnapshot(psnSnapshot, 'PSN');
    const local = requireSnapshot(localSnapshot, 'local');
    const normalizedAdapter = normalizeAdapter(adapter);
    const reasons = [];
    if (!diff?.readOnly || diff.psnSnapshotId !== psn.id || diff.localSnapshotId !== local.id) reasons.push('DIFF_SNAPSHOT_MISMATCH');
    if (!diff?.mappingExact || !diff.mappingId || !Number.isSafeInteger(diff.mappingRevision)) reasons.push('ACCOUNT_MAPPING_NOT_EXACT');
    if (local.snapshot?.coverage?.status !== 'complete' || local.snapshot?.coverage?.canConcludeAbsence !== true) reasons.push('LOCAL_COVERAGE_INCOMPLETE');
    if (normalizedAdapter.timestampPolicy !== 'preserve_exact') reasons.push('TIMESTAMP_POLICY_UNSUPPORTED');
    for (const capability of REQUIRED_CAPABILITIES) if (!normalizedAdapter.capabilities.includes(capability)) reasons.push(`ADAPTER_CAPABILITY_MISSING:${capability}`);
    if (!normalizedAdapter.firmwares.includes(local.snapshot?.provider?.firmware)) reasons.push('ADAPTER_FIRMWARE_UNSUPPORTED');
    if (!Array.isArray(selections) || !selections.length) reasons.push('NO_ITEMS_SELECTED');
    const normalizedSelections = (Array.isArray(selections) ? selections : []).map(normalizeSelection);
    if (new Set(normalizedSelections.map(selectionKey)).size !== normalizedSelections.length) reasons.push('DUPLICATE_SELECTION');
    const diffIndex = new Map((diff?.items || []).map(item => [selectionKey(item), item]));
    const items = [];
    for (const selection of normalizedSelections) {
      const evidence = diffIndex.get(selectionKey(selection));
      if (!evidence) { reasons.push(`ARBITRARY_TROPHY_ID:${selectionKey(selection)}`); continue; }
      if (!normalizedAdapter.services.includes(selection.service)) reasons.push(`ADAPTER_SERVICE_UNSUPPORTED:${selection.service}`);
      if (evidence.state !== 'psn_only') reasons.push(`STATE_NOT_PSN_ONLY:${selectionKey(selection)}`);
      if (evidence.sourceEarned !== true) reasons.push(`SOURCE_NOT_EARNED:${selectionKey(selection)}`);
      if (!evidence.exactAccountMapping || !evidence.exactTitleMapping || !evidence.exactTrophyMapping) reasons.push(`MAPPING_NOT_EXACT:${selectionKey(selection)}`);
      if (!evidence.sourceEarnedDateTime) reasons.push(`SOURCE_TIMESTAMP_MISSING:${selectionKey(selection)}`);
      items.push({
        ...selection,
        sourceEarned: evidence.sourceEarned === true,
        sourceEarnedDateTime: evidence.sourceEarnedDateTime || null,
        expectedLocalPreState: { earned: false },
        postVerification: { groupId: selection.groupId, trophyId: selection.trophyId, earned: true, earnedDateTime: evidence.sourceEarnedDateTime || null },
      });
    }
    return { eligible: reasons.length === 0, reasons: [...new Set(reasons)].sort(), psn, local, diff, adapter: normalizedAdapter, items };
  }

  return Object.freeze({
    assess,
    create(input = {}) {
      const assessment = assess(input);
      if (!assessment.eligible) throw codedError('TROPHY_PLAN_INELIGIBLE', 'Trophy reconstruction plan is not eligible.', { reasons: assessment.reasons });
      const createdAt = Number(now());
      const ttlMs = Number(input.ttlMs ?? 60 * 60 * 1000);
      if (!Number.isSafeInteger(createdAt) || createdAt <= 0 || !Number.isSafeInteger(ttlMs) || ttlMs < 60000 || ttlMs > maxTtlMs) throw codedError('TROPHY_PLAN_EXPIRY', 'Plan expiration is invalid.');
      const { psn, local, diff, adapter, items } = assessment;
      const frozenItems = [...items].sort((a, b) => selectionKey(a).localeCompare(selectionKey(b)));
      const idempotencyKey = hash({ psn: psn.canonicalSha256, local: local.canonicalSha256, mapping: diff.mappingStateHash, context: diff.contextHash, adapter, items: frozenItems });
      const core = {
        schemaVersion: 1,
        idempotencyKey,
        psnSnapshot: { id: psn.id, sha256: psn.canonicalSha256 },
        localSnapshot: { id: local.id, sha256: local.canonicalSha256 },
        mapping: { id: diff.mappingId, revision: diff.mappingRevision, stateHash: diff.mappingStateHash },
        contextHash: diff.contextHash,
        adapter,
        items: frozenItems,
        timestampPolicy: adapter.timestampPolicy,
        requiredBackup: { status: 'required', artifactRequired: true },
        createdAt,
        expiresAt: createdAt + ttlMs,
      };
      const planSha256 = hash(core);
      return repository.save({ ...core, id: `trophy-plan-${planSha256}`, planSha256 });
    },
    validate(plan, current = {}) {
      const reasons = [];
      if (!plan?.immutable || !/^[a-f0-9]{64}$/.test(String(plan.planSha256 || ''))) reasons.push('PLAN_NOT_IMMUTABLE');
      if (Number(now()) >= Number(plan?.expiresAt)) reasons.push('PLAN_EXPIRED');
      if (current.psnSnapshot?.canonicalSha256 !== plan?.psnSnapshot?.sha256 || current.psnSnapshot?.id !== plan?.psnSnapshot?.id) reasons.push('SOURCE_SNAPSHOT_CHANGED');
      if (current.localSnapshot?.canonicalSha256 !== plan?.localSnapshot?.sha256 || current.localSnapshot?.id !== plan?.localSnapshot?.id) reasons.push('LOCAL_SNAPSHOT_CHANGED');
      if (current.diff?.contextHash !== plan?.contextHash || current.diff?.mappingStateHash !== plan?.mapping?.stateHash || current.diff?.mappingRevision !== plan?.mapping?.revision) reasons.push('MAPPING_OR_DIFF_CHANGED');
      let adapter;
      try { adapter = normalizeAdapter(current.adapter); } catch (_) { adapter = null; }
      if (!adapter || hash(adapter) !== hash(plan?.adapter)) reasons.push('ADAPTER_CHANGED');
      const currentItems = new Map((current.diff?.items || []).map(item => [selectionKey(item), item]));
      for (const item of plan?.items || []) {
        const evidence = currentItems.get(selectionKey(item));
        if (!evidence || evidence.state !== 'psn_only' || evidence.sourceEarned !== true || evidence.sourceEarnedDateTime !== item.sourceEarnedDateTime) reasons.push(`ITEM_EVIDENCE_CHANGED:${selectionKey(item)}`);
      }
      return { valid: reasons.length === 0, reasons: [...new Set(reasons)].sort(), planId: plan?.id || null };
    },
  });
}

module.exports = { REQUIRED_CAPABILITIES, TIMESTAMP_POLICIES, createSqliteTrophyPlanRepository, createTrophyReconstructionPlanService };