'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sanitizeRelativePath } = require('./import-upload-service');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROOT_ID = /^[A-Za-z0-9._-]{1,64}$/;

function importError(message, statusCode = 400, code = 'IMPORT_INVALID', extra = {}) {
  return Object.assign(new Error(message), { statusCode, code, ...extra });
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function safeJoin(root, relativePath) {
  const target = path.resolve(root, ...sanitizeRelativePath(relativePath).split('/'));
  if (!inside(path.resolve(root), target)) throw importError('Importpad verlaat de beheerde root.', 400, 'IMPORT_PATH');
  return target;
}

function createImportStagingService({ root, uploadStore, managedRoots = () => [], now = () => Date.now(), emit = () => {}, hooks = {} }) {
  if (!uploadStore || typeof uploadStore.openUploaded !== 'function') throw new TypeError('uploadStore.openUploaded is required');
  const stagingRoot = path.resolve(String(root || ''));
  const jobs = new Map();
  fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o750 });

  const jobDir = id => path.join(stagingRoot, id);
  const payloadDir = id => path.join(jobDir(id), 'payload');
  const journalPath = id => path.join(jobDir(id), 'job.json');

  function persist(job) {
    const target = journalPath(job.id);
    const temporary = `${target}.tmp-${crypto.randomUUID()}`;
    fs.writeFileSync(temporary, JSON.stringify(job), { mode: 0o600 });
    fs.renameSync(temporary, target);
  }

  function load(id) {
    if (!UUID.test(String(id || ''))) throw importError('Importjob niet gevonden.', 404, 'IMPORT_NOT_FOUND');
    if (jobs.has(id)) return jobs.get(id);
    try {
      const parsed = JSON.parse(fs.readFileSync(journalPath(id), 'utf8'));
      if (!parsed || parsed.schema !== 1 || parsed.id !== id || !Array.isArray(parsed.components)) throw new Error('invalid');
      jobs.set(id, parsed);
      return parsed;
    } catch (_) { throw importError('Importjob niet gevonden.', 404, 'IMPORT_NOT_FOUND'); }
  }

  for (const entry of fs.readdirSync(stagingRoot, { withFileTypes: true }).slice(0, 10000)) {
    if (entry.isDirectory() && UUID.test(entry.name)) try { load(entry.name); } catch (_) {}
  }

  function assertOwner(job, owner) {
    if (job.owner !== String(owner || '')) throw importError('Importjob niet gevonden.', 404, 'IMPORT_NOT_FOUND');
  }

  function publicJob(job) {
    return {
      id: job.id,
      uploadSessionId: job.uploadSessionId,
      state: job.state,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      quarantine: job.quarantine ? { ...job.quarantine } : null,
      validation: job.validation ? { ...job.validation } : null,
      destination: job.finalization ? { managedRootId: job.finalization.managedRootId, relativePath: job.finalization.relativePath } : null,
      components: job.components.map(component => ({ relativePath: component.relativePath, size: component.size, sha256: component.sha256, provenance: 'uploaded' })),
      diagnostics: job.diagnostics.map(item => ({ ...item })),
      classification: job.classification ? { status: job.classification.status, classifiedAt: job.classification.classifiedAt, issueCount: job.classification.issues.length } : null,
      manifest: job.manifest ? { schemaVersion: job.manifest.schemaVersion, createdAt: job.manifest.createdAt, sha256: job.manifest.sha256 } : null,
    };
  }

  function addDiagnostic(job, code, message) {
    job.diagnostics.push({ code, message: String(message || '').slice(0, 500), at: now() });
    if (job.diagnostics.length > 100) job.diagnostics.splice(0, job.diagnostics.length - 100);
  }

  function quarantine(job, code, message) {
    job.state = 'quarantined';
    job.quarantine = { code, message: String(message || '').slice(0, 500), at: now() };
    job.updatedAt = now();
    addDiagnostic(job, code, message);
    persist(job);
    emit('import:job:quarantined', publicJob(job));
  }

  async function sha256File(filename) {
    const digest = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(filename)) digest.update(chunk);
    return digest.digest('hex');
  }

  async function createFromUpload({ uploadSessionId, owner }) {
    const upload = uploadStore.openUploaded(uploadSessionId, owner);
    const timestamp = now();
    const job = {
      schema: 1,
      id: crypto.randomUUID(),
      owner: String(owner || ''),
      uploadSessionId: upload.id,
      state: 'staging',
      createdAt: timestamp,
      updatedAt: timestamp,
      quarantine: null,
      validation: null,
      finalization: null,
      expectedFileCount: upload.files.length,
      components: [],
      diagnostics: [],
    };
    fs.mkdirSync(payloadDir(job.id), { recursive: true, mode: 0o750 });
    persist(job);
    jobs.set(job.id, job);
    try {
      for (const source of upload.files) {
        const target = safeJoin(payloadDir(job.id), source.relativePath);
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o750 });
        hooks.beforeCopy?.({ jobId: job.id, relativePath: source.relativePath });
        await fs.promises.copyFile(source.path, target, fs.constants.COPYFILE_EXCL);
        const stat = fs.statSync(target);
        const sha256 = await sha256File(target);
        if (stat.size !== source.size || (source.sha256 && source.sha256 !== sha256)) throw importError('Stagingkopie wijkt af van uploadbewijs.', 422, 'IMPORT_HASH');
        job.components.push({ relativePath: source.relativePath, size: stat.size, sha256 });
        job.updatedAt = now();
        persist(job);
      }
      quarantine(job, 'awaiting-validation', 'Inhoud blijft geïsoleerd tot inspectie en gebruikersvalidatie slagen.');
    } catch (error) {
      const diskFull = error.code === 'ENOSPC';
      quarantine(job, diskFull ? 'disk-full' : (error.code || 'staging-failed'), diskFull ? 'Onvoldoende ruimte tijdens staging.' : error.message);
    }
    return publicJob(job);
  }

  function get(id, owner) {
    const job = load(id);
    assertOwner(job, owner);
    return publicJob(job);
  }

  function list(owner) {
    return [...jobs.values()].filter(job => job.owner === String(owner || '')).map(publicJob).sort((a, b) => b.createdAt - a.createdAt);
  }

  function openForInspection(id, owner) {
    const job = load(id);
    assertOwner(job, owner);
    if (!['quarantined', 'ready'].includes(job.state) || job.components.length !== job.expectedFileCount) {
      throw importError('Importjob heeft geen volledige geïsoleerde staginginhoud.', 409, 'IMPORT_INCOMPLETE');
    }
    return {
      id: job.id,
      state: job.state,
      payloadPath: payloadDir(job.id),
      components: job.components.map(component => ({ ...component })),
    };
  }

  function saveClassification(id, owner, classification) {
    const job = load(id);
    assertOwner(job, owner);
    if (!['quarantined', 'ready'].includes(job.state)) throw importError('Importjob kan niet worden geclassificeerd.', 409, 'IMPORT_STATE');
    job.classification = JSON.parse(JSON.stringify(classification));
    job.manifest = null;
    fs.rmSync(path.join(payloadDir(job.id), '.chimera', 'manifest.json'), { force: true });
    job.updatedAt = now();
    addDiagnostic(job, 'classified', `Classificatie: ${classification.status}.`);
    persist(job);
    return JSON.parse(JSON.stringify(job.classification));
  }

  function getClassification(id, owner) {
    const job = load(id);
    assertOwner(job, owner);
    if (!job.classification) throw importError('Importjob is nog niet geclassificeerd.', 404, 'IMPORT_CLASSIFICATION_MISSING');
    return JSON.parse(JSON.stringify(job.classification));
  }

  function saveManifest(id, owner, manifest, sha256) {
    const job = load(id);
    assertOwner(job, owner);
    if (!job.classification || job.classification.status !== 'classified') throw importError('Een gevalideerde classificatie is vereist voor het manifest.', 409, 'IMPORT_CLASSIFICATION_REQUIRED');
    job.manifest = { schemaVersion: manifest.schemaVersion, createdAt: manifest.createdAt, sha256: String(sha256 || '') };
    job.updatedAt = now();
    addDiagnostic(job, 'manifest-created', `Portable manifest schema ${manifest.schemaVersion} is vastgelegd.`);
    persist(job);
    return { ...job.manifest };
  }

  function markReady(id, owner, input = {}) {
    const job = load(id);
    assertOwner(job, owner);
    if (!['quarantined', 'ready'].includes(job.state)) throw importError('Importjob kan niet worden gevalideerd.', 409, 'IMPORT_STATE');
    if (job.components.length !== job.expectedFileCount) throw importError('Staging is onvolledig en blijft in quarantaine.', 409, 'IMPORT_INCOMPLETE');
    if (job.classification && job.classification.status !== 'classified') throw importError('Classificatie bevat nog reviewpunten.', 409, 'IMPORT_CLASSIFICATION_REVIEW');
    if (job.classification && !job.manifest) throw importError('Maak eerst het portable manifest.', 409, 'IMPORT_MANIFEST_REQUIRED');
    if (input.inspectionPassed !== true || input.userValidated !== true) throw importError('Inspectie en gebruikersvalidatie zijn beide vereist.', 409, 'IMPORT_VALIDATION');
    job.validation = { inspectionPassed: true, userValidated: true, at: now() };
    job.quarantine = null;
    job.state = 'ready';
    job.updatedAt = now();
    addDiagnostic(job, 'validation-passed', 'Inspectie en gebruikersvalidatie zijn vastgelegd.');
    persist(job);
    emit('import:job:ready', publicJob(job));
    return publicJob(job);
  }

  function configuredRoot(id) {
    const roots = managedRoots().map(item => typeof item === 'string' ? { id: path.basename(item), path: item } : item);
    const match = roots.find(item => item && item.id === id && ROOT_ID.test(String(item.id || '')) && item.path);
    if (!match) throw importError('Beheerde importroot is niet expliciet geconfigureerd.', 409, 'IMPORT_ROOT');
    const resolved = path.resolve(String(match.path));
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw importError('Beheerde importroot is niet beschikbaar.', 409, 'IMPORT_ROOT');
    return { id: match.id, path: resolved };
  }

  function readMarker(folder) {
    try { return JSON.parse(fs.readFileSync(path.join(folder, '.chimera', 'import-finalization.json'), 'utf8')); }
    catch (_) { return null; }
  }

  function setFinalizeQuarantine(job, code, message) {
    quarantine(job, code, message);
    return importError(message, code === 'collision' ? 409 : 507, `IMPORT_${code.replace(/-/g, '_').toUpperCase()}`);
  }

  async function finalize(id, owner, input = {}) {
    const job = load(id);
    assertOwner(job, owner);
    if (job.state === 'finalized') return publicJob(job);
    if (!['ready', 'finalizing'].includes(job.state)) throw importError('Importjob is niet klaar voor finalisatie.', 409, 'IMPORT_STATE');
    const requestedRootId = String(input.managedRootId || job.finalization?.managedRootId || '');
    const requestedRelativePath = sanitizeRelativePath(input.relativePath || job.finalization?.relativePath);
    if (job.finalization && (requestedRootId !== job.finalization.managedRootId || requestedRelativePath !== job.finalization.relativePath)) {
      throw importError('Een hervatte finalisatie moet exact dezelfde bestemming gebruiken.', 409, 'IMPORT_DESTINATION_FROZEN');
    }
    const managed = configuredRoot(requestedRootId);
    const relativePath = requestedRelativePath;
    const target = safeJoin(managed.path, relativePath);
    const targetParent = path.dirname(target);
    const temporary = path.join(targetParent, `.${path.basename(target)}.chimera-${job.id}.tmp`);
    fs.mkdirSync(targetParent, { recursive: true, mode: 0o750 });
    const payload = payloadDir(job.id);
    const payloadExists = fs.existsSync(payload);
    const temporaryExists = fs.existsSync(temporary);
    const targetExists = fs.existsSync(target);
    if (targetExists) {
      if (readMarker(target)?.jobId === job.id) {
        job.state = 'finalized';
        job.quarantine = null;
        job.finalization = { managedRootId: managed.id, relativePath, completedAt: now() };
        job.updatedAt = now();
        persist(job);
        return publicJob(job);
      }
      throw setFinalizeQuarantine(job, 'collision', 'Doelmap bestaat al en hoort niet bij deze importjob.');
    }
    if (temporaryExists && readMarker(temporary)?.jobId !== job.id) throw setFinalizeQuarantine(job, 'collision', 'Tijdelijke doelmap hoort niet bij deze importjob.');
    if (!payloadExists && !temporaryExists) throw setFinalizeQuarantine(job, 'missing-staging', 'Staginginhoud ontbreekt; diagnostische journal blijft bewaard.');
    if (payloadExists && fs.statSync(payload).dev !== fs.statSync(targetParent).dev) throw setFinalizeQuarantine(job, 'atomic-unavailable', 'Staging en beheerde root staan niet op hetzelfde filesystem.');
    job.state = 'finalizing';
    job.quarantine = null;
    job.finalization = { managedRootId: managed.id, relativePath, startedAt: job.finalization?.startedAt || now() };
    job.updatedAt = now();
    persist(job);
    try {
      if (!temporaryExists) {
        const markerDir = path.join(payload, '.chimera');
        fs.mkdirSync(markerDir, { recursive: true, mode: 0o750 });
        fs.writeFileSync(path.join(markerDir, 'import-finalization.json'), JSON.stringify({ schema: 1, jobId: job.id, uploadSessionId: job.uploadSessionId }), { mode: 0o600 });
        fs.renameSync(payload, temporary);
        hooks.afterTemporaryRename?.({ jobId: job.id, relativePath });
      }
      if (fs.existsSync(target)) throw importError('Doelmap verscheen tijdens finalisatie.', 409, 'IMPORT_COLLISION');
      fs.renameSync(temporary, target);
      job.state = 'finalized';
      job.finalization.completedAt = now();
      job.updatedAt = now();
      addDiagnostic(job, 'finalized', 'Atomische finalisatie voltooid.');
      persist(job);
      emit('import:job:finalized', publicJob(job));
      return publicJob(job);
    } catch (error) {
      if (fs.existsSync(temporary) && !fs.existsSync(target)) {
        job.state = 'finalizing';
        job.updatedAt = now();
        addDiagnostic(job, 'finalize-interrupted', error.message);
        persist(job);
        throw importError('Finalisatie werd onderbroken en kan veilig worden hervat.', 503, 'IMPORT_INTERRUPTED');
      }
      throw setFinalizeQuarantine(job, error.code === 'ENOSPC' ? 'disk-full' : 'finalize-failed', error.message);
    }
  }

  function cancel(id, owner) {
    const job = load(id);
    assertOwner(job, owner);
    if (job.state === 'finalized') throw importError('Een gefinaliseerde import kan niet via staging worden geannuleerd.', 409, 'IMPORT_STATE');
    const payload = payloadDir(job.id);
    if (fs.existsSync(payload)) fs.rmSync(payload, { recursive: true, force: true });
    if (job.finalization) {
      try {
        const managed = configuredRoot(job.finalization.managedRootId);
        const target = safeJoin(managed.path, job.finalization.relativePath);
        const temporary = path.join(path.dirname(target), `.${path.basename(target)}.chimera-${job.id}.tmp`);
        if (fs.existsSync(temporary) && readMarker(temporary)?.jobId === job.id) fs.rmSync(temporary, { recursive: true, force: true });
      } catch (_) {}
    }
    job.state = 'cancelled';
    job.updatedAt = now();
    addDiagnostic(job, 'cancelled', 'Stagingbytes zijn verwijderd; journal en redenen blijven bewaard.');
    persist(job);
    emit('import:job:cancelled', publicJob(job));
    return publicJob(job);
  }

  return Object.freeze({ cancel, createFromUpload, finalize, get, getClassification, list, markReady, openForInspection, saveClassification, saveManifest });
}

module.exports = { createImportStagingService, safeJoin };
