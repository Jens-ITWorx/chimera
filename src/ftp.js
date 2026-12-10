'use strict';

const ftp    = require('basic-ftp');
const path   = require('path');
const fs     = require('fs');
const stream = require('stream');
const crypto = require('crypto');
const { hashRemoteFileWith, sampleRemoteFileWith } = require('./services/remote-package-digest');
const net    = require('net');
const consoleLog = require('electron-log');
// The server passes its file logger, so FTP warnings and errors (dropped connections, failed reconnects)
// survive a container restart. Routine info lines stay on the console only.
let fileLog = null;
const log = {
  info: (...args) => consoleLog.info(...args),
  warn: (...args) => { consoleLog.warn(...args); if (fileLog) { try { fileLog.warn(...args); } catch (_) { /* logging never breaks FTP */ } } },
  error: (...args) => { consoleLog.error(...args); if (fileLog) { try { fileLog.error(...args); } catch (_) { /* logging never breaks FTP */ } } },
};
function setFileLogger(logger) { fileLog = logger && typeof logger.warn === 'function' && typeof logger.error === 'function' ? logger : null; }
const { inspectFtpScanRoot } = require('./services/ftp-scan-root-coverage');
const { collectPs4TrophyPresence } = require('./services/ps4-trophy-presence');
const { metadataCandidates, iconCandidates, parseParamJson, isPngIcon, MAX_ICON_BYTES } = require('./services/console-title-metadata');
const { identifyFtpServer, selfModeFromReply } = require('./core/ftp-server-profile');
// ftpsrv starts every connection decrypting SELF files (measured 2026-11-06, v0.21.1): a copy would hold
// ELFs instead of the console's own bytes, and SIZE/LIST would report the decrypted sizes. Every
// connection Chimera opens is switched to raw transfers first, or refused.
async function accessRaw(c, options) {
  const welcome = await c.access(options);
  if (identifyFtpServer({ banner: welcome?.message || '' }).id !== 'ftpsrv') return welcome;
  for (let attempt = 0; attempt < 2; attempt++) {
    let reply;
    try { reply = await c.send('SELF'); }
    catch (error) {
      // An ftpsrv without the SELF command (before the toggle existed) does not decrypt.
      if (/^50[02]\b/.test(String(error?.message || ''))) return welcome;
      throw error;
    }
    const mode = selfModeFromReply(reply?.message || '');
    if (mode === 'raw') { log.info('[FTP] ftpsrv switched to raw transfers'); return welcome; }
    if (mode !== 'decrypted') break;
  }
  try { c.close(); } catch (_) {}
  throw Object.assign(new Error('ftpsrv could not be switched to raw transfers, so Chimera did not use it: copies must hold the console’s own files.'), { code: 'FTP_SELF_MODE_UNPROVEN' });
}
let client     = null;
let connected  = false;
let _lastCreds = null; // stored so dropped connections can be silently re-established
let connectionRevision = 0;
let _offline = false; // the console stopped answering: reads fail at once until it is back

// Promise-chaining mutex — basic-ftp rejects concurrent operations on the same client.
// All public functions that use the singleton `client` must go through withLock().
let _lock = Promise.resolve();

function withLock(fn) {
  const p = _lock.then(fn);
  _lock = p.catch(() => {}); // keep chain alive even when fn rejects
  return p;
}

/**
 * Must be called from inside withLock().
 * Silently re-establishes the FTP control connection when the PS5's FTPD has
 * closed it between transfers (e.g. idle timeout, post-transfer disconnect).
 * Only reconnects if we have stored credentials from a previous connect() call.
 */
async function _ensureActive() {
  if (_offline) {
    throw Object.assign(new Error('Your PS5 is offline. Chimera reconnects by itself when it is back.'), { code: 'CONSOLE_OFFLINE' });
  }
  if (client && !client.closed) {
    // Liveness check: PWD gets an instant response on a live connection.
    // Race against 5 s to detect half-open / silently-dropped control sockets —
    // basic-ftp's client.closed is NOT updated when the PS5 FTPD closes server-side,
    // so without this check every control-channel command would hang indefinitely.
    try {
      await Promise.race([
        client.pwd(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('liveness timeout')), 5000)),
      ]);
      return; // still live
    } catch (_) {
      log.warn('[FTP] Liveness check failed — forcing reconnect');
      try { client.close(); } catch (_e) {}
      client = null;
    }
  }
  if (!_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  log.warn('[FTP] Control connection dropped — auto-reconnecting…', { port: _lastCreds.port });
  if (client) { try { client.close(); } catch (_) {} }
  client = new ftp.Client(30000);
  client.ftp.verbose = false;
  await accessRaw(client, {
    host:     _lastCreds.host,
    port:     parseInt(_lastCreds.port) || 21,
    user:     _lastCreds.user     || 'anonymous',
    password: _lastCreds.password || '',
    secure:   false,
  });
  connected = true;
  log.info('[FTP] Auto-reconnected to PS5');
}

// ── SFO Parser ────────────────────────────────────────────────────────────────
// Parses PS5 param.sfo binary files to extract game metadata.
// SFO format: magic(4) + version(4) + key_table_off(4) + data_table_off(4) + num_entries(4)
// Followed by index table (16 bytes/entry), key table, and data table.

function parseSfo(buf) {
  const result = { title: '', game_id: '', version: '', content_id: '' };
  try {
    if (buf.length < 20 || buf.readUInt32LE(0) !== 0x46535000) return result; // "\0PSF"

    const keyOff  = buf.readUInt32LE(8);
    const dataOff = buf.readUInt32LE(12);
    const count   = buf.readUInt32LE(16);

    for (let i = 0; i < count; i++) {
      const e       = 20 + i * 16;
      const kOff    = buf.readUInt16LE(e);
      const fmt     = buf.readUInt16LE(e + 2);
      const dataLen = buf.readUInt32LE(e + 4);
      const dOff    = buf.readUInt32LE(e + 12);

      // Read null-terminated key
      let kEnd = keyOff + kOff;
      while (kEnd < buf.length && buf[kEnd] !== 0) kEnd++;
      const key = buf.slice(keyOff + kOff, kEnd).toString('utf8');

      // Read value
      const dStart = dataOff + dOff;
      let value = '';
      if (fmt === 0x0204 || fmt === 0x0004) {
        value = buf.slice(dStart, dStart + dataLen).toString('utf8').replace(/\0/g, '').trim();
      } else if (fmt === 0x0404) {
        value = buf.readUInt32LE(dStart).toString();
      }

      if (key === 'TITLE')                   result.title      = value;
      if (key === 'TITLE_ID')                result.game_id    = value;
      if (key === 'VERSION' || key === 'APP_VER') result.version = value;
      if (key === 'CONTENT_ID')              result.content_id = value;
    }
  } catch (e) {
    log.warn('[FTP] SFO parse error:', e.message);
  }
  return result;
}

// ── Download to buffer ────────────────────────────────────────────────────────

async function downloadToBuffer(c, remotePath, maxBytes = Infinity) {
  const chunks   = [];
  let size = 0;
  const writable = new stream.Writable({
    write(chunk, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) return cb(new Error('Download exceeds its size limit.'));
      chunks.push(Buffer.from(chunk)); cb();
    },
  });
  await c.downloadTo(writable, remotePath);
  return Buffer.concat(chunks);
}

// ── Connection ────────────────────────────────────────────────────────────────

// Quick TCP check, so an offline PS5 fails in about a second instead of one FTP timeout per port.
function probePort(host, port, timeoutMs = 1500) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    const done = open => { socket.destroy(); resolve(open); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function connect({ host, port, user, password }) {
  connectionRevision++;
  _offline = false;
  if (client) { try { client.close(); } catch (_) {} }
  _lock = Promise.resolve(); // reset lock — discard any queued ops for the old client

  // 30-second idle timeout. basic-ftp applies this to the data socket too, so it only
  // fires when NO bytes have flowed for 30s — i.e. a truly stalled connection.
  // During an active transfer the socket is continuously receiving/sending, so this
  // timer resets on every chunk and never fires while data is moving.
  client = new ftp.Client(30000);
  client.ftp.verbose = false;

  await accessRaw(client, {
    host,
    port:     parseInt(port)  || 21,
    user:     user            || 'anonymous',
    password: password        || '',
    secure:   false,
  });

  _lastCreds = { host, port, user, password };
  connected  = true;
  log.info(`[FTP] Connected to ${host}:${port}`);
}

// Marks the console as gone. The credentials stay, so the connection service can bring it back.
function setOffline(offline) {
  _offline = Boolean(offline);
  if (!_offline) return;
  connectionRevision++;
  connected = false;
  if (client) { try { client.close(); } catch (_) {} client = null; }
  _lock = Promise.resolve();
}

async function disconnect() {
  connectionRevision++;
  _offline = false;
  if (client) { client.close(); client = null; }
  connected  = false;
  _lastCreds = null; // clear creds so _ensureActive won't reconnect after explicit disconnect
  _lock = Promise.resolve();
  log.info('[FTP] Disconnected');
}

function isConnected() {
  return connected && client != null && !client.closed;
}

/** True if we have stored credentials that _ensureActive() can use to reconnect. */
function hasCredentials() {
  return _lastCreds !== null;
}

function connectionIdentity() {
  return _lastCreds ? { host: String(_lastCreds.host || ''), port: Number(_lastCreds.port) || 21 } : null;
}

// ── Game Scanner ──────────────────────────────────────────────────────────────
// PS5 FTPD typically exposes game folders under /mnt/sandbox/pfsmnt/
// Each game directory is named like PPSA#####-app0
let scanGeneration = 0;

// /mnt/ext0/user/app/ is the PS5 extended storage, where PS4 games are usually installed.
const SCAN_PATHS = Object.freeze([
  '/mnt/sandbox/pfsmnt/',
  '/user/app/',
  '/mnt/data/app/',
  '/mnt/ext0/user/app/',
]);

async function scanGames(onProgress, customPaths, { onRootProgress } = {}) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    const c = client;
    const pathsToScan = (customPaths && customPaths.length > 0)
      ? customPaths.map(p => p.endsWith('/') ? p : p + '/')
      : SCAN_PATHS;
    const startedAt = new Date();
    const coverage = [];
    const games = [];
    const generation = ++scanGeneration;

    for (const basePath of pathsToScan) {
      const normalizedRoot = basePath.endsWith('/') ? basePath : `${basePath}/`;
      const rootEntry = {
        root: normalizedRoot,
        coverage_state: 'inaccessible',
        started_at: new Date().toISOString(),
        observed_games: 0,
        observed_game_ids: [],
      };
      coverage.push(rootEntry);
      const rootProgress = () => onRootProgress?.({ rootIndex: coverage.length, rootCount: pathsToScan.length, items: games.length });
      rootProgress();

      const inspected = await inspectFtpScanRoot(c, normalizedRoot);
      rootEntry.coverage_state = inspected.coverageState;
      rootEntry.namespace_state = inspected.namespaceState;
      rootEntry.coverage_evidence = inspected.evidence;
      if (inspected.evidenceRoot) rootEntry.evidence_root = inspected.evidenceRoot;
      if (inspected.missingSegment) rootEntry.missing_segment = inspected.missingSegment;
      if (inspected.directError) rootEntry.direct_error = inspected.directError;
      if (inspected.error) rootEntry.last_error = inspected.error;
      if (inspected.coverageState !== 'complete') { rootProgress(); continue; }
      const list = inspected.entries;

      for (const item of list) {
        if (item.type !== ftp.FileType.Directory) continue;

        // Match title ID pattern anywhere in the folder name
        // e.g. "PPSA03644-app", "PPSA03644", "Two Point Campus 01.029 PPSA03644"
        const match = item.name.match(/([A-Z]{4}\d{5})/);
        if (!match) continue;

        const ftpPath = normalizedRoot + item.name;
        const game = {
          game_id: match[1],
          title: match[1],
          content_id:  '',
          size:        item.size || 0,
          ftp_path:    ftpPath,
          scan_root:   normalizedRoot,
          last_scanned: startedAt.toISOString(),
        };

        // Enrich from param.sfo/param.json in the install folder, then from the console appmeta stores.
        for (const candidate of metadataCandidates(game.game_id, ftpPath)) {
          try {
            const buf = await downloadToBuffer(c, candidate.path);
            const meta = candidate.kind === 'json' ? parseParamJson(buf) : parseSfo(buf);
            if (!meta.title) continue;
            game.title = meta.title;
            if (meta.version)    game.version    = meta.version;
            if (meta.content_id) game.content_id = meta.content_id;
            if (meta.game_id)    game.game_id    = meta.game_id;
            break;
          } catch (_) {}
        }

        games.push(game);
        rootEntry.observed_games += 1;
        rootEntry.observed_game_ids.push(game.game_id);
        if (onProgress) onProgress({ current: games.length, game });
      }
      rootProgress();
    }

    const completedAt = new Date();
    const result = {
      scan_id: `ftp-${generation}-${completedAt.getTime()}`,
      generation,
      provider: 'ftp',
      started_at: startedAt.toISOString(),
      completed_at: completedAt.toISOString(),
      root_coverage: coverage,
      games,
      count: games.length,
    };
    log.info(`[FTP] Scan complete — found ${games.length} games`);
    return result;
  }); // end withLock
}

// ── Internal transfer helpers (accept explicit client) ────────────────────────

async function _downloadFileWith(c, remotePath, localPath, onProgress, startAt = 0, hooks = {}) {
  if (hooks.onPlan) {
    let size = null;
    try { size = await c.size(remotePath); } catch (_) {}
    if (size !== null) await hooks.onPlan({ neededBytes: Math.max(0, size - (Number(startAt) || 0)) });
  }
  const stopped = trackProgressSafely(c, info => { if (onProgress) onProgress(info); });
  try {
    await c.downloadTo(localPath, remotePath, Math.max(0, Number(startAt) || 0));
    if (stopped()) throw stopped();
  } catch (error) {
    throw stopped() || error;
  } finally {
    c.trackProgress();
  }
}

// Ensure every component of a remote path exists by issuing MKD for each level.
// MKD is safe to call on existing dirs — PS5 FTPD returns 550 which sendIgnoringError swallows.
async function _ensureRemoteDir(c, remoteDir) {
  const parts = remoteDir.replace(/^\/+/, '').split('/');
  let current = '';
  for (const part of parts) {
    if (!part) continue;
    current += '/' + part;
    try { await c.sendIgnoringError('MKD ' + current); } catch (_) {}
  }
}

async function _uploadFileWith(c, localPath, remotePath, onProgress) {
  // Ensure the remote parent directory exists before uploading.
  const remoteDir = remotePath.lastIndexOf('/') > 0
    ? remotePath.substring(0, remotePath.lastIndexOf('/'))
    : '';
  if (remoteDir) await _ensureRemoteDir(c, remoteDir);
  // basic-ftp's trackProgress does not include the file size in its callback,
  // so we stat it upfront and inject it into every progress event ourselves.
  let fileSize = 0;
  try { fileSize = fs.statSync(localPath).size; } catch (_) {}
  const stopped = trackProgressSafely(c, info => { if (onProgress) onProgress({ ...info, size: fileSize }); });
  // The SHA-256 of exactly the bytes sent, so a caller can prove the upload without reading the
  // local file again (on a USB 2 game disk every extra full read of a large .pkg costs minutes).
  const digest = crypto.createHash('sha256'); let bytes = 0;
  const source = fs.createReadStream(localPath, { highWaterMark: 1024 * 1024 });
  const hashed = new stream.Transform({ transform(chunk, _encoding, done) { digest.update(chunk); bytes += chunk.length; done(null, chunk); } });
  source.on('error', error => hashed.destroy(error));
  try {
    await c.uploadFrom(source.pipe(hashed), remotePath);
    if (stopped()) throw stopped();
  } catch (error) {
    throw stopped() || error;
  } finally {
    source.destroy();
    c.trackProgress();
  }
  // A dropped data connection can leave a shorter file on the PS5 without an error. Compare the size
  // the console reports; a server that cannot report a size is not treated as a mismatch.
  const remoteSize = await _remoteFileSize(c, remotePath);
  if (remoteSize !== null && remoteSize !== fileSize) {
    throw Object.assign(new Error(`Upload incomplete: the PS5 has ${remoteSize} of ${fileSize} bytes.`), { code: 'FTP_SIZE_MISMATCH' });
  }
  return { algorithm: 'sha256', sha256: digest.digest('hex'), bytes };
}

// basic-ftp calls the progress handler from a bare setInterval, so an error thrown there would take
// the whole server down. Remember it, close the connection so the transfer stops, and let the awaited
// transfer report it.
function trackProgressSafely(c, handler) {
  let failure = null;
  c.trackProgress(info => {
    if (failure) return;
    try { handler(info); } catch (error) {
      failure = error;
      try { c.close(); } catch (_) {}
    }
  });
  return () => failure;
}

const COMMAND_TIMEOUT_MS = 30_000;
const TRANSFER_IDLE_TIMEOUT_MS = 60_000;

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// Fails a transfer only when no byte has moved for idleMs. basic-ftp's tracker also fires without
// progress, so a repeated byte count does not count as life.
function createStallWatchdog(idleMs) {
  let timer = null;
  let lastBytes = -1;
  let rejectStall = () => {};
  const stalled = new Promise((_, reject) => { rejectStall = reject; });
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => rejectStall(new Error('upload stalled')), idleMs);
  };
  arm();
  return {
    stalled,
    touch(bytes) { if (bytes !== lastBytes) { lastBytes = bytes; arm(); } },
    stop() { clearTimeout(timer); },
  };
}

// The size the console reports for a file in the current directory, or null when it cannot say.
async function _remoteFileSize(c, name) {
  try { return await withTimeout(c.size(name), 10_000, 'SIZE timeout'); } catch (_) { return null; }
}

// FTP 5xx replies (550 no access, 552 storage full, 553 bad name) and a full local disk are
// permanent: retrying repeats the same refusal. 4xx replies and network errors stay retryable.
function permanentTransferError(error) {
  const code = error?.code;
  return (typeof code === 'number' && code >= 500 && code < 600) || ['ENOSPC', 'EDQUOT', 'NOT_ENOUGH_SPACE'].includes(code);
}

// A partial directory transfer must never be recorded as a backup or a completed upload.
function incompleteTransfer(direction, failed) {
  return Object.assign(new Error(`${direction} incomplete: ${failed.length} item(s) failed (${failed.slice(0, 3).map(item => item.path).join(', ')}).`),
    { code: 'FTP_TRANSFER_INCOMPLETE', failed });
}

// Upload an entire directory's contents into a remote directory (recursive).
// Fires onProgress({ file, bytesOverall, filesDone, filesTotal }) for each file.
// hooks: { onStart({ count, totalBytes }), onRetry({ rel, attempt, maxAttempts, error }),
//          onFileFailed({ rel, attempts, error }), idleTimeoutMs }
// A retry only keeps bytes this run demonstrably sent. A file of the same size may be an older
// version, so anything else on the console is overwritten.
//
// APPROACH: flat scan → MKD pre-pass → per-file cd(absolute)+STOR(filename)
//   • No recursive CWD stack / no cdup() — a single failed CDUP can abort the
//     entire upload on PS5 FTPD (proven root cause of the "13 files" cutoff).
//   • Every file independently navigates to its target directory via absolute
//     CWD so a previous failure can never leave CWD in the wrong place.
//   • MKD pre-pass (sendIgnoringError) creates all subdirs before any transfer
//     starts so the cd() per file always lands in an existing directory.
async function _uploadDirectoryWith(c, localDir, remoteDir, onProgress, hooks = {}) {
  // ── Active client ref — refreshed on reconnect ─────────────────────────────
  // hooks._reconnect() (if provided) closes the stale client, reconnects, and
  // returns the fresh client object.  Callers (uploadDirectory / createClient)
  // supply this callback so we can recover from dead control-channel sockets
  // without leaking the reconnect logic into this general-purpose function.
  const _reconnect = hooks._reconnect || null;
  let ac = c; // "active client" — may be swapped after a reconnect
  const failed = [];
  const retryDelayMs = hooks.retryDelayMs ?? 1000;
  const idleTimeoutMs = hooks.idleTimeoutMs ?? TRANSFER_IDLE_TIMEOUT_MS;

  async function tryRefreshClient() {
    if (!_reconnect) return;
    try {
      try { ac.close(); } catch (_) {} // cancel any ghost operations on the stale client
      const fresh = await _reconnect();
      if (fresh) { ac = fresh; log.info('[FTP] uploadDirectory: client refreshed after error'); }
    } catch (_re) {
      log.warn(`[FTP] uploadDirectory: client refresh failed: ${_re.message}`);
    }
  }

  // ── PHASE 1: flat-scan local tree ──────────────────────────────────────────
  const allFiles = []; // { localFull, remoteFileDir, remoteFileName, rel }
  const allDirs  = new Set([remoteDir]);

  function scanLocal(localPath, remotePath) {
    let entries;
    try { entries = fs.readdirSync(localPath, { withFileTypes: true }); }
    catch (error) { failed.push({ path: localPath, error: error.message }); return; }
    for (const e of entries) {
      const localFull  = path.join(localPath, e.name);
      const remoteFull = remotePath + '/' + e.name;
      if (e.isDirectory()) {
        allDirs.add(remoteFull);
        scanLocal(localFull, remoteFull);
      } else {
        allFiles.push({
          localFull,
          remoteFileDir:  remotePath,
          remoteFileName: e.name,
          rel:            remoteFull.slice(remoteDir.length + 1),
        });
      }
    }
  }

  scanLocal(localDir, remoteDir);

  const filesTotal = allFiles.length;
  const totalBytes = allFiles.reduce((sum, { localFull }) => {
    try { return sum + fs.statSync(localFull).size; } catch (_) { return sum; }
  }, 0);

  log.info(`[FTP] uploadDirectory: localDir="${localDir}" remoteDir="${remoteDir}" filesFound=${filesTotal} dirs=${allDirs.size}`);

  try { hooks.onStart?.({ count: filesTotal, totalBytes }); } catch (_) {}

  // ── PHASE 2: pre-create all remote directories (shallow-first) ─────────────
  // Wrap in a 10-second race: a hung MKD means the control channel is dead.
  // If it times out, tryRefreshClient reconnects before the upload loop starts.
  const sortedDirs = [...allDirs].sort((a, b) => a.split('/').length - b.split('/').length);
  log.info(`[FTP] MKD pre-pass for ${sortedDirs.length} dirs`);
  for (const dir of sortedDirs) {
    for (let mkdAttempt = 1; mkdAttempt <= 2; mkdAttempt++) {
      try {
        await Promise.race([
          ac.sendIgnoringError('MKD ' + dir),
          new Promise((_, rej) => setTimeout(() => rej(new Error('MKD timeout')), 10000)),
        ]);
        break; // success
      } catch (mkdErr) {
        log.warn(`[FTP] MKD attempt ${mkdAttempt}/2 threw: ${dir} — ${mkdErr.message}`);
        if (mkdAttempt < 2) await tryRefreshClient();
      }
    }
  }

  // ── PHASE 3: upload files — each one navigates its own absolute remote dir ──
  // basic-ftp has no command-level timeout on the control channel; a half-open TCP
  // socket causes CWD / STOR to hang forever. CWD gets a fixed limit and the transfer
  // an idle limit, so a large file may take as long as it keeps moving. On timeout
  // (or any other network error) we refresh the client so the retry gets a clean
  // connection, and the retry continues from the size the console reports.
  let filesDone = 0;
  const MAX_RETRIES = 3;

  // ── PHASE 3: parallel file upload worker pool ─────────────────────────────
  // hooks.fileConcurrency workers each own a separate FTP connection and consume
  // from a shared queue so N files transfer simultaneously. fileConcurrency=1
  // gives the same sequential behaviour as before.
  const fileQueue = [...allFiles]; // workers consume via .shift() — safe in single-threaded JS

  // Primary slot uses `ac` (already live after Phase 2).
  // Extra slots get fresh raw basic-ftp Client objects from the hook.
  const workerStates = [{ ac, isExtra: false }];
  const fileConcurrency = Math.max(1, hooks.fileConcurrency || 1);
  if (fileConcurrency > 1 && hooks._createWorkerClient) {
    for (let i = 1; i < fileConcurrency; i++) {
      try {
        const raw = await hooks._createWorkerClient();
        workerStates.push({ ac: raw, isExtra: true });
      } catch (e) {
        log.warn(`[FTP] File worker ${i} connect failed — skipping: ${e.message}`);
      }
    }
  }

  async function runFileWorker(state) {
    while (true) {
      const item = fileQueue.shift();
      if (!item) return; // queue exhausted
      const { localFull, remoteFileDir, remoteFileName, rel } = item;
      let currentFileSize = 0;
      try { currentFileSize = fs.statSync(localFull).size; } catch (_) {}
      log.info(`[FTP] Uploading [${filesDone + 1}/${filesTotal}] "${rel}" → cd("${remoteFileDir}") + STOR "${remoteFileName}"`);
      let sentThisRun = 0;
      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        let watchdog = null;
        let resumeAt = 0;
        const stopped = trackProgressSafely(state.ac, info => {
          watchdog?.touch(info.bytes);
          sentThisRun = Math.max(sentThisRun, resumeAt + (info.bytes || 0));
          if (onProgress) onProgress({ file: rel, filesDone: filesDone + 1, filesTotal, currentFileSize, ...info });
        });
        try {
          // Absolute CWD + filename-only STOR — only reliable combo on PS5 FTPD.
          await withTimeout(state.ac.cd(remoteFileDir), COMMAND_TIMEOUT_MS, 'CWD timeout');
          if (attempt > 1 && sentThisRun > 0) {
            const existing = await _remoteFileSize(state.ac, remoteFileName);
            if (existing === currentFileSize && sentThisRun >= currentFileSize) {
              log.info(`[FTP] "${rel}" already complete on the console (${existing} bytes)`);
              break;
            }
            // The last attempt sends the whole file, for a server without working append.
            if (existing > 0 && existing <= sentThisRun && existing < currentFileSize && attempt < MAX_RETRIES) resumeAt = existing;
          }
          watchdog = createStallWatchdog(idleTimeoutMs);
          await Promise.race([
            resumeAt
              ? state.ac.appendFrom(hooks.limiter ? fs.createReadStream(localFull, { start: resumeAt }).pipe(hooks.limiter.stream()) : localFull, remoteFileName, hooks.limiter ? {} : { localStart: resumeAt })
              : state.ac.uploadFrom(hooks.limiter ? fs.createReadStream(localFull).pipe(hooks.limiter.stream()) : localFull, remoteFileName),
            watchdog.stalled,
          ]);
          if (stopped()) throw stopped();
          if (resumeAt && await _remoteFileSize(state.ac, remoteFileName) !== currentFileSize) {
            throw new Error('size mismatch after resume');
          }
          break; // success
        } catch (uploadErr) {
          if (stopped()) throw stopped();
          if (uploadErr.message === 'Cancelled') throw uploadErr;
          log.warn(`[FTP] attempt ${attempt}/${MAX_RETRIES} FAILED for "${rel}": ${uploadErr.message}`);
          // A permanent refusal (FTP 5xx, a full disk) fails the same way every time: stop at once.
          if (permanentTransferError(uploadErr)) {
            try { hooks.onFileFailed?.({ rel, attempts: attempt, error: uploadErr.message }); } catch (_) {}
            failed.push({ path: rel, error: uploadErr.message });
            break;
          }
          if (state.isExtra && hooks._createWorkerClient) {
            // Replace this extra worker's client with a fresh connection.
            try { state.ac.close(); } catch (_) {}
            try { state.ac = await hooks._createWorkerClient(); } catch (re) {
              log.warn(`[FTP] Extra worker reconnect failed: ${re.message}`);
            }
          } else {
            // Primary client: use the shared reconnect hook (updates outer `ac`).
            await tryRefreshClient();
            state.ac = ac;
          }
          if (attempt < MAX_RETRIES) {
            try { hooks.onRetry?.({ rel, attempt, maxAttempts: MAX_RETRIES, error: uploadErr.message }); } catch (_) {}
            await new Promise(r => setTimeout(r, attempt * retryDelayMs));
          } else {
            try { hooks.onFileFailed?.({ rel, attempts: MAX_RETRIES, error: uploadErr.message }); } catch (_) {}
            log.error(`[FTP] Giving up on "${rel}" after ${MAX_RETRIES} attempts: ${uploadErr.message}`);
            // Keep uploading the rest, then fail the whole directory below.
            failed.push({ path: rel, error: uploadErr.message });
          }
        } finally {
          watchdog?.stop();
          state.ac.trackProgress();
        }
      }
      filesDone++;
    }
  }

  try {
    await Promise.all(workerStates.map(s => runFileWorker(s)));
  } finally {
    // Close extra worker connections — primary is managed by the caller.
    for (const s of workerStates) {
      if (s.isExtra) try { s.ac.close(); } catch (_) {}
    }
  }

  // Final progress event so UI shows the completed count.
  if (onProgress && filesTotal > 0) {
    try { onProgress({ file: '', filesDone: filesTotal, filesTotal, bytes: 0, bytesOverall: 0 }); } catch (_) {}
  }

  log.info(`[FTP] uploadDirectory done — ${filesDone - failed.length}/${filesTotal} file(s) to ${remoteDir}`);
  if (failed.length) throw incompleteTransfer('Upload', failed);
}

// For a connection that works with full paths only (a transfer's own connection): enter the folder,
// then list it. See listDirectoryWithCwd for why a listing never names the folder.
async function _listNamed(c, remoteDir) {
  await c.cd(remoteDir);
  return c.list();
}
const MAX_WALK_DEPTH = 64;
const MAX_WALK_FILES = 500000;
// Every file below a remote directory. Unlike a download's walk this fails on an unreadable folder,
// because a backup's completeness depends on it.
async function _inventoryDirectoryWith(c, remoteDir) {
  const files = [];
  async function visit(directory, relBase, depth) {
    // A real folder tree ends. A server that answers with the wrong folder must not keep this walking.
    if (depth > MAX_WALK_DEPTH || files.length > MAX_WALK_FILES) throw Object.assign(new Error('The folder on the PS5 could not be read completely.'), { code: 'FTP_WALK_LIMIT' });
    for (const entry of await _listNamed(c, directory)) {
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.type === ftp.FileType.Directory) await visit(`${directory}/${entry.name}`, rel, depth + 1);
      else files.push({ rel, size: entry.size || 0, modifiedAt: entry.rawModifiedAt || null });
    }
  }
  await visit(remoteDir, '', 0);
  return files;
}

// Download an entire remote directory tree into a local directory (recursive).
// Fires onProgress({ file, filesDone, filesTotal, bytes, bytesOverall }) for each chunk.
// Writes a download to disk and hashes the same bytes on the way, so a backup does not have to read
// the file back twice. Used only for files received whole in one go.
async function _downloadHashedTo(c, localPath, remotePath, limiter = null) {
  const handle = await fs.promises.open(localPath, 'w');
  const hash = crypto.createHash('sha256');
  const sink = new stream.Writable({
    write(chunk, _encoding, done) {
      (async () => {
        if (limiter) await limiter.take(chunk.length);
        let offset = 0;
        while (offset < chunk.length) offset += (await handle.write(chunk, offset, chunk.length - offset)).bytesWritten;
        hash.update(chunk);
      })().then(() => done(), done);
    },
  });
  try { await c.downloadTo(sink, remotePath, 0); } finally { await handle.close(); }
  return hash.digest('hex');
}

// A download to a file through an optional bandwidth limiter (src/core/bandwidth-limit.js); without
// one it is the plain basic-ftp download.
async function _downloadLimited(c, localPath, remotePath, startAt, limiter) {
  if (!limiter) return c.downloadTo(localPath, remotePath, startAt);
  const handle = await fs.promises.open(localPath, startAt > 0 ? 'r+' : 'w');
  let position = startAt;
  const sink = new stream.Writable({
    write(chunk, _encoding, done) {
      (async () => {
        await limiter.take(chunk.length);
        let offset = 0;
        while (offset < chunk.length) { const { bytesWritten } = await handle.write(chunk, offset, chunk.length - offset, position); offset += bytesWritten; position += bytesWritten; }
      })().then(() => done(), done);
    },
  });
  try { await c.downloadTo(sink, remotePath, startAt); } finally { await handle.close(); }
}

async function _downloadDirectoryWith(c, remoteDir, localDir, onProgress, hooks = {}) {
  const failed = [];
  // Walk the remote tree first so we know the total file count upfront.
  async function collectRemoteFiles(rDir, relBase) {
    let list;
    try { list = await _listNamed(c, rDir); } catch (error) { failed.push({ path: rDir, error: error.message }); return []; }
    const out = [];
    for (const entry of list) {
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.type === ftp.FileType.Directory) {
        out.push(...await collectRemoteFiles(`${rDir}/${entry.name}`, rel));
      } else {
        out.push({ remotePath: `${rDir}/${entry.name}`, rel, size: entry.size || 0 });
      }
    }
    return out;
  }

  // A caller that already listed the tree (a verified backup does) passes it, so the console is not
  // walked a second time with a data connection per folder.
  const files = Array.isArray(hooks.files)
    ? hooks.files.map(file => ({ remotePath: `${remoteDir}/${file.rel}`, rel: file.rel, size: Number(file.size) || 0 }))
    : await collectRemoteFiles(remoteDir, '');
  if (hooks.onPlan) {
    const neededBytes = files.reduce((total, { rel, size }) => {
      let existing = 0;
      try { existing = fs.statSync(path.join(localDir, ...rel.split('/'))).size; } catch (_) {}
      return total + Math.max(0, size - existing);
    }, 0);
    await hooks.onPlan({ neededBytes });
  }
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  let filesDone    = 0;
  let filesFailed  = 0;
  let bytesOverall = 0; // bytes of finished files
  const inFlight = new Map(); // rel -> bytes of a file still downloading
  const progressBytes = () => bytesOverall + [...inFlight.values()].reduce((sum, bytes) => sum + bytes, 0);

  // Several files at once over extra connections (hooks.fileConcurrency, hooks._createWorkerClient);
  // each file still goes over one connection. Without the hooks this is the old single loop.
  const clients = [c];
  const concurrency = Math.max(1, Math.min(4, Number(hooks.fileConcurrency) || 1));
  if (concurrency > 1 && typeof hooks._createWorkerClient === 'function') {
    for (let index = 1; index < concurrency && index < files.length; index++) {
      try { clients.push(await hooks._createWorkerClient()); }
      catch (error) { log.warn(`[FTP] downloadDirectory: extra connection ${index} failed, continuing with fewer — ${error.message}`); }
    }
  }
  const queue = [...files];

  async function downloadOne(cc, { remotePath, rel, size }) {
    // Build the local path, converting forward-slash separators to OS separators.
    const localPath = path.join(localDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(localPath), { recursive: true });

    let startAt = 0;
    try {
      const existing = fs.statSync(localPath).size;
      if (size > 0 && existing === size) {
        bytesOverall += size;
        filesDone++;
        if (onProgress) onProgress({ file: rel, filesDone, filesTotal: files.length, bytes: size, currentFileSize: size, bytesOverall: progressBytes(), totalBytes });
        return;
      }
      if (existing > 0 && (size <= 0 || existing < size)) startAt = existing;
    } catch (_) {}
    inFlight.set(rel, startAt);
    const stopped = trackProgressSafely(cc, info => {
      inFlight.set(rel, startAt + (info.bytes || 0));
      if (onProgress) onProgress({
        file:         rel,
        filesDone:    filesDone + 1,
        filesTotal:   files.length,
        bytes:        startAt + (info.bytes || 0),
        currentFileSize: size,
        bytesOverall: progressBytes(),
        totalBytes,
      });
    });
    try {
      try {
        if (!startAt && hooks.onFileDigest) hooks.onFileDigest(rel, await _downloadHashedTo(cc, localPath, remotePath, hooks.limiter));
        else await _downloadLimited(cc, localPath, remotePath, startAt, hooks.limiter);
      } catch (resumeErr) {
        // A server may refuse to continue a file (REST). Then this file starts over.
        if (!startAt || !/^5[0-9][0-9] /.test(String(resumeErr.message))) throw resumeErr;
        log.warn(`[FTP] downloadDirectory: resume refused for ${rel}, starting over — ${resumeErr.message}`);
        startAt = 0;
        if (hooks.onFileDigest) hooks.onFileDigest(rel, await _downloadHashedTo(cc, localPath, remotePath, hooks.limiter));
        else await _downloadLimited(cc, localPath, remotePath, 0, hooks.limiter);
      }
      if (stopped()) throw stopped();
    } catch (dlErr) {
      if (stopped()) throw stopped();
      filesFailed++;
      failed.push({ path: rel, error: dlErr.message });
      log.warn(`[FTP] downloadDirectory: skipping ${rel} — ${dlErr.message}`);
    } finally {
      cc.trackProgress(); // clear tracker between files
      inFlight.delete(rel);
    }
    bytesOverall += size;
    filesDone++;
  }

  try {
    await Promise.all(clients.map(async cc => { for (let item = queue.shift(); item; item = queue.shift()) await downloadOne(cc, item); }));
  } finally {
    for (const extra of clients.slice(1)) { try { extra.close(); } catch (_) {} }
  }

  // Fire a final progress event so the UI reflects the true completed count
  if (onProgress && files.length > 0) {
    try { onProgress({ file: '', filesDone: files.length, filesTotal: files.length, bytes: 0, bytesOverall: progressBytes(), totalBytes }); } catch (_) {}
  }

  log.info(`[FTP] downloadDirectory done — ${filesDone - filesFailed}/${files.length} file(s) from ${remoteDir}${filesFailed ? `, ${filesFailed} skipped` : ''}`);
  if (failed.length) throw incompleteTransfer('Download', failed);
}

// ── Public transfer API (uses singleton client) ───────────────────────────────

async function hashRemoteFile(remotePath, options) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP.');
  return withLock(async () => { await _ensureActive(); return hashRemoteFileWith(client,remotePath,options); });
}

// Reads `length` bytes at `offset` (REST + RETR). Stopping a transfer early leaves the control
// channel in an unknown state, so the client is closed and _ensureActive() reconnects next time.
async function _readRemoteRange(remotePath, offset, length) {
  await _ensureActive();
  const chunks = []; let received = 0, complete = false;
  const sink = new stream.Writable({ write(chunk, _encoding, done) {
    if (complete) return done();
    const part = chunk.subarray(0, Math.min(chunk.length, length - received));
    chunks.push(Buffer.from(part)); received += part.length;
    if (received >= length) { complete = true; this.destroy(new Error('range-complete')); }
    done();
  } });
  try { await client.downloadTo(sink, remotePath, offset); }
  catch (error) { if (!complete) throw error; }
  finally { if (complete) { try { client.close(); } catch (_) { /* already closed */ } client = null; } }
  return Buffer.concat(chunks);
}

async function sampleRemoteFile(remotePath, options) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP.');
  return withLock(() => sampleRemoteFileWith({ ...options,
    size: async () => { await _ensureActive(); return client.size(remotePath); },
    readRange: (offset, length) => _readRemoteRange(remotePath, offset, length) }));
}

async function downloadFile(remotePath, localPath, onProgress, startAt = 0, hooks = {}) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    return _downloadFileWith(client, remotePath, localPath, onProgress, startAt, hooks);
  });
}

// Fetch only the first `maxBytes` of a remote file.  Used to grab enough of a
// webm clip to decode the first video frame without downloading the full file.
// After the partial download the control channel is in an unknown state so the
// client is force-closed; _ensureActive() will reconnect on the next operation.
async function downloadPartialFile(remotePath, localPath, maxBytes) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();

    let bytesWritten  = 0;
    let limitReached  = false;
    const fileStream  = fs.createWriteStream(localPath);

    const limiter = new stream.Writable({
      write(chunk, _enc, cb) {
        if (limitReached) { cb(); return; }
        const remaining = maxBytes - bytesWritten;
        const slice     = chunk.length <= remaining ? chunk : chunk.slice(0, remaining);
        bytesWritten   += slice.length;
        fileStream.write(slice, () => {
          if (bytesWritten >= maxBytes) {
            limitReached = true;
            fileStream.end();
            // Destroy triggers an error in basic-ftp which aborts the data transfer.
            // We intentionally swallow that error below.
            this.destroy(new Error('partial-limit-reached'));
          }
          cb();
        });
      },
      final(cb) { fileStream.end(cb); },
    });

    try {
      await client.downloadTo(limiter, remotePath);
    } catch (err) {
      if (!limitReached) {
        // Unexpected error — surface it
        try { fileStream.destroy(); } catch (_) {}
        throw err;
      }
      // Intentional abort — fall through
    } finally {
      // Always force-reconnect after a partial download so the next FTP
      // operation gets a clean control channel via _ensureActive().
      try { client.close(); } catch (_) {}
      client = null;
    }

    // Wait for the file write to flush if not already closed
    if (!fileStream.writableFinished && !fileStream.closed && !fileStream.destroyed) {
      await new Promise((res, rej) => {
        fileStream.once('finish', res);
        fileStream.once('error',  rej);
        if (!fileStream.writableEnded) fileStream.end();
      });
    }
  });
}

async function uploadFile(localPath, remotePath, onProgress) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    return _uploadFileWith(client, localPath, remotePath, onProgress);
  });
}

async function uploadDirectory(localDir, remoteDir, onProgress, hooks) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    // Provide a reconnect callback so _uploadDirectoryWith can recover mid-upload
    // from a dropped control-channel socket without hanging the whole queue.
    const _reconnect = async () => {
      await _ensureActive(); // reconnects singleton `client` if needed
      return client;
    };
    return _uploadDirectoryWith(client, localDir, remoteDir, onProgress, { ...hooks, _reconnect });
  });
}

async function downloadDirectory(remoteDir, localDir, onProgress, hooks = {}) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    return _downloadDirectoryWith(client, remoteDir, localDir, onProgress, hooks);
  });
}

async function inventoryDirectory(remoteDir) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    return _inventoryDirectoryWith(client, remoteDir);
  });
}

async function listRemote(remotePath) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    try {
      const list = await listDirectoryWithCwd(client, remotePath);
      return list
        .filter(f => f.type === ftp.FileType.File)
        .map(f => ({ name: f.name, size: f.size || 0 }));
    } catch (e) {
      log.warn(`[FTP] listRemote failed for ${remotePath}: ${e.message}`);
      return [];
    }
  });
}

async function deleteRemote(remotePath) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    await client.remove(remotePath);
    log.info(`[FTP] Deleted remote file: ${remotePath}`);
  });
}

const _listEntry = entry => ({ name: entry.name, size: entry.size || 0, isDirectory: entry.type === ftp.FileType.Directory, modified: entry.rawModifiedAt || '' });
// Unlike listRemote this reports a failed listing, so "absent" can never come from an error.
async function listEntries(remotePath) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => { await _ensureActive(); return (await listDirectoryWithCwd(client, remotePath)).map(_listEntry); });
}
// 2026-11-17 live: the PS5's ftpsrv answers FEAT with MLSD but not MLST, so basic-ftp lists with LIST, whose
// dates lack the year and the seconds. A drive's format stamp needs both; this one listing asks for MLSD and
// fails, rather than falling back to LIST, when the server cannot give it.
async function listEntryFacts(remotePath) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    const saved = client.availableListCommands;
    client.availableListCommands = ['MLSD'];
    try { return (await listDirectoryWithCwd(client, remotePath)).map(_listEntry); }
    finally { client.availableListCommands = saved; }
  });
}
async function setRemoteMode(remotePath, mode) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => { await _ensureActive(); await client.send(`SITE CHMOD ${mode} ${remotePath}`); });
}
async function ensureRemoteDir(remotePath) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => { await _ensureActive(); await _ensureRemoteDir(client, remotePath); });
}

async function renameRemote(sourcePath, destinationPath) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    await client.rename(sourcePath, destinationPath);
    log.info(`[FTP] Renamed remote path: ${sourcePath} -> ${destinationPath}`);
    return { ok: true, sourcePath, destinationPath };
  });
}

// ── FTP directory browser ─────────────────────────────────────────────────────

async function removeDir(remotePath) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    await client.removeDir(remotePath);
    log.info(`[FTP] Removed directory: ${remotePath}`);
  });
}

// Some PS5 FTP servers answer a listing that names a folder with the folder they are in (ftpsrv does
// so for `LIST -a <path>`, measured 2026-11-13: it returned the root). Entering the folder first makes
// the answer unambiguous, so every listing of a named folder goes through here.
async function listDirectoryWithCwd(ftpClient, remotePath) {
  const previousPath = await ftpClient.pwd();
  let primaryError = null;
  try {
    await ftpClient.cd(remotePath);
    return await ftpClient.list();
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      await ftpClient.cd(previousPath);
    } catch (restoreError) {
      if (!primaryError) throw restoreError;
      log.warn(`[FTP] Failed to restore working directory after list error: ${restoreError.message}`);
    }
  }
}

async function listDir(remotePath) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    try {
      // Some PS5 FTP payloads accept `LIST <path>` but still return the current
      // directory. An exact CWD makes the requested directory unambiguous; the
      // singleton mutex prevents another operation observing the temporary cwd.
      const list = await listDirectoryWithCwd(client, remotePath);
      return list
        .map(f => ({
          name:       f.name,
          isDir:      f.type === ftp.FileType.Directory,
          isFile:     f.type === ftp.FileType.File,
          isSymbolicLink: f.type === ftp.FileType.SymbolicLink,
          size:       f.size || 0,
          modifiedAt: f.modifiedAt || null,  // Date | null
        }))
        .sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
    } catch (e) {
      log.info(`[FTP] listDir failed for ${remotePath}: ${e.message}`);
      throw e;
    }
  });
}

// ── Raw client factory (for parallel file workers inside _uploadDirectoryWith) ──
// Returns the raw basic-ftp Client object so _uploadDirectoryWith can use
// cd / uploadFrom / trackProgress directly. Caller must call .close() when done.
async function createRawClient({ host, port, user, password }) {
  const c = new ftp.Client(30000);
  c.ftp.verbose = false;
  await accessRaw(c, {
    host,
    port:     parseInt(port) || 21,
    user:     user           || 'anonymous',
    password: password       || '',
    secure:   false,
  });
  log.info(`[FTP] Raw worker client connected to ${host}:${port}`);
  return c;
}

// ── Extra client factory (for concurrent transfer slots) ──────────────────────
// Creates a new, independently-connected FTP client from the provided credentials.
// Callers are responsible for calling .close() when done.

async function createClient({ host, port, user, password }) {
  const c = new ftp.Client(30000); // idle timeout — resets on every chunk, so safe for large files
  c.ftp.verbose = false;
  await accessRaw(c, {
    host,
    port:     parseInt(port) || 21,
    user:     user           || 'anonymous',
    password: password       || '',
    secure:   false,
  });
  log.info(`[FTP] Extra client connected to ${host}:${port}`);
  return {
    hashRemoteFile: (remote, options) => hashRemoteFileWith(c,remote,options),
    uploadFile:        (local, remote, onProg) => _uploadFileWith(c, local, remote, onProg),
    uploadDirectory:   (localDir, remoteDir, onProg, hooks) => {
      // Reconnect callback for the dedicated client: close + re-access using the
      // same credentials captured in the createClient() closure.
      const _reconnect = async () => {
        try { c.close(); } catch (_) {}
        await accessRaw(c, { host, port: parseInt(port) || 21, user: user || 'anonymous', password: password || '', secure: false });
        log.info(`[FTP] Extra client reconnected to ${host}:${port}`);
        return c; // same object — re-used after re-access
      };
      return _uploadDirectoryWith(c, localDir, remoteDir, onProg, { ...hooks, _reconnect });
    },
    downloadFile:      (remote, local, onProg, startAt = 0, hooks = {}) => _downloadFileWith(c, remote, local, onProg, startAt, hooks),
    downloadDirectory: (remote, local, onProg, hooks = {}) => _downloadDirectoryWith(c, remote, local, onProg, hooks),
    inventoryDirectory: remote => _inventoryDirectoryWith(c, remote),
    listEntries: async remote => (await _listNamed(c, remote)).map(_listEntry),
    ensureRemoteDir: remote => _ensureRemoteDir(c, remote),
    renameRemote: (source, destination) => c.rename(source, destination),
    removeDir: remote => c.removeDir(remote),
    setRemoteMode: (remote, mode) => c.send(`SITE CHMOD ${mode} ${remote}`),
    close:           () => { try { c.close(); } catch (_) {} log.info('[FTP] Extra client closed'); },
    get closed()     { return c.closed; },
  };
}

// A dedicated connection for bulk work, with the details of the live connection. Listing and status
// keep using the shared client while a transfer runs.
function createTransferClient(credentials = _lastCreds) {
  if (!credentials) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return createClient(credentials);
}

// Extra connections for a folder upload, with the active console's credentials.
function createWorkerClient(credentials = _lastCreds) {
  if (!credentials) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return createRawClient(credentials);
}

// ── Dedicated single-file download (for large media) ─────────────────────────
// Opens a throwaway FTP connection with a generous idle timeout (5 min) so large
// video transfers aren't killed by the shared 30-second timeout.  Does NOT hold
// the singleton lock — other FTP operations can proceed in parallel.
//
// onProgress receives { bytes, bytesOverall, total } where `total` is the remote
// file size (0 if unavailable).
async function downloadFileFresh(remotePath, localPath, onProgress) {
  if (!_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');

  const c = new ftp.Client(300_000); // 5-minute idle timeout
  c.ftp.verbose = false;

  try {
    await accessRaw(c, {
      host:     _lastCreds.host,
      port:     parseInt(_lastCreds.port) || 21,
      user:     _lastCreds.user     || 'anonymous',
      password: _lastCreds.password || '',
      secure:   false,
    });

    // Grab remote file size so callers can show a real percentage
    let total = 0;
    try { total = await c.size(remotePath); } catch (_) {}

    c.trackProgress(info => {
      if (onProgress) onProgress({ bytes: info.bytes, bytesOverall: info.bytesOverall, total });
    });

    try {
      await c.downloadTo(localPath, remotePath);
    } finally {
      c.trackProgress();
    }
  } finally {
    try { c.close(); } catch (_) {}
  }
}

// Client-injected directory transfers, used by tests and by the singleton/extra clients above.
const directoryTransfers = Object.freeze({ download: _downloadDirectoryWith, upload: _uploadDirectoryWith, inventory: _inventoryDirectoryWith, uploadFile: _uploadFileWith });

/** The console's own icon for an installed title, or null when it has none. */
async function readConsoleIcon(titleId) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    for (const remotePath of iconCandidates(titleId)) {
      try {
        const buffer = await downloadToBuffer(client, remotePath, MAX_ICON_BYTES);
        if (isPngIcon(buffer)) return buffer;
      } catch (_) {}
    }
    return null;
  });
}

/** Read-only trophy presence (binding, installed list, started progress, count) for installed PS4 titles. */
async function readPs4TrophyPresence(titleIds) {
  if (!connected && !_lastCreds) throw new Error('Not connected to FTP. Connect to your PS5 first.');
  return withLock(async () => {
    await _ensureActive();
    return collectPs4TrophyPresence({
      list: remotePath => listDirectoryWithCwd(client, remotePath),
      download: (remotePath, maxBytes) => downloadToBuffer(client, remotePath, maxBytes),
      titleIds,
    });
  });
}

module.exports = { setFileLogger, accessRaw, permanentTransferError, setOffline, createTransferClient, createWorkerClient, inventoryDirectory, DEFAULT_SCAN_PATHS: SCAN_PATHS, readConsoleIcon, readPs4TrophyPresence, directoryTransfers, probePort, connect, disconnect, isConnected, hasCredentials, connectionIdentity, connectionRevision: () => connectionRevision, scanGames, listDir, listDirectoryWithCwd, removeDir, hashRemoteFile, sampleRemoteFile, downloadFile, downloadFileFresh, downloadPartialFile, uploadFile, uploadDirectory, downloadDirectory, listRemote, listEntries, listEntryFacts, ensureRemoteDir, setRemoteMode, deleteRemote, renameRemote, createClient, createRawClient };
