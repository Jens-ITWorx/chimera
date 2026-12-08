'use strict';

const crypto = require('node:crypto');
const { deriveInstalledContentStatus } = require('./ps5-fpkg-control-taxonomy');

const PROFILE_ID = 'P15-R1-PPSA99099';
const PROFILE_SCHEMA = 'chimera.ps5-p15-r1-profile.v1';
const TITLE_ID = 'PPSA99099';
const CONTENT_ID = 'UP9000-PPSA99099_00-PROSPERO00000000';
const ARTIFACT_SIZE = 1_062_161;
const ARTIFACT_SHA256 = '00a1563abd7e931e2e2d37b0186d2f479053af2179ebbc18717b36b7a4feebab';
const LIBPROSPERO_REVISION = '9084c0e88cd8d7cd9c0b353b8b6b89f7d1cc4275';
const PS5UPLOAD_REVISION = 'ec0e5c4e95520f2dc26c226a909dc5a95e385f41';
const OBSERVER_ENGINE_SHA256 = '9d71b5088e06ba93f818e7f6d61a2e3cc510300d37145da736c7f7ce3348a0b4';
const OBSERVER_PAYLOAD_SHA256 = '99e17c7e1bc947e2a5f0d22f9c855305e5a8c9a48031a561981c42922bc7074e';
const KSTUFF_REVISION = '3b2ab4a16ba43c8ab38daf7ec83cc297014e0e47';
const OBSERVER_SCHEDULE_MS = Object.freeze([0, 50, 100, 250, 500, 1000, 2000]);
const SENSITIVE_KEY = /(token|secret|password|credential|private.?key|console.?host|ip.?address|origin)/i;

function coded(message, code, details = null) {
  return Object.assign(new Error(message), { code, details });
}

function clone(value) {
  return structuredClone(value);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableValue(value[key])]));
  }
  return value;
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(stableValue(value))).digest('hex');
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function assertNoSecrets(value, at = 'profile') {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) {
      throw coded('P15-R1 profile contains a forbidden host or secret field.', 'P15_R1_PROFILE_SECRET', { field: `${at}.${key}` });
    }
    assertNoSecrets(child, `${at}.${key}`);
  }
}

function exactHash(value, field) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalized)) {
    throw coded('P15-R1 profile requires an exact SHA-256.', 'P15_R1_PROFILE_INVALID', { field });
  }
  return normalized;
}

function exactRevision(value, expected, field) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized !== expected) {
    throw coded('P15-R1 profile revision does not match the pinned baseline.', 'P15_R1_PROFILE_INVALID', { field, expected, actual: normalized || null });
  }
  return normalized;
}

function createP15R1PpsaProfile(input = {}) {
  assertNoSecrets(input);
  const repository = input.repository || {};
  const runtime = input.runtime || {};
  const observer = input.observer || {};
  const installedContent = clone(input.installedContent || {});
  const body = {
    schema: PROFILE_SCHEMA,
    id: PROFILE_ID,
    titleId: TITLE_ID,
    contentId: CONTENT_ID,
    artifactSize: ARTIFACT_SIZE,
    artifactSha256: ARTIFACT_SHA256,
    libProsperoRevision: exactRevision(input.libProsperoRevision, LIBPROSPERO_REVISION, 'libProsperoRevision'),
    repository: {
      commit: String(repository.commit || '').trim().toLowerCase(),
      workingTreeDigest: exactHash(repository.workingTreeDigest, 'repository.workingTreeDigest'),
    },
    runtime: {
      firmware: String(runtime.firmware || ''),
      ps5uploadRevision: exactRevision(runtime.ps5uploadRevision, PS5UPLOAD_REVISION, 'runtime.ps5uploadRevision'),
      engineSha256: exactHash(runtime.engineSha256, 'runtime.engineSha256'),
      payloadSha256: exactHash(runtime.payloadSha256, 'runtime.payloadSha256'),
      kstuffRevision: exactRevision(runtime.kstuffRevision, KSTUFF_REVISION, 'runtime.kstuffRevision'),
      identityExact: runtime.identityExact === true,
      kstuffIdentityExact: runtime.kstuffIdentityExact === true,
      dpiRuntimeActive: runtime.dpiRuntimeActive === true,
    },
    observer: {
      engineSha256: exactHash(observer.engineSha256, 'observer.engineSha256'),
      payloadSha256: exactHash(observer.payloadSha256, 'observer.payloadSha256'),
      scheduleMs: Array.isArray(observer.scheduleMs) ? observer.scheduleMs.map(Number) : [],
      shellUiObservation: observer.shellUiObservation === true,
      bigAppObservation: observer.bigAppObservation === true,
      processObservation: observer.processObservation === true,
    },
    installedContent,
  };
  if (!/^[a-f0-9]{40}$/.test(body.repository.commit) || body.runtime.firmware !== '9.60') {
    throw coded('P15-R1 profile lacks exact repository or firmware identity.', 'P15_R1_PROFILE_INVALID');
  }
  const fingerprint = digest(body);
  return deepFreeze({ ...body, fingerprint });
}

function verifyP15R1Profile(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw coded('P15-R1 profile is missing.', 'P15_R1_PROFILE_CORRUPT');
  }
  const copy = clone(profile);
  const fingerprint = String(copy.fingerprint || '').toLowerCase();
  delete copy.fingerprint;
  if (copy.schema !== PROFILE_SCHEMA || copy.id !== PROFILE_ID || copy.titleId !== TITLE_ID
      || copy.contentId !== CONTENT_ID || copy.artifactSize !== ARTIFACT_SIZE
      || copy.artifactSha256 !== ARTIFACT_SHA256 || copy.libProsperoRevision !== LIBPROSPERO_REVISION
      || !/^[a-f0-9]{64}$/.test(fingerprint) || digest(copy) !== fingerprint) {
    throw coded('P15-R1 profile integrity failed.', 'P15_R1_PROFILE_CORRUPT');
  }
  assertNoSecrets(copy);
  return profile;
}

function assessP15R1LaunchReadiness(profile, { launchRequestsUsed = 0 } = {}) {
  verifyP15R1Profile(profile);
  const reasons = [];
  const installedContentStatus = deriveInstalledContentStatus(profile.installedContent);
  if (installedContentStatus !== 'installed_complete') reasons.push('installed_content_integrity_unproven');
  if (profile.runtime.identityExact !== true || profile.runtime.kstuffIdentityExact !== true
      || profile.runtime.engineSha256 !== OBSERVER_ENGINE_SHA256
      || profile.runtime.payloadSha256 !== OBSERVER_PAYLOAD_SHA256) {
    reasons.push('active_runtime_identity_unproven');
  }
  if (profile.runtime.dpiRuntimeActive === true) reasons.push('dpi_runtime_must_be_inactive');
  if (profile.observer.engineSha256 !== OBSERVER_ENGINE_SHA256
      || profile.observer.payloadSha256 !== OBSERVER_PAYLOAD_SHA256
      || JSON.stringify(profile.observer.scheduleMs) !== JSON.stringify(OBSERVER_SCHEDULE_MS)
      || profile.observer.shellUiObservation !== true
      || profile.observer.bigAppObservation !== true
      || profile.observer.processObservation !== true) {
    reasons.push('a10_a11_observer_not_exact');
  }
  if (!Number.isSafeInteger(launchRequestsUsed) || launchRequestsUsed < 0 || launchRequestsUsed > 1) {
    throw coded('P15-R1 launch budget is invalid.', 'P15_R1_LAUNCH_BUDGET_CORRUPT');
  }
  if (launchRequestsUsed !== 0) reasons.push('one_run_budget_consumed');
  return deepFreeze({
    schema: 'chimera.ps5-p15-r1-readiness.v1',
    profileId: profile.id,
    profileFingerprint: profile.fingerprint,
    titleId: profile.titleId,
    artifactSha256: profile.artifactSha256,
    installedContentStatus,
    launchBudget: { used: launchRequestsUsed, total: 1, remaining: 1 - launchRequestsUsed },
    launchEligible: reasons.length === 0,
    reasons,
    confirmation: reasons.length === 0 ? 'LAUNCH VERIFY PPSA99099' : null,
    installAuthorized: false,
    reinstallAuthorized: false,
    rebootAuthorized: false,
  });
}

module.exports = {
  ARTIFACT_SHA256,
  ARTIFACT_SIZE,
  CONTENT_ID,
  KSTUFF_REVISION,
  LIBPROSPERO_REVISION,
  OBSERVER_ENGINE_SHA256,
  OBSERVER_PAYLOAD_SHA256,
  OBSERVER_SCHEDULE_MS,
  PROFILE_ID,
  PROFILE_SCHEMA,
  PS5UPLOAD_REVISION,
  TITLE_ID,
  assessP15R1LaunchReadiness,
  createP15R1PpsaProfile,
  verifyP15R1Profile,
};
