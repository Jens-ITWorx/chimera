'use strict';

const crypto = require('node:crypto');

const REQUIRED_CAPABILITIES = Object.freeze(['verify-source-bytes', 'backup-target', 'export-encrypted', 'import-encrypted', 'export-target', 'verify-target-bytes', 'rollback']);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const canonical = value => { if (Array.isArray(value)) return value.map(canonical); if (value && typeof value === 'object') return Object.keys(value).sort().reduce((result, key) => { result[key] = canonical(value[key]); return result; }, {}); return value; };
function saveError(code, message, details = {}) { return Object.assign(new Error(message), { code, ...details }); }
function account(value, label) { const result = String(value || '').trim().toLowerCase(); if (!/^[a-f0-9]{8,16}$/.test(result)) throw saveError('SAVE_RECOVERY_ACCOUNT', `${label} must be an explicit 8-16 digit hexadecimal account ID.`); return result; }
function rows(db, sql, params = {}) { const statement = db.prepare(sql); try { statement.bind(params); const output = []; while (statement.step()) output.push(statement.getAsObject()); return output; } finally { statement.free(); } }

function createSqliteSaveRecoveryRepository({ db, now = Date.now, idFactory = crypto.randomUUID } = {}) {
  if (!db?.run || !db?.prepare) throw new TypeError('A SQLite-compatible database is required.');
  const hydrateRun = row => row ? { id: row.id, planId: row.plan_id, status: row.status, backup: JSON.parse(row.backup_json), startedAt: row.started_at, completedAt: row.completed_at || null, error: row.error_message,
    steps: rows(db, 'SELECT * FROM save_recovery_run_steps WHERE run_id=@id ORDER BY ordinal', { '@id': row.id }).map(step => ({ id: step.step_id, ordinal: step.ordinal, status: step.status, inputSha256: step.input_sha256 || null, outputSha256: step.output_sha256 || null, result: JSON.parse(step.result_json), error: step.error_message })) } : null;
  return Object.freeze({
    savePlan(plan) { db.run(`INSERT INTO save_recovery_plans (id,plan_sha256,title_id,source_account_id,target_account_id,adapter_id,adapter_version,created_at,expires_at,plan_json) VALUES (@id,@hash,@title,@source,@target,@adapter,@version,@created,@expires,@json)`, { '@id': plan.id, '@hash': plan.planSha256, '@title': plan.titleId, '@source': plan.sourceAccountId, '@target': plan.targetAccountId, '@adapter': plan.adapter.id, '@version': plan.adapter.version, '@created': plan.createdAt, '@expires': plan.expiresAt, '@json': JSON.stringify(plan) }); return plan; },
    getPlan(id) { const row = rows(db, 'SELECT plan_json FROM save_recovery_plans WHERE id=@id LIMIT 1', { '@id': String(id || '') })[0]; return row ? JSON.parse(row.plan_json) : null; },
    completed(planId) { return hydrateRun(rows(db, "SELECT * FROM save_recovery_runs WHERE plan_id=@id AND status='completed' ORDER BY completed_at DESC LIMIT 1", { '@id': planId })[0]); },
    createRun(plan) { const id = `save-run-${String(idFactory()).replace(/[^A-Za-z0-9._-]/g, '')}`; const at = Number(now()); db.run('BEGIN IMMEDIATE'); try { db.run("INSERT INTO save_recovery_runs(id,plan_id,status,started_at) VALUES(@id,@plan,'running',@at)", { '@id': id, '@plan': plan.id, '@at': at }); plan.steps.forEach((step, ordinal) => db.run("INSERT INTO save_recovery_run_steps(run_id,step_id,ordinal,status,updated_at) VALUES(@run,@step,@ordinal,'pending',@at)", { '@run': id, '@step': step.id, '@ordinal': ordinal, '@at': at })); db.run('COMMIT'); } catch (error) { try { db.run('ROLLBACK'); } catch (_) {} throw error; } return hydrateRun(rows(db, 'SELECT * FROM save_recovery_runs WHERE id=@id', { '@id': id })[0]); },
    updateStep(runId, stepId, status, evidence = {}, error = '') { db.run('UPDATE save_recovery_run_steps SET status=@status,input_sha256=@input,output_sha256=@output,result_json=@result,error_message=@error,updated_at=@at WHERE run_id=@run AND step_id=@step', { '@status': status, '@input': evidence.inputSha256 || null, '@output': evidence.outputSha256 || null, '@result': JSON.stringify(evidence.result || {}), '@error': String(error).slice(0,1000), '@at': Number(now()), '@run': runId, '@step': stepId }); },
    updateRun(id, status, { backup = {}, error = '' } = {}) { const done = status === 'running' ? null : Number(now()); db.run('UPDATE save_recovery_runs SET status=@status,backup_json=@backup,completed_at=@done,error_message=@error WHERE id=@id', { '@status': status, '@backup': JSON.stringify(backup), '@done': done, '@error': String(error).slice(0,1000), '@id': id }); return hydrateRun(rows(db, 'SELECT * FROM save_recovery_runs WHERE id=@id', { '@id': id })[0]); },
    getRun(id) { return hydrateRun(rows(db, 'SELECT * FROM save_recovery_runs WHERE id=@id LIMIT 1', { '@id': id })[0]); },
  });
}

function buildSteps(resignRequired) {
  return Object.freeze([
    { id: 'verify-source', kind: 'read-only', requiresBackup: false },
    { id: 'backup-target', kind: 'backup', requiresBackup: false },
    { id: 'export-encrypted', kind: 'read-only', requiresBackup: false },
    { id: 'resign', kind: 'transform', required: resignRequired, requiresBackup: true, backupStepId: 'backup-target' },
    { id: 'import-encrypted', kind: 'mutating', requiresBackup: true, backupStepId: 'backup-target' },
    { id: 'export-target', kind: 'read-only', requiresBackup: true, backupStepId: 'backup-target' },
    { id: 'verify-target', kind: 'verification', requiresBackup: true, backupStepId: 'backup-target' },
  ]);
}

function createSaveRecoveryPlanService({ repository, now = Date.now, idFactory = crypto.randomUUID } = {}) {
  if (!repository?.savePlan || !repository?.createRun) throw new TypeError('A save recovery repository is required.');
  function createPlan({ sourceArtifact, sourceAccountId, targetAccountId, adapterStatus } = {}) {
    const source = account(sourceAccountId, 'Source account ID'); const target = account(targetAccountId, 'Target account ID');
    if (sourceArtifact?.accountId && account(sourceArtifact.accountId, 'Artifact account ID') !== source) throw saveError('SAVE_RECOVERY_ACCOUNT_MISMATCH', 'Source artifact account ID does not match the explicit source account.');
    if (!/^PPSA\d{5}$/.test(String(sourceArtifact?.titleId || '')) || !/^[a-f0-9]{64}$/.test(String(sourceArtifact?.sha256 || '')) || !Number.isSafeInteger(sourceArtifact?.sizeBytes) || sourceArtifact.sizeBytes <= 0) throw saveError('SAVE_RECOVERY_SOURCE', 'A byte-verifiable encrypted PS5 Save Vault artifact is required.');
    if (sourceArtifact.format !== 'garlic-encrypted-ps5-title') throw saveError('SAVE_RECOVERY_PROVIDER_UNSUPPORTED', 'Direct or opaque extraction providers are unavailable.');
    if (!adapterStatus?.available || !adapterStatus.id || !adapterStatus.version) throw saveError('SAVE_RECOVERY_PROVIDER_UNSUPPORTED', adapterStatus?.reason || 'A version-pinned save adapter is unavailable.');
    const capabilities = new Set(adapterStatus.capabilities || []); for (const required of REQUIRED_CAPABILITIES) if (!capabilities.has(required)) throw saveError('SAVE_RECOVERY_PROVIDER_UNSUPPORTED', `Save adapter lacks ${required}.`);
    if (source !== target && !capabilities.has('resign-explicit-account')) throw saveError('SAVE_RECOVERY_PROVIDER_UNSUPPORTED', 'Explicit-account resign capability is required.');
    const createdAt = Number(now()); const core = { schemaVersion: 1, titleId: sourceArtifact.titleId, sourceArtifact: { id: String(sourceArtifact.id || ''), sha256: sourceArtifact.sha256, sizeBytes: sourceArtifact.sizeBytes, format: sourceArtifact.format }, sourceAccountId: source, targetAccountId: target,
      adapter: { id: adapterStatus.id, version: adapterStatus.version, capabilities: [...capabilities].sort() }, createdAt, expiresAt: createdAt + 15 * 60 * 1000, steps: buildSteps(source !== target), automaticExecution: false, destructiveRestore: false, confirmationPhrase: `RESTORE SAVE ${sourceArtifact.titleId} TO ${target}` };
    const planSha256 = hash(Buffer.from(JSON.stringify(canonical(core)))); const plan = Object.freeze({ ...core, id: `save-plan-${planSha256}`, planSha256, immutable: true }); repository.savePlan(plan); return plan;
  }

  async function execute({ planId, adapter, confirmation, manualStart = false } = {}) {
    const plan = repository.getPlan(planId); if (!plan) throw saveError('SAVE_RECOVERY_PLAN', 'Save recovery plan was not found.');
    const digest = hash(Buffer.from(JSON.stringify(canonical(Object.fromEntries(Object.entries(plan).filter(([key]) => !['id','planSha256','immutable'].includes(key)))))));
    if (digest !== plan.planSha256 || Date.now() > plan.expiresAt) throw saveError('SAVE_RECOVERY_PLAN', 'Save recovery plan is changed or expired.');
    const completed = repository.completed(plan.id); if (completed) return { ...completed, idempotent: true };
    if (manualStart !== true || confirmation !== plan.confirmationPhrase) throw saveError('SAVE_RECOVERY_CONFIRMATION', 'Manual start and the exact confirmation phrase are required.');
    const status = adapter?.status?.(); if (!status?.available || status.id !== plan.adapter.id || status.version !== plan.adapter.version) throw saveError('SAVE_RECOVERY_PROVIDER_UNSUPPORTED', 'Pinned save adapter is unavailable or changed.');
    let run = repository.createRun(plan); let backup = null; let payload = null; let mutated = false; let active = null;
    const complete = (step, evidence) => repository.updateStep(run.id, step.id, 'completed', evidence);
    try {
      for (const step of plan.steps) {
        active = step; repository.updateStep(run.id, step.id, 'running');
        if (step.id === 'verify-source') { const evidence = await adapter.verifySource(plan.sourceArtifact); if (evidence.sha256 !== plan.sourceArtifact.sha256 || evidence.sizeBytes !== plan.sourceArtifact.sizeBytes) throw saveError('SAVE_RECOVERY_HASH_MISMATCH', 'Source bytes do not match the frozen Save Vault artifact.'); complete(step, { outputSha256: evidence.sha256, result: { sizeBytes: evidence.sizeBytes } }); }
        if (step.id === 'backup-target') { backup = await adapter.backupTarget({ titleId: plan.titleId, targetAccountId: plan.targetAccountId }); if (!backup?.bytes || hash(backup.bytes) !== backup.sha256) throw saveError('SAVE_RECOVERY_BACKUP', 'Target backup failed byte verification.'); complete(step, { outputSha256: backup.sha256, result: { sizeBytes: backup.bytes.length, verified: true } }); }
        if (step.id === 'export-encrypted') { payload = await adapter.exportEncrypted(plan.sourceArtifact); const digest = hash(payload); if (digest !== plan.sourceArtifact.sha256) throw saveError('SAVE_RECOVERY_HASH_MISMATCH', 'Encrypted export differs from the frozen source hash.'); complete(step, { outputSha256: digest, result: { sizeBytes: payload.length } }); }
        if (step.id === 'resign') { const inputSha256 = hash(payload); if (step.required) { const resigned = await adapter.resign(payload, { sourceAccountId: plan.sourceAccountId, targetAccountId: plan.targetAccountId }); if (account(resigned.accountId, 'Resigned account ID') !== plan.targetAccountId) throw saveError('SAVE_RECOVERY_ACCOUNT_MISMATCH', 'Resigned save does not target the explicit account.'); payload = Buffer.from(resigned.bytes); } complete(step, { inputSha256, outputSha256: hash(payload), result: { required: step.required, targetAccountId: plan.targetAccountId } }); }
        if (step.id === 'import-encrypted') { if (!backup) throw saveError('SAVE_RECOVERY_BACKUP', 'Verified target backup is missing.'); mutated = true; const result = await adapter.importEncrypted(payload, { titleId: plan.titleId, targetAccountId: plan.targetAccountId }); if (account(result.accountId, 'Imported account ID') !== plan.targetAccountId) throw saveError('SAVE_RECOVERY_ACCOUNT_MISMATCH', 'Imported save account does not match the explicit target.'); complete(step, { inputSha256: hash(payload), result: { imported: true, accountId: plan.targetAccountId } }); }
        if (step.id === 'export-target') { const output = await adapter.exportTarget({ titleId: plan.titleId, targetAccountId: plan.targetAccountId }); payload = Buffer.from(output); complete(step, { outputSha256: hash(payload), result: { sizeBytes: payload.length } }); }
        if (step.id === 'verify-target') { const evidence = await adapter.verifyTarget(payload, { titleId: plan.titleId, targetAccountId: plan.targetAccountId }); if (!evidence?.verified || evidence.sha256 !== hash(payload)) throw saveError('SAVE_RECOVERY_HASH_MISMATCH', 'Post-import target bytes did not verify.'); complete(step, { inputSha256: hash(payload), outputSha256: evidence.sha256, result: { verified: true } }); }
        active = null;
      }
      run = repository.updateRun(run.id, 'completed', { backup: { sha256: backup.sha256, sizeBytes: backup.bytes.length } }); return { ...run, idempotent: false };
    } catch (error) {
      if (active) repository.updateStep(run.id, active.id, 'failed', {}, error.message); let rollbackStatus = 'not-required';
      if (mutated && backup) { rollbackStatus = 'rollback-failed'; try { await adapter.restoreBackup(backup, { titleId: plan.titleId, targetAccountId: plan.targetAccountId }); const restored = await adapter.exportTarget({ titleId: plan.titleId, targetAccountId: plan.targetAccountId }); if (hash(restored) !== backup.sha256) throw new Error('Restored target bytes do not match backup.'); rollbackStatus = 'rolled-back'; } catch (_) {} }
      const statusName = rollbackStatus === 'rolled-back' ? 'rolled_back' : rollbackStatus === 'rollback-failed' ? 'rollback_failed' : 'failed'; repository.updateRun(run.id, statusName, { backup: backup ? { sha256: backup.sha256, sizeBytes: backup.bytes.length } : {}, error: error.message });
      throw saveError(error.code || 'SAVE_RECOVERY_FAILED', error.message, { runId: run.id, rollbackStatus });
    }
  }
  return Object.freeze({ createPlan, execute });
}

function createSaveRecoverySimulator({ sourceBytes, targetBytes, sourceAccountId, targetAccountId, failAt = '', sourceHashMismatch = false, accountMismatch = false } = {}) {
  let target = Buffer.from(targetBytes || 'existing-target'); let mutations = 0;
  const status = Object.freeze({ id: 'save-recovery-simulator', version: '1.0.0', available: true, capabilities: [...REQUIRED_CAPABILITIES, 'resign-explicit-account'] });
  const failed = new Set();
  const fail = step => { if (failAt === step && !failed.has(step)) { failed.add(step); throw new Error(`Injected ${step} failure.`); } };
  return Object.freeze({ status: () => status,
    async verifySource() { fail('verify-source'); const bytes = Buffer.from(sourceBytes); return { sha256: sourceHashMismatch ? '0'.repeat(64) : hash(bytes), sizeBytes: bytes.length }; },
    async backupTarget() { fail('backup-target'); const bytes = Buffer.from(target); return { bytes, sha256: hash(bytes) }; },
    async exportEncrypted() { fail('export-encrypted'); return Buffer.from(sourceBytes); },
    async resign(bytes) { fail('resign'); return { bytes: Buffer.from(bytes), accountId: accountMismatch ? sourceAccountId : targetAccountId }; },
    async importEncrypted(bytes) { mutations += 1; target = Buffer.from(bytes); fail('import-encrypted'); return { accountId: accountMismatch ? sourceAccountId : targetAccountId }; },
    async exportTarget() { fail('export-target'); return Buffer.from(target); },
    async verifyTarget(bytes) { fail('verify-target'); return { verified: true, sha256: hash(bytes) }; },
    async restoreBackup(backup) { target = Buffer.from(backup.bytes); }, metrics: () => ({ mutations, target: Buffer.from(target) }),
  });
}

function createUnsupportedDirectSaveExtractionProvider() { const status = Object.freeze({ id: 'direct-system-backup-extraction', version: 'unbound', available: false, capabilities: [], reason: 'No byte-verifiable direct system-backup save extraction contract is available.' }); return Object.freeze({ status: () => status, extract: async () => { throw saveError('SAVE_RECOVERY_PROVIDER_UNSUPPORTED', status.reason); } }); }

module.exports = { REQUIRED_CAPABILITIES, createSaveRecoveryPlanService, createSaveRecoverySimulator, createSqliteSaveRecoveryRepository, createUnsupportedDirectSaveExtractionProvider };