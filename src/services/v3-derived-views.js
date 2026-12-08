'use strict';

function toInteger(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : fallback;
}

function toText(value, fallback = '') {
  if (typeof value === 'string') return value.trim();
  if (value === null || value === undefined) return fallback;
  return String(value).trim();
}

function parseVersion(value) {
  const match = toText(value).match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return null;
  return [
    Number(match[1]),
    Number(match[2] || 0),
    Number(match[3] || 0),
  ];
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const leftPart = a[index] || 0;
    const rightPart = b[index] || 0;
    if (leftPart === rightPart) continue;
    return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}

function evaluateUpdateAvailability(latestVersion, installedVersion) {
  const installed = toText(installedVersion);
  const latest = toText(latestVersion);
  if (!installed || !latest) return { updateAvailable: false, comparison: null };

  const comparison = compareVersions(installed, latest);
  return {
    updateAvailable: comparison !== null && comparison < 0,
    comparison,
  };
}

function sanitizeAvailabilityRow(row) {
  return {
    titleId: toInteger(row.title_id, 0),
    platform: toText(row.platform),
    externalTitleId: toText(row.external_title_id),
    name: toText(row.name),
    localCopyCount: toInteger(row.local_copy_count, 0),
    consoleInstallCount: toInteger(row.console_install_count, 0),
    confirmedInstallCount: toInteger(row.confirmed_install_count, 0),
    staleInstallCount: toInteger(row.stale_install_count, 0),
    absentInstallCount: toInteger(row.absent_install_count, 0),
    deviceUnavailableInstallCount: toInteger(row.device_unavailable_install_count, 0),
    missingDeviceCount: toInteger(row.missing_device_count, 0),
    derivedState: toText(row.derived_state, 'unknown'),
  };
}

function sanitizeInstallSummaryRow(row) {
  return {
    titleId: toInteger(row.title_id, 0),
    externalTitleId: toText(row.external_title_id),
    consoleInstallId: toInteger(row.console_install_id, 0),
    consoleProfileId: toText(row.console_profile_id),
    volumeId: toInteger(row.volume_id, 0),
    stableVolumeKey: toText(row.stable_volume_key),
    deviceId: toInteger(row.device_id, 0),
    deviceFingerprint: toText(row.device_fingerprint),
    remoteLocationKey: toText(row.remote_location_key),
    installedVersion: toText(row.installed_version),
    installState: toText(row.install_state, 'unknown'),
    mountState: toText(row.mount_state),
    format: toText(row.format),
    firstSeenAt: toInteger(row.first_seen_at, 0),
    lastSeenAt: toInteger(row.last_seen_at, 0),
    isConfirmedInstall: Number(row.is_confirmed_install || 0) === 1,
  };
}

function sanitizeUpdateStatusRow(row) {
  return {
    titleId: toInteger(row.title_id, 0),
    externalTitleId: toText(row.external_title_id),
    confirmedInstalledVersion: toText(row.confirmed_installed_version),
    confirmedInstalledSeenAt: toInteger(row.confirmed_installed_seen_at, 0),
    confirmedInstallCount: toInteger(row.confirmed_install_count, 0),
  };
}

function sanitizeProtectionRow(row) {
  return {
    titleId: toInteger(row.title_id, 0),
    externalTitleId: toText(row.external_title_id),
    localCopyCount: toInteger(row.local_copy_count, 0),
    distinctCopyDeviceCount: toInteger(row.distinct_copy_device_count, 0),
    protectionHealthy: Number(row.protection_healthy || 0) === 1,
  };
}

function toTitleFilterClause(titleId) {
  const value = toInteger(titleId, 0);
  if (!value) return '';
  return ` WHERE title_id = ${value}`;
}

function listTitleRows(db, viewName, titleId) {
  const where = toTitleFilterClause(titleId);
  const rows = db.runQuery(`SELECT * FROM ${viewName}${where}`);
  return rows || [];
}

function createV3DerivedViews(db) {
  function getTitleAvailability(titleId = 0) {
    return listTitleRows(db, 'v_title_availability', titleId).map(sanitizeAvailabilityRow)[0] || null;
  }

  function listTitleAvailability() {
    return db.runQuery('SELECT * FROM v_title_availability ORDER BY title_id ASC')
      .map(sanitizeAvailabilityRow);
  }

  function listTitleInstallSummary(titleId = 0) {
    const rows = listTitleRows(db, 'v_title_install_summary', titleId);
    return rows
      .sort((left, right) => toInteger(right.console_install_id, 0) - toInteger(left.console_install_id, 0))
      .map(sanitizeInstallSummaryRow);
  }

  function getTitleUpdateStatus(titleId = 0) {
    const rows = listTitleRows(db, 'v_title_update_status', titleId);
    return rows.map(sanitizeUpdateStatusRow)[0] || null;
  }

  function listTitleUpdateStatus() {
    return db.runQuery('SELECT * FROM v_title_update_status ORDER BY title_id ASC')
      .map(sanitizeUpdateStatusRow);
  }

  function getUpdateDecision({ titleId, latestCompatibleVersion }) {
    const status = getTitleUpdateStatus(titleId);
    if (!status) {
      return {
        titleId: toInteger(titleId),
        latestCompatibleVersion: toText(latestCompatibleVersion),
        installedVersion: '',
        confirmedInstallCount: 0,
        updateAvailable: false,
        comparison: null,
      };
    }
    const decision = evaluateUpdateAvailability(latestCompatibleVersion, status.confirmedInstalledVersion);
    return {
      titleId: status.titleId,
      latestCompatibleVersion: toText(latestCompatibleVersion),
      installedVersion: status.confirmedInstalledVersion,
      confirmedInstallCount: status.confirmedInstallCount,
      updateAvailable: decision.updateAvailable,
      comparison: decision.comparison,
    };
  }

  function listProtectionHealth(titleId = 0) {
    const rows = listTitleRows(db, 'v_protection_health', titleId);
    return rows.map(sanitizeProtectionRow);
  }

  return {
    compareVersions,
    evaluateUpdateAvailability,
    getTitleAvailability,
    listTitleAvailability,
    getTitleUpdateStatus,
    listTitleUpdateStatus,
    getUpdateDecision,
    listTitleInstallSummary,
    listProtectionHealth,
  };
}

module.exports = {
  createV3DerivedViews,
  compareVersions,
  evaluateUpdateAvailability,
};
