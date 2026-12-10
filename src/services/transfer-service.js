'use strict';
const { L } = require('../core/localized-message');
const { createTransferEta, bottleneck } = require('../core/transfer-eta');
const { sameFtpTarget } = require('./console-connection-service');

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TERMINAL = new Set(['done', 'error', 'cancelled']);
const RETRYABLE = new Set(['error', 'interrupted']);
const ACTIVEISH = new Set(['queued', 'active', 'retrying']);
const PERSISTED_SCHEMA = 2;
// Errors that repeat the same way on every attempt: fail at once with their own message.
const PERMANENT_ERROR_CODES = new Set(['NOT_ENOUGH_SPACE', 'CONSOLE_CHANGED', 'ENOSPC', 'EDQUOT', 'FTP_TRANSFER_INCOMPLETE_PERMANENT']);
const OFFLINE_WAIT_MS = 30_000;
const MAX_OFFLINE_WAITS = 240;

function createTransferService({
  ftp,
  broadcast,
  logger,
  getCredentials,
  getConsoleTarget,
  maxConcurrent = 1,
  storageFile = null,
  now = () => Date.now(),
  progressPersistMs = 5_000,
  progressBroadcastMs = 100,
  uuid = () => crypto.randomUUID(),
  currentConsoleProfile = null,
} = {}) {
  let jobs = [];
  let paused = false;
  let concurrency = clampConcurrency(maxConcurrent);
  let policy = { windowStart: null, windowEnd: null };
  let wakeTimer = null;
  let drainRequested = false;
  let closed = false;
  const executors = new Map();

  function clampConcurrency(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(1, Math.min(4, Math.trunc(parsed))) : 1;
  }

  function safeText(value, limit = 2_048) {
    return String(value == null ? '' : value).replace(/[\0\r\n]/g, ' ').trim().slice(0, limit);
  }

  function safeDescriptor(value) {
    if (value == null) return null;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(L('Transfer descriptor must be an object.', 'Transferdescriptor moet een object zijn.'));
    const json = JSON.stringify(value);
    if (Buffer.byteLength(json, 'utf8') > 64 * 1024) throw new Error('Transferdescriptor is te groot.');
    if (/"(?:password|passwd|secret|token|authorization|cookie)"\s*:/i.test(json)) throw new Error(L('Secrets must not be stored in a durable task record.', 'Secrets mogen niet in een duurzaam taakrecord staan.'));
    return JSON.parse(json);
  }

  function emptyProgress(value = {}) {
    return {
      percent: Math.max(0, Math.min(100, Number(value.percent) || 0)),
      speedBps: 0,
      transferred: Math.max(0, Number(value.transferred) || 0),
      total: Math.max(0, Number(value.total) || 0),
      file: safeText(value.file, 1_024),
      filesDone: Math.max(0, Number(value.filesDone) || 0),
      filesTotal: Math.max(0, Number(value.filesTotal) || 0),
      currentBytes: Math.max(0, Number(value.currentBytes) || 0),
      currentFileSize: Math.max(0, Number(value.currentFileSize) || 0),
    };
  }

  function publicJob(job) {
    const { runner, resolve, reject, cancelled, lastProgressAt, descriptor, promise, ...view } = job;
    return view;
  }

  function serializedJob(job) {
    return {
      ...publicJob(job),
      descriptor: job.descriptor,
    };
  }

  function state() {
    const completedSince = now() - 24 * 60 * 60 * 1000;
    const completed = jobs.filter(job => job.status === 'done' && Number(job.completedAt || 0) >= completedSince);
    const completedBytes = completed.reduce((total, job) => total + Number(job.progress?.transferred || job.progress?.total || 0), 0);
    const activeSeconds = completed.reduce((total, job) => total + Math.max(0, Number(job.completedAt || 0) - Number(job.startedAt || job.completedAt || 0)) / 1000, 0);
    return {
      schema: PERSISTED_SCHEMA,
      jobs: jobs.map(publicJob),
      paused,
      maxConcurrent: concurrency,
      activeCount: jobs.filter(job => job.status === 'active').length,
      queuedCount: jobs.filter(job => ['queued', 'retrying'].includes(job.status)).length,
      retryingCount: jobs.filter(job => job.status === 'retrying').length,
      interruptedCount: jobs.filter(job => job.status === 'interrupted').length,
      policy: { ...policy, bandwidthLimitSupported: true },
      persistenceEnabled: Boolean(storageFile),
      throughput24h: {
        jobs: completed.length,
        bytes: completedBytes,
        averageBytesPerSecond: activeSeconds > 0 ? Math.round(completedBytes / activeSeconds) : 0,
      },
    };
  }

  function persist() {
    if (!storageFile) return;
    try {
      fs.mkdirSync(path.dirname(storageFile), { recursive: true, mode: 0o750 });
      const temporary = `${storageFile}.${process.pid}.tmp`;
      const payload = JSON.stringify({
        schema: PERSISTED_SCHEMA,
        savedAt: now(),
        paused,
        maxConcurrent: concurrency,
        policy,
        jobs: jobs.slice(-500).map(serializedJob),
      }, null, 2) + '\n';
      fs.writeFileSync(temporary, payload, { mode: 0o640 });
      fs.renameSync(temporary, storageFile);
    } catch (error) {
      logger?.warn?.(`[Transfer] Duurzame queue kon niet worden opgeslagen: ${error.message}`);
    }
  }

  let progressPersistTimer = null;
  let progressBroadcastTimer = null;
  let lastProgressBroadcastAt = -Infinity;

  function clearProgressBroadcast() {
    clearTimeout(progressBroadcastTimer);
    progressBroadcastTimer = null;
    lastProgressBroadcastAt = -Infinity;
  }

  function broadcastProgress() {
    progressBroadcastTimer = null;
    lastProgressBroadcastAt = now();
    broadcast?.('transfer:update', state());
  }

  function notify() {
    if (closed) return;
    if (progressPersistTimer) { clearTimeout(progressPersistTimer); progressPersistTimer = null; }
    clearProgressBroadcast();
    persist();
    broadcast?.('transfer:update', state());
  }

  // Coalesce chunk updates before projecting the queue. State transitions bypass this timer.
  function notifyProgress() {
    if (closed) return;
    if (!progressPersistTimer) {
      progressPersistTimer = setTimeout(() => { progressPersistTimer = null; persist(); }, progressPersistMs);
      progressPersistTimer.unref?.();
    }
    if (!broadcast || progressBroadcastTimer) return;
    const remaining = progressBroadcastMs - (now() - lastProgressBroadcastAt);
    if (remaining <= 0) broadcastProgress();
    else {
      progressBroadcastTimer = setTimeout(broadcastProgress, remaining);
      progressBroadcastTimer.unref?.();
    }
  }

  function restore() {
    if (!storageFile || !fs.existsSync(storageFile)) return;
    try {
      const data = JSON.parse(fs.readFileSync(storageFile, 'utf8'));
      if (![1, PERSISTED_SCHEMA].includes(Number(data.schema))) throw new Error('onbekende schemaversie');
      paused = Boolean(data.paused);
      concurrency = clampConcurrency(data.maxConcurrent);
      if (data.policy && typeof data.policy === 'object') policy = validatePolicy(data.policy);
      jobs = (Array.isArray(data.jobs) ? data.jobs : []).slice(-500).map(value => {
        const previousStatus = safeText(value.status, 32);
        const interrupted = ['active', 'queued', 'retrying'].includes(previousStatus);
        return {
          id: /^[a-f0-9-]{16,64}$/i.test(String(value.id || '')) ? String(value.id) : uuid(),
          type: safeText(value.type || 'transfer', 64),
          label: safeText(value.label || value.type || 'Transfer', 255),
          gameId: value.gameId ? safeText(value.gameId, 32) : null,
          consoleId: value.consoleId ? safeText(value.consoleId, 120) : 'default',
          consoleProfileId: value.consoleProfileId ? safeText(value.consoleProfileId, 120) : null,
          consoleProfileRevision: Number.isSafeInteger(value.consoleProfileRevision) ? value.consoleProfileRevision : null,
          localPath: value.localPath ? safeText(value.localPath) : null,
          remotePath: value.remotePath ? safeText(value.remotePath) : null,
          status: interrupted ? 'interrupted' : (TERMINAL.has(previousStatus) || previousStatus === 'interrupted' ? previousStatus : 'error'),
          progress: emptyProgress(value.progress),
          error: interrupted ? 'Taak onderbroken door een Chimera-herstart; kies expliciet Opnieuw proberen.' : (value.error ? safeText(value.error, 2_000) : null),
          addedAt: Number(value.addedAt) || now(),
          startedAt: Number(value.startedAt) || null,
          completedAt: interrupted ? now() : (Number(value.completedAt) || null),
          attempts: Math.max(0, Math.min(100, Number(value.attempts) || 0)),
          maxAttempts: Math.max(1, Math.min(5, Number(value.maxAttempts) || 1)),
          nextAttemptAt: null,
          idempotencyKey: value.idempotencyKey ? safeText(value.idempotencyKey, 255) : null,
          provenance: value.provenance ? safeText(value.provenance, 255) : 'restored',
          cancellable: value.cancellable !== false,
          retryable: Boolean(value.retryable && value.descriptor),
          descriptor: safeDescriptor(value.descriptor),
          cancelled: false,
          lastProgressAt: { time: now(), bytes: Number(value.progress?.transferred) || 0 },
          runner: null,
          resolve: null,
          reject: null,
          promise: null,
        };
      });
      persist();
    } catch (error) {
      logger?.error?.(`[Transfer] Duurzame queue kon niet worden hersteld: ${error.message}`);
      jobs = [];
    }
  }

  function validateClock(value) {
    if (value == null || value === '') return null;
    const text = String(value);
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text)) throw new Error('Tijdvenster gebruikt HH:MM in 24-uursnotatie.');
    return text;
  }

  function validatePolicy(value = {}) {
    // maxMbps: an optional bandwidth limit in megabits per second for console transfers; 0 is no limit.
    const maxMbps = Math.max(0, Math.min(10_000, Math.round(Number(value.maxMbps) || 0)));
    return { windowStart: validateClock(value.windowStart), windowEnd: validateClock(value.windowEnd), maxMbps };
  }

  function withinWindow(date = new Date(now())) {
    if (!policy.windowStart || !policy.windowEnd || policy.windowStart === policy.windowEnd) return true;
    const current = date.getHours() * 60 + date.getMinutes();
    const [startHour, startMinute] = policy.windowStart.split(':').map(Number);
    const [endHour, endMinute] = policy.windowEnd.split(':').map(Number);
    const start = startHour * 60 + startMinute;
    const end = endHour * 60 + endMinute;
    return start < end ? current >= start && current < end : current >= start || current < end;
  }

  function resolveRunner(job) {
    if (typeof job.runner === 'function') return job.runner;
    const kind = safeText(job.descriptor?.kind, 64);
    const factory = executors.get(kind);
    if (!factory) return null;
    const runner = factory(job.descriptor, publicJob(job));
    return typeof runner === 'function' ? runner : null;
  }

  function bindPromise(job) {
    job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    return job.promise;
  }

  // Time left from a moving window of byte samples (src/core/transfer-eta.js); kept outside the job
  // object so it is never persisted.
  const etaByJob = new Map();
  function updateEta(job, done, timestamp) {
    let eta = etaByJob.get(job.id);
    if (!eta) { eta = createTransferEta(); etaByJob.set(job.id, eta); }
    eta.add(done, timestamp);
    const estimate = eta.estimate(job.progress.total, timestamp);
    job.progress.secondsLeft = estimate.secondsLeft;
    job.progress.stalled = Boolean(estimate.stalled);
    const files = Number(job.progress.filesTotal) || 0;
    job.progress.bottleneck = bottleneck({ bytesPerSecond: estimate.bytesPerSecond, averageFileBytes: files ? Number(job.progress.total || 0) / files : 0 });
  }

  function updateProgress(job, info = {}) {
    if (job.cancelled) throw new Error(L('Transfer cancelled.', 'Transfer geannuleerd.'));
    const timestamp = now();
    const done = Number(info.bytesOverall ?? info.transferred ?? info.bytes ?? 0) || 0;
    const elapsed = Math.max((timestamp - job.lastProgressAt.time) / 1000, 0.001);
    if (timestamp - job.lastProgressAt.time >= 200) {
      job.progress.speedBps = Math.max(0, Math.round((done - job.lastProgressAt.bytes) / elapsed));
      job.lastProgressAt = { time: timestamp, bytes: done };
    }
    if (info.filesTotal != null) {
      const filesTotal = Math.max(1, Number(info.filesTotal) || 1);
      const filesDone = Math.max(0, Number(info.filesDone) || 0);
      const currentBytes = Math.max(0, Number(info.bytes) || 0);
      const currentFileSize = Math.max(0, Number(info.currentFileSize) || 0);
      const fraction = currentFileSize > 0 ? Math.min(currentBytes / currentFileSize, 1) : 0;
      // Within one transfer the bar never jumps back: a closing event or a verify pass that counts files
      // again from the start must not reset what was already moved.
      job.progress.percent = Math.max(Number(job.progress.percent) || 0, Math.min(99, Math.max(0, Math.round(((Math.max(0, filesDone - 1) + fraction) / filesTotal) * 100))));
      job.progress.file = safeText(info.file, 1_024);
      job.progress.filesDone = filesDone;
      job.progress.filesTotal = filesTotal;
      job.progress.transferred = Math.max(Number(job.progress.transferred) || 0, done);
      job.progress.currentBytes = currentBytes;
      job.progress.currentFileSize = currentFileSize;
      if (info.totalBytes != null) job.progress.total = Math.max(0, Number(info.totalBytes) || 0);
    } else {
      const total = Math.max(0, Number(info.size ?? info.total ?? 0) || 0);
      job.progress.percent = total > 0 ? Math.min(99, Math.max(0, Math.round((done / total) * 100))) : job.progress.percent;
      job.progress.transferred = done;
      job.progress.total = total;
      if (info.file || info.name) job.progress.file = safeText(info.file || info.name, 1_024);
    }
    updateEta(job, Number(job.progress.transferred) || done, timestamp);
    notifyProgress();
  }

  function enqueue(type, options = {}, runner = null) {
    if (closed) throw new Error(L('Transfer queue is closed.', 'De overdrachtswachtrij is gesloten.'));
    // Trim a long queue without dropping work that is still running or waiting: a dropped active job
    // kept running unseen and let tick() start more transfers than the limit (2026-11-20).
    if (jobs.length > 500) {
      const open = jobs.filter(job => !TERMINAL.has(job.status));
      const waiting = new Set(open.filter(job => !ACTIVEISH.has(job.status)).slice(-Math.max(0, 250 - open.filter(job => ACTIVEISH.has(job.status)).length)));
      jobs = open.filter(job => ACTIVEISH.has(job.status) || waiting.has(job));
    }
    const idempotencyKey = options.idempotencyKey ? safeText(options.idempotencyKey, 255) : null;
    const consoleProfileId = options.consoleProfileId ? safeText(options.consoleProfileId, 120) : null;
    const consoleProfileRevision = Number.isSafeInteger(options.consoleContext?.revision) ? options.consoleContext.revision : null;
    const duplicate = idempotencyKey ? jobs.find(job => job.idempotencyKey === idempotencyKey && ACTIVEISH.has(job.status)
      && job.consoleProfileId === consoleProfileId && job.consoleProfileRevision === consoleProfileRevision) : null;
    if (duplicate) return { jobId: duplicate.id, promise: duplicate.promise || Promise.resolve({ deduplicated: true, jobId: duplicate.id }), deduplicated: true };
    const descriptor = safeDescriptor(options.descriptor);
    const job = {
      id: uuid(),
      type: safeText(type || 'transfer', 64),
      label: safeText(options.label || type || 'Transfer', 255),
      gameId: options.gameId ? safeText(options.gameId, 32) : null,
      consoleId: options.consoleId ? safeText(options.consoleId, 120) : 'default',
      consoleProfileId,
      consoleProfileRevision,
      localPath: options.localPath ? safeText(options.localPath) : null,
      remotePath: options.remotePath ? safeText(options.remotePath) : null,
      status: 'queued',
      progress: emptyProgress(),
      error: null,
      notice: options.notice ? safeText(options.notice, 500) : null,
      addedAt: now(),
      startedAt: null,
      completedAt: null,
      attempts: 0,
      maxAttempts: Math.max(1, Math.min(5, Number(options.maxAttempts) || (descriptor ? 3 : 1))),
      nextAttemptAt: null,
      idempotencyKey,
      provenance: safeText(options.provenance || 'user', 255),
      cancellable: options.cancellable !== false,
      retryable: Boolean(descriptor),
      descriptor,
      cancelled: false,
      lastProgressAt: { time: now(), bytes: 0 },
      runner,
      resolve: null,
      reject: null,
      promise: null,
    };
    job.runner = resolveRunner(job);
    if (typeof job.runner !== 'function') throw new Error(L('Transfer function or registered descriptor executor is missing.', 'Transferfunctie of geregistreerde descriptoruitvoerder ontbreekt.'));
    const promise = bindPromise(job);
    jobs.push(job);
    notify();
    requestDrain();
    return { jobId: job.id, promise, deduplicated: false };
  }

  async function run(job) {
    job.runner = resolveRunner(job);
    if (!job.runner) {
      job.status = 'interrupted';
      job.error = L('Chimera cannot resume this task safely. Start it again.', 'Voor deze duurzame taak is geen veilige uitvoerder beschikbaar.');
      notify();
      return;
    }
    job.status = 'active';
    job.attempts += 1;
    job.startedAt = now();
    job.completedAt = null;
    job.nextAttemptAt = null;
    job.error = null;
    job.lastProgressAt = { time: job.startedAt, bytes: job.progress.transferred || 0 };
    notify();

    let extraClient = null;
    let terminal = false;
    try {
      const targetChanged = () => Object.assign(new Error(L('This transfer belongs to another console profile, so it was stopped.', 'Deze overdracht hoort bij een ander consoleprofiel en is daarom gestopt.')), { code: 'CONSOLE_CHANGED' });
      // A retried job must never continue on another console than the one it was started for.
      if (job.consoleProfileId && currentConsoleProfile && job.consoleProfileId !== currentConsoleProfile()) {
        throw targetChanged();
      }
      const target = getConsoleTarget?.();
      function assertTarget() {
        if (job.cancelled) throw new Error(L('Transfer cancelled.', 'Transfer geannuleerd.'));
        if (!target?.context) return;
        if ((job.consoleProfileId && target.context.id !== job.consoleProfileId)
          || (job.consoleProfileRevision !== null && target.context.revision !== job.consoleProfileRevision)
          || !sameFtpTarget(target, getConsoleTarget())) throw targetChanged();
      }
      assertTarget();
      // Bulk work gets its own connection, so listing and status stay answerable during a long transfer.
      let client = ftp;
      if (typeof ftp.createTransferClient === 'function' || typeof ftp.createClient === 'function') {
        try {
          extraClient = typeof ftp.createTransferClient === 'function'
            ? await ftp.createTransferClient(target)
            : await ftp.createClient(target ?? getCredentials?.());
          client = extraClient;
        } catch (error) {
          const shared = ftp.connectionIdentity?.();
          if (target?.context && (shared?.host !== target.host || shared?.port !== target.port)) throw targetChanged();
          logger?.warn?.(`[Transfer] Eigen verbinding voor ${job.id} geweigerd, gedeelde verbinding gebruikt`);
        }
      }
      assertTarget();
      const createWorkerClient = typeof ftp.createWorkerClient === 'function' ? async () => {
        assertTarget();
        const worker = await ftp.createWorkerClient(target);
        try { assertTarget(); } catch (error) {
          try { worker.close(); } catch (_) {}
          throw error;
        }
        return worker;
      } : undefined;
      const result = await job.runner({
        client,
        createWorkerClient,
        progress: info => updateProgress(job, info),
        throwIfCancelled: () => { if (job.cancelled) throw new Error(L('Transfer cancelled.', 'Transfer geannuleerd.')); },
      });
      if (job.cancelled) throw new Error(L('Transfer cancelled.', 'Transfer geannuleerd.'));
      job.progress.percent = 100;
      job.progress.speedBps = 0;
      if (result?.notice) job.notice = safeText(result.notice, 500);
      job.status = 'done';
      job.completedAt = now();
      terminal = true;
      job.resolve?.(result);
      logger?.info?.(`[Transfer] Taak ${job.id} (${job.type}) voltooid.`);
    } catch (error) {
      job.progress.speedBps = 0;
      job.error = safeText(error?.message || error, 2_000);
      if (job.cancelled) {
        job.status = 'cancelled';
        job.completedAt = now();
        terminal = true;
      } else if (job.retryable && error?.code === 'CONSOLE_OFFLINE' && (job.offlineWaits || 0) < MAX_OFFLINE_WAITS) {
        // The PS5 is asleep or off: wait for it without using up the job's attempts. Chimera only
        // waits; it never wakes or starts anything on the console. After ~2 hours the job fails.
        job.offlineWaits = (job.offlineWaits || 0) + 1;
        job.attempts = Math.max(0, job.attempts - 1);
        job.status = 'retrying';
        job.waitingForConsole = true;
        job.nextAttemptAt = now() + OFFLINE_WAIT_MS;
        logger?.warn?.(`[Transfer] Taak ${job.id} wacht tot de PS5 terug online is.`);
      } else if (job.retryable && !PERMANENT_ERROR_CODES.has(error?.code) && !(typeof error?.code === 'number' && error.code >= 500 && error.code < 600) && job.attempts < job.maxAttempts) {
        job.waitingForConsole = false;
        const delay = Math.min(5 * 60_000, 2_000 * (2 ** Math.max(0, job.attempts - 1)));
        job.status = 'retrying';
        job.nextAttemptAt = now() + delay;
        logger?.warn?.(`[Transfer] Taak ${job.id} probeert opnieuw over ${delay} ms: ${job.error}`);
      } else {
        job.status = 'error';
        job.completedAt = now();
        terminal = true;
        logger?.error?.(`[Transfer] Taak ${job.id} (${job.type}) mislukt: ${job.error}`);
      }
      if (terminal) job.reject?.(error);
    } finally {
      try { extraClient?.close(); } catch (_) {}
      if (terminal) {
        etaByJob.delete(job.id);
        job.resolve = null;
        job.reject = null;
        job.promise = null;
        job.runner = null;
      }
      notify();
      requestDrain();
    }
  }

  function clearWakeTimer() {
    if (wakeTimer) clearTimeout(wakeTimer);
    wakeTimer = null;
  }

  function scheduleWake(delay) {
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      requestDrain();
    }, delay);
  }

  function requestDrain() {
    if (closed || drainRequested) return;
    drainRequested = true;
    queueMicrotask(tick);
  }

  function tick() {
    drainRequested = false;
    clearWakeTimer();
    if (paused || closed) return;
    if (!withinWindow()) {
      if (jobs.some(job => job.status === 'queued' || job.status === 'retrying')) scheduleWake(30_000);
      return;
    }
    const activeCount = () => jobs.filter(job => job.status === 'active').length;
    const timestamp = now();
    const runnable = jobs.filter(job => job.status === 'queued' || (job.status === 'retrying' && job.nextAttemptAt <= timestamp));
    for (const job of runnable) {
      if (closed || paused || activeCount() >= concurrency) return;
      if (job.status === 'queued' || job.status === 'retrying') void run(job);
    }
    if (closed || paused || activeCount() >= concurrency) return;
    const nextRetry = jobs.reduce((earliest, job) =>
      job.status === 'retrying' ? Math.min(earliest, job.nextAttemptAt) : earliest, Infinity);
    if (Number.isFinite(nextRetry)) scheduleWake(Math.max(25, Math.min(30_000, nextRetry - now())));
  }

  function registerExecutor(kind, factory) {
    const id = safeText(kind, 64);
    if (!id || typeof factory !== 'function') throw new Error(L('Invalid transfer executor.', 'Ongeldige transferuitvoerder.'));
    executors.set(id, factory);
  }

  function retry(id) {
    if (closed) return false;
    const job = jobs.find(item => String(item.id) === String(id));
    if (!job || !RETRYABLE.has(job.status) || !job.retryable) return false;
    job.runner = resolveRunner(job);
    if (!job.runner) return false;
    job.status = 'queued';
    job.error = null;
    job.cancelled = false;
    job.completedAt = null;
    job.nextAttemptAt = null;
    job.progress.speedBps = 0;
    bindPromise(job).catch(error => logger?.warn?.(`[Transfer] Herstart van ${job.id} stopte: ${error.message}`));
    notify();
    requestDrain();
    return true;
  }

  restore();

  return {
    enqueue,
    retry,
    registerExecutor,
    state,
    pause() { paused = true; notify(); requestDrain(); },
    resume() { paused = false; notify(); requestDrain(); },
    activeConsoleJobLabels() {
      return jobs.filter(job => job.status === 'active' && job.consoleProfileId).map(job => job.label);
    },
    // Disconnecting or switching console also stops the work on the dedicated connections.
    cancelActive() {
      return jobs.filter(job => job.status === 'active' && job.consoleProfileId).map(job => this.cancel(job.id));
    },
    cancel(id) {
      const job = jobs.find(item => String(item.id) === String(id));
      if (!job || job.cancellable === false || !['queued', 'active', 'retrying'].includes(job.status)) return false;
      job.cancelled = true;
      if (job.status !== 'active') {
        job.status = 'cancelled';
        job.completedAt = now();
        job.reject?.(new Error(L('Transfer cancelled.', 'Transfer geannuleerd.')));
        job.resolve = null;
        job.reject = null;
        job.promise = null;
        job.runner = null;
      }
      notify();
      requestDrain();
      return true;
    },
    // Finished work goes, and so does interrupted work that cannot be tried again (it has no
    // descriptor); before, such jobs stayed in the list and in the attention count (2026-11-20).
    clearDone() {
      jobs = jobs.filter(job => !TERMINAL.has(job.status) && !(job.status === 'interrupted' && !job.retryable));
      notify();
    },
    setConcurrent(value) {
      concurrency = clampConcurrency(value);
      notify();
      requestDrain();
      return concurrency;
    },
    setPolicy(value) {
      policy = validatePolicy(value);
      notify();
      requestDrain();
      return { ...policy, bandwidthLimitSupported: true };
    },
    close() {
      if (closed) return;
      closed = true;
      clearWakeTimer();
      if (progressPersistTimer) clearTimeout(progressPersistTimer);
      progressPersistTimer = null;
      clearProgressBroadcast();
      persist();
    },
  };
}

module.exports = { createTransferService };
