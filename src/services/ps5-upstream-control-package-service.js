'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { classifyPs5FpkgControl } = require('./ps5-fpkg-control-taxonomy');
const { inspectP15R3InstallGeometry, qualifyP15R3HostArtifact } = require('./ps5-p15-r3-host-artifact');

const CONTROL = Object.freeze({
  revision: '9084c0e88cd8d7cd9c0b353b8b6b89f7d1cc4275',
  url: 'https://raw.githubusercontent.com/SvenGDK/LibProsperoPKG/9084c0e88cd8d7cd9c0b353b8b6b89f7d1cc4275/src/HomebrewTest/UP9000-PPSA99099_00-PROSPERO00000000-A0100-V0100.pkg',
  filename: 'UP9000-PPSA99099_00-PROSPERO00000000-A0100-V0100.pkg',
  titleId: 'PPSA99099',
  contentId: 'UP9000-PPSA99099_00-PROSPERO00000000',
  title: 'LibProsperoPKG upstream control',
  version: '01.000.000',
  size: 1_062_161,
  sha256: '00a1563abd7e931e2e2d37b0186d2f479053af2179ebbc18717b36b7a4feebab',
});

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function atomicJson(filename, value) { const temporary = `${filename}.${process.pid}.tmp`; fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 }); fs.renameSync(temporary, filename); }
function createPs5UpstreamControlPackageService({ outputRoot, stateFile, registrar, inspectPackage, inspectInstallGeometry = inspectP15R3InstallGeometry, fetchImpl = global.fetch, descriptor = CONTROL } = {}) {
  if (typeof registrar !== 'function' || typeof inspectPackage !== 'function' || typeof fetchImpl !== 'function') throw new TypeError('Controlimport vereist registrar, inspector en fetch-adapter.');
  const root = path.resolve(String(outputRoot || '')); const statePath = path.resolve(String(stateFile || ''));
  const target = path.join(root, 'upstream-control', descriptor.revision.slice(0, 7), descriptor.filename);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  function targetPath() { return target; }
  function readState() { try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch (_) { return { status: 'not-imported', installAuthorized: false, control: classifyPs5FpkgControl(descriptor.titleId) }; } }
  async function status() {
    const state = readState();
    const current = await qualifyP15R3HostArtifact({ filePath: target, descriptor, inspectPackage, inspectInstallGeometry, historicalState: state });
    if (current.currentArtifactVerified !== true) return current;
    return { ...state, ...current, historicalRegistration: state };
  }
  async function recordInstallEvidence(evidence = {}) {
    const current = await status();
    const state = readState();
    if (current.currentArtifactVerified !== true || state.status !== 'ready' || state.sha256 !== descriptor.sha256 || !evidence.operationId || evidence.source !== 'post-install-console-scan') throw failure('Ongeldig of onvolledig post-scanbewijs voor de upstream control-PKG.', 'PS5_CONTROL_EVIDENCE');
    const next = { ...state, installTrust: { status: 'post-scan-proven', basis: 'fresh-console-post-scan', operationId: String(evidence.operationId), observedAt: Number(evidence.observed_at || evidence.observedAt || Date.now()), evidence: [`libprosperopkg:${descriptor.revision}`, 'post-install-console-scan'] }, installAuthorized: false };
    atomicJson(statePath, next); return next;
  }
  function validateProfile(filename) {
    const inspected = inspectPackage(filename); const validation = inspected?.validation || {};
    const profileMatches = validation.structurallyValid === true && validation.validationLevel === 'fih-cnt-structural-v3' && validation.imageCount === 0 && validation.imageKey?.profile === 'opaque-filled-0x800';
    if (inspected?.format !== 'ps5-fih-debug-package' || validation.contentId !== descriptor.contentId || !profileMatches) throw failure('De upstream control-PKG wijkt af van het gepinde stock-FIH-profiel.', 'PS5_CONTROL_PROFILE', { format: inspected?.format || null, contentId: validation.contentId || null, validationLevel: validation.validationLevel || null, imageCount: validation.imageCount ?? null, imageKeyProfile: validation.imageKey?.profile || null });
    return { profile: 'upstream-stock-9084c0e', structuralGate: 'fih-cnt-structural-v3', expectedDifferences: ['stock-image-count-zero', 'opaque-image-key'], installTrust: { status: 'unproven', basis: 'upstream-fixture-only', evidence: [`libprosperopkg:${descriptor.revision}`] } };
  }
  async function importPackage() {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temporary = `${target}.${crypto.randomUUID()}.tmp`; const hash = crypto.createHash('sha256'); let bytes = 0;
    try {
      const response = await fetchImpl(descriptor.url, { redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { accept: 'application/octet-stream' } });
      if (!response?.ok || !response.body) throw failure('De gepinde upstream control-PKG kon niet worden opgehaald.', 'PS5_CONTROL_DOWNLOAD', { status: response?.status || 0 });
      const guard = new Transform({ transform(chunk, _encoding, callback) { bytes += chunk.length; if (bytes > 2 * 1024 * 1024) return callback(failure('De upstream control-PKG overschrijdt de vaste downloadlimiet.', 'PS5_CONTROL_SIZE')); hash.update(chunk); callback(null, chunk); } });
      await pipeline(Readable.fromWeb(response.body), guard, fs.createWriteStream(temporary, { flags: 'wx', mode: 0o640 }));
      const sha256 = hash.digest('hex');
      if (bytes !== descriptor.size || sha256 !== descriptor.sha256) throw failure('De upstream control-PKG wijkt af van de gepinde grootte of SHA-256.', 'PS5_CONTROL_HASH', { expectedSize: descriptor.size, size: bytes, expectedSha256: descriptor.sha256, sha256 });
      const profile = validateProfile(temporary);
      const geometry = await inspectInstallGeometry(temporary);
      fs.renameSync(temporary, target);
      const createdAt = Date.now();
      const manifest = {
        schemaVersion: 1, kind: 'chimera.ps5-native-package.v1', controlProfile: profile.profile, createdAt,
        control: classifyPs5FpkgControl(descriptor.titleId),
        title: { platform: 'ps5', titleId: descriptor.titleId, name: descriptor.title },
        packageFormat: { container: 'FIH', debug: true, retail: false },
        components: [{ id: 'base', type: 'base', version: descriptor.version, contentId: descriptor.contentId, size: descriptor.size, sha256: descriptor.sha256, absolutePath: target, required: true, order: 1, adapterHint: 'ps5-upstream-stock-control', provenance: [{ source: 'official-upstream-fixture', provider: 'SvenGDK/LibProsperoPKG', revision: descriptor.revision, url: descriptor.url, observedAt: createdAt }] }],
        dependencies: [], recipe: { installOrder: [{ componentId: 'base', order: 1 }] },
      };
      const registered = await registrar(manifest);
      const state = { status: 'ready', packageSetId: registered.packageSetId, titleId: registered.titleId, externalTitleId: descriptor.titleId, control: classifyPs5FpkgControl(descriptor.titleId), absolutePath: target, size: descriptor.size, sha256: descriptor.sha256, sourceUrl: descriptor.url, sourceRevision: descriptor.revision, profile: profile.profile, geometry, expectedStructuralDifferences: profile.expectedDifferences, installTrust: profile.installTrust, installAuthorized: false, importedAt: Date.now() };
      atomicJson(statePath, state); return state;
    } catch (error) { try { fs.unlinkSync(temporary); } catch (_) {} throw error; }
  }
  return Object.freeze({ importPackage, status, recordInstallEvidence, targetPath });
}

module.exports = { CONTROL, createPs5UpstreamControlPackageService };
