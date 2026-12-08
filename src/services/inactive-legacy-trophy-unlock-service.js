'use strict';

const crypto = require('node:crypto');
const { canonicalCatalogDigest } = require('./legacy-detached-trophy-preflight-service');

const SHA256_RE = /^[a-f0-9]{64}$/;
const CONSENT = 'CONSENT_LEGACY_INACTIVE_UNLOCK_ONE_EXECUTE';

function canonicalTrophyDigest(catalogSha256, trophy) {
  if (!SHA256_RE.test(catalogSha256) || !trophy || typeof trophy !== 'object') {
    throw new Error('Cannot derive an inactive trophy selection digest.');
  }
  const id = Number(trophy.id);
  const name = String(trophy.name || '').trim();
  if (!Number.isInteger(id) || id < 0 || id > 65535 || !name) {
    throw new Error('Cannot derive an inactive trophy selection digest.');
  }
  const value = {
    catalogSha256,
    id,
    grade: String(trophy.grade || trophy.type || '').trim().toLowerCase(),
    name,
    description: String(trophy.description || '').trim(),
    hidden: trophy.hidden === true,
  };
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function confirmationPhrase(catalogSha256, trophySha256) {
  if (!SHA256_RE.test(catalogSha256) || !SHA256_RE.test(trophySha256)) {
    throw new Error('Cannot create an inactive trophy confirmation phrase.');
  }
  return `UNLOCK INACTIVE TROPHY ${catalogSha256.slice(0, 12)} ${trophySha256.slice(0, 12)}`;
}

function catalogEntries(catalog) {
  if (Array.isArray(catalog && catalog.games)) return catalog.games;
  if (Array.isArray(catalog && catalog.entries)) return catalog.entries;
  return Array.isArray(catalog) ? catalog : [];
}

function normalizeMutationResult(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Inactive trophy adapter returned an invalid result.');
  }
  const allowed = new Set([
    'status', 'catalogSha256', 'trophySha256', 'targetInactive', 'unlockCalls',
    'psnRequests', 'contextDestroyed', 'handleDestroyed', 'filesPersisted',
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error('Inactive trophy adapter returned forbidden data.');
  }
  if (value.status !== 'unlocked'
    || value.catalogSha256 !== expected.catalogSha256
    || value.trophySha256 !== expected.trophySha256
    || value.targetInactive !== true
    || value.unlockCalls !== 1
    || value.psnRequests !== 0
    || value.contextDestroyed !== true
    || value.handleDestroyed !== true
    || value.filesPersisted !== 0) {
    throw new Error('Inactive trophy adapter did not satisfy the exact-one mutation contract.');
  }
  return {
    status: 'unlocked',
    catalogSha256: expected.catalogSha256,
    trophySha256: expected.trophySha256,
    targetInactive: true,
    unlockCalls: 1,
    psnRequests: 0,
    cleanupComplete: true,
  };
}

function createInactiveLegacyTrophyUnlockService(options = {}) {
  const installedCatalog = options.installedCatalog;
  const detachedPreflight = options.detachedPreflight;
  const mutationStatus = options.mutationStatus;
  const backup = options.backup;
  const dryRun = options.dryRun;
  const unlockAdapter = options.unlockAdapter;
  const postScan = options.postScan;
  const rollback = options.rollback;
  const audit = options.audit || (async () => {});

  async function status() {
    const mutation = typeof mutationStatus === 'function' ? await mutationStatus() : null;
    return {
      available: mutation?.available === true,
      exactOne: true,
      inactiveOnly: true,
      backupRequired: true,
      dryRunRequired: true,
      rollbackRequired: true,
      reasonCode: mutation && mutation.available === true ? '' : String((mutation && mutation.reasonCode) || 'NATIVE_MUTATION_ADAPTER_UNAVAILABLE'),
    };
  }

  async function resolveSelection(input) {
    const catalogSha256 = String(input && input.catalogSha256 || '').toLowerCase();
    const trophySha256 = String(input && input.trophySha256 || '').toLowerCase();
    if (!SHA256_RE.test(catalogSha256) || !SHA256_RE.test(trophySha256)) {
      throw new Error('Exact catalogSha256 and trophySha256 values are required.');
    }
    if (typeof installedCatalog !== 'function') throw new Error('Installed trophy catalog is unavailable.');
    const catalog = await installedCatalog();
    const game = catalogEntries(catalog).find((entry) => canonicalCatalogDigest(entry) === catalogSha256);
    if (!game) throw new Error('The selected inactive game catalog is stale. Refresh and retry.');
    const matches = game.trophies.filter((trophy) => canonicalTrophyDigest(catalogSha256, trophy) === trophySha256);
    if (matches.length !== 1) throw new Error('The selected inactive trophy is stale or ambiguous. Refresh and retry.');
    if (matches[0].earned === true || matches[0].unlocked === true) throw new Error('The selected trophy is already unlocked.');
    return { catalogSha256, trophySha256, game, trophy: matches[0] };
  }

  async function unlockOne(input = {}) {
    const allowedInput = new Set(['catalogSha256', 'trophySha256', 'confirmation']);
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some((key) => !allowedInput.has(key))) {
      throw new Error('Inactive trophy unlock received a forbidden input field.');
    }
    const capability = await status();
    if (!capability.available) {
      const error = new Error('Inactive-game trophy unlock is unavailable.');
      error.code = capability.reasonCode;
      throw error;
    }
    const selection = await resolveSelection(input);
    const expectedConfirmation = confirmationPhrase(selection.catalogSha256, selection.trophySha256);
    if (input.confirmation !== expectedConfirmation) {
      const error = new Error('Exact inactive trophy confirmation is required.');
      error.code = 'EXACT_CONFIRMATION_REQUIRED';
      error.confirmationPhrase = expectedConfirmation;
      throw error;
    }
    const required = { detachedPreflight, backup, dryRun, unlockAdapter, postScan, rollback };
    for (const [name, dependency] of Object.entries(required)) {
      if (typeof dependency !== 'function') throw new Error(`Inactive trophy ${name} dependency is unavailable.`);
    }

    const preflight = await detachedPreflight({ catalogSha256: selection.catalogSha256 });
    if (!preflight || preflight.ready !== true || preflight.cleanupComplete !== true || preflight.targetInactive !== true) {
      throw new Error('Detached inactive-game preflight did not pass.');
    }
    const backupResult = await backup({
      catalogSha256: selection.catalogSha256,
      trophySha256: selection.trophySha256,
    });
    if (!backupResult || backupResult.complete !== true || !SHA256_RE.test(String(backupResult.sha256 || ''))) {
      throw new Error('Verified trophy backup is required before mutation.');
    }
    const dryRunResult = await dryRun({
      catalogSha256: selection.catalogSha256,
      trophySha256: selection.trophySha256,
      trophyId: Number(selection.trophy.id),
      backupSha256: backupResult.sha256,
    });
    if (!dryRunResult || dryRunResult.ready !== true || dryRunResult.writes !== 0 || dryRunResult.unlockCalls !== 0) {
      throw new Error('Inactive trophy dry-run did not pass without side effects.');
    }

    let mutation;
    try {
      mutation = normalizeMutationResult(await unlockAdapter({
        consent: CONSENT,
        catalogSha256: selection.catalogSha256,
        trophySha256: selection.trophySha256,
        trophyId: Number(selection.trophy.id),
        backupSha256: backupResult.sha256,
      }), selection);
      const verification = await postScan({
        catalogSha256: selection.catalogSha256,
        trophySha256: selection.trophySha256,
        trophyId: Number(selection.trophy.id),
      });
      if (!verification || verification.selectedUnlocked !== true || verification.changedTrophies !== 1 || verification.otherChanges !== 0) {
        throw new Error('Post-scan did not prove an exact-one trophy mutation.');
      }
      await audit({
        action: 'legacy-inactive-trophy-unlock-one',
        outcome: 'verified',
        catalogSha256: selection.catalogSha256,
        trophySha256: selection.trophySha256,
        backupSha256: backupResult.sha256,
      });
      return { ...mutation, backupSha256: backupResult.sha256, postScanVerified: true };
    } catch (error) {
      const recovery = await rollback({
        catalogSha256: selection.catalogSha256,
        trophySha256: selection.trophySha256,
        backupSha256: backupResult.sha256,
      });
      await audit({
        action: 'legacy-inactive-trophy-unlock-one',
        outcome: recovery && recovery.verified === true ? 'rolled-back' : 'rollback-unverified',
        catalogSha256: selection.catalogSha256,
        trophySha256: selection.trophySha256,
        backupSha256: backupResult.sha256,
      });
      if (!recovery || recovery.verified !== true) {
        const recoveryError = new Error('Inactive trophy mutation failed and rollback could not be verified.');
        recoveryError.cause = error;
        throw recoveryError;
      }
      throw error;
    }
  }

  return { status, unlockOne };
}

module.exports = {
  CONSENT,
  canonicalTrophyDigest,
  confirmationPhrase,
  createInactiveLegacyTrophyUnlockService,
  normalizeMutationResult,
};
