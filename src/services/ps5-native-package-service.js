'use strict';
const { L } = require('../core/localized-message');

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { validatePs5FihFile, validatePs5FpkgCandidate } = require('./ps5-fih-validator');
const { createJobExecutionLease } = require('./job-execution-lease');
const { createJobStateRecovery } = require('./job-state-recovery');
const { writeDurableJson, readOperationBytes } = require('./durable-operation-json');
const { createPs5FpkgReadinessService } = require('./ps5-fpkg-readiness-service');

const {requiredWorkspaceBytes}=require('./workspace-capacity');
const { digestOnce } = require('./file-digest-memory');
// The remembered hash (file-digests.json) survives a restart, so a package imported before a deploy is
// not read again by the install that follows it.
const { hashFile: rememberedHashFile } = require('../hashing');

const SCHEMA = 'chimera.ps5-fpkg-package.v2';
const IMPORT_SCHEMA = 'chimera.ps5-fpkg-import.v1';
const PS5_CONTENT_ID = /^[A-Z]{2}\d{4}-(PPS[AB]\d{5})_\d{2}-[A-Z0-9]{16}$/;
const ACTIVE = new Set(['queued', 'source_validating', 'building', 'package_validating', 'registration_pending']);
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
// A base built with a backport is a different package from the plain one for the same version, and
// both may live in the same game folder. Its name carries the backport it was built with, so it is
// never mistaken for (or blocked by) the plain package.
function componentOutputName({ titleId, componentId, version, backport = null }) {
  const tag = componentId === 'base' && /^[a-f0-9]{64}$/.test(String(backport?.digest || '')) ? `-backport-${backport.digest.slice(0, 12)}` : '';
  return `${titleId}-${componentId}-${safeId(version || 'unknown')}${tag}.pkg`;
}
function atomicJson(filename,value) { fs.mkdirSync(path.dirname(filename),{recursive:true}); return writeDurableJson(filename,value); }

function loadState(filename) {
  let parsed;
  try {
    const bytes=readOperationBytes(filename,{maxBytes:64*1024*1024});
    if(!bytes)return {schemaVersion:2,revision:0,jobs:[],legacy:false};
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw failure('De PS5 jobopslag bevat ongeldige JSON en wordt niet overschreven.', 'PS5_PACKAGE_STATE_CORRUPT', { stateFile: filename, cause: error.message });
  }
  const validJobs = jobs => Array.isArray(jobs) && jobs.length<=100000 && jobs.every(job=>job&&typeof job==='object'&&!Array.isArray(job)&&typeof job.id==='string'&&job.id.length<=100&&typeof job.status==='string') && new Set(jobs.map(job=>job.id)).size===jobs.length;
  if (Array.isArray(parsed) && validJobs(parsed)) return { revision: 0, jobs: parsed, legacy: true };
  if (parsed && parsed.schemaVersion === 2 && Number.isSafeInteger(parsed.revision) && parsed.revision >= 0 && validJobs(parsed.jobs) && (parsed.generation==null || typeof parsed.generation==='string' && /^[a-f0-9-]{36}$/.test(parsed.generation))) return { ...parsed, legacy: false };
  throw failure('De PS5 jobopslag heeft een onbekend schema en wordt niet overschreven.', 'PS5_PACKAGE_STATE_CORRUPT', { stateFile: filename });
}
function withStateLock(stateFile,action){
  const lease=createJobExecutionLease(stateFile,{lockSuffix:'.lock'});
  try{lease.acquire();}catch(error){if(error.code==='PS5_PACKAGE_STATE_OWNED')throw failure(L('Another worker is publishing this package job store.','Een andere worker publiceert deze pakketopslag.'),'PS5_PACKAGE_STATE_LOCKED',{owner:error.details||null});throw error;}
  try{return action();}finally{lease.release();}
}

function hashFile(filename, onProgress) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256'); const stream = fs.createReadStream(filename);
    let bytesRead = 0;
    stream.on('data', chunk => { hash.update(chunk); bytesRead += chunk.length; onProgress?.(bytesRead); });
    stream.on('error', reject); stream.on('end', () => resolve(hash.digest('hex')));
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
  if (magic === '7f4c4948') return { absolutePath, size: stat.size, extension, magic: '\\x7FLIH', format: 'ps5-lih-container', nativePackage: true, finalized: false, nativeInstallable: false };
  if (extension === '.ffpkg') return { absolutePath, size: stat.size, extension, magic: null, format: 'ufs-mount-image', nativePackage: false, finalized: false, nativeInstallable: false };
  return { absolutePath, size: stat.size, extension, magic: null, format: extension === '.pkg' ? 'unknown-pkg' : 'unknown', nativePackage: false, finalized: false, nativeInstallable: false };
}

// Bytes written so far by a build: half the staged source copy plus half the growing package, so the
// figure runs from 0 to the source size. Sampled every 10 s, bounded, never throws.
// 2026-11-14 live: a Deathloop build made the whole server stop answering (health check, web app and
// PS5 app). The sample walked up to 50,000 files with synchronous calls on a busy array disk, which
// took longer than the 10 s between samples, so the server did nothing else for the whole build.
// The walk is now asynchronous, one sample at a time, and gives up after a few seconds. A sample that
// was cut short counts too little, so the reported figure never goes down.
// How often a running build's progress is written to the job file (it is shown from memory at once).
const PROGRESS_PERSIST_MS = 60_000;

function sampleBuildProgress({ workPath, outputPath, total, onSample, intervalMs = 10_000, maxSampleMs = 4_000, fsImpl = fs.promises, clock = Date.now }) {
  const sizeOf = async (target, budget) => {
    if (budget.left <= 0 || clock() > budget.until) return 0;
    let stat;
    try { stat = await fsImpl.lstat(target); } catch (_) { return 0; }
    if (stat.isFile()) return stat.size;
    if (!stat.isDirectory() || stat.isSymbolicLink()) return 0;
    let names;
    try { names = await fsImpl.readdir(target); } catch (_) { return 0; }
    let bytes = 0;
    for (const name of names) { if (--budget.left < 0 || clock() > budget.until) break; bytes += await sizeOf(path.join(target, name), budget); }
    return bytes;
  };
  let sampling = false, stopped = false, highest = 0;
  const tick = async () => {
    // The previous sample is still walking: this one is skipped instead of piling up behind it.
    if (sampling || stopped) return false;
    sampling = true;
    try {
      const budget = { left: 50_000, until: clock() + maxSampleMs };
      let outputBytes = 0;
      for (const candidate of [outputPath, outputPath + '.partial']) {
        try {
          const stat = await fsImpl.lstat(candidate);
          if (stat.isFile()) { outputBytes = stat.size; break; }
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      const bytes = Math.round((await sizeOf(workPath, budget) + outputBytes) / 2);
      highest = Math.max(highest, total > 0 ? Math.min(bytes, total) : bytes);
      if (!stopped) onSample(highest);
    } catch (_) { /* a sample is advice only */ } finally { sampling = false; }
    return true;
  };
  const timer = setInterval(() => { void tick(); }, intervalMs); timer.unref?.();
  return { stop: () => { stopped = true; clearInterval(timer); }, tick };
}

function createPs5NativePackageService({ allowedRoots, outputRoot, stateFile, provider, importProvider = provider, registrar, packageSetActive = () => true, artifactAvailable = () => {}, readinessService, capacityReservations = null, observeProducers = input => require('./local-producer-observer').observeLocalProducers(input), writeState = atomicJson, idFactory = () => crypto.randomUUID(), now = Date.now } = {}) {
  if (!provider?.probe || !provider?.build) throw new TypeError(L('A PS5 native package provider is required.', 'Een PS5 native packageprovider is vereist.'));
  if (typeof registrar !== 'function') throw new TypeError(L('A PS5 native package registrar is required.', 'Een PS5 native packageregistrar is vereist.'));
  fs.mkdirSync(outputRoot, { recursive: true });
  const readiness = readinessService || createPs5FpkgReadinessService({ allowedRoots: allowedRoots() });
  const executionLease = createJobExecutionLease(stateFile,{now});
  executionLease.assertAvailable();
  let stateIssue=null,initialState;
  try{initialState=loadState(stateFile);}catch(error){if(error.code!=='PS5_PACKAGE_STATE_CORRUPT')throw error;stateIssue=error;initialState={revision:0,jobs:[],legacy:false};}
  const stateRecovery=createJobStateRecovery({stateFile,loadState,withStateLock,lease:executionLease,now});
  let jobs = initialState.jobs;
  let revision = initialState.revision;
  let generation=initialState.generation||null;
  const handoffs = new Map();
  const activeRuns = new Map();
  const executingRuns = new Map();
  const registrationsInFlight = new Set();
  let runTail = Promise.resolve();
  let restored = false;
  for (const job of jobs) {
    if(job.continuation && ['dispatching','queued'].includes(job.continuation.state)){Object.assign(job.continuation,{state:'interrupted',completedAt:now(),outcome:'restart_requires_reconciliation'});restored=true;}
    if (job.status === 'completed') { job.status = Number.isInteger(Number(job.registration?.packageSetId)) ? 'artifact_registered' : 'registration_pending'; job.error = 'Legacy buildstatus gemigreerd zonder installatie- of launchclaim.'; restored = true; }
    else if (job.status === 'built_unregistered') { job.status = 'registration_pending'; job.error = L('The package was made, but your PS5 has not confirmed it yet.', 'Artifact is gebouwd maar niet aantoonbaar geregistreerd.'); restored = true; }
    else if (job.status === 'analyzing') { job.status = 'package_blocked'; job.phase = 'analysis_interrupted'; job.error = L('Source analysis interrupted by restart. Check the folder again.', 'Bronanalyse onderbroken door herstart. Controleer de map opnieuw.'); restored = true; }
    else if (ACTIVE.has(job.status)) { job.status = job.manifest && job.status === 'registration_pending' ? 'registration_pending' : 'interrupted'; job.error = 'Onderbroken door herstart; expliciet hervatten vereist.'; restored = true; }
  }
  const persist = () => withStateLock(stateFile, () => {
    if(stateIssue)throw stateIssue;
    executionLease.assertAvailable(); executionLease.assertCurrent();
    const disk = loadState(stateFile);
    if (disk.revision !== revision || (disk.generation||null)!==generation) throw failure('PS5 jobopslag wijzigde door een andere worker; herlaad de service voordat je verdergaat.', 'PS5_PACKAGE_STATE_CONFLICT', { expectedRevision: revision, actualRevision: disk.revision, owner:executionLease.status(),expectedGeneration:generation,actualGeneration:disk.generation||null });
    for(const job of jobs) settleContinuation(job);
    const nextRevision = revision + 1;
    const nextGeneration=generation||crypto.randomUUID();
    if(fs.existsSync(stateFile))atomicJson(stateFile+'.previous.json',{schemaVersion:2,revision:disk.revision,generation:disk.generation||null,jobs:disk.jobs});
    writeState(stateFile, { schemaVersion: 2, revision:nextRevision,generation:nextGeneration,jobs });
    revision = nextRevision;generation=nextGeneration;
  });
  if (!stateIssue && (restored || !fs.existsSync(stateFile) || initialState.legacy)) persist();
  const find = id => { const job = jobs.find(item => item.id === id); if (!job) throw failure('PS5 packagejob niet gevonden.', 'PS5_PACKAGE_JOB_NOT_FOUND'); return job; };

  function assertIdleStore(){if(activeRuns.size||executingRuns.size||analysisControllers.size)throw failure(L('Wait for this worker to finish before recovering or reloading jobs.','Wacht tot deze worker klaar is voordat je taken herstelt of herlaadt.'),'PS5_PACKAGE_JOB_ACTIVE');}
  function reload() {
    if(activeRuns.size||executingRuns.size||analysisControllers.size)throw failure(L('Wait for this worker to finish before reloading jobs.','Wacht tot deze worker klaar is voordat je taken herlaadt.'),'PS5_PACKAGE_JOB_ACTIVE');
    executionLease.assertAvailable();const disk=loadState(stateFile);jobs=disk.jobs;revision=disk.revision;generation=disk.generation||null;stateIssue=null;
    return {revision,jobs:jobs.length,owner:executionLease.status()};
  }

  let continuationHandler = null;
  function continuationIdentity(job){return crypto.createHash('sha256').update(JSON.stringify({titleId:job.titleId,sourceSelection:job.sourceSelection||null})).digest('hex');}
  function settleContinuation(job){
    const intent=job.continuation;if(!intent||['completed','failed','cancelled','interrupted','expired'].includes(intent.state))return;
    if(['artifact_registered','failed','package_blocked','cancelled'].includes(job.status))Object.assign(intent,{state:job.status==='artifact_registered'?'completed':job.status==='cancelled'||job.phase==='analysis_cancelled'?'cancelled':job.phase==='analysis_interrupted'?'interrupted':'failed',completedAt:now(),outcome:job.phase||job.status});
  }
  function continueWhenReady(job){
    const intent=job.continuation;if(!intent||intent.state!=='awaiting_analysis')return;
    if(intent.deadlineAt<=now()){Object.assign(intent,{state:'expired',completedAt:now(),outcome:'analysis_deadline'});persist();return;}
    if(job.status!=='package_ready'||!continuationHandler)return;
    if(intent.sourceIdentity!==continuationIdentity(job)){Object.assign(intent,{state:'failed',completedAt:now(),outcome:'selection_changed'});persist();return;}
    executionLease.acquire();
    try { Object.assign(intent,{state:'dispatching',dispatchIntentAt:now()});persist();
    try{const result=continuationHandler(snapshotJob(job));if(result&&typeof result.then==='function')throw failure(L('The continuation handler must acknowledge synchronously.','De voortzettingshandler moet synchroon bevestigen.'),'PS5_PACKAGE_CONTINUATION_CONTRACT');if(!['completed','failed','cancelled'].includes(intent.state)){intent.state='queued';intent.acknowledgedAt=now();persist();}}
    catch(error){Object.assign(intent,{state:'failed',completedAt:now(),outcome:String(error.code||'continuation_failed').slice(0,100)});persist();}
    } finally {executionLease.release();}
  }
  function requestContinuation(id,{timeoutMs=6*60*60*1000}={}){
    const job=find(id);if(!['analyzing','package_ready'].includes(job.status))throw failure(L('This source check cannot schedule a build.','Deze broncontrole kan geen bouwopdracht inplannen.'),'PS5_PACKAGE_CONTINUATION_STATE');
    if(job.continuation&&!['failed','cancelled','expired','interrupted'].includes(job.continuation.state))return snapshotJob(job);
    const duration=Number(timeoutMs);if(!Number.isFinite(duration)||duration<1000||duration>24*60*60*1000)throw failure(L('The continuation deadline is invalid.','De voortzettingstermijn is ongeldig.'),'PS5_PACKAGE_CONTINUATION_DEADLINE');
    job.continuation={schema:1,state:'awaiting_analysis',requestedAt:now(),deadlineAt:now()+duration,sourceIdentity:continuationIdentity(job)};persist();continueWhenReady(job);return snapshotJob(job);
  }
  function setContinuationHandler(handler){if(typeof handler!=='function'||continuationHandler)throw new TypeError('One continuation handler is required.');continuationHandler=handler;for(const job of jobs)continueWhenReady(job);}

  const historySecret=crypto.randomBytes(32);
  function history({limit=25,cursor=null,archived=false}={}){
    if(typeof archived!=='boolean')throw failure(L('Invalid job history filter.','Ongeldig taakgeschiedenisfilter.'),'PS5_PACKAGE_HISTORY_FILTER');
    const count=Math.max(1,Math.min(100,Number.isSafeInteger(Number(limit))?Number(limit):25));let offset=0;
    if(cursor){try{if(typeof cursor!=='string'||cursor.length>1024)throw new Error();const [body,mac]=cursor.split('.');const expected=crypto.createHmac('sha256',historySecret).update(body).digest('hex');if(mac!==expected)throw new Error();const value=JSON.parse(Buffer.from(body,'base64url'));if(value.archived!==archived||value.revision!==revision||value.generation!==generation||!Number.isSafeInteger(value.offset)||value.offset<0)throw new Error();offset=value.offset;}catch(_){throw failure(L('Job history changed or the cursor expired. Reload the first page.','De taakgeschiedenis wijzigde of de cursor verliep. Herlaad de eerste pagina.'),'PS5_PACKAGE_HISTORY_CURSOR');}}
    const filtered=jobs.filter(job=>Boolean(job.archivedAt)===archived).sort((a,b)=>Number(b.createdAt||0)-Number(a.createdAt||0)||String(a.id).localeCompare(String(b.id)));
    const rows=filtered.slice(offset,offset+count).map(job=>({id:job.id,titleId:job.titleId,title:String(job.title||'').slice(0,240),version:job.version,status:job.status,phase:job.phase,createdAt:job.createdAt,completedAt:job.completedAt,archivedAt:job.archivedAt||null,packageSetId:job.registration?.packageSetId||null,componentCount:job.components?.length||0,verifiedCheckpoints:job.componentProgress?.filter(p=>p.status==='verified').length||0,continuation:job.continuation?clone(job.continuation):null,cancellation:job.cancellation?clone(job.cancellation):null,errorCode:job.errorDetails?.code||null}));
    let nextCursor=null;if(offset+count<filtered.length){const body=Buffer.from(JSON.stringify({offset:offset+count,revision,generation,archived})).toString('base64url');nextCursor=body+'.'+crypto.createHmac('sha256',historySecret).update(body).digest('hex');}
    return {items:rows,total:filtered.length,nextCursor,revision};
  }
  function archiveJob(id,archived){
    if(typeof archived!=='boolean')throw failure(L('Choose archive or restore history.','Kies archiveren of geschiedenis herstellen.'),'PS5_PACKAGE_HISTORY_FILTER');
    executionLease.assertAvailable();const job=find(id);
    if(!['artifact_registered','failed','cancelled','package_blocked'].includes(job.status)||activeRuns.has(job.id)||executingRuns.has(job.id)||analysisControllers.has(job.id))throw failure(L('Active or unresolved jobs must remain in the current history.','Actieve of onopgeloste taken moeten in de actuele geschiedenis blijven.'),'PS5_PACKAGE_JOB_ACTIVE');
    const previous=job.archivedAt;job.archivedAt=archived?now():null;try{persist();}catch(error){job.archivedAt=previous;throw error;}return snapshotJob(job);
  }

  // Evidence that an outstanding reservation of this job was left by a run that has ended, so the run that
  // is executing now may replace it without the owner reconciling it by hand. All of this must hold:
  // the reservation names exactly this job; this process is executing that job (one run per job) and holds
  // the exclusive job-store lock, which is only granted once an earlier worker process is provably gone;
  // and no process of the recorded builder executable exists any more. A builder that survived the restart,
  // an observer that cannot answer or any other owner returns null and keeps the confirmed reconciliation.
  function proveInterruptedOwner(record,jobId){
    const match=/^native-(?:build|publication):(.+)$/.exec(record?.ownerId||'');
    if(!match||typeof jobId!=='string'||match[1]!==jobId||!executingRuns.has(jobId)||executionLease.status()?.ownedHere!==true)return null;
    const producer=observeProducers({executables:[record.ownerEvidence?.executablePath]});
    executionLease.assertCurrent();
    if(!producer?.available||!producer.complete||!producer.inactive||!/^[a-f0-9]{64}$/.test(producer.evidenceSha256||''))return null;
    return {terminal:true,inactive:true,observedAt:now(),evidenceSha256:crypto.createHash('sha256').update(JSON.stringify([generation,jobId,record.id||null,record.ownerId])+'\0'+producer.evidenceSha256).digest('hex'),source:producer.source};
  }
  function importCopyLease(id) {
    return createJobExecutionLease(stateFile, { now, lockSuffix: '.native-import-' + id + '.execution.lock' });
  }

  function inspectImportCapacityOwner(record, id) {
    if (record.purpose !== 'native-package-import' || record.target !== fs.realpathSync(outputRoot))
      throw failure(L('Unknown storage reservation owner.','Onbekende eigenaar van de opslagreservering.'),'STORAGE_RECONCILIATION_UNVERIFIED');
    const lease = importCopyLease(id);
    // Taking the same exclusive lease proves there is no active copy. An orphaned
    // staging file remains on disk and is already accounted for by the filesystem.
    lease.acquire();
    try {
      lease.assertCurrent();
      const evidence = JSON.stringify([record.id, record.ownerId, record.target, record.requestedAt, record.expiresAt]);
      return { terminal: true, inactive: true, observedAt: now(), evidenceSha256: crypto.createHash('sha256').update(evidence).digest('hex'), source: 'native-import-copy-lease' };
    } finally {
      lease.release();
    }
  }

  async function inspectCapacityOwner(record){const imported=/^native-import:([A-Za-z0-9._-]{1,100})$/.exec(record.ownerId||'');if(imported)return inspectImportCapacityOwner(record, imported[1]);assertIdleStore();const match=/^native-(?:build|publication):(.+)$/.exec(record.ownerId||'');if(!match)throw failure(L('Unknown storage reservation owner.','Onbekende eigenaar van de opslagreservering.'),'STORAGE_RECONCILIATION_UNVERIFIED');const job=find(match[1]);executionLease.acquire();try{const before=JSON.stringify([generation,revision,job.id,job.status,job.phase,job.capacityReservationId||null]);const {observeLocalProducers}=require('./local-producer-observer');const producer=observeLocalProducers({executables:[record.ownerEvidence?.executablePath]});executionLease.assertCurrent();if(!producer.available||!producer.complete||!producer.inactive)return {terminal:false,inactive:false,observedAt:now(),reason:producer.reason||'producer-active'};if(before!==JSON.stringify([generation,revision,job.id,job.status,job.phase,job.capacityReservationId||null]))throw failure(L('Job state changed during storage reconciliation.','De taakstaat wijzigde tijdens opslagreconciliatie.'),'STORAGE_RECONCILIATION_PLAN');return {terminal:true,inactive:true,observedAt:now(),evidenceSha256:crypto.createHash('sha256').update(before+'\0'+producer.evidenceSha256).digest('hex'),source:producer.source};}finally{executionLease.release();}}

  function assertRegistration(registration) {
    const packageSetId = Number(registration?.packageSetId);
    if (!Number.isSafeInteger(packageSetId) || packageSetId <= 0) throw failure('De PS5 package werd gebouwd maar de registrar leverde geen geldige packageSetId.', 'PS5_PACKAGE_REGISTRATION_INCOMPLETE');
    return { ...registration, packageSetId };
  }
  async function verifyManifestArtifacts(manifest, roots = [outputRoot]) {
    if (!manifest?.components?.length) throw failure('De gebouwde PS5 packagemanifest ontbreekt.', 'PS5_PACKAGE_MANIFEST');
    for (const component of manifest.components) {
      const outputPath = contained(component.absolutePath, roots);
      const stat = fs.statSync(outputPath);
      const validation = validatePs5FpkgCandidate(outputPath, { expectedContentId: component.contentId, upstreamValidation: component.structuralValidation?.upstream });
      if (!validation.accepted || stat.size !== Number(component.size) || await digestOnce(outputPath, hashFile) !== component.sha256) throw failure('Een gebouwd PS5 artifact faalde de onafhankelijke hercontrole vóór registratie.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT', { componentId: component.id, validation });
    }
  }
  function assertSourceBinding(component, source, job) {
    const proof = component?.sourcePreparation;
    if (!source || !proof || !/^[a-f0-9]{64}$/.test(source.sourceDigest || '')
      || source.sourceDigestAlgorithm !== 'sha256-tree-v1' || proof.sourceTreeSha256 !== source.sourceDigest || proof.treeDigestAlgorithm !== source.sourceDigestAlgorithm
      || !/^[a-f0-9]{64}$/.test(proof.stagedTreeSha256 || '') || proof.artifactSha256 !== component.sha256)
      throw failure(L('The saved package does not prove its approved source. Check and rebuild this source.', 'Het bewaarde pakket bewijst de gecontroleerde bron niet. Controleer en bouw deze bron opnieuw.'), 'PS5_FPKG_SOURCE_BINDING_UNPROVEN');
    if (component.type === 'base' && job.backport && proof.backport?.manifestSha256 !== job.backport.digest)
      throw failure(L('The saved package does not prove the selected backport.', 'Het bewaarde pakket bewijst de geselecteerde backport niet.'), 'PS5_BACKPORT_NOT_APPLIED');
  }
  // 2026-11-14 owner: keep one .pkg per build. Once every component is registered from its copy in the
  // game folder (same size and digest, outside the internal store), the internal build copy and the
  // builder's work folders are only duplicates. The game-folder copy was hashed during publication.
  // Any doubt keeps the internal copy; the manifest.json beside it stays as build evidence.
  function releaseInternalCopies(job) {
    const jobRoot = path.join(outputRoot, job.titleId, job.id);
    try {
      const vault = fs.realpathSync(outputRoot), root = fs.realpathSync(jobRoot);
      if (path.relative(vault, root) !== path.join(job.titleId, job.id)) return { state: 'retained', reason: 'job-folder-outside-store', observedAt: now() };
      const files = [];
      for (const component of job.manifest.components) {
        const published = job.registration.publishedArtifacts.find(item => item.id === component.id);
        if (!published || published.sha256 !== component.sha256 || Number(published.size) !== Number(component.size)) return { state: 'retained', reason: 'publication-incomplete', observedAt: now() };
        const kept = fs.realpathSync(published.absolutePath), stat = fs.statSync(kept);
        const relative = path.relative(vault, kept);
        const outsideStore = relative.startsWith('..') || path.isAbsolute(relative);
        if (!stat.isFile() || stat.size !== Number(component.size) || !outsideStore) return { state: 'retained', reason: 'publication-unverified', observedAt: now() };
        const internal = fs.realpathSync(component.absolutePath), inside = path.relative(root, internal);
        if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return { state: 'retained', reason: 'internal-copy-outside-job', observedAt: now() };
        files.push(internal);
      }
      let bytes = 0;
      for (const file of files) { bytes += fs.statSync(file).size; fs.unlinkSync(file); }
      // A staged copy holds the whole game: removing it in one blocking call took minutes on the
      // array and stopped the server meanwhile. It is renamed aside at once (a single quick step) and
      // removed in the background; a removal cut short by a restart is picked up the next time.
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        let aside = null;
        if (/^(?:work-|attempt-)/.test(entry.name)) { aside = path.join(root, `.removing-${entry.name}-${now()}`); fs.renameSync(path.join(root, entry.name), aside); }
        else if (/^\.removing-/.test(entry.name)) aside = path.join(root, entry.name);
        if (aside) fs.promises.rm(aside, { recursive: true, force: true }).catch(() => {});
      }
      return { state: 'released', bytes, releasedAt: now() };
    } catch (error) {
      return { state: 'retained', reason: 'release-failed', code: error.code || null, observedAt: now() };
    }
  }
  async function registerBuiltJob(job) {
    job.status = 'registration_pending'; job.phase = 'registration_pending'; job.phaseStartedAt = now(); persist();
    registrationsInFlight.add(job.id);
    try {
      const imported = job.schema === IMPORT_SCHEMA && job.operation === 'import' && job.manifest?.kind === IMPORT_SCHEMA;
      if (!imported) {
        if (!job.components?.length) assertSourceBinding(null, null, job);
        for (const component of job.manifest?.components || []) assertSourceBinding(component, job.components.find(source => source.componentType === component.type && source.contentId === component.contentId), job);
      }
      await verifyManifestArtifacts(job.manifest, imported && job.importInPlace && job.importRoot ? [outputRoot, job.importRoot] : [outputRoot]);
      job.registration = assertRegistration(await registrar(clone(job.manifest), clone(job)));
      const baseOutput = job.manifest.components.find(item => item.type === 'base');
      Object.assign(job, { status: 'artifact_registered', phase: 'artifact_registered', completedAt: now(), error: null, errorDetails: null, outputPath: baseOutput.absolutePath, sha256: baseOutput.sha256, container: baseOutput.container, launchVerified: false, productionRestorable: false });
      persist();
      if (!imported && job.registration.publishedArtifacts) { job.internalCopies = releaseInternalCopies(job); persist(); }
      return clone(job);
    } catch (error) {
      job.status = 'registration_pending'; job.phase = 'registration_failed'; job.error = String(error.message || error); job.errorDetails = errorDetails(error); job.completedAt = now(); persist(); throw error;
    } finally {
      registrationsInFlight.delete(job.id);
    }
  }

  async function inspectBackup(input = {}, onProgress) {
    const componentType = String(input.componentType || 'base');
    if (!['base', 'dlc', 'update'].includes(componentType)) throw failure('Dit PS5-componenttype heeft geen fPKG-analysecontract.', 'PS5_FPKG_SOURCE_NOT_READY', { componentType });
    const sourcePath = contained(input.sourcePath, allowedRoots());
    if (!fs.statSync(sourcePath).isDirectory()) throw failure('PS5 backupbron moet een map zijn.', 'PS5_BACKUP_DIRECTORY');
    const analyzed = await readiness.analyze({ sourcePath, componentType, expectedTitleId: input.expectedTitleId, expectedContentId: input.expectedContentId }, onProgress);
    return summarizeBackup(sourcePath, componentType, analyzed, input.expectedTitleId);
  }

  function summarizeBackup(sourcePath, componentType, analyzed, expectedTitleId) {
    const listing = inventory(sourcePath);
    const dataFiles = listing.files.filter(file => !file.relativePath.toLowerCase().startsWith('sce_sys/') && !file.relativePath.toLowerCase().startsWith('decrypted/'));
    if (componentType === 'dlc' && !dataFiles.length) analyzed.issues.push({ code: 'PS5_FPKG_SOURCE_NOT_READY', message: L('This DLC has no files of its own (it only unlocks content), so Chimera does not make a package for it.', 'Data-DLC bevat geen payloadbestanden; entitlement-only packages worden niet gebouwd.') });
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
      title: titleName(param, analyzed.titleId || expectedTitleId || 'PS5 backup'),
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


  async function importPackage(input = {}, report) {
    const progress = (phase, bytesRead, totalBytes) => report?.({ phase, bytesRead, totalBytes, observedAt: now() });
    progress('inspect');
    const inspector = typeof importProvider === 'function' ? importProvider() : importProvider;
    if (typeof inspector?.inspectPackage !== 'function' || typeof inspector?.validatePackage !== 'function')
      throw failure('De vastgepinde PS5 bridge exposeert geen package-inspectie en -validatie.', 'PS5_FPKG_BUILDER_VERSION_MISMATCH');

    const requestedPath = path.resolve(String(input.filePath || ''));
    let requestedStat;
    try { requestedStat = fs.lstatSync(requestedPath); }
    catch (_) { throw failure('PS5 packagebestand bestaat niet.', 'PS5_PACKAGE_FILE'); }
    if (requestedStat.isSymbolicLink())
      throw failure('Een symlink kan niet als PS5 packagebron worden geïmporteerd.', 'PS5_FPKG_IMPORT_SYMLINK');
    if (!requestedStat.isFile())
      throw failure('PS5 packagebron moet een regulier bestand zijn.', 'PS5_PACKAGE_FILE');

    const sourcePath = contained(requestedPath, allowedRoots());
    const sourceStat = fs.statSync(sourcePath);
    if (sourceStat.size < 1 || sourceStat.size > MAX_BYTES)
      throw failure('PS5 packagebron overschrijdt de importlimieten.', 'PS5_BACKUP_LIMIT', { size: sourceStat.size, maxBytes: MAX_BYTES });

    let hostInspection;
    try { hostInspection = inspectPs5ContainerFile(sourcePath); }
    catch (error) {
      if (error?.code) throw error;
      throw failure('PS5 packagebron kon niet als finalized FIH worden gelezen.', 'PS5_FPKG_IMPORT_NOT_INSTALLABLE');
    }
    if (hostInspection.nativeInstallable !== true || hostInspection.format !== 'ps5-fih-debug-package' || hostInspection.extension !== '.pkg') {
      const firstError = hostInspection.validation?.errors?.[0]?.message;
      const found = hostInspection.format === 'ps5-lih-container' ? 'LIH' : hostInspection.format === 'ps5-cnt-container' ? 'CNT' : hostInspection.extension;
      const reason = firstError || L(`This file is ${found || 'unrecognized'}. Choose the game's finalized PS5 FIH .pkg.`, `Dit bestand is ${found || 'onbekend'}. Kies de definitieve PS5 FIH .pkg van de game.`);
      throw failure(reason, 'PS5_FPKG_IMPORT_NOT_INSTALLABLE', hostInspection);
    }

    const expectedTitleId = String(input.expectedTitleId || '').trim().toUpperCase();
    if (!/^PPS[AB]\d{5}$/.test(expectedTitleId))
      throw failure('Selecteer eerst de exacte PS5-game waarvoor deze package bedoeld is.', 'PS5_FPKG_TITLE_REQUIRED');

    const probe = await inspector.probe();
    if (probe?.available !== true || probe.pinned !== true || probe.clean !== true
      || probe.capabilities?.packageInspection !== true || probe.capabilities?.packageValidation !== true)
      throw failure('De vastgepinde schone PS5 bridge is niet klaar voor package-import.', 'PS5_FPKG_BUILDER_VERSION_MISMATCH', probe);

    const semanticInspection = await inspector.inspectPackage({ sourcePath, componentType: 'base' });
    const contentId = String(semanticInspection?.contentId || '').trim().toUpperCase();
    const identity = contentId.match(PS5_CONTENT_ID);
    if (semanticInspection?.ok !== true || semanticInspection.type !== 'FullDebug' || !identity)
      throw failure('De package is geen ondersteunde finalized FullDebug PS5 base-FIH met leesbare content-identiteit.', 'PS5_FPKG_IMPORT_NOT_INSTALLABLE', { semanticInspection });
    const titleId = identity[1];
    if (titleId !== expectedTitleId)
      throw failure('De package-content-ID hoort niet bij de geselecteerde PS5-game.', 'PS5_FPKG_TITLE_MISMATCH', { expectedTitleId, titleId, contentId });

    const upstreamValidation = await inspector.validatePackage({ sourcePath, componentType: 'base', titleId, contentId });
    if (upstreamValidation?.accepted !== true)
      throw failure('De vastgepinde upstream PS5 packagevalidator heeft de importbron afgewezen.', 'PS5_FPKG_VALIDATION_FAILED', { upstreamValidation });
    const sourceCandidate = validatePs5FpkgCandidate(sourcePath, { expectedContentId: contentId, upstreamValidation });
    if (sourceCandidate.accepted !== true)
      throw failure('De PS5 importbron faalde de finalized FIH-validatie.', 'PS5_FPKG_VALIDATION_FAILED', { sourceCandidate });

    progress('hash');
    const sourceSha256 = await digestOnce(sourcePath, candidate => rememberedHashFile(candidate, ({ bytesRead, total }) => progress('hash', bytesRead, total)));
    if (input.expectedSha256 != null && (!/^[a-f0-9]{64}$/.test(String(input.expectedSha256)) || input.expectedSha256 !== sourceSha256))
      throw failure(L('The managed package changed after verification.', 'De beheerde package is na verificatie gewijzigd.'), 'PS5_FPKG_IMPORT_HASH_MISMATCH');
    const id = safeId(idFactory());
    const stagingRoot = path.join(outputRoot, '.import-staging', id);
    const safeFilename = path.basename(sourcePath).replace(/[^A-Za-z0-9._-]/g, '_') || `${titleId}.pkg`;
    const stagedPath = path.join(stagingRoot, safeFilename);
    let finalPath = null;
    let ownsStaging = false;
    // 2026-11-19 live: copying a 108 GB package into the internal store filled the server's cache pool. A
    // package that already sits in a library folder outside the store is registered where it is: the
    // store gets no second copy, and the owner's storage policy keeps exactly this one .pkg.
    const store = fs.realpathSync(outputRoot), storeRelative = path.relative(store, sourcePath);
    const inPlace = storeRelative.startsWith('..') || path.isAbsolute(storeRelative);
    try {
      let stagedInspection, finalStat, finalSha256, finalCandidate;
      if (inPlace) {
        finalPath = sourcePath;
        stagedInspection = semanticInspection;
        finalCandidate = sourceCandidate;
        finalStat = fs.statSync(finalPath);
        finalSha256 = await digestOnce(finalPath, hashFile);
        if (finalStat.size !== sourceStat.size || finalSha256 !== sourceSha256)
          throw failure('De PS5 packagebron wijzigde tijdens de import; de import wordt niet gepubliceerd.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT', { finalPath });
      } else {
      // A copy into the store must leave room: the staged copy plus a 10% reserve (at least 10 GiB).
      const space = fs.statfsSync(store), freeBytes = Number(space.bavail) * Number(space.bsize);
      const requiredBytes = sourceStat.size + Math.max(10 * 1024 ** 3, Math.ceil(sourceStat.size / 10));
      if (!(freeBytes >= requiredBytes))
        throw failure(L('Not enough free space to import this package. Free space on the Chimera package storage and try again.', 'Te weinig vrije ruimte om deze package te importeren. Maak ruimte vrij op de packageopslag van Chimera en probeer opnieuw.'), 'PS5_FPKG_IMPORT_NO_SPACE', { freeBytes, requiredBytes });
      const copyIntoStaging = async () => {
        progress('copy');
        fs.mkdirSync(path.dirname(stagingRoot), { recursive: true });
        fs.mkdirSync(stagingRoot);
        ownsStaging = true;
        await fs.promises.copyFile(sourcePath, stagedPath, fs.constants.COPYFILE_EXCL);
      };
      // After the copy, the filesystem accounts for the allocated bytes. The remaining
      // verification and same-volume publication require no second copy.
      if (capacityReservations) {
        const lease = importCopyLease(id);
        lease.acquire();
        try {
          await capacityReservations.withReservationForPath({
            ownerId: 'native-import:' + id, path: store, requiredBytes, purpose: 'native-package-import',
          }, copyIntoStaging);
        } finally {
          lease.release();
        }
      } else {
        await copyIntoStaging();
      }
      const stagedStat = fs.statSync(stagedPath);
      progress('verifyCopy');
      const stagedSha256 = await hashFile(stagedPath, bytes => progress('verifyCopy', bytes, stagedStat.size));
      progress('recheck');
      const sourceSha256AfterCopy = await hashFile(sourcePath, bytes => progress('recheck', bytes, sourceStat.size));
      if (stagedStat.size !== sourceStat.size || stagedSha256 !== sourceSha256 || sourceSha256AfterCopy !== sourceSha256)
        throw failure('De PS5 packagebron wijzigde tijdens het kopiëren; de import wordt niet gepubliceerd.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT', {
          expectedSize: sourceStat.size, actualSize: stagedStat.size, sourceSha256, stagedSha256, sourceSha256AfterCopy,
        });

      stagedInspection = await inspector.inspectPackage({ sourcePath: stagedPath, componentType: 'base' });
      if (stagedInspection?.ok !== true || stagedInspection.type !== 'FullDebug' || String(stagedInspection.contentId || '').trim().toUpperCase() !== contentId)
        throw failure('De gestagede PS5 package verloor zijn geverifieerde content-identiteit.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT', { semanticInspection: stagedInspection });

      const stagedUpstream = await inspector.validatePackage({ sourcePath: stagedPath, componentType: 'base', titleId, contentId });
      if (stagedUpstream?.accepted !== true)
        throw failure('De gestagede PS5 package faalde de upstream hercontrole.', 'PS5_FPKG_VALIDATION_FAILED', { upstreamValidation: stagedUpstream });
      const stagedCandidate = validatePs5FpkgCandidate(stagedPath, { expectedContentId: contentId, upstreamValidation: stagedUpstream });

      const finalDir = path.join(outputRoot, titleId, 'imports', sourceSha256.slice(0, 16));
      finalPath = path.join(finalDir, safeFilename);
      fs.mkdirSync(finalDir, { recursive: true });
      if (fs.existsSync(finalPath)) {
        const existingStat = fs.statSync(finalPath);
        const existingSha256 = await hashFile(finalPath);
        if (!existingStat.isFile() || existingStat.size !== sourceStat.size || existingSha256 !== sourceSha256)
          throw failure('Een bestaande PS5 importlocatie bevat andere bytes; Chimera overschrijft die niet.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT', { finalPath });
        fs.rmSync(stagedPath, { force: true });
      } else {
        fs.renameSync(stagedPath, finalPath);
      }

      finalStat = fs.statSync(finalPath);
      finalSha256 = await hashFile(finalPath);
      if (finalStat.size !== sourceStat.size || finalSha256 !== sourceSha256)
        throw failure('De gepubliceerde PS5 package wijkt af van de geverifieerde importbron.', 'PS5_FPKG_ARTIFACT_HASH_DRIFT', { finalPath });

      const finalUpstream = await inspector.validatePackage({ sourcePath: finalPath, componentType: 'base', titleId, contentId });
      if (finalUpstream?.accepted !== true)
        throw failure('De gepubliceerde PS5 package faalde de finale upstream hercontrole.', 'PS5_FPKG_VALIDATION_FAILED', { upstreamValidation: finalUpstream });
      finalCandidate = validatePs5FpkgCandidate(finalPath, { expectedContentId: contentId, upstreamValidation: finalUpstream });
      }
      const container = inspectPs5ContainerFile(finalPath);
      const createdAt = now();
      const manifest = {
        schemaVersion: 3,
        kind: IMPORT_SCHEMA,
        createdAt,
        title: { platform: 'ps5', titleId, name: String(input.title || titleId).trim() || titleId },
        packageFormat: { family: 'ps5-fpkg', extension: '.pkg', container: 'FIH', magic: '7f464948', debug: true, licenseFree: 'unknown', retail: false },
        inspector: {
          product: probe.product,
          version: probe.version,
          revision: probe.revision,
          bridgeAbi: probe.abi,
          pinned: probe.pinned === true,
          clean: probe.clean === true,
          patched: probe.patched === true,
          patch: probe.patch || null,
          patchSha256: probe.patchSha256 || null,
        },
        source: {
          kind: 'user-imported-finalized-fih',
          originalFilename: path.basename(sourcePath),
          sha256: sourceSha256,
          size: sourceStat.size,
        },
        evidence: {
          semanticInspection: stagedInspection,
          structuralValidation: finalCandidate.structuralValidation,
          consoleCryptographicAcceptance: finalCandidate.consoleCryptographicAcceptance,
          consoleInstall: { status: 'unproven' },
          consoleLaunch: { status: 'unproven' },
        },
        components: [{
          id: 'base',
          type: 'base',
          titleId,
          version: String(hostInspection.validation?.metadata?.version || input.version || ''),
          contentId,
          size: finalStat.size,
          sha256: finalSha256,
          absolutePath: finalPath,
          originalRelativePath: path.basename(sourcePath),
          normalizedRelativePath: `base/${safeFilename}`,
          required: true,
          order: 1,
          adapterHint: 'ps5-fpkg-finalized-fih',
          container,
          structuralValidation: finalCandidate.structuralValidation,
          source: { kind: 'user-imported-finalized-fih', sha256: sourceSha256, size: sourceStat.size },
          provenance: [{ source: 'user-import', observedAt: createdAt, inspector: probe.abi }],
        }],
        dependencies: [],
        recipe: { installOrder: [{ componentId: 'base', order: 1 }] },
        launchVerified: false,
        productionRestorable: false,
      };

      const job = {
        schema: IMPORT_SCHEMA,
        operation: 'import',
        id,
        status: 'registration_pending',
        phase: 'registration_pending',
        phaseStartedAt: createdAt,
        createdAt,
        startedAt: createdAt,
        completedAt: null,
        error: null,
        errorDetails: null,
        titleId,
        title: manifest.title.name,
        version: '',
        contentId,
        sourcePath,
        ...(inPlace ? { importInPlace: true, importRoot: path.dirname(finalPath) } : {}),
        components: [],
        blockers: [],
        componentProgress: [],
        manifest,
        outputPath: finalPath,
        sha256: finalSha256,
        container,
        registration: null,
        launchVerified: false,
        productionRestorable: false,
      };
      progress('register');
      jobs.push(job);
      return registerBuiltJob(job);
    } finally {
      if (ownsStaging) fs.rmSync(stagingRoot, { recursive: true, force: true });
    }
  }

  async function create(input = {}, sourceSelection = null, pending = null, reportProgress, assertActive = () => {}) {
    const requested = Array.isArray(input.sources) ? input.sources : [{ sourcePath: input.sourcePath, componentType: input.componentType || 'base' }];
    if (!requested.length || requested.length > 65) throw failure('Een PS5 packagejob vereist 1 tot 65 componentbronnen.', 'PS5_PACKAGE_COMPONENT_COUNT');
    const components = [];
    for (const source of requested) components.push(await inspectBackup({ ...source, expectedTitleId: input.expectedTitleId }, pending ? progress => { reportProgress?.(progress); pending.analysisProgress = { ...progress, observedAt: now() }; } : undefined));
    if (components.filter(item => item.componentType === 'base').length !== 1) throw failure('Eén exacte basecomponent is vereist voor een PS5 packageset.', 'PS5_PACKAGE_BASE_REQUIRED');
    const base = components.find(item => item.componentType === 'base');
    const titleId = base.titleId || String(input.expectedTitleId || '').toUpperCase() || null;
    if (titleId && components.some(item => item.titleId && item.titleId !== titleId)) throw failure('Alle PS5 packagecomponenten moeten bij dezelfde titel horen.', 'PS5_FPKG_TITLE_MISMATCH');
    const contentIds = components.map(item => item.contentId).filter(Boolean);
    if (new Set(contentIds).size !== contentIds.length) throw failure('PS5 packagecomponenten moeten unieke content-ID’s hebben.', 'PS5_PACKAGE_CONTENT_DUPLICATE');
    components.sort((a, b) => (a.componentType === 'base' ? 1 : 3) - (b.componentType === 'base' ? 1 : 3) || String(a.contentId || '').localeCompare(String(b.contentId || '')));
    const blocked = components.some(item => item.ready !== true);
    const id = pending?.id || safeId(idFactory()); const createdAt = pending?.createdAt || now();
    const job = { schema: SCHEMA, id, status: blocked ? 'package_blocked' : 'package_ready', phase: blocked ? 'analysis_blocked' : 'analysis_ready', phaseStartedAt: createdAt, createdAt, startedAt: null, completedAt: null, error: null, errorDetails: null, titleId, title: base.title, version: base.version, contentId: base.contentId, sourcePath: base.sourcePath, components, blockers: components.flatMap(item => item.issues || []), componentProgress: [], outputPath: null, sha256: null, container: null, registration: null, launchVerified: false, productionRestorable: false };
    if (sourceSelection) job.sourceSelection = clone(sourceSelection);
    if (input.backport) {
      if (input.backport.titleId !== titleId || input.backport.contentId !== base.contentId || input.backport.version !== base.version) throw failure(L('Backport identity changed during analysis.', 'Backportidentiteit wijzigde tijdens de controle.'), 'PS5_BACKPORT_MISMATCH');
      job.backport = { ...clone(input.backport), baseTreeSha256: base.sourceDigest };
    }
    assertActive();
    if (pending) Object.assign(pending, job); else jobs.push(job); persist(); return clone(job);
  }
  let analysisTail = Promise.resolve();
  const analysisControllers = new Map();
  // Field order from another tab must not schedule another full source hash.
  function analysisKey(input, sourceSelection) {
    const normalize = value => Array.isArray(value) ? value.map(normalize) : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])])) : value;
    return crypto.createHash('sha256').update(JSON.stringify(normalize({ input, sourceSelection: sourceSelection || null }))).digest('hex');
  }
  function snapshotJob(job) {
    const snapshot = clone(job);
    if (job.status === 'registration_pending') snapshot.registrationRunning = registrationsInFlight.has(job.id) || activeRuns.has(job.id) || executingRuns.has(job.id);
    if (job.status === 'analyzing') {
      const waiting = jobs.filter(item => item.status === 'analyzing' && item.phase === 'analysis_queued');
      snapshot.analysisQueue = { queued: job.phase === 'analysis_queued', position: Math.max(0, waiting.indexOf(job) + 1) };
    }
    return snapshot;
  }
  function scheduleAnalysis(input, sourceSelection, prepareSource) {
    const requestKey = analysisKey(input, sourceSelection);
    const existing = jobs.find(job => job.status === 'analyzing' && job.analysisRequestKey === requestKey);
    if (existing) return snapshotJob(existing);
    const job = { schema: SCHEMA, id: safeId(idFactory()), status: 'analyzing', phase: 'analysis_queued', createdAt: now(), titleId: input.expectedTitleId, sourcePath: input.sourcePath, sourceSelection: clone(sourceSelection), analysisRequestKey: requestKey, components: [], blockers: [], componentProgress: [] };
    executionLease.acquire();
    try { jobs.push(job); persist(); } catch(error) { executionLease.release(); throw error; }
    const controller = new AbortController(); analysisControllers.set(job.id, controller);
    let lastProgressSave = 0;
    const progress = value => {
      controller.signal.throwIfAborted();
      const phase = value.phase || 'source_analysis', phaseChanged = phase !== job.phase, observedAt = now();
      job.phase = phase; job.analysisProgress = { ...value, observedAt };
      // Keep a useful restart checkpoint without rewriting the state for every file.
      if (phaseChanged || observedAt - lastProgressSave >= 5000) { persist(); lastProgressSave = observedAt; }
    };
    analysisTail = analysisTail.then(async () => {
      controller.signal.throwIfAborted();
      job.phase = 'source_analysis'; job.analysisStartedAt = now(); persist();
      const prepared = prepareSource ? await prepareSource(progress, controller.signal) : input;
      controller.signal.throwIfAborted(); job.sourcePath = prepared.sourcePath; job.phase = 'source_analysis'; persist();
      const result = await create(prepared, sourceSelection, job, progress, () => controller.signal.throwIfAborted());
      continueWhenReady(job); return result;
    }).catch(error => {
      job.status = 'package_blocked'; job.phase = controller.signal.aborted ? 'analysis_cancelled' : 'analysis_failed';
      job.error = String(error.message || error); job.errorDetails = errorDetails(error); persist();
    }).finally(() => { analysisControllers.delete(job.id); executionLease.release(); });
    return snapshotJob(job);
  }
  function cancelAnalysis(id) {
    const job = find(id), controller = analysisControllers.get(id);
    if (job.status !== 'analyzing' || !controller) throw failure(L('Source analysis is not active.', 'Broncontrole is niet actief.'), 'PS5_ANALYSIS_NOT_ACTIVE');
    controller.abort(failure(L('Source analysis cancelled. Original files are retained.', 'Broncontrole geannuleerd. Originele bestanden blijven bewaard.'), 'PS5_ANALYSIS_CANCELLED'));
    job.status = 'package_blocked'; job.phase = 'analysis_cancelled'; job.error = controller.signal.reason.message; job.completedAt = now(); persist(); return clone(job);
  }
  function cancellationBoundary(job){if(job.cancellation?.requestedAt)throw failure(L('Package build cancelled at a verified safe boundary. Original sources and verified checkpoints are retained.','Pakketbouw geannuleerd op een geverifieerd veilig punt. Originele bronnen en geverifieerde checkpoints blijven bewaard.'),'PS5_PACKAGE_BUILD_CANCELLED');}
  function cancelJob(id){
    const job=find(id);if(job.status==='analyzing')return cancelAnalysis(id);
    if(!['package_ready','queued','source_validating','building','package_validating'].includes(job.status))throw failure(L('This job cannot be cancelled at its current stage.','Deze taak kan in de huidige fase niet worden geannuleerd.'),'PS5_PACKAGE_CANCEL_STATE');
    job.cancellation||={requestedAt:now(),state:'requested',boundary:'awaiting_verified_checkpoint'};
    if(!executingRuns.has(job.id)&&['package_ready','queued'].includes(job.status)){job.status='cancelled';job.phase='cancelled';job.completedAt=now();job.cancellation.state='completed';job.cancellation.boundary='before_provider_dispatch';}
    persist();return snapshotJob(job);
  }

  // Both the immediate command and the background queue share this guard. A
  // second caller follows the original operation instead of building it twice.
  async function run(id) {
    const job = find(id);
    if (executingRuns.has(job.id)) return executingRuns.get(job.id);
    executionLease.acquire();
    const promise = executeRun(job.id).finally(() => {executingRuns.delete(job.id);executionLease.release();});
    executingRuns.set(job.id, promise);
    return promise;
  }
  async function executeRun(id) {
    const job = find(id);
    if(job.recovery?.state==='review_required')throw failure(L('Review and explicitly resume this recovered job before executing it.','Controleer en hervat deze herstelde taak expliciet voordat je deze uitvoert.'),'PS5_PACKAGE_RECOVERY_REVIEW');
    if (job.status === 'artifact_registered' || job.status==='cancelled') return clone(job);
    if (job.status === 'registration_pending') return registerBuiltJob(job);
    if (job.status === 'package_blocked') throw failure('De preservationbackup is veilig maar niet gereed voor fPKG-conversie.', 'PS5_FPKG_SOURCE_NOT_READY', { blockers: job.blockers });
    if (!['package_ready', 'queued', 'interrupted'].includes(job.status)) throw failure(`PS5 packagejob kan niet starten vanuit ${job.status}.`, 'PS5_PACKAGE_JOB_STATE');
    try {
    cancellationBoundary(job);
    const probe = await provider.probe();
    cancellationBoundary(job);
    if (!probe.available || probe.capabilities?.backupToDebugFpkg !== true || ((job.components || []).some(component => component.componentType === 'dlc') && probe.capabilities?.dataDlcToDebugFpkg !== true) || probe.capabilities?.updateToDebugFpkg !== false || probe.capabilities?.packageValidation !== true || probe.capabilities?.licenseFreeBuild !== true || probe.capabilities?.finalizedFihOutput !== true) throw failure('De geconfigureerde schone PS5 fPKG-builder is niet beschikbaar.', 'PS5_FPKG_BUILDER_VERSION_MISMATCH', probe);
    const jobRoot = path.join(outputRoot, job.titleId, job.id);
    const recordedSizes = (job.components || []).map(component => component.size);
    if (capacityReservations?.assertCapacityForPath && recordedSizes.length && recordedSizes.every(size => Number.isSafeInteger(size) && size > 0)) {
      const requiredBytes = requiredWorkspaceBytes(recordedSizes.reduce((total, size) => total + size, 0));
      capacityReservations.assertCapacityForPath({ ownerId: 'native-build:' + job.id, path: jobRoot, requiredBytes });
    }
    job.status = 'source_validating'; job.phase = 'source_validation'; job.phaseStartedAt = now(); job.startedAt ||= now(); job.error = null; job.errorDetails = null; persist();
      const previous = job.components || [{ sourcePath: job.sourcePath, componentType: 'base', contentId: job.contentId }]; const refreshed = [];
      for (const component of previous) {
        const sourcePath = contained(component.sourcePath, allowedRoots());
        const current = await readiness.assertUnchanged(component);
        const enriched = summarizeBackup(sourcePath, component.componentType || 'base', current);
        if (current.sourcePath !== sourcePath || enriched.ready !== true || enriched.titleId !== job.titleId || (component.contentId && enriched.contentId !== component.contentId) || (component.sourceDigest && enriched.sourceDigest !== component.sourceDigest)) throw failure('De PS5-componentinhoud, readiness of identiteit wijzigde na het aanmaken van de buildjob.', 'PS5_FPKG_SOURCE_CHANGED', { expectedContentId: component.contentId, actualContentId: enriched.contentId, expectedDigest: component.sourceDigest, actualDigest: enriched.sourceDigest });
        refreshed.push(enriched);
      }
      job.components = refreshed;
      const maxSourceBytes = Number(probe.capabilities?.maxSourceBytes);
      if (Number.isSafeInteger(maxSourceBytes) && maxSourceBytes > 0) {
        const oversized = refreshed.find(component => component.size > maxSourceBytes);
        if (oversized) throw failure('Deze PS5-bron overschrijdt de aantoonbare limiet van de huidige native builder.', 'PS5_BUILDER_SOURCE_LIMIT', { contentId: oversized.contentId, sourceBytes: oversized.size, maxSourceBytes });
      }
      const sourceBytes=refreshed.reduce((n,item)=>n+Number(item.size),0);
      const buildArtifacts=async lease=>{if(lease){job.capacityReservationId=lease.id;job.capacityProducerExecutable=probe.executablePath||null;persist();}
      fs.mkdirSync(jobRoot, { recursive: true });
      const builtComponents = [];
      const previousProgress = new Map((job.componentProgress || []).map(item => [item.componentId, item]));
      job.componentProgress = [...previousProgress.values()];
      const saveProgress = progress => {const index=job.componentProgress.findIndex(item=>item.componentId===progress.componentId);if(index<0)job.componentProgress.push(progress);else job.componentProgress[index]=progress;};
      job.status = 'building'; job.phase = 'component_build'; job.phaseStartedAt = now(); persist();
      for (let index = 0; index < job.components.length; index++) {
        const source = job.components[index]; const type = source.componentType; const componentId = type === 'base' ? 'base' : `dlc-${safeId(source.contentId.slice(-16).toLowerCase())}`;
        let outputPath = path.join(jobRoot, componentOutputName({ titleId: job.titleId, componentId, version: source.version, backport: job.backport }));
        const checkpoint = previousProgress.get(componentId);
        if (checkpoint?.status === 'verified' && checkpoint.manifestComponent) {
          assertSourceBinding(checkpoint.manifestComponent, source, job);
          try {
            await verifyManifestArtifacts({ components: [checkpoint.manifestComponent] });
            saveProgress(checkpoint); builtComponents.push(checkpoint.manifestComponent); persist(); cancellationBoundary(job); continue;
          } catch (error) { if(error.code==='PS5_PACKAGE_BUILD_CANCELLED')throw error; /* A corrupt checkpoint is rebuilt from its immutable source digest. */ }
        }
        // An interrupted provider may have finalized a file before its report failed.
        // Preserve that unverified artifact; never overwrite it during an explicit resume.
        const componentRoot = fs.existsSync(outputPath) ? fs.mkdtempSync(path.join(jobRoot, 'attempt-')) : jobRoot;
        outputPath = path.join(componentRoot, path.basename(outputPath));
        const progress = { componentId, type, status: 'building', phase: 'provider_build', startedAt: now(), updatedAt: now(), outputPath: null, sha256: null }; saveProgress(progress); persist();
        cancellationBoundary(job);
        if(lease)lease.assertCurrent({requiredBytes:requiredWorkspaceBytes(job.components.slice(index).reduce((n,item)=>n+Number(item.size),0))});
        // 2026-11-11 owner: a build sat at 0% for an hour. The builder reports nothing while it works, so
        // Chimera measures what it writes: the staged copy of the source and the growing .pkg.
        const sampler = sampleBuildProgress({ workPath: path.join(componentRoot, `work-${componentId}`), outputPath, total: Number(source.size) || 0,
          // The screen reads jobs from memory; the job file (read, copied and rewritten whole on every
          // save) only needs the figure now and then, so a long build does not rewrite it every 10 s.
          onSample: bytes => { progress.bytes = bytes; progress.total = Number(source.size) || 0; progress.updatedAt = now(); if (now() - (progress.persistedAt || 0) >= PROGRESS_PERSIST_MS) { progress.persistedAt = now(); persist(); } } });
        let build;
        try { build = await provider.build({ sourcePath: source.sourcePath, sourceSize: source.size, expectedSourceTreeSha256: source.sourceDigest, expectedTreeDigestAlgorithm: source.sourceDigestAlgorithm, outputPath, workPath: path.join(componentRoot, `work-${componentId}`), titleId: job.titleId, contentId: source.contentId, componentType: type, title: source.title, version: source.version, ...(type === 'base' && job.backport ? { backport: job.backport } : {}) }); } finally { sampler.stop(); }
        const preparation = build?.report?.sourcePreparation;
        if (!preparation || source.sourceDigestAlgorithm !== 'sha256-tree-v1' || preparation.sourceTreeSha256 !== source.sourceDigest || preparation.treeDigestAlgorithm !== source.sourceDigestAlgorithm || !/^[a-f0-9]{64}$/.test(preparation.stagedTreeSha256 || ''))
          throw failure(L('The builder did not prove that it used the approved source. No package was registered.', 'De bouwer bewees niet dat de gecontroleerde bron gebruikt werd. Er werd geen pakket geregistreerd.'), 'PS5_FPKG_SOURCE_BINDING_UNPROVEN');
        if (type === 'base' && job.backport && build?.report?.sourcePreparation?.backport?.manifestSha256 !== job.backport.digest) throw failure(L('The builder did not prove that the selected backport was applied.', 'De bouwer bewees niet dat de geselecteerde backport is toegepast.'), 'PS5_BACKPORT_NOT_APPLIED');
        progress.status = 'verifying'; progress.phase = 'structural_validation'; progress.updatedAt = now(); job.status = 'package_validating'; job.phase = 'artifact_verification'; job.phaseStartedAt = now(); persist();
        if (typeof provider.validatePackage !== 'function') throw failure('De builderprovider exposeert geen upstream packagevalidator.', 'PS5_FPKG_VALIDATION_FAILED');
        const upstreamValidation = await provider.validatePackage({ sourcePath: outputPath, componentType: type, titleId: job.titleId, contentId: source.contentId });
        if (upstreamValidation.playgoValidation?.status === 'failed') throw failure('Package PlayGo mapping failed.', 'PS5_PLAYGO_INVALID');
        const candidate = validatePs5FpkgCandidate(outputPath, { expectedContentId: source.contentId, upstreamValidation });
        const container = inspectPs5ContainerFile(outputPath);
        if (!candidate.accepted) throw failure('Builderuitvoer faalde de structurele PS5 FIH-validatie.', 'PS5_FPKG_VALIDATION_FAILED', { componentId, candidate });
        const sha256 = await hashFile(outputPath);
        const manifestComponent = { id: componentId, type, titleId: job.titleId, version: source.version, contentId: source.contentId, size: candidate.size, sha256, absolutePath: outputPath, originalRelativePath: path.basename(outputPath), normalizedRelativePath: `${type}/${path.basename(outputPath)}`, required: type === 'base', order: type === 'base' ? 1 : 3, adapterHint: 'ps5-fpkg-finalized-fih', sourcePreparation: { ...clone(preparation), artifactSha256: sha256 }, container, playgoValidation: upstreamValidation.playgoValidation || { status: 'unavailable', reason: 'bridge-evidence-missing' }, structuralValidation: candidate.structuralValidation, source: { kind: 'verified-prepared-application-backup', treeDigestAlgorithm: source.sourceDigestAlgorithm, treeSha256: source.sourceDigest, fileCount: source.fileCount, size: source.size, readiness: source }, provenance: [{ source: (build?.provider || probe).abi, observedAt: now(), provider: build?.provider || probe, inputDigest: source.sourceDigest, inputDigestAlgorithm: source.sourceDigestAlgorithm }] };
        Object.assign(progress, { status: 'verified', phase: 'verified', updatedAt: now(), outputPath, sha256, manifestComponent });
        if (type === 'base' && job.backport) manifestComponent.provenance.push({ source: 'local-backport-overlay', observedAt: now(), manifestSha256: job.backport.digest, baseTreeSha256: job.backport.baseTreeSha256, firmwareDeclaration: clone(build.report.sourcePreparation.backport.firmwareDeclaration || null), files: job.backport.files.map(({ relativePath, originalSha256, replacementSha256 }) => ({ relativePath, originalSha256, replacementSha256 })) });
        builtComponents.push(manifestComponent);
        job.status = 'building'; persist(); cancellationBoundary(job);
      }
      // A DLC depends on the base game of the same set; the package-set repository reads dependsOnComponentId.
      const baseComponentId = builtComponents.find(item => item.type === 'base')?.id;
      const dependencies = baseComponentId ? builtComponents.filter(item => item.type === 'dlc').map(item => ({ componentId: item.id, dependsOnComponentId: baseComponentId, kind: 'requires' })) : [];
      const manifest = {
        schemaVersion: 2,
        kind: SCHEMA,
        createdAt: now(),
        title: { platform: 'ps5', titleId: job.titleId, name: job.title },
        packageFormat: { family: 'ps5-fpkg', extension: '.pkg', container: 'FIH', magic: '7f464948', debug: true, licenseFree: true, retail: false },
        builder: { repository: probe.repository, product: probe.product, version: probe.version, revision: probe.revision,
          api: probe.product === 'ps5upload-fpkg' ? 'ps5upload-fpkg::build' : probe.capabilities?.backupBuildApi || 'ProsperoBackupConverter',
          ...(probe.product === 'ps5upload-fpkg' ? { imageMode: probe.capabilities.imageMode, pinned: probe.pinned, clean: probe.clean } : {}),
          bridgeAbi: probe.abi, patched: probe.patched === true, patch: probe.patch || null, patchSha256: probe.patchSha256 || null },
        source: { kind: 'verified-prepared-application-backup', treeDigestAlgorithm: job.components[0].sourceDigestAlgorithm, treeSha256: job.components[0].sourceDigest, fileCount: job.components[0].fileCount, size: job.components[0].size },
        evidence: { backupReadiness: job.components[0], structuralValidation: builtComponents[0].structuralValidation, staticLaunchReadiness: job.components[0].staticLaunchReadiness, consoleInstall: { status: 'unproven' }, consoleLaunch: { status: 'unproven' } },
        components: builtComponents,
        dependencies,
        recipe: { installOrder: builtComponents.map(item => ({ componentId: item.id, order: item.order })) },
        launchVerified: false,
        productionRestorable: false,
      };
      if(lease)lease.assertCurrent({requiredBytes:64*1024});
      atomicJson(path.join(jobRoot, 'manifest.json'), manifest);
      job.manifest = manifest; job.status = 'registration_pending'; job.phase = 'registration_pending'; job.completedAt = now(); persist();
      };
      if(capacityReservations)await capacityReservations.withReservationForPath({ownerId:'native-build:'+job.id,path:jobRoot,requiredBytes:requiredWorkspaceBytes(sourceBytes),purpose:'native-package-build',ownerEvidence:{executablePath:probe.executablePath},supersedeInterrupted:record=>proveInterruptedOwner(record,job.id)},buildArtifacts);
      else await buildArtifacts(null);
      return registerBuiltJob(job);
    } catch (error) {
      if (job.status === 'registration_pending' && job.manifest) throw error;
      job.status = error.code==='PS5_PACKAGE_BUILD_CANCELLED'?'cancelled':'failed'; job.phase = job.status; if(job.status==='cancelled')Object.assign(job.cancellation,{state:'completed',boundary:'verified_checkpoint',completedAt:now()}); job.error = String(error.message || error); job.errorDetails = errorDetails(error); job.completedAt = now();
      const active = job.componentProgress.find(item => item.status === 'building' || item.status === 'verifying');
      if (active) { active.status = 'failed'; active.error = job.error; active.errorDetails = clone(job.errorDetails); }
      persist(); throw error;
    }
  }
  async function expose({ filePath, sha256, size, origin, ttlMs = 30 * 60 * 1000 } = {}) {
    const resolved = contained(filePath, allowedRoots()); artifactAvailable(resolved); const stat = fs.statSync(resolved);
    const container = inspectPs5ContainerFile(resolved);
    if (container.format !== 'ps5-fih-debug-package' || !container.nativeInstallable || stat.size !== Number(size) || await digestOnce(resolved, hashFile) !== String(sha256 || '').toLowerCase()) throw failure('PS5 packagehandoff wijkt af van de geregistreerde FIH-container, hash of grootte.', 'PS5_PACKAGE_HANDOFF_HASH');
    artifactAvailable(resolved);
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
  async function download(input = {}) {
    if (Object.keys(input).some(key => !['id', 'componentId'].includes(key))) throw failure(L('Select a built package, not a file path.', 'Selecteer een gebouwd pakket, geen bestandspad.'), 'PS5_PACKAGE_DOWNLOAD_INPUT');
    const job = find(input.id);
    if (job.registration?.packageSetId && !packageSetActive(job.registration.packageSetId)) throw failure(L('This internal package was retired. Select the package in the game folder or undo cleanup.', 'Dit interne pakket is opgeruimd. Kies het pakket in de gamemap of maak het opruimen ongedaan.'), 'PS5_PACKAGE_RETIRED');
    const component = job.manifest?.components?.find(item => item.id === (input.componentId || 'base'));
    if (job.status !== 'artifact_registered' || !component) throw failure(L('This package has not been built and verified yet.', 'Dit pakket is nog niet gebouwd en gecontroleerd.'), 'PS5_PACKAGE_DOWNLOAD_NOT_READY');
    const published = job.registration?.publishedArtifacts?.find(item => item.id === component.id);
    if (published && (published.sha256 !== component.sha256 || published.size !== component.size)) throw failure(L('Published package evidence changed.', 'Het bewijs voor het opgeslagen pakket wijzigde.'), 'PS5_PACKAGE_HANDOFF_HASH');
    const filePath = contained(published?.absolutePath || component.absolutePath, published ? allowedRoots() : [outputRoot]);
    const link = await expose({ filePath, sha256: component.sha256, size: component.size, origin: 'https://localhost' });
    return { downloadUrl: new URL(link.url).pathname, filename: path.basename(filePath), sha256: link.sha256, size: link.size };
  }
  // rewriteSettled: a job that ended (cancelled, failed, blocked) keeps a correct reference too
  // instead of refusing the move; a job that is still open always refuses (title folders, 2026-11-20).
  function relocatePublishedArtifacts(moves, direction = 'forward', { rewriteSettled = false } = {}) {
    const pairs = moves.map(move => direction === 'forward' ? [move.from, move.to, move.sha256, move.size] : [move.to, move.from, move.sha256, move.size]);
    const changed = [];
    for (const job of jobs) {
      const references = job.registration?.publishedArtifacts;
      if (!Array.isArray(references)) continue;
      const next = references.map(item => {
        // Two registrations can name one path for different bytes (a file replaced later); each
        // reference follows the move that carries its own hash and size.
        const pair = pairs.find(([from, , sha256, size]) => item.absolutePath === from && item.sha256 === sha256 && Number(item.size) === size) || pairs.find(([from]) => item.absolutePath === from);
        if (!pair) return item;
        const ended = rewriteSettled && ['cancelled', 'failed', 'package_blocked'].includes(job.status);
        if ((job.status !== 'artifact_registered' && !ended) || item.sha256 !== pair[2] || Number(item.size) !== pair[3]) throw failure(L('A published package reference is still in use or changed.', 'Een gepubliceerde pakketverwijzing is nog in gebruik of gewijzigd.'), 'PS5_PACKAGE_ORGANIZATION_IN_USE');
        return { ...item, absolutePath: pair[1] };
      });
      if (next.some((item, i) => item !== references[i])) changed.push({ job, previous: references, next });
    }
    for (const item of changed) item.job.registration.publishedArtifacts = item.next;
    try { if (changed.length) persist(); }
    catch (error) { for (const item of changed) item.job.registration.publishedArtifacts = item.previous; throw error; }
    return { updatedJobs: changed.length };
  }
  function resume(id) { const job = find(id); if (activeRuns.has(job.id) || executingRuns.has(job.id)) throw failure(L('This package job is still running. Follow its progress before resuming.', 'Deze pakketopdracht loopt nog. Volg de voortgang voordat je hervat.'), 'PS5_PACKAGE_JOB_ACTIVE'); if (!['interrupted', 'failed', 'registration_pending','cancelled'].includes(job.status)) throw failure('Alleen onderbroken, mislukte of niet-geregistreerde PS5 packagejobs kunnen hervatten.', 'PS5_PACKAGE_RESUME_STATE'); job.cancellation = null; if(job.recovery?.state==='review_required')job.recovery={...job.recovery,state:'reviewed',reviewedAt:now()}; Object.assign(job, { status: job.manifest ? 'registration_pending' : 'package_ready', phase: job.manifest ? 'registration_pending' : 'analysis_ready', error: null, errorDetails: null, completedAt: null }); persist(); return clone(job); }
  function start(id) {
    const job = find(id);
    if(job.recovery?.state==='review_required')throw failure(L('Review and explicitly resume this recovered job before executing it.','Controleer en hervat deze herstelde taak expliciet voordat je deze uitvoert.'),'PS5_PACKAGE_RECOVERY_REVIEW');
    if (activeRuns.has(job.id) || executingRuns.has(job.id)) return { ...clone(job), accepted: true, alreadyRunning: true };
    if (!['package_ready', 'queued', 'interrupted', 'registration_pending'].includes(job.status)) throw failure(`PS5 packagejob kan niet worden ingepland vanuit ${job.status}.`, 'PS5_PACKAGE_JOB_STATE');
    executionLease.acquire();
    try { if (job.status !== 'registration_pending') { job.status = 'queued'; job.phase = 'queued'; persist(); } } catch(error) {executionLease.release();throw error;}
    const promise = runTail.catch(() => {}).then(() => run(job.id)).finally(() => {activeRuns.delete(job.id);executionLease.release();});
    runTail = promise;
    activeRuns.set(job.id, promise); promise.catch(() => {});
    return { ...clone(job), accepted: true, alreadyRunning: false };
  }
  // A build that failed or was cancelled keeps its staged copy of the game for a resume. After a week
  // without one that staged copy (each `work-*` folder, also inside an `attempt-*` folder) is removed
  // in the background; a later resume stages it again. Built packages and checkpoints are kept: an
  // `attempt-*` folder itself is never removed here, so a resume does not have to build them again.
  function releaseAbandonedWorkspaces({ olderThanMs = 7 * 24 * 60 * 60 * 1000 } = {}) {
    let released = 0;
    const listDirectories = folder => { try { return fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory()); } catch (_) { return []; } };
    const release = (folder, entry) => {
      let target = path.join(folder, entry.name);
      try {
        if (!entry.name.startsWith('.removing-')) { const aside = path.join(folder, `.removing-${entry.name}-${now()}`); fs.renameSync(target, aside); target = aside; }
        fs.promises.rm(target, { recursive: true, force: true }).catch(() => {});
        released++;
      } catch (_) { /* tried again at the next run */ }
    };
    for (const job of jobs) {
      if (!['failed', 'cancelled'].includes(job.status) || activeRuns.has(job.id) || executingRuns.has(job.id)) continue;
      if (!(Number(job.completedAt) > 0) || now() - Number(job.completedAt) < olderThanMs) continue;
      const jobRoot = path.join(outputRoot, job.titleId, job.id);
      for (const entry of listDirectories(jobRoot)) {
        if (/^(?:work-|\.removing-work-)/.test(entry.name)) release(jobRoot, entry);
        else if (entry.name.startsWith('attempt-')) {
          const attempt = path.join(jobRoot, entry.name);
          for (const inner of listDirectories(attempt)) if (/^(?:work-|\.removing-work-)/.test(inner.name)) release(attempt, inner);
        }
      }
    }
    return { released };
  }

  const api = { releaseAbandonedWorkspaces, builderStatus: () => provider.probe(), vaultLocationStatus:input=>require('./vault-location-state').describeVaultLocation({activeRoot:outputRoot,configuredRoot:input?.configuredRoot||outputRoot,jobs}), reload, inspectCapacityOwner, proveInterruptedOwner, stateRecoveryPlan:()=>{assertIdleStore();return stateRecovery.plan();}, restoreJobState:input=>{assertIdleStore();const result=stateRecovery.restore(input);reload();return result;}, history, archiveJob, requestContinuation, setContinuationHandler, cancelJob, stateStatus:()=>({revision:stateIssue?null:revision,generation,owner:executionLease.status(),recoveryRequired:!!stateIssue,errorCode:stateIssue?.code||null}), create, scheduleAnalysis, cancelAnalysis, download, expose, get: id => snapshotJob(find(id)), importPackage, inspectBackup, inspectPackage: inspectPs5ContainerFile, list: () => jobs.map(snapshotJob), handoffReferences: () => [...handoffs.values()].map(({ filePath, expiresAt }) => ({ filePath, expiresAt })), resolvePackageHandoff, relocatePublishedArtifacts, resume, run, start };
  const recoveryMethods=new Set(['stateStatus','stateRecoveryPlan','restoreJobState','reload','setContinuationHandler']);
  for(const [name,method]of Object.entries(api)){if(recoveryMethods.has(name))continue;api[name]=(...args)=>{if(stateIssue)throw stateIssue;return method(...args);};}
  return Object.freeze(api);
}

module.exports = { sampleBuildProgress, IMPORT_SCHEMA, SCHEMA, componentOutputName, createPs5NativePackageService, inspectPs5ContainerFile };
