'use strict';

const CONTRACTS = Object.freeze([
  { id: 'autoloader-config', label: 'Unified autoload.txt', state: 'ready', mode: 'local-stage', sourceUrl: 'https://github.com/itsPLK/ps5-y2jb-autoloader', missing: [] },
  { id: 'websrv-read', label: 'websrv filesystem, mDNS and SMB', state: 'ready', mode: 'read-only', sourceUrl: 'https://github.com/ps5-payload-dev/websrv', missing: [] },
  { id: 'websrv-ssdp-dlna', label: 'websrv SSDP and DLNA', state: 'blocked_external', mode: 'disabled', sourceUrl: 'https://github.com/ps5-payload-dev/websrv', missing: ['Official endpoint documentation or versioned response schema'] },
  { id: 'shadps4-index', label: 'shadPS4 local library index', state: 'ready', mode: 'read-only', sourceUrl: 'https://github.com/shadps4-emu/shadPS4', missing: [] },
  { id: 'shadps4-launch', label: 'shadPS4 fixed local launch', state: 'ready', mode: 'exact-confirmation', sourceUrl: 'https://github.com/shadps4-emu/shadPS4', missing: [] },
  { id: 'shadps4-zarchive', label: 'shadPS4 ZArchive parser', state: 'blocked_external', mode: 'candidate-only', sourceUrl: 'https://github.com/shadps4-emu/shadPS4', missing: ['Authoritative format specification', 'Reference parser or stable upstream API'] },
  { id: 'etahen-dpi', label: 'etaHEN DPI package handoff', state: 'simulator_ready', mode: 'pinned-adapter', sourceUrl: 'https://github.com/etaHEN/etaHEN', missing: ['Matching live version and revision evidence from the configured console'] },
  { id: 'ps5-content-live', label: 'PS5 content mount and registration', state: 'simulator_ready', mode: 'pinned-adapter', sourceUrl: 'https://github.com/drakmor/ShadowMountPlus', missing: ['Matching live provider probe with all required capabilities'] },
  { id: 'itemzflow-mutation', label: 'Itemzflow remote job control', state: 'blocked_external', mode: 'logs-only', sourceUrl: 'https://github.com/LightningMods/Itemzflow', missing: ['Documented remote job API', 'Versioned authentication and recovery contract'] },
]);

function createPlatformControlCenterService({ bindings, autoloader, artifacts, shadps4, remotePlayIntelligence, operations, now = () => Date.now() } = {}) {
  async function notifications() {
    const bindingData = bindings.list();
    let remote = { workers: [], recommendations: [] };
    try { remote = await remotePlayIntelligence.snapshot(); } catch (_) {}
    const artifactData = artifacts.list();
    const items = [];
    bindingData.bindings.filter(item => item.state === 'update-available').forEach(item => items.push({ id: `binding:${item.id}`, severity: 'info', category: 'upstream', message: `${item.label} has reviewed metadata for a newer release.`, action: 'review-upstream' }));
    remote.workers.filter(item => item.recommendations.length).forEach(item => items.push({ id: `remote:${item.id}`, severity: 'warning', category: 'remote-play', message: `${item.name}: ${item.recommendations.join(', ')}`, action: 'inspect-worker' }));
    artifactData.artifacts.filter(item => item.lifecycleState === 'hashed').forEach(item => items.push({ id: `artifact:${item.id}`, severity: 'info', category: 'artifact', message: `${item.fileName} is hashed but not reviewed.`, action: 'review-artifact' }));
    CONTRACTS.filter(item => item.state === 'blocked_external').forEach(item => items.push({ id: `contract:${item.id}`, severity: 'warning', category: 'contract', message: `${item.label}: ${item.missing.join(', ')}`, action: 'inspect-contract' }));
    return { generatedAt: new Date(now()).toISOString(), items, counts: { total: items.length, warnings: items.filter(item => item.severity === 'warning').length } };
  }

  async function search(input = {}) {
    const query = String(input.query || '').trim().toLowerCase();
    if (query.length < 2 || query.length > 120) throw new Error('Search query must contain 2 to 120 characters');
    const bindingData = bindings.list();
    const profileData = autoloader.list();
    const artifactData = artifacts.list();
    const index = shadps4.cached();
    const rows = [
      ...bindingData.bindings.map(item => ({ kind: 'upstream', id: item.id, title: item.label, detail: `${item.repository} ${item.latestTag || ''}` })),
      ...[...profileData.presets, ...profileData.profiles].map(item => ({ kind: 'autoloader-profile', id: item.id, title: item.name, detail: `${item.entrypoints.join(' ')} ${item.payloads.join(' ')}` })),
      ...artifactData.artifacts.map(item => ({ kind: 'artifact', id: item.id, title: item.fileName, detail: `${item.lifecycleState} ${item.sha256}` })),
      ...[...(index.copies || []), ...(index.archives || [])].map(item => ({ kind: item.kind, id: item.id, title: item.titleId || item.name, detail: `${item.name} ${item.format}` })),
      ...CONTRACTS.map(item => ({ kind: 'contract', id: item.id, title: item.label, detail: `${item.state} ${item.missing.join(' ')}` })),
    ];
    return { query, results: rows.filter(row => `${row.title} ${row.detail}`.toLowerCase().includes(query)).slice(0, 100) };
  }

  return Object.freeze({
    contracts: () => ({ generatedAt: new Date(now()).toISOString(), contracts: CONTRACTS, blockedExternal: CONTRACTS.filter(item => item.state === 'blocked_external').length }),
    notifications,
    search,
    operations: () => operations.list(),
  });
}

module.exports = { createPlatformControlCenterService, CONTRACTS };
