'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { CONSENT, normalizeMutationResult } = require('./inactive-legacy-trophy-unlock-service');

const SHA256_RE = /^[a-f0-9]{64}$/;

function fileSha256(filePath, fileSystem) {
  return crypto.createHash('sha256').update(fileSystem.readFileSync(filePath)).digest('hex');
}

function createLegacyDetachedTrophyMutationAdapter(options = {}) {
  const fileSystem = options.fs || fs;
  const adapterRoot = options.adapterRoot || path.resolve(process.cwd(), '..', 'chimera-ps5-trophy-adapter');
  const cliPath = options.cliPath || path.join(adapterRoot, 'host', 'legacy-detached-context-unlock-cli.mjs');
  const elfPath = options.elfPath || path.join(adapterRoot, 'artifacts', 'chimera-ps5-legacy-detached-context-unlock.elf');
  const expectedCliSha256 = String(options.expectedCliSha256 || '').toLowerCase();
  const expectedElfSha256 = String(options.expectedElfSha256 || '').toLowerCase();
  const runAdapter = options.runAdapter;

  function status() {
    if (!SHA256_RE.test(expectedCliSha256) || !SHA256_RE.test(expectedElfSha256)) {
      return { available: false, reasonCode: 'NATIVE_MUTATION_ADAPTER_NOT_PINNED' };
    }
    if (!fileSystem.existsSync(cliPath) || !fileSystem.existsSync(elfPath)) {
      return { available: false, reasonCode: 'NATIVE_MUTATION_ADAPTER_MISSING' };
    }
    try {
      if (fileSha256(cliPath, fileSystem) !== expectedCliSha256 || fileSha256(elfPath, fileSystem) !== expectedElfSha256) {
        return { available: false, reasonCode: 'NATIVE_MUTATION_ADAPTER_HASH_MISMATCH' };
      }
    } catch {
      return { available: false, reasonCode: 'NATIVE_MUTATION_ADAPTER_UNREADABLE' };
    }
    return {
      available: true,
      reasonCode: '',
      cliSha256: expectedCliSha256,
      elfSha256: expectedElfSha256,
    };
  }

  async function unlockOne(request = {}) {
    const capability = status();
    if (!capability.available) {
      const error = new Error('Native inactive trophy mutation adapter is unavailable.');
      error.code = capability.reasonCode;
      throw error;
    }
    const allowed = new Set(['consent', 'catalogSha256', 'trophySha256', 'trophyId', 'backupSha256']);
    if (!request || typeof request !== 'object' || Array.isArray(request)
      || Object.keys(request).some((key) => !allowed.has(key))) {
      throw new Error('Native inactive trophy mutation request contains a forbidden field.');
    }
    const catalogSha256 = String(request.catalogSha256 || '').toLowerCase();
    const trophySha256 = String(request.trophySha256 || '').toLowerCase();
    const backupSha256 = String(request.backupSha256 || '').toLowerCase();
    const trophyId = Number(request.trophyId);
    if (request.consent !== CONSENT
      || !SHA256_RE.test(catalogSha256)
      || !SHA256_RE.test(trophySha256)
      || !SHA256_RE.test(backupSha256)
      || !Number.isInteger(trophyId)
      || trophyId < 0
      || trophyId > 65535
      || typeof runAdapter !== 'function') {
      throw new Error('Native inactive trophy mutation request is invalid.');
    }
    const result = await runAdapter({
      cliPath,
      elfPath,
      consent: CONSENT,
      catalogSha256,
      trophySha256,
      trophyId,
      backupSha256,
      expectedElfSha256,
    });
    return normalizeMutationResult(result, { catalogSha256, trophySha256 });
  }

  return { status, unlockOne };
}

module.exports = { createLegacyDetachedTrophyMutationAdapter };
