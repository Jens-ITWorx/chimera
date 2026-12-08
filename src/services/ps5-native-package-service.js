'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { validatePs5FihFile, validatePs5FpkgCandidate } = require('./ps5-fih-validator');
const { createPs5FpkgReadinessService } = require('./ps5-fpkg-readiness-service');

const SCHEMA = 'chimera.ps5-fpkg-package.v2';
const ACTIVE = new Set(['source_validating', 'building', 'package_validating', 'registration_pending']);
const MAX_FILES = 250_000;
const MAX_BYTES = 2 * 1024 ** 4;
const MAX_PARAM_BYTES = 1024 * 1024;

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function errorDetails(error) {
  const source = error?.details && typeof error.details === 'object' ? error.details : {};
  const details = { code: String(error?.code || 'PS5_PACKAGE_BUILD_FAILED') };
  if (Number.isInteger(source.exitCode)) details.exitCode = source.exitCode;
  else if (Number.isInteger(source.code)) details.exitCode = source.code;
  if (source.output) details.output = String(source.output).slice(-64_000);
  if (source.diagnosticPath) details.diagnosticPath = String(source.diagnosticPath);
  if (source.logPath) details.logPath = String(source.logPath);
  if (source.bridgeReport && typeof source.bridgeReport === 'object') details.bridgeReport = clone(source.bridgeReport);
  return details;
}
function safeId(value) { return String(value || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100); }
function atomicJson(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.tmp`;
  const fd = fs.openSync(temporary, 'w');
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temporary, filename);
}
function loadState(filename) {
  if (!fs.existsSync(filename)) return { schemaVersion: 2, revision: 0, jobs: [], legacy: false };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
  } catch (error) {
    throw failure('De PS5 jobopslag bevat ongeldige JSON en wordt niet overschreven.', 'PS5_PACKAGE_STATE_CORRUPT', { stateFile: filename, cause: error.message });
  }
  if (Array.isArray(parsed)) return { revision: 0, jobs: parsed, legacy: true };
  if (parsed && parsed.schemaVersion === 2 && Number.isInteger(parsed.revision) && parsed.revision >= 0 && Array.isArray(parsed.jobs)) return { ...parsed, legacy: false };
  throw failure('De PS5 jobopslag heeft een onbekend schema en wordt niet overschreven.', 'PS5_PACKAGE_STATE_CORRUPT', { stateFile: filename });
}
function withStateLock(stateFile, action) {
  const lockFile = `${stateFile}.lock`;
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  try {
    const stat = fs.statSync(lockFile);
    if (Date.now() - stat.mtimeMs > 30_000) fs.unlinkSync(lockFile);
  } catch (_) {}
  let fd;
  try {
    fd = fs.openSync(lockFile, 'wx');
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }));
  } catch (error) {
    try { if (fd !== undefined) fs.closeSync(fd); } catch (_) {}
    try { if (fd !== undefined) fs.unlinkSync(lockFile); } catch (_) {}
    throw failure('Een andere Chimera-worker schrijft momenteel dezelfde PS5 jobopslag.', 'PS5_PACKAGE_STATE_LOCKED', { stateFile });
  }
  try { return action(); }
  finally {
    try { if (fd !== undefined) fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(lockFile); } catch (_) {}
  }
}
function hashFile(filename) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256'); const stream = fs.createReadStream(filename);
    stream.on('data', chunk => hash.update(chunk)); stream.on('error', reject); stream.on('end', () => resolve(hash.digest('hex')));
  });
}
async function hashInventory(root, files) {
  const tree = crypto.createHash('sha256');
  for (const file of files) {
    const digest = await hashFile(path.join(root, ...file.relativePath.split('/')));
    tree.update(file.relativePath, 'utf8');
    tree.update('\0');
    tree.update(String(file.size), 'utf8');
    tree.update('\0');
    tree.update(digest, 'ascii');
    tree.update('\n');
  }
  return tree.digest('hex');
}
function contained(candidate, roots) {
  let resolved;
  try { resolved = fs.realpathSync(path.resolve(String(candidate || ''))); }
  catch (_) { throw failure('PS5 backup bestaat niet of kan niet veilig worden opgelost.', 'PS5_BACKUP_CONTAINMENT'); }
  const allowed = roots.some(root => {
    if (!fs.existsSync(root)) return false;
    const relative = path.relative(fs.realpathSync(path.resolve(root)), resolved);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
  if (!allowed) throw failure('PS5 backup valt buiten de toegestane bibliotheekroots.', 'PS5_BACKUP_CONTAINMENT');
  return resolved;
}
function inventory(root) {
  const files = []; let bytes = 0;
  const visit = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = path.join(directory, entry.name); const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) throw failure('Symbolische links zijn niet toegestaan in een PS5 backup.', 'PS5_BACKUP_SYMLINK', { path: fullPath });
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile()) {
        files.push({ relativePath: path.relative(root, fullPath).split(path.sep).join('/'), size: stat.size }); bytes += stat.size;
        if (files.length > MAX_FILES || bytes > MAX_BYTES) throw failure('PS5 backup overschrijdt de veiligheidslimieten.', 'PS5_BACKUP_LIMIT');
      }
    }
  };
  visit(root); return { files, bytes };
}
function isRawElf(filename) {
  const fd = fs.openSync(filename, 'r');
  try { const head = Buffer.alloc(4); return fs.readSync(fd, head, 0, 4, 0) === 4 && head.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])); }
  finally { fs.closeSync(fd); }
}
function isSelf(filename) {
  const fd = fs.openSync(filename, 'r');
  try { const head = Buffer.alloc(4); return fs.readSync(fd, head, 0, 4, 0) === 4 && head.equals(Buffer.from([0x54, 0x14, 0xf5, 0xee])); }
  finally { fs.closeSync(fd); }
}
function titleName(param, fallback) {
  const localized = param.localizedParameters && typeof param.localizedParameters === 'object' ? param.localizedParameters : {};
  for (const value of Object.values(localized)) if (value && typeof value === 'object' && typeof value.titleName === 'string' && value.titleName.trim()) return value.titleName.trim();
  return String(param.titleName || fallback);
}

function inspectPs5ContainerFile(filename) {
  const absolutePath = fs.realpathSync(path.resolve(String(filename || '')));
  const stat = fs.statSync(absolutePath);
  if (!stat.isFile()) throw failure('PS5 packagebron moet een bestand zijn.', 'PS5_PACKAGE_FILE');
  const fd = fs.openSync(absolutePath, 'r'); const head = Buffer.alloc(4);
  try { fs.readSync(fd, head, 0, 4, 0); } finally { fs.closeSync(fd); }
  const extension = path.extname(absolutePath).toLowerCase();
  const magic = head.toString('hex');
  if (magic === '7f464948') {
    const validation = validatePs5FihFile(absolutePath);
    return { absolutePath, size: stat.size, extension, magic: '\\x7FFIH', format: 'ps5-fih-debug-package', nativePackage: true, finalized: validation.structurallyValid, structurallyValid: validation.structurallyValid, validation, nativeInstallable: extension === '.pkg' && validation.structurallyValid };
  }
  if (magic === '7f434e54') return { absolutePath, size: stat.size, extension, magic: '\\x7FCNT', format: 'ps5-cnt-container', nativePackage: true, finalized: false, nativeInstallable: false };
  if (extension === '.ffpkg') return { absolutePath, size: stat.size, extension, magic: null, format: 'ufs-mount-image', nativePackage: false, finalized: false, nativeInstallable: false };
  return { absolutePath, size: stat.size, extension, magic: null, format: extension === '.pkg' ? 'unknown-pkg' : 'unknown', nativePackage: false, finalized: false, nativeInstallable: false };
}

function createPs5NativePackageService({ allowedRoots, outputRoot, stateFile, provider, registrar, readinessService, idFactory = () => crypto.randomUUID(), now = Date.now } = {}) {
  if (!provider?.probe || !provider?.build) throw new TypeError('Een PS5 native packageprovider is vereist.');
  if (typeof registrar !== 'function') throw new TypeError('Een PS5 native packageregistrar is vereist.');
  fs.mkdirSync(outputRoot, { recursive: true });
  const readiness = readinessService || createPs5FpkgReadinessService({ allowedRoots: allowedRoots() });
  const initialState = loadState(stateFile);
  let jobs = initialState.jobs;
  let revision = initialState.revision;
  const handoffs = new Map();
  const activeRuns = new Map();
  let restored = false;
  for (const job of jobs) {
    if (job.status === 'completed') { job.status = Number.isInteger(Number(job.registration?.packageSetId)) ? 'artifact_registered' : 'registration_pending'; job.error = 'Legacy buildstatus gemigreerd zonder installatie- of launchclaim.'; restored = true; }
    else if (job.status === 'built_unregistered') { job.status = 'registration_pending'; job.error = 'Artifact is gebouwd maar niet aantoonbaar geregistreerd.'; restored = true; }
    else if (ACTIVE.has(job.status)) { job.status = job.manifest && job.status === 'registration_pending' ? 'registration_pending' : 'interrupted'; job.error = 'Onderbroken door herstart; expliciet hervatten vereist.'; restored = true; }
  }
  const persist = () => withStateLock(stateFile, () => {
    const disk = loadState(stateFile);
    if (disk.revision !== revision) throw failure('PS5 jobopslag wijzigde door een andere worker; herlaad de service voordat je verdergaat.', 'PS5_PACKAGE_STATE_CONFLICT', { expectedRevision: revision, actualRevision: disk.revision });
    revision += 1;
    atomicJson(stateFile, { schemaVersion: 2, revision, jobs });
  });
  if (restored || !fs.existsSync(stateFile) || initialState.legacy) persist();
  const find = id => { const job = jobs.find(item => item.id === id); if (!job) throw failure('PS5 packagejob niet gevonden.', 'PS5_PACKAGE_JOB_NOT_FOUND'); return job; };

  function assertRegistration(registration) {
    const packageSetId = Number(registration?.packageSetId);
    if (!Number.isSafeInteger(packageSetId) || packageSetId <= 0) throw failure('De PS5 package werd gebouwd maar de registrar leverde geen geldige packageSetId.', 'PS5_PACKAGE_REGISTRATION_INCOMPLETE');
    return { ...registration, packageSetId };
  }
  async function verifyManifestArtifacts(manifest) {
    if (!manifest?.components?.length) throw failure('De gebouwde PS5 packagemanifest ontbreekt.', 'PS5_PACKAGE_MANIFEST');
    for (const component of manifest.components) {
      const outputPath = contained(component.absolutePath, [outputRoot]);
      const stat = fs.statSync(outputPath);
      const validation = validatePs5FpkgCandidate(outputPath, { expectedContentId: component.contentId, upstreamValidation: component.structuralValidation?.upstream });
      if (!validation.accepted || stat.size !== Number(component.size) || await hashFile(outputPath) !== component.sha256) throw failure('Een gebouwd PS5 artifact faalde de onafhankelijke hercontrole vóór registratie.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT', { componentId: component.id, validation });
    }
  }
  async function registerBuiltJob(job) {
    job.status = 'registration_pending'; job.phase = 'registration_pending'; job.phaseStartedAt = now(); persist();
    try {
      await verifyManifestArtifacts(job.manifest);
      job.registration = assertRegistration(await registrar(clone(job.manifest)));
      const baseOutput = job.manifest.components.find(item => item.type === 'base');
      Object.assign(job, { status: 'artifact_registered', phase: 'artifact_registered', completedAt: now(), error: null, errorDetails: null, outputPath: baseOutput.absolutePath, sha256: baseOutput.sha256, container: baseOutput.container, launchVerified: false, productionRestorable: false });
      persist(); return clone(job);
    } catch (error) {
      job.status = 'registration_pending'; job.phase = 'registration_failed'; job.error = String(error.message || error); job.errorDetails = errorDetails(error); job.completedAt = now(); persist(); throw error;
    }
  }

  async function inspectBackup(input = {}) {
    const componentType = String(input.componentType || 'base');
    if (!['base', 'dlc', 'update'].includes(componentType)) throw failure('Dit PS5-componenttype heeft geen fPKG-analysecontract.', 'PS5_FPKG_SOURCE_NOT_READY', { componentType });
    const sourcePath = contained(input.sourcePath, allowedRoots());
    if (!fs.statSync(sourcePath).isDirectory()) throw failure('PS5 backupbron moet een map zijn.', 'PS5_BACKUP_DIRECTORY');
    const analyzed = await readiness.analyze({ sourcePath, componentType, expectedTitleId: input.expectedTitleId, expectedContentId: input.expectedContentId });
    const listing = inventory(sourcePath);
    const dataFiles = listing.files.filter(file => !file.relativePath.toLowerCase().startsWith('sce_sys/') && !file.relativePath.toLowerCase().startsWith('decrypted/'));
    if (componentType === 'dlc' && !dataFiles.length) analyzed.issues.push({ code: 'PS5_FPKG_SOURCE_NOT_READY', message: 'Data-DLC bevat geen payloadbestanden; entitlement-only packages worden niet gebouwd.' });
    const paramPath = path.join(sourcePath, 'sce_sys', 'param.json');
    let param = {};
    if (fs.existsSync(paramPath)) {
      if (fs.statSync(paramPath).size > MAX_PARAM_BYTES) analyzed.issues.push({ code: 'PS5_FPKG_PARAM_REQUIRED', message: 'param.json overschrijdt de veiligheidslimiet.' });
      else { try { param = JSON.parse(fs.readFileSync(paramPath, 'utf8')); } catch (_) {} }
    }
    analyzed.ready = analyzed.issues.length === 0 && analyzed.state === 'ready';
    if (!analyzed.ready && analyzed.state === 'ready') analyzed.state = 'blocked';
    return {
      ...analyzed,
      preservation: { complete: true, verified: true, fileCount: analyzed.fileCount, size: analyzed.size, treeSha256: analyzed.sourceTreeSha256 },
      fpkgReadiness: { state: analyzed.state, ready: analyzed.ready, issues: clone(analyzed.issues) },
      sourceDigest: analyzed.sourceTreeSha256,
      sourceDigestAlgorithm: analyzed.treeDigestAlgorithm,
      title: titleName(param, analyzed.titleId || input.expectedTitleId || 'PS5 backup'),
      version: String(param.contentVersion || param.masterVersion || ''),
      applicationDrmType: String(param.applicationDrmType || ''),
      executable: {
        format: analyzed.modules.substitutable ? 'self-with-decrypted-substitutes' : (analyzed.modules.unresolved ? 'unresolved' : 'raw-elf'),
        moduleCount: analyzed.modules.total,
        plaintextModuleCount: analyzed.modules.plaintext,
        substitutedModuleCount: analyzed.modules.substitutable,
        unresolvedModuleCount: analyzed.modules.unresolved,
      },
    };
  }

  async function create(input = {}) {
    const requested = Array.isArray(input.sources) ? input.sources : [{ sourcePath: input.sourcePath, componentType: input.componentType || 'base' }];
    if (!requested.length || requested.length > 65) throw failure('Een PS5 packagejob vereist 1 tot 65 componentbronnen.', 'PS5_PACKAGE_COMPONENT_COUNT');
    const components = [];
    for (const source of requested) components.push(await inspectBackup({ ...source, expectedTitleId: input.expectedTitleId }));
    if (components.filter(item => item.componentType === 'base').length !== 1) throw failure('Eén exacte basecomponent is vereist voor een PS5 packageset.', 'PS5_PACKAGE_BASE_REQUIRED');
    const base = components.find(item => item.componentType === 'base');
    const titleId = base.titleId || String(input.expectedTitleId || '').toUpperCase() || null;
    if (titleId && components.some(item => item.titleId && item.titleId !== titleId)) throw failure('Alle PS5 packagecomponenten moeten bij dezelfde titel horen.', 'PS5_FPKG_TITLE_MISMATCH');
    const contentIds = components.map(item => item.contentId).filter(Boolean);
    if (new Set(contentIds).size !== contentIds.length) throw failure('PS5 packagecomponenten moeten unieke content-ID’s hebben.', 'PS5_PACKAGE_CONTENT_DUPLICATE');
    components.sort((a, b) => (a.componentType === 'base' ? 1 : 3) - (b.componentType === 'base' ? 1 : 3) || String(a.contentId || '').localeCompare(String(b.contentId || '')));
    const blocked = components.some(item => item.ready !== true);
    const id = safeId(idFactory()); const createdAt = now();
    const job = { schema: SCHEMA, id, status: blocked ? 'package_blocked' : 'package_ready', phase: blocked ? 'analysis_blocked' : 'analysis_ready', phaseStartedAt: createdAt, createdAt, startedAt: null, completedAt: null, error: null, errorDetails: null, titleId, title: base.title, version: base.version, contentId: base.contentId, sourcePath: base.sourcePath, components, blockers: components.flatMap(item => item.issues || []), componentProgress: [], outputPath: null, sha256: null, container: null, registration: null, launchVerified: false, productionRestorable: false };
    jobs.push(job); persist(); return clone(job);
  }
  async function run(id) {
    const job = find(id);
    if (job.status === 'artifact_registered') return clone(job);
    if (job.status === 'registration_pending') return registerBuiltJob(job);
    if (job.status === 'package_blocked') throw failure('De preservationbackup is veilig maar niet gereed voor fPKG-conversie.', 'PS5_FPKG_SOURCE_NOT_READY', { blockers: job.blockers });
    if (!['package_ready', 'queued', 'interrupted'].includes(job.status)) throw failure(`PS5 packagejob kan niet starten vanuit ${job.status}.`, 'PS5_PACKAGE_JOB_STATE');
    const probe = await provider.probe();
    if (!probe.available || probe.capabilities?.backupToDebugFpkg !== true || probe.capabilities?.dataDlcToDebugFpkg !== true || probe.capabilities?.updateToDebugFpkg !== false || probe.capabilities?.packageValidation !== true || probe.capabilities?.licenseFreeBuild !== true || probe.capabilities?.finalizedFihOutput !== true) throw failure('De geconfigureerde schone PS5 fPKG-builder is niet beschikbaar.', 'PS5_FPKG_BUILDER_VERSION_MISMATCH', probe);
    job.status = 'source_validating'; job.phase = 'source_validation'; job.phaseStartedAt = now(); job.startedAt ||= now(); job.error = null; job.errorDetails = null; persist();
    try {
      const previous = job.components || [{ sourcePath: job.sourcePath, componentType: 'base', contentId: job.contentId }]; const refreshed = [];
      for (const component of previous) {
        const current = await readiness.assertUnchanged(component);
        const enriched = await inspectBackup({ sourcePath: component.sourcePath, componentType: component.componentType || 'base', expectedTitleId: job.titleId, expectedContentId: component.contentId });
        if (current.ready !== true || enriched.ready !== true || (component.contentId && enriched.contentId !== component.contentId) || (component.sourceDigest && enriched.sourceDigest !== component.sourceDigest)) throw failure('De PS5-componentinhoud, readiness of identiteit wijzigde na het aanmaken van de buildjob.', 'PS5_FPKG_SOURCE_CHANGED', { expectedContentId: component.contentId, actualContentId: enriched.contentId, expectedDigest: component.sourceDigest, actualDigest: enriched.sourceDigest });
        refreshed.push(enriched);
      }
      job.components = refreshed;
      const maxSourceBytes = Number(probe.capabilities?.maxSourceBytes);
      if (Number.isSafeInteger(maxSourceBytes) && maxSourceBytes > 0) {
        const oversized = refreshed.find(component => component.size > maxSourceBytes);
        if (oversized) throw failure('Deze PS5-bron overschrijdt de aantoonbare limiet van de huidige native builder.', 'PS5_BUILDER_SOURCE_LIMIT', { contentId: oversized.contentId, sourceBytes: oversized.size, maxSourceBytes });
      }
      const jobRoot = path.join(outputRoot, job.titleId, job.id); fs.mkdirSync(jobRoot, { recursive: true });
      const builtComponents = [];
      const previousProgress = new Map((job.componentProgress || []).map(item => [item.componentId, item]));
      job.componentProgress = []; job.status = 'building'; job.phase = 'component_build'; job.phaseStartedAt = now(); persist();
      for (let index = 0; index < job.components.length; index++) {
        const source = job.components[index]; const type = source.componentType; const componentId = type === 'base' ? 'base' : `dlc-${safeId(source.contentId.slice(-16).toLowerCase())}`;
        const outputPath = path.join(jobRoot, `${job.titleId}-${componentId}-${safeId(source.version || 'unknown')}.pkg`);
        const checkpoint = previousProgress.get(componentId);
        if (checkpoint?.status === 'verified' && checkpoint.manifestComponent) {
          try {
            await verifyManifestArtifacts({ components: [checkpoint.manifestComponent] });
            job.componentProgress.push(checkpoint); builtComponents.push(checkpoint.manifestComponent); persist(); continue;
          } catch (_) { /* A corrupt checkpoint is rebuilt from its immutable source digest. */ }
        }
        const progress = { componentId, type, status: 'building', phase: 'provider_build', startedAt: now(), updatedAt: now(), outputPath: null, sha256: null }; job.componentProgress.push(progress); persist();
        const build = await provider.build({ sourcePath: source.sourcePath, sourceSize: source.size, outputPath, workPath: path.join(jobRoot, `work-${componentId}`), titleId: job.titleId, contentId: source.contentId, componentType: type, title: source.title, version: source.version });
        progress.status = 'verifying'; progress.phase = 'structural_validation'; progress.updatedAt = now(); job.status = 'package_validating'; job.phase = 'artifact_verification'; job.phaseStartedAt = now(); persist();
        if (typeof provider.validatePackage !== 'function') throw failure('De builderprovider exposeert geen upstream packagevalidator.', 'PS5_FPKG_VALIDATION_FAILED');
        const upstreamValidation = await provider.validatePackage({ sourcePath: outputPath, componentType: type, titleId: job.titleId, contentId: source.contentId });
        const candidate = validatePs5FpkgCandidate(outputPath, { expectedContentId: source.contentId, upstreamValidation });
        const container = inspectPs5ContainerFile(outputPath);
        if (!candidate.accepted) throw failure('Builderuitvoer faalde de structurele PS5 FIH-validatie.', 'PS5_FPKG_VALIDATION_FAILED', { componentId, candidate });
        const sha256 = await hashFile(outputPath);
        const manifestComponent = { id: componentId, type, titleId: job.titleId, version: source.version, contentId: source.contentId, size: candidate.size, sha256, absolutePath: outputPath, originalRelativePath: path.basename(outputPath), normalizedRelativePath: `${type}/${path.basename(outputPath)}`, required: type === 'base', order: type === 'base' ? 1 : 3, adapterHint: 'ps5-fpkg-finalized-fih', container, structuralValidation: candidate.structuralValidation, source: { kind: 'verified-prepared-application-backup', treeDigestAlgorithm: source.sourceDigestAlgorithm, treeSha256: source.sourceDigest, fileCount: source.fileCount, size: source.size, readiness: source }, provenance: [{ source: 'chimera-prospero-bridge-v4', observedAt: now(), provider: build?.provider || probe, inputDigest: source.sourceDigest, inputDigestAlgorithm: source.sourceDigestAlgorithm }] };
        Object.assign(progress, { status: 'verified', phase: 'verified', updatedAt: now(), outputPath, sha256, manifestComponent });
        builtComponents.push(manifestComponent);
        job.status = 'building'; persist();
      }
      const dependencies = builtComponents.filter(item => item.type === 'dlc').map(item => ({ componentId: item.id, requires: 'base' }));
      const manifest = {
        schemaVersion: 2,
        kind: SCHEMA,
        createdAt: now(),
        title: { platform: 'ps5', titleId: job.titleId, name: job.title },
        packageFormat: { family: 'ps5-fpkg', extension: '.pkg', container: 'FIH', magic: '7f464948', debug: true, licenseFree: true, retail: false },
        builder: { product: probe.product, version: probe.version, revision: probe.revision, api: probe.capabilities?.backupBuildApi || 'ProsperoBackupConverter', bridgeAbi: probe.abi, patched: probe.patched, patch: probe.patch || null, patchSha256: probe.patchSha256 || null },
        source: { kind: 'verified-prepared-application-backup', treeDigestAlgorithm: job.components[0].sourceDigestAlgorithm, treeSha256: job.components[0].sourceDigest, fileCount: job.components[0].fileCount, size: job.components[0].size },
        evidence: { backupReadiness: job.components[0], structuralValidation: builtComponents[0].structuralValidation, staticLaunchReadiness: job.components[0].staticLaunchReadiness, consoleInstall: { status: 'unproven' }, consoleLaunch: { status: 'unproven' } },
        components: builtComponents,
        dependencies,
        recipe: { installOrder: builtComponents.map(item => ({ componentId: item.id, order: item.order })) },
        launchVerified: false,
        productionRestorable: false,
      };
      atomicJson(path.join(jobRoot, 'manifest.json'), manifest);
      job.manifest = manifest; job.status = 'registration_pending'; job.phase = 'registration_pending'; job.completedAt = now(); persist();
      return registerBuiltJob(job);
    } catch (error) {
      if (job.status === 'registration_pending' && job.manifest) throw error;
      job.status = 'failed'; job.phase = 'failed'; job.error = String(error.message || error); job.errorDetails = errorDetails(error); job.completedAt = now();
      const active = job.componentProgress.find(item => item.status === 'building' || item.status === 'verifying');
      if (active) { active.status = 'failed'; active.error = job.error; active.errorDetails = clone(job.errorDetails); }
      persist(); throw error;
    }
  }
  async function expose({ filePath, sha256, size, origin, ttlMs = 30 * 60 * 1000 } = {}) {
    const resolved = contained(filePath, allowedRoots()); const stat = fs.statSync(resolved);
    const container = inspectPs5ContainerFile(resolved);
    if (container.format !== 'ps5-fih-debug-package' || !container.nativeInstallable || stat.size !== Number(size) || await hashFile(resolved) !== String(sha256 || '').toLowerCase()) throw failure('PS5 packagehandoff wijkt af van de geregistreerde FIH-container, hash of grootte.', 'PS5_PACKAGE_HANDOFF_HASH');
    let parsed;
    try { parsed = new URL(origin); } catch (_) { throw failure('Configureer een bereikbare HTTPS Chimera-origin voor PS5 packageherstel.', 'PS5_PACKAGE_ORIGIN'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw failure('PS5 package-origin moet een zuivere HTTPS-origin zijn.', 'PS5_PACKAGE_ORIGIN');
    const token = crypto.randomBytes(32).toString('base64url'); const filename = path.basename(resolved).replace(/[^A-Za-z0-9._-]/g, '_');
    handoffs.set(token, { filePath: resolved, filename, sha256, size: stat.size, expiresAt: now() + Math.min(60 * 60 * 1000, Math.max(60_000, Number(ttlMs) || 0)) });
    return { url: `${parsed.origin}/ps5-native-package/${token}/${encodeURIComponent(filename)}`, token, expiresAt: handoffs.get(token).expiresAt, sha256, size: stat.size };
  }
  function resolvePackageHandoff(pathname) {
    const match = String(pathname || '').match(/^\/ps5-native-package\/([A-Za-z0-9_-]{43})\/([^/]+)$/); if (!match) return null;
    const item = handoffs.get(match[1]);
    if (!item || item.expiresAt < now() || decodeURIComponent(match[2]) !== item.filename || !fs.existsSync(item.filePath)) { handoffs.delete(match[1]); return null; }
    return clone(item);
  }
  function resume(id) { const job = find(id); if (!['interrupted', 'failed', 'registration_pending'].includes(job.status)) throw failure('Alleen onderbroken, mislukte of niet-geregistreerde PS5 packagejobs kunnen hervatten.', 'PS5_PACKAGE_RESUME_STATE'); Object.assign(job, { status: job.manifest ? 'registration_pending' : 'package_ready', phase: job.manifest ? 'registration_pending' : 'analysis_ready', error: null, errorDetails: null, completedAt: null }); persist(); return clone(job); }
  function start(id) {
    const job = find(id);
    if (activeRuns.has(job.id)) return { ...clone(job), accepted: true, alreadyRunning: true };
    if (!['package_ready', 'queued', 'interrupted', 'registration_pending'].includes(job.status)) throw failure(`PS5 packagejob kan niet worden ingepland vanuit ${job.status}.`, 'PS5_PACKAGE_JOB_STATE');
    const promise = new Promise(resolve => setImmediate(resolve)).then(() => run(job.id)).finally(() => activeRuns.delete(job.id));
    activeRuns.set(job.id, promise); promise.catch(() => {});
    return { ...clone(job), accepted: true, alreadyRunning: false };
  }
  return Object.freeze({ builderStatus: () => provider.probe(), create, expose, get: id => clone(find(id)), inspectBackup, inspectPackage: inspectPs5ContainerFile, list: () => clone(jobs), resolvePackageHandoff, resume, run, start });
}

module.exports = { SCHEMA, createPs5NativePackageService, inspectPs5ContainerFile };
