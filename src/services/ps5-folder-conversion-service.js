'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { L } = require('../core/localized-message');
const { DIRECTORY, MARKER, SCHEMA, isFolderOutput } = require('./ps5-folder-output');
const { requireWorkspaceCapacity } = require('./ps5-native-pkg-builder-provider');
const { publishAtomically: defaultAtomicPublisher } = require('./atomic-package-publication');
const { discoverApplication } = require('./ps5-folder-source-discovery');
const { createPs5ArchivePreparationService } = require('./ps5-archive-preparation-service');
const { createBackportManifest } = require('./ps5-backport-staging');
const { summarizeOverlaySdk, compareFirmware, sdkFirmware } = require('./ps5-executable-sdk');
const { hashFile: rememberedHashFile } = require('../hashing');
const { publishBackportCandidate } = require('../backpork-gen/output-publication');
const { BUILTIN_SDK_VERSION_PAIRS } = require('../backpork-gen/sdk-patcher');
// The SDK pair table, header offsets and fake-signing that backpork-gen ports were compared with this revision.
const BACKPORT_REFERENCE = { upstream: 'https://github.com/Nazky/Auto-Backpork', revision: 'dab6fad2ffb429289108203f680f1eb9fa990e50' };
// backpork-gen runs off the main thread, as on the Backports page.
function runBackpork(workerData) {
  const { Worker } = require('node:worker_threads');
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, '..', 'backpork-gen', 'processor-worker.js'), { workerData });
    worker.on('message', message => { if (message.type === 'done') resolve(message.result); else if (message.type === 'error') reject(new Error(message.message)); });
    worker.on('error', reject);
    worker.on('exit', code => { if (code) reject(new Error(`backpork-gen stopped (${code})`)); });
  });
}
const { createGameFolderOrganizer } = require('./ps5-game-folder-organizer');
const unavailable = new Set(['missing', 'stale', 'unavailable', 'disconnected', 'offline', 'not_mounted', 'absent']);
const damaged = new Set(['failed', 'corrupt', 'mismatch', 'invalid']);
const fail = (code, message) => Object.assign(new Error(message), { code });
async function copyPackage(source, target) {
  // On the same filesystem a hard link publishes a 50 GB package in an instant; like 'wx' it fails
  // when the target already exists, so it never replaces anything. The caller still verifies the hash.
  try { fs.linkSync(source, target); return; } catch (error) {
    if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'ENOSYS'].includes(error.code)) throw error;
  }
  // Otherwise copy without blocking the event loop. The exclusively owned destination is opened
  // before yielding, so a later directory replacement cannot redirect the writes.
  const handle = await fs.promises.open(target, 'wx', 0o600);
  try {
    for await (const chunk of fs.createReadStream(source, { highWaterMark: 1024 * 1024 })) {
      let offset = 0;
      while (offset < chunk.length) offset += (await handle.write(chunk, offset, chunk.length - offset)).bytesWritten;
    }
    await handle.sync();
  } finally { await handle.close(); }
}

// Waits for a folder check and starts the build only when the check says the package is ready.
// Any other outcome (blocked, failed, cancelled) or the deadline ends it without a build.
async function followAnalysis({ jobId, get, start, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = () => Date.now(), pollMs = 1000, timeoutMs = 6 * 60 * 60 * 1000 }) {
  const deadline = now() + timeoutMs;
  for (;;) {
    const job = get(jobId);
    if (job?.status === 'package_ready') return { started: true, status: job.status, result: await start(jobId) };
    if (job?.status !== 'analyzing') return { started: false, status: job?.status || 'missing' };
    if (now() >= deadline) return { started: false, status: job.status, reason: 'timeout' };
    await sleep(pollMs);
  }
}

function createPs5FolderConversionService({ logger = console, listTitles, allowedRoots, packages, archiveStateRoot, archivePreparation = createPs5ArchivePreparationService({ stateRoot: archiveStateRoot }), copyArtifact = copyPackage, capacityReservations = null, publishAtomically = defaultAtomicPublisher, targetFirmware = () => null, fakelibSource = () => null, backpork = runBackpork, keepTrophyFiles = null } = {}) {
  function check(input, extra = []) {
    if (!input || Object.keys(input).some(key => !['titleId', 'copyId', 'sourceKey', 'backportKey', ...extra].includes(key)) || !/^PPS[AB]\d{5}$/.test(String(input.titleId || '')) || input.backportKey && !/^[a-f0-9]{64}$/.test(input.backportKey))
      throw fail('PS5_FOLDER_INPUT', L('Select a registered PS5 game folder.', 'Selecteer een geregistreerde PS5-gamemap.'));
  }
  function consoleFirmware() {
    try { const target = targetFirmware(); return target?.usableForGates !== false && /^\d{1,2}\.\d{2}$/.test(String(target?.value || '')) ? target.value : null; }
    catch { return null; }
  }
  // What the base asks for against what the console runs; null when either side is unknown.
  function firmwareNeed(base) {
    const required = base.firmware?.minimumFirmware || null, current = consoleFirmware();
    return { required, console: current, needsBackport: required && current ? compareFirmware(required, current) > 0 : null };
  }
  // A backport is only recommended when the SDK stamps of all its executables are readable and at or
  // below the console firmware. Anything else is shown, but never selected for the owner.
  function backports(found, base, gameRoot) {
    const need = firmwareNeed(base);
    return (found.backports || []).filter(patch => patch.basePath ? patch.basePath === base.applicationPath : !patch.inheritsIdentity || (found.applications?.length ?? 1) === 1)
      .map(patch => patch.inheritsIdentity ? { ...patch, contentId: base.contentId, contentVersion: base.contentVersion } : patch)
      .filter(patch => base.contentVersion && patch.contentVersion === base.contentVersion && patch.contentId === base.contentId).map(patch => {
        const sdk = summarizeOverlaySdk(base.applicationPath, patch.applicationPath);
        const firmware = sdk.status === 'complete' ? sdk.firmware : null;
        const trust = !firmware || !need.console ? 'unproven' : compareFirmware(firmware, need.console) > 0 ? 'too-new' : 'fits';
        return {
          key: crypto.createHash('sha256').update(JSON.stringify([base.applicationPath, patch.applicationPath, patch.contentId, patch.contentVersion])).digest('hex'),
          label: path.relative(gameRoot, patch.applicationPath).split(path.sep).join('/'), version: patch.contentVersion,
          firmware, trust, recommended: trust === 'fits' && need.needsBackport === true,
          overlayPath: patch.applicationPath, basePath: base.applicationPath, gameRoot,
        };
      });
  }
  function choices(titleId, includeUnavailable = false) {
    const packet = listTitles({ search: titleId, limit: 200 });
    const title = (packet.items || packet).find(item => item.game_id === titleId);
    return (title?.localCopies || []).filter(copy => copy.copyType === 'folder' && copy.device?.scope !== 'console')
      .flatMap(copy => {
        const root = String(copy.volume?.mountPath || '');
        const relative = String(copy.relativePath || '');
        const label = `${copy.device?.displayName || path.basename(root)} · ${path.basename(relative)}`;
        const rejected = reason => includeUnavailable ? { copyId: String(copy.id), label, eligible: false, reason } : null;
        if ([copy.availabilityState, copy.volume?.availabilityState, copy.device?.availabilityState].includes('stale')) return rejected('stale');
        if ([copy.availabilityState, copy.volume?.availabilityState, copy.device?.availabilityState].some(state => unavailable.has(state))) return rejected('offline');
        if (damaged.has(copy.integrityState)) return rejected('damaged');
        if (!root || !relative || path.isAbsolute(relative)) return rejected('unavailable');
        const sourcePath = path.resolve(root, relative);
        try { const stat = fs.lstatSync(sourcePath); if (!stat.isDirectory() || stat.isSymbolicLink()) return rejected('unavailable'); } catch { return rejected('unavailable'); }
        const parent = path.dirname(sourcePath);
        const gameRoot = /^(?:app0|PPS[AB]\d{5}-app0)$/i.test(path.basename(sourcePath)) && parent !== path.resolve(root) ? parent : sourcePath;
        const within = path.relative(path.resolve(root), sourcePath);
        if (within === '..' || within.startsWith(`..${path.sep}`) || path.isAbsolute(within)) return rejected('unavailable');
        for (let ancestor = sourcePath; ancestor !== path.dirname(ancestor); ancestor = path.dirname(ancestor)) {
          if (isFolderOutput(path.dirname(ancestor), path.basename(ancestor))) return rejected('unavailable');
          if (ancestor === path.resolve(root)) break;
        }
        const permitted = allowedRoots().some(root => { try { const relative = path.relative(fs.realpathSync(root), fs.realpathSync(sourcePath)); return relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); } catch { return false; } });
        if (!permitted) return rejected('unavailable');
        const application = discoverApplication(sourcePath, titleId);
        // When the library entry is the app folder itself (…/PPSA01234-app0), backports live next to it
        // in the game folder; look there too.
        if (gameRoot !== sourcePath && application.applications?.length) {
          const siblings = discoverApplication(gameRoot, titleId);
          const known = new Set((application.backports || []).map(item => item.applicationPath));
          const soleSiblingSource = siblings.applications?.length === 1 ? siblings.applications[0].applicationPath : null;
          const adjacent = (siblings.backports || []).filter(item => !known.has(item.applicationPath)
            && (item.basePath || !item.inheritsIdentity || soleSiblingSource === sourcePath));
          application.backports = [...(application.backports || []), ...adjacent];
        }
        if (!application.applications?.length && application.reason === 'archive') {
          const identity = [titleId, copy.id, copy.volume?.id, copy.volume?.stableVolumeKey, copy.device?.id, copy.device?.stableFingerprint, sourcePath, copy.baseVersion];
          return archivePreparation.sources({ titleId, sourcePath, gameRoot, identity }).map(archiveChoice => ({ copyId: String(copy.id), sourceKey: archiveChoice.sourceKey,
            label: `${label} · ${archiveChoice.label}`, eligible: archiveChoice.eligible, reason: archiveChoice.reason, kind: 'archive',
            version: archiveChoice.version || String(copy.baseVersion || ''), size: Number(copy.sizeBytes || 0), sourcePath: archiveChoice.applicationPath || sourcePath, gameRoot,
            volumeId: copy.volume?.id, deviceId: copy.device?.id, archiveChoice,
            backports: archiveChoice.applicationPath ? backports({ backports: archiveChoice.backportOptions }, archiveChoice.application, gameRoot) : [] })).filter(choice => choice.eligible || includeUnavailable);
        }
        if (!application.applications?.length) return rejected(application.reason);
        return application.applications.map(variant => {
          // Preserve existing single-source keys, including pending analyses.
          const identity = [titleId, copy.id, copy.volume?.id, copy.volume?.stableVolumeKey, copy.device?.id, copy.device?.stableFingerprint, sourcePath, variant.applicationPath, copy.baseVersion];
          const detail = application.applications.length > 1 ? path.relative(sourcePath, variant.applicationPath).split(path.sep).join('/') || '.' : '';
          return { copyId: String(copy.id), sourceKey: crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex'),
            label: detail ? `${label} · ${detail}` : label, eligible: true,
            version: variant.version || String(copy.baseVersion || ''), size: Number(copy.sizeBytes || 0), sourcePath: variant.applicationPath, gameRoot, volumeId: copy.volume?.id, deviceId: copy.device?.id, firmware: firmwareNeed(variant), backports: backports(application, variant, gameRoot) };
        });
      }).filter(Boolean);
  }
  function sources(input) {
    check(input, ['includeUnavailable']);
    if (input.includeUnavailable !== undefined && typeof input.includeUnavailable !== 'boolean') throw fail('PS5_FOLDER_INPUT', L('Invalid source query.', 'Ongeldige bronvraag.'));
    const items = choices(input.titleId, input.includeUnavailable);
    const useful = items.some(item => item.eligible) ? items.filter(item => item.reason !== 'stale') : items;
    return [...new Map(useful.map(({ sourcePath, gameRoot, volumeId, deviceId, archiveChoice, backports: patches, ...choice }) => [choice.eligible ? choice.sourceKey : `${choice.label}:${choice.reason}`, { ...choice, ...(patches ? { backports: patches.map(({ key, label, version, firmware, trust, recommended }) => ({ key, label, version, firmware, trust, recommended })) } : {}) }])).values()];
  }
  function resolve(input) {
    const choice = choices(input.titleId).find(item => item.eligible && item.copyId === String(input.copyId) && item.sourceKey === input.sourceKey);
    if (!choice || choice.sourceKey !== input.sourceKey) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('The selected folder or storage device changed. Select it again.', 'De gekozen map of opslag is gewijzigd. Selecteer deze opnieuw.'));
    const backport = input.backportKey ? choice.backports?.find(item => item.key === input.backportKey) : null;
    if (input.backportKey && !backport) throw fail('PS5_BACKPORT_MISMATCH', L('Select an available backport for this exact version.', 'Selecteer een beschikbare backport voor deze exacte versie.'));
    let sourcePath;
    try {
      if (fs.lstatSync(choice.sourcePath).isSymbolicLink()) throw new Error('symlink');
      sourcePath = fs.realpathSync(choice.sourcePath);
      const roots = allowedRoots().flatMap(root => { try { return [fs.realpathSync(root)]; } catch { return []; } });
      if (!roots.some(root => { const rel = path.relative(root, sourcePath); return rel === '' || rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); })) throw new Error('outside roots');
      if (!fs.statSync(sourcePath).isDirectory()) throw new Error('not a folder');
    } catch (_) { throw fail('PS5_FOLDER_UNAVAILABLE', L('This game folder is unavailable or outside the configured storage.', 'Deze gamemap is niet beschikbaar of valt buiten de ingestelde opslag.')); }
    const gameRoot = fs.realpathSync(choice.gameRoot);
    const permitted = allowedRoots().some(root => { try { const relative = path.relative(fs.realpathSync(root), gameRoot); return relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); } catch { return false; } });
    if (!permitted || fs.lstatSync(choice.gameRoot).isSymbolicLink() || !fs.statSync(gameRoot).isDirectory()) throw fail('PS5_FOLDER_UNAVAILABLE', L('The game folder is unavailable or outside the configured storage.', 'De gamemap is niet beschikbaar of valt buiten de ingestelde opslag.'));
    return { ...choice, sourcePath, gameRoot, backport };
  }
  async function prepare(input) {
    check(input); const source = resolve(input);
    try { fs.accessSync(source.gameRoot, fs.constants.W_OK); }
    catch { throw fail('PS5_FOLDER_READ_ONLY', L('The game folder is read-only. Enable write access to its PS5 storage mount to save the package here.', 'De gamemap is alleen-lezen. Schakel schrijftoegang voor de PS5-opslagkoppeling in om het pakket hier te bewaren.')); }
    const request = { sourcePath: source.sourcePath, componentType: 'base', expectedTitleId: input.titleId };
    const prepareArchive = source.archiveChoice || source.backport ? async (progress, signal) => {
      const prepared = source.archiveChoice ? await archivePreparation.prepare(source.archiveChoice, progress, signal) : { applicationPath: source.sourcePath };
      if (resolve(input).sourcePath !== prepared.applicationPath) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('The prepared source changed. Check it again.', 'De voorbereide bron wijzigde. Controleer deze opnieuw.'));
      const backport = source.backport ? await createBackportManifest({ ...source.backport, titleId: input.titleId }, progress, signal) : null;
      return { ...request, sourcePath: prepared.applicationPath, ...(backport ? { backport } : {}) };
    } : undefined;
    const job = await (packages.scheduleAnalysis || packages.create)(request, { copyId: source.copyId, sourceKey: source.sourceKey, ...(input.backportKey ? { backportKey: input.backportKey } : {}) }, prepareArchive);
    if (!source.archiveChoice && resolve(input).sourcePath !== source.sourcePath) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('The source changed during analysis. Check it again.', 'De bron wijzigde tijdens de controle. Controleer deze opnieuw.'));
    return job;
  }
  function cancel(input) {
    check(input, ['jobId']); const job = packages.get(input.jobId);
    if (!job || job.titleId !== input.titleId || !job.sourceSelection?.copyId
      || input.copyId !== undefined && String(input.copyId) !== String(job.sourceSelection.copyId)
      || input.sourceKey !== undefined && input.sourceKey !== job.sourceSelection.sourceKey
      || input.backportKey !== undefined && input.backportKey !== job.sourceSelection.backportKey) throw fail('PS5_FOLDER_INPUT', L('Select this game’s active source check.', 'Selecteer de actieve broncontrole van deze game.'));
    return typeof packages.cancelJob==='function'?packages.cancelJob(job.id):packages.cancelAnalysis(job.id);
  }
  function start(input) {
    check(input, ['jobId']); const source = resolve(input); const job = packages.get(input.jobId);
    if (!job || job.titleId !== input.titleId || job.sourceSelection?.copyId !== source.copyId || job.sourceSelection?.sourceKey !== source.sourceKey || (job.sourceSelection?.backportKey || '') !== (input.backportKey || '') || path.resolve(job.sourcePath) !== path.resolve(source.sourcePath))
      throw fail('PS5_FOLDER_SOURCE_CHANGED', L('This build does not belong to the selected game folder.', 'Deze bouwopdracht hoort niet bij de gekozen gamemap.'));
    return packages.start(job.id);
  }
  async function stage(job, manifest, lease = null) {
    if(lease)lease.assertCurrent();
    const totalPackageBytes=manifest.components.reduce((n,c)=>n+Number(c.size),0);let remainingStageBytes=totalPackageBytes;
    const checkCopyBudget=()=>{if(lease){const {requiredWorkspaceBytes}=require('./workspace-capacity');lease.assertCurrent({requiredBytes:Math.max(requiredWorkspaceBytes(remainingStageBytes),totalPackageBytes+64*1024*1024)});}};
    const selection = { titleId: job.titleId, ...job.sourceSelection };
    const source = resolve(selection);
    if (path.resolve(job.sourcePath) !== source.sourcePath || !/^[a-zA-Z0-9_-]+$/.test(job.id)) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('The game folder changed before publishing.', 'De gamemap wijzigde vóór het opslaan.'));
    const root = path.join(source.gameRoot, DIRECTORY);
    // Only reclaim our empty, marked preparation directories. Unknown files stay.
    for (const name of fs.readdirSync(source.gameRoot)) {
      if (!name.startsWith('.chimera-output-') || !isFolderOutput(source.gameRoot, name)) continue;
      const prepared = path.join(source.gameRoot, name);
      if (fs.readdirSync(prepared).every(entry => entry === MARKER)) fs.rmSync(prepared, { recursive: true });
    }
    if (!fs.existsSync(root)) {
      const prepared = fs.mkdtempSync(path.join(source.gameRoot, '.chimera-output-'));
      try {
        fs.writeFileSync(path.join(prepared, MARKER), JSON.stringify({ schema: SCHEMA }), { flag: 'wx' });
        fs.renameSync(prepared, root);
      } finally { if (fs.existsSync(prepared)) fs.rmSync(prepared, { recursive: true }); }
    }
    if (!isFolderOutput(source.gameRoot, DIRECTORY) && job.manifest?.components?.length === manifest.components.length) {
      const identity = fs.lstatSync(root);
      if (identity.isDirectory() && !identity.isSymbolicLink() && fs.readdirSync(root).length === 0) {
        // A crash between removing the last marker and rmdir can leave an
        // empty outer directory. Only a durable job plus complete published
        // root hashes authorizes recreating its ownership receipt.
        let verified = true;
        for (const component of manifest.components) {
          const original = job.manifest.components.find(item => item.id === component.id);
          const file = path.join(source.gameRoot, path.basename(component.absolutePath));
          try {
            const stat = fs.lstatSync(file), digest = crypto.createHash('sha256');
            if (original?.sha256 !== component.sha256 || !stat.isFile() || stat.isSymbolicLink() || stat.size !== component.size) { verified = false; break; }
            for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
            if (digest.digest('hex') !== component.sha256) { verified = false; break; }
          } catch { verified = false; break; }
        }
        const current = fs.lstatSync(root);
        if (verified && current.dev === identity.dev && current.ino === identity.ino && !current.isSymbolicLink() && fs.readdirSync(root).length === 0)
          fs.writeFileSync(path.join(root, MARKER), JSON.stringify({ schema: SCHEMA }), { flag: 'wx' });
      }
    }
    if (!isFolderOutput(source.gameRoot, DIRECTORY)) throw fail('PS5_FOLDER_OUTPUT_EXISTS', L('The output folder already contains unrelated files. Rename it before building.', 'De uitvoermap bevat al andere bestanden. Hernoem deze voordat je bouwt.'));
    const rootIdentity = fs.lstatSync(root);
    const sameDirectory = (directory, identity) => {
      const actual = fs.lstatSync(directory);
      return !actual.isSymbolicLink() && actual.isDirectory() && actual.dev === identity.dev && actual.ino === identity.ino;
    };
    const assertOutput = () => {
      if (resolve(selection).sourcePath !== source.sourcePath || resolve(selection).gameRoot !== source.gameRoot || !isFolderOutput(source.gameRoot, DIRECTORY) || fs.realpathSync(root) !== root || !sameDirectory(root, rootIdentity))
        throw fail('PS5_FOLDER_SOURCE_CHANGED', L('The output storage changed. Check the folder again.', 'De uitvoeropslag wijzigde. Controleer de map opnieuw.'));
    };
    const target = path.join(root, job.id);
    const receiptName = '.chimera-job.json';
    const receipt = JSON.stringify({ schema: SCHEMA, jobId: job.id, sourceKey: selection.sourceKey });
    const result = JSON.parse(JSON.stringify(manifest));
    const hash = async filename => { const digest = crypto.createHash('sha256'); for await (const chunk of fs.createReadStream(filename)) digest.update(chunk); return digest.digest('hex'); };
    const verify = async (directory, identity = fs.lstatSync(directory)) => {
      assertOutput();
      if (!sameDirectory(directory, identity)) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('Output directory changed.', 'De uitvoermap is gewijzigd.'));
      const expected = new Set([...manifest.components.map(component => path.basename(component.absolutePath)), receiptName]);
      if (fs.readdirSync(directory).some(name => !expected.has(name))) throw fail('PS5_FOLDER_OUTPUT_HASH', L('Unexpected files in package output.', 'Onverwachte bestanden in de pakketuitvoer.'));
      for (const component of manifest.components) {
        const file = path.join(directory, path.basename(component.absolutePath));
        if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size !== component.size || await hash(file) !== component.sha256) throw fail('PS5_FOLDER_OUTPUT_HASH', L('The saved package failed verification.', 'Het opgeslagen pakket faalde de verificatie.'));
        assertOutput();
        if (!sameDirectory(directory, identity)) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('Output directory changed.', 'De uitvoermap is gewijzigd.'));
      }
    };
    if (!fs.existsSync(target)) {
      // A restarted registration may leave partial copies. Reclaim only this
      // exact job's marked workspace, with no links or unknown user files.
      for (const name of fs.readdirSync(root)) {
        if (!name.startsWith(`.pending-${job.id}-`)) continue;
        assertOutput(); const stale = path.join(root, name);
        if (fs.lstatSync(stale).isSymbolicLink()) continue;
        const marker = path.join(stale, receiptName);
        if (!fs.existsSync(marker) || fs.lstatSync(marker).isSymbolicLink() || fs.statSync(marker).size > 2048 || fs.readFileSync(marker, 'utf8') !== receipt) continue;
        const allowed = new Set([...manifest.components.map(component => path.basename(component.absolutePath)), receiptName]);
        if (fs.readdirSync(stale).some(entry => !allowed.has(entry) || !fs.lstatSync(path.join(stale, entry)).isFile() || fs.lstatSync(path.join(stale, entry)).isSymbolicLink())) continue;
        assertOutput(); fs.rmSync(stale, { recursive: true });
      }
      requireWorkspaceCapacity(root, manifest.components.reduce((total, item) => total + item.size, 0));
      const temporary = fs.mkdtempSync(path.join(root, `.pending-${job.id}-`));
      const temporaryIdentity = fs.lstatSync(temporary);
      fs.writeFileSync(path.join(temporary, receiptName), receipt, { flag: 'wx' });
      const assertTemporary = () => { assertOutput(); if (!sameDirectory(temporary, temporaryIdentity)) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('Temporary directory changed.', 'De tijdelijke map is gewijzigd.')); };
      try {
        for (const component of manifest.components) {
          assertTemporary();
          checkCopyBudget();await copyArtifact(component.absolutePath, path.join(temporary, path.basename(component.absolutePath)), fs.constants.COPYFILE_EXCL);remainingStageBytes-=Number(component.size);
          assertTemporary();
        }
        await verify(temporary, temporaryIdentity);
        assertTemporary();
        await fs.promises.rename(temporary, target);
      } finally {
        let owned = false;
        try {
          assertOutput();
          const allowed = new Set([...manifest.components.map(component => path.basename(component.absolutePath)), receiptName]);
          owned = fs.existsSync(temporary) && sameDirectory(temporary, temporaryIdentity)
            && fs.readdirSync(temporary).every(entry => allowed.has(entry) && fs.lstatSync(path.join(temporary, entry)).isFile() && !fs.lstatSync(path.join(temporary, entry)).isSymbolicLink());
        } catch { /* A changed mount must never be cleaned through a stale path. */ }
        if (owned) fs.rmSync(temporary, { recursive: true });
      }
    }
    const targetIdentity = fs.lstatSync(target);
    const assertTarget = () => { assertOutput(); if (!sameDirectory(target, targetIdentity)) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('Published directory changed.', 'De opgeslagen pakketmap is gewijzigd.')); };
    assertTarget();
    // Cleanup may have been interrupted after registration committed. Recreate
    // missing scratch files only inside this exact job's receipted directory;
    // an empty directory contains no user data and can receive a fresh receipt.
    if (fs.readdirSync(target).length === 0) fs.writeFileSync(path.join(target, receiptName), receipt, { flag: 'wx' });
    const repairReceipt = path.join(target, receiptName);
    if (fs.existsSync(repairReceipt) && !fs.lstatSync(repairReceipt).isSymbolicLink() && fs.statSync(repairReceipt).isFile()
      && fs.statSync(repairReceipt).size <= 2048 && fs.readFileSync(repairReceipt, 'utf8') === receipt) {
      const expected = new Set([receiptName, ...manifest.components.map(component => path.basename(component.absolutePath))]);
      remainingStageBytes=manifest.components.filter(component=>!fs.existsSync(path.join(target,path.basename(component.absolutePath)))).reduce((n,c)=>n+Number(c.size),0);
      if (fs.readdirSync(target).every(name => expected.has(name))) for (const component of manifest.components) {
        const file = path.join(target, path.basename(component.absolutePath));
        if (!fs.existsSync(file)) { assertTarget();checkCopyBudget();await copyArtifact(component.absolutePath, file);remainingStageBytes-=Number(component.size);assertTarget(); }
      }
    }
    await verify(target, targetIdentity);
    const assertCurrent = () => { assertOutput(); if (!sameDirectory(target, targetIdentity)) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('Published directory changed.', 'De opgeslagen pakketmap is gewijzigd.')); };
    assertCurrent();
    for (const component of result.components) component.absolutePath = path.join(target, path.basename(component.absolutePath));
    return { root, assertCurrent, storage: { volumeId: source.volumeId, deviceId: source.deviceId }, manifest: result, relativePath: `${DIRECTORY}/${job.id}` };
  }
  // The registered copy's game folder, without requiring it to still be a conversion source.
  function copyGameRoot(titleId, copyId) {
    const packet = listTitles({ search: titleId, limit: 200 });
    const title = (packet.items || packet).find(item => item.game_id === titleId);
    const copy = (title?.localCopies || []).find(item => String(item.id) === String(copyId) && item.copyType === 'folder' && item.device?.scope !== 'console');
    if (!copy || [copy.availabilityState, copy.volume?.availabilityState, copy.device?.availabilityState].some(state => unavailable.has(state))) return null;
    const mount = String(copy.volume?.mountPath || ''), relative = String(copy.relativePath || '');
    if (!mount || !relative || path.isAbsolute(relative)) return null;
    const sourcePath = path.resolve(mount, relative), within = path.relative(path.resolve(mount), sourcePath);
    if (within === '' || within === '..' || within.startsWith(`..${path.sep}`) || path.isAbsolute(within)) return null;
    const parent = path.dirname(sourcePath);
    const gameRoot = /^(?:app0|PPS[AB]\d{5}-app0)$/i.test(path.basename(sourcePath)) && parent !== path.resolve(mount) ? parent : sourcePath;
    try {
      const stat = fs.lstatSync(gameRoot);
      if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(gameRoot) !== gameRoot) return null;
      const permitted = allowedRoots().some(root => { try { const rel = path.relative(fs.realpathSync(root), gameRoot); return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); } catch { return false; } });
      return permitted ? { gameRoot, volumeId: copy.volume?.id, deviceId: copy.device?.id } : null;
    } catch { return null; }
  }
  // 2026-11-11 live: TMNT was built and saved in its game folder, then the server restarted before
  // registration. The folder now holds that package, so it is no longer a conversion source and
  // the retry could never resolve it again. A package already in the job's own game folder whose
  // bytes match the build manifest exactly is registered as it is; nothing is copied or overwritten.
  async function verifiedRootPublication(job, manifest) {
    const location = copyGameRoot(job.titleId, job.sourceSelection?.copyId);
    if (!location || !manifest?.components?.length) return null;
    const root = location.gameRoot, rel = path.relative(root, path.resolve(String(job.sourcePath || '')));
    if (!job.sourcePath || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    const identity = fs.lstatSync(root);
    const assertCurrent = () => { const stat = fs.lstatSync(root); if (stat.isSymbolicLink() || stat.dev !== identity.dev || stat.ino !== identity.ino || fs.realpathSync(root) !== root) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('The game folder changed before publishing.', 'De gamemap wijzigde vóór het opslaan.')); };
    const existing = JSON.parse(JSON.stringify(manifest));
    for (const component of existing.components) {
      const target = path.join(root, path.basename(component.absolutePath));
      let stat; try { stat = fs.lstatSync(target); } catch { return null; }
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== Number(component.size)) return null;
      const digest = crypto.createHash('sha256'); for await (const chunk of fs.createReadStream(target)) digest.update(chunk);
      if (digest.digest('hex') !== component.sha256) return null;
      assertCurrent(); component.absolutePath = target;
    }
    assertCurrent();
    return { root, assertCurrent, storage: { volumeId: location.volumeId, deviceId: location.deviceId }, manifest: existing, relativePath: existing.components.map(c => path.basename(c.absolutePath)).join(', ') };
  }
  async function publish(job, manifest) {
    try { resolve({ titleId: job.titleId, ...job.sourceSelection }); }
    catch (error) {
      if (!['PS5_FOLDER_SOURCE_CHANGED', 'PS5_FOLDER_UNAVAILABLE'].includes(error.code)) throw error;
      const existing = await verifiedRootPublication(job, manifest);
      if (existing) return existing;
      throw error;
    }
    return publishResolved(job, manifest);
  }
  async function publishResolved(job,manifest){
    if(!capacityReservations)return publishUnreserved(job,manifest);
    const selection={titleId:job.titleId,...job.sourceSelection},source=resolve(selection),root=source.gameRoot,identity=fs.lstatSync(root);
    if(path.resolve(job.sourcePath)!==source.sourcePath)throw fail('PS5_FOLDER_SOURCE_CHANGED',L('The game folder changed before publishing.','De gamemap wijzigde vóór het opslaan.'));
    const assertCurrent=()=>{const current=resolve(selection),stat=fs.lstatSync(root);if(current.gameRoot!==root||current.sourcePath!==source.sourcePath||stat.isSymbolicLink()||stat.dev!==identity.dev||stat.ino!==identity.ino||fs.realpathSync(root)!==root)throw fail('PS5_FOLDER_SOURCE_CHANGED',L('The game folder changed before publishing.','De gamemap wijzigde vóór het opslaan.'));};
    // A completed root publication needs verification, not another full staging copy.
    const existing=JSON.parse(JSON.stringify(manifest));let complete=true;
    for(const component of existing.components){const target=path.join(root,path.basename(component.absolutePath));try{const stat=fs.lstatSync(target);if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==component.size){complete=false;break;}const digest=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(target))digest.update(chunk);if(digest.digest('hex')!==component.sha256){complete=false;break;}assertCurrent();component.absolutePath=target;}catch(error){if(error.code==='ENOENT'){complete=false;break;}throw error;}}
    if(complete){assertCurrent();return {root,assertCurrent,storage:{volumeId:source.volumeId,deviceId:source.deviceId},manifest:existing,relativePath:existing.components.map(c=>path.basename(c.absolutePath)).join(', ')};}
    const bytes=manifest.components.reduce((n,c)=>n+Number(c.size),0),{requiredWorkspaceBytes}=require('./workspace-capacity');
    return capacityReservations.withReservationForPath({ownerId:'native-publication:'+job.id,path:root,requiredBytes:requiredWorkspaceBytes(bytes),purpose:'game-folder-publication',ownerEvidence:{executablePath:job.capacityProducerExecutable},
      // Publication runs inside the package job. Only that job can show that its earlier, restart-interrupted publication ended.
      supersedeInterrupted:record=>typeof packages?.proveInterruptedOwner==='function'?packages.proveInterruptedOwner(record,job.id):null},lease=>publishUnreserved(job,manifest,lease));
  }

  async function publishUnreserved(job, manifest, lease = null) {
    const selection = { titleId: job.titleId, ...job.sourceSelection };
    const sourceOnly = { ...selection }; delete sourceOnly.backportKey;
    let source = resolve(sourceOnly);
    if (source.archiveChoice && !source.archiveChoice.applicationPath) await archivePreparation.prepare(source.archiveChoice);
    source = resolve(selection);
    const root = source.gameRoot;
    const identity = fs.lstatSync(root);
    // 2026-11-12 live (LEGO 2K Drive): once this job saved its package in the game folder, that
    // folder holds a package and stops resolving as a conversion source, so the very next check
    // failed and registration never ran. After this job published a component, the same library
    // copy pointing at the same game folder is enough; before that the source must still resolve.
    let publishedOwn = false;
    const currentRoot = () => {
      try { const current = resolve(selection); return current.sourcePath === source.sourcePath ? current.gameRoot : null; }
      catch (error) { if (!publishedOwn || !['PS5_FOLDER_SOURCE_CHANGED', 'PS5_FOLDER_UNAVAILABLE'].includes(error.code)) throw error; }
      return copyGameRoot(job.titleId, selection.copyId)?.gameRoot || null;
    };
    const assertRoot = () => {
      const current = currentRoot(), stat = fs.lstatSync(root);
      if (current !== root || fs.realpathSync(root) !== root || stat.isSymbolicLink() || stat.dev !== identity.dev || stat.ino !== identity.ino)
        throw fail('PS5_FOLDER_SOURCE_CHANGED', L('The game folder changed before publishing.', 'De gamemap wijzigde vóór het opslaan.'));
    };
    const staged = await stage(job, manifest, lease);
    assertRoot(); staged.assertCurrent();
    const result = JSON.parse(JSON.stringify(manifest));
    for (let index = 0; index < result.components.length; index++) {
      const component = result.components[index], original = staged.manifest.components[index].absolutePath;
      const filename = path.basename(original);
      const target = path.join(root, filename);
      const legacyTarget = path.join(root, `${path.basename(original, '.pkg')}-${component.sha256.slice(0, 12)}.pkg`);
      assertRoot(); staged.assertCurrent();
      if(lease)lease.assertCurrent({requiredBytes:result.components.slice(index).reduce((n,c)=>n+Number(c.size),0)+64*1024*1024});
      // Atomic, exclusive publication: an existing file is never overwritten. From here a package
      // can appear in the game folder; its bytes are still verified against the manifest below.
      publishedOwn = true;
      try {
        if (fs.existsSync(legacyTarget) && !fs.existsSync(target)) throw Object.assign(new Error('Legacy filename requires exclusive rename.'), { code: 'EXDEV' });
        fs.linkSync(original, target);
      }
      catch (error) {
        if (error.code !== 'EEXIST') await publishAtomically({ root, workspace: staged.root, source: original, target, legacyTarget, size: component.size, sha256: component.sha256,
          ownership: { jobId: job.id, sourceKey: selection.sourceKey }, assertCurrent: () => { assertRoot(); staged.assertCurrent(); }, copyArtifact });
      }
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== component.size) throw fail('PS5_FOLDER_OUTPUT_HASH', L('An existing root package differs. It was not overwritten.', 'Een bestaand pakket in de root wijkt af. Het werd niet overschreven.'));
      const digest = await rememberedHashFile(target, undefined, { fresh: true });
      assertRoot();
      if (digest !== component.sha256) throw fail('PS5_FOLDER_OUTPUT_HASH', L('The root package failed verification.', 'Het pakket in de root faalde de verificatie.'));
      component.absolutePath = target;
    }
    assertRoot();
    return { root, assertCurrent: assertRoot, storage: staged.storage, manifest: result, relativePath: result.components.map(component => path.basename(component.absolutePath)).join(', ') };
  }
  async function finalizePackageWorkspace(job, manifest, published) {
    published.assertCurrent();
    const workspace = path.join(published.root, DIRECTORY), target = path.join(workspace, job.id), receiptName = '.chimera-job.json';
    if (!/^[A-Za-z0-9_-]+$/.test(job.id)) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('Invalid workspace identity.', 'Ongeldige werkmapidentiteit.'));
    const hash = async file => { const digest = crypto.createHash('sha256'); for await (const chunk of fs.createReadStream(file)) digest.update(chunk); return digest.digest('hex'); };
    // Registration has committed against the independent root files. Recheck
    // those bytes before removing any redundant workspace aliases or copies.
    for (const component of published.manifest.components) {
      const stat = fs.lstatSync(component.absolutePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== component.size || await hash(component.absolutePath) !== component.sha256)
        throw fail('PS5_FOLDER_OUTPUT_HASH', L('The root package changed before workspace cleanup.', 'Het rootpakket wijzigde vóór het opruimen van de werkmap.'));
      published.assertCurrent();
    }
    if (!fs.existsSync(workspace)) return { state: 'complete' };
    if (!isFolderOutput(published.root, DIRECTORY)) return { state: 'retained', reason: 'unowned-output' };
    const workspaceIdentity = fs.lstatSync(workspace), same = (directory, identity) => {
      const actual = fs.lstatSync(directory);
      return !actual.isSymbolicLink() && actual.isDirectory() && actual.dev === identity.dev && actual.ino === identity.ino;
    };
    const assertCurrent = () => { published.assertCurrent(); if (!same(workspace, workspaceIdentity)) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('Workspace changed during cleanup.', 'De werkmap wijzigde tijdens het opruimen.')); };
    if (fs.existsSync(target)) {
      const identity = fs.lstatSync(target), expected = new Set([receiptName, ...manifest.components.map(component => path.basename(component.absolutePath))]);
      if (!same(target, identity) || fs.readdirSync(target).some(name => !expected.has(name))) return { state: 'retained', reason: 'unknown-files' };
      const marker = path.join(target, receiptName), markerStat = fs.lstatSync(marker);
      if (!markerStat.isFile() || markerStat.isSymbolicLink() || markerStat.size > 2048
        || fs.readFileSync(marker, 'utf8') !== JSON.stringify({ schema: SCHEMA, jobId: job.id, sourceKey: job.sourceSelection.sourceKey })) return { state: 'retained', reason: 'receipt-mismatch' };
      const files = [];
      for (const component of manifest.components) {
        const file = path.join(target, path.basename(component.absolutePath)), stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== component.size || await hash(file) !== component.sha256) return { state: 'retained', reason: 'workspace-hash-mismatch' };
        files.push({ file, stat });
      }
      assertCurrent();
      if (!same(target, identity)) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('Workspace changed during cleanup.', 'De werkmap wijzigde tijdens het opruimen.'));
      for (const { file, stat } of files) {
        const actual = fs.lstatSync(file);
        if (actual.isSymbolicLink() || actual.dev !== stat.dev || actual.ino !== stat.ino) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('Workspace changed during cleanup.', 'De werkmap wijzigde tijdens het opruimen.'));
        fs.unlinkSync(file);
      }
      fs.unlinkSync(marker);
      try { fs.rmdirSync(target); } catch (error) { if (error.code !== 'ENOTEMPTY') throw error; return { state: 'retained', reason: 'unknown-files' }; }
    }
    assertCurrent();
    if (fs.readdirSync(workspace).some(name => name !== MARKER)) return { state: 'retained', reason: 'other-jobs' };
    fs.unlinkSync(path.join(workspace, MARKER));
    try { fs.rmdirSync(workspace); }
    catch (error) {
      if (error.code !== 'ENOTEMPTY') throw error;
      fs.writeFileSync(path.join(workspace, MARKER), JSON.stringify({ schema: SCHEMA }), { flag: 'wx' });
      return { state: 'retained', reason: 'other-jobs' };
    }
    return { state: 'complete' };
  }
  async function finalize(job, manifest, published) {
    let source = null;
    try { source = resolve({ titleId: job.titleId, ...job.sourceSelection }); }
    catch (error) { if (!['PS5_FOLDER_SOURCE_CHANGED', 'PS5_FOLDER_UNAVAILABLE'].includes(error.code)) throw error; }
    // The folder this package was built from may be removed now; its trophy files are kept so the
    // trophy set can still be placed on a console later. Keeping them never fails the build.
    if (source?.sourcePath && typeof keepTrophyFiles === 'function') { try { keepTrophyFiles(job.titleId, source.sourcePath); } catch (_) { /* a convenience copy */ } }
    const result = await finalizePackageWorkspace(job, manifest, published);
    // A source that no longer resolves keeps its prepared archive output; nothing is removed for it.
    if (!source?.archiveChoice) return result;
    const cleanup = await archivePreparation.cleanup(source.archiveChoice);
    return { ...result, archivePreparation: cleanup.state, ...(!fs.existsSync(path.join(published.root, DIRECTORY)) ? { state: 'complete', reason: undefined } : {}) };
  }
  // One step for the user: check the folder, then build as soon as the check allows it. It runs on the
  // server, so it continues when the window closes; prepare and start keep every check they have.
  async function convert(input, options = {}) {
    const job = await prepare(input);
    if(typeof packages.requestContinuation==='function')return {...packages.requestContinuation(job.id,{timeoutMs:options.timeoutMs}),autoStart:true};
    followAnalysis({ jobId: job.id, get: packages.get, start: jobId => start({ ...input, jobId }), ...options })
      .then(outcome => { if (!outcome.started) logger?.warn?.(`[PS5 package] ${input.titleId}: no build after the check (${outcome.status}${outcome.reason ? `, ${outcome.reason}` : ''})`); })
      .catch(error => logger?.warn?.(`[PS5 package] ${input.titleId}: build could not start: ${error.message}`));
    return { ...job, autoStart: true };
  }
  // A package job that reads this game folder (or this library copy) must finish before the folder changes.
  function busyJob(choice, titleId) {
    const active = new Set(['analyzing', 'queued', 'source_validating', 'building', 'package_validating', 'registering', 'registration_pending']);
    const root = fs.realpathSync(choice.gameRoot);
    return packages.list?.().find(job => {
      if (!active.has(job.status) || job.titleId !== titleId) return false;
      const relative = job.sourcePath ? path.relative(root, path.resolve(job.sourcePath)) : null;
      const inside = relative !== null && (relative === '' || relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
      return String(job.sourceSelection?.copyId || '') === choice.copyId || inside;
    });
  }
  // Make a backport for the console's firmware into <game folder>/backports/FW x.xx (Chimera)/.
  // backpork-gen writes into a fresh attempt folder; the base game is only read. The result is
  // published only after every eboot/sce_module stamp reads back as the chosen pair and the overlay
  // passes the same manifest rules a build applies. An earlier result moves to
  // .chimera-backport-previous/ and is kept. A new backport is "created, untested": only installing
  // and starting it on the console can prove more.
  async function makeBackport(input = {}) {
    check(input);
    if (input.backportKey) throw fail('PS5_FOLDER_INPUT', L('Select a registered PS5 game folder.', 'Selecteer een geregistreerde PS5-gamemap.'));
    const choice = choices(input.titleId).find(item => item.eligible && !item.archiveChoice && item.copyId === String(input.copyId) && item.sourceKey === input.sourceKey);
    if (!choice) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('The selected folder or storage device changed. Select it again.', 'De gekozen map of opslag is gewijzigd. Selecteer deze opnieuw.'));
    const need = choice.firmware || {};
    if (!need.console || !need.required) throw fail('PS5_BACKPORT_TARGET_UNKNOWN', L('Chimera needs both the firmware this game asks for and the firmware your PS5 runs before it can make a backport.', 'Chimera heeft zowel de firmware die deze game vraagt als de firmware van je PS5 nodig om een backport te maken.'));
    if (!need.needsBackport) throw fail('PS5_BACKPORT_NOT_NEEDED', L('Your PS5 firmware is new enough for this game; no backport is needed.', 'De firmware van je PS5 is nieuw genoeg voor deze game; er is geen backport nodig.'));
    if (busyJob(choice, input.titleId)) throw fail('PS5_FOLDER_BUSY', L('This game folder is in use by a source check or package job. Wait for it to finish first.', 'Deze gamemap wordt gebruikt door een broncontrole of pakketopdracht. Wacht eerst tot die klaar is.'));
    const pairs = Object.entries(BUILTIN_SDK_VERSION_PAIRS).map(([pair, [ps5]]) => ({ pair: Number(pair), firmware: sdkFirmware(ps5) }))
      .filter(item => item.firmware && compareFirmware(item.firmware, need.console) <= 0).sort((a, b) => compareFirmware(a.firmware, b.firmware));
    const target = pairs.at(-1);
    if (!target) throw fail('PS5_BACKPORT_TARGET_UNKNOWN', L('No known backport level fits this PS5 firmware.', 'Geen bekend backportniveau past op deze PS5-firmware.'));
    const basePath = fs.realpathSync(choice.sourcePath), gameRoot = fs.realpathSync(choice.gameRoot);
    const bases = discoverApplication(gameRoot, input.titleId).applications || [];
    if (bases.length !== 1 || bases[0].applicationPath !== basePath) throw fail('PS5_BACKPORT_SOURCE_CHOICE', L('Keep each game version in its own release folder before creating a backport.', 'Bewaar elke gameversie in een eigen releasemap voordat je een backport maakt.'));
    try { fs.accessSync(gameRoot, fs.constants.W_OK); }
    catch { throw fail('PS5_FOLDER_READ_ONLY', L('The game folder is read-only. Enable write access to its PS5 storage mount to save the backport here.', 'De gamemap is alleen-lezen. Schakel schrijftoegang voor de PS5-opslagkoppeling in om de backport hier te bewaren.')); }
    let fakelibDir = null;
    try { const dir = fakelibSource(); if (dir && !fs.lstatSync(dir).isSymbolicLink() && fs.statSync(dir).isDirectory()) fakelibDir = fs.realpathSync(dir); } catch { fakelibDir = null; }
    const name = `FW ${target.firmware} (Chimera)`, outputRoot = path.join(gameRoot, 'backports');
    const unverified = () => fail('PS5_BACKPORT_UNVERIFIED', L('The new backport did not pass its checks, so it was not saved. The game files are unchanged.', 'De nieuwe backport doorstond de controles niet en is niet bewaard. De gamebestanden zijn ongewijzigd.'));
    const result = await publishBackportCandidate({ outputRoot, destination: path.join(outputRoot, name), overwrite: true, run: async attempt => {
      const processed = await backpork({ sourceDir: basePath, outputDir: attempt, sdkPair: target.pair, fakelibDir });
      if (!processed || processed.failed || !processed.ok) return processed;
      const sdk = summarizeOverlaySdk(basePath, attempt);
      if (sdk.status !== 'complete' || !sdk.allKnownPairs || sdk.firmware !== target.firmware || sdk.modules.some(item => item.from !== 'backport')) throw unverified();
      const manifest = await createBackportManifest({ basePath, overlayPath: attempt, gameRoot, titleId: input.titleId });
      const fakelib = manifest.files.filter(file => file.relativePath.startsWith('fakelib/'));
      if (fakelibDir && !fakelib.length) throw unverified();
      const record = { schema: 'chimera.ps5-backport.v1', createdAt: new Date().toISOString(), titleId: manifest.titleId, contentId: manifest.contentId, contentVersion: manifest.version,
        tool: { name: 'Chimera backpork-gen', reference: BACKPORT_REFERENCE }, sdkPair: target.pair, sdkFirmware: target.firmware, consoleFirmware: need.console, requiredFirmware: need.required,
        fakelib: fakelibDir ? { source: 'owner-folder', files: fakelib.map(({ relativePath, replacementSha256 }) => ({ relativePath, sha256: replacementSha256 })) } : null,
        files: manifest.files.map(({ relativePath, originalSha256, replacementSha256, added }) => ({ relativePath, originalSha256, replacementSha256, ...(added ? { added } : {}) })),
        trust: 'created-untested', launchVerified: false };
      fs.writeFileSync(path.join(attempt, '.chimera-backport.json'), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
      return { ...processed, record };
    } });
    if (result.recoveryPath) {
      const kept = path.join(gameRoot, '.chimera-backport-previous');
      fs.mkdirSync(kept, { recursive: true });
      fs.renameSync(result.recoveryPath, path.join(kept, path.basename(result.recoveryPath)));
    }
    return { label: `backports/${name}`, sdkPair: target.pair, sdkFirmware: target.firmware, fakelib: Boolean(fakelibDir), files: result.record.files.length, trust: 'created-untested', launchVerified: false };
  }
  // Install found that the package asks for newer firmware than the PS5 runs: make a backport when no
  // fitting one exists, then check and build the package again with it. Chimera picks the folder when
  // the game has exactly one; installing the new package stays a separate, confirmed step.
  async function backportBuild(input = {}) {
    check(input, ['version']);
    if (input.version !== undefined && !/^\d{2}\.\d{3}\.\d{3}$/.test(input.version)) throw fail('PS5_FOLDER_INPUT', L('The selected package version is unavailable.', 'De versie van het geselecteerde pakket is niet beschikbaar.'));
    const eligible = choices(input.titleId).filter(item => item.eligible && !item.archiveChoice && (!input.version || item.version === input.version));
    // A game folder can be registered twice (the release folder and the app folder inside it). Those
    // entries are one folder, so Chimera still picks it; different folders remain the owner's choice.
    const place = item => { try { return `${fs.realpathSync(item.sourcePath)}\n${fs.realpathSync(item.gameRoot)}`; } catch { return `${item.copyId}\n${item.sourceKey}`; } };
    const sameFolder = eligible.length > 0 && new Set(eligible.map(place)).size === 1;
    const choice = input.sourceKey ? eligible.find(item => item.copyId === String(input.copyId) && item.sourceKey === input.sourceKey) : sameFolder ? eligible[0] : null;
    const choose = () => fail('PS5_BACKPORT_SOURCE_CHOICE', L('Choose the game folder and backport in the build window.', 'Kies de gamemap en backport in het bouwvenster.'));
    if (!choice) throw choose();
    const made = (choice.backports || []).some(patch => patch.trust === 'fits') ? null : await makeBackport({ titleId: input.titleId, copyId: choice.copyId, sourceKey: choice.sourceKey });
    const refreshed = choices(input.titleId).find(item => item.eligible && item.copyId === choice.copyId && item.sourceKey === choice.sourceKey);
    const recommended = (refreshed?.backports || []).filter(patch => patch.recommended);
    const pick = made ? recommended.find(patch => patch.label === made.label) : recommended.length === 1 ? recommended[0] : null;
    if (!pick) throw choose();
    const selection = { titleId: input.titleId, copyId: choice.copyId, sourceKey: choice.sourceKey, backportKey: pick.key };
    const job = await convert(selection);
    return { made, backport: { key: pick.key, label: pick.label, firmware: pick.firmware }, selection, job, sources: sources({ titleId: input.titleId, includeUnavailable: true }) };
  }
  // Put updates, DLC and backports of one game folder in their fixed place (plan, then apply with the plan's
  // token, or undo). Only renames inside the game folder of a library copy; no path comes from the client.
  const organizer = createGameFolderOrganizer({ allowedRoots });
  function organize(input = {}) {
    check(input, ['action', 'token']);
    if (!['plan', 'apply', 'undo'].includes(input.action)) throw fail('PS5_FOLDER_INPUT', L('Invalid organize request.', 'Ongeldige ordenvraag.'));
    const choice = choices(input.titleId).find(item => item.eligible && item.copyId === String(input.copyId) && (!input.sourceKey || item.sourceKey === input.sourceKey));
    if (!choice) throw fail('PS5_FOLDER_SOURCE_CHANGED', L('The selected folder or storage device changed. Select it again.', 'De gekozen map of opslag is gewijzigd. Selecteer deze opnieuw.'));
    const busy = busyJob(choice, input.titleId);
    if (busy && input.action !== 'plan') throw fail('PS5_FOLDER_BUSY', L('This game folder is in use by a source check or package job. Wait for it to finish before organizing or undoing.', 'Deze gamemap wordt gebruikt door een broncontrole of pakketopdracht. Wacht tot die klaar is voordat je ordent of herstelt.'));
    if (input.action === 'undo') return organizer.undo({ gameRoot: choice.gameRoot, titleId: input.titleId });
    if (input.action === 'apply') return organizer.apply({ gameRoot: choice.gameRoot, titleId: input.titleId, token: String(input.token || '') });
    const { gameRoot, ...plan } = organizer.plan({ gameRoot: choice.gameRoot, titleId: input.titleId });
    return { ...plan, busy: Boolean(busy), undoAvailable: fs.existsSync(path.join(gameRoot, '.chimera-organize.json')) };
  }
  if(typeof packages.setContinuationHandler==='function')packages.setContinuationHandler(job=>start({titleId:job.titleId,...job.sourceSelection,jobId:job.id}));
  return Object.freeze({ sources, prepare, convert, cancel, start, publish, finalize, organize, makeBackport, backportBuild });
}
module.exports = { createPs5FolderConversionService, copyPackage, followAnalysis };
