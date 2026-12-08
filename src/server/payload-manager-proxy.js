'use strict';

const crypto = require('crypto');
const http = require('http');

const PREFIX = '/ps5-proxy/payload-manager';
const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const STATIC_ROUTES = new Set(['/', '/index.html', '/favicon.svg', '/icon.png', '/cache.appcache']);
const EXACT_ROUTES = new Set([
  '/list_payloads', '/version', '/getip', '/get_config', '/set_config',
  '/autoload_status', '/autoload_clear', '/abort', '/log', '/events',
  '/repository_payloads', '/repository_refresh', '/repository_install',
  '/repository_push', '/repository_install_push', '/sources_list',
  '/sources_set', '/sources_add', '/sources_remove', '/usb_move_check',
  '/usb_move_perform', '/processes_list',
]);

const PROXY_CSP = [
  "default-src 'self' data: blob:", "base-uri 'none'", "object-src 'none'",
  "frame-ancestors 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:", "connect-src 'self' https:", "media-src 'self' blob:",
].join('; ');

function validPort(value, fallback = 8084) {
  const port = Number(value || fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Ongeldige Payload Manager-poort.');
  return port;
}

function endpoint(settings, portSetting = 'payloadManager.port', defaultPort = 8084) {
  const host = String(settings.get('ftp.host', '') || '').trim();
  if (!host || !/^[a-z0-9.:-]+$/i.test(host)) throw new Error('Configureer eerst het IP-adres van je PS5.');
  return { host, port: validPort(settings.get(portSetting, defaultPort), defaultPort) };
}

function allowedRemoteRoute(route) {
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//') || route.includes('..') || /[\0\r\n]/.test(route)) return false;
  if (STATIC_ROUTES.has(route) || EXACT_ROUTES.has(route)) return true;
  if (/^\/manage:(?:upload|check|delete)$/.test(route)) return true;
  // Launches go through Chimera's native preflight so the embedded upstream UI
  // cannot bypass active-process conflict detection.
  return false;
}

function allowedConsoleRoute(route) {
  return typeof route === 'string' && route.length <= 4096 && route.startsWith('/') && !route.startsWith('//') && !route.includes('..') && !/[\0\r\n]/.test(route);
}

function rewritePayloadManagerHtml(value, tokenBase, expectedPrefix = PREFIX) {
  const html = Buffer.isBuffer(value) ? value.toString('utf8') : String(value || '');
  const base = String(tokenBase || '').replace(/\/$/, '');
  if (!base.startsWith(`${expectedPrefix}/t/`)) throw new Error('Ongeldige PS5 WebUI-proxybasis.');
  return html
    .replace(/(["'`])\/(?!\/)/g, `$1${base}/`)
    .replace(/url\(\/(?!\/)/g, `url(${base}/`);
}

function proxyHeaders(res) {
  res.setHeader('Content-Security-Policy', PROXY_CSP);
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  // The iframe deliberately has an opaque sandbox origin. Its bearer token is
  // in the route, so no Chimera session cookie or credentials are required.
  res.setHeader('Access-Control-Allow-Origin', 'null');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
}

function createPayloadManagerProxy({
  settings,
  logger,
  tokenTtlMs = 30 * 60 * 1000,
  prefix = PREFIX,
  serviceName = 'Payload Manager',
  portSetting = 'payloadManager.port',
  defaultPort = 8084,
  routeAllowed = allowedRemoteRoute,
} = {}) {
  const grants = new Map();

  function issueGrant(session) {
    const token = crypto.randomBytes(32).toString('base64url');
    grants.set(token, { sessionId: session.id, expiresAt: Date.now() + tokenTtlMs });
    return token;
  }

  function validGrant(token) {
    if (!TOKEN_PATTERN.test(token || '')) return false;
    const grant = grants.get(token);
    if (!grant) return false;
    if (grant.expiresAt <= Date.now()) {
      grants.delete(token);
      return false;
    }
    grant.expiresAt = Date.now() + tokenTtlMs;
    return true;
  }

  function parseTokenPath(pathname) {
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = pathname.match(new RegExp(`^${escapedPrefix}/t/([A-Za-z0-9_-]{32,128})(/.*)?$`));
    if (!match) return null;
    return { token: match[1], remotePath: match[2] || '/' };
  }

  function writeProxyError(res, status, message) {
    proxyHeaders(res);
    const body = Buffer.from(JSON.stringify({ ok: false, error: message }));
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
    res.end(body);
  }

  function proxyRequest(req, res, url, parsed) {
    const target = endpoint(settings, portSetting, defaultPort);
    const remoteRoute = parsed.remotePath;
    if (!routeAllowed(remoteRoute)) {
      writeProxyError(res, 404, `Deze ${serviceName}-route is niet toegestaan.`);
      return;
    }

    const contentLength = Number(req.headers['content-length'] || 0);
    if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > MAX_UPLOAD_BYTES) {
      writeProxyError(res, 413, `${serviceName}-upload is te groot.`);
      return;
    }

    const requestHeaders = { Accept: String(req.headers.accept || '*/*') };
    if (req.headers['content-type']) requestHeaders['Content-Type'] = String(req.headers['content-type']);
    if (contentLength) requestHeaders['Content-Length'] = String(contentLength);

    const upstream = http.request({
      hostname: target.host,
      port: target.port,
      path: remoteRoute + url.search,
      method: req.method,
      headers: requestHeaders,
    }, upstreamResponse => {
      const contentType = String(upstreamResponse.headers['content-type'] || 'application/octet-stream');
      const isHtml = remoteRoute === '/' || remoteRoute === '/index.html' || contentType.includes('text/html');
      const isTextAsset = isHtml || /(?:javascript|text\/css)/i.test(contentType);
      proxyHeaders(res);

      if (!isTextAsset) {
        const headers = { 'Content-Type': contentType };
        if (upstreamResponse.headers['content-disposition']) headers['Content-Disposition'] = upstreamResponse.headers['content-disposition'];
        if (upstreamResponse.headers['content-length']) headers['Content-Length'] = upstreamResponse.headers['content-length'];
        res.writeHead(upstreamResponse.statusCode || 502, headers);
        if (req.method === 'HEAD') { upstreamResponse.resume(); res.end(); return; }
        let responseBytes = 0;
        upstreamResponse.on('data', chunk => {
          responseBytes += chunk.length;
          if (remoteRoute !== '/events' && responseBytes > MAX_RESPONSE_BYTES) {
            upstreamResponse.destroy(new Error(`${serviceName}-antwoord is te groot.`));
            res.destroy();
          }
        });
        upstreamResponse.on('error', error => res.destroy(error));
        upstreamResponse.pipe(res);
        return;
      }

      const chunks = [];
      let size = 0;
      upstreamResponse.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) upstreamResponse.destroy(new Error(`${serviceName}-pagina is te groot.`));
        else chunks.push(chunk);
      });
      upstreamResponse.on('end', () => {
        const tokenBase = `${prefix}/t/${parsed.token}`;
        const body = Buffer.from(rewritePayloadManagerHtml(Buffer.concat(chunks), tokenBase, prefix));
        res.writeHead(upstreamResponse.statusCode || 200, {
          'Content-Type': isHtml ? 'text/html; charset=utf-8' : contentType,
          'Content-Length': body.length,
          'Cache-Control': 'no-store',
        });
        res.end(body);
      });
      upstreamResponse.on('error', error => {
        if (!res.headersSent) writeProxyError(res, 502, error.message);
        else res.destroy(error);
      });
    });

    const longRequest = remoteRoute === '/events' || remoteRoute === '/manage:upload' || remoteRoute === '/repository_install_push';
    if (!longRequest) upstream.setTimeout(15000, () => upstream.destroy(new Error(`${serviceName} reageert niet.`)));
    upstream.on('error', error => {
      logger?.warn?.(`${serviceName}-proxy mislukt`, { route: remoteRoute, error: error.message });
      if (!res.headersSent) writeProxyError(res, 502, `${serviceName} is niet bereikbaar op de geconfigureerde PS5-poort.`);
      else res.destroy(error);
    });

    if (req.method === 'POST') {
      let uploaded = 0;
      req.on('data', chunk => {
        uploaded += chunk.length;
        if (uploaded > MAX_UPLOAD_BYTES) {
          upstream.destroy(new Error(`${serviceName}-upload is te groot.`));
          req.destroy();
        } else upstream.write(chunk);
      });
      req.on('end', () => upstream.end());
      req.on('error', error => upstream.destroy(error));
    } else upstream.end();
  }

  function handle(req, res, url, session) {
    const pathname = url.pathname;
    if (pathname === prefix || pathname === `${prefix}/`) {
      if (!session) return false;
      const token = issueGrant(session);
      res.writeHead(302, { Location: `${prefix}/t/${token}/`, 'Content-Length': 0, 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }

    const parsed = parseTokenPath(pathname);
    if (!parsed) return false;
    if (!validGrant(parsed.token)) {
      writeProxyError(res, 401, `${serviceName}-proxysessie is verlopen. Verbind opnieuw.`);
      return true;
    }
    if (req.method === 'OPTIONS') {
      proxyHeaders(res);
      res.writeHead(204, { 'Content-Length': 0 });
      res.end();
      return true;
    }
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) {
      writeProxyError(res, 405, 'HTTP-methode is niet toegestaan.');
      return true;
    }
    proxyRequest(req, res, url, parsed);
    return true;
  }

  function cleanup() {
    const now = Date.now();
    for (const [token, grant] of grants) if (grant.expiresAt <= now) grants.delete(token);
  }

  return { handle, cleanup, prefix };
}

module.exports = {
  PREFIX,
  allowedConsoleRoute,
  allowedRemoteRoute,
  createPayloadManagerProxy,
  rewritePayloadManagerHtml,
};
