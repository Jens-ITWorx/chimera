'use strict';

const http = require('http');
const path = require('path');

const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const OBSERVABILITY_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function safeText(value, limit = 255) {
  return String(value == null ? '' : value)
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, limit);
}

function boundedInteger(value, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0 } = {}) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.trunc(number))) : fallback;
}

function normalizeAutoloadStatus(data) {
  const source = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const rawList = Array.isArray(source.list)
    ? source.list
    : String(source.list || source.AUTOLOAD_LIST || '').split(',');
  const list = rawList.slice(0, 2_000).map(item => safeText(item, 255)).filter(Boolean);
  const total = boundedInteger(source.total, { max: 2_000, fallback: list.length });
  const done = boundedInteger(source.done, { max: Math.max(total, 2_000) });
  const remaining = boundedInteger(source.remaining, { min: -1, max: 86_400, fallback: -1 });
  const remainingMs = boundedInteger(source.remaining_ms, {
    min: -1, max: 86_400_000, fallback: remaining >= 0 ? remaining * 1_000 : -1,
  });
  const current = safeText(source.current, 255);
  let state = 'idle';
  if (remaining > 0) state = 'countdown';
  else if (/^done$/i.test(current) || (total > 0 && done >= total)) state = 'done';
  else if (current && !/^idle$/i.test(current)) state = 'running';
  else if (remaining === 0 && total > 0) state = 'running';
  return {
    supported: Object.keys(source).length > 0,
    state,
    remaining,
    remainingMs,
    total,
    done: Math.min(done, Math.max(total, done)),
    current,
    list,
    delaySeconds: boundedInteger(source.delay, { max: 3_600 }),
    killDiscPlayerOnStartup: Boolean(source.KILL_DISC_PLAYER_ON_STARTUP),
    scanUsbPayloads: Boolean(source.SCAN_USB_PAYLOADS),
  };
}

function normalizeProcesses(data) {
  const values = Array.isArray(data?.processes) ? data.processes : [];
  const processes = values.slice(0, 10_000).map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const rawPid = Number(item.pid);
    if (!Number.isInteger(rawPid) || rawPid < 1) return null;
    const pid = boundedInteger(rawPid, { min: 1, max: 4_194_304, fallback: -1 });
    const name = safeText(item.name, 255);
    if (pid < 1 || !name) return null;
    const memoryMiB = Number(item.memory);
    return {
      pid,
      name,
      memoryMiB: Number.isFinite(memoryMiB) ? Math.max(0, Math.min(1_048_576, Math.round(memoryMiB * 10) / 10)) : 0,
      daemon: Boolean(item.is_daemon),
    };
  }).filter(Boolean);
  return {
    supported: Array.isArray(data?.processes),
    total: processes.length,
    daemonCount: processes.filter(item => item.daemon).length,
    memoryMiB: Math.round(processes.reduce((total, item) => total + item.memoryMiB, 0) * 10) / 10,
    items: processes,
  };
}

function normalizeLogs(data) {
  const values = Array.isArray(data?.logs) ? data.logs : [];
  const lines = values.slice(-250).map(line => safeText(line, 1_024)).filter(Boolean);
  return { supported: Array.isArray(data?.logs), total: lines.length, truncated: values.length > lines.length, lines };
}

function validPort(value, fallback = 8084) {
  const port = Number(value || fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Ongeldige Payload Manager-poort.');
  return port;
}

function safePayloadInventory(listing) {
  const payloads = Array.isArray(listing?.payloads) ? listing.payloads : [];
  const metadata = listing?.meta && typeof listing.meta === 'object' && !Array.isArray(listing.meta) ? listing.meta : {};
  return payloads.slice(0, 2_000).map(value => {
    const payloadPath = String(value || '').replace(/\\/g, '/');
    const filename = path.posix.basename(payloadPath);
    const meta = metadata[filename] && typeof metadata[filename] === 'object' ? metadata[filename] : {};
    return {
      path: payloadPath.slice(0, 1_024),
      filename: filename.slice(0, 255),
      name: String(meta.display_name || filename).slice(0, 255),
      version: String(meta.version || '').slice(0, 64),
      source: String(meta.source || '').slice(0, 1_024),
      checksumVerified: /^[a-f0-9]{64}$/i.test(String(meta.checksum || '')),
    };
  }).filter(item => item.filename);
}

function safeSources(data) {
  const sources = Array.isArray(data?.sources) ? data.sources : [];
  return sources.slice(0, 100).map(source => ({
    id: String(source?.id || '').slice(0, 120),
    name: String(source?.name || '').slice(0, 255),
    url: String(source?.url || '').slice(0, 2_048),
    removable: Boolean(source?.removable),
  }));
}

function repositoryCount(data) {
  if (Array.isArray(data?.payloads)) return data.payloads.length;
  if (Array.isArray(data?.sources)) return data.sources.reduce((total, source) => total + (Array.isArray(source?.payloads) ? source.payloads.length : 0), 0);
  return 0;
}

function createPs5PayloadManagerClient({ settings, timeoutMs = 5000 } = {}) {
  function endpoint() {
    const host = String(settings.get('ftp.host', '') || '').trim();
    if (!host || !/^[a-z0-9.:-]+$/i.test(host)) throw new Error('Configureer eerst het IP-adres van je PS5.');
    const port = validPort(settings.get('payloadManager.port', 8084));
    const displayHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    return { host, port, url: `http://${displayHost}:${port}` };
  }

  function request(route, { method = 'GET', body = null, headers = {}, maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES } = {}) {
    if (typeof route !== 'string' || !route.startsWith('/') || route.includes('..')) throw new Error('Ongeldige Payload Manager-route.');
    const responseLimit = boundedInteger(maxResponseBytes, { min: 1_024, max: DEFAULT_MAX_RESPONSE_BYTES, fallback: DEFAULT_MAX_RESPONSE_BYTES });
    const target = endpoint();
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: target.host,
        port: target.port,
        path: route,
        method,
        headers: { Accept: 'application/json, text/plain, */*', ...headers },
      }, res => {
        const chunks = [];
        let size = 0;
        res.on('data', chunk => {
          size += chunk.length;
          if (size > responseLimit) req.destroy(new Error('Payload Manager-antwoord is te groot.'));
          else chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if ((res.statusCode || 500) >= 400) return reject(new Error(`Payload Manager HTTP ${res.statusCode}: ${text.slice(0, 200)}`));
          const contentType = String(res.headers['content-type'] || '');
          if (contentType.includes('json')) {
            try { return resolve(JSON.parse(text)); } catch (_) {}
          }
          try { resolve(JSON.parse(text)); } catch (_) { resolve(text); }
        });
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error('Payload Manager reageert niet. Controleer of de payload op je PS5 draait.')));
      req.on('error', reject);
      if (body != null) req.write(body);
      req.end();
    });
  }

  async function probe() {
    const target = endpoint();
    // Version is the liveness check. Optional endpoints may differ across
    // Payload Manager versions, but an unreachable manager must never be
    // reported as healthy simply because those errors were swallowed.
    const version = await request('/version');
    const [autoload, listing, sourceData, repository] = await Promise.all([
      request('/autoload_status').catch(() => null),
      request('/list_payloads').catch(() => null),
      request('/sources_list').catch(() => null),
      request('/repository_payloads').catch(() => null),
    ]);
    const payloads = safePayloadInventory(listing);
    const sources = safeSources(sourceData);
    return {
      ok: true,
      url: target.url,
      version,
      autoload: normalizeAutoloadStatus(autoload),
      port: target.port,
      inventory: { total: payloads.length, payloads },
      sources: { total: sources.length, items: sources },
      repository: { total: repositoryCount(repository), multiSource: Array.isArray(repository?.sources) },
    };
  }

  async function observability() {
    const [autoloadResult, processesResult, logsResult] = await Promise.allSettled([
      request('/autoload_status', { maxResponseBytes: OBSERVABILITY_MAX_RESPONSE_BYTES }),
      request('/processes_list', { maxResponseBytes: OBSERVABILITY_MAX_RESPONSE_BYTES }),
      request('/log', { maxResponseBytes: OBSERVABILITY_MAX_RESPONSE_BYTES }),
    ]);
    const unavailable = result => result.status === 'rejected' ? safeText(result.reason?.message || result.reason, 500) : null;
    return {
      checkedAt: Date.now(),
      autoload: autoloadResult.status === 'fulfilled' ? normalizeAutoloadStatus(autoloadResult.value) : { ...normalizeAutoloadStatus(null), unavailable: unavailable(autoloadResult) },
      processes: processesResult.status === 'fulfilled' ? normalizeProcesses(processesResult.value) : { ...normalizeProcesses(null), unavailable: unavailable(processesResult) },
      logs: logsResult.status === 'fulfilled' ? normalizeLogs(logsResult.value) : { ...normalizeLogs(null), unavailable: unavailable(logsResult) },
    };
  }

  async function launchPreflight(payloadPath) {
    const selected = path.posix.basename(String(payloadPath || '').replace(/\\/g, '/'));
    if (!selected) throw new Error('Selecteer een payload voor de launchcontrole.');
    const identity = selected.toLowerCase().replace(/\.(?:elf|bin|js)$/i, '').replace(/[-_]v?\d+(?:\.\d+)*(?:[-_.]?[a-z]+\d*)?$/i, '');
    const snapshot = await observability();
    const active = snapshot.processes.items.filter(process => {
      const processIdentity = process.name.toLowerCase().replace(/\.(?:elf|bin|js)$/i, '').replace(/[-_]v?\d+(?:\.\d+)*(?:[-_.]?[a-z]+\d*)?$/i, '');
      return identity && (processIdentity === identity || processIdentity.includes(identity) || identity.includes(processIdentity));
    });
    return {
      ok: active.length === 0,
      selected,
      supported: snapshot.processes.supported,
      conflict: active.length > 0,
      active,
      warning: active.length ? `${selected} lijkt al actief. Chimera beëindigt geen processen automatisch.` : '',
      checkedAt: snapshot.checkedAt,
    };
  }

  return { endpoint, request, probe, observability, launchPreflight };
}

module.exports = {
  createPs5PayloadManagerClient,
  validPort,
  safePayloadInventory,
  repositoryCount,
  normalizeAutoloadStatus,
  normalizeProcesses,
  normalizeLogs,
};
