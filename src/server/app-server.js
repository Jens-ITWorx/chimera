'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const WebSocket = require('ws');
const { hashPassword, verifyPassword } = require('../security/passwords');
const { createTotpService } = require('../security/totp');
const { mountedRoots, normalizeAllowedRoots, OPTIONAL_ROOTS } = require('../platform/data-paths');
const { readBuildInfo } = require('../platform/build-info');
const { createImportUploadService } = require('../services/import-upload-service');
const { createImportStagingService } = require('../services/import-staging-service');
const { createArchiveWorkerService } = require('../services/archive-worker-service');
const { createImportClassifierService } = require('../services/import-classifier-service');
const { createPortableManifestService } = require('../services/portable-manifest-service');
const { createMediaImportService } = require('../services/media-import-service');
const { allowedConsoleRoute, createPayloadManagerProxy } = require('./payload-manager-proxy');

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

function parseCookies(header = '') {
  const result = {};
  for (const pair of header.split(';')) {
    const index = pair.indexOf('=');
    if (index > 0) result[pair.slice(0, index).trim()] = decodeURIComponent(pair.slice(index + 1).trim());
  }
  return result;
}

function json(res, status, data, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(encodeIpcValue(data)));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, ...extraHeaders });
  res.end(body);
}

function encodeIpcValue(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { __porkBinary: true, base64: Buffer.from(value).toString('base64') };
  }
  if (Array.isArray(value)) return value.map(encodeIpcValue);
  if (value && typeof value === 'object') {
    const output = {};
    for (const [key, item] of Object.entries(value)) output[key] = encodeIpcValue(item);
    return output;
  }
  return value;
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
  const message = String(error?.message || '');
  if (error?.code === 'NOT_CONFIGURED' || /niet geconfigureerd|ontbreekt|(?:stel|configureer) eerst/i.test(message)) return 'NOT_CONFIGURED';
  if (error?.code === 'ECONNREFUSED' || error?.code === 'ETIMEDOUT' || /niet bereikbaar|niet verbonden|offline|ECONNREFUSED|timed? out|reageerde niet op tijd/i.test(message)) return 'UNAVAILABLE';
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
      catch (_) { reject(Object.assign(new Error('Ongeldige JSON.'), { statusCode: 400 })); }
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
  const totp = createTotpService({ settings, secrets });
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
  registry.transportMetrics = () => ({
    ...transportMetrics,
    wsActive: sockets.size,
    staticCacheHitRatio: transportMetrics.staticCacheRequests
      ? transportMetrics.staticCacheHits / transportMetrics.staticCacheRequests
      : 0,
  });
  const payloadManagerProxy = createPayloadManagerProxy({ settings, logger });
  const elfArsenalProxy = createPayloadManagerProxy({
    settings,
    logger,
    prefix: '/ps5-proxy/elf-arsenal',
    serviceName: 'ELF Arsenal',
    portSetting: 'elfArsenal.port',
    defaultPort: 6969,
    routeAllowed: allowedConsoleRoute,
  });
  const loginLimiter = createRateLimiter();
  const setupLimiter = createRateLimiter({ attempts: 10, windowMs: 10 * 60 * 1000 });
  const remotePlayWorkerLimiter = createRateLimiter({ attempts: 2_000, windowMs: 10 * 60 * 1000 });
  const importUploads = createImportUploadService({
    root: path.join(paths.root, 'import', '.uploads'),
    emit(channel, payload) {
      const outcome = broadcastToSockets(sockets, JSON.stringify({ channel, args: [payload] }));
      if (outcome.closed) transportMetrics.slowClientsClosed += outcome.closed;
    },
  });
  const mediaImports = registry.mediaImports || createMediaImportService({ root: path.join(paths.root, 'media-imports') });
  const managedImportRoots = () => {
    const configured = Array.isArray(settings.get('import.managedRoots', [])) ? settings.get('import.managedRoots', []) : [];
    const allowed = normalizeAllowedRoots(settings.get('allowedRoots', null), paths.root);
    return configured.filter(item => {
      if (!item || typeof item !== 'object' || !item.path || !String(item.id || '').trim()) return false;
      const candidate = path.resolve(String(item.path));
      return allowed.some(root => {
        const relative = path.relative(root, candidate);
        return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
      });
    });
  };
  const importJobs = createImportStagingService({
    root: path.join(paths.root, 'import', '.staging'),
    uploadStore: importUploads,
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
  const sessionTtlMs = Number(process.env.SESSION_TTL_MS || 12 * 60 * 60 * 1000);
  const maxSessions = Math.max(1, Math.min(128, Number(process.env.CHIMERA_MAX_SESSIONS || 32)));
  const envValue = (chimeraName, legacyName, fallback) => process.env[chimeraName] || process.env[legacyName] || fallback;
  const trustProxy = envValue('CHIMERA_TRUST_PROXY', 'PORKFOLIO_TRUST_PROXY', '0') === '1';
  const publicOriginValue = envValue('CHIMERA_PUBLIC_ORIGIN', 'PORKFOLIO_PUBLIC_ORIGIN', '').trim();
  let publicOrigin = null;
  if (publicOriginValue) {
    publicOrigin = new URL(publicOriginValue);
    if (publicOrigin.protocol !== 'https:' || publicOrigin.username || publicOrigin.password || publicOrigin.pathname !== '/' || publicOrigin.search || publicOrigin.hash) {
      throw new Error('CHIMERA_PUBLIC_ORIGIN moet een HTTPS-origin zonder pad zijn, bijvoorbeeld https://chimera.example.test.');
    }
  }
  const secureCookies = publicOrigin !== null || envValue('CHIMERA_COOKIE_SECURE', 'PORKFOLIO_COOKIE_SECURE', '0') === '1';
  const build = readBuildInfo();
  const configuredHosts = envValue('CHIMERA_ALLOWED_HOSTS', 'PORKFOLIO_ALLOWED_HOSTS', 'localhost,127.0.0.1,chimera')
    .split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  if (publicOrigin && !configuredHosts.includes(publicOrigin.host.toLowerCase())) configuredHosts.push(publicOrigin.host.toLowerCase());

  function requestIp(req) {
    if (trustProxy) return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
    return req.socket.remoteAddress || 'unknown';
  }

  function requestIsSecure(req) {
    if (req.socket.encrypted) return true;
    return trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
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

  function getSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies.chimera_session || cookies.porkfolio_session;
    const session = token ? sessions.get(token) : null;
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(token);
      return null;
    }
    session.expiresAt = Date.now() + sessionTtlMs;
    session.lastSeenAt = Date.now();
    if (session.expertMode === true && (!Number.isSafeInteger(session.expertModeExpiresAt) || session.expertModeExpiresAt <= Date.now())) {
      session.expertMode = false;
      session.expertModeExpiresAt = null;
    }
    return session;
  }

  function createSession(username, req) {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const session = {
      id: crypto.randomUUID(), username, role: 'admin', csrf: crypto.randomBytes(24).toString('base64url'),
      createdAt: now, authenticatedAt: now, lastSeenAt: now, expiresAt: now + sessionTtlMs,
      expertMode: false, expertModeExpiresAt: null,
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
    return { token, session };
  }

  function tokenMatches(left, right) {
    const a = Buffer.from(String(left || ''));
    const b = Buffer.from(String(right || ''));
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function sessionCookie(token, maxAge = Math.floor(sessionTtlMs / 1000)) {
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

  function serveFile(req, res, filePath, cache = false) {
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
    const stat = fs.statSync(filePath);
    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = String(req.headers.range || '');
    if (range) {
      const match = range.match(/^bytes=(\d*)-(\d*)$/);
      if (!match) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}`, 'Content-Length': 0 });
        res.end();
        return true;
      }
      if (match[1]) start = Number(match[1]);
      if (match[2]) end = Number(match[2]);
      if (!match[1] && match[2]) start = Math.max(0, stat.size - Number(match[2]));
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}`, 'Content-Length': 0 });
        res.end();
        return true;
      }
      end = Math.min(end, stat.size - 1);
      status = 206;
    }
    const headers = {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': Math.max(0, end - start + 1),
      'Cache-Control': cache ? 'public, max-age=3600' : 'private, no-cache',
      'Accept-Ranges': 'bytes',
      'ETag': `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`,
      'Last-Modified': stat.mtime.toUTCString(),
    };
    if (cache) transportMetrics.staticCacheRequests += 1;
    if (status === 200 && (req.headers['if-none-match'] === headers.ETag || (!req.headers['if-none-match'] && req.headers['if-modified-since'] && Date.parse(req.headers['if-modified-since']) >= Math.trunc(stat.mtimeMs / 1000) * 1000))) {
      if (cache) transportMetrics.staticCacheHits += 1;
      res.writeHead(304, { 'Cache-Control': headers['Cache-Control'], 'ETag': headers.ETag, 'Last-Modified': headers['Last-Modified'] });
      res.end();
      return true;
    }
    const extension = path.extname(filePath).toLowerCase();
    const compressible = ['.html', '.js', '.css', '.json', '.svg', '.webmanifest'].includes(extension);
    const acceptedEncoding = String(req.headers['accept-encoding'] || '');
    const encoding = status === 200 && stat.size >= 1024 && compressible
      ? (/\bbr\b/.test(acceptedEncoding) ? 'br' : /\bgzip\b/.test(acceptedEncoding) ? 'gzip' : null)
      : null;
    if (encoding) {
      delete headers['Content-Length'];
      headers['Content-Encoding'] = encoding;
      headers.Vary = 'Accept-Encoding';
    }
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') { res.end(); return true; }
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', error => res.destroy(error));
    if (encoding === 'br') stream.pipe(zlib.createBrotliCompress()).pipe(res);
    else if (encoding === 'gzip') stream.pipe(zlib.createGzip()).pipe(res);
    else stream.pipe(res);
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

  function serveRendererHtml(req, res, filePath) {
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
    const iconSrc = `/build/icon.png?v=${encodeURIComponent(build.id || build.revision || 'development')}`;
    const body = Buffer.from(
      fs.readFileSync(filePath, 'utf8').replaceAll('__CHIMERA_ICON_SRC__', iconSrc),
      'utf8',
    );
    const headers = {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'private, no-cache',
      'Accept-Ranges': 'bytes',
      'ETag': `W/"${body.length.toString(16)}-${Math.trunc(Date.now() / 1000).toString(16)}"`,
      'Last-Modified': new Date().toUTCString(),
    };
    if (req.headers['if-none-match'] === headers.ETag) {
      res.writeHead(304, {
        'Cache-Control': headers['Cache-Control'],
        'ETag': headers['ETag'],
        'Last-Modified': headers['Last-Modified'],
      });
      res.end();
      return true;
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    res.end(body);
    return true;
  }

  function readinessRoots() {
    const configuredRoots = Array.isArray(settings.get('allowedRoots', null)) && settings.get('allowedRoots', null).length
      ? settings.get('allowedRoots', null).map(value => path.resolve(String(value)))
      : [paths.root, ...OPTIONAL_ROOTS].map(value => path.resolve(String(value)));
    const resolvedRoots = [...new Set(configuredRoots)];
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
        policy: root === paths.root ? 'data-root' : null,
      };
      try {
        const stat = fs.statSync(root);
        if (!stat.isDirectory()) throw new Error('Pad is geen map.');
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
      ready: roots.some(root => root.state === 'mounted') && inaccessibleCount === 0 && notMountedCount === 0,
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

  async function handleRequest(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    setSecurityHeaders(res, { legacyWindow: ['/donation.html', '/splash.html', '/system-view.html'].includes(pathname) });
    if (!hostAllowed(req)) return json(res, 421, { ok: false, error: 'Host is niet toegestaan.' });
    const session = getSession(req);
    const configured = Boolean(settings.get('admin.passwordHash', ''));
    const readRequest = req.method === 'GET' || req.method === 'HEAD';

    if (readRequest && pathname === '/health/live') return json(res, 200, { status: 'live', version, build });
    if (readRequest && pathname === '/health/ready') {
      const readiness = readinessRoots();
      const dataRootEntry = readiness.roots.find(item => item.path === paths.root) || {};
      return json(res, configured ? 200 : 503, {
        status: configured ? (readiness.ready ? 'ready' : 'attention') : 'setup-required',
        database: true,
        dataWritable: Boolean(dataRootEntry.writable),
        build,
        readiness,
      });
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
        return json(res, error.statusCode || 503, { name: 'Chimera Verified Payloads', payloads: [], error: 'Catalogus tijdelijk niet beschikbaar.' }, {
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        });
      }
    }
    if (readRequest && pathname === '/payloads/chimera-beacon.elf') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      return serveFile(req, res, path.join(appRoot, 'build', 'payloads', 'chimera-beacon.elf'), true) || json(res, 404, { error: 'Chimera Beacon is niet in deze build opgenomen.' });
    }
    if (readRequest && pathname.startsWith('/game-update-package/') && registry.gameUpdates) {
      const handoff = registry.gameUpdates.resolvePackageHandoff(pathname);
      if (!handoff) return json(res, 404, { ok: false, error: 'Package-link ontbreekt of is verlopen.' }, { 'Cache-Control': 'no-store' });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${handoff.filename.replace(/["\r\n]/g, '_')}"`);
      return serveFile(req, res, handoff.file, false) || json(res, 404, { ok: false, error: 'Packagebestand ontbreekt.' });
    }
    if (readRequest && pathname.startsWith('/ps4-package/') && registry.ps4PackageBackups) {
      const handoff = registry.ps4PackageBackups.resolvePackageHandoff(pathname);
      if (!handoff) return json(res, 404, { ok: false, error: 'Package-link ontbreekt of is verlopen.' }, { 'Cache-Control': 'no-store' });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${handoff.filename.replace(/["\r\n]/g, '_')}"`);
      res.setHeader('X-Content-SHA256', handoff.sha256);
      return serveFile(req, res, handoff.filePath, false) || json(res, 404, { ok: false, error: 'Packagebestand ontbreekt.' });
    }
    if (readRequest && pathname.startsWith('/ps5-native-package/') && registry.ps5NativePackages) {
      const handoff = registry.ps5NativePackages.resolvePackageHandoff(pathname);
      if (!handoff) return json(res, 404, { ok: false, error: 'PS5 package-link ontbreekt of is verlopen.' }, { 'Cache-Control': 'no-store' });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${handoff.filename.replace(/["\r\n]/g, '_')}"`);
      res.setHeader('X-Content-SHA256', handoff.sha256);
      return serveFile(req, res, handoff.filePath, false) || json(res, 404, { ok: false, error: 'PS5 packagebestand ontbreekt.' });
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

    if (req.method === 'POST' && pathname === '/api/setup/test-ftp') {
      if (configured) return json(res, 409, { ok: false, error: 'Setup is al voltooid.' });
      if (!originAllowed(req)) return json(res, 403, { ok: false, error: 'Ongeldige origin.' });
      if (!setupAuthorized(req)) return json(res, 403, { ok: false, error: 'Geldig eenmalig bootstrap-token vereist.' });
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
      if (!originAllowed(req)) return json(res, 403, { ok: false, error: 'Ongeldige origin.' });
      if (!setupAuthorized(req)) return json(res, 403, { ok: false, error: 'Geldig eenmalig bootstrap-token vereist.' });
      if (!setupLimiter.consume(requestIp(req))) return json(res, 429, { ok: false, error: 'Te veel pogingen.' });
      if (setupInProgress) return json(res, 409, { ok: false, error: 'Setup wordt al uitgevoerd.' });
      setupInProgress = true;
      try {
        const body = await readJson(req, 64 * 1024);
        const username = String(body.username || '').trim();
        if (!/^[\p{L}\p{N}_.-]{3,64}$/u.test(username)) throw new Error('Gebruikersnaam moet 3–64 geldige tekens bevatten.');
        if (body.safetyConfirmed !== true) throw new Error('Bevestig eerst de backup- en veiligheidsinstellingen.');
        const mounted = mountedRoots(paths.root);
        const requestedRoots = normalizeAllowedRoots(body.allowedRoots, paths.root);
        if (requestedRoots.some(root => !mounted.includes(root))) throw new Error('Een toegestane root is niet als servervolume gekoppeld.');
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
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message }); }
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      if (!configured) return json(res, 409, { ok: false, error: 'Voltooi eerst de setup.' });
      if (!originAllowed(req)) return json(res, 403, { ok: false, error: 'Ongeldige origin.' });
      const key = requestIp(req);
      if (!loginLimiter.consume(key)) return json(res, 429, { ok: false, error: 'Te veel aanmeldpogingen. Probeer later opnieuw.' });
      try {
        const body = await readJson(req, 32 * 1024);
        const username = String(body.username || '').trim();
        const validUser = username === settings.get('admin.username', '');
        const validPassword = await verifyPassword(body.password, settings.get('admin.passwordHash', ''));
        if (!validUser || !validPassword) {
          logger.audit('login-failed', { username, ip: key });
          return json(res, 401, { ok: false, error: 'Ongeldige gebruikersnaam of wachtwoord.' });
        }
        if (!totp.verifyLoginCode(body.totpCode)) {
          logger.audit('login-totp-failed', { username, ip: key });
          return json(res, 401, { ok: false, error: 'Tweestapsverificatiecode ongeldig.' });
        }
        loginLimiter.clear(key);
        const created = createSession(username, req);
        logger.audit('login-succeeded', { username, sessionId: created.session.id });
        return json(res, 200, { ok: true, csrfToken: created.session.csrf }, { 'Set-Cookie': sessionCookie(created.token) });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message }); }
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies.chimera_session || cookies.porkfolio_session;
      if (token) sessions.delete(token);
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
      if (pathname.startsWith('/api/')) return json(res, 401, { ok: false, error: 'Authenticatie vereist.' });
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
        sessions: [...sessions.entries()].map(([token, item]) => ({
          id: item.id, username: item.username, createdAt: item.createdAt, lastSeenAt: item.lastSeenAt,
          expiresAt: item.expiresAt, ip: item.ip, userAgent: item.userAgent, current: token === current,
        })).sort((a, b) => b.lastSeenAt - a.lastSeenAt),
      });
    }
    if (req.method === 'POST' && pathname === '/api/auth/sessions/revoke') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const body = await readJson(req, 8 * 1024);
        const id = String(body.id || '');
        if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Ongeldige sessie-ID.');
        let removed = false;
        let removedCurrent = false;
        const currentToken = parseCookies(req.headers.cookie).chimera_session || parseCookies(req.headers.cookie).porkfolio_session;
        for (const [token, item] of sessions) if (item.id === id) {
          sessions.delete(token); removed = true; removedCurrent = token === currentToken; break;
        }
        logger.audit('session-revoked', { sessionId: id, removed, bySessionId: session.id });
        const headers = removedCurrent ? { 'Set-Cookie': sessionCookie('', 0) } : {};
        return json(res, 200, { ok: true, removed, current: removedCurrent }, headers);
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message }); }
    }
    if (req.method === 'POST' && pathname === '/api/auth/password') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const body = await readJson(req, 32 * 1024);
        if (!await verifyPassword(body.currentPassword, settings.get('admin.passwordHash', ''))) throw new Error('Huidig wachtwoord is onjuist.');
        const nextHash = await hashPassword(body.newPassword);
        settings.set('admin.passwordHash', nextHash);
        let revoked = 0;
        const currentToken = parseCookies(req.headers.cookie).chimera_session || parseCookies(req.headers.cookie).porkfolio_session;
        for (const [token] of sessions) if (token !== currentToken) { sessions.delete(token); revoked += 1; }
        logger.audit('password-changed', { username: session.username, otherSessionsRevoked: revoked });
        return json(res, 200, { ok: true, otherSessionsRevoked: revoked });
      } catch (error) {
        setupInProgress = false;
        return json(res, error.statusCode || 400, { ok: false, error: error.message });
      }
    }

    if (req.method === 'POST' && pathname === '/api/import/uploads') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const body = await readJson(req, 512 * 1024);
        const result = importUploads.create({ owner: session.username, files: body.files });
        logger.audit?.('import-upload-created', { username: session.username, sessionId: result.id, fileCount: result.fileCount, bytesExpected: result.bytesExpected });
        return json(res, 201, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'UPLOAD_FAILED' }); }
    }
    if (req.method === 'GET' && pathname === '/api/import/uploads') {
      return json(res, 200, { ok: true, result: importUploads.list(session.username) }, { 'Cache-Control': 'no-store' });
    }
    const importUploadRoute = pathname.match(/^\/api\/import\/uploads\/([0-9a-f-]{36})(?:\/files\/([0-9a-f-]{36}))?$/i);
    if (importUploadRoute && req.method === 'GET' && !importUploadRoute[2]) {
      try { return json(res, 200, { ok: true, result: importUploads.get(importUploadRoute[1], session.username) }, { 'Cache-Control': 'no-store' }); }
      catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'UPLOAD_FAILED' }); }
    }
    if (importUploadRoute && req.method === 'PUT' && importUploadRoute[2]) {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const result = await importUploads.writeChunk({
          id: importUploadRoute[1],
          fileId: importUploadRoute[2],
          owner: session.username,
          offset: req.headers['upload-offset'],
          length: req.headers['content-length'],
          chunkSha256: req.headers['x-chunk-sha256'],
          stream: req,
        });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store', 'Upload-Offset': String(result.files.find(file => file.id === importUploadRoute[2]).offset) });
      } catch (error) {
        const headers = { 'Cache-Control': 'no-store' };
        if (Number.isSafeInteger(error.expectedOffset)) headers['Upload-Offset'] = String(error.expectedOffset);
        return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'UPLOAD_FAILED' }, headers);
      }
    }
    if (importUploadRoute && req.method === 'DELETE' && !importUploadRoute[2]) {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const result = importUploads.cancel(importUploadRoute[1], session.username);
        logger.audit?.('import-upload-cancelled', { username: session.username, sessionId: result.id });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'UPLOAD_FAILED' }); }
    }
    if (req.method === 'GET' && pathname === '/api/media/imports') {
      try {
        const titleId = new URL(req.url, 'http://localhost').searchParams.get('titleId');
        return json(res, 200, { ok: true, result: mediaImports.list(titleId || null) }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'MEDIA_IMPORT_FAILED' }); }
    }
    if (req.method === 'POST' && pathname === '/api/media/imports/finalize') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const body = await readJson(req, 32 * 1024);
        const result = await mediaImports.finalizeFromUpload({ ...body, uploadStore: importUploads, owner: session.username });
        logger.audit?.('media-import-finalized', { username: session.username, assetId: result.id, titleId: result.titleId, kind: result.kind, bytes: result.bytes, preferred: result.preferred });
        return json(res, 201, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'MEDIA_IMPORT_FAILED' }); }
    }
    if (req.method === 'POST' && pathname === '/api/media/imports/preferred') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const body = await readJson(req, 16 * 1024);
        const result = mediaImports.setPreferred(body);
        logger.audit?.('media-cover-preferred', { username: session.username, titleId: result.titleId, assetId: result.preferredAssetId });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'MEDIA_IMPORT_FAILED' }); }
    }
    if (req.method === 'POST' && pathname === '/api/import/jobs') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const body = await readJson(req, 32 * 1024);
        const result = await importJobs.createFromUpload({ uploadSessionId: body.uploadSessionId, owner: session.username });
        logger.audit?.('import-job-created', { username: session.username, jobId: result.id, uploadSessionId: result.uploadSessionId, state: result.state });
        return json(res, 201, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'IMPORT_FAILED' }); }
    }
    if (req.method === 'GET' && pathname === '/api/import/jobs') return json(res, 200, { ok: true, result: importJobs.list(session.username) }, { 'Cache-Control': 'no-store' });
    if (req.method === 'GET' && pathname === '/api/import/destinations') {
      const result = managedImportRoots().map(item => {
        let availableBytes = null;
        try {
          const stats = fs.statfsSync(path.resolve(String(item.path)));
          availableBytes = Number(stats.bavail) * Number(stats.bsize);
          if (!Number.isSafeInteger(availableBytes)) availableBytes = null;
        } catch (_) { availableBytes = null; }
        return { id: String(item.id), label: String(item.label || item.name || item.id), availableBytes };
      });
      return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
    }
    const importJobRoute = pathname.match(/^\/api\/import\/jobs\/([0-9a-f-]{36})(?:\/(validate|finalize))?$/i);
    if (importJobRoute && req.method === 'GET' && !importJobRoute[2]) {
      try { return json(res, 200, { ok: true, result: importJobs.get(importJobRoute[1], session.username) }, { 'Cache-Control': 'no-store' }); }
      catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'IMPORT_FAILED' }); }
    }
    if (importJobRoute && req.method === 'POST' && importJobRoute[2]) {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const body = await readJson(req, 32 * 1024);
        const result = importJobRoute[2] === 'validate'
          ? importJobs.markReady(importJobRoute[1], session.username, body)
          : await importJobs.finalize(importJobRoute[1], session.username, body);
        logger.audit?.(`import-job-${importJobRoute[2]}`, { username: session.username, jobId: result.id, state: result.state, destination: result.destination });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'IMPORT_FAILED' }); }
    }
    if (importJobRoute && req.method === 'DELETE' && !importJobRoute[2]) {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const result = importJobs.cancel(importJobRoute[1], session.username);
        logger.audit?.('import-job-cancelled', { username: session.username, jobId: result.id });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'IMPORT_FAILED' }); }
    }
    if (req.method === 'GET' && pathname === '/api/import/archive/capabilities') {
      return json(res, 200, { ok: true, result: archiveWorker.capabilities() }, { 'Cache-Control': 'no-store' });
    }
    const archiveJobRoute = pathname.match(/^\/api\/import\/jobs\/([0-9a-f-]{36})\/archives(?:\/(extract))?$/i);
    if (archiveJobRoute && req.method === 'GET' && !archiveJobRoute[2]) {
      try { return json(res, 200, { ok: true, result: await archiveWorker.inspectJob(archiveJobRoute[1], session.username) }, { 'Cache-Control': 'no-store' }); }
      catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'ARCHIVE_FAILED' }); }
    }
    if (archiveJobRoute && req.method === 'POST' && archiveJobRoute[2] === 'extract') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const body = await readJson(req, 16 * 1024);
        const result = await archiveWorker.extract({ jobId: archiveJobRoute[1], owner: session.username, relativePath: body.relativePath });
        logger.audit?.('import-archive-extracted', { username: session.username, jobId: result.jobId, archive: result.archive, entryCount: result.entryCount, originalRetained: result.originalRetained });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'ARCHIVE_FAILED' }); }
    }
    const classificationRoute = pathname.match(/^\/api\/import\/jobs\/([0-9a-f-]{36})\/classification$/i);
    if (classificationRoute && req.method === 'GET') {
      try { return json(res, 200, { ok: true, result: importClassifier.get(classificationRoute[1], session.username) }, { 'Cache-Control': 'no-store' }); }
      catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'CLASSIFIER_FAILED' }); }
    }
    if (classificationRoute && req.method === 'POST') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const result = await importClassifier.classify(classificationRoute[1], session.username);
        logger.audit?.('import-job-classified', { username: session.username, jobId: result.jobId, status: result.status, componentCount: result.components.length, issueCount: result.issues.length });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'CLASSIFIER_FAILED' }); }
    }
    const manifestRoute = pathname.match(/^\/api\/import\/jobs\/([0-9a-f-]{36})\/manifest(?:\/(preview))?$/i);
    if (manifestRoute && req.method === 'POST') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' });
      try {
        const body = await readJson(req, 16 * 1024);
        const result = manifestRoute[2] === 'preview'
          ? portableManifests.preview(manifestRoute[1], session.username, body)
          : portableManifests.create(manifestRoute[1], session.username, body);
        if (!manifestRoute[2]) logger.audit?.('import-manifest-created', { username: session.username, jobId: manifestRoute[1], schemaVersion: result.manifest.schemaVersion, sha256: result.sha256 });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'MANIFEST_FAILED' }); }
    }

    if (req.method === 'POST' && pathname.startsWith('/api/commands/')) {
      if (!originAllowed(req)) return json(res, 403, { ok: false, error: 'Ongeldige origin.' }, { 'Cache-Control': 'no-store' });
      const command = decodeURIComponent(pathname.slice('/api/commands/'.length));
      if (registry.isMutating(command) && !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF-controle mislukt.' }, { 'Cache-Control': 'no-store' });
      try {
        const body = await readJson(req, registry.requestBodyLimit(command));
        const args = decodeIpcValue(Array.isArray(body.args) ? body.args : []);
        const input = args.length > 1 ? args : args[0];
        const result = await registry.invoke(command, input, { session, requestIp: requestIp(req) });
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
      else if (pathname.startsWith('/pork-cache/')) { filePath = safeStaticPath(paths.cache, pathname.slice('/pork-cache/'.length)); cache = true; }
      else filePath = safeStaticPath(path.join(appRoot, 'renderer'), pathname);
      // Renderer and source assets are not content-hashed. Revalidate them on
      // every navigation so a health-gated deployment cannot leave a browser
      // running an old JS bundle against a newer server API.
      if (path.extname(pathname || '') === '.html') return serveRendererHtml(req, res, filePath);
      if (serveFile(req, res, filePath, cache)) return;
    }

    return json(res, 404, { ok: false, error: 'Niet gevonden.' });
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
    const url = new URL(req.url, 'http://localhost');
    const session = getSession(req);
    if (url.pathname !== '/ws' || !hostAllowed(req) || !originAllowed(req) || !session) return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });
  wss.on('connection', ws => {
    sockets.add(ws);
    transportMetrics.wsConnections += 1;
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

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [token, session] of sessions) if (session.expiresAt <= now) sessions.delete(token);
    payloadManagerProxy.cleanup();
    elfArsenalProxy.cleanup();
    importUploads.expire();
  }, 60 * 1000);
  cleanupTimer.unref();

  return {
    server,
    broadcast(channel, ...args) {
      const message = JSON.stringify({ channel, args });
      const outcome = broadcastToSockets(sockets, message);
      if (outcome.closed) {
        transportMetrics.slowClientsClosed += outcome.closed;
        logger.warn('Trage WebSocket-client afgesloten', { count: outcome.closed, channel });
      }
    },
    listen(port = 6967, host = '0.0.0.0') {
      if (!isLoopbackHost(host) && (!publicOrigin || !trustProxy || !secureCookies)) {
        return Promise.reject(new Error('Niet-loopback serverbinding vereist CHIMERA_PUBLIC_ORIGIN=https://…, CHIMERA_TRUST_PROXY=1 en veilige cookies.'));
      }
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(server.address()); });
      });
    },
    close() {
      clearInterval(cleanupTimer);
      for (const ws of sockets) ws.terminate();
      return new Promise(resolve => wss.close(() => server.close(resolve)));
    },
  };
}

module.exports = { MAX_WS_BUFFERED_BYTES, broadcastToSockets, commandErrorCode, createAppServer, createRateLimiter, isLoopbackAddress, isLoopbackHost, parseCookies, readJson };
