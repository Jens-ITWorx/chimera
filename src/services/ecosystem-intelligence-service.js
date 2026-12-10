'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const nodeFetch = require('node-fetch');
const { atomicWrite } = require('../persistence/settings-store');

const PAYLOAD_ASSET = /\.(?:bin|elf|js)$/i;
const SEVERITY_WEIGHT = Object.freeze({ critical: 25, warning: 10, info: 2 });
// Library and server housekeeping stay in the alert list, but do not lower the
// console's own health score: a healthy PS5 must not read as 46/100 because
// covers or backups are missing.
const LIBRARY_ALERT_IDS = Object.freeze(new Set(['library-root-empty', 'game-metadata', 'backup-coverage', 'cheats-stale', 'save-vault-empty', 'recovery-stale', 'storage-issues', 'https-origin']));

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return clone(fallback); }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o750 });
  atomicWrite(file, JSON.stringify(value, null, 2) + '\n', 0o640);
}
function repoSlug(value) {
  const match = String(value || '').match(/^https:\/\/github\.com\/([^/]+\/[^/#?]+?)(?:\.git)?(?:[/?#]|$)/i);
  return match ? match[1].replace(/\.git$/i, '').toLowerCase() : '';
}
function normalizedVersion(value) { return String(value || '').trim().replace(/^release[-_ ]*/i, '').replace(/^v(?=\d)/i, '').toLowerCase(); }
function sameVersion(left, right) { return Boolean(left && right) && normalizedVersion(left) === normalizedVersion(right); }
function canonicalVersion(value) { return normalizedVersion(value).replace(/[^a-z0-9]+/g, ''); }
function compareVersionish(left, right) {
  if (!left || !right) return null;
  if (sameVersion(left, right) || canonicalVersion(left) === canonicalVersion(right)) return 0;
  const leftNormalized = normalizedVersion(left);
  const rightNormalized = normalizedVersion(right);
  const leftQualifier = (leftNormalized.match(/[a-z]+/g) || []).join('.');
  const rightQualifier = (rightNormalized.match(/[a-z]+/g) || []).join('.');
  // Different qualifiers (including prerelease versus final) have no safe
  // generic ordering. Matching qualifiers may compare their numeric parts.
  if (leftQualifier !== rightQualifier) return null;
  const a = leftNormalized.match(/\d+/g)?.map(Number);
  const b = rightNormalized.match(/\d+/g)?.map(Number);
  if (!a?.length || !b?.length) return null;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const leftPart = a[index] || 0;
    const rightPart = b[index] || 0;
    if (leftPart !== rightPart) return leftPart > rightPart ? 1 : -1;
  }
  // Equal numbers with differently formatted but matching qualifiers are not
  // assumed to be ordered. Guessing here could stage a downgrade.
  return null;
}
function versionFromFilename(value) {
  const stem = path.posix.basename(String(value || '').replace(/\\/g, '/')).replace(/\.(?:bin|elf|js)$/i, '');
  return stem.match(/(?:^|[_-])v?(\d+(?:\.\d+)*(?:[a-z]+\d*)?)$/i)?.[1] || '';
}

const EVIDENCE_PRIORITY = Object.freeze({
  'payload-manager': 0,
  'file-hash': 1,
  heuristic: 2,
  manual: 3,
});

function asEvidence(version, source, confidence, seenAt = null, reason = null) {
  const safeVersion = safeText(version, 64);
  if (!safeVersion) return null;
  return {
    version: safeVersion,
    source,
    confidence: safeText(confidence, 40),
    seenAt: Number.isFinite(Number(seenAt)) && Number(seenAt) > 0 ? Number(seenAt) : null,
    reason: safeText(reason, 120),
  };
}

function parseTrackedVersion(raw) {
  if (typeof raw === 'string') return { source: 'manual', confidence: 'manual', version: safeText(raw, 64), seenAt: null, reason: 'legacy manual fallback', mode: 'fallback' };
  if (!raw || typeof raw !== 'object') return null;
  const version = safeText(raw.version, 64);
  if (!version) return null;
  const mode = raw.mode === 'override' ? 'override' : 'fallback';
  return { source: 'manual', confidence: safeText(raw.confidence || 'manual', 40), seenAt: Number.isFinite(Number(raw.seenAt)) ? Number(raw.seenAt) : null, reason: safeText(raw.reason || (mode === 'override' ? 'manual override' : 'manual fallback'), 120), version, mode };
}

const COMPONENT_PAYLOAD_MATCHERS = Object.freeze([
  ['payload-manager', /(?:^|[-_])pldmgr/i],
  ['system-state', /systemstatemanager/i],
  ['shadowmount', /shadowmount/i],
  ['etahen', /^etahen/i],
  ['elfldr', /^elfldr/i],
  ['websrv', /^websrv/i],
  ['ftpsrv', /^ftpsrv/i],
  ['klogsrv', /^klogsrv/i],
  ['garlic', /^garlic-savemgr/i],
  ['kexp', /^kexp/i],
]);
function componentForPayload(filename) { return COMPONENT_PAYLOAD_MATCHERS.find(([, pattern]) => pattern.test(String(filename || '')))?.[0] || null; }
function safeText(value, limit = 500) { return String(value || '').replace(/[\0\r\n]+/g, ' ').trim().slice(0, limit); }
function fingerprint(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24); }
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', chunk => hash.update(chunk)).once('error', reject).once('end', () => resolve(hash.digest('hex')));
  });
}

function createEcosystemIntelligenceService({ base, db, ftp, settings, secrets, paths, logger, broadcast = () => {}, payloadCatalog = null, payloadManager = null, capabilities = {}, notificationService = null }) {
  const cacheRoot = path.join(paths.cache, 'ecosystem');
  const latestHealthFile = path.join(cacheRoot, 'health-latest.json');
  const healthHistoryFile = path.join(cacheRoot, 'health-history.json');
  const activityFile = path.join(cacheRoot, 'activity.json');
  const consolePayloadFile = path.join(cacheRoot, 'console-payloads.json');
  fs.mkdirSync(cacheRoot, { recursive: true, mode: 0o750 });

  function recordActivity(type, title, detail = '', metadata = {}) {
    const allowedMetadata = {};
    for (const [key, value] of Object.entries(metadata || {})) {
      if (/pass|secret|token|key|webhook|cookie|authorization/i.test(key)) continue;
      if (['string', 'number', 'boolean'].includes(typeof value) || value == null) allowedMetadata[key] = typeof value === 'string' ? safeText(value, 250) : value;
    }
    const entries = readJson(activityFile, []);
    const entry = { id: crypto.randomUUID(), at: Date.now(), type: safeText(type, 40), title: safeText(title, 160), detail: safeText(detail, 1_000), metadata: allowedMetadata };
    entries.push(entry);
    writeJson(activityFile, entries.slice(-750));
    broadcast('ecosystem:activity', entry);
    return entry;
  }

  function activityHistory({ limit = 100 } = {}) {
    const entries = readJson(activityFile, []);
    return entries.slice(-Math.min(500, Math.max(1, Number(limit) || 100))).reverse();
  }

  function payloadSnapshot() {
    return typeof db.getPayloadCatalog === 'function' ? db.getPayloadCatalog() : { sources: [], files: [], stats: {} };
  }

  function consolePayloadSnapshot() {
    return readJson(consolePayloadFile, { checkedAt: null, online: false, version: '', autoload: [], sources: [], repositoryTotal: 0, payloads: [], error: null });
  }

  async function refreshConsolePayloads() {
    if (!payloadManager?.probe) return consolePayloadSnapshot();
    try {
      const probe = await payloadManager.probe();
      const payloads = (probe.inventory?.payloads || []).map(item => ({
        filename: safeText(item.filename, 255),
        path: safeText(item.path, 1_024),
        name: safeText(item.name || item.filename, 255),
        version: safeText(item.version || versionFromFilename(item.filename), 64),
        componentId: componentForPayload(item.filename),
        source: safeText(item.source, 1_024),
        checksumVerified: Boolean(item.checksumVerified),
      })).filter(item => item.filename);
      const autoloadRaw = probe.autoload?.list || probe.autoload?.AUTOLOAD_LIST || '';
      const snapshot = {
        schema: 1,
        checkedAt: Date.now(),
        online: true,
        version: safeText(typeof probe.version === 'string' ? probe.version : probe.version?.version || '', 64),
        autoload: Array.isArray(autoloadRaw) ? autoloadRaw.map(item => safeText(item, 255)) : String(autoloadRaw || '').split(',').map(item => safeText(item, 255)).filter(Boolean),
        sources: (probe.sources?.items || []).map(item => ({ id: safeText(item.id, 120), name: safeText(item.name, 255), url: safeText(item.url, 2_048), removable: Boolean(item.removable) })),
        repositoryTotal: Number(probe.repository?.total || 0),
        payloads,
        error: null,
      };
      writeJson(consolePayloadFile, snapshot);
      return snapshot;
    } catch (error) {
      const snapshot = { ...consolePayloadSnapshot(), checkedAt: Date.now(), online: false, error: safeText(error.message, 500) };
      writeJson(consolePayloadFile, snapshot);
      return snapshot;
    }
  }

  function componentInventory() {
    const catalog = payloadSnapshot();
    const tracked = settings.get('ecosystem.componentVersions', {}) || {};
    const consolePayloads = consolePayloadSnapshot();
    const detected = new Map();
    for (const payload of consolePayloads.payloads || []) {
      if (!payload.componentId || !payload.version) continue;
      const current = detected.get(payload.componentId);
      if (!current || compareVersionish(payload.version, current.version) === 1) detected.set(payload.componentId, payload);
    }
    const listed = base.listComponents();
    const manualByComponent = {};
    for (const [id, raw] of Object.entries(tracked)) {
      const manual = parseTrackedVersion(raw);
      if (manual && manual.version) manualByComponent[id] = manual;
    }
    const inventory = listed.components.map(component => {
      const source = catalog.sources.find(item => repoSlug(item.github_url) === component.repo.toLowerCase()) || null;
      const files = source ? catalog.files.filter(file => file.source_id === source.id && PAYLOAD_ASSET.test(file.asset_name || '')) : [];
      const staged = files.filter(file => file.local_path);
      const stagedVersion = staged.map(file => file.local_version || file.version).find(Boolean) || '';
      const detectedPayload = detected.get(component.id) || null;
      const stagedAsset = staged.find(file => file.local_path) || null;
      const stagedSeenAt = stagedAsset?.local_path ? (() => { try { return fs.statSync(stagedAsset.local_path).mtimeMs; } catch (_) { return null; } })() : null;
      const evidence = [
        asEvidence(detectedPayload?.version, 'payload-manager', 'high', consolePayloads.checkedAt, detectedPayload?.filename ? `payload-manager inventory${detectedPayload.source ? ` · ${detectedPayload.source}` : ''}` : null),
        asEvidence(stagedVersion, 'file-hash', 'medium', stagedSeenAt, stagedAsset?.filename ? `downloaded asset ${stagedAsset.filename}` : 'downloaded asset metadata'),
        asEvidence(stagedAsset?.asset_name ? versionFromFilename(stagedAsset.asset_name) : null, 'heuristic', 'low', stagedSeenAt, 'filename heuristic'),
        manualByComponent[component.id],
      ].filter(Boolean).filter(item => item.version);
      const sortedEvidence = evidence
        .slice()
        .sort((left, right) => Number(EVIDENCE_PRIORITY[left.source] ?? 99) - Number(EVIDENCE_PRIORITY[right.source] ?? 99));
      const manualEvidence = manualByComponent[component.id] || null;
      const automaticEvidence = sortedEvidence.find(item => item.source !== 'manual') || null;
      const installedEvidence = manualEvidence?.mode === 'override' ? manualEvidence : automaticEvidence || manualEvidence;
      const conflicts = (() => {
        const values = new Map();
        if (!installedEvidence) return [];
        for (const item of evidence) {
          if (item.source === installedEvidence.source && item.version === installedEvidence.version) continue;
          if (installedEvidence.source !== 'manual' && item.source === 'manual' && item.mode !== 'override') continue;
          const key = safeText(item.version, 64).toLowerCase();
          if (!values.has(key)) values.set(key, []);
          values.get(key).push(item.source);
        }
        if (values.size === 0) return [];
        return [...values.entries()].map(([version, sources]) => ({ version, sources }));
      })();
      const installedVersion = safeText(installedEvidence?.version, 64);
      const latestVersion = safeText(component.release?.tag || source?.latest_tag || files.map(file => file.version).find(Boolean) || '', 64);
      let state = 'not-tracked';
      if (installedVersion && latestVersion) {
        const comparison = compareVersionish(installedVersion, latestVersion);
        state = comparison === 0 ? 'current' : comparison === 1 ? 'ahead' : comparison === -1 ? 'update-available' : 'version-different';
      }
      else if (installedVersion) state = 'installed-unknown';
      else if (stagedVersion && latestVersion && sameVersion(stagedVersion, latestVersion)) state = 'staged';
      return {
        ...component,
        sourceId: source?.id || null,
        sourceEnabled: source ? Boolean(source.enabled) : false,
        installedVersion,
        installedSource: installedEvidence ? installedEvidence.source : null,
        installedSourceConfidence: installedEvidence ? installedEvidence.confidence : null,
        installedSourceSeenAt: installedEvidence ? installedEvidence.seenAt : null,
        installedEvidence,
        automaticEvidence,
        manualEvidence,
        trackingMode: manualEvidence?.mode === 'override' ? 'manual-override' : manualEvidence ? 'manual-fallback' : 'automatic',
        evidenceState: !installedEvidence ? 'unavailable' : conflicts.length ? 'conflict' : manualEvidence?.mode === 'override' ? 'manual-override' : installedEvidence.source === 'manual' ? 'manual-fallback' : 'automatic',
        installedVersionConflicts: conflicts,
        detectedPayload: detectedPayload ? { filename: detectedPayload.filename, path: detectedPayload.path, checksumVerified: detectedPayload.checksumVerified } : null,
        stagedVersion,
        latestVersion,
        state,
        assets: files.map(file => ({ id: file.id, name: file.asset_name, size: file.asset_size, version: file.version, hash: file.remote_hash || null, verified: Boolean(file.remote_hash), downloaded: Boolean(file.local_path), sourceId: file.source_id })),
      };
    });
    return {
      checkedAt: listed.checkedAt,
      consoleCheckedAt: consolePayloads.checkedAt,
      stats: {
        total: inventory.length,
        current: inventory.filter(item => item.state === 'current').length,
        updates: inventory.filter(item => item.state === 'update-available').length,
        ahead: inventory.filter(item => item.state === 'ahead').length,
        different: inventory.filter(item => item.state === 'version-different').length,
        detected: inventory.filter(item => item.installedSource && item.installedSource !== 'manual').length,
        conflicts: inventory.filter(item => item.installedVersionConflicts.length).length,
        staged: inventory.filter(item => item.state === 'staged').length,
        untracked: inventory.filter(item => item.state === 'not-tracked').length,
      },
      components: inventory,
    };
  }

  function setComponentVersion({ id, version, mode = 'override' } = {}) {
    const component = base.listComponents().components.find(item => item.id === String(id || ''));
    if (!component) throw new Error('Onbekend ecosystemcomponent.');
    const value = safeText(version, 64);
    if (value && !/^[A-Za-z0-9][A-Za-z0-9._+ -]{0,63}$/.test(value)) throw new Error('Ongeldige versieaanduiding.');
    const tracked = settings.get('ecosystem.componentVersions', {}) || {};
    if (value) tracked[component.id] = { version: value, source: 'manual', confidence: 'manual', seenAt: Date.now(), reason: mode === 'fallback' ? 'manual fallback' : 'manual override', mode: mode === 'fallback' ? 'fallback' : 'override' };
    else delete tracked[component.id];
    settings.set('ecosystem.componentVersions', tracked);
    recordActivity('inventory', `${component.name}-versie bijgewerkt`, value || 'Versietracking verwijderd.', { componentId: component.id, version: value || null });
    return componentInventory();
  }

  function followAutomatic({ id } = {}) {
    const component = base.listComponents().components.find(item => item.id === String(id || ''));
    if (!component) throw new Error('Onbekend ecosystemcomponent.');
    const tracked = settings.get('ecosystem.componentVersions', {}) || {};
    delete tracked[component.id];
    settings.set('ecosystem.componentVersions', tracked);
    recordActivity('inventory', `${component.name} volgt automatische evidence`, 'Handmatige override verwijderd.', { componentId: component.id, mode: 'automatic' });
    return componentInventory();
  }

  function payloadManagerRepository() {
    const catalog = payloadSnapshot();
    const sources = new Map((catalog.sources || []).filter(source => source.enabled).map(source => [Number(source.id), source]));
    const payloads = [];
    const seen = new Set();
    for (const file of catalog.files || []) {
      const source = sources.get(Number(file.source_id));
      const filename = path.posix.basename(path.basename(String(file.asset_name || '').replace(/\\/g, '/')));
      const url = String(file.asset_url || '');
      if (!source || !PAYLOAD_ASSET.test(filename) || !/^https:\/\//i.test(url)) continue;
      const unique = `${Number(file.source_id)}:${filename.toLowerCase()}`;
      if (seen.has(unique)) continue;
      seen.add(unique);
      const item = {
        name: safeText(`${source.name} — ${filename.replace(/\.(?:bin|elf|js)$/i, '')}`, 160),
        filename,
        url,
      };
      const description = safeText(source.description || '', 500);
      const version = safeText(file.version || source.latest_tag || '', 64);
      const category = safeText(source.category || 'Uncategorized', 80);
      const checksum = String(file.remote_hash || '').toLowerCase();
      if (description) item.description = description;
      if (version) item.version = version;
      if (category) item.category = category;
      if (/^[a-f0-9]{64}$/.test(checksum)) item.checksum = checksum;
      payloads.push(item);
    }
    payloads.sort((left, right) => left.name.localeCompare(right.name, 'en', { sensitivity: 'base' }));
    return { name: 'Chimera Verified Payloads', payloads };
  }

  function updatePlan({ selected = null } = {}) {
    const inventory = componentInventory();
    const byId = new Map(inventory.components.map(item => [item.id, item]));
    const requested = Array.isArray(selected) && selected.length
      ? selected.map(String).filter(id => byId.has(id))
      : inventory.components.filter(item => item.state === 'update-available').map(item => item.id);
    const included = new Set();
    const include = id => {
      if (included.has(id) || !byId.has(id)) return;
      const item = byId.get(id);
      item.dependencies.forEach(include);
      included.add(id);
    };
    requested.forEach(include);
    const ordered = [];
    const visited = new Set();
    const visit = id => {
      if (visited.has(id) || !included.has(id)) return;
      visited.add(id);
      byId.get(id).dependencies.forEach(visit);
      ordered.push(byId.get(id));
    };
    included.forEach(visit);
    const steps = ordered.map((item, index) => {
      const blockers = [];
      if (item.compatibility?.status === 'incompatible') blockers.push(item.compatibility.reason);
      if (item.state === 'ahead') blockers.push('De consoleversie is nieuwer dan de gevolgde upstreamrelease; Chimera blokkeert een downgrade.');
      if (item.state === 'version-different') blockers.push('De versies zijn niet veilig vergelijkbaar; controleer ze handmatig voordat je iets voorbereidt.');
      if (!item.sourceId) blockers.push('Geen gekoppelde officiële Payload Catalog-bron.');
      if (item.sourceId && !item.assets.length) blockers.push('Synchroniseer eerst de Payload Catalog om release-assets te vinden.');
      return { order: index + 1, component: item, requested: requested.includes(item.id), dependencyOnly: !requested.includes(item.id), blockers, stageable: Boolean(item.sourceId && item.assets.length && !blockers.length), execution: 'manual-after-staging' };
    });
    return { generatedAt: Date.now(), stats: inventory.stats, requested, steps, blocked: steps.filter(step => step.blockers.length).length, safety: { autoExecute: false, checksumRequiredWhenPublished: true, dependencyOrder: true, rollbackBeforeConsoleWrite: true } };
  }

  function selectUpdateAsset({ componentId, assetName } = {}) {
    const component = componentInventory().components.find(item => item.id === String(componentId || ''));
    if (!component) throw new Error('Onbekend ecosystemcomponent.');
    if (component.state === 'ahead') throw new Error('De consoleversie is nieuwer dan upstream; Chimera bereidt geen downgrade voor.');
    if (component.state === 'version-different') throw new Error('Deze versies zijn niet veilig vergelijkbaar; registreer eerst bewust de juiste consoleversie.');
    if (!component.sourceId) throw new Error('Dit component heeft geen gekoppelde Payload Catalog-bron.');
    const candidates = component.assets.filter(asset => PAYLOAD_ASSET.test(asset.name));
    const asset = assetName ? candidates.find(item => item.name === String(assetName)) : candidates[0];
    if (!asset) throw new Error('Geen veilig BIN-, ELF- of JS-releasebestand gevonden.');
    return { component, asset };
  }

  async function refreshUpdates() {
    await Promise.all([
      base.refreshComponents({ force: true }),
      payloadCatalog?.sync ? payloadCatalog.sync({}) : Promise.resolve([]),
      refreshConsolePayloads(),
    ]);
    recordActivity('updates', 'Ecosystemcatalogi gesynchroniseerd', 'Officiële releases en payload-assets zijn opnieuw gecontroleerd.');
    return updatePlan({});
  }

  async function prepareUpdate(input = {}) {
    if (!payloadCatalog?.download) throw new Error('De Payload Catalog-downloadservice is niet beschikbaar.');
    let selected;
    try { selected = selectUpdateAsset(input); }
    catch (error) {
      const inventory = componentInventory();
      const component = inventory.components.find(item => item.id === String(input.componentId || ''));
      if (component?.sourceId && payloadCatalog.sync) await payloadCatalog.sync({ id: component.sourceId });
      else throw error;
      selected = selectUpdateAsset(input);
    }
    const result = await payloadCatalog.download({ source_id: selected.asset.sourceId, asset_name: selected.asset.name });
    recordActivity('updates', `${selected.component.name} voorbereid`, selected.asset.name, { componentId: selected.component.id, version: selected.asset.version || selected.component.latestVersion, verified: result.verified });
    return { ok: true, componentId: selected.component.id, componentName: selected.component.name, asset: selected.asset, ...result, file: { name: selected.asset.name, localPath: result.localPath, verified: Boolean(result.verified), hash: result.local_hash || null }, nextStep: 'Controleer het bestand in Payload Catalog en stuur of installeer het daarna bewust.' };
  }

  function supplyChainPolicy() {
    const stored = settings.get('ecosystem.supplyChainPolicy', {}) || {};
    return {
      officialSourcesOnly: stored.officialSourcesOnly !== false,
      requireHttps: stored.requireHttps !== false,
      requirePublishedHashForExecution: stored.requirePublishedHashForExecution !== false,
      automaticExecution: false,
      mirrorMode: 'on-demand',
    };
  }

  function setSupplyChainPolicy(input = {}) {
    const policy = {
      officialSourcesOnly: input.officialSourcesOnly !== false,
      requireHttps: input.requireHttps !== false,
      requirePublishedHashForExecution: input.requirePublishedHashForExecution !== false,
    };
    settings.set('ecosystem.supplyChainPolicy', policy);
    recordActivity('supply-chain', 'Payloadvertrouwensbeleid bijgewerkt', 'Automatische uitvoering blijft permanent uit.', policy);
    return supplyChainPolicy();
  }

  async function supplyChainAudit() {
    const catalog = payloadSnapshot();
    const policy = supplyChainPolicy();
    const sources = new Map((catalog.sources || []).map(source => [Number(source.id), source]));
    const payloadRoot = path.resolve(String(settings.get('payload.localPath', '/payloads') || '/payloads'));
    const assets = [];
    for (const file of catalog.files || []) {
      const source = sources.get(Number(file.source_id)) || {};
      const expected = String(file.remote_hash || '').toLowerCase();
      const issues = [];
      let actualHash = String(file.local_hash || '').toLowerCase();
      let localExists = false;
      let withinVault = false;
      if (file.local_path) {
        const resolved = path.resolve(String(file.local_path));
        withinVault = resolved === payloadRoot || resolved.startsWith(payloadRoot + path.sep);
        localExists = withinVault && fs.existsSync(resolved) && fs.statSync(resolved).isFile();
        if (localExists) actualHash = await sha256File(resolved);
        if (!withinVault) issues.push('Lokaal pad ligt buiten de Payload Vault.');
        else if (!localExists) issues.push('Lokaal payloadbestand ontbreekt.');
      }
      let assetUrl = null;
      try { assetUrl = new URL(String(file.asset_url || '')); } catch (_) {}
      if (policy.requireHttps && assetUrl?.protocol !== 'https:') issues.push('Release-asset gebruikt geen HTTPS.');
      if (policy.officialSourcesOnly && source.trust !== 'official') issues.push('Bron is niet als official gemarkeerd.');
      if (file.local_path && expected && actualHash !== expected) issues.push('Lokale SHA-256 wijkt af van de gepubliceerde digest.');
      if (file.local_path && !expected && policy.requirePublishedHashForExecution) issues.push('Upstream publiceert geen SHA-256; uitvoering blijft geblokkeerd.');
      assets.push({
        id: file.id, name: safeText(file.asset_name, 255), sourceId: source.id || file.source_id,
        source: safeText(source.name || 'Onbekende bron', 160), trust: source.trust || 'custom',
        version: safeText(file.version || source.latest_tag || '', 64), downloaded: Boolean(file.local_path),
        localExists, withinVault, expectedHash: /^[a-f0-9]{64}$/.test(expected) ? expected : null,
        actualHash: /^[a-f0-9]{64}$/.test(actualHash) ? actualHash : null,
        verified: Boolean(localExists && expected && actualHash === expected), issues,
      });
    }
    const report = {
      checkedAt: Date.now(), policy,
      stats: {
        sources: sources.size, assets: assets.length, downloaded: assets.filter(asset => asset.downloaded).length,
        verified: assets.filter(asset => asset.verified).length, blocked: assets.filter(asset => asset.downloaded && asset.issues.length).length,
        officialSources: [...sources.values()].filter(source => source.trust === 'official').length,
      },
      sources: [...sources.values()].map(source => ({ id: source.id, name: source.name, trust: source.trust || 'custom', enabled: Boolean(source.enabled), githubUrl: source.github_url || '', error: source.error || null })),
      assets,
    };
    writeJson(path.join(cacheRoot, 'supply-chain-audit.json'), report);
    recordActivity('supply-chain', 'Payload Vault gecontroleerd', `${report.stats.verified} geverifieerd, ${report.stats.blocked} geblokkeerd.`, report.stats);
    return report;
  }

  function recoveryState() {
    const root = path.join(paths.backups, 'operations');
    if (!fs.existsSync(root)) return { count: 0, latestAt: null };
    const entries = fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => {
      try { return JSON.parse(fs.readFileSync(path.join(root, entry.name, 'manifest.json'), 'utf8')); } catch (_) { return null; }
    }).filter(Boolean).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    return { count: entries.length, latestAt: entries[0]?.createdAt || null };
  }

  function latestHealth() { return readJson(latestHealthFile, null); }
  function healthHistory({ limit = 30 } = {}) {
    const entries = readJson(healthHistoryFile, []);
    return entries.slice(-Math.min(120, Math.max(1, Number(limit) || 30))).reverse();
  }
  function healthOptions() {
    return { notificationsEnabled: Boolean(settings.get('ecosystem.healthNotifications', false)), discordConfigured: secrets.has('discord.webhookUrl'), genericConfigured: Boolean(notificationService?.status().enabled) };
  }
  function setHealthOptions({ notificationsEnabled } = {}) {
    if (notificationsEnabled && !secrets.has('discord.webhookUrl') && !notificationService?.status().enabled) throw new Error('Configureer eerst een Discord-webhook of generieke notificatiewebhook in Instellingen.');
    settings.set('ecosystem.healthNotifications', Boolean(notificationsEnabled));
    return healthOptions();
  }

  async function sendHealthNotification(report, previous) {
    if (report.score == null || report.grade === 'not-configured') return { sent: false, reason: 'not-configured' };
    if (!healthOptions().notificationsEnabled) return { sent: false, reason: 'disabled' };
    const critical = report.alerts.filter(alert => alert.severity === 'critical' && !alert.acknowledged);
    const previousCritical = new Set((previous?.alerts || []).filter(alert => alert.severity === 'critical').map(alert => alert.fingerprint));
    const newCritical = critical.filter(alert => !previousCritical.has(alert.fingerprint));
    if (!newCritical.length && (!previous || previous.score - report.score < 10)) return { sent: false, reason: 'unchanged' };
    const lastAt = Number(settings.get('ecosystem.healthLastNotification', 0)) || 0;
    if (Date.now() - lastAt < 60 * 60 * 1000) return { sent: false, reason: 'rate-limited' };
    const webhook = secrets.get('discord.webhookUrl');
    const fields = report.alerts.filter(alert => !alert.acknowledged).slice(0, 8).map(alert => ({ name: `${alert.severity.toUpperCase()} · ${alert.title}`.slice(0, 256), value: alert.detail.slice(0, 1_024), inline: false }));
    const deliveries = [];
    if (/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\//i.test(webhook || '')) deliveries.push(nodeFetch(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'Chimera Health', embeds: [{ title: `Console Health ${report.score}/100`, color: report.score >= 80 ? 0x34d399 : report.score >= 55 ? 0xf59e0b : 0xef4444, fields, timestamp: new Date(report.generatedAt).toISOString() }] }), timeout: 15_000, size: 128 * 1024 }).then(response => { if (!response.ok) throw new Error(`Discord-healthmelding gaf HTTP ${response.status}.`); return { channel: 'discord' }; }));
    if (notificationService?.status().enabled) deliveries.push(notificationService.emit('console-service-outage', {
      title: `Console Health ${report.score}/100`,
      message: report.alerts.filter(alert => !alert.acknowledged).slice(0, 8).map(alert => `${alert.severity.toUpperCase()}: ${alert.title} — ${alert.detail}`).join('\n'),
      severity: report.score < 55 ? 'critical' : 'warning',
      dedupeKey: newCritical.map(alert => alert.fingerprint).sort().join('|') || `score:${report.score}`,
    }).then(result => result.sent ? { channel: 'generic' } : null));
    if (!deliveries.length) return { sent: false, reason: 'no-channel' };
    const delivered = (await Promise.all(deliveries)).filter(Boolean);
    if (!delivered.length) return { sent: false, reason: 'rule-disabled' };
    settings.set('ecosystem.healthLastNotification', Date.now());
    return { sent: true, channels: delivered.map(item => item.channel) };
  }

  async function runHealth({ persist = true, notify = false } = {}) {
    const previous = latestHealth();
    const acknowledgements = settings.get('ecosystem.acknowledgedAlerts', {}) || {};
    const alerts = [];
    const push = (id, severity, title, detail, action = null, context = null) => {
      const alertFingerprint = fingerprint({ id, severity, context: context || detail });
      alerts.push({ id, severity, title, detail, action, scope: LIBRARY_ALERT_IDS.has(id) ? 'library' : 'console', fingerprint: alertFingerprint, acknowledged: acknowledgements[id] === alertFingerprint });
    };
    const host = safeText(settings.get('ftp.host', ''), 253);
    let services = { services: [], error: null };
    if (!host) push('ps5-host', 'info', 'PS5-profiel niet geconfigureerd', 'Configureer het IP-adres van je PS5 wanneer je consolefuncties wilt gebruiken.', { page: 'settings' });
    else {
      try { services = await base.serviceStatus(); }
      catch (error) { services.error = error.message; push('service-probe', 'warning', 'Consolecontrole mislukt', error.message, { tab: 'overview' }); }
    }
    let consolePayloads = consolePayloadSnapshot();
    if (host && payloadManager?.probe && (!consolePayloads.checkedAt || !consolePayloads.online || consolePayloads.error || Date.now() - consolePayloads.checkedAt > 10 * 60 * 1000)) consolePayloads = await refreshConsolePayloads();
    const essential = services.services?.find(service => service.port === 9021);
    if (host && essential && !essential.reachable) push('elfldr-offline', 'warning', 'ELF Loader niet bereikbaar', 'Start de ELF Loader op poort 9021; meerdere payload- en homebrewfuncties hangen hiervan af.', { tab: 'components' });
    const optionalOffline = (services.services || []).filter(service => !service.reachable && service.port !== 9021);
    if (host && optionalOffline.length) push('optional-services', 'info', `${optionalOffline.length} optionele diensten offline`, optionalOffline.map(item => item.label).join(', '), { tab: 'overview' }, optionalOffline.map(item => item.port));
    if (host && services.services?.find(service => service.port === 8084)?.reachable && consolePayloads.error) push('payload-manager-api', 'warning', 'Payload Manager API reageert niet correct', consolePayloads.error, { page: 'jailbreak' });

    const inventory = componentInventory();
    if (!inventory.checkedAt || Date.now() - inventory.checkedAt > 24 * 60 * 60 * 1000) push('components-stale', 'warning', 'Componentcatalogus is verouderd', 'Synchroniseer de officiële upstreamreleases opnieuw.', { tab: 'updates' });
    if (inventory.stats.updates) push('component-updates', 'warning', `${inventory.stats.updates} gevolgde update(s) beschikbaar`, 'Bekijk het dependencyplan en bereid updates eerst lokaal voor.', { tab: 'updates' }, inventory.components.filter(item => item.state === 'update-available').map(item => `${item.id}:${item.latestVersion}`));

    const games = typeof db.listGames === 'function' ? db.listGames() : [];
    const missingMetadata = games.filter(game => !game.prospero_name || !game.prospero_cover_url);
    if (missingMetadata.length) push('game-metadata', 'warning', `${missingMetadata.length} game(s) zonder volledige metadata`, 'Voer metadata vernieuwen uit zodat titel en cover automatisch worden aangevuld.', { page: 'games' }, missingMetadata.map(game => game.game_id));
    const backups = typeof db.listBackups === 'function' ? db.listBackups() : [];
    const backedUp = new Set(backups.map(item => item.game_id).filter(Boolean));
    const withoutBackup = games.filter(game => !backedUp.has(game.game_id));
    if (games.length && withoutBackup.length) push('backup-coverage', withoutBackup.length === games.length ? 'critical' : 'warning', `${withoutBackup.length}/${games.length} game(s) zonder geregistreerde backup`, 'Scan of maak backups en controleer daarna de opslagstatus.', { page: 'backups' }, withoutBackup.map(game => game.game_id));

    const payload = payloadSnapshot();
    if (payload.stats?.updates) push('payload-updates', 'warning', `${payload.stats.updates} payloadupdate(s) voorbereidbaar`, 'Open Payload Catalog of het Chimera-updateplan.', { tab: 'updates' }, payload.files.filter(file => file.local_hash && file.local_version !== file.version).map(file => file.id));
    const pluginData = base.listPlugins();
    const conflicts = (pluginData.items || []).filter(item => item.duplicate && item.enabled);
    if (conflicts.length) push('plugin-conflicts', 'critical', `${conflicts.length} actief pluginconflict(en)`, 'Schakel duplicaten uit; USB-versies hebben prioriteit boven interne plugins.', { tab: 'plugins' }, conflicts.map(item => item.path));
    const cheats = base.cheatIndex({ limit: 1 });
    if (!cheats.syncedAt || Date.now() - cheats.syncedAt > 7 * 24 * 60 * 60 * 1000) push('cheats-stale', 'info', 'Cheat- en patchindex is verouderd', 'Synchroniseer de officiële bronnen opnieuw.', { tab: 'cheats' });
    const saves = base.listSaveVault();
    if (games.length && !saves.length) push('save-vault-empty', 'warning', 'Save Vault heeft nog geen snapshots', 'Start Garlic Save Manager en maak een eerste gecontroleerde savesnapshot.', { tab: 'saves' });
    const recovery = recoveryState();
    if (!recovery.latestAt || Date.now() - recovery.latestAt > 30 * 24 * 60 * 60 * 1000) push('recovery-stale', 'warning', 'Geen recent volledig herstelpunt', 'Maak een Recovery Vault-snapshot voordat je componenten of configuratie wijzigt.', { page: 'operations' });

    const storage = readJson(path.join(paths.cache, 'operations', 'storage-audit.json'), null);
    const storageIssues = storage?.summary ? Number(storage.summary.missingBackups || 0) + Number(storage.summary.partialFiles || 0) + Number(storage.summary.orphanGameFolders || 0) : 0;
    if (storageIssues) push('storage-issues', 'warning', `${storageIssues} opslagprobleem/-problemen`, 'Bekijk de laatste read-only opslagaudit in Operations Center.', { page: 'operations' }, storage.summary);
    if (!capabilities?.features?.https?.configured) push('https-origin', 'info', 'Publieke HTTPS-origin niet als geconfigureerd gemeld', 'Controleer CHIMERA_PUBLIC_ORIGIN wanneer secure-contextfuncties niet werken.', { page: 'settings' });

    alerts.sort((a, b) => (SEVERITY_WEIGHT[b.severity] || 0) - (SEVERITY_WEIGHT[a.severity] || 0));
    const penalty = alerts.filter(alert => alert.scope === 'console').reduce((sum, alert) => sum + (SEVERITY_WEIGHT[alert.severity] || 0), 0);
    const score = host ? Math.max(0, Math.min(100, 100 - penalty)) : null;
    const grade = !host ? 'not-configured' : score >= 90 ? 'excellent' : score >= 75 ? 'good' : score >= 55 ? 'attention' : 'critical';
    const report = { schema: 1, id: crypto.randomUUID(), generatedAt: Date.now(), score, grade, state: grade, hostConfigured: Boolean(host), services, inventory: inventory.stats, consolePayloads: { online: consolePayloads.online, checkedAt: consolePayloads.checkedAt, version: consolePayloads.version, installed: consolePayloads.payloads?.length || 0, autoload: consolePayloads.autoload?.length || 0, sources: consolePayloads.sources?.length || 0, repositoryTotal: consolePayloads.repositoryTotal || 0 }, library: { games: games.length, missingMetadata: missingMetadata.length, withoutBackup: withoutBackup.length }, payloads: payload.stats || {}, plugins: { total: pluginData.items?.length || 0, conflicts: conflicts.length }, saves: { snapshots: saves.length }, recovery, alerts };
    if (persist) {
      writeJson(latestHealthFile, report);
      const history = readJson(healthHistoryFile, []);
      history.push({ id: report.id, generatedAt: report.generatedAt, score: report.score, grade: report.grade, critical: alerts.filter(item => item.severity === 'critical').length, warnings: alerts.filter(item => item.severity === 'warning').length, alertIds: alerts.map(item => item.id) });
      writeJson(healthHistoryFile, history.slice(-120));
      recordActivity('health', score == null ? 'Console Health wacht op configuratie' : `Console Health ${score}/100`, `${alerts.length} aandachtspunt(en) gevonden.`, { score, critical: alerts.filter(item => item.severity === 'critical').length, warnings: alerts.filter(item => item.severity === 'warning').length });
    }
    if (notify) {
      try { report.notification = await sendHealthNotification(report, previous); }
      catch (error) { logger.warn('[Ecosystem] Healthmelding mislukt', { error: error.message }); report.notification = { sent: false, error: error.message }; }
    }
    broadcast('ecosystem:health', report);
    return report;
  }

  function acknowledgeAlert({ id } = {}) {
    const report = latestHealth();
    const alert = report?.alerts?.find(item => item.id === String(id || ''));
    if (!alert) throw new Error('Health-waarschuwing niet gevonden.');
    const acknowledgements = settings.get('ecosystem.acknowledgedAlerts', {}) || {};
    acknowledgements[alert.id] = alert.fingerprint;
    settings.set('ecosystem.acknowledgedAlerts', acknowledgements);
    report.alerts = report.alerts.map(item => item.id === alert.id ? { ...item, acknowledged: true } : item);
    writeJson(latestHealthFile, report);
    recordActivity('health', `${alert.title} bevestigd`, 'De waarschuwing blijft zichtbaar maar telt als gelezen.', { alertId: alert.id });
    return report;
  }

  async function discoverWebsrv() {
    const host = safeText(settings.get('ftp.host', ''), 253);
    if (!host || /[\s\0/:]/.test(host)) throw new Error('Configureer eerst een geldig PS5-hostadres.');
    const response = await nodeFetch(`http://${host}:8080/mdns`, { timeout: 8_000, size: 2 * 1024 * 1024 });
    if (!response.ok) throw new Error(`websrv mDNS gaf HTTP ${response.status}.`);
    const data = await response.json();
    const services = Array.isArray(data) ? data : Array.isArray(data.services) ? data.services : [];
    return { discoveredAt: Date.now(), host, services: services.slice(0, 500).map(item => typeof item === 'object' && item ? item : { name: safeText(item, 200) }) };
  }

  return {
    componentInventory, setComponentVersion, followAutomatic, payloadManagerRepository, updatePlan, selectUpdateAsset, refreshUpdates, prepareUpdate,
    consolePayloadSnapshot, refreshConsolePayloads,
    latestHealth, healthHistory, healthOptions, setHealthOptions, runHealth, acknowledgeAlert,
    recordActivity, activityHistory, discoverWebsrv,
    supplyChainPolicy, setSupplyChainPolicy, supplyChainAudit,
  };
}

module.exports = { createEcosystemIntelligenceService, repoSlug, sameVersion, compareVersionish, versionFromFilename, componentForPayload };
