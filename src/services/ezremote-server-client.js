'use strict';

const http = require('http');
const path = require('path');

const CLIENT_TYPES = Object.freeze({ ftp: 0, sftp: 1, smb: 2, webdav: 3, http: 4, https: 4, nfs: 5 });
const DOWNLOAD_STATES = Object.freeze({ 0: 'pending', 1: 'downloading', 2: 'resumed', 3: 'failed', 4: 'success' });
const ACTIVE_STATES = new Set(['pending', 'downloading', 'resumed']);
const DEFAULT_DESTINATION_ROOTS = Object.freeze(['/data/ezremote/', '/data/pkg/', '/mnt/usb/']);

function cleanText(value, limit = 2_048) {
  return String(value == null ? '' : value).replace(/[\0\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, limit);
}

function normalizePs5Path(value, roots = DEFAULT_DESTINATION_ROOTS) {
  const raw = String(value || '').replace(/\\/g, '/');
  if (!raw.startsWith('/') || raw === '/' || raw.includes('\0')) throw new Error('Een absoluut PS5-doelpad is vereist.');
  if (raw.split('/').includes('..')) throw new Error('PS5-doelpad mag geen .. bevatten.');
  const normalized = path.posix.normalize(raw);
  if (!normalized.startsWith('/') || normalized === '/' || normalized.split('/').includes('..')) throw new Error('Ongeldig PS5-doelpad.');
  const allowed = roots.map(root => `${path.posix.normalize(String(root || '')).replace(/\/+$/, '')}/`);
  if (!allowed.some(root => `${normalized}/`.startsWith(root))) {
    throw new Error(`PS5-doelpad valt buiten de veilige ezRemote-roots: ${allowed.join(', ')}`);
  }
  return normalized;
}

function normalizeSourcePath(base, requested) {
  const rawBase = String(base || '/').replace(/\\/g, '/');
  const rawRequested = String(requested || '').replace(/\\/g, '/');
  if (rawBase.includes('\0') || rawRequested.includes('\0')) throw new Error('Ongeldig bronpad.');
  if (rawRequested.split('/').includes('..')) throw new Error('Bronpad mag geen .. bevatten.');
  const normalized = path.posix.normalize(path.posix.join('/', rawBase, rawRequested));
  if (!normalized.startsWith('/') || normalized === '/') throw new Error('Kies een bestand of map in de remote bron.');
  return normalized;
}

function sourceUrl(source) {
  const protocol = String(source?.protocol || '').toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(CLIENT_TYPES, protocol)) throw new Error('Deze bron wordt niet door ezRemote Server ondersteund.');
  const host = cleanText(source.host, 253);
  if (!host || /[\s\0/]/.test(host)) throw new Error('Ongeldige remote host.');
  const port = Number(source.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Ongeldige remote poort.');
  const scheme = protocol === 'webdav' ? (port === 443 ? 'https' : 'http') : protocol;
  const displayHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${scheme}://${displayHost}:${port}`;
}

function buildDownloadRequest({ source, sourcePath, destinationPath, size = 0, id = Date.now(), password = '', destinationRoots } = {}) {
  const protocol = String(source?.protocol || '').toLowerCase();
  const numericId = Number(id);
  if (!Number.isSafeInteger(numericId) || numericId < 1) throw new Error('Ongeldig ezRemote-download-ID.');
  const bytes = Number(size || 0);
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('Ongeldige downloadgrootte.');
  const request = {
    type: CLIENT_TYPES[protocol],
    url: sourceUrl(source),
    username: cleanText(source.username, 128),
    password: String(password || '').slice(0, 1_024),
    src_path: normalizeSourcePath(source.path, sourcePath),
    dest_path: normalizePs5Path(destinationPath, destinationRoots),
    size: bytes,
    id: numericId,
  };
  if (['http', 'https', 'webdav'].includes(protocol)) request.http_server_type = cleanText(source.httpServerType || 'Apache', 64);
  return request;
}

function normalizeDownloadStates(value) {
  const rows = Array.isArray(value) ? value : [];
  return rows.slice(0, 2_000).map(item => {
    const code = Number(item?.state);
    const size = Math.max(0, Number(item?.file_size) || 0);
    const transferred = Math.max(0, Number(item?.bytes_transfered) || 0);
    return {
      path: cleanText(item?.path, 2_048),
      transferred,
      size,
      stateCode: Number.isInteger(code) ? code : -1,
      state: DOWNLOAD_STATES[code] || 'unknown',
      percent: size > 0 ? Math.min(100, Math.max(0, Math.round((transferred / size) * 100))) : (code === 4 ? 100 : 0),
      timestamp: Math.max(0, Number(item?.timestamp) || 0),
    };
  });
}

function createEzRemoteServerClient({ settings, hostProvider, timeout = 8_000, maxResponseBytes = 2 * 1024 * 1024 } = {}) {
  const endpoint = () => ({
    host: cleanText(hostProvider ? hostProvider() : settings?.get?.('ftp.host', ''), 253),
    port: Number(settings?.get?.('ezremote.serverPort', 6701)) || 6701,
  });

  function request(route, { method = 'GET', body = null } = {}) {
    const target = endpoint();
    if (!target.host) return Promise.reject(new Error('PS5-host is niet ingesteld.'));
    const payload = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    return new Promise((resolve, reject) => {
      const req = http.request({ host: target.host, port: target.port, path: route, method, timeout, headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {} }, response => {
        const chunks = [];
        let bytes = 0;
        response.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > maxResponseBytes) {
            response.destroy(new Error('ezRemote-antwoord is te groot.'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8').trim();
          if (response.statusCode < 200 || response.statusCode >= 300) return reject(new Error(`ezRemote Server antwoordde met HTTP ${response.statusCode}.`));
          resolve({ status: response.statusCode, text });
        });
      });
      req.on('timeout', () => req.destroy(new Error('ezRemote Server reageert niet tijdig.')));
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async function downloads() {
    const response = await request('/get_download_state');
    let parsed;
    try { parsed = response.text ? JSON.parse(response.text) : []; }
    catch (_) { throw new Error('ezRemote Server stuurde ongeldige downloadstatus terug.'); }
    return normalizeDownloadStates(parsed);
  }

  async function probe() {
    const target = endpoint();
    try {
      const [version, states] = await Promise.all([request('/version'), downloads()]);
      return {
        reachable: true,
        host: target.host,
        port: target.port,
        version: cleanText(version.text, 120) || 'onbekend',
        downloads: states,
        capabilities: { submit: true, resumeAfterServerRestart: true, pause: false, cancel: false, browse: false },
        webUi: `http://${target.host}:9090/`,
        warning: 'ezRemote Client WebUI gebruikt 9090; etaHEN DPI kan diezelfde poort gebruiken.',
      };
    } catch (error) {
      return { reachable: false, host: target.host, port: target.port, version: null, downloads: [], capabilities: { submit: false, pause: false, cancel: false, browse: false }, error: cleanText(error.message, 500) };
    }
  }

  async function submit(input) {
    const payload = buildDownloadRequest(input);
    await request('/download_url', { method: 'POST', body: payload });
    return { accepted: true, path: payload.dest_path, requestId: payload.id };
  }

  async function ensureDownload(input) {
    const payload = buildDownloadRequest(input);
    const existing = (await downloads()).filter(item => item.path === payload.dest_path).sort((a, b) => b.timestamp - a.timestamp)[0];
    if (existing?.state === 'success') return { submitted: false, completed: true, download: existing, path: payload.dest_path };
    if (existing && ACTIVE_STATES.has(existing.state)) return { submitted: false, completed: false, download: existing, path: payload.dest_path };
    if (existing?.state === 'failed') throw new Error('ezRemote meldt een eerdere mislukte download voor dit doelpad; kies een nieuw doelpad of ruim de upstream-taak eerst op.');
    await request('/download_url', { method: 'POST', body: payload });
    return { submitted: true, completed: false, download: null, path: payload.dest_path, requestId: payload.id };
  }

  async function waitFor(destinationPath, { progress, timeoutMs = 24 * 60 * 60 * 1_000, intervalMs = 2_000 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const item = (await downloads()).filter(row => row.path === destinationPath).sort((a, b) => b.timestamp - a.timestamp)[0];
      if (item) {
        progress?.({ bytesOverall: item.transferred, size: item.size, file: item.path });
        if (item.state === 'success') return item;
        if (item.state === 'failed') throw new Error(`ezRemote-download mislukt: ${item.path}`);
      }
      await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
    throw new Error('ezRemote-downloadstatus is na 24 uur verlopen; de PS5-taak kan nog actief zijn.');
  }

  return { endpoint, probe, downloads, submit, ensureDownload, waitFor };
}

module.exports = {
  createEzRemoteServerClient,
  buildDownloadRequest,
  normalizeDownloadStates,
  normalizePs5Path,
  normalizeSourcePath,
  CLIENT_TYPES,
  DOWNLOAD_STATES,
  DEFAULT_DESTINATION_ROOTS,
};
