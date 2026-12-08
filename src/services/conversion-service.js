'use strict';

const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');

function createConversionService({ settings, paths, ftp, broadcast = () => {}, logger, resolvePath }) {
  const jobs = new Map();
  let nextId = 1;
  let paused = true;
  let active = null;

  const emitPaused = () => broadcast('conv:queue:paused-change', paused);
  const serialize = job => ({
    id: job.id,
    game_id: job.game_id,
    game_name: job.game_name,
    game_path: job.game_path,
    backpork_path: job.backpork_path,
    firmware_label: job.firmware_label,
    output_file: job.output_file,
    mode: job.mode,
    ftpUpload: job.ftpUpload,
    ftpRemotePath: job.ftpRemotePath,
    deleteAfter: job.deleteAfter,
    status: job.status,
    progress: job.progress,
    error: job.error,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
  });
  const emit = job => broadcast('conv:job-update', serialize(job));
  const log = (job, line) => {
    job.progress.log.push(String(line));
    if (job.progress.log.length > 500) job.progress.log.shift();
    emit(job);
  };
  const update = (job, phase, percent) => {
    job.progress.phase = phase;
    job.progress.percent = Math.max(0, Math.min(100, Number(percent) || 0));
    emit(job);
  };

  function outputRoot() {
    const configured = String(settings.get('conv.outputDir', '') || '').trim();
    const fallback = fs.existsSync('/export') ? '/export' : path.join(paths.root, 'exports');
    const target = resolvePath(configured || fallback);
    fs.mkdirSync(target, { recursive: true });
    if (!fs.statSync(target).isDirectory()) throw new Error('De conversie-uitvoerlocatie is geen map.');
    return target;
  }

  function tempRoot() {
    const configured = String(settings.get('conv.tempDir', paths.tmp) || paths.tmp).trim();
    const target = resolvePath(configured);
    fs.mkdirSync(target, { recursive: true });
    if (!fs.statSync(target).isDirectory()) throw new Error('De tijdelijke conversielocatie is geen map.');
    return target;
  }

  function normalizeItem(input = {}) {
    const gameId = String(input.game_id || '').toUpperCase();
    if (!/^(?:CUSA|PPSA)\d{5}$/.test(gameId)) throw new Error('Een geldige CUSA- of PPSA-ID is vereist.');
    const mode = String(input.mode || 'ffpfsc').toLowerCase();
    if (mode !== 'ffpfsc') throw new Error('In Docker is FFPFSC de ondersteunde conversiemodus. FFPKG en ExFAT vereisen een Windows-worker.');
    const gamePath = resolvePath(String(input.game_path || ''));
    if (!fs.statSync(gamePath).isDirectory()) throw new Error('De gamebron moet een map zijn.');
    const backporkPath = input.backpork_path ? resolvePath(String(input.backpork_path)) : '';
    if (backporkPath && !fs.statSync(backporkPath).isDirectory()) throw new Error('De Backpork-overlay moet een map zijn.');
    const firmware = String(input.firmware_label || '').replace(/[^a-z0-9._-]/gi, '_');
    const outputFile = resolvePath(path.join(outputRoot(), `${gameId}${firmware ? `_${firmware}` : ''}.ffpfsc`));
    return {
      game_id: gameId,
      game_name: String(input.game_name || gameId),
      game_path: gamePath,
      backpork_path: backporkPath,
      firmware_label: firmware,
      output_file: outputFile,
      mode,
      ftpUpload: Boolean(input.ftpUpload),
      ftpRemotePath: String(input.ftpRemotePath || ''),
      deleteAfter: Boolean(input.deleteAfter),
    };
  }

  function add(input) {
    const normalized = normalizeItem(input);
    const job = {
      id: nextId++,
      ...normalized,
      status: 'queued',
      progress: { phase: 'Queued', percent: 0, log: [] },
      error: null,
      createdAt: Date.now(),
      startedAt: null,
      completedAt: null,
      cancelled: false,
      worker: null,
    };
    jobs.set(job.id, job);
    emit(job);
    tick();
    return { id: job.id, output_file: job.output_file };
  }

  async function copyInto(source, destination, job, label) {
    if (job.cancelled) throw new Error('Cancelled');
    update(job, label, label.includes('overlay') ? 35 : 10);
    await fs.promises.cp(source, destination, { recursive: true, force: true, errorOnExist: false });
    if (job.cancelled) throw new Error('Cancelled');
  }

  function buildInWorker(job, sourceDir) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, 'pfs-conversion-worker.js'), {
        workerData: { sourceDir, outputPath: job.output_file },
      });
      job.worker = worker;
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        job.worker = null;
        worker.terminate().catch(() => {});
        fn(value);
      };
      worker.on('message', message => {
        if (message.type === 'log') log(job, message.message);
        else if (message.type === 'progress') {
          const phase = String(message.progress?.phase || 'FFPFSC bouwen');
          const percent = /scann/i.test(phase) ? 50 : /compress/i.test(phase) ? 65 : /writ/i.test(phase) ? 82 : 70;
          update(job, phase, percent);
        } else if (message.type === 'done') finish(resolve, message.result);
        else if (message.type === 'error') finish(reject, new Error(message.message));
      });
      worker.once('error', error => finish(reject, error));
      worker.once('exit', code => {
        if (!settled) finish(reject, new Error(code === 0 ? 'Conversieworker stopte zonder resultaat.' : `Conversieworker stopte met code ${code}.`));
      });
    });
  }

  async function uploadIfRequested(job) {
    if (!job.ftpUpload || !job.ftpRemotePath) return;
    if (!ftp.isConnected() && !ftp.hasCredentials()) throw new Error('FFPFSC is gebouwd, maar FTP is niet verbonden voor de gevraagde upload.');
    const remote = `${job.ftpRemotePath.replace(/\/+$/, '')}/${path.basename(job.output_file)}`;
    update(job, 'Uploaden naar PS5', 96);
    await ftp.uploadFile(job.output_file, remote, progress => {
      const total = Number(progress.total || progress.bytesOverall || 0);
      const done = Number(progress.bytesOverall || progress.bytes || 0);
      if (total > 0) update(job, 'Uploaden naar PS5', 96 + Math.round((done / total) * 3));
    });
    log(job, `Geüpload naar ${remote}`);
    if (job.deleteAfter) fs.rmSync(job.output_file, { force: true });
  }

  async function run(job) {
    active = job;
    job.status = 'running';
    job.startedAt = Date.now();
    emit(job);
    const workerDir = path.join(tempRoot(), `pork_conv_${job.id}_${job.game_id}`);
    try {
      await fs.promises.rm(workerDir, { recursive: true, force: true });
      await fs.promises.mkdir(workerDir, { recursive: true });
      await copyInto(job.game_path, workerDir, job, 'Gamebestanden kopiëren');
      log(job, `Gamebron: ${job.game_path}`);
      if (job.backpork_path) {
        await copyInto(job.backpork_path, workerDir, job, 'Backpork-overlay toepassen');
        log(job, `Backpork-overlay: ${job.backpork_path}`);
      }
      update(job, 'FFPFSC voorbereiden', 48);
      const result = await buildInWorker(job, workerDir);
      if (job.cancelled) throw new Error('Cancelled');
      log(job, `FFPFSC geschreven: ${result.imageSize} bytes, ${result.fileCount} bestanden.`);
      await uploadIfRequested(job);
      job.status = 'done';
      job.progress.phase = 'Complete';
      job.progress.percent = 100;
      job.completedAt = Date.now();
      emit(job);
    } catch (error) {
      job.status = job.cancelled || error.message === 'Cancelled' ? 'cancelled' : 'error';
      job.error = job.status === 'cancelled' ? null : error.message;
      job.progress.phase = job.status === 'cancelled' ? 'Geannuleerd' : 'Mislukt';
      job.completedAt = Date.now();
      fs.rmSync(`${job.output_file}.tmp`, { force: true });
      emit(job);
      if (job.status === 'error') logger.error('[Conversie] FFPFSC mislukt', { id: job.id, gameId: job.game_id, error: error.message });
    } finally {
      await fs.promises.rm(workerDir, { recursive: true, force: true }).catch(() => {});
      active = null;
      tick();
    }
  }

  function tick() {
    if (paused || active) return;
    const next = [...jobs.values()].find(job => job.status === 'queued');
    if (!next) {
      paused = true;
      emitPaused();
      return;
    }
    run(next).catch(error => logger.error('[Conversie] Onverwachte queuefout', error));
  }

  function start() {
    paused = false;
    emitPaused();
    tick();
    return { ok: true };
  }

  function cancel(id) {
    const job = jobs.get(Number(id));
    if (!job) return { success: false };
    job.cancelled = true;
    if (job.worker) job.worker.terminate().catch(() => {});
    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.progress.phase = 'Geannuleerd';
      job.completedAt = Date.now();
      emit(job);
    }
    return { success: true };
  }

  function retry(id) {
    const old = jobs.get(Number(id));
    if (!old) return { success: false };
    const result = add(old);
    return { success: true, newId: result.id };
  }

  function clearDone() {
    for (const [id, job] of jobs) if (['done', 'cancelled', 'error'].includes(job.status)) jobs.delete(id);
    return list();
  }

  async function cleanupTemp() {
    let deletedDirs = 0;
    let deletedFiles = 0;
    const errors = [];
    const root = tempRoot();
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^pork_conv_/.test(entry.name)) continue;
      try { await fs.promises.rm(path.join(root, entry.name), { recursive: true, force: true }); deletedDirs += 1; }
      catch (error) { errors.push(error.message); }
    }
    try {
      for (const entry of fs.readdirSync(outputRoot(), { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.ffpfsc.tmp')) continue;
        fs.rmSync(path.join(outputRoot(), entry.name), { force: true });
        deletedFiles += 1;
      }
    } catch (error) { errors.push(error.message); }
    return { deletedDirs, deletedFiles, errors };
  }

  const list = () => [...jobs.values()].map(serialize);
  return { add, addBatch: items => items.map(item => add(item).id), list, isPaused: () => paused, start, cancel, retry, clearDone, cleanupTemp };
}

module.exports = { createConversionService };
