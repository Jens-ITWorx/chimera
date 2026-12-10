'use strict';

const net = require('net');
const path = require('path');
const { compareVersionish, versionFromFilename } = require('./ecosystem-intelligence-service');

const RUNTIME_DEFINITIONS = Object.freeze([
  { id: 'payload-manager', name: 'Payload Manager', pattern: /^pldmgr/i, port: 8084, required: true },
  { id: 'elfldr', name: 'ELF Loader', pattern: /^elfldr/i, port: 9021, required: true },
  { id: 'ftpsrv', name: 'FTP Server', pattern: /^ftpsrv/i, port: 2121 },
  { id: 'websrv', name: 'Web Server', pattern: /^websrv/i, port: 8080 },
  { id: 'klogsrv', name: 'Kernel Log Server', pattern: /^klogsrv/i, port: 3232 },
  { id: 'garlic', name: 'Garlic Save Manager', pattern: /^garlic-savemgr/i, port: 8082 },
  { id: 'elf-arsenal', name: 'ELF Arsenal', pattern: /^elf-arsenal/i, port: 6969 },
  { id: 'system-state', name: 'System State Manager', pattern: /^systemstatemanager/i, port: 9112 },
  { id: 'chimera-beacon', name: 'Chimera Beacon', pattern: /^chimera-beacon/i, port: 9234 },
]);
// Reasons are getters: the interface language is only known after startup.
const RECOMMENDED_PAYLOADS = Object.freeze({
  'chimera-beacon': { risk: 'normal', get reason() { return L('Reads model, temperature and uptime for the Chimera watchdog. Changes nothing.', 'Read-only model-, temperatuur- en uptimetelemetrie voor de Chimera-watchdog.'); } },
  klogsrv: { risk: 'advanced', get reason() { return L('Sends the PS5 system log to the Chimera Timeline screen.', 'Gestandaardiseerde kernel-logstream voor het Chimera Tijdlijn-scherm.'); } },
  'ps5debug-ng': { risk: 'advanced', get reason() { return L('Tells Live details the firmware and the game in front. Changes nothing.', 'Levert read-only firmware-, branding- en voorgrondgame-informatie aan Live Session.'); } },
  zftpd: { risk: 'advanced', get reason() { return L('Another FTP and web file server. Only worth it if it works better than the current FTP service.', 'Alternatieve zero-copy FTP/HTTP-server; alleen overwegen na vergelijking met de huidige FTP-dienst.'); } },
  'ps5-linux-loader': { risk: 'expert', get reason() { return L('Only for trying Linux on the PS5. Chimera never installs or starts it by itself.', 'Alleen voor de geïsoleerde Linux-preflight; nooit automatisch installeren of starten.'); } },
});

function safeText(value, limit = 500) {
  return String(value == null ? '' : value).replace(/[\0\r\n]+/g, ' ').trim().slice(0, limit);
}

function payloadIdentity(value) {
  return safeText(value, 255).toLowerCase()
    .replace(/\.(?:elf|bin|js)$/i, '')
    .replace(/(?:[-_]v?\d+(?:\.\d+)*(?:[-_.]?[a-z]+\d*)?)$/i, '')
    .replace(/[-_ ]+/g, '-');
}

function normalizeInstalled(listing) {
  const metadata = listing?.meta && typeof listing.meta === 'object' && !Array.isArray(listing.meta) ? listing.meta : {};
  return (Array.isArray(listing?.payloads) ? listing.payloads : []).slice(0, 2_000).map(payloadPath => {
    const normalizedPath = String(payloadPath || '').replace(/\\/g, '/');
    const filename = path.posix.basename(normalizedPath);
    const meta = metadata[filename] && typeof metadata[filename] === 'object' ? metadata[filename] : {};
    const name = safeText(meta.display_name || filename, 255);
    return {
      path: safeText(normalizedPath, 1_024), filename: safeText(filename, 255), name,
      identity: payloadIdentity(name || filename),
      version: safeText(meta.version || versionFromFilename(filename), 64),
      sourceId: safeText(meta.install_source_detail || meta.install_source || '', 2_048),
      checksumVerified: /^[a-f0-9]{64}$/i.test(String(meta.checksum || '')),
    };
  }).filter(item => item.filename);
}

function normalizeRepository(repository) {
  const sources = Array.isArray(repository?.sources) ? repository.sources : [];
  const items = [];
  for (const source of sources.slice(0, 100)) {
    for (const payload of (Array.isArray(source?.payloads) ? source.payloads : []).slice(0, 2_000)) {
      const filename = safeText(payload?.filename, 255);
      if (!filename || !/\.(?:elf|bin|js)$/i.test(filename)) continue;
      const name = safeText(payload?.name || filename, 255);
      items.push({
        sourceId: safeText(payload?.source_id || source?.id, 120),
        sourceName: safeText(payload?.source_name || source?.name, 255),
        name, filename, identity: payloadIdentity(name || filename),
        version: safeText(payload?.version || versionFromFilename(filename), 64),
        description: safeText(payload?.description, 500),
        url: /^https:\/\//i.test(String(payload?.url || '')) ? String(payload.url).slice(0, 2_048) : '',
      });
    }
  }
  return items;
}

function createPayloadRuntimeService({ settings, payloadManager, elfArsenal = null, beaconClient = null, timeoutMs = 1_200 } = {}) {
  let managerCache = null;
  let managerInFlight = null;
  const managerCacheTtlMs = 2_000;
  const host = () => {
    const value = String(settings.get('ftp.host', '') || '').trim();
    if (!value) throw new Error('Configureer eerst het IP-adres van je PS5.');
    return value;
  };
  const configuredPort = definition => definition.id === 'payload-manager'
    ? Number(settings.get('payloadManager.port', definition.port)) || definition.port
    : definition.id === 'elf-arsenal'
      ? Number(settings.get('elfArsenal.port', definition.port)) || definition.port
      : definition.port;
  const probePort = port => new Promise(resolve => {
    const started = Date.now();
    const socket = net.createConnection({ host: host(), port, timeout: timeoutMs });
    let settled = false;
    const done = online => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ online, latencyMs: online ? Date.now() - started : null });
    };
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });

  async function loadManagerState() {
    const [version, listing, repository, autoload, sources] = await Promise.all([
      payloadManager.request('/version'), payloadManager.request('/list_payloads'),
      payloadManager.request('/repository_payloads'), payloadManager.request('/autoload_status'),
      payloadManager.request('/sources_list'),
    ]);
    return {
      version: safeText(typeof version === 'string' ? version : version?.version, 64),
      installed: normalizeInstalled(listing), repository: normalizeRepository(repository),
      autoload: String(autoload?.list || '').split(',').map(item => safeText(item, 255)).filter(Boolean),
      sources: (Array.isArray(sources?.sources) ? sources.sources : []).map(source => ({
        id: safeText(source?.id, 120), name: safeText(source?.name, 255),
        url: safeText(source?.url, 2_048), removable: Boolean(source?.removable),
      })),
    };
  }

  async function managerState({ force = false } = {}) {
    if (!force && managerCache && Date.now() - managerCache.cachedAt < managerCacheTtlMs) return managerCache.value;
    if (!force && managerInFlight) return managerInFlight;
    const request = loadManagerState().then(value => {
      managerCache = { cachedAt: Date.now(), value };
      return value;
    });
    if (force) return request;
    managerInFlight = request.finally(() => { managerInFlight = null; });
    return managerInFlight;
  }

  async function updatePlan({ force = false } = {}) {
    const state = await managerState({ force });
    const candidates = [];
    for (const installed of state.installed) {
      const matches = state.repository.filter(item => item.identity && item.identity === installed.identity);
      const ordered = matches.sort((left, right) => {
        const comparison = compareVersionish(left.version, right.version);
        return comparison == null ? 0 : -comparison;
      });
      const latest = ordered[0] || null;
      let status = 'not-in-repository';
      let comparison = null;
      if (latest) {
        comparison = compareVersionish(installed.version, latest.version);
        status = comparison === 0 ? 'current' : comparison === -1 ? 'update-available' : comparison === 1 ? 'installed-newer' : 'manual-review';
      }
      candidates.push({ installed, latest, status, comparison, installable: status === 'update-available' && Boolean(latest?.url && latest?.sourceId) });
    }
    const installedIdentities = new Set(state.installed.map(item => item.identity));
    const recommendations = [];
    const recommendedSeen = new Set();
    for (const item of state.repository) {
      const recommendation = RECOMMENDED_PAYLOADS[item.identity];
      if (!recommendation || installedIdentities.has(item.identity) || recommendedSeen.has(item.identity)) continue;
      recommendedSeen.add(item.identity);
      recommendations.push({ ...item, ...recommendation, automaticInstall: false });
    }
    return {
      checkedAt: Date.now(), host: host(), managerVersion: state.version,
      stats: {
        installed: candidates.length, current: candidates.filter(item => item.status === 'current').length,
        updates: candidates.filter(item => item.status === 'update-available').length,
        review: candidates.filter(item => item.status === 'manual-review').length,
        newer: candidates.filter(item => item.status === 'installed-newer').length,
      },
      candidates, recommendations,
      safety: { automaticInstall: false, automaticLaunch: false, downgradeProtection: true, exactConfirmation: true },
    };
  }

  async function refreshRepositories() {
    await payloadManager.request('/repository_refresh');
    managerCache = null;
    return updatePlan({ force: true });
  }

  async function installUpdate(input = {}) {
    const filename = safeText(input.filename, 255);
    const sourceId = safeText(input.sourceId, 120);
    if (!filename || path.posix.basename(filename) !== filename || !/\.(?:elf|bin|js)$/i.test(filename)) throw new Error('Ongeldige payloadbestandsnaam.');
    if (!sourceId || !/^[A-Za-z0-9_.-]{1,120}$/.test(sourceId)) throw new Error('Ongeldige Payload Manager-bron.');
    if (input.confirmation !== `UPDATE ${filename}`) throw new Error(`Typ UPDATE ${filename} om alleen dit bestand te installeren.`);
    const plan = await updatePlan({ force: true });
    const candidate = plan.candidates.find(item => item.installable && item.latest.filename === filename && item.latest.sourceId === sourceId);
    if (!candidate) throw new Error('Deze update staat niet meer als veilige nieuwere versie in het actuele plan. Vernieuw eerst de watchdog.');
    const result = await payloadManager.request(`/repository_install?filename=${encodeURIComponent(filename)}&source_id=${encodeURIComponent(sourceId)}`);
    return { ok: true, filename, sourceId, result, launched: false, nextStep: 'Bestand geïnstalleerd in Payload Manager; Chimera heeft het niet gestart.' };
  }

  async function watchdog() {
    let manager = null;
    let managerError = null;
    try { manager = await managerState(); } catch (error) { managerError = safeText(error.message); }
    const runtime = await Promise.all(RUNTIME_DEFINITIONS.map(async definition => {
      if (definition.id === 'chimera-beacon' && beaconClient?.probe) {
        const beacon = await beaconClient.probe();
        return { ...definition, port: definition.port, online: Boolean(beacon.online), latencyMs: beacon.latencyMs ?? null, beacon };
      }
      return { ...definition, port: configuredPort(definition), ...(await probePort(configuredPort(definition))) };
    }));
    let elfArsenalVersion = '';
    if (runtime.find(item => item.id === 'elf-arsenal')?.online && elfArsenal?.probe) {
      try { elfArsenalVersion = safeText((await elfArsenal.probe())?.version, 64); } catch (_) {}
    }
    const autoload = new Set(manager?.autoload || []);
    const installed = manager?.installed || [];
    const services = runtime.map(service => {
      const payload = installed.find(item => service.pattern.test(item.filename) || service.pattern.test(item.name));
      const autoloadFilename = [...autoload].find(filename => service.pattern.test(filename)) || '';
      let state = service.online ? 'running' : payload ? (autoloadFilename ? 'autoload-offline' : 'installed') : 'missing';
      if (service.id === 'payload-manager' && manager) state = 'running';
      return {
        id: service.id, name: service.name, port: service.port, required: Boolean(service.required),
        installed: Boolean(payload), filename: payload?.filename || '', installedVersion: payload?.version || '',
        autoload: Boolean(autoloadFilename), running: service.online, latencyMs: service.latencyMs,
        runtimeVersion: service.id === 'payload-manager' ? manager?.version || '' : service.id === 'elf-arsenal' ? elfArsenalVersion : service.id === 'chimera-beacon' ? service.beacon?.telemetry?.version || '' : '',
        telemetry: service.id === 'chimera-beacon' ? service.beacon?.telemetry || null : undefined,
        state,
      };
    });
    const issues = [];
    if (managerError) issues.push({ severity: 'critical', id: 'payload-manager-offline', message: managerError });
    for (const service of services) {
      if (service.state === 'autoload-offline') issues.push({ severity: service.required ? 'critical' : 'warning', id: `${service.id}-autoload-offline`, message: `${service.name} staat in autoload maar luistert niet op poort ${service.port}.` });
      if (service.runtimeVersion && service.installedVersion && compareVersionish(service.runtimeVersion, service.installedVersion) === -1) issues.push({ severity: 'warning', id: `${service.id}-runtime-drift`, message: `${service.name} draait ${service.runtimeVersion}, terwijl ${service.installedVersion} in de bibliotheek staat. Herstart alleen wanneer dat veilig uitkomt.` });
    }
    return {
      checkedAt: Date.now(), host: host(), manager: manager ? { online: true, version: manager.version, installed: manager.installed.length, autoload: manager.autoload.length, sources: manager.sources } : { online: false, error: managerError },
      stats: { installed: services.filter(item => item.installed).length, running: services.filter(item => item.running).length, autoloadOffline: services.filter(item => item.state === 'autoload-offline').length, issues: issues.length },
      services, issues,
      safety: { probesOnly: true, changedConsoleState: false, automaticRestart: false },
    };
  }

  return { managerState, updatePlan, refreshRepositories, installUpdate, watchdog };
}

module.exports = { createPayloadRuntimeService, normalizeInstalled, normalizeRepository, payloadIdentity, RUNTIME_DEFINITIONS, RECOMMENDED_PAYLOADS };
