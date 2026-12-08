'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = 'chimera.ps5-fpkg-readiness.v1';
const CONTENT_ID_PATTERN = /^[A-Z]{2}\d{4}-([A-Z]{4}\d{5})_\d{2}-[A-Z0-9]{16}$/;
const TITLE_ID_PATTERN = /^[A-Z]{4}\d{5}$/;
const MODULE_PATTERN = /^(?:eboot\.bin|.+\.(?:elf|prx|sprx))$/i;
const ELF_MAGIC = '7f454c46';
const SELF_MAGIC = '5414f5ee';

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function normalizeRelative(root, filename) { return path.relative(root, filename).split(path.sep).join('/'); }
function hashFile(filename) {
  const hash = crypto.createHash('sha256');
  const descriptor = fs.openSync(filename, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const read = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally { fs.closeSync(descriptor); }
  return hash.digest('hex');
}
function magic(filename) {
  const descriptor = fs.openSync(filename, 'r');
  const buffer = Buffer.alloc(4);
  try { fs.readSync(descriptor, buffer, 0, 4, 0); } finally { fs.closeSync(descriptor); }
  return buffer.toString('hex');
}
function issue(code, message, details) { return { code, message, ...(details ? { details } : {}) }; }

function createPs5FpkgReadinessService({
  allowedRoots = [],
  moduleInspector,
  providerEvidence,
  limits = {},
  now = Date.now,
} = {}) {
  const roots = allowedRoots.map(root => path.resolve(String(root || '')));
  const maxFiles = Number.isSafeInteger(limits.maxFiles) ? limits.maxFiles : 250_000;
  const maxBytes = Number.isSafeInteger(limits.maxBytes) ? limits.maxBytes : 64 * 1024 ** 3;
  if (!roots.length) throw new TypeError('PS5 fPKG-readiness vereist minstens één toegestane bronroot.');

  function resolveSource(sourcePath) {
    const requested = path.resolve(String(sourcePath || ''));
    let resolved;
    try { resolved = fs.realpathSync(requested); } catch (_) { throw failure('De PS5 fPKG-bron bestaat niet.', 'PS5_FPKG_SOURCE_UNSAFE'); }
    if (!fs.statSync(resolved).isDirectory() || fs.lstatSync(resolved).isSymbolicLink()) throw failure('De PS5 fPKG-bron is geen veilige map.', 'PS5_FPKG_SOURCE_UNSAFE');
    const allowed = roots.some(root => {
      try { return isInside(fs.realpathSync(root), resolved); } catch (_) { return false; }
    });
    if (!allowed) throw failure('De PS5 fPKG-bron valt buiten de toegestane opslag.', 'PS5_FPKG_SOURCE_UNSAFE');
    return resolved;
  }

  function inventory(root) {
    const files = [];
    let size = 0;
    function visit(folder) {
      const entries = fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'));
      for (const entry of entries) {
        const filename = path.join(folder, entry.name);
        const stat = fs.lstatSync(filename);
        if (stat.isSymbolicLink()) throw failure('De PS5 fPKG-bron bevat een symlink of junction.', 'PS5_FPKG_SOURCE_UNSAFE', { relativePath: normalizeRelative(root, filename) });
        if (stat.isDirectory()) { visit(filename); continue; }
        if (!stat.isFile()) throw failure('De PS5 fPKG-bron bevat een niet-regulier bestand.', 'PS5_FPKG_SOURCE_UNSAFE', { relativePath: normalizeRelative(root, filename) });
        const relativePath = normalizeRelative(root, filename);
        size += stat.size;
        if (files.length + 1 > maxFiles || size > maxBytes) throw failure('De PS5 fPKG-bron overschrijdt de veiligheidslimieten.', 'PS5_FPKG_SOURCE_UNSAFE', { maxFiles, maxBytes });
        files.push({ relativePath, absolutePath: filename, size: stat.size, sha256: hashFile(filename) });
      }
    }
    visit(root);
    files.sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'en'));
    const tree = crypto.createHash('sha256');
    for (const file of files) tree.update(file.relativePath).update('\0').update(String(file.size)).update('\0').update(file.sha256).update('\n');
    return { files, fileCount: files.length, size, treeSha256: tree.digest('hex') };
  }

  function validateExpectedIdentity(expectedTitleId, expectedContentId) {
    const titleId = String(expectedTitleId || '').toUpperCase();
    const contentId = String(expectedContentId || '').toUpperCase();
    if (titleId && !TITLE_ID_PATTERN.test(titleId)) throw failure('De verwachte PS5-title-ID is ongeldig.', 'PS5_FPKG_IDENTITY_INVALID');
    if (contentId && !CONTENT_ID_PATTERN.test(contentId)) throw failure('De verwachte PS5-content-ID is ongeldig.', 'PS5_FPKG_IDENTITY_INVALID');
    if (titleId && contentId && contentId.slice(7, 16) !== titleId) throw failure('De verwachte PS5-identiteit is intern tegenstrijdig.', 'PS5_FPKG_IDENTITY_INVALID');
    return { titleId, contentId };
  }

  async function analyze(input = {}) {
    const sourcePath = resolveSource(input.sourcePath);
    const componentType = String(input.componentType || 'base');
    const expected = validateExpectedIdentity(input.expectedTitleId, input.expectedContentId);
    const source = inventory(sourcePath);
    if (componentType === 'update') {
      return {
        schema: SCHEMA, state: 'unsupported', ready: false, componentType, analyzedAt: now(), sourcePath,
        titleId: expected.titleId || null, contentId: expected.contentId || null,
        sourceTreeSha256: source.treeSha256, treeDigestAlgorithm: 'sha256-tree-v1', fileCount: source.fileCount, size: source.size,
        modules: { total: 0, plaintext: 0, substitutable: 0, unresolved: 0 }, moduleEvidence: [],
        issues: [issue('PS5_FPKG_UPDATE_UNSUPPORTED', 'Update preserved; native fPKG conversion unavailable.')],
        staticLaunchReadiness: { status: 'unsupported', isLaunchReady: false },
      };
    }
    if (componentType !== 'base' && componentType !== 'dlc') {
      return {
        schema: SCHEMA, state: 'unsupported', ready: false, componentType, analyzedAt: now(), sourcePath,
        titleId: expected.titleId || null, contentId: expected.contentId || null,
        sourceTreeSha256: source.treeSha256, treeDigestAlgorithm: 'sha256-tree-v1', fileCount: source.fileCount, size: source.size,
        modules: { total: 0, plaintext: 0, substitutable: 0, unresolved: 0 }, moduleEvidence: [],
        issues: [issue('PS5_FPKG_SOURCE_NOT_READY', 'Dit componenttype ondersteunt geen native fPKG-conversie.')],
        staticLaunchReadiness: { status: 'unsupported', isLaunchReady: false },
      };
    }

    const issues = [];
    const byRelative = new Map(source.files.map(file => [file.relativePath.toLocaleLowerCase('en-US'), file]));
    const paramFile = byRelative.get('sce_sys/param.json');
    const paramSfo = byRelative.get('sce_sys/param.sfo');
    let titleId = '';
    let contentId = '';
    if (componentType === 'base' && !paramFile) issues.push(issue('PS5_FPKG_PARAM_REQUIRED', 'sce_sys/param.json is vereist.'));
    if (componentType === 'base' && paramSfo) issues.push(issue('PS5_FPKG_PARAM_SFO_UNSUPPORTED', 'param.sfo is geen geldige vervanging voor PS5 param.json.'));
    if (paramFile) {
      try {
        const param = JSON.parse(fs.readFileSync(paramFile.absolutePath, 'utf8'));
        contentId = String(param.contentId || param.content_id || '').toUpperCase();
        titleId = String(param.titleId || param.title_id || '').toUpperCase();
        const match = contentId.match(CONTENT_ID_PATTERN);
        if (!titleId && match) titleId = match[1];
        if (!match || !TITLE_ID_PATTERN.test(titleId) || contentId.slice(7, 16) !== titleId) issues.push(issue('PS5_FPKG_IDENTITY_INVALID', 'param.json bevat geen geldige gebonden title/content-identiteit.'));
      } catch (_) { issues.push(issue('PS5_FPKG_IDENTITY_INVALID', 'param.json is geen geldige JSON-metadata.')); }
    }
    if (componentType === 'dlc' && !paramFile) {
      titleId = expected.titleId;
      contentId = expected.contentId;
      if (!titleId || !contentId) issues.push(issue('PS5_FPKG_IDENTITY_INVALID', 'Data-DLC vereist een expliciete gebonden title/content-identiteit.'));
    }
    if ((expected.titleId && titleId && expected.titleId !== titleId) || (expected.contentId && contentId && expected.contentId !== contentId)) {
      issues.push(issue('PS5_FPKG_TITLE_MISMATCH', 'De bronidentiteit komt niet overeen met de geselecteerde titel.'));
    }

    const primaryFiles = source.files.filter(file => !file.relativePath.toLocaleLowerCase('en-US').startsWith('decrypted/'));
    const eboot = byRelative.get('eboot.bin');
    if (componentType === 'base' && !eboot) issues.push(issue('PS5_FPKG_EBOOT_REQUIRED', 'eboot.bin is vereist voor een basegame.'));
    const moduleEvidence = [];
    for (const file of primaryFiles) {
      if (!MODULE_PATTERN.test(path.posix.basename(file.relativePath))) continue;
      const fileMagic = magic(file.absolutePath);
      const providerFile = providerEvidence?.files?.[file.relativePath] || null;
      if (fileMagic === ELF_MAGIC) {
        moduleEvidence.push({ relativePath: file.relativePath, size: file.size, sha256: file.sha256, format: 'ELF', provenance: providerFile?.decryptionVerified === true ? 'provider-decrypted-stream' : 'raw-elf-from-source', ready: true });
        continue;
      }
      const counterpart = byRelative.get(`decrypted/${file.relativePath}`.toLocaleLowerCase('en-US'));
      if (counterpart && magic(counterpart.absolutePath) === ELF_MAGIC) {
        moduleEvidence.push({
          relativePath: file.relativePath,
          size: file.size,
          sha256: file.sha256,
          format: fileMagic === SELF_MAGIC ? 'SELF' : 'opaque-executable',
          provenance: 'decrypted-mirror-substitute',
          counterpartRelativePath: counterpart.relativePath,
          counterpartSha256: counterpart.sha256,
          ready: true,
        });
        continue;
      }
      if (fileMagic === SELF_MAGIC) {
        const inspected = moduleInspector ? await moduleInspector({ absolutePath: file.absolutePath, relativePath: file.relativePath, sha256: file.sha256, format: 'SELF' }) : null;
        if (inspected?.provenance === 'fake-authority-self' && inspected?.ready === true) {
          moduleEvidence.push({ relativePath: file.relativePath, size: file.size, sha256: file.sha256, format: 'SELF', provenance: 'fake-authority-self', ready: true });
        } else {
          moduleEvidence.push({ relativePath: file.relativePath, size: file.size, sha256: file.sha256, format: 'SELF', provenance: 'signed-unresolved', ready: false });
          issues.push(issue('PS5_FPKG_MODULE_UNRESOLVED', 'Een executablemodule mist geschikte lokaal geverifieerde decrypted input.', { relativePath: file.relativePath }));
        }
        continue;
      }
      moduleEvidence.push({ relativePath: file.relativePath, size: file.size, sha256: file.sha256, format: 'unknown', provenance: 'signed-unresolved', ready: false });
      issues.push(issue('PS5_FPKG_MODULE_UNRESOLVED', 'Een executablemodule heeft geen ondersteund ELF/SELF-formaat.', { relativePath: file.relativePath }));
    }
    const modules = {
      total: moduleEvidence.length,
      plaintext: moduleEvidence.filter(item => ['raw-elf-from-source', 'provider-decrypted-stream', 'fake-authority-self'].includes(item.provenance)).length,
      substitutable: moduleEvidence.filter(item => item.provenance === 'decrypted-mirror-substitute').length,
      unresolved: moduleEvidence.filter(item => item.ready !== true).length,
    };
    const ready = issues.length === 0 && (componentType !== 'base' || moduleEvidence.some(item => item.relativePath.toLocaleLowerCase('en-US') === 'eboot.bin' && item.ready));
    return {
      schema: SCHEMA, state: ready ? 'ready' : 'blocked', ready, componentType, analyzedAt: now(), sourcePath,
      titleId: titleId || expected.titleId || null, contentId: contentId || expected.contentId || null,
      sourceTreeSha256: source.treeSha256, treeDigestAlgorithm: 'sha256-tree-v1', fileCount: source.fileCount, size: source.size,
      modules, moduleEvidence, issues,
      staticLaunchReadiness: { status: 'host-inspected', isLaunchReady: ready, consoleLaunchVerified: false },
    };
  }

  async function assertUnchanged(prior) {
    if (!prior || prior.schema !== SCHEMA || !prior.sourcePath || !prior.componentType || !prior.sourceTreeSha256) throw failure('Ongeldig eerder PS5 fPKG-readinessbewijs.', 'PS5_FPKG_SOURCE_NOT_READY');
    const current = await analyze({ sourcePath: prior.sourcePath, componentType: prior.componentType, expectedTitleId: prior.titleId, expectedContentId: prior.contentId });
    if (current.sourceTreeSha256 !== prior.sourceTreeSha256 || current.fileCount !== prior.fileCount || current.size !== prior.size) {
      throw failure('De PS5 fPKG-bron wijzigde na analyse.', 'PS5_FPKG_SOURCE_CHANGED', { expectedTreeSha256: prior.sourceTreeSha256, actualTreeSha256: current.sourceTreeSha256 });
    }
    return clone(current);
  }

  return Object.freeze({ analyze, assertUnchanged });
}

function combinePreservationAndReadiness(preservation = {}, readiness = {}) {
  return {
    preservation: clone(preservation),
    fpkgReadiness: clone(readiness),
    backupFailed: preservation.complete !== true || preservation.verified !== true,
  };
}

module.exports = { SCHEMA, createPs5FpkgReadinessService, combinePreservationAndReadiness };
