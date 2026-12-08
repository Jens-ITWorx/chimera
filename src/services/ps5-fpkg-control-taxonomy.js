'use strict';

const CONTROL_CLASSES = Object.freeze({
  STRUCTURAL_REFERENCE: 'structural_reference',
  UPSTREAM_NATIVE_FIH_REFERENCE: 'upstream_native_fih_reference',
  CHIMERA_SYNTHETIC_CONTROL: 'chimera_synthetic_control',
});

const CONTROL_REGISTRY = Object.freeze({
  FAKE00000: Object.freeze({
    titleId: 'FAKE00000',
    controlClass: CONTROL_CLASSES.STRUCTURAL_REFERENCE,
    launchQualification: 'failed_or_unproven',
    positiveControl: false,
    evidenceRule: 'direct-owned-hardware-launch-required',
  }),
  PPSA99099: Object.freeze({
    titleId: 'PPSA99099',
    controlClass: CONTROL_CLASSES.UPSTREAM_NATIVE_FIH_REFERENCE,
    launchQualification: 'unproven',
    positiveControl: 'unproven',
    evidenceRule: 'compatibility-profile-bound-bigapp-and-process-required',
  }),
  CHIM00001: Object.freeze({
    titleId: 'CHIM00001',
    controlClass: CONTROL_CLASSES.CHIMERA_SYNTHETIC_CONTROL,
    launchQualification: 'failed_on_recorded_profile',
    positiveControl: false,
    evidenceRule: 'synthetic-result-does-not-substitute-for-upstream-reference',
  }),
  CHIM00002: Object.freeze({
    titleId: 'CHIM00002',
    controlClass: CONTROL_CLASSES.CHIMERA_SYNTHETIC_CONTROL,
    launchQualification: 'failed_on_recorded_profile',
    positiveControl: false,
    evidenceRule: 'synthetic-result-does-not-substitute-for-upstream-reference',
  }),
  CHIM00003: Object.freeze({
    titleId: 'CHIM00003',
    controlClass: CONTROL_CLASSES.CHIMERA_SYNTHETIC_CONTROL,
    launchQualification: 'failed_on_recorded_profile',
    positiveControl: false,
    evidenceRule: 'synthetic-result-does-not-substitute-for-upstream-reference',
  }),
});

function coded(message, code, details = null) {
  return Object.assign(new Error(message), { code, details });
}

function copy(value) {
  return Object.freeze({ ...value });
}

function classifyPs5FpkgControl(titleId) {
  const normalized = String(titleId || '').trim().toUpperCase();
  const classification = CONTROL_REGISTRY[normalized];
  if (!classification) {
    throw coded('PS5 fPKG control identity is not registered.', 'P15_R1_CONTROL_IDENTITY_UNKNOWN', { titleId: normalized || null });
  }
  return copy(classification);
}

function deriveInstalledContentStatus(input = {}) {
  if (input.installedObserved !== true) return 'not_installed';
  const required = [
    'titleIdExact', 'contentIdExact', 'versionExact', 'applicationDrmTypeExpected',
    'sonyManagedInstallation', 'manifestCoverageComplete', 'manifestMatchesReference',
    'paramJsonPresent', 'paramJsonMatchesReference', 'ebootPresent', 'ebootMatchesReference',
    'materiallyComplete',
  ];
  if (required.some(field => input[field] === false)) return 'installed_incomplete';
  if (required.every(field => input[field] === true)) return 'installed_complete';
  return 'installed_unproven';
}

function qualifyPs5FpkgPositiveControl({ titleId, compatibilityProfile, launchEvidence } = {}) {
  const classification = classifyPs5FpkgControl(titleId);
  const profile = compatibilityProfile || {};
  const evidence = launchEvidence || {};
  const fingerprint = String(profile.fingerprint || '').toLowerCase();
  if (!/^P15-R1-[A-Z0-9]{9}$/.test(String(profile.id || ''))
      || !/^[a-f0-9]{64}$/.test(fingerprint)
      || evidence.compatibilityProfileFingerprint !== fingerprint
      || String(profile.titleId || '').toUpperCase() !== classification.titleId
      || !/^[a-f0-9]{64}$/.test(String(profile.artifactSha256 || ''))
      || String(evidence.artifactSha256 || '').toLowerCase() !== String(profile.artifactSha256).toLowerCase()) {
    throw coded('Positive-control evidence is not bound to an immutable P15-R1 compatibility profile.', 'P15_R1_POSITIVE_CONTROL_PROFILE_UNPROVEN');
  }
  const samples = Array.isArray(evidence.samples) ? evidence.samples : [];
  const normalizedTitleId = classification.titleId;
  const bigAppReached = Number.isSafeInteger(Number(evidence.preRunningBigAppId))
    && Number(evidence.preRunningBigAppId) <= 0
    && samples.some(sample => Number.isSafeInteger(Number(sample?.runningBigAppId))
      && Number(sample.runningBigAppId) > 0);
  const exactProcessSamples = samples.filter(sample => sample?.processCoverageComplete === true
    && sample?.processListTruncated === false
    && String(sample?.process?.titleId || '').toUpperCase() === normalizedTitleId
    && Number.isSafeInteger(Number(sample?.process?.pid)) && Number(sample.process.pid) > 0
    && Number.isSafeInteger(Number(sample?.observedAfterMs)) && Number(sample.observedAfterMs) >= 0);
  const exactProcessReached = exactProcessSamples.length >= 2
    && new Set(exactProcessSamples.map(sample => Number(sample.process.pid))).size === 1
    && exactProcessSamples.at(-1).observedAfterMs > exactProcessSamples[0].observedAfterMs;
  const installedContentStatus = deriveInstalledContentStatus(evidence.installedContent);
  if (evidence.directOwnedHardware !== true || evidence.requestCount !== 1
      || evidence.clientRetryPerformed !== false || evidence.lncAccepted !== true
      || evidence.stableExactTitleProcess !== true || installedContentStatus !== 'installed_complete'
      || !bigAppReached || !exactProcessReached) {
    throw coded('Structural, install or launch-dispatch evidence is insufficient for a positive native-FIH control.', 'P15_R1_POSITIVE_CONTROL_LAUNCH_UNPROVEN', {
      directOwnedHardware: evidence.directOwnedHardware === true,
      requestCount: Number(evidence.requestCount || 0),
      lncAccepted: evidence.lncAccepted === true,
      bigAppReached,
      exactProcessReached,
      stableExactTitleProcess: evidence.stableExactTitleProcess === true,
      installedContentStatus,
    });
  }
  return Object.freeze({
    ...classification,
    launchQualification: 'proven',
    positiveControl: true,
    compatibilityProfileId: profile.id,
    compatibilityProfileFingerprint: fingerprint,
    artifactSha256: String(profile.artifactSha256).toLowerCase(),
    installedContentStatus,
    evidenceBasis: 'direct-owned-hardware-bigapp-and-stable-exact-title-process',
  });
}

module.exports = {
  CONTROL_CLASSES,
  CONTROL_REGISTRY,
  classifyPs5FpkgControl,
  deriveInstalledContentStatus,
  qualifyPs5FpkgPositiveControl,
};
