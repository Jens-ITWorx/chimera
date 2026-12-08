'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CONSENT = 'CONSENT_LEGACY_DETACHED_PREFLIGHT_READ_ONLY';
const SHA256_RE = /^[a-f0-9]{64}$/;
const REASON_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

function sha256File(filePath, fileSystem = fs) {
  return crypto.createHash('sha256').update(fileSystem.readFileSync(filePath)).digest('hex');
}

function canonicalCatalogDigest(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error('Installed trophy catalog entry is invalid.');
  }
  const title = String(entry.title || '').trim();
  const trophies = Array.isArray(entry.trophies) ? entry.trophies : [];
  if (!title || title.length > 512 || trophies.length < 1 || trophies.length > 4096) {
    throw new Error('Installed trophy catalog entry is incomplete.');
  }
  const seen = new Set();
  const canonicalTrophies = trophies.map((trophy) => {
    const id = Number(trophy && trophy.id);
    const name = String((trophy && trophy.name) || '').trim();
    const description = String((trophy && trophy.description) || '').trim();
    if (!Number.isInteger(id) || id < 0 || id > 65535 || seen.has(id) || !name || name.length > 512 || description.length > 4096) {
      throw new Error('Installed trophy catalog contains an invalid trophy row.');
    }
    seen.add(id);
    return {
      id,
      grade: String((trophy && (trophy.grade || trophy.type)) || '').trim().toLowerCase(),
      name,
      description,
      hidden: trophy && trophy.hidden === true,
    };
  }).sort((left, right) => left.id - right.id);
  const canonical = {
    title,
    trophyCount: canonicalTrophies.length,
    trophies: canonicalTrophies,
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function assertBoolean(value, name) {
  if (typeof value !== 'boolean') throw new Error(`Detached trophy preflight returned invalid ${name}.`);
  return value;
}

function assertZero(value, name) {
  if (!Number.isInteger(value) || value !== 0) {
    throw new Error(`Detached trophy preflight violated the read-only contract: ${name}.`);
  }
  return 0;
}

function assertExactKeys(value, keys, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Detached trophy preflight returned invalid ${name}.`);
  }
  const allowed = new Set(keys);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error(`Detached trophy preflight returned forbidden ${name} data.`);
  }
}

function normalizeDetachedPreflight(value, expectedCatalogSha256) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Detached trophy preflight returned an invalid response.');
  }
  if (!SHA256_RE.test(expectedCatalogSha256) || value.catalogSha256 !== expectedCatalogSha256) {
    throw new Error('Detached trophy preflight catalog binding did not match.');
  }
  if (value.status !== 'ready' && value.status !== 'blocked') {
    throw new Error('Detached trophy preflight returned an invalid status.');
  }
  if (value.readOnly !== true || value.persisted !== false || value.identifiersReturned !== false || value.pointersReturned !== false) {
    throw new Error('Detached trophy preflight violated its privacy or persistence contract.');
  }
  if (value.targetInactive !== true || value.cleanupComplete !== true) {
    throw new Error('Detached trophy preflight did not prove inactive targeting and cleanup.');
  }

  assertExactKeys(value, [
    'status', 'readOnly', 'persisted', 'identifiersReturned', 'pointersReturned',
    'catalogSha256', 'targetInactive', 'cleanupComplete', 'metadata', 'context',
    'handle', 'sideEffects', 'reasonCode',
  ], 'top-level');

  const metadata = value.metadata || {};
  const context = value.context || {};
  const handle = value.handle || {};
  const sideEffects = value.sideEffects || {};
  assertExactKeys(metadata, ['paramSfo', 'npbind', 'trophyPackage', 'npTitleAuth'], 'metadata');
  assertExactKeys(context, ['created', 'registered', 'stateRead', 'destroyed'], 'context');
  assertExactKeys(handle, ['created', 'destroyed'], 'handle');
  assertExactKeys(sideEffects, ['unlockCalls', 'storageWrites', 'mounts', 'psnRequests', 'filesPersisted'], 'side-effects');
  const normalized = {
    available: true,
    ready: value.status === 'ready',
    status: value.status,
    readOnly: true,
    catalogSha256: expectedCatalogSha256,
    targetInactive: true,
    cleanupComplete: true,
    metadata: {
      paramSfo: assertBoolean(metadata.paramSfo, 'metadata.paramSfo'),
      npbind: assertBoolean(metadata.npbind, 'metadata.npbind'),
      trophyPackage: assertBoolean(metadata.trophyPackage, 'metadata.trophyPackage'),
      npTitleAuth: assertBoolean(metadata.npTitleAuth, 'metadata.npTitleAuth'),
    },
    context: {
      created: assertBoolean(context.created, 'context.created'),
      registered: assertBoolean(context.registered, 'context.registered'),
      stateRead: assertBoolean(context.stateRead, 'context.stateRead'),
      destroyed: assertBoolean(context.destroyed, 'context.destroyed'),
    },
    handle: {
      created: assertBoolean(handle.created, 'handle.created'),
      destroyed: assertBoolean(handle.destroyed, 'handle.destroyed'),
    },
    sideEffects: {
      unlockCalls: assertZero(sideEffects.unlockCalls, 'unlockCalls'),
      storageWrites: assertZero(sideEffects.storageWrites, 'storageWrites'),
      mounts: assertZero(sideEffects.mounts, 'mounts'),
      psnRequests: assertZero(sideEffects.psnRequests, 'psnRequests'),
      filesPersisted: assertZero(sideEffects.filesPersisted, 'filesPersisted'),
    },
    reasonCode: value.reasonCode == null ? '' : String(value.reasonCode),
  };

  if (normalized.reasonCode && !REASON_RE.test(normalized.reasonCode)) {
    throw new Error('Detached trophy preflight returned an invalid reason code.');
  }
  if (normalized.context.created && !normalized.context.destroyed) {
    throw new Error('Detached trophy preflight leaked a context.');
  }
  if (normalized.handle.created && !normalized.handle.destroyed) {
    throw new Error('Detached trophy preflight leaked a handle.');
  }
  if (normalized.ready) {
    const readiness = [
      ...Object.values(normalized.metadata),
      normalized.context.created,
      normalized.context.registered,
      normalized.context.stateRead,
      normalized.context.destroyed,
      normalized.handle.created,
      normalized.handle.destroyed,
    ];
    if (!readiness.every(Boolean)) {
      throw new Error('Detached trophy preflight claimed ready without completing every phase.');
    }
  }
  return normalized;
}

function createLegacyDetachedTrophyPreflightService(options = {}) {
  const fileSystem = options.fs || fs;
  const adapterRoot = options.adapterRoot || path.resolve(process.cwd(), '..', 'chimera-ps5-trophy-adapter');
  const cliPath = options.cliPath || path.join(adapterRoot, 'host', 'legacy-detached-context-preflight-cli.mjs');
  const elfPath = options.elfPath || path.join(adapterRoot, 'artifacts', 'chimera-ps5-legacy-detached-context-preflight.elf');
  const expectedCliSha256 = String(options.expectedCliSha256 || '').toLowerCase();
  const expectedElfSha256 = String(options.expectedElfSha256 || '').toLowerCase();
  const installedCatalog = options.installedCatalog;
  const runAdapter = options.runAdapter;

  function status() {
    if (!SHA256_RE.test(expectedCliSha256) || !SHA256_RE.test(expectedElfSha256)) {
      return { available: false, readOnly: true, reasonCode: 'NATIVE_ADAPTER_NOT_PINNED' };
    }
    if (!fileSystem.existsSync(cliPath) || !fileSystem.existsSync(elfPath)) {
      return { available: false, readOnly: true, reasonCode: 'NATIVE_ADAPTER_MISSING' };
    }
    try {
      if (sha256File(cliPath, fileSystem) !== expectedCliSha256 || sha256File(elfPath, fileSystem) !== expectedElfSha256) {
        return { available: false, readOnly: true, reasonCode: 'NATIVE_ADAPTER_HASH_MISMATCH' };
      }
    } catch {
      return { available: false, readOnly: true, reasonCode: 'NATIVE_ADAPTER_UNREADABLE' };
    }
    return { available: true, readOnly: true, reasonCode: '', cliSha256: expectedCliSha256, elfSha256: expectedElfSha256 };
  }

  async function preflight(input = {}) {
    const availability = status();
    if (!availability.available) {
      const error = new Error('Detached trophy preflight is unavailable.');
      error.code = availability.reasonCode;
      throw error;
    }
    const catalogSha256 = String(input.catalogSha256 || '').toLowerCase();
    if (!SHA256_RE.test(catalogSha256)) throw new Error('A valid catalogSha256 is required.');
    if (typeof installedCatalog !== 'function' || typeof runAdapter !== 'function') {
      throw new Error('Detached trophy preflight dependencies are unavailable.');
    }
    const catalog = await installedCatalog();
    const entries = Array.isArray(catalog && catalog.games)
      ? catalog.games
      : (Array.isArray(catalog && catalog.entries) ? catalog.entries : (Array.isArray(catalog) ? catalog : []));
    const target = entries.find((entry) => canonicalCatalogDigest(entry) === catalogSha256);
    if (!target) throw new Error('The selected installed trophy catalog no longer matches. Refresh and retry.');

    const result = await runAdapter({
      cliPath,
      elfPath,
      consent: CONSENT,
      catalogSha256,
      expectedElfSha256,
    });
    return normalizeDetachedPreflight(result, catalogSha256);
  }

  return { status, preflight };
}

module.exports = {
  CONSENT,
  canonicalCatalogDigest,
  createLegacyDetachedTrophyPreflightService,
  normalizeDetachedPreflight,
};
