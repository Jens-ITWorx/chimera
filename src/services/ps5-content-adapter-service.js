'use strict';

const crypto = require('crypto');
const path = require('path');

const SHADOWMOUNT_PLUS_PROFILE = Object.freeze({
  id: 'shadowmountplus-1.6test11',
  provider: 'ShadowMountPlus',
  version: '1.6test11',
  revision: 'bcffa189975e41b91f191a214472e54bba9abb3e',
  mountRoot: '/mnt/shadowmnt',
});

const REQUIRED_CAPABILITIES = Object.freeze([
  'semanticVolumePaths',
  'transfer',
  'stage',
  'mount',
  'register',
  'postMountVerify',
]);

const TERMINAL_STATES = new Set(['verified', 'needs_attention']);

function createMemoryRunStore() {
  const rows = new Map();
  return Object.freeze({
    get: id => rows.has(id) ? structuredClone(rows.get(id)) : null,
    put: run => { rows.set(run.id, structuredClone(run)); return structuredClone(run); },
    list: () => [...rows.values()].map(row => structuredClone(row)),
  });
}

function unavailableLiveAdapter() {
  return Object.freeze({
    probe: () => ({
      provider: 'unavailable',
      version: null,
      revision: null,
      live: true,
      available: false,
      reason: 'No proven live PS5 transfer/stage/mount/register contract is configured.',
      capabilities: Object.fromEntries(REQUIRED_CAPABILITIES.map(key => [key, false])),
    }),
  });
}

function assertTitleId(value) {
  const titleId = String(value || '').trim().toUpperCase();
  if (!/^[A-Z]{4}[0-9]{5}$/.test(titleId)) throw new Error('A valid PS5 title ID is required.');
  return titleId;
}

function assertSemanticVolume(volume, requestedId) {
  if (!volume || String(volume.id) !== String(requestedId)) throw new Error('Selected semantic volume is unavailable.');
  if (!volume.adapterId || !Array.isArray(volume.consoleRoots) || volume.consoleRoots.length === 0) {
    throw new Error('Selected volume has no adapter-owned console path contract.');
  }
  const consoleRoots = volume.consoleRoots.map(root => assertAbsolutePath(root, [], 'volume root'));
  return Object.freeze({ ...volume, id: String(volume.id), adapterId: String(volume.adapterId), consoleRoots });
}

function isWithin(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}/`);
}

function assertAbsolutePath(value, allowedRoots, label) {
  const candidate = String(value || '');
  if (!candidate || candidate.includes('\0') || candidate.includes('\\') || !path.posix.isAbsolute(candidate)) {
    throw new Error(`Adapter returned an invalid ${label}.`);
  }
  const normalized = path.posix.normalize(candidate);
  if (normalized !== candidate || candidate.includes('/../') || candidate.endsWith('/..')) {
    throw new Error(`Adapter returned an unsafe ${label}.`);
  }
  if (allowedRoots.length && !allowedRoots.some(root => isWithin(root, candidate))) {
    throw new Error(`Adapter returned a ${label} outside the selected volume.`);
  }
  return candidate;
}

function normalizeArtifact(input) {
  const artifact = input && typeof input === 'object' ? input : {};
  const kind = String(artifact.kind || '');
  if (!['folder', 'image'].includes(kind)) throw new Error('Artifact kind must be folder or image.');
  const sourceRef = String(artifact.sourceRef || '');
  if (!sourceRef || sourceRef.length > 512 || /[\0\r\n]/.test(sourceRef)) throw new Error('A bounded opaque source reference is required.');
  const sha256 = String(artifact.sha256 || '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('A SHA-256 artifact digest is required.');
  const size = Number(artifact.size);
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('A positive artifact size is required.');
  const fileName = String(artifact.fileName || '');
  if (!fileName || fileName !== path.posix.basename(fileName) || /[\0\r\n\\]/.test(fileName)) throw new Error('A safe artifact file name is required.');
  if (kind === 'image' && !/\.(ffpkg|exfat|ffpfs)$/i.test(fileName)) throw new Error('Unsupported PS5 image format.');
  return Object.freeze({ kind, sourceRef, sha256, size, fileName });
}

function createTimeoutError(step) {
  const error = new Error(`PS5 adapter step timed out: ${step}.`);
  error.code = 'ADAPTER_TIMEOUT';
  error.step = step;
  return error;
}

async function withTimeout(step, timeoutMs, operation) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(createTimeoutError(step)), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function createPs5ContentAdapterService({
  adapter = unavailableLiveAdapter(),
  volumeResolver = { resolve: () => null },
  profile = SHADOWMOUNT_PLUS_PROFILE,
  runs = createMemoryRunStore(),
  timeoutMs = 30_000,
  now = () => Date.now(),
  uuid = () => crypto.randomUUID(),
} = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new Error('A positive adapter timeout is required.');

  function probe() {
    const result = adapter.probe();
    const capabilities = result?.capabilities || {};
    const pinned = result?.provider === profile.provider && result?.version === profile.version && result?.revision === profile.revision;
    const compatible = result?.available === true && pinned && REQUIRED_CAPABILITIES.every(key => capabilities[key] === true);
    return { ...result, capabilities, profileId: profile.id, pinned, compatible };
  }

  function requireCompatible() {
    const capability = probe();
    if (!capability.compatible) {
      throw new Error(`PS5 content adapter unavailable or capability mismatch for pinned profile ${profile.id}: ${capability.reason || capability.provider || 'unknown provider'}.`);
    }
    return capability;
  }

  function update(run, state, fields = {}) {
    if (TERMINAL_STATES.has(run.state) && run.state !== state) throw new Error('A terminal PS5 adapter run cannot transition.');
    const timestamp = now();
    return runs.put({
      ...run,
      ...fields,
      state,
      updatedAt: timestamp,
      history: [...run.history, { state, at: timestamp }],
    });
  }

  async function execute(run) {
    const volume = assertSemanticVolume(await volumeResolver.resolve(run.volumeId), run.volumeId);
    if (volume.adapterId !== run.adapterId) throw new Error('Selected volume adapter changed after planning.');
    const derived = adapter.derivePaths({ volume, titleId: run.titleId, artifact: run.artifact });
    const transferPath = assertAbsolutePath(derived?.transferPath, volume.consoleRoots, 'transfer path');
    const stagedPath = assertAbsolutePath(derived?.stagedPath, volume.consoleRoots, 'staging path');
    if (transferPath === stagedPath) throw new Error('Transfer and staging paths must remain distinct.');
    run = update(run, 'transferring', { paths: { transferPath, stagedPath } });

    try {
      const transferred = await withTimeout('transfer', timeoutMs, () => adapter.transfer({ runId: run.id, volume, artifact: run.artifact, destinationPath: transferPath }));
      if (transferred?.complete !== true || transferred?.sha256 !== run.artifact.sha256) throw new Error('Transfer did not return matching completion evidence.');
      run = update(run, 'transferred', { transferEvidence: transferred });

      run = update(run, 'staging');
      const staged = await withTimeout('stage', timeoutMs, () => adapter.stage({ runId: run.id, volume, artifact: run.artifact, transferPath, stagedPath }));
      if (staged?.ready !== true || staged?.path !== stagedPath) throw new Error('Staging did not return matching readiness evidence.');
      run = update(run, 'staged', { stageEvidence: staged });

      run = update(run, 'mounting');
      const mounted = await withTimeout('mount', timeoutMs, () => adapter.mount({ runId: run.id, titleId: run.titleId, volume, artifact: run.artifact, stagedPath }));
      const mountPath = assertAbsolutePath(mounted?.mountPath, [...volume.consoleRoots, profile.mountRoot], 'mount path');
      if (mounted?.mounted !== true) throw new Error('Mount adapter did not confirm its mount handoff.');
      run = update(run, 'mounted', { mountEvidence: mounted, paths: { ...run.paths, mountPath } });

      run = update(run, 'registering');
      const registered = await withTimeout('register', timeoutMs, () => adapter.register({ runId: run.id, titleId: run.titleId, mountPath, stagedPath, artifact: run.artifact }));
      if (registered?.accepted !== true) throw new Error('Registration adapter did not accept the title handoff.');
      run = update(run, 'registered', { registrationEvidence: registered });

      run = update(run, 'verifying');
      const verified = await withTimeout('postMountVerify', timeoutMs, () => adapter.verifyPostMount({ runId: run.id, titleId: run.titleId, mountPath, stagedPath, artifact: run.artifact }));
      if (verified?.mounted !== true || verified?.registered !== true || verified?.titleId !== run.titleId || verified?.mountPath !== mountPath) {
        throw new Error('Post-mount verification did not prove the expected mounted and registered title.');
      }
      return update(run, 'verified', { verificationEvidence: verified, verifiedAt: now(), error: null, failedStep: null });
    } catch (error) {
      const failedStep = error.step || run.state;
      return update(run, 'needs_attention', { error: error.code === 'ADAPTER_TIMEOUT' ? `timeout:${failedStep}` : String(error.message || error), failedStep });
    }
  }

  async function start({ titleId: rawTitleId, volumeId: rawVolumeId, artifact: rawArtifact } = {}) {
    const capability = requireCompatible();
    const titleId = assertTitleId(rawTitleId);
    const volumeId = String(rawVolumeId || '');
    if (!volumeId || volumeId.length > 128 || /[\0\r\n]/.test(volumeId)) throw new Error('A selected semantic volume ID is required.');
    const volume = assertSemanticVolume(await volumeResolver.resolve(volumeId), volumeId);
    if (volume.adapterId !== capability.provider) throw new Error('Selected volume is not owned by the compatible adapter.');
    const artifact = normalizeArtifact(rawArtifact);
    const createdAt = now();
    const run = runs.put({
      id: uuid(),
      profileId: profile.id,
      provider: capability.provider,
      providerVersion: capability.version,
      providerRevision: capability.revision,
      adapterId: volume.adapterId,
      titleId,
      volumeId,
      artifact,
      state: 'planned',
      paths: null,
      error: null,
      failedStep: null,
      createdAt,
      updatedAt: createdAt,
      history: [{ state: 'planned', at: createdAt }],
    });
    return execute(run);
  }

  return Object.freeze({ probe, start, get: runs.get, list: runs.list });
}

function createPs5ContentSimulator({ delayStep = null, delayMs = 0, probe = {}, overrides = {} } = {}) {
  const calls = [];
  const maybeDelay = step => delayStep === step ? new Promise(resolve => setTimeout(resolve, delayMs)) : Promise.resolve();
  const adapter = {
    probe: () => ({
      provider: SHADOWMOUNT_PLUS_PROFILE.provider,
      version: SHADOWMOUNT_PLUS_PROFILE.version,
      revision: SHADOWMOUNT_PLUS_PROFILE.revision,
      live: false,
      available: true,
      capabilities: Object.fromEntries(REQUIRED_CAPABILITIES.map(key => [key, true])),
      ...probe,
    }),
    derivePaths: ({ volume, titleId, artifact }) => ({
      transferPath: `${volume.consoleRoots[0]}/.chimera-transfer/${titleId}/${artifact.fileName}`,
      stagedPath: `${volume.consoleRoots[0]}/etaHEN/games/${titleId}/${artifact.fileName}`,
    }),
    transfer: async input => { calls.push('transfer'); await maybeDelay('transfer'); return { complete: true, sha256: input.artifact.sha256, bytes: input.artifact.size }; },
    stage: async input => { calls.push('stage'); await maybeDelay('stage'); return { ready: true, path: input.stagedPath, sha256: input.artifact.sha256 }; },
    mount: async input => { calls.push('mount'); await maybeDelay('mount'); return { mounted: true, mountPath: input.artifact.kind === 'image' ? `/mnt/shadowmnt/${input.titleId}_simulated` : input.stagedPath, mode: input.artifact.kind === 'image' ? 'image' : 'direct-folder' }; },
    register: async input => { calls.push('register'); await maybeDelay('register'); return { accepted: true, titleId: input.titleId }; },
    verifyPostMount: async input => { calls.push('postMountVerify'); await maybeDelay('postMountVerify'); return { mounted: true, registered: true, titleId: input.titleId, mountPath: input.mountPath }; },
    ...overrides,
  };
  return Object.freeze({ adapter: Object.freeze(adapter), calls });
}

module.exports = {
  SHADOWMOUNT_PLUS_PROFILE,
  REQUIRED_CAPABILITIES,
  createMemoryRunStore,
  unavailableLiveAdapter,
  createPs5ContentAdapterService,
  createPs5ContentSimulator,
};
