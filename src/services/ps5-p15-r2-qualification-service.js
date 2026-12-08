'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
  CONFIRMATION,
  TITLE_ID,
  armP15R2LaunchBudget,
  assessP15R2LaunchReadiness,
  classifyP15R2LaunchResult,
  consumeP15R2LaunchBudget,
  createP15R2LaunchBudget,
  createP15R2Profile,
  selectP15R2ObserverLane,
} = require('./ps5-p15-r2-qualification');

const STATE_SCHEMA = 'chimera.ps5-p15-r2-qualification-state.v1';
const PREFLIGHT_SCHEMA = 'chimera.ps5-p15-r2-preflight.v1';
const PREFLIGHT_GATES = Object.freeze([
  'production deployment', 'firmware', 'host PPSA artifact', 'installed PPSA',
  'production PS5Upload', 'A10 observer runtime', 'kstuff', 'ShellUI observer',
  'BigApp observer', 'process observer', 'klog observer', 'foreground clean',
]);

function coded(message, code, details = null) {
  return Object.assign(new Error(message), { code, details });
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function clone(value) {
  return structuredClone(value);
}

function initialState() {
  return {
    schema: STATE_SCHEMA,
    profile: null,
    readiness: null,
    budget: createP15R2LaunchBudget(),
    lastQualification: null,
    lastResult: null,
  };
}

function createFileStore(stateFile) {
  if (!path.isAbsolute(stateFile)) throw coded('P15-R2 state path must be absolute.', 'P15_R2_STATE_PATH_INVALID');
  return {
    async load() {
      try {
        return JSON.parse(await fs.readFile(stateFile, 'utf8'));
      } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
      }
    },
    async save(value) {
      await fs.mkdir(path.dirname(stateFile), { recursive: true });
      const temporary = `${stateFile}.${process.pid}.tmp`;
      await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(temporary, stateFile);
    },
  };
}

function validateState(value) {
  if (!value || value.schema !== STATE_SCHEMA || !value.budget || !Object.hasOwn(value, 'profile')
      || !Object.hasOwn(value, 'readiness') || !Object.hasOwn(value, 'lastResult')) {
    throw coded('P15-R2 qualification state is corrupt.', 'P15_R2_STATE_CORRUPT');
  }
  return { lastQualification: null, ...value };
}

function normalizePreflightMatrix(value) {
  const supplied = new Map((Array.isArray(value) ? value : []).map(row => [String(row?.gate || ''), row]));
  return PREFLIGHT_GATES.map(gate => {
    const row = supplied.get(gate);
    const pass = row?.result === 'PASS';
    return deepFreeze({
      gate,
      result: pass ? 'PASS' : 'FAIL',
      reason: pass ? null : String(row?.reason || 'evidence_unproven'),
    });
  });
}

function blockReadinessForMatrix(readiness) {
  if (!readiness.launchEligible) return readiness;
  return deepFreeze({
    ...clone(readiness),
    launchEligible: false,
    reasons: [...new Set([...(readiness.reasons || []), 'preflight_matrix_unproven'])],
    confirmation: null,
  });
}

function createP15R2QualificationService({ stateFile, stateStore, evidenceProvider, launchProvider, idFactory = () => crypto.randomUUID() } = {}) {
  const store = stateStore || createFileStore(stateFile);
  if (!evidenceProvider || typeof evidenceProvider.collect !== 'function') {
    throw coded('P15-R2 requires a read-only evidence provider.', 'P15_R2_EVIDENCE_PROVIDER_REQUIRED');
  }
  if (!launchProvider || typeof launchProvider.launch !== 'function') {
    throw coded('P15-R2 requires a gated launch provider.', 'P15_R2_LAUNCH_PROVIDER_REQUIRED');
  }
  let mutation = Promise.resolve();

  function exclusive(operation) {
    const result = mutation.then(operation, operation);
    mutation = result.catch(() => {});
    return result;
  }

  async function load() {
    const stored = await store.load();
    return stored == null ? initialState() : validateState(stored);
  }

  async function save(value) {
    await store.save(value);
    return deepFreeze(clone(value));
  }

  async function status() {
    return deepFreeze(clone(await load()));
  }

  async function preflight() {
    const evidence = await evidenceProvider.collect({ titleId: TITLE_ID, mode: 'preflight' });
    const matrix = normalizePreflightMatrix(evidence.preflightMatrix);
    const readiness = assessP15R2LaunchReadiness(evidence);
    const allGatesPass = matrix.every(row => row.result === 'PASS') && readiness.launchEligible;
    return deepFreeze({
      schema: PREFLIGHT_SCHEMA,
      titleId: TITLE_ID,
      collectedAt: new Date().toISOString(),
      matrix,
      allGatesPass,
      readiness: allGatesPass ? readiness : blockReadinessForMatrix(readiness),
      evidence: deepFreeze(clone(evidence.evidenceSummary || {})),
      qualificationAuthorized: allGatesPass,
      launchAuthorized: false,
    });
  }

  async function qualifyUnlocked() {
    const current = await load();
    if (current.budget.state === 'consumed') return deepFreeze(clone(current));
    const evidence = await evidenceProvider.collect({ titleId: TITLE_ID, mode: 'qualification' });
    const matrix = normalizePreflightMatrix(evidence.preflightMatrix);
    const matrixPasses = matrix.every(row => row.result === 'PASS');
    const assessedReadiness = assessP15R2LaunchReadiness(evidence);
    const rawReadiness = matrixPasses ? assessedReadiness : blockReadinessForMatrix(assessedReadiness);
    const lastQualification = {
      schema: PREFLIGHT_SCHEMA,
      titleId: TITLE_ID,
      collectedAt: new Date().toISOString(),
      matrix,
      allGatesPass: matrixPasses && assessedReadiness.launchEligible,
      evidence: clone(evidence.evidenceSummary || {}),
    };
    if (!rawReadiness.launchEligible) {
      return save({ ...current, profile: null, readiness: rawReadiness, lastQualification });
    }
    const profile = createP15R2Profile(evidence);
    const readiness = assessP15R2LaunchReadiness(profile);
    const budget = current.budget.state === 'armed'
      ? current.budget
      : armP15R2LaunchBudget(current.budget, readiness);
    return save({ ...current, profile, readiness, budget, lastQualification });
  }

  function qualify() {
    return exclusive(qualifyUnlocked);
  }

  async function preflightLaunch() {
    const current = await load();
    if (current.budget.state !== 'armed' || !current.profile) {
      throw coded('P15-R2 launch is not armed.', 'P15_R2_LAUNCH_BLOCKED', { readiness: current.readiness });
    }
    const evidence = await evidenceProvider.collect({ titleId: TITLE_ID, mode: 'prelaunch' });
    let freshProfile;
    try {
      freshProfile = createP15R2Profile(evidence);
    } catch (error) {
      throw coded('P15-R2 prelaunch evidence no longer passes.', 'P15_R2_PRELAUNCH_DRIFT', { cause: error.code, details: error.details });
    }
    if (freshProfile.fingerprint !== current.profile.fingerprint) {
      throw coded('P15-R2 immutable profile drifted before launch.', 'P15_R2_PRELAUNCH_DRIFT', {
        expected: current.profile.fingerprint,
        actual: freshProfile.fingerprint,
      });
    }
    return deepFreeze({
      schema: 'chimera.ps5-p15-r2-prelaunch.v1',
      ready: true,
      titleId: TITLE_ID,
      profileFingerprint: current.profile.fingerprint,
      observerLane: selectP15R2ObserverLane({ titleId: TITLE_ID, readiness: current.readiness }),
      confirmation: CONFIRMATION,
    });
  }

  async function launchUnlocked(input = {}) {
    const preflight = await preflightLaunch();
    const current = await load();
    const operationId = String(input.operationId || idFactory()).trim();
    const budget = consumeP15R2LaunchBudget(current.budget, {
      confirmation: input.confirmation,
      operationId,
      profileFingerprint: preflight.profileFingerprint,
    });
    await save({ ...current, budget, lastResult: null });
    try {
      const response = await launchProvider.launch({
        titleId: TITLE_ID,
        operationId,
        profileFingerprint: preflight.profileFingerprint,
        observerLane: preflight.observerLane,
      });
      const lastResult = classifyP15R2LaunchResult(response?.launchEvidence || response || {});
      return save({ ...(await load()), lastResult });
    } catch (error) {
      const lastResult = deepFreeze({
        schema: 'chimera.ps5-p15-r2-launch-result.v1',
        titleId: TITLE_ID,
        classification: 'dispatch_started_outcome_ambiguous',
        launchVerified: false,
        launchBudgetRearmAllowed: false,
        errorCode: String(error?.code || 'P15_R2_LAUNCH_PROVIDER_ERROR'),
      });
      await save({ ...(await load()), lastResult });
      throw coded('P15-R2 dispatch started but its outcome is ambiguous; budget remains consumed.', 'P15_R2_LAUNCH_OUTCOME_AMBIGUOUS', { cause: error?.code || null });
    }
  }

  function launch(input = {}) {
    return exclusive(() => launchUnlocked(input));
  }

  return Object.freeze({ qualify, preflight, preflightLaunch, status, launch });
}

module.exports = {
  STATE_SCHEMA,
  PREFLIGHT_GATES,
  createP15R2QualificationService,
};
