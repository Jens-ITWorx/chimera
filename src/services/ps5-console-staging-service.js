'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = 'chimera.ps5-console-staging.v1';
const DISCOVERY_ROOT = '/mnt/sandbox/pfsmnt/';
const ACTIVE_SANDBOX_ROOT = '/mnt/sandbox/';
const ACTIVE = new Set(['inventorying', 'transferring', 'verifying', 'publishing']);
const DEFAULT_LIMITS = Object.freeze({ maxFiles: 250_000, maxBytes: 2 * 1024 ** 4, maxDepth: 64 });
const COMPONENT_ORDER = Object.freeze({ base: 1, update: 2, dlc: 3 });

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function safeId(value) { return String(value || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100); }
function remoteJoin(parent, name) { return `${String(parent).replace(/\/$/, '')}/${name}`; }
function atomicJson(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2));
  fs.renameSync(temporary, filename);
}
function hashFile(filename) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(filename);
    input.on('data', chunk => hash.update(chunk));
    input.on('error', reject);
    input.on('end', () => resolve(hash.digest('hex')));
  });
}
function validateTitleId(value) {
  const titleId = String(value || '').toUpperCase();
  if (!/^PPSA\d{5}$/.test(titleId)) throw failure('Een geldige PPSA-title-ID is vereist.', 'PS5_STAGE_TITLE_ID');
  return titleId;
}
function validateSegment(value) {
  const name = String(value || '');
  if (!name || name === '.' || name === '..' || /[\\/\0-\x1f\x7f]/.test(name)) throw failure('De console-inventory bevat een onveilige bestandsnaam.', 'PS5_STAGE_REMOTE_NAME', { name });
  return name;
}
function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') throw failure('De console-inventory bevat een ongeldig item.', 'PS5_STAGE_REMOTE_ENTRY');
  const name = validateSegment(entry.name);
  const isDir = entry.isDir === true;
  const size = isDir ? 0 : Number(entry.size);
  if (!isDir && (!Number.isSafeInteger(size) || size < 0)) throw failure('De console-inventory bevat een ongeldige bestandsgrootte.', 'PS5_STAGE_REMOTE_SIZE', { name, size: entry.size });
  return { name, isDir, size, modifiedAt: entry.modifiedAt ? new Date(entry.modifiedAt).toISOString() : null };
}
function componentId(type, index) { return type === 'dlc' ? `dlc-${index + 1}` : type; }
function buildCapability(type) {
  if (type === 'base') return { supported: true, providerCapability: 'backupToDebugPkg', reason: null };
  if (type === 'dlc') return { supported: true, providerCapability: 'dataDlcToDebugPkg', mode: 'data-only', reason: null };
  if (type === 'update') return { supported: false, providerCapability: null, reason: 'pinned-builder-has-no-update-package-mode' };
  return { supported: false, providerCapability: null, reason: 'unsupported-component-type' };
}

function createPs5ConsoleFtpProvider(ftp) {
  const capable = typeof ftp?.listDir === 'function' && typeof ftp?.downloadFile === 'function';
  const unavailable = async () => { throw failure('De FTP-adapter ondersteunt geen veilige PS5-staging.', 'PS5_STAGE_PROVIDER_UNAVAILABLE'); };
  return Object.freeze({
    probe: async () => ({
      available: capable && (ftp.isConnected?.() === true || ftp.hasCredentials?.() === true),
      readOnly: true,
      recursiveInventory: capable,
      rangeDownload: capable,
      selfDecryption: 'unproven-local-reinspection-required',
      discoveryRoot: DISCOVERY_ROOT,
    }),
    list: capable ? remotePath => ftp.listDir(remotePath) : unavailable,
    download: capable ? ({ remotePath, localPath, startAt, onProgress }) => ftp.downloadFile(remotePath, localPath, onProgress, startAt) : unavailable,
  });
}

function createPs5ConsoleStagingService({ stagingRoot, stateFile, provider, readinessService, limits = {}, idFactory = () => crypto.randomUUID(), now = Date.now } = {}) {
  if (!stagingRoot || !stateFile || !provider?.probe || !provider?.list || !provider?.download) throw new TypeError('PS5 console staging vereist opslag, status en een read-only provider.');
  const bounds = { ...DEFAULT_LIMITS, ...limits };
  fs.mkdirSync(stagingRoot, { recursive: true });
  const discoveries = new Map();
  let jobs = [];
  try { jobs = JSON.parse(fs.readFileSync(stateFile, 'utf8')); if (!Array.isArray(jobs)) jobs = []; } catch (_) { jobs = []; }
  let restored = false;
  for (const job of jobs) {
    if (ACTIVE.has(job.status)) {
      job.status = 'interrupted';
      job.error = 'Onderbroken door herstart; expliciet hervatten en herverifiëren vereist.';
      restored = true;
    }
  }
  const persist = () => atomicJson(stateFile, jobs);
  if (restored) persist();
  const find = id => {
    const job = jobs.find(item => item.id === id);
    if (!job) throw failure('PS5 stagingjob niet gevonden.', 'PS5_STAGE_JOB_NOT_FOUND');
    return job;
  };

  async function discover(input = {}) {
    const titleId = validateTitleId(input.titleId);
    const probe = await provider.probe();
    if (!probe.available || probe.readOnly !== true || probe.recursiveInventory !== true || probe.rangeDownload !== true) throw failure('De PS5-bron mist de vereiste read-only inventory- of hervatcapaciteit.', 'PS5_STAGE_PROVIDER_UNAVAILABLE', probe);
    const roots = await provider.list(DISCOVERY_ROOT);
    const found = [];
    for (const raw of roots) {
      const entry = normalizeEntry(raw);
      if (!entry.isDir) continue;
      if (entry.name === `${titleId}-app0`) found.push({ type: 'base', remotePath: remoteJoin(DISCOVERY_ROOT, entry.name), sourceKind: 'mounted-app0' });
      if (entry.name === `${titleId}-patch0`) found.push({ type: 'update', remotePath: remoteJoin(DISCOVERY_ROOT, entry.name), sourceKind: 'mounted-patch0' });
    }
    if (!found.some(item => item.type === 'base')) {
      const sandboxName = `${titleId}_000`;
      const sandboxes = (await provider.list(ACTIVE_SANDBOX_ROOT)).map(normalizeEntry);
      const activeSandbox = sandboxes.find(entry => entry.isDir && entry.name === sandboxName);
      if (activeSandbox) {
        const sandboxPath = remoteJoin(ACTIVE_SANDBOX_ROOT, sandboxName);
        const children = (await provider.list(sandboxPath)).map(normalizeEntry);
        if (children.some(entry => entry.isDir && entry.name === 'app0')) {
          found.push({
            type: 'base',
            remotePath: remoteJoin(sandboxPath, 'app0'),
            sourceKind: 'active-sandbox-app0',
            sourceSemantics: 'active-mounted-title-view',
          });
        }
        if (children.some(entry => entry.isDir && entry.name === 'patch0')) {
          found.push({
            type: 'update',
            remotePath: remoteJoin(sandboxPath, 'patch0'),
            sourceKind: 'active-sandbox-patch0',
            sourceSemantics: 'active-mounted-title-view',
          });
        }
      }
    }
    if (provider.listSupplementalComponents) {
      const supplemental = await provider.listSupplementalComponents(titleId);
      for (const item of supplemental || []) {
        if (item?.type !== 'dlc' || typeof item.remotePath !== 'string' || !item.remotePath.startsWith(`/mnt/`) || !String(item.contentId || '').includes(titleId)) throw failure('De provider leverde geen veilig titelgebonden DLC-descriptor.', 'PS5_STAGE_SUPPLEMENTAL_DESCRIPTOR');
        found.push({ type: 'dlc', remotePath: item.remotePath.replace(/\/$/, ''), contentId: String(item.contentId), sourceKind: 'trusted-provider-dlc' });
      }
    }
    found.sort((a, b) => COMPONENT_ORDER[a.type] - COMPONENT_ORDER[b.type] || a.remotePath.localeCompare(b.remotePath));
    const counters = { base: 0, update: 0, dlc: 0 };
    const components = found.map(item => ({ ...item, id: componentId(item.type, counters[item.type]++) }));
    const id = safeId(idFactory());
    const result = { id, titleId, observedAt: now(), provider: clone(probe), components };
    discoveries.set(id, result);
    return clone(result);
  }

  function create(input = {}) {
    const discovery = discoveries.get(String(input.discoveryId || ''));
    if (!discovery) throw failure('Voer eerst een actuele titelgebonden PS5-discovery uit.', 'PS5_STAGE_DISCOVERY_REQUIRED');
    const selected = new Set(Array.isArray(input.componentIds) ? input.componentIds.map(String) : []);
    if (!selected.size) throw failure('Selecteer minstens één gevonden PS5-component.', 'PS5_STAGE_COMPONENT_REQUIRED');
    const components = discovery.components.filter(item => selected.has(item.id));
    if (components.length !== selected.size) throw failure('De selectie bevat een component buiten de actuele discovery.', 'PS5_STAGE_COMPONENT_UNKNOWN');
    if (components.some(item => item.type !== 'base') && !components.some(item => item.type === 'base')) throw failure('Update en DLC vereisen de geselecteerde basecomponent als afhankelijkheid.', 'PS5_STAGE_BASE_REQUIRED');
    const id = safeId(idFactory());
    const job = { schema: SCHEMA, id, titleId: discovery.titleId, status: 'queued', createdAt: now(), startedAt: null, completedAt: null, error: null, provider: discovery.provider, components: clone(components), inventory: null, stagedPath: null, manifest: null };
    jobs.push(job); persist(); return clone(job);
  }

  async function inventoryComponent(component) {
    const files = []; let bytes = 0;
    const folded = new Set();
    async function visit(remotePath, relativeParent, depth) {
      if (depth > bounds.maxDepth) throw failure('De console-inventory overschrijdt de maximale mapdiepte.', 'PS5_STAGE_LIMIT', { maxDepth: bounds.maxDepth });
      const entries = (await provider.list(remotePath)).map(normalizeEntry).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const relativePath = relativeParent ? `${relativeParent}/${entry.name}` : entry.name;
        const collisionKey = relativePath.toLocaleLowerCase('en-US');
        if (folded.has(collisionKey)) throw failure('De console-inventory bevat een hoofdletterongevoelige padbotsing.', 'PS5_STAGE_CASE_COLLISION', { relativePath });
        folded.add(collisionKey);
        const child = remoteJoin(remotePath, entry.name);
        if (entry.isDir) await visit(child, relativePath, depth + 1);
        else {
          files.push({ relativePath, remotePath: child, size: entry.size, modifiedAt: entry.modifiedAt });
          bytes += entry.size;
          if (files.length > bounds.maxFiles || bytes > bounds.maxBytes) throw failure('De console-inventory overschrijdt de veiligheidslimieten.', 'PS5_STAGE_LIMIT', { maxFiles: bounds.maxFiles, maxBytes: bounds.maxBytes });
        }
      }
    }
    await visit(component.remotePath, '', 0);
    return { componentId: component.id, type: component.type, remotePath: component.remotePath, contentId: component.contentId || null, sourceKind: component.sourceKind, sourceSemantics: component.sourceSemantics || null, fileCount: files.length, size: bytes, files };
  }

  async function inventoryAll(job) {
    const result = [];
    for (const component of job.components) result.push(await inventoryComponent(component));
    return result;
  }
  function inventoryIdentity(items) {
    return JSON.stringify(items.map(item => ({ componentId: item.componentId, remotePath: item.remotePath, files: item.files.map(file => ({ relativePath: file.relativePath, size: file.size, modifiedAt: file.modifiedAt })) })));
  }

  async function run(id) {
    const job = find(id);
    if (job.status === 'staged') return clone(job);
    if (!['queued', 'interrupted'].includes(job.status)) throw failure(`PS5 stagingjob kan niet starten vanuit ${job.status}.`, 'PS5_STAGE_JOB_STATE');
    const probe = await provider.probe();
    if (!probe.available || probe.readOnly !== true || probe.rangeDownload !== true) throw failure('De read-only PS5-bron is niet beschikbaar.', 'PS5_STAGE_PROVIDER_UNAVAILABLE', probe);
    job.startedAt ||= now(); job.error = null; job.status = 'inventorying'; persist();
    try {
      const currentInventory = await inventoryAll(job);
      if (job.inventory && inventoryIdentity(job.inventory) !== inventoryIdentity(currentInventory)) throw failure('De remote PS5-bron wijzigde sinds de vorige poging.', 'PS5_STAGE_REMOTE_CHANGED');
      job.inventory = currentInventory; persist();
      const jobRoot = path.join(stagingRoot, job.titleId, job.id);
      const partialRoot = path.join(jobRoot, '.partial');
      const stagedPath = path.join(jobRoot, 'staged');
      if (fs.existsSync(stagedPath)) throw failure('De stagingbestemming bestaat al zonder voltooide jobstatus.', 'PS5_STAGE_PUBLICATION_STATE');
      job.status = 'transferring'; persist();
      for (const component of job.inventory) {
        for (const file of component.files) {
          const target = path.join(partialRoot, 'components', component.componentId, ...file.relativePath.split('/'));
          const partial = `${target}.part`;
          fs.mkdirSync(path.dirname(partial), { recursive: true });
          let startAt = fs.existsSync(partial) ? fs.statSync(partial).size : 0;
          if (startAt > file.size) { fs.truncateSync(partial, 0); startAt = 0; }
          if (startAt < file.size) await provider.download({ remotePath: file.remotePath, localPath: partial, startAt, expectedSize: file.size });
          const actualSize = fs.statSync(partial).size;
          if (actualSize !== file.size) throw failure('Een PS5-bronbestand wijkt af van de geïnventariseerde grootte.', 'PS5_STAGE_SIZE', { remotePath: file.remotePath, expected: file.size, actual: actualSize });
          if (fs.existsSync(target)) fs.rmSync(target);
          fs.renameSync(partial, target);
        }
      }
      job.status = 'verifying'; persist();
      const manifestComponents = [];
      for (const component of job.inventory) {
        const files = [];
        for (const file of component.files) {
          const localPath = path.join(partialRoot, 'components', component.componentId, ...file.relativePath.split('/'));
          const stat = fs.statSync(localPath);
          if (stat.size !== file.size) throw failure('Een staged PS5-bestand veranderde vóór publicatie.', 'PS5_STAGE_SIZE', { relativePath: file.relativePath });
          files.push({ relativePath: file.relativePath, size: file.size, sha256: await hashFile(localPath), remoteModifiedAt: file.modifiedAt });
        }
        const preservation = { complete: true, verified: true, coverage: 'full-recursive-inventory', fileCount: files.length, size: files.reduce((sum, file) => sum + file.size, 0) };
        const componentRoot = path.join(partialRoot, 'components', component.componentId);
        const fpkgReadiness = readinessService?.analyze
          ? await readinessService.analyze({ sourcePath: componentRoot, componentType: component.type, expectedTitleId: job.titleId, expectedContentId: component.contentId || undefined })
          : { schema: 'chimera.ps5-fpkg-readiness.v1', state: 'not_analyzed', ready: false, componentType: component.type, issues: [] };
        manifestComponents.push({ id: component.componentId, type: component.type, titleId: job.titleId, contentId: component.contentId, source: { kind: component.sourceKind, remotePath: component.remotePath, semantics: component.sourceSemantics || 'separate-component-root', executableProvenance: 'locally-reinspected-after-download' }, fileCount: files.length, size: preservation.size, files, preservation, fpkgReadiness, required: component.type === 'base', order: COMPONENT_ORDER[component.type], packageBuild: buildCapability(component.type) });
      }
      manifestComponents.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      const manifest = { schemaVersion: 1, kind: SCHEMA, createdAt: now(), title: { platform: 'ps5', titleId: job.titleId }, source: { transport: 'ftp', readOnly: true, provider: clone(probe), completeness: 'full-recursive-inventory' }, components: manifestComponents, dependencies: manifestComponents.filter(item => item.type !== 'base').map(item => ({ componentId: item.id, requires: 'base' })), recipe: { installOrder: manifestComponents.map(item => ({ componentId: item.id, type: item.type, order: item.order })) }, semantics: { stagedIsInstalled: false, installedEvidenceCreated: false } };
      atomicJson(path.join(partialRoot, 'manifest.json'), manifest);
      job.status = 'publishing'; persist();
      fs.renameSync(partialRoot, stagedPath);
      Object.assign(job, { status: 'staged', completedAt: now(), error: null, stagedPath, manifest }); persist();
      return clone(job);
    } catch (error) {
      job.status = ['PS5_STAGE_SIZE', 'PS5_STAGE_REMOTE_CHANGED', 'PS5_STAGE_LIMIT', 'PS5_STAGE_REMOTE_NAME', 'PS5_STAGE_CASE_COLLISION'].includes(error.code) ? 'failed' : 'interrupted';
      job.error = String(error.message || error); job.completedAt = now(); persist(); throw error;
    }
  }

  function resume(id) {
    const job = find(id);
    if (!['interrupted', 'failed'].includes(job.status)) throw failure('Alleen onderbroken of mislukte PS5 stagingjobs kunnen hervatten.', 'PS5_STAGE_RESUME_STATE');
    Object.assign(job, { status: 'queued', error: null, completedAt: null }); persist(); return clone(job);
  }
  return Object.freeze({ create, discover, get: id => clone(find(id)), list: () => clone(jobs), probe: () => provider.probe(), resume, run });
}

module.exports = { SCHEMA, DISCOVERY_ROOT, ACTIVE_SANDBOX_ROOT, createPs5ConsoleFtpProvider, createPs5ConsoleStagingService };
