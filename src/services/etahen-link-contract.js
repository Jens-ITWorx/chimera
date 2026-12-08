'use strict';

const crypto = require('crypto');

const SAFE_CAPABILITIES = new Set([
  'etahen.runtime.detect',
  'console.inventory.read',
  'console.storage.read',
  'console.logs.export',
  'artifact.stage',
  'artifact.hash.sha256',
]);

const MUTATING_CAPABILITIES = new Set([
  'package.install.etahen-dpi-v1',
  'package.install.etahen-dpi-v2',
  'homebrew.deploy',
  'backup.restore',
]);

const COMMANDS = Object.freeze({
  'runtime.status': { capability: 'etahen.runtime.detect', risk: 'read' },
  'inventory.scan': { capability: 'console.inventory.read', risk: 'read' },
  'storage.list': { capability: 'console.storage.read', risk: 'read' },
  'logs.export': { capability: 'console.logs.export', risk: 'read' },
  'artifact.stage': { capability: 'artifact.stage', risk: 'staging' },
  'artifact.hash': { capability: 'artifact.hash.sha256', risk: 'read' },
  'package.preflight': { capability: 'package.install.etahen-dpi-v1', risk: 'preflight' },
  'package.install': { capability: 'package.install.etahen-dpi-v1', risk: 'mutating' },
});

const FORBIDDEN_KEYS = new Set([
  'command', 'shell', 'script', 'elf', 'payload', 'rawPath', 'path', 'url', 'host', 'port',
]);

function exactString(value, name, pattern, max = 128) {
  const normalized = String(value || '');
  if (!normalized || normalized.length > max || !pattern.test(normalized)) {
    throw Object.assign(new Error(`Invalid ${name}.`), { code: 'ETAHEN_LINK_INVALID_IDENTITY' });
  }
  return normalized;
}

function createRuntimeIdentity(input = {}) {
  const version = exactString(input.version, 'etaHEN version', /^[A-Za-z0-9._+-]+$/, 48);
  const binarySha256 = exactString(input.binarySha256, 'etaHEN hash', /^[a-f0-9]{64}$/, 64);
  const firmware = exactString(input.firmware, 'firmware', /^[0-9]{1,2}\.[0-9]{2}$/, 8);
  const runtimeEpoch = exactString(input.runtimeEpoch, 'runtime epoch', /^[A-Za-z0-9_-]{8,96}$/, 96);
  return Object.freeze({ kind: 'etahen', version, binarySha256, firmware, runtimeEpoch });
}

function matchCompatibility(identity, profiles = []) {
  const match = profiles.find(profile => profile
    && profile.etahenVersion === identity.version
    && profile.binarySha256 === identity.binarySha256
    && Array.isArray(profile.firmwares)
    && profile.firmwares.includes(identity.firmware));
  return match
    ? Object.freeze({ level: 'verified', profileId: String(match.id), capabilities: [...new Set(match.capabilities || [])] })
    : Object.freeze({ level: 'detected-unverified', profileId: null, capabilities: [...SAFE_CAPABILITIES] });
}

function capabilityState(name, { compatibility, authorized = [], healthy = [] } = {}) {
  if (!SAFE_CAPABILITIES.has(name) && !MUTATING_CAPABILITIES.has(name)) {
    throw Object.assign(new Error('Unknown capability.'), { code: 'ETAHEN_LINK_UNKNOWN_CAPABILITY' });
  }
  const available = Boolean(compatibility?.capabilities?.includes(name));
  const isMutating = MUTATING_CAPABILITIES.has(name);
  return Object.freeze({
    name,
    risk: isMutating ? 'mutating' : (name === 'artifact.stage' ? 'staging' : 'read'),
    available,
    authorized: available && authorized.includes(name),
    healthy: available && healthy.includes(name),
    compatibility: compatibility?.level || 'unavailable',
  });
}

function rejectForbiddenShape(value, depth = 0) {
  if (depth > 8) throw Object.assign(new Error('Command nesting is too deep.'), { code: 'ETAHEN_LINK_SCHEMA_DEPTH' });
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw Object.assign(new Error(`Forbidden command field: ${key}.`), { code: 'ETAHEN_LINK_FORBIDDEN_FIELD' });
    rejectForbiddenShape(child, depth + 1);
  }
}

function validateJob(job, context = {}) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) throw Object.assign(new Error('Job must be an object.'), { code: 'ETAHEN_LINK_INVALID_JOB' });
  rejectForbiddenShape(job.input || {});
  const definition = COMMANDS[job.type];
  if (!definition) throw Object.assign(new Error('Unknown job type.'), { code: 'ETAHEN_LINK_UNKNOWN_JOB' });
  const jobId = exactString(job.jobId, 'job ID', /^[A-Za-z0-9_-]{8,96}$/, 96);
  const runtimeEpoch = exactString(job.runtimeEpoch, 'runtime epoch', /^[A-Za-z0-9_-]{8,96}$/, 96);
  if (runtimeEpoch !== context.runtimeEpoch) throw Object.assign(new Error('Runtime epoch is stale.'), { code: 'ETAHEN_LINK_STALE_RUNTIME' });
  const state = context.capabilities?.find(item => item.name === definition.capability);
  if (!state?.available || !state.healthy) throw Object.assign(new Error('Required capability is unavailable.'), { code: 'ETAHEN_LINK_CAPABILITY_UNAVAILABLE' });
  if (definition.risk === 'mutating' && (!state.authorized || job.confirmationEpoch !== runtimeEpoch)) {
    throw Object.assign(new Error('Fresh exact authorization is required.'), { code: 'ETAHEN_LINK_CONFIRMATION_REQUIRED' });
  }
  return Object.freeze({ jobId, type: job.type, risk: definition.risk, capability: definition.capability, input: Object.freeze({ ...(job.input || {}) }) });
}

function reconcileRuntimeLoss(job) {
  const current = String(job?.status || '');
  if (current === 'applying' || current === 'verifying') return Object.freeze({ ...job, status: 'outcome_unknown', confirmationEpoch: null });
  if (['proposed', 'preflighted', 'confirmed'].includes(current)) return Object.freeze({ ...job, status: 'paused', confirmationEpoch: null });
  return Object.freeze({ ...job, confirmationEpoch: null });
}

function newRuntimeEpoch(seed = crypto.randomUUID()) {
  return crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, 32);
}

module.exports = {
  COMMANDS,
  SAFE_CAPABILITIES,
  MUTATING_CAPABILITIES,
  createRuntimeIdentity,
  matchCompatibility,
  capabilityState,
  validateJob,
  reconcileRuntimeLoss,
  newRuntimeEpoch,
};
