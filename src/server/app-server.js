'use strict';
const { L } = require('../core/localized-message');
const { packPicture } = require('../services/companion-picture-pack');

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { pipeline } = require('node:stream');
const zlib = require('zlib');
const { monitorEventLoopDelay } = require('perf_hooks');
const { createStaticCompression, negotiateEncoding } = require('./static-compression');
const { createProgressCoalescer } = require('./progress-coalescer');
// The PS5 app's protocol (companion/ps5/src/companion_core.hpp protocol_version). Raise both together
// when an answer changes shape; an older app then asks for an update instead of misreading it.
const COMPANION_PROTOCOL = 1;
const WebSocket = require('ws');
const { hashPassword, verifyPassword } = require('../security/passwords');
const { createTotpService } = require('../security/totp');
const { mountedRoots, normalizeAllowedRoots, OPTIONAL_ROOTS, resolveAllowedPath } = require('../platform/data-paths');
const { createProxyTrust } = require('./proxy-trust');
const { readBuildInfo } = require('../platform/build-info');
const { createImportUploadService } = require('../services/import-upload-service');
const { createImportStagingService } = require('../services/import-staging-service');
const { createArchiveWorkerService } = require('../services/archive-worker-service');
const { createImportClassifierService } = require('../services/import-classifier-service');
const { createPortableManifestService } = require('../services/portable-manifest-service');
const { createMediaImportService } = require('../services/media-import-service');
const { allowedConsoleRoute, createPayloadManagerProxy } = require('./payload-manager-proxy');
const { createImportRoutes } = require('./import-routes');
const { createPs5ControlRoutes } = require('./ps5-control-routes');
const { createRememberedSessionStore } = require('./remembered-sessions');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};
const CSP_BASE = [
  "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https://cdn.prosperopatches.com https://prosperopatches.com https://cdn.orbispatches.com https://orbispatches.com data: blob:",
  "media-src 'self' blob:", "frame-src http: https:", "connect-src 'self' ws: wss: http: https:",
];
const STRICT_CSP = [...CSP_BASE, "script-src 'self'"].join('; ');
const LEGACY_WINDOW_CSP = [...CSP_BASE, "script-src 'self' 'unsafe-inline'"].join('; ');
const MAX_WS_BUFFERED_BYTES = 1024 * 1024;
const WS_HEARTBEAT_MS = 25_000;

function singleByteRange(value, size) {
  const parts = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!parts || !Number.isSafeInteger(size) || size <= 0) return null;
  const [, first, last] = parts;
  if (first === '') {
    const suffix = Number(last);
    return Number.isSafeInteger(suffix) && suffix > 0
      ? { start: Math.max(0, size - suffix), end: size - 1 } : null;
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Number(last);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

function parseCookies(header = '') {
  const result = {};
  for (const pair of header.split(';')) {
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    try {
      result[name] = decodeURIComponent(pair.slice(index + 1).trim());
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      if (name === 'chimera_session' || name === 'porkfolio_session') return {};
    }
  }
  return result;
}

// Binary values travel as base64 in the same shape decodeIpcValue reads; a replacer avoids copying the
// whole answer first. Answers above 2 KB are compressed (brotli or gzip) when the browser accepts it;
// a library page shrinks from about 900 KB to about 10-15 KB.
function binaryReplacer(key, value) {
  const original = this[key];
  return Buffer.isBuffer(original) || original instanceof Uint8Array ? { __porkBinary: true, base64: Buffer.from(original).toString('base64') } : value;
}
const MAX_JSON_COMPRESSION_CONCURRENCY = 2;
const MAX_JSON_COMPRESSION_REQUESTS = 16;
const MAX_JSON_COMPRESSION_BYTES = 32 * 1024 * 1024;
const jsonCompressionQueue = [];
let jsonCompressionRunning = 0;
let jsonCompressionBytes = 0;

function startJsonCompression() {
  while (jsonCompressionRunning < MAX_JSON_COMPRESSION_CONCURRENCY && jsonCompressionQueue.length) {
    const { body, encoding, resolve, reject } = jsonCompressionQueue.shift();
    jsonCompressionRunning++;
    const done = (error, output) => {
      jsonCompressionRunning--;
      jsonCompressionBytes -= body.length;
      if (error) reject(error); else resolve(output);
      startJsonCompression();
    };
    if (encoding === 'br') zlib.brotliCompress(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }, done);
    else zlib.gzip(body, { level: 6 }, done);
  }
}

function compressJson(body, encoding) {
  if (jsonCompressionRunning + jsonCompressionQueue.length >= MAX_JSON_COMPRESSION_REQUESTS
      || jsonCompressionBytes + body.length > MAX_JSON_COMPRESSION_BYTES) return null;
  jsonCompressionBytes += body.length;
  return new Promise((resolve, reject) => {
    jsonCompressionQueue.push({ body, encoding, resolve, reject });
    startJsonCompression();
  });
}

async function json(res, status, data, extraHeaders = {}) {
  let body = Buffer.from(JSON.stringify(data, binaryReplacer) ?? 'null');
  const headers = { 'Content-Type': 'application/json; charset=utf-8', Vary: 'Accept-Encoding', ...extraHeaders };
  if (body.length > 2048) {
    const { encoding, identityAllowed } = negotiateEncoding(res.req?.headers?.['accept-encoding']);
    if (encoding) {
      const pending = compressJson(body, encoding);
      const compressed = pending ? await pending.catch(() => null) : null;
      if (compressed) {
        body = compressed;
        headers['Content-Encoding'] = encoding;
      } else if (!identityAllowed) {
        status = 503;
        headers['Retry-After'] = '1';
        body = Buffer.from(JSON.stringify({ ok: false, error: L('Response compression is temporarily unavailable.', 'Antwoordcompressie is tijdelijk niet beschikbaar.') }));
      }
    }
  }
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { ...headers, 'Content-Length': body.length });
  res.end(body);
}

function decodeIpcValue(value) {
  if (!value || typeof value !== 'object') return value;
  if (value.__porkBinary === true && typeof value.base64 === 'string') return Buffer.from(value.base64, 'base64');
  if (Array.isArray(value)) return value.map(decodeIpcValue);
  const output = {};
  for (const [key, item] of Object.entries(value)) output[key] = decodeIpcValue(item);
  return output;
}

function redirect(res, location, status = 302) {
  res.writeHead(status, { Location: location, 'Content-Length': 0 });
  res.end();
}

function commandErrorCode(error) {
  if (error?.statusCode === 401 && error?.code === 'EXPERT_REAUTH_REQUIRED') return 'EXPERT_REAUTH_REQUIRED';
  // These refusals occur before an installation operation is created. Do not turn
  // a definite refusal into an ambiguous lost-response reconciliation in the UI.
  if (['PS5_PKG_INSTALL_PREFLIGHT', 'PS5_FPKG_INSTALL_RUNTIME_NOT_READY', 'PS5_FPKG_DPI_V2_NOT_READY', 'PS5_PKG_PLAN_CHANGED', 'PS5_PKG_PROVIDER_CHANGED', 'PS5_PKG_TARGET_PRESENT', 'PS5_PKG_INSTALL_BUSY', 'PS5_PKG_RECONCILIATION_REQUIRED', 'PS5_PKG_COMPONENT_POST_SCAN_REQUIRED', 'PS5_PKG_INSTALL_KNOWN_REJECTED'].includes(error?.code)) return error.code;
  if (error?.code === 'CONNECTION_CHANGE_CANCELS_JOBS') return error.code;
  // The interface offers a specific next step for these: make a backport and rebuild, choose the
  // game folder in the build window, or reload the changed console profile.
  if (['PS5_PKG_FIRMWARE_TOO_NEW', 'PS5_BACKPORT_SOURCE_CHOICE', 'CONSOLE_PROFILE_CONTEXT_STALE',
    'SETTINGS_WRITE_FAILED', 'SETTINGS_RECOVERY_REQUIRED'].includes(error?.code)) return error.code;
  if (['PATCHDL_VERSION', 'HOMEBREW_CONTEXT_CHANGED', 'REMOTE_PLAY_CONSOLE_CHANGED', 'REMOTE_PLAY_WAKE_REQUIRED'].includes(error?.code)) return error.code;
  // A trophy refusal keeps its own code, so the page can tell "close the game and restore" from
  // "start the game" or "finish the setup" instead of showing one generic failure.
  if (/^(?:PS5_TROPHY2?|PS5_UDS|UDS|PS5_FOREGROUND|NATIVE_PS5_UNLOCK|KSTUFF_TROPHY)_[A-Z0-9_]{1,80}$/.test(String(error?.code || ''))) return error.code;
  const message = String(error?.message || '');
  if (error?.code === 'NOT_CONFIGURED' || /niet geconfigureerd|ontbreekt|(?:stel|configureer) eerst|not configured|is missing|^(?:configure|set) .* first\b/i.test(message)) return 'NOT_CONFIGURED';
  if (error?.code === 'ECONNREFUSED' || error?.code === 'ETIMEDOUT' || /niet bereikbaar|niet verbonden|offline|ECONNREFUSED|timed? out|reageerde niet op tijd|not reachable|not connected|did not respond in time/i.test(message)) return 'UNAVAILABLE';
  if (/HTTP (?:403|429|5\d\d)|rate.?limit/i.test(message)) return 'UPSTREAM_UNAVAILABLE';
  return 'COMMAND_FAILED';
}

function readJson(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const onData = chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.off('data', onData);
        req.resume();
        reject(Object.assign(new Error('Request is te groot.'), { statusCode: 413 }));
      } else chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => {
      if (settled) return;
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (_) { reject(Object.assign(new Error(L('Invalid JSON.', 'Ongeldige JSON.')), { statusCode: 400 })); }
    });
    req.on('error', error => { if (!settled) reject(error); });
  });
}

function broadcastToSockets(sockets, message, { maxBufferedBytes = MAX_WS_BUFFERED_BYTES } = {}) {
  let sent = 0;
  let closed = 0;
  for (const ws of sockets) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (Number(ws.bufferedAmount || 0) > maxBufferedBytes) {
      closed += 1;
      try { ws.close(1008, 'Client kan updates niet tijdig verwerken.'); } catch (_) { ws.terminate?.(); }
      continue;
    }
    try { ws.send(message); sent += 1; }
    catch (_) { ws.terminate?.(); }
  }
  return { sent, closed };
}

function safeStaticPath(root, requestPath) {
  const resolved = path.resolve(root, requestPath.replace(/^[/\\]+/, ''));
  const base = path.resolve(root);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

function isLoopbackAddress(value) {
  const address = String(value || '').toLowerCase().split('%')[0];
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function isLoopbackHost(value) {
  return ['127.0.0.1', '::1', 'localhost'].includes(String(value || '').toLowerCase());
}

function stableIdentity(stat, candidate) {
  return {
    inode: Number.isFinite(stat.ino) ? stat.ino : null,
    device: Number.isFinite(stat.dev) ? stat.dev : null,
    mode: stat.mode,
    identityPath: candidate,
  };
}

function formatCapacity(totalBytes, freeBytes) {
  return {
    totalBytes: totalBytes === null ? null : Number(totalBytes),
    freeBytes: freeBytes === null ? null : Number(freeBytes),
    usedPercent: totalBytes && freeBytes !== null ? 1 - freeBytes / totalBytes : null,
  };
}

const { createArtworkThumbnails, THUMBNAIL_WIDTHS } = require('../services/artwork-thumbnails');
const CACHE_INLINE_MEDIA = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.mp4', '.webm', '.mov', '.mkv', '.m4a', '.mp3', '.wav', '.ogg']);

function createRateLimiter({ attempts = 5, windowMs = 15 * 60 * 1000 } = {}) {
  const entries = new Map();
  return {
    consume(key) {
      const now = Date.now();
      if (entries.size > 2048) {
        for (const [storedKey, entry] of entries) if (entry.resetAt <= now) entries.delete(storedKey);
      }
      const entry = entries.get(key);
      if (!entry || entry.resetAt <= now) {
        entries.set(key, { count: 1, resetAt: now + windowMs });
        return true;
      }
      entry.count += 1;
      return entry.count <= attempts;
    },
    clear(key) { entries.delete(key); },
  };
}

function createAppServer({ appRoot, paths, settings, secrets, registry, logger, ftp, capabilities, version }) {
  const artworkThumbnails = createArtworkThumbnails({ directory: path.join(paths.cache, 'artwork-thumbnails'), logger });
  const totp = createTotpService({ settings, secrets });
  // How long the server was stuck at worst in the last ten minutes: the readiness check reports it, so a
  // freeze shows up in monitoring instead of only when someone notices the page hangs.
  const loopDelay = monitorEventLoopDelay({ resolution: 50 });
  loopDelay.enable();
  let loopWorstMs = 0;
  const loopWindow = setInterval(() => { loopWorstMs = Math.round(loopDelay.max / 1e6); loopDelay.reset(); }, 10 * 60 * 1000);
  loopWindow.unref?.();
  const stuckMs = () => Math.max(loopWorstMs, Math.round(loopDelay.max / 1e6));
  const sessions = new Map();
  let setupInProgress = false;
  const sockets = new Set();
  const disconnectedSockets = new WeakSet();
  const transportMetrics = {
    staticCacheRequests: 0,
    staticCacheHits: 0,
    wsConnections: 0,
    wsDisconnects: 0,
    slowClientsClosed: 0,
  };
  const staticCompression = createStaticCompression();
  registry.transportMetrics = () => ({
    ...transportMetrics,
    compression: staticCompression.metrics(),
    wsActive: sockets.size,
    staticCacheHitRatio: transportMetrics.staticCacheRequests
      ? transportMetrics.staticCacheHits / transportMetrics.staticCacheRequests
      : 0,
  });
  // Console proxy grants end with the Chimera session that issued them.
  const sessionActive = id => [...sessions.values()].some(session => session.id === id && session.expiresAt > Date.now());
  // Live updates stop with the session: sockets are bound to the session that opened them.
  function closeEndedSessionSockets() {
    for (const ws of sockets) if (!sessionActive(ws.chimeraSessionId)) {
      try { ws.close(4401, 'Session ended'); } catch (_) { ws.terminate?.(); }
    }
  }
  const payloadManagerProxy = createPayloadManagerProxy({ settings, logger, sessionActive });
  const elfArsenalProxy = createPayloadManagerProxy({
    settings,
    logger,
    sessionActive,
    prefix: '/ps5-proxy/elf-arsenal',
    serviceName: 'ELF Arsenal',
    portSetting: 'elfArsenal.port',
    defaultPort: 6969,
    routeAllowed: allowedConsoleRoute,
  });
  const loginLimiter = createRateLimiter();
  // Per-account backoff is independent of the client address, so rotating addresses cannot
  // buy unlimited password guesses.
  const accountLoginLimiter = createRateLimiter({ attempts: 10, windowMs: 15 * 60 * 1000 });
  const setupLimiter = createRateLimiter({ attempts: 10, windowMs: 10 * 60 * 1000 });
  const remotePlayWorkerLimiter = createRateLimiter({ attempts: 2_000, windowMs: 10 * 60 * 1000 });
  const companionLimiter = createRateLimiter({ attempts: 300, windowMs: 10 * 60 * 1000 });
  const ps5ControlRoutes = createPs5ControlRoutes({ registry, json, requestIp: req => requestIp(req), logger, createRateLimiter, originAllowed: req => originAllowed(req) });
  const importUploads = createImportUploadService({
    root: path.join(paths.root, 'import', '.uploads'),
    emit(channel, payload) {
      const outcome = broadcastToSockets(sockets, JSON.stringify({ channel, args: [payload] }));
      if (outcome.closed) transportMetrics.slowClientsClosed += outcome.closed;
    },
  });
  // Commands that declare stagedUploadMaxBytes take their file as a completed, owner-bound upload
  // from the streamed import store; inline binary in the JSON body is refused for them.
  function resolveStagedCommandUpload(command, input, owner) {
    const limit = typeof registry.stagedUploadLimit === 'function' ? registry.stagedUploadLimit(command) : 0;
    const invalid = message => Object.assign(new Error(message), { statusCode: 400, code: 'STAGED_UPLOAD_INVALID' });
    const isObject = input && typeof input === 'object' && !Array.isArray(input) && !Buffer.isBuffer(input);
    if (!isObject || (!limit && input.stagedUpload === undefined)) return { input };
    if (!limit) throw invalid('This command does not accept uploaded files.');
    if (input.data !== undefined && input.data !== null) throw invalid('Upload the file first; inline file data is not accepted.');
    if (input.stagedUpload === undefined) return { input };
    const reference = input.stagedUpload || {};
    let upload;
    try { upload = importUploads.openUploaded(String(reference.uploadSessionId || ''), owner); }
    catch (error) { throw invalid(error.message); }
    const file = upload.files.length === 1 ? upload.files[0] : null;
    if (!file || file.id !== String(reference.fileId || '')) throw invalid('Select exactly one uploaded file.');
    if (file.size > limit) throw invalid(`The uploaded file exceeds the ${limit}-byte limit for this command.`);
    const data = fs.readFileSync(file.path);
    if (data.length !== file.size) throw invalid('The uploaded file changed after staging.');
    const { stagedUpload: _reference, ...rest } = input;
    return { input: { ...rest, data }, uploadSessionId: upload.id };
  }
  const mediaImports = registry.mediaImports || createMediaImportService({ root: path.join(paths.root, 'media-imports') });
  const managedImportRoots = () => {
    const configured = settings.get('import.managedRoots', undefined);
    const ownedDefault = configured === undefined;
    const candidates = ownedDefault
      ? [{ id: 'managed-imports', label: L('Managed imports', 'Beheerde imports'), path: path.join(paths.root, 'managed-imports') }]
      : Array.isArray(configured) ? configured : [];
    const allowed = normalizeAllowedRoots(settings.get('allowedRoots', null), paths.root);
    return candidates.filter(item => {
      if (!item || typeof item !== 'object' || !item.path || !String(item.id || '').trim()) return false;
      const candidate = path.resolve(String(item.path));
      return allowed.some(root => {
        const relative = path.relative(root, candidate);
        return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
      });
    }).flatMap(item => {
      try {
        const candidate = resolveAllowedPath(String(item.path), allowed, { fallbackRoot: paths.root });
        if (ownedDefault) fs.mkdirSync(candidate, { recursive: true, mode: 0o750 });
        if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) return [];
        // Recheck after creation: a library must not escape through a symlink.
        const canonical = resolveAllowedPath(candidate, allowed, { fallbackRoot: paths.root });
        return [{ ...item, path: canonical }];
      } catch (error) {
        logger.warn?.('Managed import destination unavailable', { code: error.code || 'IMPORT_ROOT_CONFINEMENT' });
        return [];
      }
    });
  };
  const importJobs = createImportStagingService({
    root: path.join(paths.root, 'import', '.staging'),
    uploadStore: importUploads,
    reservationService: registry.storageReservations,
    managedRoots: managedImportRoots,
    emit(channel, payload) {
      const outcome = broadcastToSockets(sockets, JSON.stringify({ channel, args: [payload] }));
      if (outcome.closed) transportMetrics.slowClientsClosed += outcome.closed;
    },
  });
  const archiveWorker = createArchiveWorkerService({
    stagingStore: importJobs,
    emit(channel, payload) {
      const outcome = broadcastToSockets(sockets, JSON.stringify({ channel, args: [payload] }));
      if (outcome.closed) transportMetrics.slowClientsClosed += outcome.closed;
    },
  });
  const importClassifier = createImportClassifierService({ stagingStore: importJobs });
  const portableManifests = createPortableManifestService({ stagingStore: importJobs });
  const handleImportRoute = createImportRoutes({
    importUploads, importJobs, archiveWorker, importClassifier, portableManifests, mediaImports,
    managedImportRoots, registry, logger, json, readJson, originAllowed, csrfAllowed, requestIp,
  });
  const sessionTtlMs = Number(process.env.SESSION_TTL_MS || 12 * 60 * 60 * 1000);
  const maxSessions = Math.max(1, Math.min(128, Number(process.env.CHIMERA_MAX_SESSIONS || 32)));
  // "Keep me signed in": a longer sliding lifetime that survives restarts and deploys (2026-11-11).
  const rememberTtlMs = Number(process.env.CHIMERA_REMEMBER_TTL_MS || 30 * 24 * 60 * 60 * 1000);
  const remembered = createRememberedSessionStore({
    file: path.join(paths.config || path.join(paths.root, 'config'), 'remembered-sessions.json'), maxEntries: maxSessions,
    warn: code => logger.warn('remembered_session_write_failed', { code }),
  });
  const ttlFor = session => (session.remember ? rememberTtlMs : sessionTtlMs);
  const envValue = (chimeraName, legacyName, fallback) => process.env[chimeraName] || process.env[legacyName] || fallback;
  const trustProxy = envValue('CHIMERA_TRUST_PROXY', 'PORKFOLIO_TRUST_PROXY', '0') === '1';
  const publicOriginValue = envValue('CHIMERA_PUBLIC_ORIGIN', 'PORKFOLIO_PUBLIC_ORIGIN', '').trim();
  let publicOrigin = null;
  if (publicOriginValue) {
    publicOrigin = new URL(publicOriginValue);
    if (publicOrigin.protocol !== 'https:' || publicOrigin.username || publicOrigin.password || publicOrigin.pathname !== '/' || publicOrigin.search || publicOrigin.hash) {
      throw new Error(L('CHIMERA_PUBLIC_ORIGIN must be an HTTPS origin without a path, for example https://chimera.example.test.', 'CHIMERA_PUBLIC_ORIGIN moet een HTTPS-origin zonder pad zijn, bijvoorbeeld https://chimera.example.test.'));
    }
  }
  const secureCookies = publicOrigin !== null || envValue('CHIMERA_COOKIE_SECURE', 'PORKFOLIO_COOKIE_SECURE', '0') === '1';
  const build = readBuildInfo();
  const assetVersion = build.id && build.id !== 'development' ? build.id : '';
  const configuredHosts = envValue('CHIMERA_ALLOWED_HOSTS', 'PORKFOLIO_ALLOWED_HOSTS', 'localhost,127.0.0.1,chimera')
    .split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  if (publicOrigin && !configuredHosts.includes(publicOrigin.host.toLowerCase())) configuredHosts.push(publicOrigin.host.toLowerCase());

  // CHIMERA_TRUSTED_PROXIES (comma-separated peer addresses) limits forwarding headers to the real
  // reverse proxy; without it every peer is trusted, as before, but only the hop the proxy appended
  // counts: values to its left are supplied by the client and must not choose the rate-limit key.
  const trustedProxies = envValue('CHIMERA_TRUSTED_PROXIES', 'PORKFOLIO_TRUSTED_PROXIES', '')
    .split(',').map(value => value.trim()).filter(Boolean);
  const proxyPeerTrusted = createProxyTrust({ enabled: trustProxy, trustedProxies });
  function forwardedHeadersTrusted(req) {
    return proxyPeerTrusted(req.socket.remoteAddress);
  }

  function lastForwardedValue(req, header) {
    const values = String(req.headers[header] || '').split(',').map(value => value.trim()).filter(Boolean);
    return values[values.length - 1] || '';
  }

  function requestIp(req) {
    if (forwardedHeadersTrusted(req)) return lastForwardedValue(req, 'x-forwarded-for') || req.socket.remoteAddress;
    return req.socket.remoteAddress || 'unknown';
  }

  function requestIsSecure(req) {
    if (req.socket.encrypted) return true;
    return forwardedHeadersTrusted(req) && lastForwardedValue(req, 'x-forwarded-proto').toLowerCase() === 'https';
  }

  function hostAllowed(req) {
    const host = String(req.headers.host || '').toLowerCase();
    const hostname = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0];
    return configuredHosts.includes(host) || configuredHosts.includes(hostname);
  }

  function originAllowed(req) {
    const origin = req.headers.origin;
    if (!origin) return false;
    try { return new URL(origin).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); }
    catch (_) { return false; }
  }

  function sessionToken(req) {
    const cookies = parseCookies(req.headers.cookie);
    return cookies.chimera_session || cookies.porkfolio_session;
  }

  function persistRememberedExpert(token, session, retryPending = false) {
    if (session.remember) {
      const until = session.expertMode === true && session.expertModeRemembered === true ? session.expertModeExpiresAt : null;
      remembered.setExpert(token, until, retryPending);
    }
  }

  function getSession(req) {
    const token = sessionToken(req);
    let session = token ? sessions.get(token) : null;
    if (!session && token) session = restoreRememberedSession(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(token);
      if (session.remember) remembered.forget(token);
      return null;
    }
    session.expiresAt = Date.now() + ttlFor(session);
    session.lastSeenAt = Date.now();
    if (session.remember) remembered.touch(token, session);
    if (session.expertMode === true && (!Number.isSafeInteger(session.expertModeExpiresAt) || session.expertModeExpiresAt <= Date.now())) {
      session.expertMode = false;
      session.expertModeExpiresAt = null;
      session.expertModeRemembered = false;
    }
    // Expert mode kept on this device survives a restart; any other grant does not.
    persistRememberedExpert(token, session);
    return session;
  }

  // A remembered session comes back after a restart only for the current administrator account.
  function restoreRememberedSession(token) {
    const stored = remembered.restore(token);
    if (!stored) return null;
    if (stored.username !== settings.get('admin.username', '')) { remembered.forget(token); return null; }
    const expertUntil = Number.isSafeInteger(stored.expertUntil) && stored.expertUntil > Date.now() ? stored.expertUntil : null;
    const session = { ...stored, role: 'admin', csrf: crypto.randomBytes(24).toString('base64url'), expertMode: expertUntil !== null, expertModeExpiresAt: expertUntil, expertModeRemembered: expertUntil !== null, remember: true };
    sessions.set(token, session);
    return session;
  }

  function createSession(username, req, { remember = false } = {}) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const session = {
      id: crypto.randomUUID(), username, role: 'admin', csrf: crypto.randomBytes(24).toString('base64url'),
      createdAt: now, authenticatedAt: now, lastSeenAt: now, expiresAt: now + (remember ? rememberTtlMs : sessionTtlMs),
      expertMode: false, expertModeExpiresAt: null, remember: remember === true,
      ip: req ? String(requestIp(req) || 'unknown').slice(0, 128) : 'unknown',
      userAgent: req ? String(req.headers['user-agent'] || 'Onbekende browser').slice(0, 256) : 'Onbekende browser',
    };
    for (const [storedToken, stored] of sessions) if (stored.expiresAt <= now) sessions.delete(storedToken);
    while (sessions.size >= maxSessions) {
      const oldest = [...sessions.entries()].sort((left, right) => left[1].lastSeenAt - right[1].lastSeenAt)[0];
      if (!oldest) break;
      sessions.delete(oldest[0]);
    }
    sessions.set(token, session);
    if (session.remember) remembered.remember(token, session);
    return { token, session };
  }

  function tokenMatches(left, right) {
    const a = Buffer.from(String(left || ''));
    const b = Buffer.from(String(right || ''));
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function sessionCookie(token, maxAge = Math.floor(sessionTtlMs / 1000)) {
    // A remembered session sets a persistent cookie; a normal one keeps the session lifetime.
    return `chimera_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`;
  }

  function csrfAllowed(req, session) {
    const supplied = String(req.headers['x-csrf-token'] || '');
    if (!session || supplied.length !== session.csrf.length) return false;
    return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(session.csrf));
  }

  function setSecurityHeaders(res, { legacyWindow = false } = {}) {
    res.setHeader('Content-Security-Policy', legacyWindow ? LEGACY_WINDOW_CSP : STRICT_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  function serveFile(req, res, filePath, cache = false, override = {}) {
    const stat = filePath ? fs.statSync(filePath, { throwIfNoEntry: false }) : null;
    if (!stat?.isFile()) return false;
    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = String(req.headers.range || '');
    if (range) {
      const selected = singleByteRange(range, stat.size);
      if (!selected) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}`, 'Content-Length': 0 });
        res.end();
        return true;
      }
      ({ start, end } = selected);
      status = 206;
    }
    const headers = {
      'Content-Type': override.contentType || MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': Math.max(0, end - start + 1),
      'Cache-Control': override.cacheControl || (cache ? 'public, max-age=3600' : 'private, no-cache'),
      ...(override.headers || {}),
      'Accept-Ranges': 'bytes',
      'ETag': `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`,
      'Last-Modified': stat.mtime.toUTCString(),
    };
    const extension = path.extname(filePath).toLowerCase();
    const compressible = ['.html', '.js', '.css', '.json', '.svg', '.webmanifest'].includes(extension);
    if (compressible) headers.Vary = headers.Vary ? `${headers.Vary}, Accept-Encoding` : 'Accept-Encoding';
    if (cache) transportMetrics.staticCacheRequests += 1;
    if (status === 200 && (req.headers['if-none-match'] === headers.ETag || (!req.headers['if-none-match'] && req.headers['if-modified-since'] && Date.parse(req.headers['if-modified-since']) >= Math.trunc(stat.mtimeMs / 1000) * 1000))) {
      if (cache) transportMetrics.staticCacheHits += 1;
      res.writeHead(304, { 'Cache-Control': headers['Cache-Control'], 'ETag': headers.ETag, 'Last-Modified': headers['Last-Modified'], ...(headers.Vary ? { Vary: headers.Vary } : {}) });
      res.end();
      return true;
    }
    const negotiation = negotiateEncoding(req.headers['accept-encoding']);
    const encoding = status === 200 && stat.size >= 1024 && compressible ? negotiation.encoding : null;
    if (!encoding && !negotiation.identityAllowed) { res.writeHead(406, { Vary: 'Accept-Encoding', 'Content-Length': 0 }); res.end(); return true; }
    if (encoding) {
      delete headers['Content-Length'];
      headers['Content-Encoding'] = encoding;
      if (req.method === 'HEAD') { res.writeHead(status, headers); res.end(); return true; }
      const encoded = staticCompression.get(filePath, stat, encoding);
      if (encoded) {
        encoded.then(body => { if (!res.destroyed) { res.writeHead(status, { ...headers, 'Content-Length': body.length }); res.end(body); } }).catch(error => res.destroy(error));
        return true;
      }
      delete headers['Content-Encoding'];
      headers['Content-Length'] = stat.size;
      if (!negotiation.identityAllowed) { res.writeHead(503, { 'Retry-After': '1', Vary: 'Accept-Encoding', 'Content-Length': 0 }); res.end(); return true; }
    }
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || stat.size === 0) { res.end(); return true; }
    const stream = fs.createReadStream(filePath, { start, end });
    pipeline(stream, res, error => { if (error && !res.destroyed) res.destroy(error); });
    return true;
  }

  function bootstrapToken() {
    const filePath = envValue('CHIMERA_BOOTSTRAP_TOKEN_FILE', 'PORKFOLIO_BOOTSTRAP_TOKEN_FILE', '').trim();
    if (!filePath || !path.isAbsolute(filePath)) return '';
    try {
      const value = fs.readFileSync(filePath, 'utf8').trim();
      return value.length >= 32 && value.length <= 256 ? value : '';
    } catch (_) { return ''; }
  }

  function setupAuthorized(req) {
    if (!trustProxy && isLoopbackAddress(req.socket.remoteAddress)) return true;
    return tokenMatches(req.headers['x-chimera-bootstrap-token'], bootstrapToken());
  }

  function latestAndroidApk() {
    const directory = paths.cache && safeStaticPath(paths.cache, 'android');
    if (!directory) return '';
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); }
    catch { return ''; }
    return entries.filter(entry => entry.isFile() && /^Chimera-Android-\d{1,8}\.\d{1,8}\.\d{1,8}\.apk$/.test(entry.name))
      .map(entry => ({ name: entry.name, version: entry.name.match(/\d+/g).map(Number) }))
      .sort((a, b) => b.version[0] - a.version[0] || b.version[1] - a.version[1] || b.version[2] - a.version[2])[0]?.name || '';
  }

  // The shell HTML is rendered once per file and Android release version: the ETag is the hash of the
  // rendered body, so an unchanged build answers 304, and the compressed variants are kept with it.
  // In a real build (not 'development') the renderer's own stylesheets and scripts get ?b=<build>,
  // and those exact URLs may be cached for a year; any other URL keeps revalidating.
  const renderedHtml = new Map();
  function renderHtml(filePath) {
    const stat = fs.statSync(filePath);
    const apk = filePath === path.join(appRoot, 'renderer', 'index.html') ? latestAndroidApk() : '';
    const key = `${stat.size}|${stat.mtimeMs}|${stat.ctimeMs}|${apk}`;
    const cached = renderedHtml.get(filePath);
    if (cached?.key === key) return cached;
    const iconSrc = `/build/icon.png?v=${encodeURIComponent(build.id || build.revision || 'development')}`;
    let text = fs.readFileSync(filePath, 'utf8').replaceAll('__CHIMERA_ICON_SRC__', iconSrc);
    text = text.replaceAll('__CHIMERA_ASSET_VERSION__', assetVersion || '');
    text = text.replace('<!-- CHIMERA_ANDROID_DOWNLOAD -->', apk ? `
        <div class="card" id="settings-android-download" data-settings-category="setup">
          <div class="card-header"><h3 data-i18n="settings.android.title">Chimera for Android</h3></div>
          <div class="btn-row"><a class="btn btn-accent" href="/pork-cache/android/${encodeURIComponent(apk)}" download data-i18n="settings.android.download">Download Android app</a></div>
        </div>` : '');
    if (assetVersion) text = text.replace(/(<link rel="stylesheet" href="|<script src=")((?:styles\/[\w.-]+\.css)|bootstrap\.js)"/g, (_, prefix, src) => `${prefix}${src}?b=${encodeURIComponent(assetVersion)}"`);
    const body = Buffer.from(text, 'utf8');
    const entry = {
      key, body,
      etag: `"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`,
      br: zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }),
      gzip: zlib.gzipSync(body, { level: 9 }),
    };
    renderedHtml.set(filePath, entry);
    return entry;
  }
  function serveRendererHtml(req, res, filePath) {
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
    const rendered = renderHtml(filePath);
    const headers = {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-cache',
      'ETag': rendered.etag,
      Vary: 'Accept-Encoding',
    };
    if (String(req.headers['if-none-match'] || '').split(',').map(value => value.trim().replace(/^W\//, '')).includes(rendered.etag)) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }
    const { encoding, identityAllowed } = negotiateEncoding(req.headers['accept-encoding']);
    if (!encoding && !identityAllowed) { res.writeHead(406, { Vary: 'Accept-Encoding', 'Content-Length': 0 }); res.end(); return true; }
    const body = encoding ? rendered[encoding] : rendered.body;
    res.writeHead(200, { ...headers, ...(encoding ? { 'Content-Encoding': encoding } : {}), 'Content-Length': body.length });
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    res.end(body);
    return true;
  }

  function readinessRoots() {
    const rootPath = path.resolve(paths.root);
    const allowed = settings.get('allowedRoots', null);
    const configuredRoots = Array.isArray(allowed) && allowed.length ? allowed : [];
    const requiredRoots = new Set([rootPath, ...configuredRoots.map(value => path.resolve(String(value)))]);
    const resolvedRoots = [...new Set([...requiredRoots, ...(!configuredRoots.length ? OPTIONAL_ROOTS.map(value => path.resolve(value)) : [])])];
    const roots = resolvedRoots.map(root => {
      const entry = {
        path: root,
        state: 'not-mounted',
        mounted: false,
        readable: false,
        writable: false,
        accidentalEmpty: false,
        identity: null,
        filesystem: 'unknown',
        capacity: null,
        scan: { state: 'unknown', last_scanned: null, evidence: [] },
        policy: root === rootPath ? 'data-root' : null,
      };
      try {
        const stat = fs.statSync(root);
        if (!stat.isDirectory()) throw new Error(L('Path is not a folder.', 'Pad is geen map.'));
        entry.mounted = true;
        entry.state = 'mounted';
        entry.readable = (() => {
          try { fs.accessSync(root, fs.constants.R_OK); return true; } catch (_) { return false; }
        })();
        entry.writable = (() => {
          try { fs.accessSync(root, fs.constants.W_OK); return true; } catch (_) { return false; }
        })();
        const source = fs.realpathSync(root);
        entry.identity = stableIdentity(stat, source);
        entry.filesystem = stat.isDirectory() ? 'directory' : 'unknown';
        try {
          const metrics = fs.statfsSync(root);
          entry.capacity = formatCapacity((metrics.bsize || 0) * (metrics.blocks || 0), (metrics.bsize || 0) * (metrics.bfree || 0));
        } catch (_) {}
        if (entry.readable) {
          const children = fs.readdirSync(root);
          entry.accidentalEmpty = children.length === 0;
          entry.scan.evidence = children.slice(0, 12);
          entry.scan.state = entry.accidentalEmpty ? 'accidental-empty' : 'mounted';
        } else {
          entry.state = 'inaccessible';
          entry.scan.state = 'inaccessible';
        }
      } catch (error) {
        if (error.code === 'ENOENT') {
          entry.state = 'not-mounted';
        } else {
          entry.state = 'inaccessible';
          entry.scan.state = 'inaccessible';
        }
      }
      return entry;
    });
    const mountedCount = roots.filter(root => root.state === 'mounted').length;
    const inaccessibleCount = roots.filter(root => root.state === 'inaccessible').length;
    const notMountedCount = roots.filter(root => root.state === 'not-mounted').length;
    const accidentalEmptyCount = roots.filter(root => root.accidentalEmpty).length;
    return {
      ready: roots.every(root => !requiredRoots.has(root.path) || (root.state === 'mounted' && (root.path !== rootPath || root.writable))),
      counts: { total: roots.length, mounted: mountedCount, inaccessible: inaccessibleCount, notMounted: notMountedCount, accidentalEmpty: accidentalEmptyCount },
      roots,
      scannedAt: null,
      build,
    };
  }

  function publicStatus() {
    const readiness = readinessRoots();
    return { configured: Boolean(settings.get('admin.passwordHash', '')), dataRoot: paths.root, volumes: readiness.roots, readiness, capabilities, defaultLanguage: 'en' };
  }

  async function companionRoute(req, res, url, pathname, limiterKey) {
    if (!companionLimiter.consume(limiterKey)) {
      // Logged, so "the TV shows an error" can be told apart from a Chimera that did not answer.
      logger.info('Companionverzoek geweigerd', { pathname, ip: limiterKey, code: 'COMPANION_TOO_MANY_REQUESTS' });
      return json(res, 429, { ok: false, error: L('Too many requests.', 'Te veel verzoeken.'), code: 'COMPANION_TOO_MANY_REQUESTS' }, { 'Cache-Control': 'no-store' });
    }
    try {
      const body = req.method === 'POST' ? await readJson(req, 16 * 1024) : {};
      const result = await registry.companion.handleRequest({ method: req.method, pathname, headers: { authorization: req.headers.authorization || '', 'accept-language': req.headers['accept-language'] || '' }, body, query: { planId: url.searchParams.get('planId'), offset: url.searchParams.get('offset'), titleId: url.searchParams.get('titleId'), appId: url.searchParams.get('appId'), filter: url.searchParams.get('filter'), platform: url.searchParams.get('platform'), view: url.searchParams.get('view'), from: url.searchParams.get('from'), trophy: url.searchParams.get('trophy') }, remoteAddress: req.socket.remoteAddress, direct: !req.headers['x-forwarded-for'] });
      // A cover goes out as plain pixels: the PS5 app has no image library.
      if (Buffer.isBuffer(result?.binary)) {
        // A TV app that can unpack pictures asks for them packed; older apps get plain pixels.
        const picture = url.searchParams.get('packed') === 'qoi' ? packPicture(result.binary) : result.binary;
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': picture.length, 'Cache-Control': 'no-store', Connection: 'close' });
        return res.end(picture);
      }
      return json(res, 200, { ok: true, protocol: COMPANION_PROTOCOL, ...result }, { 'Cache-Control': 'no-store' });
    } catch (error) {
      logger.info('Companionverzoek geweigerd', { pathname, ip: limiterKey, code: error.code });
      return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code }, { 'Cache-Control': 'no-store' });
    }
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    setSecurityHeaders(res, { legacyWindow: ['/donation.html', '/splash.html'].includes(pathname) });
    // The PS5 companion app on the LAN: read-only status for the console's own address, direct only.
    if (req.method === 'GET' && registry.companion && pathname === `${registry.companion.prefix}/lan-status` && !req.headers['x-forwarded-for']
      && registry.companion.fromConsole(req.socket.remoteAddress)) {
      if (!companionLimiter.consume(req.socket.remoteAddress)) return json(res, 429, { ok: false, error: L('Too many requests.', 'Te veel verzoeken.') }, { 'Cache-Control': 'no-store' });
      return json(res, 200, { ok: true, protocol: COMPANION_PROTOCOL, ...(await registry.companion.consoleStatus()) }, { 'Cache-Control': 'no-store' });
    }
    // The app speaks plain HTTP to Chimera's LAN address. Behind a public HTTPS origin every other plain
    // request is redirected, so the console's own direct requests are answered here: pairing and the
    // action routes, which still check the token, the plan and the console address themselves.
    if (registry.companion && pathname.startsWith(`${registry.companion.prefix}/`) && !req.headers['x-forwarded-for']
      && registry.companion.fromConsole(req.socket.remoteAddress)) return companionRoute(req, res, url, pathname, req.socket.remoteAddress);
    if (!hostAllowed(req)) return json(res, 421, { ok: false, error: L('Host is not allowed.', 'Host is niet toegestaan.') });
    const session = getSession(req);
    const configured = Boolean(settings.get('admin.passwordHash', ''));
    const readRequest = req.method === 'GET' || req.method === 'HEAD';

    if (readRequest && pathname === '/health/live') return json(res, 200, { status: 'live', version, build });
    if (readRequest && pathname === '/api/android/latest') {
      const apk = latestAndroidApk();
      const match = apk ? apk.match(/^Chimera-Android-(\d+\.\d+\.\d+)\.apk$/) : null;
      return json(res, 200, match
        ? { available: true, version: match[1], file: apk, downloadPath: `/pork-cache/android/${encodeURIComponent(apk)}` }
        : { available: false, version: null, file: null, downloadPath: null });
    }
    if (readRequest && pathname === '/health/ready') {
      const readiness = readinessRoots();
      const dataRootEntry = readiness.roots.find(item => item.policy === 'data-root');
      const dataWritable = dataRootEntry?.writable === true;
      let database = false;
      try {
        fs.accessSync(paths.database || paths.root, fs.constants.R_OK | fs.constants.W_OK);
        database = true;
      } catch (_) {}
      // Storage paths, identities and capacity are only for signed-in sessions; probes get status.
      const detailed = Boolean(getSession(req));
      const stuck = stuckMs();
      const ready = configured && readiness.ready && database && stuck < 5_000;
      return json(res, ready ? 200 : 503, {
        status: ready ? 'ready' : configured ? 'attention' : 'setup-required',
        database,
        // The longest the server did not answer anything recently, in milliseconds.
        stuckMs: stuck,
        dataWritable,
        build,
        readiness: detailed ? readiness : { ready: readiness.ready, counts: readiness.counts },
      });
    }
    // The PS5 app cannot follow this redirect; a line in the log says its address was not the console's.
    if (publicOrigin && !requestIsSecure(req) && registry.companion && pathname.startsWith(`${registry.companion.prefix}/`)) {
      logger.info('Companionverzoek doorverwezen: afzender is niet de gekozen console', { pathname, ip: requestIp(req) });
    }
    if (publicOrigin && !requestIsSecure(req)) return redirect(res, `${publicOrigin.origin}${pathname}${url.search}`, 308);
    if (readRequest && pathname === '/api/version') return json(res, 200, {
      name: 'Chimera',
      version,
      build,
      heritage: { project: 'Porkfolio', baseline: '1.0.9' },
    });
    if (readRequest && pathname === '/metrics') {
      const configuredToken = secrets.get('monitoring.token');
      const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (!configuredToken || !tokenMatches(supplied, configuredToken)) return json(res, configuredToken ? 401 : 404, { ok: false, error: configuredToken ? 'Geldig Bearer-token vereist.' : 'Metrics zijn niet ingeschakeld.' });
      try {
        const body = Buffer.from(await registry.invoke('monitoring:prometheus', null, {}), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
        res.end(body);
        return;
      } catch (error) { return json(res, 503, { ok: false, error: error.message }); }
    }
    if (readRequest && pathname === '/payloads.json') {
      try {
        const repository = await registry.invoke('ecosystem:payload-manager:repository', null, {});
        return json(res, 200, repository, {
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'Cache-Control': 'public, max-age=300',
        });
      } catch (error) {
        logger.warn('Publieke Payload Manager-catalogus kon niet worden opgebouwd', { error: error.message });
        return json(res, error.statusCode || 503, { name: 'Chimera Verified Payloads', payloads: [], error: L('Catalog temporarily unavailable.', 'Catalogus tijdelijk niet beschikbaar.') }, {
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        });
      }
    }
    if (readRequest && pathname === '/payloads/chimera-beacon.elf') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      return serveFile(req, res, path.join(appRoot, 'build', 'payloads', 'chimera-beacon.elf'), true) || json(res, 404, { error: L('Chimera Beacon is not included in this build.', 'Chimera Beacon is niet in deze build opgenomen.') });
    }
    if (readRequest && pathname.startsWith('/game-update-package/') && registry.gameUpdates) {
      const handoff = registry.gameUpdates.resolvePackageHandoff(pathname);
      if (!handoff) return json(res, 404, { ok: false, error: L('Package link is missing or has expired.', 'Package-link ontbreekt of is verlopen.') }, { 'Cache-Control': 'no-store' });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${handoff.filename.replace(/["\r\n]/g, '_')}"`);
      return serveFile(req, res, handoff.file, false) || json(res, 404, { ok: false, error: 'Package file is missing.' });
    }
    if (readRequest && pathname.startsWith('/ps4-package/') && registry.ps4PackageBackups) {
      const handoff = registry.ps4PackageBackups.resolvePackageHandoff(pathname);
      if (!handoff) return json(res, 404, { ok: false, error: L('Package link is missing or has expired.', 'Package-link ontbreekt of is verlopen.') }, { 'Cache-Control': 'no-store' });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${handoff.filename.replace(/["\r\n]/g, '_')}"`);
      res.setHeader('X-Content-SHA256', handoff.sha256);
      return serveFile(req, res, handoff.filePath, false) || json(res, 404, { ok: false, error: 'Package file is missing.' });
    }
    if (readRequest && pathname.startsWith('/ps5-native-package/') && registry.ps5NativePackages) {
      const handoff = registry.ps5NativePackages.resolvePackageHandoff(pathname);
      if (!handoff) return json(res, 404, { ok: false, error: L('PS5 package link is missing or has expired.', 'PS5 package-link ontbreekt of is verlopen.') }, { 'Cache-Control': 'no-store' });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${handoff.filename.replace(/["\r\n]/g, '_')}"`);
      res.setHeader('X-Content-SHA256', handoff.sha256);
      return serveFile(req, res, handoff.filePath, false) || json(res, 404, { ok: false, error: 'PS5 package file is missing.' });
    }
    if (readRequest && pathname === '/api/setup/status') return json(res, 200, configured && !session ? { configured: true, defaultLanguage: settings.get('language', 'en') } : publicStatus());
    if (readRequest && pathname === '/api/auth/status') return json(res, 200, { configured, authenticated: Boolean(session), username: session?.username || null, csrfToken: session?.csrf || null, expertMode: session?.expertMode === true, expertModeExpiresAt: session?.expertModeExpiresAt || null, totpRequired: totp.status().enabled });

    if (req.method === 'POST' && registry.remotePlay && pathname.startsWith(`${registry.remotePlay.prefix}/`)) {
      const limiterKey = requestIp(req);
      if (!remotePlayWorkerLimiter.consume(limiterKey)) return json(res, 429, { ok: false, error: 'Te veel Remote Play-workerverzoeken.' }, { 'Cache-Control': 'no-store' });
      try {
        const body = await readJson(req, 64 * 1024);
        const result = await registry.remotePlay.handleWorkerRequest(pathname, body);
        return json(res, 200, result, { 'Cache-Control': 'no-store' });
      } catch (error) {
        logger.info('Remote Play-workerverzoek geweigerd', { pathname, ip: requestIp(req), error: error.message });
        return json(res, error.statusCode || 400, { ok: false, error: error.message }, { 'Cache-Control': 'no-store' });
      }
    }

    // PS5 control: the Claude session (token) and the Remote Play bridge (HMAC) have no browser session.
    if (await ps5ControlRoutes.handle(req, res, pathname)) return;

    // The PS5 companion app has no browser session; it uses a pairing token on these routes only.
    if (registry.companion && pathname.startsWith(`${registry.companion.prefix}/`)) return companionRoute(req, res, url, pathname, requestIp(req));

    if (req.method === 'POST' && pathname === '/api/setup/test-ftp') {
      if (configured) return json(res, 409, { ok: false, error: 'Setup is al voltooid.' });
      if (!originAllowed(req)) return json(res, 403, { ok: false, error: L('Invalid origin.', 'Ongeldige origin.') });
      if (!setupAuthorized(req)) return json(res, 403, { ok: false, error: 'A valid one-time bootstrap token is required.' });
      if (!setupLimiter.consume(requestIp(req))) return json(res, 429, { ok: false, error: 'Te veel pogingen.' });
      try {
        const body = await readJson(req, 32 * 1024);
        const result = await registry.invoke('ftp:connect', body, { session: { id: 'first-run-test', username: 'setup' } });
        await ftp.disconnect();
        return json(res, 200, { ok: true, result });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message }); }
    }

    if (req.method === 'POST' && pathname === '/api/setup') {
      if (configured) return json(res, 409, { ok: false, error: 'Setup is al voltooid.' });
      if (!originAllowed(req)) return json(res, 403, { ok: false, error: L('Invalid origin.', 'Ongeldige origin.') });
      if (!setupAuthorized(req)) return json(res, 403, { ok: false, error: 'A valid one-time bootstrap token is required.' });
      if (!setupLimiter.consume(requestIp(req))) return json(res, 429, { ok: false, error: 'Te veel pogingen.' });
      if (setupInProgress) return json(res, 409, { ok: false, error: 'Setup is already running.' });
      setupInProgress = true;
      try {
        const body = await readJson(req, 64 * 1024);
        const username = String(body.username || '').trim();
        if (!/^[\p{L}\p{N}_.-]{3,64}$/u.test(username)) throw new Error(L('Username must contain 3–64 valid characters.', 'Gebruikersnaam moet 3–64 geldige tekens bevatten.'));
        if (body.safetyConfirmed !== true) throw new Error(L('Confirm the backup and safety settings first.', 'Bevestig eerst de backup- en veiligheidsinstellingen.'));
        const mounted = mountedRoots(paths.root);
        const requestedRoots = normalizeAllowedRoots(body.allowedRoots, paths.root);
        if (requestedRoots.some(root => !mounted.includes(root))) throw new Error(L('An allowed root is not mounted as a server volume.', 'Een toegestane root is niet als servervolume gekoppeld.'));
        const passwordHash = await hashPassword(body.password);
        settings.set('admin.username', username);
        settings.set('admin.passwordHash', passwordHash);
        settings.set('language', body.language === 'nl' ? 'nl' : 'en');
        settings.set('allowedRoots', requestedRoots);
        settings.set('backup.enabled', true);
        settings.set('backup.retention', Math.max(1, Math.min(90, Number(body.backupRetention) || 14)));
        if (body.ftpHost) {
          settings.set('ftp.host', String(body.ftpHost).trim());
          settings.set('ftp.port', String(Number(body.ftpPort) || 21));
          settings.set('ftp.user', String(body.ftpUser || ''));
          settings.set('autoConnect', true);
          if (body.ftpPassword) secrets.set('ftp.password', body.ftpPassword);
        }
        logger.audit('first-run-completed', { username, roots: requestedRoots });
        const created = createSession(username, req);
        registry.maintenance?.startOperations?.();
        if (body.ftpHost) {
          ftp.connect({
            host: String(body.ftpHost).trim(),
            port: String(Number(body.ftpPort) || 21),
            user: String(body.ftpUser || ''),
            password: String(body.ftpPassword || secrets.get('ftp.password') || ''),
          }).then(() => logger.info('[FTP] PS5 verbonden na eerste configuratie', { host: String(body.ftpHost).trim(), port: Number(body.ftpPort) || 21 }))
            .catch(error => logger.warn('[FTP] Verbinden na eerste configuratie mislukt; automatische reconnect blijft actief', { error: error.message }));
        }
        return json(res, 201, { ok: true, csrfToken: created.session.csrf }, { 'Set-Cookie': sessionCookie(created.token) });
      } catch (error) {
        // A failed first-run attempt must not lock setup until the server restarts.
        setupInProgress = false;
        return json(res, error.statusCode || 400, { ok: false, error: error.message });
      }
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      if (!configured) return json(res, 409, { ok: false, error: L('Complete the setup first.', 'Voltooi eerst de setup.') });
      if (!originAllowed(req)) return json(res, 403, { ok: false, error: L('Invalid origin.', 'Ongeldige origin.') });
      const key = requestIp(req);
      if (!loginLimiter.consume(key)) return json(res, 429, { ok: false, error: 'Too many sign-in attempts. Try again later.' });
      try {
        const body = await readJson(req, 32 * 1024);
        const username = String(body.username || '').trim();
        const accountKey = username.toLowerCase();
        if (!accountLoginLimiter.consume(accountKey)) return json(res, 429, { ok: false, error: 'Too many sign-in attempts. Try again later.' });
        const validUser = username === settings.get('admin.username', '');
        const validPassword = await verifyPassword(body.password, settings.get('admin.passwordHash', ''));
        if (!validUser || !validPassword) {
          logger.audit('login-failed', { username, ip: key });
          return json(res, 401, { ok: false, error: 'Invalid username or password.' });
        }
        if (!totp.verifyLoginCode(body.totpCode)) {
          logger.audit('login-totp-failed', { username, ip: key });
          return json(res, 401, { ok: false, error: 'Invalid two-factor code.' });
        }
        loginLimiter.clear(key);
        accountLoginLimiter.clear(accountKey);
        const remember = body.remember === true || body.remember === 'on';
        const created = createSession(username, req, { remember });
        logger.audit('login-succeeded', { username, sessionId: created.session.id, remember });
        return json(res, 200, { ok: true, csrfToken: created.session.csrf }, { 'Set-Cookie': sessionCookie(created.token, Math.floor((remember ? rememberTtlMs : sessionTtlMs) / 1000)) });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message }); }
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies.chimera_session || cookies.porkfolio_session;
      if (token) { sessions.delete(token); remembered.forget(token); }
      closeEndedSessionSockets();
      return json(res, 200, { ok: true }, { 'Set-Cookie': [sessionCookie('', 0), 'porkfolio_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'] });
    }

    if (readRequest && pathname === '/server-login.html') return serveRendererHtml(req, res, path.join(appRoot, 'renderer', 'server-login.html')) || json(res, 404, { error: 'Not found' });
    if (readRequest && pathname === '/server-login.js') return serveFile(req, res, path.join(appRoot, 'renderer', 'server-login.js')) || json(res, 404, { error: 'Not found' });
    if (readRequest && pathname === '/styles/server-login.css') return serveFile(req, res, path.join(appRoot, 'renderer', 'styles', 'server-login.css')) || json(res, 404, { error: 'Not found' });
    if (readRequest && pathname === '/manifest.webmanifest') {
      try {
        const manifestPath = path.join(appRoot, 'renderer', 'manifest.webmanifest');
        const raw = fs.readFileSync(manifestPath, 'utf8');
        const manifest = JSON.parse(raw);
        if (Array.isArray(manifest.icons)) {
          manifest.icons = manifest.icons.map(icon => ({ ...icon, src: `/build/icon.png?v=${encodeURIComponent(build.id || build.revision || 'development')}` }));
        }
        const body = Buffer.from(JSON.stringify(manifest));
        res.writeHead(200, { 'Content-Type': MIME['.webmanifest'], 'Content-Length': body.length, 'Cache-Control': 'no-store' });
        res.end(body);
        return true;
      } catch (_) { return json(res, 500, { error: 'Could not build manifest.' }); }
    }
    if (readRequest && pathname === '/build/icon.png') return serveFile(req, res, path.join(appRoot, 'build', 'icon.png'), true) || json(res, 404, { error: 'Not found' });
    if (readRequest && pathname === '/assets/chimera-crest.svg') return serveFile(req, res, path.join(appRoot, 'renderer', 'assets', 'chimera-crest.svg'), true) || json(res, 404, { error: 'Not found' });
    if (readRequest && (pathname === '/assets/fonts/inter-latin.woff2' || pathname === '/assets/fonts/space-grotesk-latin.woff2')) {
      return serveFile(req, res, path.join(appRoot, 'renderer', 'assets', 'fonts', path.basename(pathname)), true) || json(res, 404, { error: 'Not found' });
    }
    if (readRequest && pathname === '/favicon.ico') return serveFile(req, res, path.join(appRoot, 'build', 'icon.png'), true) || json(res, 404, { error: 'Not found' });

    if (readRequest && pathname === '/') {
      if (!configured || !session) return redirect(res, '/server-login.html');
      return serveRendererHtml(req, res, path.join(appRoot, 'renderer', 'index.html')) || json(res, 404, { error: 'Not found' });
    }

    // The tokenized iframe proxy must be handled before the normal session
    // guard: its sandbox intentionally has no access to Chimera cookies.
    if (pathname.startsWith(payloadManagerProxy.prefix) && payloadManagerProxy.handle(req, res, url, session)) return;
    if (pathname.startsWith(elfArsenalProxy.prefix) && elfArsenalProxy.handle(req, res, url, session)) return;

    if (!session) {
      if (pathname.startsWith('/api/')) return json(res, 401, { ok: false, error: L('Authentication required.', 'Authenticatie vereist.') });
      return redirect(res, '/server-login.html');
    }

    if (req.method === 'GET' && pathname === '/api/commands/catalog') {
      const commands = registry.describe().map(definition => ({
        name: definition.name,
        classification: definition.classification,
        permission: definition.permission,
        platforms: definition.platforms,
        requiresConfirmation: definition.classification === 'destructive',
        maxBodyBytes: definition.maxBodyBytes || null,
      })).sort((a, b) => a.name.localeCompare(b.name));
      return json(res, 200, { schema: 1, generatedAt: Date.now(), commands }, { 'Cache-Control': 'private, max-age=60' });
    }
    if (req.method === 'GET' && pathname === '/api/capabilities') return json(res, 200, capabilities);
    if (req.method === 'GET' && pathname === '/api/roots') return json(res, 200, { roots: normalizeAllowedRoots(settings.get('allowedRoots', null), paths.root) });
    if (req.method === 'GET' && pathname === '/api/auth/sessions') {
      const current = parseCookies(req.headers.cookie).chimera_session || parseCookies(req.headers.cookie).porkfolio_session;
      return json(res, 200, {
        sessions: [...[...sessions.entries()].map(([token, item]) => ({
          id: item.id, username: item.username, createdAt: item.createdAt, lastSeenAt: item.lastSeenAt,
          expiresAt: item.expiresAt, ip: item.ip, userAgent: item.userAgent, current: token === current, remembered: item.remember === true,
        })),
        // Remembered devices that have not been used since the last restart can be revoked too.
        ...remembered.list().filter(item => ![...sessions.values()].some(active => active.id === item.id)).map(item => ({
          id: item.id, username: item.username, createdAt: item.createdAt, lastSeenAt: item.lastSeenAt,
          expiresAt: item.expiresAt, ip: item.ip, userAgent: item.userAgent, current: false, remembered: true,
        }))].sort((a, b) => b.lastSeenAt - a.lastSeenAt),
      });
    }
    if (req.method === 'POST' && pathname === '/api/auth/sessions/revoke') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const body = await readJson(req, 8 * 1024);
        const id = String(body.id || '');
        if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid session ID.');
        let removed = false;
        let removedCurrent = false;
        const currentToken = parseCookies(req.headers.cookie).chimera_session || parseCookies(req.headers.cookie).porkfolio_session;
        for (const [token, item] of sessions) if (item.id === id) {
          sessions.delete(token); removed = true; removedCurrent = token === currentToken; break;
        }
        if (remembered.forgetId(id)) removed = true;
        logger.audit('session-revoked', { sessionId: id, removed, bySessionId: session.id });
        closeEndedSessionSockets();
        const headers = removedCurrent ? { 'Set-Cookie': sessionCookie('', 0) } : {};
        return json(res, 200, { ok: true, removed, current: removedCurrent }, headers);
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message }); }
    }
    if (req.method === 'POST' && pathname === '/api/auth/password') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const body = await readJson(req, 32 * 1024);
        if (!await verifyPassword(body.currentPassword, settings.get('admin.passwordHash', ''))) throw new Error(L('Current password is incorrect.', 'Huidig wachtwoord is onjuist.'));
        const nextHash = await hashPassword(body.newPassword);
        settings.set('admin.passwordHash', nextHash);
        let revoked = 0;
        const currentToken = parseCookies(req.headers.cookie).chimera_session || parseCookies(req.headers.cookie).porkfolio_session;
        for (const [token] of sessions) if (token !== currentToken) { sessions.delete(token); revoked += 1; }
        remembered.forgetAllExcept(currentToken);
        logger.audit('password-changed', { username: session.username, otherSessionsRevoked: revoked });
        closeEndedSessionSockets();
        return json(res, 200, { ok: true, otherSessionsRevoked: revoked });
      } catch (error) {
        setupInProgress = false;
        return json(res, error.statusCode || 400, { ok: false, error: error.message });
      }
    }

    if (await handleImportRoute(req, res, pathname, session) !== false) return;

    if (req.method === 'POST' && pathname.startsWith('/api/commands/')) {
      if (!originAllowed(req)) return json(res, 403, { ok: false, error: L('Invalid origin.', 'Ongeldige origin.') }, { 'Cache-Control': 'no-store' });
      const command = decodeURIComponent(pathname.slice('/api/commands/'.length));
      if (registry.isMutating(command) && !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.'), code: 'CSRF_TOKEN_MISMATCH', preDispatch: true }, { 'Cache-Control': 'no-store' });
      try {
        const body = await readJson(req, registry.requestBodyLimit(command));
        const args = decodeIpcValue(Array.isArray(body.args) ? body.args : []);
        const staged = resolveStagedCommandUpload(command, args.length > 1 ? args : args[0], session.username);
        let result;
        try {
          result = await registry.invoke(command, staged.input, { session, requestIp: requestIp(req) });
          if (command === 'session:expert-mode') persistRememberedExpert(sessionToken(req), session, true);
        } finally {
          if (staged.uploadSessionId) {
            try { importUploads.cancel(staged.uploadSessionId, session.username); } catch (cleanupError) { logger.warn('Staged command upload cleanup failed', { command, error: cleanupError.message }); }
          }
        }
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) {
        const code = commandErrorCode(error);
        const log = ['NOT_CONFIGURED', 'UNAVAILABLE', 'UPSTREAM_UNAVAILABLE'].includes(code)
          ? logger.info.bind(logger)
          : logger.warn.bind(logger);
        log('Command mislukt', { command, error: error.message, code });
        return json(res, error.statusCode || 400, { ok: false, error: error.message, code }, { 'Cache-Control': 'no-store' });
      }
    }

    if (readRequest && pathname.startsWith('/api/imported-media/')) {
      const filePath = mediaImports.resolvePublicPath(pathname.slice('/api/imported-media/'.length));
      if (filePath && serveFile(req, res, filePath, true)) return;
      return json(res, 404, { ok: false, error: 'Imported media not found.' });
    }

    if (readRequest) {
      let filePath = null;
      let cache = false;
      if (pathname.startsWith('/build/')) { filePath = safeStaticPath(path.join(appRoot, 'build'), pathname.slice('/build/'.length)); cache = true; }
      else if (pathname.startsWith('/src/')) filePath = safeStaticPath(path.join(appRoot, 'src'), pathname.slice('/src/'.length));
      else if (pathname.startsWith('/pork-cache/')) {
        // Console-sourced files share Chimera's origin: only media renders inline; anything else
        // (HTML, scripts, SVG, payloads) is an inert attachment, so it can never act as a page.
        let cached = safeStaticPath(paths.cache, pathname.slice('/pork-cache/'.length));
        if (!cached) return json(res, 404, { ok: false, error: 'Not found.' });
        // ?w= asks for a small copy for the library grid; the original stays the fallback.
        const thumbnailWidth = Number(url.searchParams.get('w') || 0);
        let thumbnail = false;
        if (cached && THUMBNAIL_WIDTHS.includes(thumbnailWidth)) {
          try { cached = await artworkThumbnails.thumbnailFor(cached, thumbnailWidth); thumbnail = true; }
          catch { /* the original is served below */ }
        }
        const inline = CACHE_INLINE_MEDIA.has(path.extname(cached || '').toLowerCase());
        if (serveFile(req, res, cached, false, {
          contentType: inline ? undefined : 'application/octet-stream',
          cacheControl: thumbnail && url.searchParams.has('v') ? 'private, max-age=604800' : 'private, max-age=3600',
          headers: {
            'Content-Security-Policy': "sandbox; default-src 'none'",
            'X-Content-Type-Options': 'nosniff',
            ...(inline ? {} : { 'Content-Disposition': `attachment; filename="${path.basename(cached).replace(/[^A-Za-z0-9._-]/g, '_')}"` }),
          },
        })) return;
        return json(res, 404, { ok: false, error: 'Not found.' });
      }
      else filePath = safeStaticPath(path.join(appRoot, 'renderer'), pathname);
      // Renderer and source assets are not content-hashed. Plain URLs revalidate on every navigation
      // so a health-gated deployment cannot leave a browser running an old JS bundle against a newer
      // server API. A URL carrying this build's version (?b=) cannot outlive the build, so it is cached.
      const immutable = Boolean(assetVersion) && url.searchParams.get('b') === assetVersion && /\.(?:js|css)$/.test(pathname || '');
      if (path.extname(pathname || '').toLowerCase() === '.html') {
        if (serveRendererHtml(req, res, filePath)) return;
      } else if (serveFile(req, res, filePath, cache, immutable ? { cacheControl: 'public, max-age=31536000, immutable' } : {})) return;
    }

    return json(res, 404, { ok: false, error: L('Not found.', 'Niet gevonden.') });
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(error => {
      logger.error('Onverwachte serverfout', error);
      if (!res.headersSent) json(res, 500, { ok: false, error: 'Interne serverfout.' });
      else res.destroy();
    });
  });

  const wss = new WebSocket.WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/ws' || !hostAllowed(req) || !originAllowed(req)) return socket.destroy();
      const session = getSession(req);
      if (!session) return socket.destroy();
      wss.handleUpgrade(req, socket, head, ws => { ws.chimeraSessionId = session.id; wss.emit('connection', ws, req); });
    } catch {
      socket.destroy();
      logger.warn('websocket_upgrade_failed');
    }
  });
  wss.on('connection', ws => {
    sockets.add(ws);
    transportMetrics.wsConnections += 1;
    ws.chimeraAlive = true;
    ws.on('pong', () => { ws.chimeraAlive = true; });
    const disconnected = () => {
      sockets.delete(ws);
      if (!disconnectedSockets.has(ws)) {
        disconnectedSockets.add(ws);
        transportMetrics.wsDisconnects += 1;
      }
    };
    ws.on('close', disconnected);
    ws.on('error', disconnected);
  });

  // 2026-11-20 live: a reverse proxy closes a quiet WebSocket after its read timeout (90 s in Nginx Proxy
  // Manager). Every reconnect made each open view reload everything, which froze the browser for seconds.
  // A ping well inside that window keeps the socket open; a client that missed the previous ping is gone.
  const heartbeatTimer = setInterval(() => {
    for (const ws of sockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (ws.chimeraAlive === false) { try { ws.terminate(); } catch (_) {} continue; }
      ws.chimeraAlive = false;
      try { ws.ping(); } catch (_) { try { ws.terminate(); } catch (_) {} }
    }
  }, WS_HEARTBEAT_MS);
  heartbeatTimer.unref();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [token, session] of sessions) if (session.expiresAt <= now) sessions.delete(token);
    closeEndedSessionSockets();
    payloadManagerProxy.cleanup();
    elfArsenalProxy.cleanup();
    try { importUploads.expire(); } catch { logger.warn('upload_cleanup_failed'); }
  }, 60 * 1000);
  cleanupTimer.unref();

  // Progress events (channels ending in "progress") are sent at most every 250 ms per channel and
  // job/file, latest wins; a final event (percent 100 or done) goes out at once. A 50 GB hash used to
  // send about 12,500 messages to every socket for 100 visible steps.
  function sendBroadcast(channel, args) {
    const message = JSON.stringify({ channel, args });
    const outcome = broadcastToSockets(sockets, message);
    if (outcome.closed) {
      transportMetrics.slowClientsClosed += outcome.closed;
      logger.warn('Trage WebSocket-client afgesloten', { count: outcome.closed, channel });
    }
  }
  const progressCoalescer = createProgressCoalescer({ send: sendBroadcast });
  return {
    server,
    broadcast(channel, ...args) {
      if (progressCoalescer.offer(channel, args)) return;
      sendBroadcast(channel, args);
    },
    listen(port = 6967, host = '0.0.0.0') {
      if (!isLoopbackHost(host) && (!publicOrigin || !trustProxy || !secureCookies)) {
        return Promise.reject(new Error(L('A non-loopback server binding requires CHIMERA_PUBLIC_ORIGIN=https://…, CHIMERA_TRUST_PROXY=1 and secure cookies.', 'Niet-loopback serverbinding vereist CHIMERA_PUBLIC_ORIGIN=https://…, CHIMERA_TRUST_PROXY=1 en veilige cookies.')));
      }
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(server.address()); });
      });
    },
    close() {
      clearInterval(cleanupTimer);
      clearInterval(loopWindow);
      loopDelay.disable();
      clearInterval(heartbeatTimer);
      const httpClosed = new Promise((resolve, reject) => server.close(error => {
        if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
        else resolve();
      }));
      for (const ws of sockets) ws.terminate();
      const wsClosed = new Promise(resolve => wss.close(resolve));
      return Promise.all([httpClosed, wsClosed]).finally(() => remembered.close());
    },
  };
}

module.exports = { MAX_WS_BUFFERED_BYTES, json, broadcastToSockets, commandErrorCode, createAppServer, createRateLimiter, isLoopbackAddress, isLoopbackHost, parseCookies, readJson };
