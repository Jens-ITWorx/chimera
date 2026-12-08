'use strict';

const FEATURE_DEFINITIONS = Object.freeze([
  { id: 'library', group: 'core', mode: 'live' },
  { id: 'ftp-transfer', group: 'connected', mode: 'live' },
  { id: 'websrv', group: 'connected', mode: 'live' },
  { id: 'ezremote', group: 'connected', mode: 'live' },
  { id: 'payload-manager', group: 'connected', mode: 'live' },
  { id: 'remote-play', group: 'connected', mode: 'live' },
  { id: 'pacbrew', group: 'core', mode: 'read-only' },
  { id: 'itemzflow', group: 'connected', mode: 'read-only' },
  { id: 'game-move', group: 'planned', mode: 'simulator' },
  { id: 'ps5-content', group: 'planned', mode: 'simulator' },
  { id: 'apr-ampr', group: 'planned', mode: 'simulator' },
  { id: 'trophies', group: 'planned', mode: 'simulator' },
  { id: 'bar-recovery', group: 'planned', mode: 'experimental' },
]);

function value(result, fallback) {
  return result?.status === 'fulfilled' ? result.value : fallback;
}

function activeProfile(consoleProfiles) {
  const packet = consoleProfiles.list();
  return packet.profiles.find(profile => profile.id === packet.activeId) || packet.profiles[0] || null;
}

function serviceRows(overview) {
  return Array.isArray(overview?.services?.services) ? overview.services.services : [];
}

function reachablePort(rows, ports) {
  const accepted = new Set((Array.isArray(ports) ? ports : [ports]).map(Number).filter(Number.isInteger));
  return rows.some(row => accepted.has(Number(row.port)) && row.reachable === true);
}

function feature(id, status, reasonCode, evidence = {}) {
  const definition = FEATURE_DEFINITIONS.find(item => item.id === id);
  return Object.freeze({ ...definition, status, reasonCode, evidence });
}

function createConsoleCapabilityGraphService({
  consoleProfiles,
  ecosystem,
  intelligence,
  ezRemote,
  remotePlay,
  companionWorkers,
  hostCapabilities = {},
  now = Date.now,
} = {}) {
  if (!consoleProfiles?.list || !ecosystem?.overview || !intelligence?.componentInventory) {
    throw new TypeError('Console profiles, ecosystem and intelligence providers are required.');
  }

  async function capture() {
    const profile = activeProfile(consoleProfiles);
    const hostConfigured = Boolean(profile?.host);
    const results = await Promise.allSettled([
      Promise.resolve(ecosystem.overview()),
      Promise.resolve(intelligence.latestHealth()),
      Promise.resolve(intelligence.componentInventory()),
      Promise.resolve(intelligence.consolePayloadSnapshot()),
      Promise.resolve(ezRemote?.probe?.()),
      Promise.resolve(remotePlay?.status?.()),
      Promise.resolve(companionWorkers?.list?.()),
    ]);
    const overview = value(results[0], {});
    const health = value(results[1], null);
    const inventory = value(results[2], { checkedAt: null, stats: {}, components: [] });
    const consolePayloads = value(results[3], { checkedAt: null, online: false, payloads: [] });
    const ezRemoteStatus = value(results[4], { reachable: false, error: 'probe-failed' });
    const remotePlayStatus = value(results[5], {});
    const workersPacket = value(results[6], []);
    const rows = serviceRows(overview);
    const ftpOnline = reachablePort(rows, profile?.ftpPorts || [profile?.ports?.ftp]);
    const websrvOnline = reachablePort(rows, 8080);
    const payloadManagerOnline = reachablePort(rows, profile?.ports?.payloadManager || 8084);
    const workers = Array.isArray(workersPacket) ? workersPacket : workersPacket?.workers || [];
    const remotePlayReady = Boolean(remotePlayStatus?.selectedWorkerId || remotePlayStatus?.workerId || workers.length);
    const connectedState = online => online ? 'available' : hostConfigured ? 'conditional' : 'unavailable';
    const connectedReason = online => online ? 'service-online' : hostConfigured ? 'service-offline' : 'host-missing';

    const features = [
      feature('library', 'available', 'local-ready', { source: 'chimera-core' }),
      feature('ftp-transfer', connectedState(ftpOnline), connectedReason(ftpOnline), { source: 'service-probe', ports: profile?.ftpPorts || [] }),
      feature('websrv', connectedState(websrvOnline), connectedReason(websrvOnline), { source: 'service-probe', port: 8080 }),
      feature('ezremote', connectedState(ezRemoteStatus?.reachable === true), connectedReason(ezRemoteStatus?.reachable === true), { source: 'ezremote-probe', port: ezRemoteStatus?.port || 6701 }),
      feature('payload-manager', connectedState(payloadManagerOnline || consolePayloads?.online === true), connectedReason(payloadManagerOnline || consolePayloads?.online === true), { source: 'payload-evidence', checkedAt: consolePayloads?.checkedAt || null }),
      feature('remote-play', remotePlayReady ? 'available' : hostConfigured ? 'conditional' : 'unavailable', remotePlayReady ? 'worker-ready' : hostConfigured ? 'worker-missing' : 'host-missing', { source: 'paired-worker', workers: workers.length }),
      feature('pacbrew', 'available', 'catalog-only', { source: 'official-recipe-index' }),
      feature('itemzflow', ftpOnline ? 'available' : hostConfigured ? 'conditional' : 'unavailable', ftpOnline ? 'read-only-monitor' : connectedReason(false), { source: 'ftp-log-evidence' }),
      feature('game-move', 'blocked', 'live-provider-missing', { source: 'simulator-contract' }),
      feature('ps5-content', 'blocked', 'live-provider-missing', { source: 'simulator-contract' }),
      feature('apr-ampr', 'blocked', 'live-provider-missing', { source: 'simulator-contract' }),
      feature('trophies', 'blocked', 'evidence-only', { source: 'proof-constrained-simulator' }),
      feature('bar-recovery', 'blocked', 'parser-missing', { source: 'opaque-candidate-inventory' }),
    ];
    const counts = features.reduce((summary, item) => {
      summary[item.status] = (summary[item.status] || 0) + 1;
      return summary;
    }, { available: 0, conditional: 0, blocked: 0, unavailable: 0 });
    const checkedAt = Number(inventory?.checkedAt || 0) || null;

    return Object.freeze({
      schema: 1,
      generatedAt: Number(now()),
      profile: profile ? { id: profile.id, label: profile.label, hostConfigured, firmware: profile.components?.firmware || null, hen: profile.components?.hen || null, henVersion: profile.components?.henVersion || null } : null,
      summary: { total: features.length, ...counts },
      freshness: { checkedAt, stale: !checkedAt || Number(now()) - checkedAt > 24 * 60 * 60 * 1000 },
      evidence: { healthGeneratedAt: health?.generatedAt || null, componentStats: inventory?.stats || {}, consolePayloadCheckedAt: consolePayloads?.checkedAt || null },
      host: hostCapabilities,
      features,
      bindings: (inventory?.components || []).slice(0, 250).map(item => ({ id: item.id, state: item.state, installedVersion: item.installedVersion || null, latestVersion: item.latestVersion || item.version || null, evidenceState: item.evidenceState || null })),
    });
  }

  return Object.freeze({ capture });
}

module.exports = { createConsoleCapabilityGraphService, FEATURE_DEFINITIONS };
