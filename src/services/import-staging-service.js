'use strict';
const { L } = require('../core/localized-message');

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sanitizeRelativePath } = require('./import-upload-service');
const { DEFAULT_LIMITS: archiveLimits, detectArchiveSets } = require('./archive-worker-service');
const { createStreamingArchiveExtractor } = require('./streaming-archive-extractor');
const { prepareImportLayout } = require('./import-layout-service');
const { releaseImportCapacity, withImportCapacity } = require('./import-capacity');
const { createJobExecutionLease } = require('./job-execution-lease');
const { resolveAllowedPath } = require('../platform/data-paths');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROOT_ID = /^[A-Za-z0-9._-]{1,64}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;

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

function createImportStagingService({ root, uploadStore, reservationService = null, managedRoots = () => [], archiveReader = createStreamingArchiveExtractor(), now = () => Date.now(), emit = () => {}, hooks = {} }) {
  if (!uploadStore || typeof uploadStore.openUploaded !== 'function') throw new TypeError('uploadStore.openUploaded is required');
  const stagingRoot = path.resolve(String(root || ''));
  const jobs = new Map();
  const finalizations = new Set();
  const stagingWorkers = new Map();
  const cancellations = new Map();
  fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o750 });

  const jobDir = id => path.join(stagingRoot, id);
  const payloadDir = id => path.join(jobDir(id), 'payload');
  const journalPath = id => path.join(jobDir(id), 'job.json');

  function persist(job) {
    const target = journalPath(job.id);
    const temporary = `${target}.tmp-${crypto.randomUUID()}`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(job), { mode: 0o600 });
      fs.renameSync(temporary, target);
    } catch (error) {
      try { fs.rmSync(temporary, { force: true }); } catch (cleanupError) { error.cleanupError = cleanupError; }
      throw error;
    }
  }

  function load(id) {
    if (!UUID.test(String(id || ''))) throw importError(L('Import job not found.', 'Importjob niet gevonden.'), 404, 'IMPORT_NOT_FOUND');
    if (jobs.has(id)) return jobs.get(id);
    try {
      const parsed = JSON.parse(fs.readFileSync(journalPath(id), 'utf8'));
      if (!parsed || parsed.schema !== 1 || parsed.id !== id || !Array.isArray(parsed.components)) throw new Error('invalid');
      jobs.set(id, parsed);
      return parsed;
    } catch (_) { throw importError(L('Import job not found.', 'Importjob niet gevonden.'), 404, 'IMPORT_NOT_FOUND'); }
  }

  for (const entry of fs.readdirSync(stagingRoot, { withFileTypes: true }).slice(0, 10000)) {
    if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
    try {
      const job = load(entry.name);
      if (job.cancellationRequestedAt != null && !['cancelled', 'finalized'].includes(job.state)) finishCancellation(job);
    } catch (_) {
      // A persisted cancellation can be retried when a temporarily unavailable path returns.
    }
  }

  function assertOwner(job, owner) {
    if (job.owner !== String(owner || '')) throw importError(L('Import job not found.', 'Importjob niet gevonden.'), 404, 'IMPORT_NOT_FOUND');
  }

  function assertNotCancelled(job) {
    if (job.cancellationRequestedAt != null || job.state === 'cancelled') {
      throw importError(L('This import has been cancelled.', 'Deze import is geannuleerd.'), 409, 'IMPORT_STATE');
    }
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
      components: job.components.map(component => ({ relativePath: component.relativePath, size: component.size, sha256: component.sha256, provenance: component.provenance || 'uploaded' })),
      diagnostics: job.diagnostics.map(item => ({ ...item })),
      classification: job.classification ? { status: job.classification.status, classifiedAt: job.classification.classifiedAt, issueCount: job.classification.issues.length } : null,
      manifest: job.manifest ? { schemaVersion: job.manifest.schemaVersion, createdAt: job.manifest.createdAt, sha256: job.manifest.sha256 } : null,
      layout: job.layout ? { state: job.layout.state, manifestSha256: job.layout.manifestSha256 } : null,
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

  async function sha256File(filename, signal) {
    const digest = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(filename, { signal })) {
      signal?.throwIfAborted();
      digest.update(chunk);
    }
    return digest.digest('hex');
  }

  function requestJobId(owner, key) {
    const digest = crypto.createHash('sha256').update(JSON.stringify([owner, key])).digest('hex');
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  }

  async function createFromUpload({ uploadSessionId, owner, idempotencyKey, expandArchives = false }) {
    const requestKey = idempotencyKey ?? uploadSessionId;
    if (typeof requestKey !== 'string' || !REQUEST_ID.test(requestKey)) throw importError(L('Invalid import request ID.', 'Ongeldige importaanvraag-ID.'));
    const normalizedOwner = String(owner || '');
    const id = requestJobId(normalizedOwner, requestKey);
    let existing = jobs.get(id);
    if (!existing && fs.existsSync(journalPath(id))) existing = load(id);
    if (!existing && requestKey === uploadSessionId) {
      existing = [...jobs.values()].filter(job => !job.requestKey && job.owner === normalizedOwner
        && job.uploadSessionId === uploadSessionId).sort((a, b) => b.createdAt - a.createdAt)[0];
    }
    if (existing) {
      assertOwner(existing, owner);
      if (Boolean(existing.expandArchives) !== expandArchives || existing.uploadSessionId !== uploadSessionId || (existing.requestKey && existing.requestKey !== requestKey)) {
        throw importError(L('This import request ID belongs to another upload.', 'Deze importaanvraag-ID hoort bij een andere upload.'), 409, 'IMPORT_REQUEST_CONFLICT');
      }
      const active = stagingWorkers.get(existing.id);
      if (active) return active.completion;
      if (existing.state !== 'staging' || existing.cancellationRequestedAt != null) return publicJob(existing);
      const upload = uploadStore.openUploaded(uploadSessionId, owner);
      return startStaging(existing, upload, true);
    }
    const upload = uploadStore.openUploaded(uploadSessionId, owner);
    const timestamp = now();
    const job = {
      schema: 1,
      id,
      owner: normalizedOwner,
      uploadSessionId: upload.id,
      requestKey,
      expandArchives,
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
    try { fs.mkdirSync(jobDir(job.id), { mode: 0o750 }); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw importError(L('This import request is being prepared; retry it shortly.', 'Deze importaanvraag wordt voorbereid; probeer zo opnieuw.'), 409, 'IMPORT_REQUEST_BUSY');
    }
    try { persist(job); } catch (error) {
      try { fs.rmdirSync(jobDir(job.id)); } catch (cleanupError) { error.cleanupError ??= cleanupError; }
      throw error;
    }
    jobs.set(job.id, job);
    return startStaging(job, upload);
  }

  function startStaging(job, upload, resume = false) {
    const controller = new AbortController();
    const work = Promise.resolve().then(() => stageUpload(job, upload, controller.signal, resume));
    const completion = work.catch(error => {
      if (!cancellations.has(job.id)) throw error;
    }).then(() => cancellations.get(job.id) ?? publicJob(job)).finally(() => stagingWorkers.delete(job.id));
    stagingWorkers.set(job.id, { controller, work, completion });
    return completion;
  }

  async function stageUpload(job, upload, signal, resume) {
    const directory = assertJobLocation(job);
    const ownership = createJobExecutionLease(journalPath(job.id), { now });
    ownership.acquire();
    try {
      signal.throwIfAborted();
      const durable = JSON.parse(fs.readFileSync(journalPath(job.id), 'utf8'));
      if (durable.state !== 'staging' || durable.cancellationRequestedAt != null) {
        Object.assign(job, durable);
        return;
      }
      const payload = payloadDir(job.id);
      if (resume) {
        if (fs.existsSync(payload)) {
          resolveAllowedPath(payload, [directory]);
          fs.rmSync(payload, { recursive: true, force: true });
        }
        const expansion = path.join(directory, 'expand');
        if (fs.existsSync(expansion)) {
          resolveAllowedPath(expansion, [directory]);
          fs.rmSync(expansion, { recursive: true, force: true });
        }
        job.components = [];
        persist(job);
      }
      fs.mkdirSync(payload, { mode: 0o750, recursive: true });
      const sets = job.expandArchives ? detectArchiveSets(upload.files) : [];
      const volumes = new Set(sets.flatMap(set => set.parts.map(part => part.relativePath)));
      if (sets.length) {
        // A partial expansion must never satisfy the complete-job checks after a crash.
        job.expectedFileCount = -1;
        persist(job);
        if (sets.some(set => set.invalidParts || set.missingParts.length)) throw importError(L('Select all archive parts together and try again.', 'Selecteer alle archiefdelen samen en probeer opnieuw.'), 422, 'ARCHIVE_PARTS');
        if (!archiveReader.capability().available) throw importError(L('The archive reader is unavailable on this server.', 'De archieflezer is niet beschikbaar op deze server.'), 409, 'ARCHIVE_UNAVAILABLE');
      }
      const files = upload.files.filter(file => !volumes.has(file.relativePath));
      let bytes = files.reduce((total, file) => total + file.size, 0);
      await withImportCapacity({ service: reservationService, ownerId: 'import-staging:' + job.id, directory, bytes, ownership, now }, async (lease) => {
        for (const source of files) {
          signal.throwIfAborted();
          if (bytes > 0) lease?.assertCurrent({ requiredBytes: bytes });
          await stageComponent(job, source, signal);
          bytes -= source.size;
        }
      });
      if (sets.length) {
        const occupied = new Set(job.components.map(item => item.relativePath.toLowerCase()));
        let remainingBytes = archiveLimits.maxExpandedBytes;
        for (const set of sets) {
          signal.throwIfAborted();
          const temporary = path.join(jobDir(job.id), 'expand');
          fs.mkdirSync(temporary, { mode: 0o700 });
          try {
            const disk = fs.statfsSync(directory);
            const bytes = Math.min(remainingBytes, disk.bavail * disk.bsize, set.parts.reduce((sum, part) => sum + part.size, 0) * archiveLimits.maxExpansionRatio);
            const result = await withImportCapacity({ service: reservationService, ownerId: 'import-staging:' + job.id, directory, bytes, ownership, now }, () => archiveReader.extract({ signal, parts: set.parts.map(part => part.path), output: temporary,
              limits: { maxExpandedBytes: bytes, maxEntries: 10000 - job.components.length } }));
            signal.throwIfAborted();
            remainingBytes -= result.bytes;
            for (const file of result.files) {
              const relativePath = sanitizeRelativePath(path.posix.join(path.posix.dirname(set.parts[0].relativePath), file.relativePath));
              const key = relativePath.toLowerCase();
              if (occupied.has(key) || /^(?:\.chimera|\.inspection)(?:\/|$)/i.test(key)) throw importError(L('Two import files need the same or a reserved location.', 'Twee importbestanden hebben dezelfde of een gereserveerde bestemming.'), 409, 'ARCHIVE_COLLISION');
              occupied.add(key);
              const target = safeJoin(payloadDir(job.id), relativePath);
              fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o750 });
              fs.linkSync(safeJoin(temporary, file.relativePath), target);
              job.components.push({ relativePath, size: file.size, sha256: file.sha256, provenance: 'archive' });
            }
          } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
        }
        if (!job.components.length) throw importError(L('The archive contains no files.', 'Het archief bevat geen bestanden.'), 422, 'ARCHIVE_EMPTY');
        job.expectedFileCount = job.components.length;
      }
      signal.throwIfAborted();
      quarantine(job, 'awaiting-validation', 'Inhoud blijft geïsoleerd tot inspectie en gebruikersvalidatie slagen.');
    } catch (error) {
      if (signal.aborted) return;
      const diskFull = error.code === 'ENOSPC';
      quarantine(job, diskFull ? 'disk-full' : (error.code || 'staging-failed'), diskFull ? 'Onvoldoende ruimte tijdens staging.' : error.message);
    } finally {
      ownership.release();
    }
  }

  async function stageComponent(job, source, signal) {
    const target = safeJoin(payloadDir(job.id), source.relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o750 });
    if (hooks.beforeCopy) await hooks.beforeCopy({ jobId: job.id, relativePath: source.relativePath });
    signal.throwIfAborted();
    await fs.promises.copyFile(source.path, target, fs.constants.COPYFILE_EXCL);
    signal.throwIfAborted();
    const stat = fs.statSync(target);
    const sha256 = await sha256File(target, signal);
    signal.throwIfAborted();
    if (stat.size !== source.size || (source.sha256 && source.sha256 !== sha256)) throw importError(L('Staging copy differs from the upload evidence.', 'Stagingkopie wijkt af van uploadbewijs.'), 422, 'IMPORT_HASH');
    job.components.push({ relativePath: source.relativePath, size: stat.size, sha256 });
    job.updatedAt = now();
    persist(job);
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
    assertNotCancelled(job);
    if (!['quarantined', 'ready'].includes(job.state) || job.components.length !== job.expectedFileCount) {
      throw importError(L('Import job has no complete isolated staging content.', 'Importjob heeft geen volledige geïsoleerde staginginhoud.'), 409, 'IMPORT_INCOMPLETE');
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
    assertNotCancelled(job);
    if (!['quarantined', 'ready'].includes(job.state)) throw importError(L('Import job cannot be classified.', 'Importjob kan niet worden geclassificeerd.'), 409, 'IMPORT_STATE');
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
    if (!job.classification) throw importError(L('Import job has not been classified yet.', 'Importjob is nog niet geclassificeerd.'), 404, 'IMPORT_CLASSIFICATION_MISSING');
    return JSON.parse(JSON.stringify(job.classification));
  }

  function saveManifest(id, owner, manifest, sha256) {
    const job = load(id);
    assertOwner(job, owner);
    assertNotCancelled(job);
    if (!job.classification || job.classification.status !== 'classified') throw importError(L('A validated classification is required for the manifest.', 'Een gevalideerde classificatie is vereist voor het manifest.'), 409, 'IMPORT_CLASSIFICATION_REQUIRED');
    job.manifest = { schemaVersion: manifest.schemaVersion, createdAt: manifest.createdAt, sha256: String(sha256 || '') };
    job.updatedAt = now();
    addDiagnostic(job, 'manifest-created', `Portable manifest schema ${manifest.schemaVersion} is vastgelegd.`);
    persist(job);
    return { ...job.manifest };
  }

  function markReady(id, owner, input = {}) {
    const job = load(id);
    assertOwner(job, owner);
    assertNotCancelled(job);
    if (!['quarantined', 'ready'].includes(job.state)) throw importError(L('Import job cannot be validated.', 'Importjob kan niet worden gevalideerd.'), 409, 'IMPORT_STATE');
    if (job.components.length !== job.expectedFileCount) throw importError('Staging is onvolledig en blijft in quarantaine.', 409, 'IMPORT_INCOMPLETE');
    if (job.classification && job.classification.status !== 'classified') throw importError(L('Classification still has review items.', 'Classificatie bevat nog reviewpunten.'), 409, 'IMPORT_CLASSIFICATION_REVIEW');
    if (job.classification && !job.manifest) throw importError(L('Create the portable manifest first.', 'Maak eerst het portable manifest.'), 409, 'IMPORT_MANIFEST_REQUIRED');
    if (input.inspectionPassed !== true || input.userValidated !== true) throw importError(L('Both inspection and user validation are required.', 'Inspectie en gebruikersvalidatie zijn beide vereist.'), 409, 'IMPORT_VALIDATION');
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
    if (!match) throw importError(L('Managed import root is not explicitly configured.', 'Beheerde importroot is niet expliciet geconfigureerd.'), 409, 'IMPORT_ROOT');
    const resolved = path.resolve(String(match.path));
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw importError(L('Managed import root is not available.', 'Beheerde importroot is niet beschikbaar.'), 409, 'IMPORT_ROOT');
    return { id: match.id, path: resolved };
  }

  function readMarker(folder) {
    try {
      const filename = path.join(folder, '.chimera', 'import-finalization.json');
      const stat = fs.lstatSync(filename);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 || !inside(fs.realpathSync(folder), fs.realpathSync(filename))) return null;
      return JSON.parse(fs.readFileSync(filename, 'utf8'));
    }
    catch (_) { return null; }
  }

  function setFinalizeQuarantine(job, code, message) {
    quarantine(job, code, message);
    return importError(message, code === 'collision' ? 409 : 507, `IMPORT_${code.replace(/-/g, '_').toUpperCase()}`);
  }

  function assertJobLocation(job) {
    const directory = jobDir(job.id);
    if (fs.lstatSync(directory).isSymbolicLink() || !inside(fs.realpathSync(stagingRoot), fs.realpathSync(directory))) throw importError(L('Import journal location is not confined.', 'Locatie van importjournal is niet begrensd.'), 409, 'IMPORT_LAYOUT_PATH');
    return directory;
  }

  function preparePublicationWorkspace(job, temporary) {
    const directory = assertJobLocation(job);
    const work = path.join(directory, 'publication');
    if (!fs.existsSync(work)) fs.mkdirSync(work, { mode: 0o750 });
    resolveAllowedPath(work, [directory]);
    if (fs.lstatSync(work).isSymbolicLink() || fs.readdirSync(work).some(name => name !== '.chimera')) throw importError(L('Import publication workspace is not owned.', 'Publicatiewerkruimte voor import is niet in eigendom.'), 409, 'IMPORT_LAYOUT_WORKSPACE');
    const metadata = resolveAllowedPath(path.join(work, '.chimera'), [work]);
    if (!fs.existsSync(metadata)) fs.mkdirSync(metadata, { mode: 0o750 });
    if (fs.lstatSync(metadata).isSymbolicLink() || fs.readdirSync(metadata).some(name => name !== 'import-finalization.json')) throw importError(L('Import publication metadata is not owned.', 'Publicatiemetadata voor import is niet in eigendom.'), 409, 'IMPORT_LAYOUT_WORKSPACE');
    const marker = path.join(metadata, 'import-finalization.json');
    if (fs.existsSync(marker)) {
      if (fs.lstatSync(marker).isSymbolicLink() || readMarker(work)?.jobId !== job.id || readMarker(work)?.uploadSessionId !== job.uploadSessionId) throw importError(L('Import publication marker conflicts.', 'Publicatiemarkering voor import conflicteert.'), 409, 'IMPORT_LAYOUT_WORKSPACE');
    } else fs.writeFileSync(marker, JSON.stringify({ schema: 1, jobId: job.id, uploadSessionId: job.uploadSessionId }), { flag: 'wx', mode: 0o600 });
    hooks.afterLayoutWorkspace?.({ jobId: job.id });
    if (fs.existsSync(temporary)) throw importError(L('Import publication target already exists.', 'Importpublicatiedoel bestaat al.'), 409, 'IMPORT_LAYOUT_COLLISION');
    fs.renameSync(work, temporary); // Ownership marker becomes visible atomically with the directory.
  }

  async function applyLayout(job, source, target, relativePath, ownership) {
    const directory = assertJobLocation(job);
    if (fs.lstatSync(source).isSymbolicLink() || !inside(fs.realpathSync(directory), fs.realpathSync(source))) throw importError(L('Import staging source is not confined.', 'Importstagingbron is niet begrensd.'), 409, 'IMPORT_LAYOUT_PATH');
    const manifestPath = safeJoin(source, '.chimera/manifest.json');
    if (!inside(fs.realpathSync(source), fs.realpathSync(manifestPath)) || fs.lstatSync(manifestPath).isSymbolicLink() || fs.statSync(manifestPath).size > 1024 * 1024) throw importError(L('Import manifest is not bounded.', 'Importmanifest is niet begrensd.'), 409, 'IMPORT_LAYOUT_MANIFEST');
    const bytes = fs.readFileSync(manifestPath);
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== job.manifest.sha256) throw importError(L('Import manifest changed.', 'Importmanifest is gewijzigd.'), 409, 'IMPORT_LAYOUT_MANIFEST');
    const manifest = JSON.parse(bytes);
    if (manifest.import?.jobId !== job.id || manifest.destination?.relativePath !== relativePath || job.layout && job.layout.manifestSha256 !== job.manifest.sha256) throw importError(L('Import layout identity changed.', 'Identiteit van de importindeling is gewijzigd.'), 409, 'IMPORT_LAYOUT_IDENTITY');
    job.layout = { state: 'preparing', manifestSha256: job.manifest.sha256 };
    persist(job);
    const result = await prepareImportLayout({
      sourceRoot: source, outputRoot: target, components: job.components, manifest, manifestBytes: bytes,
      afterFile: input => hooks.afterLayoutFile?.({ jobId: job.id, ...input }),
      withCapacity: (required, work) => withImportCapacity({
        service: reservationService, ownerId: 'import-publication:' + job.id,
        directory: path.dirname(target), bytes: required, ownership, now,
      }, work),
    });
    job.layout = { ...result, manifestSha256: job.manifest.sha256, appliedAt: now() };
    persist(job);
  }

  function retireLayoutSource(job) {
    if (job.layout?.state !== 'applied') return;
    const source = payloadDir(job.id);
    try {
      const directory = assertJobLocation(job);
      if (!inside(stagingRoot, source) || source === stagingRoot || fs.existsSync(source) && (fs.lstatSync(source).isSymbolicLink() || !inside(fs.realpathSync(directory), fs.realpathSync(source)))) throw importError(L('Import source cleanup is not confined.', 'Opruimen van importbron is niet begrensd.'), 409, 'IMPORT_LAYOUT_PATH');
      fs.rmSync(source, { recursive: true, force: true });
      addDiagnostic(job, 'layout-source-retired', L('Verified normalized publication replaced its temporary staging copy; uploaded source is retained by upload policy.', 'Geverifieerde genormaliseerde publicatie vervangt de tijdelijke stagingkopie; uploadbron blijft volgens uploadbeleid bewaard.'));
    } catch (error) { addDiagnostic(job, 'layout-source-retained', L(`Temporary source cleanup pending: ${error.code || 'IO_ERROR'}.`, `Opruimen van tijdelijke bron wacht: ${error.code || 'IO_ERROR'}.`)); }
    persist(job);
  }

  async function finalize(id, owner, input = {}) {
    const owned = load(id); assertOwner(owned, owner);
    if (finalizations.has(id)) throw importError(L('This import is already finalizing.', 'Deze import wordt al gefinaliseerd.'), 409, 'IMPORT_FINALIZE_BUSY');
    assertJobLocation(owned);
    const ownership = createJobExecutionLease(journalPath(id), { now });
    ownership.acquire();
    finalizations.add(id);
    try { return await finalizeReserved(id, owner, input, ownership); }
    finally {
      finalizations.delete(id);
      ownership.release();
    }
  }

  async function finalizeReserved(id, owner, input, ownership) {
    const job = load(id);
    assertOwner(job, owner);
    assertNotCancelled(job);
    if (job.state === 'finalized') return publicJob(job);
    if (!['ready', 'finalizing'].includes(job.state)) throw importError(L('Import job is not ready for finalization.', 'Importjob is niet klaar voor finalisatie.'), 409, 'IMPORT_STATE');
    const requestedRootId = String(input.managedRootId || job.finalization?.managedRootId || '');
    const requestedRelativePath = sanitizeRelativePath(input.relativePath || job.finalization?.relativePath);
    if (job.finalization && (requestedRootId !== job.finalization.managedRootId || requestedRelativePath !== job.finalization.relativePath)) {
      throw importError(L('A resumed finalization must use exactly the same destination.', 'Een hervatte finalisatie moet exact dezelfde bestemming gebruiken.'), 409, 'IMPORT_DESTINATION_FROZEN');
    }
    const managed = configuredRoot(requestedRootId);
    assertJobLocation(job);
    const relativePath = requestedRelativePath;
    const target = safeJoin(managed.path, relativePath);
    const targetParent = path.dirname(target);
    const temporary = path.join(targetParent, `.${path.basename(target)}.chimera-${job.id}.tmp`);
    resolveAllowedPath(target, [managed.path]);
    resolveAllowedPath(temporary, [managed.path]);
    fs.mkdirSync(targetParent, { recursive: true, mode: 0o750 });
    resolveAllowedPath(targetParent, [managed.path]);
    const payload = payloadDir(job.id);
    const payloadExists = fs.existsSync(payload);
    const temporaryExists = fs.existsSync(temporary);
    const targetExists = fs.existsSync(target);
    if (targetExists) {
      if (readMarker(target)?.jobId === job.id) {
        if (job.layout) await applyLayout(job, payload, target, relativePath, ownership);
        job.state = 'finalized';
        job.quarantine = null;
        job.finalization = { managedRootId: managed.id, relativePath, completedAt: now() };
        job.updatedAt = now();
        persist(job);
        retireLayoutSource(job);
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
        const normalized = Boolean(job.manifest);
        if (normalized) {
          job.layout ||= { state: 'preparing', manifestSha256: job.manifest.sha256 };
          persist(job); // Layout intent must survive even a crash before the first file copy.
          preparePublicationWorkspace(job, temporary);
        }
        const markerDir = path.join(normalized ? temporary : payload, '.chimera');
        if (!normalized) {
          fs.mkdirSync(markerDir, { recursive: true, mode: 0o750 });
          fs.writeFileSync(path.join(markerDir, 'import-finalization.json'), JSON.stringify({ schema: 1, jobId: job.id, uploadSessionId: job.uploadSessionId }), { mode: 0o600 });
        }
        if (normalized) await applyLayout(job, payload, temporary, relativePath, ownership);
        else fs.renameSync(payload, temporary);
        hooks.afterTemporaryRename?.({ jobId: job.id, relativePath });
      } else if (job.layout) await applyLayout(job, payload, temporary, relativePath, ownership);
      if (fs.existsSync(target)) throw importError('Doelmap verscheen tijdens finalisatie.', 409, 'IMPORT_COLLISION');
      fs.renameSync(temporary, target);
      job.state = 'finalized';
      job.finalization.completedAt = now();
      job.updatedAt = now();
      addDiagnostic(job, 'finalized', 'Atomische finalisatie voltooid.');
      persist(job);
      retireLayoutSource(job);
      emit('import:job:finalized', publicJob(job));
      return publicJob(job);
    } catch (error) {
      if (['STORAGE_CAPACITY_RESERVED', 'STORAGE_CAPACITY_CHANGED', 'IMPORT_LAYOUT_SPACE'].includes(error.code)) {
        job.updatedAt = now();
        addDiagnostic(job, error.code, error.message);
        persist(job);
        throw importError(error.message, 507, error.code);
      }
      if ((fs.existsSync(temporary) || job.layout) && !fs.existsSync(target) && !String(error.code || '').startsWith('IMPORT_LAYOUT_')) {
        job.state = 'finalizing';
        job.updatedAt = now();
        addDiagnostic(job, 'finalize-interrupted', error.message);
        persist(job);
        throw importError(L('Finalization was interrupted and can be resumed safely.', 'Finalisatie werd onderbroken en kan veilig worden hervat.'), 503, 'IMPORT_INTERRUPTED');
      }
      throw setFinalizeQuarantine(job, error.code === 'ENOSPC' ? 'disk-full' : 'finalize-failed', error.message);
    }
  }

  async function resolveFinalizedPs5Package(id, owner) {
    const job = load(id);
    assertOwner(job, owner);
    const fail = code => importError(L('The finalized package evidence does not identify one unchanged PS5 base package.', 'Het gefinaliseerde packagebewijs identificeert geen unieke ongewijzigde PS5-basepackage.'), 409, code);
    if (job.state !== 'finalized' || !job.finalization || job.classification?.status !== 'classified' || !job.manifest?.sha256) throw fail('IMPORT_PACKAGE_STATE');
    const managed = configuredRoot(job.finalization.managedRootId);
    const folder = safeJoin(managed.path, job.finalization.relativePath);
    const realRoot = fs.realpathSync(managed.path);
    if (!inside(realRoot, fs.realpathSync(folder)) || readMarker(folder)?.jobId !== job.id) throw fail('IMPORT_PACKAGE_PATH');
    const manifestPath = path.join(folder, '.chimera', 'manifest.json');
    if (!inside(fs.realpathSync(folder), fs.realpathSync(manifestPath)) || fs.lstatSync(manifestPath).isSymbolicLink() || fs.statSync(manifestPath).size > 1024 * 1024) throw fail('IMPORT_PACKAGE_MANIFEST');
    const bytes = fs.readFileSync(manifestPath);
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== job.manifest.sha256) throw fail('IMPORT_PACKAGE_MANIFEST');
    const manifest = JSON.parse(bytes);
    const item = manifest.components?.[0];
    const titleId = manifest.title?.titleId;
    if (manifest.import?.jobId !== job.id || manifest.components?.length !== 1 || item?.type !== 'base' || !/^PPSA\d{5}$/.test(String(titleId))
      || titleId !== job.classification.title?.id?.value || item.titleId?.value !== titleId || !/^[a-f0-9]{64}$/.test(String(item.sha256))
      || !job.components.some(file => file.relativePath === item.originalRelativePath && file.size === item.size && file.sha256 === item.sha256)) throw fail('IMPORT_PACKAGE_IDENTITY');
    const matches = [];
    // Historical finalizations retained original paths. Never rewrite their bytes or manifest.
    for (const relative of new Set([item.originalRelativePath, item.normalizedRelativePath])) {
      const candidate = safeJoin(folder, relative);
      if (!fs.existsSync(candidate)) continue;
      if (fs.lstatSync(candidate).isSymbolicLink() || !inside(fs.realpathSync(folder), fs.realpathSync(candidate)) || !fs.statSync(candidate).isFile()) throw fail('IMPORT_PACKAGE_PATH');
      if (fs.statSync(candidate).size !== item.size || await sha256File(candidate) !== item.sha256) throw fail('IMPORT_HASH');
      matches.push(candidate);
    }
    if (matches.length !== 1) throw fail(matches.length ? 'IMPORT_PACKAGE_AMBIGUOUS' : 'IMPORT_PACKAGE_MISSING');
    if (job.layout?.state === 'applied' && matches[0] !== safeJoin(folder, item.normalizedRelativePath)) throw fail('IMPORT_PACKAGE_PATH');
    return { filePath: matches[0], expectedTitleId: titleId, expectedSha256: item.sha256 };
  }

  function cancel(id, owner) {
    const job = load(id);
    assertOwner(job, owner);
    if (finalizations.has(id)) throw importError(L('This import is already finalizing.', 'Deze import wordt al gefinaliseerd.'), 409, 'IMPORT_FINALIZE_BUSY');
    const directory = assertJobLocation(job);
    if (job.state === 'finalized') throw importError(L('A finalized import cannot be cancelled through staging.', 'Een gefinaliseerde import kan niet via staging worden geannuleerd.'), 409, 'IMPORT_STATE');
    if (job.state === 'cancelled') return publicJob(job);
    if (cancellations.has(id)) return cancellations.get(id);
    assertJobLocation(job);
    const worker = stagingWorkers.get(id);
    if (!worker) return finishCancellation(job);
    requestCancellation(job);
    const finish = () => finishCancellation(job);
    const pending = worker.work.then(finish, finish).finally(() => { cancellations.delete(id); });
    cancellations.set(id, pending);
    worker.controller.abort();
    return pending;
  }

  function requestCancellation(job) {
    if (job.cancellationRequestedAt == null) {
      const cancellationRequestedAt = now();
      persist({ ...job, cancellationRequestedAt });
      job.cancellationRequestedAt = cancellationRequestedAt;
    }
  }

  function finishCancellation(job) {
    const directory = assertJobLocation(job);
    const ownership = createJobExecutionLease(journalPath(job.id), { now });
    ownership.acquire();
    try {
      requestCancellation(job);
      return cleanupCancelledJob(job, directory, ownership);
    } finally {
      ownership.release();
    }
  }

  function cleanupCancelledJob(job, directory, ownership) {
    const payload = payloadDir(job.id);
    if (fs.existsSync(payload)) { resolveAllowedPath(payload, [directory]); fs.rmSync(payload, { recursive: true, force: true }); }
    releaseImportCapacity({ service: reservationService, ownerId: 'import-staging:' + job.id, ownership, now });
    let publishCleanupComplete = true;
    if (job.finalization) {
      try {
        const managed = configuredRoot(job.finalization.managedRootId);
        const target = safeJoin(managed.path, job.finalization.relativePath);
        const temporary = path.join(path.dirname(target), `.${path.basename(target)}.chimera-${job.id}.tmp`);
        resolveAllowedPath(temporary, [managed.path]);
        if (fs.existsSync(temporary) && readMarker(temporary)?.jobId === job.id) fs.rmSync(temporary, { recursive: true, force: true });
      } catch (error) {
        publishCleanupComplete = false;
        addDiagnostic(job, 'cancel-temporary-retained', L(`Temporary publication retained: ${error.code || 'IMPORT_PATH'}.`, `Tijdelijke publicatie bewaard: ${error.code || 'IMPORT_PATH'}.`));
      }
    }
    if (publishCleanupComplete) releaseImportCapacity({ service: reservationService, ownerId: 'import-publication:' + job.id, ownership, now });
    const cancelled = { ...job, diagnostics: [...job.diagnostics], state: 'cancelled', updatedAt: now() };
    addDiagnostic(cancelled, 'cancelled', 'Stagingbytes zijn verwijderd; journal en redenen blijven bewaard.');
    persist(cancelled);
    Object.assign(job, cancelled);
    emit('import:job:cancelled', publicJob(job));
    return publicJob(job);
  }

  return Object.freeze({ cancel, createFromUpload, finalize, get, getClassification, list, markReady, openForInspection, resolveFinalizedPs5Package, saveClassification, saveManifest });
}

module.exports = { createImportStagingService, safeJoin };
