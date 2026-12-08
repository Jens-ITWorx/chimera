'use strict';

const crypto = require('node:crypto');
const { verifyA8ControlQualification } = require('./ps5-fpkg-a8-control-qualification');

const SHA256 = /^[a-f0-9]{64}$/;
const TITLE_ID = /^[A-Z]{4}\d{5}$/;
const REFERENCE_CONFIRMATION = 'LAUNCH CHIMERA P15 A8 REFERENCE FAKE00000';
const PROFILE_KEYS = Object.freeze([
  'profileDigest', 'runtimeFingerprint', 'workingTreeDigest', 'payloadSha256',
  'loaderSha256', 'readerSha256', 'observabilityPatchSha256',
]);

function coded(message, code, details = null) {
  return Object.assign(new Error(message), { code, details });
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function digest(value) {
  return crypto.createHash('sha256').update(stable(value)).digest('hex');
}

function normalizeProfile(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw coded('A8 experiment profile is missing.', 'P15_A8_EXPERIMENT_PROFILE_INVALID');
  }
  if (Object.keys(value).sort().join(',') !== [...PROFILE_KEYS].sort().join(',')) {
    throw coded('A8 experiment profile contains unknown or missing fields.', 'P15_A8_EXPERIMENT_PROFILE_INVALID');
  }
  const result = {};
  for (const key of PROFILE_KEYS) {
    const normalized = String(value[key] || '').trim().toLowerCase();
    if (!SHA256.test(normalized)) throw coded(`A8 profile identity is invalid: ${key}`, 'P15_A8_EXPERIMENT_PROFILE_INVALID');
    result[key] = normalized;
  }
  return deepFreeze(result);
}

function normalizeTitle(value, field) {
  const normalized = String(value || '').trim().toUpperCase();
  if (!TITLE_ID.test(normalized)) throw coded(`A8 ${field} title is invalid.`, 'P15_A8_EXPERIMENT_TITLE_INVALID');
  return normalized;
}

function withoutDigest(value) {
  const copy = structuredClone(value);
  delete copy.ledgerDigest;
  return copy;
}

function seal(value) {
  const body = withoutDigest(value);
  return deepFreeze({ ...body, ledgerDigest: digest(body) });
}

function verify(value) {
  if (!value || typeof value !== 'object' || value.schema !== 'chimera.p15-a8-experiment-ledger.v1'
      || !SHA256.test(String(value.ledgerDigest || '')) || digest(withoutDigest(value)) !== value.ledgerDigest) {
    throw coded('A8 experiment ledger integrity failed.', 'P15_A8_EXPERIMENT_LEDGER_CORRUPT');
  }
}

function sameProfile(left, right) {
  return PROFILE_KEYS.every(key => left[key] === right[key]);
}

function createA8ExperimentLedger(input = {}) {
  const profile = normalizeProfile(input.profile);
  const controlTitleId = normalizeTitle(input.controlTitleId, 'control');
  const referenceTitleId = normalizeTitle(input.referenceTitleId, 'reference');
  if (controlTitleId === referenceTitleId) throw coded('Control and reference must be distinct.', 'P15_A8_EXPERIMENT_TITLE_INVALID');
  const controlQualification = input.controlQualification || {};
  try {
    verifyA8ControlQualification(controlQualification);
  } catch (error) {
    throw coded('A8 control is not independently proven on the same launch route.', 'P15_A8_CONTROL_NOT_QUALIFIED');
  }
  if (controlQualification.titleId !== controlTitleId) {
    throw coded('A8 control qualification title drifted.', 'P15_A8_EXPERIMENT_TITLE_DRIFT');
  }
  if (controlQualification.qualificationScope !== 'full_fpkg_route'
      || controlQualification.packageClass !== 'fpkg') {
    throw coded('A8 control qualifies ShellUI but not the full fPKG route.', 'P15_A8_CONTROL_SCOPE_INSUFFICIENT');
  }
  const prior = input.priorA7 || {};
  if (prior.referenceRuns !== 1 || prior.retryPerformed !== false || prior.ledgerConsumed !== true) {
    throw coded('Immutable A7 launch consumption is not proven.', 'P15_A8_PRIOR_LEDGER_UNPROVEN');
  }
  return seal({
    schema: 'chimera.p15-a8-experiment-ledger.v1',
    status: 'host_qualified_control_pending', profile,
    titles: { control: controlTitleId, reference: referenceTitleId },
    controlQualification: {
      independentlyLaunchProven: true,
      sameApiRoute: '/api/ps5/app/launch',
      packageClass: 'fpkg',
      qualificationScope: 'full_fpkg_route',
      evidenceSha256: controlQualification.qualificationDigest,
      sourceEvidenceSha256: controlQualification.sourceEvidenceSha256,
    },
    priorA7: { referenceRuns: 1, retryPerformed: false, ledgerConsumed: true, reusable: false },
    budget: { control: { limit: 1, used: 0 }, reference: { limit: 1, used: 0 } },
    runs: { control: null, reference: null },
    liveAuthorization: { control: false, reference: false },
    providerAttemptSemantics: 'upstream-internal-retry-possible-count-separately',
    automaticRetryAllowed: false,
  });
}

function normalizeRun(ledger, input) {
  const role = String(input.role || '').trim().toLowerCase();
  if (role !== 'control' && role !== 'reference') throw coded('A8 experiment role is invalid.', 'P15_A8_EXPERIMENT_LEDGER_INVALID');
  const titleId = normalizeTitle(input.titleId, role);
  if (titleId !== ledger.titles[role]) throw coded('A8 experiment title drifted.', 'P15_A8_EXPERIMENT_TITLE_DRIFT');
  const profile = normalizeProfile(input.profile);
  if (!sameProfile(ledger.profile, profile)) throw coded('A8 experiment profile drifted.', 'P15_A8_EXPERIMENT_PROFILE_DRIFT');
  if (input.launchRequests !== 1 || input.retryPerformed !== false) {
    throw coded('A8 permits exactly one client request and no client retry.', 'P15_A8_EXPERIMENT_LEDGER_INVALID');
  }
  const providerAttempts = input.providerAttempts == null ? null : Number(input.providerAttempts);
  if (providerAttempts != null && (!Number.isSafeInteger(providerAttempts) || providerAttempts < 1 || providerAttempts > 2)) {
    throw coded('A8 provider-attempt evidence is invalid.', 'P15_A8_EXPERIMENT_LEDGER_INVALID');
  }
  const allowedOutcomes = new Set(['process_observed', 'outcome_unknown', 'launch_failed']);
  const outcome = String(input.outcome || '').trim();
  if (!allowedOutcomes.has(outcome)) throw coded('A8 normalized outcome is invalid.', 'P15_A8_EXPERIMENT_LEDGER_INVALID');
  return deepFreeze({
    role, titleId, profileDigest: profile.profileDigest, runtimeFingerprint: profile.runtimeFingerprint,
    launchRequests: 1, retryPerformed: false, providerAttempts,
    stableExactTitleProcess: input.stableExactTitleProcess === true,
    outcome,
  });
}

function recordExperimentRun(ledger, input = {}) {
  verify(ledger);
  const role = String(input.role || '').trim().toLowerCase();
  if (role === 'reference' && ledger.status !== 'reference_authorized') {
    throw coded('A8 reference is not authorized.', 'P15_A8_REFERENCE_NOT_AUTHORIZED');
  }
  if ((role === 'control' || role === 'reference') && ledger.budget[role].used >= 1) {
    throw coded('A8 experiment lane is already consumed.', 'P15_A8_EXPERIMENT_BUDGET_CONSUMED');
  }
  if (role === 'control' && ledger.status !== 'control_authorized') {
    throw coded('A8 control is not authorized.', 'P15_A8_CONTROL_CONFIRMATION_REQUIRED');
  }
  const run = normalizeRun(ledger, input);
  const next = withoutDigest(ledger);
  next.runs[role] = run;
  next.budget[role].used = 1;
  next.liveAuthorization[role] = false;
  if (role === 'control') {
    next.status = run.outcome === 'process_observed' && run.stableExactTitleProcess
      ? 'control_passed_reference_confirmation_required'
      : 'control_failed_or_inconclusive';
  } else {
    next.status = 'experiment_consumed';
  }
  return seal(next);
}

function authorizeControl(ledger, exactConfirmation) {
  verify(ledger);
  const expected = `LAUNCH CHIMERA P15 A8 CONTROL ${ledger.titles.control}`;
  if (ledger.status !== 'host_qualified_control_pending' || ledger.budget.control.used !== 0) {
    throw coded('A8 control lane is not pending.', 'P15_A8_EXPERIMENT_BUDGET_CONSUMED');
  }
  if (exactConfirmation !== expected) {
    throw coded('A8 exact control confirmation is required.', 'P15_A8_CONTROL_CONFIRMATION_REQUIRED');
  }
  const next = withoutDigest(ledger);
  next.status = 'control_authorized';
  next.liveAuthorization.control = true;
  return seal(next);
}

function authorizeReference(ledger, exactConfirmation) {
  verify(ledger);
  if (ledger.status !== 'control_passed_reference_confirmation_required'
      || ledger.runs.control?.stableExactTitleProcess !== true
      || ledger.runs.control?.outcome !== 'process_observed') {
    throw coded('A8 control is not qualified.', 'P15_A8_CONTROL_NOT_QUALIFIED');
  }
  if (exactConfirmation !== REFERENCE_CONFIRMATION) {
    throw coded('A8 exact reference confirmation is required.', 'P15_A8_REFERENCE_CONFIRMATION_REQUIRED');
  }
  const next = withoutDigest(ledger);
  next.status = 'reference_authorized';
  next.liveAuthorization.reference = true;
  return seal(next);
}

module.exports = {
  REFERENCE_CONFIRMATION,
  authorizeControl,
  authorizeReference,
  createA8ExperimentLedger,
  recordExperimentRun,
};
