'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseSfo } = require('./local-library-scanner');

const SCHEMA = 'chimera.ps4-package-backup.v1';
const ACTIVE = new Set(['validating', 'building', 'verifying', 'registering']);
const ORDER = Object.freeze({ base: 1, update: 2, dlc: 3, unlocker: 4 });
const CATEGORY = Object.freeze({ base: 'gd', update: 'gp', dlc: 'ac', unlocker: 'ac' });
const MAX_FILES = 250_000;
const MAX_BYTES = 2 * 1024 ** 4;

function fail(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function xml(value) { return String(value).replace(/[<>&"']/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char]); }
function safeId(value) { return String(value || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100); }
function atomicJson(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2));
  fs.renameSync(temporary, filename);
}
function hashFile(filename) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filename);
    stream.on('data', chunk => hash.update(chunk)); stream.on('error', reject); stream.on('end', () => resolve(hash.digest('hex')));
  });
}
function contained(candidate, roots) {
  const resolved = fs.realpathSync(path.resolve(String(candidate || '')));
  const allowed = roots.some(root => {
    if (!fs.existsSync(root)) return false;
    const relative = path.relative(fs.realpathSync(path.resolve(root)), resolved);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
  if (!allowed) throw fail('PS4 dump valt buiten de toegestane bibliotheekroots.', 'PS4_DUMP_CONTAINMENT');
  return resolved;
}
function inventory(root) {
  const files = [];
  let bytes = 0;
  const visit = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const fullPath = path.join(directory, entry.name);
      const stat = fs.lstatSync(fullPath);
      if (stat.isSymbolicLink()) throw fail('Symbolische links zijn niet toegestaan in een PS4 dump.', 'PS4_DUMP_SYMLINK', { path: fullPath });
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile()) {
        const relativePath = path.relative(root, fullPath).split(path.sep).join('/');
        files.push({ relativePath, size: stat.size }); bytes += stat.size;
        if (files.length > MAX_FILES || bytes > MAX_BYTES) throw fail('PS4 dump overschrijdt de ingestelde veiligheidslimieten.', 'PS4_DUMP_LIMIT');
      }
    }
  };
  visit(root);
  return { files, bytes };
}
function gp4({ component, files }) {
  const volumeType = component.type === 'base' ? 'pkg_ps4_app' : component.type === 'update' ? 'pkg_ps4_patch' : 'pkg_ps4_ac_data';
  const storageType = component.type === 'base' ? 'digital50' : 'digital25';
  const fileXml = files.map(file => `    <file targ_path="${xml(file.relativePath)}" orig_path="${xml(file.relativePath)}" />`).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>\n<psproject fmt="gp4" version="1000">\n  <volume>\n    <volume_type>${volumeType}</volume_type>\n    <volume_id>PS4VOLUME</volume_id>\n    <volume_ts>1970-01-01 00:00:00</volume_ts>\n    <package content_id="${xml(component.contentId)}" passcode="00000000000000000000000000000000" storage_type="${storageType}" app_type="full" />\n    <chunk_info chunk_count="1" scenario_count="1">\n      <chunks><chunk id="0" layer_no="0" label="Chunk #0" /></chunks>\n      <scenarios default_id="0"><scenario id="0" type="sp" initial_chunk_count="1" label="Scenario #0"><chunks>0</chunks></scenario></scenarios>\n    </chunk_info>\n  </volume>\n  <files img_no="0">\n${fileXml}\n  </files>\n</psproject>\n`;
}

function createPs4PackageBackupService({ allowedRoots, outputRoot, stateFile, provider, registrar = async () => ({}), idFactory = () => crypto.randomUUID(), now = Date.now } = {}) {
  if (!provider?.probe || !provider?.build) throw new TypeError('Een PS4 builderprovider is vereist.');
  fs.mkdirSync(outputRoot, { recursive: true });
  let jobs = [];
  const handoffs = new Map();
  try { jobs = JSON.parse(fs.readFileSync(stateFile, 'utf8')); if (!Array.isArray(jobs)) jobs = []; } catch (_) { jobs = []; }
  let restored = false;
  for (const job of jobs) {
    if (ACTIVE.has(job.status)) { job.status = 'interrupted'; job.error = 'Onderbroken door herstart; expliciet hervatten vereist.'; restored = true; }
    for (const child of job.children || []) if (ACTIVE.has(child.status)) { child.status = 'interrupted'; child.error = 'Onderbroken door herstart.'; restored = true; }
  }
  const persist = () => atomicJson(stateFile, jobs);
  if (restored) persist();
  const find = id => { const job = jobs.find(item => item.id === id); if (!job) throw fail('PS4 packagejob niet gevonden.', 'PS4_PACKAGE_JOB_NOT_FOUND'); return job; };

  async function inspect(input = {}) {
    const type = String(input.componentType || '').toLowerCase();
    if (!ORDER[type]) throw fail('Onbekend PS4 packagecomponent.', 'PS4_DUMP_COMPONENT');
    const sourcePath = contained(input.sourcePath, allowedRoots());
    if (!fs.statSync(sourcePath).isDirectory()) throw fail('PS4 packagebron moet een map zijn.', 'PS4_DUMP_DIRECTORY');
    const listing = inventory(sourcePath);
    const names = new Set(listing.files.map(file => file.relativePath.toLowerCase()));
    if (!names.has('sce_sys/param.sfo')) throw fail('sce_sys/param.sfo ontbreekt.', 'PS4_DUMP_SFO_REQUIRED');
    if (!names.has('eboot.bin') && type !== 'dlc' && type !== 'unlocker') throw fail('eboot.bin ontbreekt.', 'PS4_DUMP_EBOOT_REQUIRED');
    if (type === 'base' && !names.has('sce_sys/keystone')) throw fail('sce_sys/keystone ontbreekt voor een herstelbare base package.', 'PS4_DUMP_KEYSTONE_REQUIRED');
    const metadata = parseSfo(fs.readFileSync(path.join(sourcePath, 'sce_sys', 'param.sfo')));
    const titleId = String(metadata.game_id || '').toUpperCase();
    if (!/^CUSA\d{5}$/.test(titleId)) throw fail('De SFO bevat geen geldige PS4 CUSA-title-ID.', 'PS4_DUMP_TITLE_ID');
    if (input.expectedTitleId && titleId !== String(input.expectedTitleId).toUpperCase()) throw fail('De SFO-title-ID komt niet overeen met de gekozen titel.', 'PS4_DUMP_TITLE_MISMATCH', { expected: input.expectedTitleId, actual: titleId });
    if (metadata.category !== CATEGORY[type]) throw fail('De SFO-categorie komt niet overeen met het gekozen packagecomponent.', 'PS4_DUMP_CATEGORY', { expected: CATEGORY[type], actual: metadata.category });
    if (!String(metadata.content_id || '').includes(titleId)) throw fail('De SFO-content-ID is niet aan dezelfde titel gebonden.', 'PS4_DUMP_CONTENT_ID');
    return { ready: true, sourcePath, type, titleId, title: metadata.title, version: metadata.version, contentId: metadata.content_id, category: metadata.category, fileCount: listing.files.length, size: listing.bytes, files: listing.files };
  }

  async function create(input = {}) {
    if (!Array.isArray(input.sources) || !input.sources.length) throw fail('Minstens één PS4 dumpbron is vereist.', 'PS4_DUMP_SOURCES');
    const components = [];
    for (const source of input.sources) components.push(await inspect({ ...source, expectedTitleId: input.expectedTitleId }));
    const titleIds = new Set(components.map(item => item.titleId));
    if (titleIds.size !== 1) throw fail('Alle packagecomponenten moeten bij dezelfde PS4-titel horen.', 'PS4_DUMP_MIXED_TITLE');
    if (new Set(components.map(item => item.type)).size !== components.length) throw fail('Elk packagecomponent mag slechts eenmaal voorkomen.', 'PS4_DUMP_DUPLICATE_COMPONENT');
    components.sort((a, b) => ORDER[a.type] - ORDER[b.type]);
    if (components.some(item => item.type !== 'base') && !components.some(item => item.type === 'base')) throw fail('Een packageset met update/DLC vereist de bijbehorende base dump.', 'PS4_DUMP_BASE_REQUIRED');
    const id = safeId(idFactory()); const createdAt = now();
    const job = { schema: SCHEMA, id, status: 'queued', createdAt, startedAt: null, completedAt: null, error: null, titleId: components[0].titleId, title: components[0].title, registration: null, children: components.map(item => ({ ...item, files: item.files, status: 'queued', outputPath: null, sha256: null, error: null })) };
    jobs.push(job); persist(); return clone(job);
  }

  async function run(id) {
    const job = find(id);
    if (job.status === 'completed') return clone(job);
    if (!['queued', 'interrupted'].includes(job.status)) throw fail(`PS4 packagejob kan niet starten vanuit ${job.status}.`, 'PS4_PACKAGE_JOB_STATE');
    const probe = await provider.probe();
    if (!probe.available) throw fail('De geconfigureerde PS4 packagebuilder is niet beschikbaar.', 'PS4_BUILDER_UNAVAILABLE', probe);
    job.status = 'validating'; job.startedAt ||= now(); job.error = null; persist();
    try {
      const jobRoot = path.join(outputRoot, job.titleId, job.id); fs.mkdirSync(jobRoot, { recursive: true });
      for (const child of job.children) {
        if (child.status === 'completed' && child.sha256 && fs.existsSync(child.outputPath)) continue;
        const refreshed = await inspect({ sourcePath: child.sourcePath, componentType: child.type, expectedTitleId: job.titleId });
        Object.assign(child, refreshed, { status: 'building', error: null }); job.status = 'building'; persist();
        const projectPath = path.join(jobRoot, `${child.type}.gp4`);
        const outputPath = path.join(jobRoot, `${job.titleId}-${child.type}-${safeId(child.version || 'unknown')}.pkg`);
        const tempPath = path.join(jobRoot, 'tmp', child.type);
        fs.writeFileSync(projectPath, gp4({ component: child, files: child.files }));
        await provider.build({ projectPath, outputPath, tempPath, sourcePath: child.sourcePath, component: clone(child) });
        child.status = 'verifying'; job.status = 'verifying'; persist();
        const stat = fs.statSync(outputPath); if (!stat.isFile() || stat.size < 1) throw fail('Gebouwde PKG is leeg of ontbreekt.', 'PS4_PACKAGE_OUTPUT');
        child.outputPath = outputPath; child.size = stat.size; child.sha256 = await hashFile(outputPath); child.status = 'completed'; persist();
      }
      const components = job.children.map((child, index) => ({ id: child.type, type: child.type, titleId: job.titleId, version: child.version, contentId: child.contentId, size: child.size, sha256: child.sha256, absolutePath: child.outputPath, originalRelativePath: path.basename(child.outputPath), normalizedRelativePath: `${child.type}/${path.basename(child.outputPath)}`, required: child.type === 'base' || child.type === 'update', order: index + 1, adapterHint: 'ps4-package', provenance: [{ source: 'chimera-ps4-package-builder', observedAt: now(), provider: probe }] }));
      const manifest = { schemaVersion: 1, kind: SCHEMA, createdAt: now(), title: { platform: 'ps4', titleId: job.titleId, name: job.title }, components, recipe: { installOrder: components.map((component, index) => ({ componentId: component.id, order: index + 1 })) }, dependencies: components.slice(1).map(component => ({ componentId: component.id, dependsOnComponentId: 'base', kind: 'requires' })) };
      atomicJson(path.join(outputRoot, job.titleId, job.id, 'manifest.json'), manifest);
      job.status = 'registering'; persist(); job.registration = await registrar(clone(manifest));
      job.status = 'completed'; job.completedAt = now(); job.error = null; persist(); return clone(job);
    } catch (error) {
      job.status = 'failed'; job.error = String(error.message || error); job.completedAt = now();
      const active = job.children.find(child => ACTIVE.has(child.status)); if (active) { active.status = 'failed'; active.error = job.error; }
      persist(); throw error;
    }
  }

  function resume(id) {
    const job = find(id); if (!['interrupted', 'failed'].includes(job.status)) throw fail('Alleen onderbroken of mislukte PS4 packagejobs kunnen hervatten.', 'PS4_PACKAGE_RESUME_STATE');
    for (const child of job.children) if (child.status !== 'completed' || !child.sha256 || !child.outputPath || !fs.existsSync(child.outputPath)) { child.status = 'queued'; child.error = null; }
    job.status = 'queued'; job.error = null; job.completedAt = null; persist(); return clone(job);
  }
  async function expose({ filePath, sha256, size, origin, ttlMs = 30 * 60 * 1000 } = {}) {
    const resolved = contained(filePath, allowedRoots());
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size !== Number(size) || await hashFile(resolved) !== String(sha256 || '').toLowerCase()) throw fail('PKG-handoff wijkt af van de geregistreerde hash of grootte.', 'PS4_PACKAGE_HANDOFF_HASH');
    let parsed;
    try { parsed = new URL(origin); } catch (_) { throw fail('Configureer een bereikbare HTTPS Chimera-origin voor packageherstel.', 'PS4_PACKAGE_ORIGIN'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw fail('Package-origin moet een zuivere HTTPS-origin zijn.', 'PS4_PACKAGE_ORIGIN');
    const token = crypto.randomBytes(32).toString('base64url');
    const filename = path.basename(resolved).replace(/[^A-Za-z0-9._-]/g, '_');
    handoffs.set(token, { filePath: resolved, filename, sha256, size: stat.size, expiresAt: now() + Math.min(60 * 60 * 1000, Math.max(60_000, Number(ttlMs) || 0)) });
    return { url: `${parsed.origin}/ps4-package/${token}/${encodeURIComponent(filename)}`, token, expiresAt: handoffs.get(token).expiresAt, sha256, size: stat.size };
  }
  function resolvePackageHandoff(pathname) {
    const match = String(pathname || '').match(/^\/ps4-package\/([A-Za-z0-9_-]{43})\/([^/]+)$/);
    if (!match) return null;
    const item = handoffs.get(match[1]);
    if (!item || item.expiresAt < now() || decodeURIComponent(match[2]) !== item.filename || !fs.existsSync(item.filePath)) { handoffs.delete(match[1]); return null; }
    return clone(item);
  }
  return Object.freeze({ builderStatus: () => provider.probe(), create, expose, get: id => clone(find(id)), inspect, list: () => clone(jobs), resolvePackageHandoff, resume, run });
}

module.exports = { SCHEMA, createPs4PackageBackupService, gp4 };
