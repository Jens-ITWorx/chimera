'use strict';

const crypto = require('crypto');
const { createStorageInventoryService } = require('./storage-inventory-service');
const { createInstallDestinationService } = require('./install-destination-service');

function parse(value, fallback) {
  try { return value ? JSON.parse(value) : fallback; } catch (_) { return fallback; }
}

function createGuidedGameMoveService({ db, now = () => Date.now(), uuid = () => crypto.randomUUID() } = {}) {
  if (!db) throw new Error('Database is required for guided move planning.');
  const inventory = createStorageInventoryService({ db, now });
  const destinations = createInstallDestinationService({ inventory, now });

  function snapshot(titleId) {
    return db.runQuery(`
      SELECT ci.id AS install_id, ci.install_state, ci.installed_version, ci.last_seen_at,
             v.id AS volume_id, v.stable_volume_key, v.mount_path,
             d.id AS device_id, d.stable_fingerprint,
             COALESCE(d.friendly_label, d.display_name, d.stable_fingerprint) AS device_label,
             d.availability_state AS device_availability_state,
             v.availability_state AS volume_availability_state
        FROM console_installs ci
        JOIN titles t ON t.id = ci.title_id
        JOIN storage_volumes v ON v.id = ci.volume_id
        JOIN storage_devices d ON d.id = v.device_id
       WHERE t.title_id = '${String(titleId).replace(/'/g, "''")}'
       ORDER BY ci.id
    `).map(row => ({
      installId: Number(row.install_id),
      installState: row.install_state,
      installedVersion: row.installed_version || null,
      lastSeenAt: row.last_seen_at == null ? null : Number(row.last_seen_at),
      volumeId: Number(row.volume_id),
      volumeKey: row.stable_volume_key,
      mountPath: row.mount_path || null,
      deviceId: Number(row.device_id),
      deviceFingerprint: row.stable_fingerprint,
      deviceLabel: row.device_label,
      deviceAvailabilityState: row.device_availability_state,
      volumeAvailabilityState: row.volume_availability_state,
    }));
  }

  function hydrate(row) {
    if (!row) return null;
    return {
      id: row.id,
      titleId: row.title_id,
      sourceVolumeId: Number(row.source_volume_id),
      destinationVolumeId: Number(row.destination_volume_id),
      requiredBytes: Number(row.required_bytes),
      status: row.status,
      beforeSnapshot: parse(row.before_snapshot_json, []),
      afterSnapshot: parse(row.after_snapshot_json, null),
      diff: parse(row.diff_json, null),
      steps: parse(row.steps_json, []),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      cancelledAt: row.cancelled_at == null ? null : Number(row.cancelled_at),
      sourceDeletionInitiated: false,
    };
  }

  function get(id) {
    return hydrate(db.runQuery(`SELECT * FROM guided_game_moves WHERE id = '${String(id || '').replace(/'/g, "''")}' LIMIT 1`)[0]);
  }

  function list({ titleId = null } = {}) {
    return db.runQuery('SELECT * FROM guided_game_moves ORDER BY updated_at DESC')
      .filter(row => !titleId || row.title_id === String(titleId).toUpperCase())
      .map(hydrate);
  }

  function create({ titleId, sourceVolumeId, destinationVolumeId, requiredBytes } = {}) {
    const title = String(titleId || '').toUpperCase();
    if (!/^(?:CUSA|PPSA)\d{5}$/.test(title)) throw new Error('A valid title ID is required.');
    const sourceId = Number(sourceVolumeId);
    const destinationId = Number(destinationVolumeId);
    if (!Number.isInteger(sourceId) || !Number.isInteger(destinationId) || sourceId === destinationId) throw new Error('Source and destination must be different valid volumes.');
    const required = Number(requiredBytes);
    if (!Number.isFinite(required) || required <= 0) throw new Error('Required game size evidence is needed before planning.');
    const before = snapshot(title);
    const source = before.find(item => item.volumeId === sourceId && item.installState === 'observed');
    if (!source) throw new Error('The source volume does not contain a currently observed installation.');
    if (source.deviceAvailabilityState !== 'available' || source.volumeAvailabilityState !== 'available') throw new Error('The source volume is offline.');
    const destination = destinations.resolveForExecution({ volumeId: destinationId, requiredBytes: required, titleId: title });
    const createdAt = now();
    const id = uuid();
    const steps = [
      `Before snapshot captured for ${title} on ${source.deviceLabel}.`,
      'On PS5, open Settings > Storage > Games and Apps.',
      `Select ${title}, choose Move Games and Apps, and select ${destination.deviceName} (${destination.volumeKey}).`,
      'Wait for the PS5 move to finish. Do not delete the source from Chimera.',
      'Return to Chimera and run a complete console scan.',
      'Reconcile this plan only after the scan finishes; review the before/after location diff.',
    ];
    db.runMutatingSqlWithParams(`
      INSERT INTO guided_game_moves (
        id, title_id, source_volume_id, destination_volume_id, required_bytes, status,
        before_snapshot_json, steps_json, created_at, updated_at
      ) VALUES (@id, @titleId, @sourceVolumeId, @destinationVolumeId, @requiredBytes, 'planned', @before, @steps, @createdAt, @createdAt)
    `, { id, titleId: title, sourceVolumeId: sourceId, destinationVolumeId: destinationId, requiredBytes: Math.trunc(required), before: JSON.stringify(before), steps: JSON.stringify(steps), createdAt });
    return get(id);
  }

  function cancel(id) {
    const plan = get(id);
    if (!plan) throw new Error('Guided move plan not found.');
    if (plan.status !== 'planned') throw new Error('Only a planned guided move can be cancelled.');
    const cancelledAt = now();
    db.runMutatingSqlWithParams("UPDATE guided_game_moves SET status = 'cancelled', cancelled_at = @cancelledAt, updated_at = @cancelledAt WHERE id = @id", { id: plan.id, cancelledAt });
    return get(plan.id);
  }

  function reconcile(id) {
    const plan = get(id);
    if (!plan) throw new Error('Guided move plan not found.');
    if (plan.status === 'cancelled') throw new Error('A cancelled guided move cannot be reconciled.');
    const after = snapshot(plan.titleId);
    const key = item => `${item.volumeId}:${item.installState}`;
    const beforeKeys = new Set(plan.beforeSnapshot.map(key));
    const afterKeys = new Set(after.map(key));
    const diff = {
      added: after.filter(item => !beforeKeys.has(key(item))),
      removed: plan.beforeSnapshot.filter(item => !afterKeys.has(key(item))),
      destinationObserved: after.some(item => item.volumeId === plan.destinationVolumeId && item.installState === 'observed'),
      sourceStillObserved: after.some(item => item.volumeId === plan.sourceVolumeId && item.installState === 'observed'),
      sourceDeletionInitiated: false,
    };
    const status = diff.destinationObserved ? 'completed' : 'needs_attention';
    const updatedAt = now();
    db.runMutatingSqlWithParams(`UPDATE guided_game_moves SET status = @status, after_snapshot_json = @after, diff_json = @diff, updated_at = @updatedAt WHERE id = @id`, {
      id: plan.id, status, after: JSON.stringify(after), diff: JSON.stringify(diff), updatedAt,
    });
    return get(plan.id);
  }

  return Object.freeze({ create, get, list, cancel, reconcile });
}

module.exports = { createGuidedGameMoveService };
