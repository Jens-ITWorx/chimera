'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createInstallRecipeService } = require('./install-recipe-service');

const SCHEMA = 1;
const SECRET = /"(?:password|passwd|secret|token|authorization|cookie)"\s*:/i;
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'needs_attention']);
function orchestrationError(message, code, details = {}) { return Object.assign(new Error(message), { code, details }); }
function cloneSafe(value) {
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, 'utf8') > 512 * 1024) throw orchestrationError('Installatieplan is te groot.', 'INSTALL_PLAN_SIZE');
  if (SECRET.test(json)) throw orchestrationError('Secrets mogen niet in een duurzaam installatierecord staan.', 'INSTALL_PLAN_SECRET');
  return JSON.parse(json);
}

function createInstallOrchestratorService({
  storageFile,
  recipeService = createInstallRecipeService(),
  adapters = {},
  artifactStore,
  recovery,
  finalVerification,
  audit = () => {},
  now = () => Date.now(),
  uuid = () => crypto.randomUUID(),
  hooks = {},
} = {}) {
  if (!storageFile || !artifactStore?.verify || !recovery?.prepare || !finalVerification?.verify) throw new TypeError('Durable storage, artifact, recovery and final-verification adapters are required');
  let jobs = [];
  function publicJob(job) { return cloneSafe(job); }
  function persist() {
    fs.mkdirSync(path.dirname(storageFile), { recursive: true, mode: 0o750 });
    const temporary = `${storageFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify({ schema: SCHEMA, savedAt: now(), jobs }, null, 2)}\n`, { mode: 0o640 });
    fs.renameSync(temporary, storageFile);
  }
  function restore() {
    if (!fs.existsSync(storageFile)) return;
    const value = JSON.parse(fs.readFileSync(storageFile, 'utf8'));
    if (value.schema !== SCHEMA || !Array.isArray(value.jobs)) throw orchestrationError('Onbekend install-orchestrationjournal.', 'INSTALL_JOURNAL_SCHEMA');
    jobs = value.jobs.map(job => {
      if (job.status === 'running' || job.status === 'verifying') { job.status = 'interrupted'; job.error = 'Onderbroken door herstart; expliciet hervatten vereist.'; }
      job.children = (job.children || []).map(child => ['running', 'verifying'].includes(child.status) ? { ...child, status: 'interrupted', error: 'Onderbroken door herstart.' } : child);
      return cloneSafe(job);
    });
    persist();
  }
  function getInternal(id) { const job = jobs.find(item => item.id === id); if (!job) throw orchestrationError('Installatiejob niet gevonden.', 'INSTALL_JOB_NOT_FOUND'); return job; }
  function get(id) { return publicJob(getInternal(id)); }
  function list() { return jobs.map(publicJob); }
  function adapterFor(action) { const adapter = adapters[action]; if (!adapter?.probe || !adapter?.execute || !adapter?.verify) throw orchestrationError(`Geen veilige adapter voor ${action}.`, 'INSTALL_ADAPTER_UNAVAILABLE', { action }); return adapter; }

  async function preflight({ packageSet, frozenRecipe, target }) {
    if (!target || !Number.isFinite(target.freeBytes) || !target.volumeId || !target.consoleProfileId || !target.destinationCapabilities) throw orchestrationError('Semantische doel- en ruimtegegevens ontbreken.', 'INSTALL_TARGET_INVALID');
    const components = new Map(packageSet.components.map(component => [component.componentId, component]));
    let requiredBytes = 0;
    const probes = new Map();
    for (const step of frozenRecipe.recipe.orderedSteps) {
      const component = components.get(step.componentId);
      if (!component) throw orchestrationError(`Component ontbreekt: ${step.componentId}.`, 'INSTALL_COMPONENT_MISSING');
      const artifact = await artifactStore.verify(component);
      if (!artifact?.verified || artifact.sha256 !== component.sha256 || Number(artifact.size) !== Number(component.size)) throw orchestrationError(`Artifactcontrole mislukt: ${step.componentId}.`, 'INSTALL_ARTIFACT_INVALID', { componentId: step.componentId });
      if (step.required) requiredBytes += Number(component.size || 0);
      if (!probes.has(step.action)) probes.set(step.action, await adapterFor(step.action).probe({ target: cloneSafe(target), action: step.action }));
      if (probes.get(step.action)?.available !== true) throw orchestrationError(`Adapterservice niet beschikbaar voor ${step.action}.`, 'INSTALL_SERVICE_UNAVAILABLE', { action: step.action });
    }
    if (requiredBytes > Number(target.freeBytes)) throw orchestrationError('Onvoldoende vrije ruimte voor vereiste componenten.', 'INSTALL_SPACE', { requiredBytes, freeBytes: target.freeBytes });
    return { requiredBytes, artifactCount: frozenRecipe.recipe.orderedSteps.length, adapters: [...probes].map(([action, result]) => ({ action, version: result.version || null, available: true })) };
  }

  async function create(input = {}) {
    const idempotencyKey = String(input.idempotencyKey || '').trim();
    if (!idempotencyKey || idempotencyKey.length > 200) throw orchestrationError('Idempotency key is verplicht.', 'INSTALL_IDEMPOTENCY');
    const duplicate = jobs.find(job => job.idempotencyKey === idempotencyKey && job.status !== 'cancelled');
    if (duplicate) return { job: publicJob(duplicate), deduplicated: true };
    const id = uuid();
    const frozenRecipe = recipeService.freezeForJob(id, input.recipe, input.packageSet, { destinationCapabilities: input.target?.destinationCapabilities, expectedRecipeVersion: input.expectedRecipeVersion });
    const target = cloneSafe(input.target);
    const preflightResult = await preflight({ packageSet: input.packageSet, frozenRecipe, target });
    const recoveryPoint = cloneSafe(await recovery.prepare({ jobId: id, target, recipeSha256: frozenRecipe.recipeSha256 }));
    if (!recoveryPoint?.id) throw orchestrationError('Recoverypoint kon niet worden voorbereid.', 'INSTALL_RECOVERY');
    const components = new Map(input.packageSet.components.map(component => [component.componentId, component]));
    const job = {
      schema: SCHEMA, id, idempotencyKey, status: 'queued', createdAt: now(), startedAt: null, completedAt: null, error: null, cancelRequested: false,
      target, recipeSnapshot: frozenRecipe, packageSet: cloneSafe(input.packageSet), preflight: preflightResult, recovery: recoveryPoint, finalEvidence: null,
      children: frozenRecipe.recipe.orderedSteps.map(step => ({ id: `${id}:${step.id}`, stepId: step.id, componentId: step.componentId, action: step.action, required: step.required, dependsOn: [...step.dependsOn], status: 'queued', attempts: 0, startedAt: null, completedAt: null, verified: false, artifact: { sha256: components.get(step.componentId).sha256, size: components.get(step.componentId).size }, outputEvidence: null, error: null })),
    };
    jobs.push(job); persist(); audit('install-job-created', { jobId: id, recipeSha256: frozenRecipe.recipeSha256, recoveryId: recoveryPoint.id });
    return { job: publicJob(job), deduplicated: false };
  }

  function blockPending(job, failedStepId, reason) {
    for (const child of job.children) if (!['completed', 'failed', 'cancelled'].includes(child.status)) { child.status = 'blocked'; child.error = reason; child.blockedBy = failedStepId; }
  }
  async function reconcileFinal(job) {
    job.status = 'verifying'; persist();
    const finalEvidence = cloneSafe(await finalVerification.verify({ job: publicJob(job), target: cloneSafe(job.target) }));
    job.finalEvidence = finalEvidence;
    job.completedAt = now();
    if (finalEvidence?.verified !== true) {
      job.status = 'needs_attention';
      job.error = L('The final check on your PS5 did not confirm the install.', 'Finale library-/consoleverificatie bevestigde het verwachte resultaat niet.');
      persist();
      audit('install-job-needs-attention', { jobId: job.id, recipeSha256: job.recipeSnapshot.recipeSha256, outcome: finalEvidence?.outcome || 'unconfirmed', evidenceDigest: finalEvidence?.evidenceDigest || null });
      return publicJob(job);
    }
    job.status = 'completed'; job.error = null; persist(); audit('install-job-completed', { jobId: job.id, recipeSha256: job.recipeSnapshot.recipeSha256 });
    return publicJob(job);
  }
  async function run(id) {
    const job = getInternal(id);
    if (job.status === 'completed') return publicJob(job);
    if (job.status === 'needs_attention' && job.children.every(child => child.status === 'completed' && child.verified)) return reconcileFinal(job);
    if (!['queued', 'interrupted'].includes(job.status)) throw orchestrationError(`Job kan niet starten vanuit ${job.status}.`, 'INSTALL_JOB_STATE');
    job.status = 'running'; job.startedAt ||= now(); job.error = null; job.cancelRequested = false; persist();
    const components = new Map(job.packageSet.components.map(component => [component.componentId, component]));
    try {
      for (const child of job.children) {
        if (child.status === 'completed' && child.verified) continue;
        if (job.cancelRequested) throw orchestrationError('Installatiejob geannuleerd.', 'INSTALL_CANCELLED');
        const missingDependency = child.dependsOn.find(stepId => job.children.find(item => item.stepId === stepId)?.status !== 'completed');
        if (missingDependency) throw orchestrationError(`Dependency ${missingDependency} is niet voltooid.`, 'INSTALL_DEPENDENCY_BLOCKED', { stepId: child.stepId });
        const adapter = adapterFor(child.action); const component = components.get(child.componentId);
        child.status = 'running'; child.attempts += 1; child.startedAt = now(); child.error = null; persist();
        const output = cloneSafe(await adapter.execute({ jobId: job.id, childId: child.id, component: cloneSafe(component), target: cloneSafe(job.target), idempotencyKey: `${job.id}:${child.stepId}`, recovery: cloneSafe(job.recovery) }));
        if (job.cancelRequested) throw orchestrationError('Installatiejob geannuleerd.', 'INSTALL_CANCELLED');
        child.status = 'verifying'; child.outputEvidence = output; persist();
        const evidence = cloneSafe(await adapter.verify({ jobId: job.id, childId: child.id, component: cloneSafe(component), target: cloneSafe(job.target), outputEvidence: output }));
        if (evidence?.verified !== true) throw orchestrationError(`Post-verificatie mislukt voor ${child.stepId}.`, 'INSTALL_CHILD_VERIFY');
        child.status = 'completed'; child.verified = true; child.completedAt = now(); child.outputEvidence = evidence; persist();
        await hooks.afterChildVerified?.(publicJob(job), cloneSafe(child));
      }
      return reconcileFinal(job);
    } catch (error) {
      if (error?.code === 'PROCESS_INTERRUPTED') { persist(); throw error; }
      const active = job.children.find(child => ['running', 'verifying', 'interrupted'].includes(child.status));
      if (active) { active.status = error?.code === 'INSTALL_CANCELLED' ? 'cancelled' : 'failed'; active.error = String(error.message || error); active.completedAt = now(); }
      job.status = error?.code === 'INSTALL_CANCELLED' ? 'cancelled' : 'failed'; job.error = String(error.message || error); job.completedAt = now(); blockPending(job, active?.stepId || null, job.error); persist(); audit('install-job-stopped', { jobId: job.id, status: job.status, recoveryId: job.recovery.id, error: job.error });
      return publicJob(job);
    }
  }

  function resume(id) {
    const job = getInternal(id);
    if (!['interrupted', 'failed'].includes(job.status)) throw orchestrationError('Alleen onderbroken of mislukte jobs kunnen expliciet hervatten.', 'INSTALL_RESUME_STATE');
    for (const child of job.children) if (child.status !== 'completed' || !child.verified) { child.status = 'queued'; child.error = null; delete child.blockedBy; }
    job.status = 'interrupted'; job.error = null; job.completedAt = null; persist(); audit('install-job-resume-requested', { jobId: job.id }); return publicJob(job);
  }
  async function cancel(id) {
    const job = getInternal(id);
    if (TERMINAL.has(job.status)) return publicJob(job);
    job.cancelRequested = true;
    const active = job.children.find(child => ['running', 'verifying'].includes(child.status));
    if (active) await adapters[active.action]?.cancel?.({ jobId: job.id, childId: active.id });
    if (job.status !== 'running' && job.status !== 'verifying') { job.status = 'cancelled'; job.completedAt = now(); blockPending(job, null, 'Geannuleerd; recoverypoint blijft behouden.'); }
    persist(); audit('install-job-cancel-requested', { jobId: job.id, recoveryId: job.recovery.id }); return publicJob(job);
  }
  restore();
  return Object.freeze({ cancel, create, get, list, resume, run });
}

module.exports = { createInstallOrchestratorService };
