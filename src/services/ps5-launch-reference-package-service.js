'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const LAUNCH_REFERENCE = Object.freeze({
  revision: '1afd476c5044d68df4e45dc773769e5de3b2cdd6',
  url: 'https://raw.githubusercontent.com/ps5-payload-dev/websrv/1afd476c5044d68df4e45dc773769e5de3b2cdd6/homebrew/IV9999-FAKE00000_00-HOMEBREWLOADER01.pkg',
  filename: 'IV9999-FAKE00000_00-HOMEBREWLOADER01.pkg',
  titleId: 'FAKE00000',
  contentId: 'IV9999-FAKE00000_00-HOMEBREWLOADER01',
  title: 'websrv Homebrew Launcher reference',
  version: '01.000.000',
  size: 18_168_015,
  sha256: 'c737b79be8c47b89b2e4e38ca404cdad6d30c0ff659aaf25c7e9ea1368341434',
});

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function atomicJson(filename, value) { const temporary = `${filename}.${process.pid}.tmp`; fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 }); fs.renameSync(temporary, filename); }

function createPs5LaunchReferencePackageService({ outputRoot, stateFile, registrar, inspectPackage, fetchImpl = global.fetch, descriptor = LAUNCH_REFERENCE } = {}) {
  if (typeof registrar !== 'function' || typeof inspectPackage !== 'function' || typeof fetchImpl !== 'function') throw new TypeError('Launchreferentie-import vereist registrar, inspector en fetch-adapter.');
  const root = path.resolve(String(outputRoot || ''));
  const statePath = path.resolve(String(stateFile || ''));
  const target = path.join(root, 'launch-reference', descriptor.revision.slice(0, 7), descriptor.filename);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });

  function targetPath() { return target; }
  function readState() { try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch (_) { return { status: 'not-imported', installAuthorized: false, launchVerified: false }; } }
  function recordInstallEvidence(evidence = {}) {
    const state = readState();
    if (state.status !== 'ready' || state.sha256 !== descriptor.sha256 || !evidence.operationId || evidence.source !== 'post-install-console-scan') throw failure('Ongeldig of onvolledig post-scanbewijs voor de launchreferentie.', 'PS5_LAUNCH_REFERENCE_EVIDENCE');
    const next = {
      ...state,
      installTrust: { status: 'post-scan-proven', basis: 'fresh-console-post-scan', operationId: String(evidence.operationId), observedAt: Number(evidence.observed_at || evidence.observedAt || Date.now()), evidence: [`websrv:${descriptor.revision}`, 'post-install-console-scan'] },
      installAuthorized: false,
      launchVerified: false,
      nextAction: 'manual-launch-required',
    };
    atomicJson(statePath, next);
    return next;
  }
  function validateProfile(filename) {
    const inspected = inspectPackage(filename);
    const validation = inspected?.validation || {};
    const profileMatches = validation.structurallyValid === true
      && validation.validationLevel === 'fih-cnt-structural-v3'
      && validation.imageCount === 0
      && validation.imageKey?.profile === 'opaque-filled-0x800';
    if (inspected?.format !== 'ps5-fih-debug-package' || validation.contentId !== descriptor.contentId || !profileMatches) {
      throw failure('De websrv-launchreferentie wijkt af van het gepinde stock-FIH-profiel.', 'PS5_LAUNCH_REFERENCE_PROFILE', { format: inspected?.format || null, contentId: validation.contentId || null, validationLevel: validation.validationLevel || null, imageCount: validation.imageCount ?? null, imageKeyProfile: validation.imageKey?.profile || null });
    }
    return { profile: 'websrv-launcher-1afd476', structuralGate: 'fih-cnt-structural-v3', expectedDifferences: ['stock-image-count-zero', 'opaque-image-key'], installTrust: { status: 'unproven', basis: 'official-upstream-artifact-only', evidence: [`websrv:${descriptor.revision}`] } };
  }
  async function importPackage() {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    try {
      const response = await fetchImpl(descriptor.url, { redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { accept: 'application/octet-stream' } });
      if (!response?.ok || !response.body) throw failure('De gepinde websrv-launchreferentie kon niet worden opgehaald.', 'PS5_LAUNCH_REFERENCE_DOWNLOAD', { status: response?.status || 0 });
      const guard = new Transform({ transform(chunk, _encoding, callback) { bytes += chunk.length; if (bytes > 32 * 1024 * 1024) return callback(failure('De launchreferentie overschrijdt de vaste downloadlimiet.', 'PS5_LAUNCH_REFERENCE_SIZE')); hash.update(chunk); callback(null, chunk); } });
      await pipeline(Readable.fromWeb(response.body), guard, fs.createWriteStream(temporary, { flags: 'wx', mode: 0o640 }));
      const sha256 = hash.digest('hex');
      if (bytes !== descriptor.size || sha256 !== descriptor.sha256) throw failure('De websrv-launchreferentie wijkt af van de gepinde grootte of SHA-256.', 'PS5_LAUNCH_REFERENCE_HASH', { expectedSize: descriptor.size, size: bytes, expectedSha256: descriptor.sha256, sha256 });
      const profile = validateProfile(temporary);
      fs.renameSync(temporary, target);
      const createdAt = Date.now();
      const manifest = {
        schemaVersion: 1, kind: 'chimera.ps5-native-package.v1', launchReferenceProfile: profile.profile, createdAt,
        title: { platform: 'ps5', titleId: descriptor.titleId, name: descriptor.title },
        packageFormat: { container: 'FIH', debug: true, retail: false },
        components: [{ id: 'base', type: 'base', version: descriptor.version, contentId: descriptor.contentId, size: descriptor.size, sha256: descriptor.sha256, absolutePath: target, required: true, order: 1, adapterHint: 'ps5-websrv-launch-reference', provenance: [{ source: 'official-upstream-release-artifact', provider: 'ps5-payload-dev/websrv', revision: descriptor.revision, url: descriptor.url, observedAt: createdAt }] }],
        dependencies: [], recipe: { installOrder: [{ componentId: 'base', order: 1 }] },
      };
      const registered = await registrar(manifest);
      const state = { status: 'ready', packageSetId: registered.packageSetId, titleId: registered.titleId, externalTitleId: descriptor.titleId, absolutePath: target, size: descriptor.size, sha256: descriptor.sha256, sourceUrl: descriptor.url, sourceRevision: descriptor.revision, profile: profile.profile, expectedStructuralDifferences: profile.expectedDifferences, installTrust: profile.installTrust, installAuthorized: false, launchVerified: false, nextAction: 'guarded-install', importedAt: Date.now() };
      atomicJson(statePath, state);
      return state;
    } catch (error) { try { fs.unlinkSync(temporary); } catch (_) {} throw error; }
  }
  return Object.freeze({ importPackage, status: readState, recordInstallEvidence, targetPath });
}

module.exports = { LAUNCH_REFERENCE, createPs5LaunchReferencePackageService };
