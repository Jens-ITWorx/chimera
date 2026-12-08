'use strict';

const crypto = require('node:crypto');
const { P15_A10_RUNTIME_PROFILE } = require('./ps5-p15-a10-runtime-profile');

const CONFIRMATIONS = Object.freeze({
  stage: 'STAGE CHIMERA P15 A10 TRANSITION RUNTIME',
  payload: 'START PS5 A10 PROFILE PAYLOAD',
  restore: 'RESTORE PS5 PRODUCTION PROFILE RUNTIME',
});

function failure(message, code, details = null) { return Object.assign(new Error(message), { code, details }); }
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function digest(value) { return crypto.createHash('sha256').update(stable(value)).digest('hex'); }
function actorDigest(actorId) {
  const actor = String(actorId || '');
  if (!actor || actor.length > 160) throw failure('Een geldige aangemelde sessie is vereist.', 'P15_A10_RUNTIME_ACTOR_REQUIRED');
  return digest({ actor });
}
function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function createP15A10RuntimeStageService({
  productionRuntime,
  diagnosticRuntime,
  profile = P15_A10_RUNTIME_PROFILE,
  now = Date.now,
  ttlMs = 120_000,
} = {}) {
  for (const [label, runtime] of [['production', productionRuntime], ['diagnostic', diagnosticRuntime]]) {
    if (!runtime || typeof runtime.status !== 'function' || typeof runtime.startEngine !== 'function' || typeof runtime.stopEngine !== 'function') {
      throw new TypeError(`De ${label} PS5Upload-runtimeadapter is onvolledig.`);
    }
  }
  if (typeof productionRuntime.runtimeIdentity !== 'function') throw new TypeError('De productieruntime mist een identityadapter.');
  if (typeof diagnosticRuntime.startPayload !== 'function' || typeof diagnosticRuntime.runtimeIdentity !== 'function') throw new TypeError('De A10-runtime mist payload- en identityadapters.');
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 30_000 || ttlMs > 300_000) throw new TypeError('De A10-runtimeplan-TTL moet tussen 30 en 300 seconden liggen.');
  let currentPlan = null;
  let transitionEvidence = null;
  let mutationInProgress = false;

  async function snapshots() {
    const [production, productionIdentity, diagnostic, diagnosticIdentity] = await Promise.all([
      productionRuntime.status(),
      productionRuntime.runtimeIdentity(),
      diagnosticRuntime.status(),
      diagnosticRuntime.runtimeIdentity(),
    ]);
    return { production, productionIdentity, diagnostic, diagnosticIdentity };
  }
  function assertArtifacts({ production, diagnostic }) {
    if (production?.engine?.verified !== true || production.engine.available !== true || production.engine.processOwned !== true
        || production?.payload?.verified !== true) {
      throw failure('De exact geattesteerde en door Chimera beheerde productieruntime is niet herstelbaar.', 'P15_A10_PRODUCTION_RUNTIME_NOT_RESTORABLE');
    }
    if (diagnostic?.engine?.verified !== true || diagnostic.engine.sha256 !== profile.engine.sha256
        || diagnostic?.payload?.verified !== true || diagnostic.payload.sha256 !== profile.payload.sha256) {
      throw failure('De bevroren A10-runtimeartifacts zijn niet exact verifieerbaar.', 'P15_A10_DIAGNOSTIC_ARTIFACT_DRIFT');
    }
  }
  function assertProductionIdentity(identity) {
    if (identity?.schema !== 'chimera.ps5upload-runtime-identity.v1' || identity.lane !== 'production'
        || identity.status !== 'exact' || identity.mutationAllowed !== true) {
      throw failure('De productieruntime-identiteit is niet exact bewezen vóór de A10-overdracht.', 'P15_A10_PRODUCTION_RUNTIME_IDENTITY_UNPROVEN', identity || null);
    }
  }
  function currentTransitionEvidence(diagnosticIdentity) {
    if (!transitionEvidence) return null;
    if (Number(now()) >= transitionEvidence.expiresAt) {
      transitionEvidence = null;
      return null;
    }
    const productionExact = transitionEvidence.production?.identity?.schema === 'chimera.ps5upload-runtime-identity.v1'
      && transitionEvidence.production.identity.lane === 'production'
      && transitionEvidence.production.identity.status === 'exact'
      && transitionEvidence.production.identity.mutationAllowed === true;
    const diagnosticExact = transitionEvidence.diagnostic?.identity?.schema === 'chimera.ps5upload-runtime-identity.v1'
      && transitionEvidence.diagnostic.identity.lane === 'diagnostic'
      && transitionEvidence.diagnostic.identity.status === 'exact'
      && transitionEvidence.diagnostic.identity.mutationAllowed === true
      && transitionEvidence.diagnostic.identity.expected?.diagnostic?.identity === profile.identity
      && diagnosticIdentity?.lane === 'diagnostic'
      && diagnosticIdentity.status === 'exact'
      && diagnosticIdentity.mutationAllowed === true
      && diagnosticIdentity.expected?.diagnostic?.identity === profile.identity
      && digest(diagnosticIdentity) === transitionEvidence.diagnostic.identityDigest;
    return deepFreeze({ ...transitionEvidence, valid: productionExact && diagnosticExact });
  }
  async function status() {
    const runtime = await snapshots();
    return deepFreeze({
      schema: 'chimera.p15-a10-runtime-stage-status.v1',
      profile: { identity: profile.identity, engineSha256: profile.engine.sha256, payloadSha256: profile.payload.sha256 },
      production: runtime.production,
      diagnostic: runtime.diagnostic,
      diagnosticIdentity: runtime.diagnosticIdentity,
      transitionEvidence: currentTransitionEvidence(runtime.diagnosticIdentity),
      planActive: Boolean(currentPlan && Number(now()) < currentPlan.publicPlan.expiresAt),
      liveActionAuthorized: false,
      payloadStartAuthorized: false,
      productionRestorable: false,
    });
  }
  async function plan(actorId) {
    if (mutationInProgress || (currentPlan && Number(now()) < currentPlan.publicPlan.expiresAt)) throw failure('Er bestaat al een actieve A10-runtimehandeling.', 'P15_A10_RUNTIME_BUSY');
    mutationInProgress = true;
    try {
      const runtime = await snapshots();
      assertArtifacts(runtime);
      assertProductionIdentity(runtime.productionIdentity);
      if (runtime.diagnostic.engine.available === true) throw failure('De A10-engine is al actief; maak geen tweede stageplan.', 'P15_A10_RUNTIME_ALREADY_ACTIVE');
      const createdAt = Number(now());
      const body = {
        schema: 'chimera.p15-a10-runtime-stage-plan.v1',
        nonce: crypto.randomUUID(),
        createdAt,
        expiresAt: createdAt + ttlMs,
        profileIdentity: profile.identity,
        profilePlanDigest: profile.planDigest,
        sourceSha256: profile.sourceSha256,
        diffSha256: profile.diffSha256,
        productionEngineSha256: runtime.production.engine.sha256,
        productionPayloadSha256: runtime.production.payload.sha256,
        productionIdentityDigest: digest(runtime.productionIdentity),
        diagnosticEngineSha256: profile.engine.sha256,
        diagnosticPayloadSha256: profile.payload.sha256,
        confirmation: CONFIRMATIONS.stage,
        liveActionAuthorized: false,
        payloadStartAuthorized: false,
        automaticPayloadStart: false,
        productionRestorable: false,
      };
      const publicPlan = deepFreeze({ ...body, planDigest: digest(body) });
      currentPlan = { publicPlan, actorDigest: actorDigest(actorId) };
      return publicPlan;
    } finally { mutationInProgress = false; }
  }
  async function stage(input = {}, actorId) {
    if (mutationInProgress) throw failure('Een A10-runtimehandeling is al actief.', 'P15_A10_RUNTIME_BUSY');
    if (!currentPlan) throw failure('Maak eerst een vers A10-runtime-stageplan.', 'P15_A10_RUNTIME_PLAN_REQUIRED');
    const planValue = currentPlan.publicPlan;
    if (actorDigest(actorId) !== currentPlan.actorDigest) throw failure('Het A10-runtimeplan hoort bij een andere sessie.', 'P15_A10_RUNTIME_ACTOR_MISMATCH');
    if (Number(now()) >= planValue.expiresAt) { currentPlan = null; throw failure('Het A10-runtimeplan is verlopen.', 'P15_A10_RUNTIME_PLAN_EXPIRED'); }
    if (String(input.planDigest || '') !== planValue.planDigest) throw failure('Het A10-runtimeplan komt niet overeen.', 'P15_A10_RUNTIME_PLAN_MISMATCH');
    if (String(input.confirmation || '') !== CONFIRMATIONS.stage) throw failure(`Exacte bevestiging vereist: ${CONFIRMATIONS.stage}`, 'P15_A10_RUNTIME_CONFIRMATION');
    currentPlan = null;
    mutationInProgress = true;
    let productionStopped = false;
    try {
      const runtime = await snapshots();
      assertArtifacts(runtime);
      assertProductionIdentity(runtime.productionIdentity);
      if (runtime.production.engine.sha256 !== planValue.productionEngineSha256 || runtime.production.payload.sha256 !== planValue.productionPayloadSha256) {
        throw failure('De productieruntime wijzigde na het A10-stageplan.', 'P15_A10_RUNTIME_PLAN_MISMATCH');
      }
      if (digest(runtime.productionIdentity) !== planValue.productionIdentityDigest) throw failure('De productieruntime-identiteit wijzigde na het A10-stageplan.', 'P15_A10_RUNTIME_PLAN_MISMATCH');
      const stopped = await productionRuntime.stopEngine();
      productionStopped = stopped?.stopped === true && stopped.endpointReleased === true && stopped.identityGone === true;
      if (!productionStopped) throw failure('De beheerde productie-engine kon niet veilig worden gestopt.', 'P15_A10_PRODUCTION_RUNTIME_STOP_FAILED');
      const diagnosticStarted = await diagnosticRuntime.startEngine();
      const diagnosticStatus = await diagnosticRuntime.status();
      if (diagnosticStarted?.available !== true || diagnosticStatus?.engine?.available !== true || diagnosticStatus.engine.processOwned !== true) {
        throw failure('De exacte A10-engine werd niet aantoonbaar actief.', 'P15_A10_DIAGNOSTIC_RUNTIME_START_UNPROVEN');
      }
      const observedAt = Number(now());
      transitionEvidence = deepFreeze({
        schema: 'chimera.p15-a10-runtime-transition-evidence.v1',
        profileIdentity: profile.identity,
        profilePlanDigest: profile.planDigest,
        observedAt,
        expiresAt: observedAt + ttlMs,
        production: { identity: runtime.productionIdentity, identityDigest: planValue.productionIdentityDigest },
        diagnostic: null,
      });
      return deepFreeze({
        schema: 'chimera.p15-a10-runtime-stage-result.v1',
        runtimeState: 'diagnostic_engine_active',
        profileIdentity: profile.identity,
        planDigest: planValue.planDigest,
        payloadStarted: false,
        liveConsoleMutation: false,
        productionRestorable: false,
      });
    } catch (error) {
      transitionEvidence = null;
      let diagnosticStopped = false;
      let productionRestored = false;
      if (productionStopped) {
        try {
          const stopped = await diagnosticRuntime.stopEngine();
          diagnosticStopped = stopped?.stopped === true && stopped.endpointReleased === true && stopped.identityGone === true;
        } catch (_) { diagnosticStopped = false; }
        if (diagnosticStopped) {
          try {
            const restored = await productionRuntime.startEngine();
            const restoredStatus = await productionRuntime.status();
            productionRestored = restored?.available === true && restoredStatus?.engine?.available === true
              && restoredStatus.engine.processOwned === true;
          }
          catch (_) { productionRestored = false; }
        }
      }
      throw failure('De A10-engine kon niet worden gestart; productieherstel is vastgelegd.', 'P15_A10_RUNTIME_STAGE_FAILED', {
        cause: error.code || error.name || 'unknown', diagnosticStopped, productionRestored,
      });
    } finally { mutationInProgress = false; }
  }
  async function startPayload(input = {}) {
    if (mutationInProgress) throw failure('Een A10-runtimehandeling is al actief.', 'P15_A10_RUNTIME_BUSY');
    if (String(input.confirmation || '') !== CONFIRMATIONS.payload) throw failure(`Exacte bevestiging vereist: ${CONFIRMATIONS.payload}`, 'P15_A10_PAYLOAD_CONFIRMATION');
    mutationInProgress = true;
    try {
      if (!transitionEvidence || Number(now()) >= transitionEvidence.expiresAt) {
        transitionEvidence = null;
        throw failure('Het gecontroleerde productie-naar-A10-overdrachtsbewijs ontbreekt of is verlopen.', 'P15_A10_TRANSITION_EVIDENCE_EXPIRED');
      }
      const diagnostic = await diagnosticRuntime.status();
      if (diagnostic?.engine?.available !== true || diagnostic.engine.processOwned !== true) throw failure('De exacte A10-engine is niet actief.', 'P15_A10_RUNTIME_NOT_ACTIVE');
      const result = await diagnosticRuntime.startPayload();
      const identity = await diagnosticRuntime.runtimeIdentity();
      if (result?.managementReady !== true || identity?.lane !== 'diagnostic' || identity.status !== 'exact' || identity.mutationAllowed !== true
          || identity.expected?.diagnostic?.identity !== profile.identity) {
        throw failure('De A10-payloadtransitie kon niet exact worden geattesteerd.', 'P15_A10_PAYLOAD_TRANSITION_UNPROVEN', { result, identity });
      }
      transitionEvidence = deepFreeze({
        ...transitionEvidence,
        diagnostic: { identity, identityDigest: digest(identity), observedAt: Number(now()) },
      });
      return deepFreeze({ ...result, identity, productionRestorable: false });
    } catch (error) {
      transitionEvidence = null;
      throw error;
    } finally { mutationInProgress = false; }
  }
  async function restore(input = {}) {
    if (mutationInProgress) throw failure('Een A10-runtimehandeling is al actief.', 'P15_A10_RUNTIME_BUSY');
    if (String(input.confirmation || '') !== CONFIRMATIONS.restore) throw failure(`Exacte bevestiging vereist: ${CONFIRMATIONS.restore}`, 'P15_A10_RESTORE_CONFIRMATION');
    mutationInProgress = true;
    transitionEvidence = null;
    try {
      const stopped = await diagnosticRuntime.stopEngine();
      if (stopped?.stopped !== true || stopped.endpointReleased !== true || stopped.identityGone !== true) {
        throw failure('De diagnostische engine kon niet veilig en volledig worden gestopt.', 'P15_A10_DIAGNOSTIC_RUNTIME_STOP_FAILED', stopped);
      }
      const restored = await productionRuntime.startEngine();
      const restoredStatus = await productionRuntime.status();
      if (restored?.available !== true || restoredStatus?.engine?.available !== true || restoredStatus.engine.processOwned !== true) {
        throw failure('De productie-engine werd niet aantoonbaar hersteld.', 'P15_A10_PRODUCTION_RUNTIME_RESTORE_FAILED');
      }
      return deepFreeze({ runtimeState: 'production_engine_active', diagnosticPayloadStopped: false, productionRestorable: false });
    } finally { mutationInProgress = false; }
  }

  return Object.freeze({ plan, restore, stage, startPayload, status });
}

module.exports = { CONFIRMATIONS, createP15A10RuntimeStageService };
