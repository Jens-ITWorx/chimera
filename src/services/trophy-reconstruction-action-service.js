'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ACTION_CAPABILITIES = Object.freeze(['local-trophy-reconstruction', 'verified-backup', 'post-verification', 'preserve-exact-timestamp']);

function codedError(code, message, details = {}) { return Object.assign(new Error(message), { code, ...details }); }
function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function text(value, label, max, required = false, pattern = null) {
  const result = String(value ?? '').trim();
  if ((required && !result) || result.length > max || /[\u0000-\u001f]/.test(result) || (result && pattern && !pattern.test(result))) throw codedError('TROPHY_ACTION_SCHEMA', `${label} is invalid.`);
  return result;
}
function itemKey(item) { return [String(item.npCommunicationId || '').toUpperCase(), String(item.platform || '').toUpperCase(), String(item.service || '').toLowerCase(), String(item.groupId || ''), Number(item.trophyId)].join(':'); }
function rows(db, sql, params = {}) {
  const statement = db.prepare(sql);
  try { statement.bind(params); const output = []; while (statement.step()) output.push(statement.getAsObject()); return output; }
  finally { statement.free(); }
}
function within(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function artifactName(value) { return text(value, 'backup artifact name', 128, true, /^[A-Za-z0-9][A-Za-z0-9._-]*$/); }

function createSqliteTrophyActionRepository({ db, now = Date.now, idFactory = crypto.randomUUID } = {}) {
  if (!db?.run || !db?.prepare) throw new TypeError('A SQLite-compatible database is required.');
  const hydrateBackup = row => row ? { ...JSON.parse(row.manifest_json), id: row.id, manifestSha256: row.manifest_sha256, relativeDirectory: row.relative_directory, immutable: true } : null;
  const hydrateRun = row => {
    if (!row) return null;
    const items = rows(db, 'SELECT * FROM trophy_reconstruction_run_items WHERE run_id = @id ORDER BY ordinal', { '@id': row.id }).map(item => ({ key: item.item_key, ordinal: item.ordinal, status: item.status, item: JSON.parse(item.item_json), result: JSON.parse(item.result_json), error: item.error_message }));
    return { id: row.id, planId: row.plan_id, planSha256: row.plan_sha256, backupId: row.backup_id, status: row.status, startedAt: row.started_at, completedAt: row.completed_at || null, error: row.error_message, items };
  };
  return Object.freeze({
    saveBackup(manifest) {
      const existing = rows(db, 'SELECT * FROM trophy_reconstruction_backups WHERE manifest_sha256 = @hash LIMIT 1', { '@hash': manifest.manifestSha256 })[0];
      if (existing) return hydrateBackup(existing);
      db.run(`INSERT INTO trophy_reconstruction_backups (id, plan_id, manifest_sha256, adapter_id, adapter_version, created_at, relative_directory, manifest_json)
        VALUES (@id, @plan, @hash, @adapter, @version, @created, @directory, @json)`, {
        '@id': manifest.id, '@plan': manifest.planId, '@hash': manifest.manifestSha256, '@adapter': manifest.adapter.id, '@version': manifest.adapter.version,
        '@created': manifest.createdAt, '@directory': manifest.relativeDirectory, '@json': JSON.stringify(manifest),
      });
      return hydrateBackup(rows(db, 'SELECT * FROM trophy_reconstruction_backups WHERE id = @id', { '@id': manifest.id })[0]);
    },
    getBackup(id) { return hydrateBackup(rows(db, 'SELECT * FROM trophy_reconstruction_backups WHERE id = @id LIMIT 1', { '@id': String(id || '') })[0]); },
    createRun(plan, backup) {
      const startedAt = Number(now());
      const id = text(idFactory(), 'run id', 100, true, /^[A-Za-z0-9._-]+$/);
      db.run('BEGIN IMMEDIATE');
      try {
        db.run(`INSERT INTO trophy_reconstruction_runs (id, plan_id, plan_sha256, backup_id, status, started_at) VALUES (@id, @plan, @hash, @backup, 'prepared', @started)`, { '@id': id, '@plan': plan.id, '@hash': plan.planSha256, '@backup': backup.id, '@started': startedAt });
        plan.items.forEach((item, ordinal) => db.run(`INSERT INTO trophy_reconstruction_run_items (run_id, item_key, ordinal, status, item_json, updated_at) VALUES (@run, @key, @ordinal, 'pending', @item, @updated)`, { '@run': id, '@key': itemKey(item), '@ordinal': ordinal, '@item': JSON.stringify(item), '@updated': startedAt }));
        db.run('COMMIT');
      } catch (error) { try { db.run('ROLLBACK'); } catch (_) {} throw error; }
      return hydrateRun(rows(db, 'SELECT * FROM trophy_reconstruction_runs WHERE id = @id', { '@id': id })[0]);
    },
    updateRun(id, status, error = '') {
      const completed = ['completed', 'failed', 'rolled_back', 'rollback_failed'].includes(status) ? Number(now()) : null;
      db.run('UPDATE trophy_reconstruction_runs SET status = @status, completed_at = @completed, error_message = @error WHERE id = @id', { '@status': status, '@completed': completed, '@error': text(error, 'run error', 1000), '@id': id });
      return hydrateRun(rows(db, 'SELECT * FROM trophy_reconstruction_runs WHERE id = @id', { '@id': id })[0]);
    },
    updateItem(runId, key, status, result = {}, error = '') {
      db.run('UPDATE trophy_reconstruction_run_items SET status = @status, result_json = @result, error_message = @error, updated_at = @updated WHERE run_id = @run AND item_key = @key', { '@status': status, '@result': JSON.stringify(result || {}), '@error': text(error, 'item error', 1000), '@updated': Number(now()), '@run': runId, '@key': key });
    },
    getRun(id) { return hydrateRun(rows(db, 'SELECT * FROM trophy_reconstruction_runs WHERE id = @id LIMIT 1', { '@id': String(id || '') })[0]); },
    findCompleted(planId) { return hydrateRun(rows(db, "SELECT * FROM trophy_reconstruction_runs WHERE plan_id = @plan AND status = 'completed' ORDER BY completed_at DESC LIMIT 1", { '@plan': String(planId || '') })[0]); },
    listRuns(planId) { return rows(db, 'SELECT * FROM trophy_reconstruction_runs WHERE plan_id = @plan ORDER BY started_at, id', { '@plan': String(planId || '') }).map(hydrateRun); },
  });
}

function createTrophyBackupService({ repository, backupRoot, now = Date.now, idFactory = crypto.randomUUID, maxFiles = 64, maxBytes = 32 * 1024 * 1024 }) {
  if (!repository?.saveBackup || !repository?.getBackup) throw new TypeError('A trophy action repository is required.');
  const root = path.resolve(backupRoot);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  function load(record) {
    if (!record?.immutable || !within(root, path.join(root, record.relativeDirectory))) throw codedError('TROPHY_BACKUP_INVALID', 'Backup record is invalid.');
    const directory = path.join(root, record.relativeDirectory);
    const manifestPath = path.join(directory, 'manifest.json');
    const manifestBytes = fs.readFileSync(manifestPath);
    if (hash(manifestBytes) !== record.manifestSha256) throw codedError('TROPHY_BACKUP_INVALID', 'Backup manifest hash mismatch.');
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    const artifacts = manifest.artifacts.map(entry => {
      const file = path.join(directory, entry.name);
      if (!within(directory, file)) throw codedError('TROPHY_BACKUP_INVALID', 'Backup artifact escaped its directory.');
      const content = fs.readFileSync(file);
      if (content.length !== entry.bytes || hash(content) !== entry.sha256) throw codedError('TROPHY_BACKUP_INVALID', `Backup artifact ${entry.name} failed verification.`);
      return { name: entry.name, bytes: content, sha256: entry.sha256 };
    });
    return { manifest, artifacts, verified: true };
  }
  return Object.freeze({
    async create(plan, adapter) {
      let artifacts;
      try { artifacts = await adapter.captureBackupArtifacts(plan); } catch (error) { throw codedError('TROPHY_BACKUP_FAILED', `Backup capture failed: ${error.message}`); }
      if (!Array.isArray(artifacts) || !artifacts.length || artifacts.length > maxFiles) throw codedError('TROPHY_BACKUP_FAILED', 'Backup artifact count is invalid.');
      const relativeDirectory = `${text(plan.id, 'plan id', 140, true, /^[A-Za-z0-9._-]+$/)}-${text(idFactory(), 'backup nonce', 80, true, /^[A-Za-z0-9._-]+$/)}`;
      const directory = path.join(root, relativeDirectory);
      if (!within(root, directory)) throw codedError('TROPHY_BACKUP_FAILED', 'Backup directory is invalid.');
      fs.mkdirSync(directory, { recursive: false, mode: 0o700 });
      let totalBytes = 0;
      const entries = [];
      for (const artifact of artifacts) {
        const name = artifactName(artifact?.name);
        const content = Buffer.isBuffer(artifact?.bytes) ? artifact.bytes : Buffer.from(artifact?.bytes || '');
        totalBytes += content.length;
        if (!content.length || totalBytes > maxBytes || entries.some(entry => entry.name === name)) throw codedError('TROPHY_BACKUP_FAILED', 'Backup artifact payload is invalid or exceeds quota.');
        fs.writeFileSync(path.join(directory, name), content, { flag: 'wx', mode: 0o600 });
        entries.push({ name, bytes: content.length, sha256: hash(content) });
      }
      const core = { schemaVersion: 1, planId: plan.id, planSha256: plan.planSha256, adapter: { id: plan.adapter.id, version: plan.adapter.version }, createdAt: Number(now()), relativeDirectory, artifacts: entries.sort((a, b) => a.name.localeCompare(b.name)) };
      const manifestBytes = Buffer.from(`${JSON.stringify(core)}\n`, 'utf8');
      const manifestSha256 = hash(manifestBytes);
      fs.writeFileSync(path.join(directory, 'manifest.json'), manifestBytes, { flag: 'wx', mode: 0o600 });
      const record = repository.saveBackup({ ...core, id: `trophy-backup-${manifestSha256}`, manifestSha256 });
      load(record);
      return record;
    },
    load(id) {
      const record = typeof id === 'string' ? repository.getBackup(id) : id;
      return load(record);
    },
  });
}

function verifyPostScan(plan, result) {
  if (!result || !Array.isArray(result.items)) throw codedError('TROPHY_POST_SCAN_FAILED', 'Post-scan returned no exact trophy evidence.');
  const observed = new Map(result.items.map(item => [itemKey(item), item]));
  for (const item of plan.items) {
    const evidence = observed.get(itemKey(item));
    if (!evidence || evidence.earned !== true || evidence.earnedDateTime !== item.sourceEarnedDateTime) throw codedError('TROPHY_POST_SCAN_FAILED', `Post-scan did not confirm ${itemKey(item)} with its exact timestamp.`);
  }
  return { verified: true, itemCount: plan.items.length };
}

function createTrophyReconstructionActionService({ repository, backupService, planValidator, now = Date.now }) {
  if (!repository?.createRun || !repository?.findCompleted || !repository?.updateRun || !repository?.updateItem) throw new TypeError('A trophy action repository is required.');
  if (!backupService?.create || !backupService?.load) throw new TypeError('A trophy backup service is required.');
  if (typeof planValidator !== 'function') throw new TypeError('A frozen plan validator is required.');
  return Object.freeze({
    async execute({ plan, currentEvidence, adapter, confirmation } = {}) {
      if (!plan?.immutable || !/^[a-f0-9]{64}$/.test(String(plan.planSha256 || '')) || plan.requiredBackup?.status !== 'required') throw codedError('TROPHY_ACTION_PLAN', 'Only an immutable backup-gated trophy plan is accepted.');
      const completed = repository.findCompleted(plan.id);
      if (completed) return { ...completed, idempotent: true, skippedItems: plan.items.length };
      const validation = await planValidator(plan, currentEvidence);
      if (!validation?.valid) throw codedError('TROPHY_ACTION_PLAN', 'Frozen trophy plan is no longer valid.', { reasons: validation?.reasons || [] });
      const status = adapter?.status?.();
      if (!status?.available || status.id !== plan.adapter.id || status.version !== plan.adapter.version) throw codedError('TROPHY_ADAPTER_UNSUPPORTED', status?.reason || 'The pinned local trophy adapter is unavailable.');
      if (status.timestampPolicy !== 'preserve_exact' || plan.adapter.timestampPolicy !== 'preserve_exact') throw codedError('TROPHY_TIMESTAMP_UNSUPPORTED', 'Exact historical timestamp preservation is required.');
      for (const capability of ACTION_CAPABILITIES) if (!status.capabilities?.includes(capability)) throw codedError('TROPHY_ADAPTER_UNSUPPORTED', `Adapter lacks ${capability}.`);
      if (confirmation !== `RECONSTRUCT LOCAL TROPHIES ${plan.items.length}`) throw codedError('TROPHY_ACTION_CONFIRMATION', 'Exact local reconstruction confirmation is required.');
      await adapter.preflight(plan);
      const backup = await backupService.create(plan, adapter);
      let run = repository.createRun(plan, backup);
      repository.updateRun(run.id, 'applying');
      let activeItem = null;
      try {
        for (let ordinal = 0; ordinal < plan.items.length; ordinal += 1) {
          const item = plan.items[ordinal];
          activeItem = item;
          const key = itemKey(item);
          repository.updateItem(run.id, key, 'applying');
          const applied = await adapter.applyItem(item, { plan, ordinal });
          repository.updateItem(run.id, key, 'applied', applied);
          const verified = await adapter.verifyItem(item, { plan, ordinal });
          if (!verified?.verified || verified.earnedDateTime !== item.sourceEarnedDateTime) throw codedError('TROPHY_ITEM_VERIFY_FAILED', `Exact verification failed for ${key}.`);
          repository.updateItem(run.id, key, 'verified', verified);
          activeItem = null;
        }
        repository.updateRun(run.id, 'verifying');
        const postVerification = verifyPostScan(plan, await adapter.postScan(plan));
        run = repository.updateRun(run.id, 'completed');
        return { ...run, postVerification, idempotent: false };
      } catch (error) {
        if (activeItem) repository.updateItem(run.id, itemKey(activeItem), 'failed', {}, error.message);
        repository.updateRun(run.id, 'failed', error.message);
        let rollbackStatus = 'rollback_failed';
        try {
          const loaded = backupService.load(backup.id);
          await adapter.restoreBackup(loaded, plan);
          if (!await adapter.verifyBackupRestored(loaded, plan)) throw new Error('Restored backup did not verify.');
          rollbackStatus = 'rolled_back';
          repository.updateRun(run.id, rollbackStatus, error.message);
        } catch (rollbackError) {
          repository.updateRun(run.id, rollbackStatus, `${error.message}; rollback: ${rollbackError.message}`);
        }
        throw codedError('TROPHY_ACTION_FAILED', error.message, { runId: run.id, rollbackStatus });
      }
    },
  });
}

function createTrophyReconstructionSimulator({ initialItems = [], failAtItem = '', backupFailure = false, postScanMismatch = false, timestampPolicy = 'preserve_exact', id = 'simulated-local-adapter', version = '1.0.0' } = {}) {
  const state = new Map(initialItems.map(item => [itemKey(item), { ...item }]));
  let applyCalls = 0;
  let restoredExpected = null;
  const serializedState = () => JSON.stringify([...state.entries()].sort(([a], [b]) => a.localeCompare(b)));
  const loadState = bytes => {
    const parsed = JSON.parse(Buffer.from(bytes).toString('utf8'));
    state.clear();
    for (const [key, value] of parsed) state.set(key, value);
  };
  return Object.freeze({
    status() { return { id, version, available: true, simulated: true, timestampPolicy, capabilities: ACTION_CAPABILITIES }; },
    async preflight(plan) { if (!plan.items.length) throw new Error('Plan has no items.'); return { ready: true }; },
    async captureBackupArtifacts() { if (backupFailure) throw new Error('Injected backup failure.'); return [{ name: 'trophy-state.json', bytes: Buffer.from(serializedState()) }]; },
    async applyItem(item) {
      applyCalls += 1;
      if (failAtItem && itemKey(item) === failAtItem) throw new Error(`Injected failure for ${failAtItem}.`);
      if (timestampPolicy !== 'preserve_exact') throw new Error('Simulator cannot preserve the exact timestamp.');
      state.set(itemKey(item), { npCommunicationId: item.npCommunicationId, platform: item.platform, service: item.service, groupId: item.groupId, trophyId: item.trophyId, earned: true, earnedDateTime: item.sourceEarnedDateTime });
      return { applied: true };
    },
    async verifyItem(item) { const value = state.get(itemKey(item)); return { verified: value?.earned === true && value?.earnedDateTime === item.sourceEarnedDateTime, earnedDateTime: value?.earnedDateTime || null }; },
    async postScan() {
      const items = [...state.values()].map(item => ({ ...item }));
      if (postScanMismatch && items.length) items[0].earnedDateTime = '2000-01-01T00:00:00.000Z';
      return { coverage: 'complete', items };
    },
    async restoreBackup(backup) { const artifact = backup.artifacts.find(item => item.name === 'trophy-state.json'); if (!artifact) throw new Error('Backup state artifact is missing.'); loadState(artifact.bytes); restoredExpected = artifact.bytes.toString('utf8'); },
    async verifyBackupRestored() { return restoredExpected != null && serializedState() === restoredExpected; },
    state() { return JSON.parse(serializedState()); },
    metrics() { return { applyCalls }; },
  });
}

function createUnsupportedLiveTrophyAdapter({ reason = 'No stable version-pinned local trophy reconstruction protocol is available.' } = {}) {
  const status = Object.freeze({ id: 'live-local-trophy-adapter', version: 'unbound', available: false, simulated: false, timestampPolicy: 'unsupported', capabilities: [], reason: text(reason, 'unsupported reason', 500, true) });
  const unavailable = async () => { throw codedError('TROPHY_ADAPTER_UNSUPPORTED', status.reason); };
  return Object.freeze({ status: () => status, preflight: unavailable, captureBackupArtifacts: unavailable, applyItem: unavailable, verifyItem: unavailable, postScan: unavailable, restoreBackup: unavailable, verifyBackupRestored: unavailable });
}

module.exports = { ACTION_CAPABILITIES, createSqliteTrophyActionRepository, createTrophyBackupService, createTrophyReconstructionActionService, createTrophyReconstructionSimulator, createUnsupportedLiveTrophyAdapter, verifyPostScan };