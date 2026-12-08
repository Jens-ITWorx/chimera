'use strict';

const path = require('path');

const DEFAULT_STALE_AFTER_MS = 15 * 60 * 1000;

function createInstallDestinationService({ inventory, compatibility = null, now = () => Date.now(), staleAfterMs = DEFAULT_STALE_AFTER_MS } = {}) {
  if (!inventory || typeof inventory.list !== 'function') throw new Error('Storage inventory is required.');

  function evaluate(device, volume, requiredBytes = 0, titleId = '', compatibilityContext = {}) {
    const required = Math.max(0, Number(requiredBytes) || 0);
    const observedAt = Number(volume.capacityEvidence?.observedAt || 0) || null;
    const capabilityObservedAt = Number(volume.capabilityEvidence?.observedAt || 0) || null;
    const capacityAgeMs = observedAt == null ? null : Math.max(0, now() - observedAt);
    const capabilityAgeMs = capabilityObservedAt == null ? null : Math.max(0, now() - capabilityObservedAt);
    const reasons = [];
    if (device.availabilityState !== 'available' || volume.availabilityState !== 'available') reasons.push('offline-volume');
    if (volume.capabilities?.canInstall !== true) reasons.push('install-capability-disabled');
    if (!volume.mountPath) reasons.push('missing-mountpoint');
    if (required > 0 && volume.freeBytes == null) reasons.push('capacity-unknown');
    if (volume.freeBytes != null && volume.freeBytes < required) reasons.push('insufficient-capacity');
    if (capacityAgeMs != null && capacityAgeMs > staleAfterMs) reasons.push('stale-capacity-telemetry');
    if (capabilityAgeMs != null && capabilityAgeMs > staleAfterMs) reasons.push('stale-capability-telemetry');
    const guidance = compatibility?.evaluate?.({ ...compatibilityContext, titleId, storage: compatibilityContext.storage || volume.storageClass || volume.volumeType || device.deviceType }) || null;
    if (guidance?.blocking) reasons.push('compatibility-incompatible');
    const projectedFreeBytes = volume.freeBytes == null ? null : volume.freeBytes - required;
    const safeTitleId = /^(?:CUSA|PPSA)\d{5}$/i.test(String(titleId || '')) ? String(titleId).toUpperCase() : 'game';
    return Object.freeze({
      volumeId: String(volume.id),
      deviceId: String(device.id),
      deviceName: device.displayName,
      deviceType: device.deviceType,
      volumeKey: volume.stableVolumeKey,
      mountPath: volume.mountPath,
      requiredBytes: required,
      capacityBytes: volume.capacityBytes,
      freeBytes: volume.freeBytes,
      projectedFreeBytes,
      capacityEvidence: volume.capacityEvidence,
      capabilityEvidence: volume.capabilityEvidence,
      capacityAgeMs,
      capabilityAgeMs,
      suggestedRemotePath: volume.mountPath ? path.posix.join(volume.mountPath.replace(/\\/g, '/'), `${safeTitleId}-app`) : null,
      compatibility: guidance,
      eligible: reasons.length === 0,
      reasons,
    });
  }

  function listDestinations({ requiredBytes = 0, titleId = '', version = '', firmware = '', loader = '', format = '' } = {}) {
    const packet = inventory.list({ scope: 'console' });
    const destinations = [];
    for (const device of packet.devices || []) {
      for (const volume of device.volumes || []) destinations.push(evaluate(device, volume, requiredBytes, titleId, { version, firmware, loader, format }));
    }
    return { generatedAt: now(), staleAfterMs, destinations };
  }

  function resolveForExecution({ volumeId, requiredBytes = 0, titleId = '', version = '', firmware = '', loader = '', format = '' } = {}) {
    const selected = listDestinations({ requiredBytes, titleId, version, firmware, loader, format }).destinations.find(item => item.volumeId === String(volumeId));
    if (!selected) throw new Error('The selected destination volume no longer exists.');
    if (!selected.eligible) throw new Error(`The selected destination is no longer eligible: ${selected.reasons.join(', ')}.`);
    return selected;
  }

  return Object.freeze({ evaluate, listDestinations, resolveForExecution });
}

module.exports = { createInstallDestinationService, DEFAULT_STALE_AFTER_MS };
