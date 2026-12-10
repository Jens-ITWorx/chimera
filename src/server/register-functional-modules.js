'use strict';

const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const net = require('net');
const os = require('os');
const path = require('path');
const nodeFetch = require('node-fetch');
const FormData = require('form-data');
const JSZip = require('jszip');
const github = require('../github');
const cheats = require('../cheats');
const { hashFile } = require('../hashing');
const { createGameMetadataService, GAME_ID } = require('../services/game-metadata-service');
const { seedPayloadSources } = require('../services/payload-catalog-service');
const { createPs5PayloadManagerClient } = require('../services/ps5-payload-manager-client');
const {
  PINNED_MANAGER,
  PINNED_ETAHEN,
  createPayloadManagerAutoloadRepairService,
} = require('../services/payload-manager-autoload-repair-service');
const { createMediaCacheService } = require('../services/media-cache-service');
const { createLiveTrophyCatalogService } = require('../services/live-trophy-catalog-service');
const { createImportedTrophyDefinitionService } = require('../services/imported-trophy-definition-service');
const { createSqliteTrophySnapshotRepository } = require('../services/trophy-snapshot-service');
const { createPsnTrophyHistoryImportService } = require('../services/psn-trophy-history-import-service');
const {
  createMemoryTrophyProgressionPlanRepository,
  createSqliteTrophyProgressionPlanRepository,
  createTrophyProgressionPlanner,
} = require('../services/trophy-progression-planner-service');
const { normalizeSystemStateCommand, parseSystemStateResponse } = require('../system-state-client');
const { buildY2jbUpdate } = require('../y2jb-generator');
const { prepareBdjbWorkspace } = require('../bdjb-generator');
const xavatar = require('../xavatarElectronModule');

const PAYLOAD_EXT = /\.(?:bin|elf|js)$/i;
const AUTOLOADER_DIR = '/data/ps5_autoloader';
const AUTOLOADER_FILE = `${AUTOLOADER_DIR}/autoload.txt`;

function object(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Een JSON-object is vereist.');
  return value;
}

function safeName(value) {
  const name = path.basename(String(value || ''));
  if (!name || name !== String(value || '') || /[\0\r\n]/.test(name)) throw new Error('Ongeldige bestandsnaam.');
  return name;
}

function remoteJoin(root, name) {
  return `${String(root || '/').replace(/\/+$/, '')}/${safeName(name)}`;
}

function asBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (value?.type === 'Buffer' && Array.isArray(value.data)) return Buffer.from(value.data);
  throw new Error('Binaire gegevens ontbreken.');
}

function runCommand(command, args, options, onLine = () => {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, shell: false });
    let output = '';
    const consume = chunk => {
      const text = chunk.toString();
      output += text;
      text.split(/\r?\n/).filter(Boolean).forEach(onLine);
    };
    child.stdout.on('data', consume);
    child.stderr.on('data', consume);
    child.once('error', reject);
    child.once('close', code => code === 0
      ? resolve(output)
      : reject(new Error(`${command} stopte met code ${code}.\n${output.slice(-1600)}`)));
  });
}

function registerFunctionalModules({ register, db, ftp, settings, secrets, paths, logger, broadcast, appRoot = process.cwd() }) {
  const metadata = createGameMetadataService({ db, logger, broadcast, concurrency: 2, cacheDir: paths.cache });
  const payloadManager = createPs5PayloadManagerClient({ settings });
  const liveTrophyCatalog = createLiveTrophyCatalogService({ appRoot, settings, secrets });
  const importedTrophyCatalog = createImportedTrophyDefinitionService({ root: path.join(paths.root, 'trophy-definitions') });
  let trophyHistoryImportInstance = null;
  const trophyHistoryImport = () => trophyHistoryImportInstance || (trophyHistoryImportInstance = createPsnTrophyHistoryImportService({ repository: createSqliteTrophySnapshotRepository({ db }), secrets }));
  const hasProgressionDatabase = Boolean(
    (db?.run && db?.prepare) || (db?.runReadOnlySqlWithParams && db?.runMutatingSqlWithParams),
  );
  const trophyProgressionRepository = hasProgressionDatabase
    ? createSqliteTrophyProgressionPlanRepository({ db })
    : createMemoryTrophyProgressionPlanRepository();
  const trophyProgression = createTrophyProgressionPlanner({ repository: trophyProgressionRepository, catalogProvider: importedTrophyCatalog });
  let cheatAbort = false;

  register({ name: 'trophy:active-catalog:status', classification: 'read-only', handler: () => liveTrophyCatalog.status() });
  register({ name: 'trophy:active-catalog', classification: 'read-only', handler: () => liveTrophyCatalog.activeCatalog() });
  register({ name: 'trophy:installed-catalog:status', classification: 'read-only', handler: () => liveTrophyCatalog.installedStatus() });
  register({ name: 'trophy:installed-catalog', classification: 'read-only', handler: () => liveTrophyCatalog.installedCatalog() });
  register({ name: 'trophy:imported-catalog:list', classification: 'read-only', handler: () => importedTrophyCatalog.list() });
  register({ name: 'trophy:imported-catalog:import', classification: 'mutating', maxBodyBytes: 1024 * 1024,
    validate: object, handler: input => importedTrophyCatalog.importPackage(input.package) });
  register({ name: 'trophy:unlock-one', classification: 'sensitive', validate: object,
    handler: input => liveTrophyCatalog.unlockOne(input) });
  register({ name: 'trophy:history-import:status', classification: 'read-only', handler: () => trophyHistoryImport().status() });
  register({ name: 'trophy:history-import:authenticate', classification: 'sensitive', maxBodyBytes: 4096, validate: object,
    handler: input => trophyHistoryImport().authenticate(input) });
  register({ name: 'trophy:history-import:revoke', classification: 'mutating', handler: () => trophyHistoryImport().revoke() });
  register({ name: 'trophy:history-import:preview', classification: 'read-only', maxBodyBytes: 4096, validate: object,
    handler: input => trophyHistoryImport().preview(input) });
  register({ name: 'trophy:history-import:apply', classification: 'mutating', maxBodyBytes: 256 * 1024, validate: object,
    handler: input => trophyHistoryImport().importSelection(input) });
  register({ name: 'trophy:history-import:snapshots', classification: 'read-only', validate: input => input == null ? {} : object(input),
    handler: input => trophyHistoryImport().listSnapshots(input) });
  register({ name: 'trophy:history-import:snapshot', classification: 'read-only', validate: object,
    handler: input => trophyHistoryImport().getSnapshot(input) });
  register({ name: 'trophy:progression:status', classification: 'read-only', handler: () => trophyProgression.status() });
  register({ name: 'trophy:progression:catalogs', classification: 'read-only', handler: () => importedTrophyCatalog.list() });
  register({ name: 'trophy:progression:create', classification: 'mutating', maxBodyBytes: 64 * 1024, validate: object,
    handler: input => trophyProgression.create(input) });
  register({ name: 'trophy:progression:plans', classification: 'read-only', validate: input => input == null ? {} : object(input),
    handler: input => trophyProgression.list(input) });
  register({ name: 'trophy:progression:plan', classification: 'read-only', validate: object,
    handler: input => trophyProgression.get(input) });

  const ps5Host = () => {
    const host = String(settings.get('ftp.host', '') || '').trim();
    if (!host) throw new Error('Configureer eerst het IP-adres van je PS5.');
    return host;
  };
  const ensureFtp = () => {
    if (!ftp.isConnected() && !ftp.hasCredentials()) throw new Error('Maak eerst verbinding met de PS5 via FTP.');
  };
  const probePs5Port = port => new Promise(resolve => {
    const started = Date.now();
    const socket = net.createConnection({ host: ps5Host(), port, timeout: 1200 });
    let settled = false;
    const finish = online => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ online, latencyMs: online ? Date.now() - started : null });
    };
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
  const payloadRoot = () => {
    const root = path.resolve(String(settings.get('payload.localPath', '/payloads') || '/payloads'));
    fs.mkdirSync(root, { recursive: true });
    return root;
  };
  const downloadCache = (buffer, filename) => {
    const dir = path.join(paths.cache, 'downloads');
    fs.mkdirSync(dir, { recursive: true });
    const name = safeName(filename || 'download.bin');
    const stored = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`;
    fs.writeFileSync(path.join(dir, stored), buffer);
    return { ok: true, filename: name, size: buffer.length, downloadUrl: `/pork-cache/downloads/${encodeURIComponent(stored)}` };
  };

  // Game metadata is fetched in a small background queue so a library scan is
  // immediately usable while covers and descriptions fill in live.
  register({ name: 'prospero:fetch', classification: 'mutating', validate: object, handler: async input => {
    const gameId = String(input.game_id || '').toUpperCase();
    const data = await metadata.fetchOne(gameId);
    return { success: true, data };
  } });
  register({ name: 'prospero:fetch-icon', classification: 'mutating', validate: object, handler: input => metadata.fetchIcon(input.game_id) });
  register({ name: 'prospero:refresh-all', classification: 'mutating', handler: () => {
    const ids = db.resetAllProsperoFetchedAt();
    return { queued: metadata.queue(ids, { force: true }) };
  } });

  // Existing local/release payload library.
  const catalogSnapshot = () => typeof db.getPayloadCatalog === 'function'
    ? db.getPayloadCatalog()
    : { sources: db.listPayloadSources(), files: [], stats: {} };
  const seedCatalog = () => seedPayloadSources(db);
  const syncPayloadSources = async input => {
    seedCatalog();
    const id = Number(input?.id || 0);
    const sources = db.listPayloadSources().filter(source => source.enabled && (!id || source.id === id));
    const results = [];
    let rateLimit = null;
    for (const source of sources) {
      if (rateLimit) {
        const errorMessage = rateLimit.message;
        results.push({ source: { ...source, last_error: errorMessage }, files: db.getPayloadFiles(source.id), error: errorMessage, deferred: true, retryAt: rateLimit.retryAt || null });
        broadcast('payload:check:progress', { source_id: source.id, status: 'deferred', error: errorMessage, retryAt: rateLimit.retryAt || null });
        continue;
      }
      try {
        broadcast('payload:check:progress', { source_id: source.id, status: 'checking' });
        const release = await github.fetchLatestRelease(source.github_url);
        const hashes = await github.fetchChecksums(release.assets);
        const assets = release.assets.filter(asset => PAYLOAD_EXT.test(asset.name) && !/sha256|checksums|sha2|sums/i.test(asset.name));
        for (const asset of assets) db.upsertPayloadFile({
          source_id: source.id, asset_name: asset.name, asset_url: asset.url,
          remote_hash: asset.digest || hashes.get(asset.name) || null, version: release.tag,
          asset_size: asset.size || null, published_at: asset.createdAt || release.date || null,
          download_count: asset.downloadCount || 0, content_type: asset.contentType || null,
          release_url: release.url || source.github_url,
        });
        if (assets.length && typeof db.deletePayloadFile === 'function') {
          const currentNames = new Set(assets.map(asset => asset.name));
          for (const stale of db.getPayloadFiles(source.id)) {
            if (!currentNames.has(stale.asset_name)) db.deletePayloadFile(stale.id);
          }
        }
        for (const asset of assets) {
          const localPath = path.join(payloadRoot(), safeName(asset.name));
          const row = db.getPayloadFiles(source.id).find(file => file.asset_name === asset.name);
          if (!fs.existsSync(localPath) || row?.local_hash) continue;
          const localHash = await hashFile(localPath);
          db.updatePayloadFileLocal({ source_id: source.id, asset_name: asset.name, local_path: localPath, local_hash: localHash, local_size: fs.statSync(localPath).size, version: release.tag });
        }
        db.updatePayloadSourceChecked(source.id, release.tag, null);
        const updatedSource = { ...source, latest_tag: release.tag, last_checked: Date.now(), last_error: null };
        results.push({ source: updatedSource, files: db.getPayloadFiles(source.id) });
        broadcast('payload:check:progress', { source_id: source.id, status: 'done', tag: release.tag });
      } catch (error) {
        logger.warn('[Payload] Updatecontrole mislukt', { source: source.name, error: error.message });
        if (typeof db.updatePayloadSourceError === 'function') db.updatePayloadSourceError(source.id, error.message);
        results.push({ source: { ...source, last_error: error.message }, files: db.getPayloadFiles(source.id), error: error.message });
        broadcast('payload:check:progress', { source_id: source.id, status: 'error', error: error.message });
        if (error.code === 'GITHUB_RATE_LIMIT') rateLimit = error;
      }
    }
    return results;
  };
  const downloadCatalogAsset = async input => {
    const filename = safeName(input.asset_name);
    if (!PAYLOAD_EXT.test(filename)) throw new Error('Alleen BIN-, ELF- en JS-payloads worden ondersteund.');
    const sourceId = Number(input.source_id);
    const row = db.getPayloadFiles(sourceId).find(file => file.asset_name === filename);
    if (!row) throw new Error('Deze payload staat niet in de gesynchroniseerde catalogus.');
    const assetUrl = String(row.asset_url || '');
    github.validatedHttpsUrl(assetUrl);
    const localPath = path.join(payloadRoot(), filename);
    const temporaryPath = `${localPath}.download-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let localHash;
    try {
      await github.downloadAsset(assetUrl, temporaryPath, progress => broadcast('payload:download:progress', { asset_name: filename, ...progress }));
      localHash = await hashFile(temporaryPath, progress => broadcast('payload:hash:progress', { asset_name: filename, ...progress }));
      if (row.remote_hash && localHash.toLowerCase() !== String(row.remote_hash).toLowerCase()) {
        throw new Error('Checksumcontrole mislukt; de bestaande lokale payload is niet gewijzigd.');
      }
      try { fs.renameSync(temporaryPath, localPath); }
      catch (error) {
        if (!['EEXIST', 'EPERM'].includes(error.code)) throw error;
        fs.rmSync(localPath, { force: true });
        fs.renameSync(temporaryPath, localPath);
      }
    } finally {
      fs.rmSync(temporaryPath, { force: true });
    }
    db.updatePayloadFileLocal({ source_id: sourceId, asset_name: filename, local_path: localPath, local_hash: localHash, local_size: fs.statSync(localPath).size, version: row.version || null });
    return { localPath, local_hash: localHash, verified: Boolean(row.remote_hash) };
  };
  register({ name: 'payload:catalog', classification: 'read-only', handler: catalogSnapshot });
  register({ name: 'payload:sources:seed', classification: 'mutating', handler: () => ({ seeded: seedCatalog(), ...catalogSnapshot() }) });
  register({ name: 'payload:sources:add', classification: 'mutating', validate: object, handler: input => {
    const name = String(input.name || '').trim();
    const normalised = /^https:\/\//i.test(input.url || '') ? String(input.url) : `https://${input.url || ''}`;
    if (!name) throw new Error('Geef de bron een naam.');
    github.validatedHttpsUrl(normalised);
    if (/github\.com\//i.test(normalised)) github.parseGitHubUrl(normalised);
    db.addPayloadSource({ name, github_url: normalised, trust: 'custom', homepage: normalised });
    return db.listPayloadSources();
  } });
  register({ name: 'payload:sources:remove', classification: 'destructive', confirmation: 'VERWIJDER', validate: object, handler: input => {
    const source = db.listPayloadSources().find(item => item.id === Number(input.id));
    if (source?.built_in) throw new Error('Een ingebouwde catalogusbron kan je uitschakelen, maar niet verwijderen.');
    db.removePayloadSource(Number(input.id)); return { success: true };
  } });
  register({ name: 'payload:sources:toggle', classification: 'mutating', validate: object, handler: input => { db.togglePayloadSource(Number(input.id)); return { success: true }; } });
  register({ name: 'payload:check-updates', classification: 'mutating', handler: syncPayloadSources });
  register({ name: 'payload:download', classification: 'mutating', validate: object, handler: downloadCatalogAsset });
  register({ name: 'payload:update-downloaded', classification: 'mutating', handler: async () => {
    await syncPayloadSources({});
    const catalog = catalogSnapshot();
    const updates = catalog.files.filter(file => file.local_path && (
      (file.remote_hash && file.local_hash !== file.remote_hash) ||
      (file.local_version && file.version && file.local_version !== file.version)
    ));
    const results = [];
    for (const file of updates) {
      try { results.push({ id: file.id, ok: true, ...(await downloadCatalogAsset(file)) }); }
      catch (error) { results.push({ id: file.id, ok: false, error: error.message }); }
    }
    return { checked: catalog.files.filter(file => file.local_path).length, updated: results.filter(item => item.ok).length, failed: results.filter(item => !item.ok).length, results, catalog: catalogSnapshot() };
  } });
  register({ name: 'payload:list-remote', classification: 'read-only', handler: () => { ensureFtp(); return ftp.listRemote(settings.get('payload.remotePath', '/data/payloads/')); } });
  register({ name: 'payload:push', classification: 'mutating', validate: object, handler: async input => {
    ensureFtp();
    const filename = safeName(input.filename || path.basename(input.local_path || ''));
    const localPath = path.resolve(String(input.local_path || path.join(payloadRoot(), filename)));
    if (!localPath.startsWith(payloadRoot() + path.sep) || !fs.existsSync(localPath)) throw new Error('Payload staat niet in de geconfigureerde payloadmap.');
    const remotePath = remoteJoin(settings.get('payload.remotePath', '/data/payloads/'), filename);
    await ftp.uploadFile(localPath, remotePath, progress => broadcast('transfer:job-update', { label: filename, direction: 'upload', ...progress }));
    return { success: true, remotePath };
  } });
  register({ name: 'payload:delete-remote', classification: 'destructive', confirmation: 'VERWIJDER VAN PS5', validate: object, handler: async input => { ensureFtp(); await ftp.deleteRemote(remoteJoin(settings.get('payload.remotePath', '/data/payloads/'), input.filename)); return { success: true }; } });
  register({ name: 'payload:delete-local', classification: 'destructive', confirmation: 'VERWIJDER', validate: object, handler: input => {
    const localPath = path.resolve(String(input.local_path || ''));
    if (!localPath.startsWith(payloadRoot() + path.sep)) throw new Error('Bestand staat niet in de payloadmap.');
    fs.rmSync(localPath, { force: true });
    if (input.id != null) db.deletePayloadFile(Number(input.id));
    return { success: true };
  } });
  register({ name: 'payload:tcp-send', classification: 'sensitive', validate: object, handler: input => {
    const localPath = path.resolve(String(input.localPath || ''));
    if (!localPath.startsWith(payloadRoot() + path.sep) || !fs.existsSync(localPath)) throw new Error('Payload staat niet in de payloadmap.');
    const port = Number(input.port || 9021);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Ongeldige TCP-poort.');
    const buffer = fs.readFileSync(localPath);
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: ps5Host(), port, timeout: 10000 });
      socket.once('timeout', () => socket.destroy(new Error('TCP-verbinding met de PS5 is verlopen.')));
      socket.once('error', reject);
      socket.once('connect', () => socket.end(buffer, () => resolve({ ok: true, bytes: buffer.length })));
    });
  } });

  // itsPLK's manager already owns repository/autoload state on the console;
  // Chimera embeds it and exposes a small health/API bridge.
  register({ name: 'pldmgr:probe', classification: 'read-only', handler: () => payloadManager.probe() });
  register({ name: 'pldmgr:observability', classification: 'read-only', handler: () => payloadManager.observability() });
  register({ name: 'pldmgr:launch-preflight', classification: 'read-only', validate: object, handler: input => payloadManager.launchPreflight(input.path) });
  register({ name: 'pldmgr:embed-url', classification: 'read-only', handler: () => '/ps5-proxy/payload-manager/' });
  register({ name: 'pldmgr:request', classification: 'sensitive', validate: object, handler: input => {
    const allowed = /^(?:\/list_payloads|\/version|\/getip|\/get_config|\/autoload_status|\/repository_payloads|\/repository_refresh|\/sources_list|\/log)$/;
    const route = String(input.route || '');
    if (!allowed.test(route)) throw new Error('Deze Payload Manager-route is niet toegestaan.');
    return payloadManager.request(route);
  } });
  register({ name: 'pldmgr:launch', classification: 'destructive', confirmation: 'START PAYLOAD', validate: object, handler: async input => {
    const listing = await payloadManager.request('/list_payloads');
    const requested = String(input.path || '');
    const selected = (listing.payloads || []).find(item => item === requested);
    if (!selected) throw new Error('Payload staat niet in de PS5 Payload Manager-bibliotheek.');
    const preflight = await payloadManager.launchPreflight(selected);
    if (preflight.conflict && input.confirmConflict !== true) {
      const error = new Error(preflight.warning);
      error.code = 'PAYLOAD_ALREADY_ACTIVE';
      error.preflight = preflight;
      throw error;
    }
    return payloadManager.request(`/loadpayload:${encodeURI(selected)}`);
  } });
  register({ name: 'system:service-matrix', classification: 'read-only', handler: async () => {
    const definitions = [
      { id: 'ftp', name: 'Primaire FTP Server', port: Number(settings.get('ftp.port', 1337)) || 1337, section: 'Backups & media', hint: 'Start etaHEN FTP of kies een andere geconfigureerde FTP-poort.' },
      { id: 'ftp-payload', name: 'FTP Payload', port: 2121, section: 'Backups & media', hint: 'Start ftpsrv wanneer je de losse FTP-payload wilt gebruiken.' },
      { id: 'elf-loader', name: 'ELF Loader', port: Number(settings.get('payload.senderPort', 9021)) || 9021, section: 'Payload Sender', hint: 'Start de bin/ELF-loader van je exploit host.' },
      { id: 'payload-manager', name: 'Payload Manager', port: Number(settings.get('payloadManager.port', 8084)) || 8084, section: 'Payload Manager', hint: 'Start itsPLK PS5 Payload Manager op de console.' },
      { id: 'save-manager', name: 'Local Save Manager', port: Number(settings.get('savemgr.port', 8082)) || 8082, section: 'Saves', hint: 'Start de Local Save Manager-payload.' },
      { id: 'elf-arsenal', name: 'ELF Arsenal', port: Number(settings.get('elfArsenal.port', 6969)) || 6969, section: 'ELF Arsenal', hint: 'Start de ELF Arsenal-serverpayload.' },
      { id: 'websrv', name: 'websrv', port: 8080, section: 'Homebrew Hub', hint: 'Installeer en start websrv via Payload Manager.' },
      { id: 'dpi', name: 'etaHEN DPI', port: 9090, section: 'Packages', hint: 'Schakel DPI in via etaHEN Toolbox/config.' },
      { id: 'dpi-v2', name: 'etaHEN DPI V2', port: 12800, section: 'Packages', hint: 'Schakel DPI V2 in via etaHEN Toolbox/config.' },
      { id: 'etahen-klog', name: 'etaHEN klog', port: 9081, section: 'Consolelog', hint: 'Schakel Klog in via het etaHEN-profiel.' },
      { id: 'klogsrv', name: 'Kernel Log Server', port: 3232, section: 'Consolelog', hint: 'Start klogsrv vanuit Payload Manager.' },
      { id: 'system-state', name: 'System State Manager', port: 9112, section: 'Systeembeheer', hint: 'Start of implementeer de System State Manager-payload.' },
    ];
    const checks = await Promise.all(definitions.map(async service => ({ ...service, ...(await probePs5Port(service.port)) })));
    return { host: ps5Host(), checkedAt: Date.now(), online: checks.filter(service => service.online).length, total: checks.length, services: checks };
  } });

  register({ name: 'ea:start', classification: 'sensitive', handler: async () => {
    const listing = await payloadManager.request('/list_payloads');
    const arsenal = (listing.payloads || []).find(item => /\/elf-arsenal[^/]*\.elf$/i.test(item));
    if (!arsenal) throw new Error('ELF Arsenal staat niet in de Payload Manager-bibliotheek.');
    await payloadManager.request(`/loadpayload:${encodeURI(arsenal)}`);
    const port = Number(settings.get('elfArsenal.port', 6969)) || 6969;
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      try {
        const response = await nodeFetch(`http://${ps5Host()}:${port}/version`, { timeout: 1500 });
        if (response.ok) return { ok: true, path: arsenal, version: await response.json() };
      } catch (_) {}
    }
    throw new Error(`ELF Arsenal is gestart, maar poort ${port} werd niet tijdig bereikbaar.`);
  } });
  register({ name: 'garlic:start', classification: 'sensitive', handler: async () => {
    throw Object.assign(new Error('GarlicSaves Worker is uitgeschakeld totdat upstream unieke enrollment en aantoonbaar versleuteld transport ondersteunt.'), { code: 'GARLIC_SECURE_ENROLLMENT_REQUIRED' });
  } });

  function requestSystemState(command, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let received = '';
      const socket = net.createConnection({ host: ps5Host(), port: 9112 });
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (error) reject(error); else resolve(result);
      };
      const timer = setTimeout(() => finish(new Error('SystemStateManager reageert niet op poort 9112.')), timeoutMs);
      socket.setEncoding('utf8');
      socket.once('error', error => finish(error));
      socket.on('data', chunk => {
        received += chunk;
        if (received.includes('\n')) finish(null, parseSystemStateResponse(received));
      });
      socket.once('end', () => finish(null, parseSystemStateResponse(received)));
      socket.once('connect', () => socket.write(`${command}\n`));
    });
  }
  register({ name: 'system-state:status', classification: 'read-only', handler: async () => {
    try {
      const result = await requestSystemState('STATUS');
      return { connected: result.ok, ...result };
    } catch (error) { return { connected: false, error: error.message }; }
  } });
  register({ name: 'system-state:deploy', classification: 'sensitive', handler: async () => {
    const localPath = path.join(appRoot, 'build', 'garlic', 'SystemStateManager.elf');
    if (!fs.existsSync(localPath)) throw new Error('SystemStateManager.elf ontbreekt in de build.');
    const buffer = fs.readFileSync(localPath);
    await new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: ps5Host(), port: 9021, timeout: 10000 });
      socket.once('timeout', () => socket.destroy(new Error('ELF-loader reageert niet op poort 9021.')));
      socket.once('error', reject);
      socket.once('connect', () => socket.end(buffer, resolve));
    });
    return { ok: true, bytes: buffer.length, message: 'Payload verstuurd. Wacht even tot poort 9112 luistert.' };
  } });
  register({ name: 'system-state:command', classification: 'destructive', confirmation: input => `CONFIRM ${normalizeSystemStateCommand(input?.action)}`, validate: object, handler: async input => {
    const command = normalizeSystemStateCommand(input.action);
    if (input.confirmation !== `CONFIRM ${command}`) throw new Error(`Typ CONFIRM ${command} om deze actie te bevestigen.`);
    const result = await requestSystemState(command);
    if (!result.ok) throw new Error(result.response);
    return result;
  } });

  register({ name: 'xavatar:convert-rgba', classification: 'mutating', maxBodyBytes: 24 * 1024 * 1024, validate: object, handler: async input => {
    const width = Number(input.width);
    const height = Number(input.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 2048 || height > 2048) throw new Error('Ongeldige avatarafmetingen.');
    const rgba = asBuffer(input.rgba);
    if (rgba.length !== width * height * 4) throw new Error('RGBA-buffer heeft niet de verwachte grootte.');
    const filename = safeName(String(input.filename || 'avatar').replace(/\.xavatar$/i, ''));
    const result = await xavatar.convertFromRGBA(rgba, width, height, { filename });
    return { ok: true, buffer: result.buffer, filename: result.filename };
  } });
  register({ name: 'xavatar:save-file', classification: 'mutating', maxBodyBytes: 24 * 1024 * 1024, validate: object, handler: input => ({ ...downloadCache(asBuffer(input.buffer), safeName(input.filename || 'avatar.xavatar')), saved: true }) });
  register({ name: 'xavatar:upload-to-ps5', classification: 'mutating', maxBodyBytes: 24 * 1024 * 1024, validate: object, handler: async input => {
    ensureFtp();
    const filename = safeName(input.filename || 'avatar.xavatar');
    if (!/\.xavatar$/i.test(filename)) throw new Error('Alleen .xavatar-bestanden kunnen naar de PS5.');
    const tmp = path.join(paths.tmp, `${Date.now()}-${filename}`);
    fs.writeFileSync(tmp, asBuffer(input.buffer));
    try {
      const remotePath = `/data/AVATARS/${filename}`;
      await ftp.uploadFile(tmp, remotePath, progress => broadcast('transfer:job-update', { label: filename, direction: 'upload', ...progress }));
      return { ok: true, remotePath };
    } finally { fs.rmSync(tmp, { force: true }); }
  } });
  register({ name: 'xavatar:extract-png', classification: 'read-only', maxBodyBytes: 24 * 1024 * 1024, validate: object, handler: async input => {
    const zip = await JSZip.loadAsync(asBuffer(input.buffer));
    const image = zip.file('avatar.png') || zip.file('picture.png');
    if (!image) throw new Error('Dit .xavatar-bestand bevat geen avatar.png.');
    return image.async('nodebuffer');
  } });

  // Autoloader basics and portable snapshots used from Manage Jailbreak.
  const snapshotRoot = path.join(paths.backups, 'autoloader-snapshots');
  fs.mkdirSync(snapshotRoot, { recursive: true });
  const startPinnedPayload = artifact => new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: ps5Host(), port: 9021, timeout: 10_000 });
    socket.once('timeout', () => socket.destroy(new Error('De PS5 ELF-loader reageert niet op poort 9021.')));
    socket.once('error', reject);
    socket.once('connect', () => {
      const bytes = fs.readFileSync(artifact.localPath);
      socket.end(bytes, () => resolve({ bytes: bytes.length, loaderPort: 9021 }));
    });
  });
  const payloadManagerAutoloadRepair = createPayloadManagerAutoloadRepairService({
    ftp,
    catalogProvider: catalogSnapshot,
    payloadRoot: payloadRoot(),
    recoveryRoot: path.join(paths.backups, 'payload-manager-autoload-repairs'),
    temporaryRoot: paths.tmp,
    managerProbe: () => payloadManager.probe(),
    etaHenStarter: startPinnedPayload,
    managerStarter: startPinnedPayload,
  });
  async function readAutoloader() {
    ensureFtp();
    const tmp = path.join(paths.tmp, `autoload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
    try { await ftp.downloadFile(AUTOLOADER_FILE, tmp); return fs.readFileSync(tmp, 'utf8'); }
    catch (_) { return null; }
    finally { fs.rmSync(tmp, { force: true }); }
  }
  async function writeAutoloader(content) {
    ensureFtp();
    const normalized = String(content || '').replace(/\r\n/g, '\n');
    if (Buffer.byteLength(normalized) > 256 * 1024) throw new Error('autoload.txt is te groot.');
    const tmp = path.join(paths.tmp, `autoload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
    fs.writeFileSync(tmp, normalized, 'utf8');
    try { await ftp.uploadFile(tmp, AUTOLOADER_FILE); return { success: true }; }
    finally { fs.rmSync(tmp, { force: true }); }
  }
  const snapshotPath = id => {
    const value = String(id || '');
    if (!/^\d{13}-[a-z0-9]{6}$/.test(value)) throw new Error('Ongeldige snapshot-ID.');
    return path.join(snapshotRoot, value);
  };
  const readSnapshotMeta = id => {
    const metaPath = path.join(snapshotPath(id), 'meta.json');
    if (!fs.existsSync(metaPath)) throw new Error('Snapshot bestaat niet.');
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  };
  register({ name: 'autoloader:list', classification: 'read-only', handler: () => { ensureFtp(); return ftp.listDir(AUTOLOADER_DIR); } });
  register({ name: 'autoloader:read', classification: 'read-only', handler: readAutoloader });
  register({ name: 'autoloader:save', classification: 'mutating', validate: object, handler: input => writeAutoloader(input.content) });
  register({ name: 'autoloader:save-local', classification: 'mutating', validate: object, handler: async input => {
    ensureFtp();
    const filename = safeName(input.filename);
    if (!PAYLOAD_EXT.test(filename)) throw new Error('Ongeldig payloadtype.');
    const localPath = path.join(payloadRoot(), filename);
    await ftp.downloadFile(`${AUTOLOADER_DIR}/${filename}`, localPath);
    return { success: true, localPath };
  } });
  register({
    name: 'payload-manager:autoload-repair-plan',
    classification: 'sensitive',
    handler: () => payloadManagerAutoloadRepair.plan(),
  });
  register({
    name: 'payload-manager:autoload-repair-apply',
    classification: 'destructive',
    confirmation: PINNED_MANAGER.confirmation,
    validate: object,
    handler: input => payloadManagerAutoloadRepair.apply(input),
  });
  register({
    name: 'payload-manager:autoload-repair-rollback-plan',
    classification: 'sensitive',
    handler: () => payloadManagerAutoloadRepair.rollbackPlan(),
  });
  register({
    name: 'payload-manager:autoload-repair-rollback',
    classification: 'destructive',
    confirmation: PINNED_MANAGER.rollbackConfirmation,
    validate: object,
    handler: input => payloadManagerAutoloadRepair.rollback(input),
  });
  register({ name: 'etahen:autoload-persistence-plan', classification: 'sensitive', handler: () => payloadManagerAutoloadRepair.etaHenPlan() });
  register({ name: 'etahen:autoload-persistence-apply', classification: 'destructive', confirmation: PINNED_ETAHEN.confirmation, validate: object, handler: input => payloadManagerAutoloadRepair.etaHenApply(input) });
  register({ name: 'etahen:direct-start', classification: 'destructive', confirmation: PINNED_ETAHEN.startConfirmation, validate: object, handler: () => payloadManagerAutoloadRepair.etaHenDirectStart() });
  register({ name: 'payload-manager:verified-start', classification: 'destructive', confirmation: PINNED_MANAGER.startConfirmation, validate: object, handler: () => payloadManagerAutoloadRepair.managerDirectStart() });
  register({ name: 'etahen:autoload-persistence-rollback-plan', classification: 'sensitive', handler: () => payloadManagerAutoloadRepair.etaHenRollbackPlan() });
  register({ name: 'etahen:autoload-persistence-rollback', classification: 'destructive', confirmation: PINNED_ETAHEN.rollbackConfirmation, validate: object, handler: input => payloadManagerAutoloadRepair.etaHenRollback(input) });
  register({ name: 'snapshot:autoloader:list', classification: 'read-only', handler: () => {
    if (!fs.existsSync(snapshotRoot)) return [];
    return fs.readdirSync(snapshotRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^\d{13}-[a-z0-9]{6}$/.test(entry.name))
      .map(entry => { try { return readSnapshotMeta(entry.name); } catch (_) { return null; } })
      .filter(Boolean).sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  } });
  register({ name: 'snapshot:autoloader:take', classification: 'mutating', validate: input => object(input), handler: async input => {
    ensureFtp();
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const dir = snapshotPath(id);
    fs.mkdirSync(dir, { recursive: true });
    const entries = await ftp.listDir(AUTOLOADER_DIR);
    const files = entries.filter(entry => !entry.isDir && PAYLOAD_EXT.test(entry.name)).map(entry => ({ name: safeName(entry.name), size: Number(entry.size) || 0 }));
    try {
      for (const [index, file] of files.entries()) {
        await ftp.downloadFile(`${AUTOLOADER_DIR}/${file.name}`, path.join(dir, file.name));
        broadcast('snapshot:progress', { phase: 'download', done: index + 1, total: files.length, current: file.name });
      }
      const autoload = await readAutoloader();
      if (autoload !== null) fs.writeFileSync(path.join(dir, 'autoload.txt'), autoload, 'utf8');
      const meta = { id, label: String(input.label || 'Snapshot').trim().slice(0, 120) || 'Snapshot', createdAt: Date.now(), files, hasAutoload: autoload !== null };
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
      return { ok: true, meta };
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  } });
  register({ name: 'snapshot:autoloader:restore', classification: 'destructive', confirmation: 'RESTORE AUTOLOADER', validate: object, handler: async input => {
    ensureFtp();
    const meta = readSnapshotMeta(input.id);
    const dir = snapshotPath(meta.id);
    const errors = [];
    let fileCount = 0;
    for (const [index, file] of (meta.files || []).entries()) {
      try {
        const name = safeName(file.name);
        const local = path.join(dir, name);
        if (!fs.existsSync(local)) throw new Error('lokaal bestand ontbreekt');
        await ftp.uploadFile(local, `${AUTOLOADER_DIR}/${name}`);
        fileCount += 1;
        broadcast('snapshot:progress', { phase: 'upload', done: index + 1, total: meta.files.length, current: name });
      } catch (error) { errors.push({ name: file.name, error: error.message }); }
    }
    if (meta.hasAutoload && fs.existsSync(path.join(dir, 'autoload.txt'))) await writeAutoloader(fs.readFileSync(path.join(dir, 'autoload.txt'), 'utf8'));
    return { ok: errors.length === 0, fileCount, errors };
  } });
  register({ name: 'snapshot:autoloader:delete', classification: 'destructive', confirmation: 'VERWIJDER', validate: object, handler: input => {
    fs.rmSync(snapshotPath(input.id), { recursive: true, force: true });
    return { ok: true };
  } });
  register({ name: 'snapshot:autoloader:export', classification: 'read-only', validate: object, handler: async input => {
    const meta = readSnapshotMeta(input.id);
    const dir = snapshotPath(meta.id);
    const zip = new JSZip();
    zip.file('meta.json', JSON.stringify(meta, null, 2));
    if (meta.hasAutoload && fs.existsSync(path.join(dir, 'autoload.txt'))) zip.file('autoload.txt', fs.readFileSync(path.join(dir, 'autoload.txt')));
    for (const file of meta.files || []) {
      const name = safeName(file.name);
      if (fs.existsSync(path.join(dir, name))) zip.file(name, fs.readFileSync(path.join(dir, name)));
    }
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    return downloadCache(buffer, `chimera-${meta.id}.porksnap`);
  } });
  register({ name: 'snapshot:autoloader:import', classification: 'mutating', maxBodyBytes: 64 * 1024 * 1024, validate: object, handler: async input => {
    const zip = await JSZip.loadAsync(asBuffer(input.data));
    const rawMeta = zip.file('meta.json') ? JSON.parse(await zip.file('meta.json').async('string')) : {};
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const dir = snapshotPath(id);
    fs.mkdirSync(dir, { recursive: true });
    try {
      const files = [];
      for (const entry of Object.values(zip.files)) {
        if (entry.dir || !PAYLOAD_EXT.test(entry.name) || entry.name !== path.basename(entry.name)) continue;
        const name = safeName(entry.name);
        const data = await entry.async('nodebuffer');
        fs.writeFileSync(path.join(dir, name), data);
        files.push({ name, size: data.length });
      }
      const autoloadEntry = zip.file('autoload.txt');
      if (autoloadEntry) fs.writeFileSync(path.join(dir, 'autoload.txt'), await autoloadEntry.async('nodebuffer'));
      const meta = { id, label: String(input.label || rawMeta.label || path.basename(String(input.filename || 'Imported snapshot'), path.extname(String(input.filename || '')))).trim().slice(0, 120) || 'Imported snapshot', createdAt: Date.now(), files, hasAutoload: Boolean(autoloadEntry) };
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
      return { ok: true, meta };
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  } });

  // Cheats database and FTP installation.
  register({ name: 'cheats:fetch-index', classification: 'read-only', handler: () => cheats.fetchIndex() });
  register({ name: 'cheats:cancel', classification: 'mutating', handler: () => { cheatAbort = true; return { ok: true }; } });
  register({ name: 'cheats:assign', classification: 'mutating', validate: object, handler: input => {
    const cusaId = String(input.cusaId || '').toUpperCase();
    if (!/^[A-Z]{4}\d{5}$/.test(cusaId)) throw new Error('Een geldige game-ID is vereist.');
    db.assignCheatCusaId(safeName(input.filename), cusaId);
    return { success: true };
  } });
  const syncLegacyCheats = async () => {
    cheatAbort = false;
    const entries = await cheats.fetchIndex();
    const freshnessMs = 24 * 60 * 60 * 1000;
    const cached = new Map(db.listCachedCheatEntries().map(row => {
      const parsed = Date.parse(`${String(row.cached_at || '').replace(' ', 'T')}Z`);
      return [row.filename, Number.isFinite(parsed) ? parsed : 0];
    }));
    const fresh = entries.filter(entry => Date.now() - (cached.get(entry.filename) || 0) < freshnessMs);
    const freshNames = new Set(fresh.map(entry => entry.filename));
    const todo = entries.filter(entry => !freshNames.has(entry.filename));
    let done = fresh.length, saved = 0, failed = 0;
    const started = Date.now();
    broadcast('cheats:dl:start', { total: entries.length, alreadyCached: fresh.length, refreshing: todo.length });
    let cursor = 0;
    const worker = async () => {
      while (!cheatAbort) {
        const index = cursor++;
        if (index >= todo.length) return;
        const entry = todo[index];
        try {
          const data = await cheats.fetchCheatFile(entry.filename);
          db.upsertCheatFile(entry.filename, entry.cusaId, entry.version, entry.title, JSON.stringify(data));
          saved += 1;
        } catch (error) {
          failed += 1;
          logger.warn('[Cheats] Download mislukt', { filename: entry.filename, error: error.message });
        }
        done += 1;
        const rate = (saved + failed) / Math.max((Date.now() - started) / 1000, 0.1);
        broadcast('cheats:dl:progress', { done, total: entries.length, saved, failed, current: entry.title, pct: Math.round(done / Math.max(1, entries.length) * 100), etaSec: rate ? Math.round((todo.length - saved - failed) / rate) : null });
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, todo.length) }, worker));
    const cancelled = cheatAbort;
    cheatAbort = false;
    const deleted = cancelled ? 0 : db.deleteCheatFilesNotIn(entries.map(entry => entry.filename));
    const result = { saved, failed, deleted, skippedFresh: fresh.length, total: entries.length, cancelled };
    broadcast('cheats:dl:done', result);
    return result;
  };
  register({ name: 'cheats:download-all', classification: 'mutating', handler: syncLegacyCheats });
  register({ name: 'cheats:ftp-install', classification: 'mutating', validate: object, handler: async input => {
    ensureFtp();
    const files = db.getAllCheatFilesWithData();
    if (!files.length) throw new Error('Download eerst de cheatdatabase.');
    const tmp = fs.mkdtempSync(path.join(paths.tmp, 'cheats-'));
    const requestedRemotePath = String(input.remotePath || settings.get('cheats.remotePath', '/data/etaHEN/cheats')).trim().replace(/\\/g, '/');
    if (!requestedRemotePath.startsWith('/') || requestedRemotePath.includes('\0') || requestedRemotePath.split('/').includes('..')) throw new Error('Geef een geldig absoluut PS5-pad voor cheats op.');
    const remotePath = path.posix.normalize(requestedRemotePath).replace(/\/+$/, '');
    broadcast('cheats:ftp:start', { total: files.length, phase: 'write' });
    try {
      files.forEach((file, index) => {
        fs.writeFileSync(path.join(tmp, safeName(file.filename)), file.data, 'utf8');
        if (index % 100 === 0 || index === files.length - 1) broadcast('cheats:ftp:progress', { phase: 'write', done: index + 1, total: files.length, pct: Math.round((index + 1) / files.length * 50), current: file.filename });
      });
      await ftp.uploadDirectory(tmp, remotePath, progress => broadcast('cheats:ftp:progress', { phase: 'upload', done: progress.filesDone || 0, total: progress.filesTotal || files.length, pct: 50 + Math.round(((progress.filesDone || 0) / Math.max(1, progress.filesTotal || files.length)) * 50), current: progress.name || '' }));
      broadcast('cheats:ftp:done', { success: true, count: files.length });
      return { success: true, count: files.length };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  } });

  // Garlic Local Save Manager proxy. Binary responses are cached behind the
  // authenticated Chimera endpoint and downloaded by the browser shim.
  const saveBase = () => `http://${ps5Host()}:${Number(settings.get('savemgr.port', settings.get('savemgrPort', 8082))) || 8082}`;
  const savePath = value => {
    const route = String(value || '');
    if (!route.startsWith('/api/') || route.includes('..') || route.startsWith('//')) throw new Error('Ongeldige Save Manager-route.');
    return route;
  };
  async function saveFetch(route, options = {}) {
    const response = await nodeFetch(saveBase() + savePath(route), { timeout: 60000, ...options });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Save Manager HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
    }
    return response;
  }
  register({ name: 'savemgr:start', classification: 'sensitive', handler: async () => {
    const listing = await payloadManager.request('/list_payloads');
    const garlic = (listing.payloads || []).find(item => /\/garlic-savemgr[^/]*\.elf$/i.test(item));
    if (!garlic) throw new Error('Garlic Save Manager staat niet in de Payload Manager-bibliotheek.');
    await payloadManager.request(`/loadpayload:${encodeURI(garlic)}`);
    for (let attempt = 0; attempt < 15; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      try { const response = await nodeFetch(`${saveBase()}/api/saves`, { timeout: 1500 }); if (response.ok) return { ok: true, path: garlic }; } catch (_) {}
    }
    throw new Error('Garlic is gestart, maar poort 8082 werd niet tijdig bereikbaar.');
  } });
  register({ name: 'savemgr:request', classification: 'sensitive', validate: object, handler: async input => (await saveFetch(input.path)).json() });
  register({ name: 'savemgr:upload', classification: 'mutating', maxBodyBytes: 64 * 1024 * 1024, validate: object, handler: async input => (await saveFetch(input.path, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: asBuffer(input.data) })).json() });
  register({ name: 'savemgr:download', classification: 'read-only', validate: object, handler: async input => downloadCache(await (await saveFetch(input.path)).buffer(), input.filename || 'save.zip') });
  register({ name: 'savemgr:decrypt', classification: 'sensitive', maxBodyBytes: 64 * 1024 * 1024, validate: object, handler: async input => downloadCache(await (await saveFetch('/api/decrypt_upload', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: asBuffer(input.data) })).buffer(), input.filename || 'decrypted-save.zip') });
  register({ name: 'savemgr:resign', classification: 'sensitive', maxBodyBytes: 64 * 1024 * 1024, validate: object, handler: async input => {
    const name = safeName(input.filename || 'resigned-save.zip');
    const first = await saveFetch(`/api/resign?aid=${encodeURIComponent(String(input.aid || ''))}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: asBuffer(input.data) });
    const status = await first.json();
    if (status.error) throw new Error(status.error);
    const result = await saveFetch(`/api/resign_download?name=${encodeURIComponent(name)}`);
    return downloadCache(await result.buffer(), name);
  } });
  register({ name: 'savemgr:icon', classification: 'read-only', handler: async () => {
    try { const response = await saveFetch(`/api/icon?t=${Date.now()}`); const buffer = await response.buffer(); return `data:${response.headers.get('content-type') || 'image/png'};base64,${buffer.toString('base64')}`; }
    catch (_) { return null; }
  } });
  register({ name: 'savemgr:create-pfs', classification: 'mutating', validate: object, handler: async input => (await saveFetch(`/api/create_pfs?size=${encodeURIComponent(String(input.size || ''))}`)).json() });
  register({ name: 'savemgr:download-new', classification: 'read-only', validate: object, handler: async input => {
    const name = safeName(input.name || 'new-save.zip');
    const route = `/api/download_new?name=${encodeURIComponent(name)}${input.aid ? `&aid=${encodeURIComponent(String(input.aid))}` : ''}`;
    return downloadCache(await (await saveFetch(route)).buffer(), name);
  } });
  register({ name: 'savemgr:dump-usb', classification: 'mutating', validate: object, handler: async input => {
    const response = await saveFetch(`/api/dump_usb?idx=${encodeURIComponent(String(input.idx || 0))}`);
    const text = await response.text();
    let last = { ok: true };
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const value = JSON.parse(line);
      if (value.error) throw new Error(value.error);
      if (value.progress !== undefined) broadcast('savemgr:usb-progress', value);
      if (value.ok) last = value;
    }
    return last;
  } });
  register({
    name: 'savemgr:push-payload',
    classification: 'destructive',
    confirmation: 'INSTALLEER GARLIC AUTOLOAD',
    validate: object,
    handler: async () => {
    ensureFtp();
    const localPath = path.join(appRoot, 'build', 'garlic', 'garlic-savemgr.elf');
    if (!fs.existsSync(localPath)) throw new Error('garlic-savemgr.elf ontbreekt in de build.');
    await ftp.uploadFile(localPath, `${AUTOLOADER_DIR}/garlic-savemgr.elf`);
    const tmp = path.join(paths.tmp, `autoload-save-${Date.now()}.txt`);
    let content = '';
    try { await ftp.downloadFile(AUTOLOADER_FILE, tmp); content = fs.readFileSync(tmp, 'utf8'); } catch (_) {}
    const lines = content.split('\n').map(line => line.trim()).filter(Boolean);
    const appended = !lines.includes('garlic-savemgr.elf');
    if (appended) { lines.push('garlic-savemgr.elf'); fs.writeFileSync(tmp, `${lines.join('\n')}\n`); await ftp.uploadFile(tmp, AUTOLOADER_FILE); }
    fs.rmSync(tmp, { force: true });
    return { ok: true, appended };
    }
  });

  // Screenshots and clips over FTP, cached under /pork-cache for browser use.
  const mediaCache = path.join(paths.cache, 'media');
  const mediaCatalogFile = path.join(mediaCache, 'catalog.json');
  const clipThumbCache = path.join(mediaCache, 'clip-thumbs');
  const mediaCacheManager = createMediaCacheService({ root: mediaCache, indexPath: path.join(paths.cache, 'media-cache-index.json') });
  fs.mkdirSync(mediaCache, { recursive: true });
  fs.mkdirSync(clipThumbCache, { recursive: true });
  const mediaLocalRoot = () => { const value = path.resolve(String(settings.get('mediaLocalPath', '/media') || '/media')); fs.mkdirSync(value, { recursive: true }); return value; };
  const mediaSafe = remotePath => `${Buffer.from(String(remotePath)).toString('base64url')}${path.extname(String(remotePath)).toLowerCase()}`;
  const clipThumbName = remotePath => `${Buffer.from(String(remotePath)).toString('base64url')}.jpg`;
  const ffmpegPath = () => process.env.FFMPEG_PATH || (fs.existsSync('/usr/bin/ffmpeg') ? '/usr/bin/ffmpeg' : require('ffmpeg-static')) || 'ffmpeg';
  function extractVideoFrame(inputPath, outputPath) {
    return new Promise((resolve, reject) => {
      let stderr = '';
      const child = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '1', '-i', inputPath, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', outputPath], { stdio: ['ignore', 'ignore', 'pipe'] });
      const timer = setTimeout(() => child.kill('SIGKILL'), 45000);
      child.stderr.on('data', chunk => { if (stderr.length < 4000) stderr += chunk.toString(); });
      child.once('error', error => { clearTimeout(timer); reject(new Error(`ffmpeg kon niet starten: ${error.message}`)); });
      child.once('close', code => {
        clearTimeout(timer);
        if (code === 0 && fs.existsSync(outputPath) && fs.statSync(outputPath).size) resolve(outputPath);
        else reject(new Error(`Videoframe kon niet worden gemaakt${stderr.trim() ? `: ${stderr.trim().slice(-500)}` : '.'}`));
      });
    });
  }
  async function cachedMedia(remotePath, { partial = false } = {}) {
    ensureFtp();
    if (!String(remotePath).startsWith('/user/av_contents/')) throw new Error('Ongeldig PS5-mediapad.');
    const name = `${partial ? 'preview-' : ''}${mediaSafe(remotePath)}`;
    const cached = await mediaCacheManager.ensureCached({
      key: `${partial ? 'preview' : 'full'}:${remotePath}`,
      relativePath: name,
      kind: 'cached',
      origin: { type: 'remote', provider: 'ps5-ftp', locator: remotePath },
      fetchTo: temporary => partial ? ftp.downloadPartialFile(remotePath, temporary, 12 * 1024 * 1024) : ftp.downloadFile(remotePath, temporary),
    });
    return { name: `media/${name}`, local: cached.localPath };
  }
  let mediaScanGeneration = 0;
  const emptyMediaCatalog = () => ({ schema: 2, scannedAt: null, lastFullScanAt: null, items: [], directories: {}, stats: { total: 0, screenshots: 0, clips: 0, bytes: 0 }, delta: { added: 0, removed: 0, changed: 0 } });
  const readMediaCatalog = () => {
    try {
      const value = JSON.parse(fs.readFileSync(mediaCatalogFile, 'utf8'));
      return value?.schema === 2 && Array.isArray(value.items) && value.directories && typeof value.directories === 'object' ? value : emptyMediaCatalog();
    } catch (_) { return emptyMediaCatalog(); }
  };
  const writeMediaCatalog = value => {
    const temporary = `${mediaCatalogFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o640 });
    fs.renameSync(temporary, mediaCatalogFile);
  };
  const entryMarker = entry => entry?.modifiedAt instanceof Date && Number.isFinite(entry.modifiedAt.getTime())
    ? `${entry.modifiedAt.getTime()}:${Number(entry.size || 0)}` : '';
  const directoryFingerprint = entries => crypto.createHash('sha256').update(entries.map(entry => `${entry.isDir ? 'd' : 'f'}:${entry.name}:${entry.size || 0}:${entryMarker(entry)}`).sort().join('\n')).digest('hex').slice(0, 24);
  const catalogPacket = (catalog, extra = {}, pageInput = {}) => {
    const cacheStatus = mediaCacheManager.status();
    const cacheByOrigin = new Map(cacheStatus.entries.map(entry => [entry.origin.locator, entry]));
    const sourceItems = Array.isArray(catalog.items) ? catalog.items : [];
    const limit = Math.max(1, Math.min(500, Number(pageInput.limit) || 200));
    const offset = Math.max(0, Math.min(1_000_000, Number(pageInput.offset) || 0));
    const pageItems = sourceItems.slice(offset, offset + limit);
    return ({
    ...catalog,
    items: pageItems.map(item => ({
      ...item,
      provenance: item.provenance || { type: 'remote', provider: 'ps5-ftp', locator: item.remotePath, observedAt: catalog.scannedAt || null },
      cache: cacheByOrigin.get(item.remotePath) || null,
    })),
    directories: undefined,
    total: sourceItems.length, limit, offset, hasMore: offset + pageItems.length < sourceItems.length,
    stale: !catalog.scannedAt || Date.now() - catalog.scannedAt > Math.max(1, Math.min(120, Number(settings.get('media.catalogTtlMinutes', 10)) || 10)) * 60_000,
    cacheMetrics: cacheStatus.metrics,
    ...extra,
    });
  };
  async function scanMediaDir(basePath, type, extensions, items, { previous, directories, fullScan, generation, counters }) {
    const previousItems = previous.items || [];
    async function walk(dir, depth, marker = '') {
      if (generation !== mediaScanGeneration) throw Object.assign(new Error('Mediascan geannuleerd.'), { code: 'MEDIA_SCAN_CANCELLED' });
      if (depth > 6) return;
      if (!fullScan && depth > 0 && marker && previous.directories?.[dir]?.marker === marker) {
        const prefix = `${dir.replace(/\/$/, '')}/`;
        const reused = previousItems.filter(item => String(item.remotePath || '').startsWith(prefix));
        items.push(...reused);
        for (const [cachedPath, metadata] of Object.entries(previous.directories || {})) if (cachedPath === dir || cachedPath.startsWith(prefix)) directories[cachedPath] = metadata;
        counters.reusedDirectories += 1;
        broadcast('media:scan:progress', { type, found: items.length, phase: 'incremental', reusedDirectories: counters.reusedDirectories, scannedDirectories: counters.scannedDirectories });
        return;
      }
      let entries;
      try { entries = await ftp.listDir(dir); } catch (error) {
        const prefix = `${dir.replace(/\/$/, '')}/`;
        const reused = previousItems.filter(item => String(item.remotePath || '').startsWith(prefix));
        items.push(...reused);
        for (const [cachedPath, metadata] of Object.entries(previous.directories || {})) if (cachedPath === dir || cachedPath.startsWith(prefix)) directories[cachedPath] = metadata;
        counters.errors.push({ path: dir, error: String(error.message || error).slice(0, 300), preservedItems: reused.length });
        broadcast('media:scan:progress', { type, found: items.length, phase: 'preserved-after-error', error: String(error.message || error).slice(0, 300), scannedDirectories: counters.scannedDirectories });
        return;
      }
      counters.scannedDirectories += 1;
      directories[dir] = { marker: marker || `listing:${directoryFingerprint(entries)}`, fingerprint: directoryFingerprint(entries) };
      for (const entry of entries) {
        if (generation !== mediaScanGeneration) throw Object.assign(new Error('Mediascan geannuleerd.'), { code: 'MEDIA_SCAN_CANCELLED' });
        const child = `${dir.replace(/\/$/, '')}/${entry.name}`;
        if (entry.isDir) await walk(child, depth + 1, entryMarker(entry));
        else if (extensions.includes(path.extname(entry.name).toLowerCase())) {
          const segments = dir.slice(basePath.length).split('/').filter(Boolean);
          const gameId = segments.find(segment => GAME_ID.test(segment)) || segments[1] || segments[0] || 'Unknown';
          const stamp = entry.name.match(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/);
          const capturedAt = stamp ? new Date(`${stamp[1]}-${stamp[2]}-${stamp[3]}T${stamp[4]}:${stamp[5]}:${stamp[6]}`).getTime() : (entry.modifiedAt instanceof Date ? entry.modifiedAt.getTime() : null);
          items.push({ type, game_id: gameId, filename: entry.name, size: entry.size, remotePath: child, capturedAt });
          broadcast('media:scan:progress', { game_id: gameId, type, found: items.length, phase: fullScan ? 'full' : 'incremental', reusedDirectories: counters.reusedDirectories, scannedDirectories: counters.scannedDirectories });
        }
      }
    }
    await walk(basePath, 0);
  }
  register({ name: 'media:catalog', classification: 'read-only', validate: input => input == null ? {} : object(input), handler: input => catalogPacket(readMediaCatalog(), { cached: true }, input || {}) });
  register({ name: 'media:cache:status', classification: 'read-only', handler: () => mediaCacheManager.status() });
  register({ name: 'media:cache:pin', classification: 'mutating', validate: object, handler: input => mediaCacheManager.setPinned(input.id, input.pinned !== false) });
  register({ name: 'media:cache:clear', classification: 'mutating', validate: object, handler: input => mediaCacheManager.clear(input) });
  register({ name: 'media:cache:retention', classification: 'mutating', validate: object, handler: input => mediaCacheManager.applyRetention(input) });
  register({ name: 'media:scan:cancel', classification: 'mutating', handler: () => { mediaScanGeneration += 1; return { ok: true }; } });
  register({ name: 'media:scan', classification: 'read-only', validate: input => input == null ? {} : object(input), handler: async input => {
    ensureFtp();
    const previous = readMediaCatalog();
    const ttlMs = Math.max(1, Math.min(120, Number(settings.get('media.catalogTtlMinutes', 10)) || 10)) * 60_000;
    if (input.force !== true && previous.scannedAt && Date.now() - previous.scannedAt < ttlMs) return catalogPacket(previous, { cached: true, scan: { mode: 'cache', durationMs: 0, scannedDirectories: 0, reusedDirectories: 0, errors: [] } });
    const generation = ++mediaScanGeneration;
    const fullIntervalMs = Math.max(1, Math.min(168, Number(settings.get('media.fullScanIntervalHours', 24)) || 24)) * 60 * 60_000;
    const fullScan = Boolean(input.force === true || !previous.lastFullScanAt || Date.now() - previous.lastFullScanAt >= fullIntervalMs);
    const startedAt = Date.now();
    const items = [];
    const directories = {};
    const counters = { scannedDirectories: 0, reusedDirectories: 0, errors: [] };
    await scanMediaDir('/user/av_contents/photo', 'screenshot', ['.jpg', '.jpeg', '.png'], items, { previous, directories, fullScan, generation, counters });
    await scanMediaDir('/user/av_contents/video', 'clip', ['.webm', '.mp4'], items, { previous, directories, fullScan, generation, counters });
    if (generation !== mediaScanGeneration) throw new Error('Mediascan geannuleerd.');
    const unique = [...new Map(items.map(item => [item.remotePath, item])).values()].sort((left, right) => String(left.remotePath).localeCompare(String(right.remotePath)));
    const oldByPath = new Map((previous.items || []).map(item => [item.remotePath, item]));
    const newByPath = new Map(unique.map(item => [item.remotePath, item]));
    const delta = {
      added: unique.filter(item => !oldByPath.has(item.remotePath)).length,
      removed: (previous.items || []).filter(item => !newByPath.has(item.remotePath)).length,
      changed: unique.filter(item => { const old = oldByPath.get(item.remotePath); return old && (Number(old.size) !== Number(item.size) || Number(old.capturedAt || 0) !== Number(item.capturedAt || 0)); }).length,
    };
    const catalog = {
      schema: 2, scannedAt: Date.now(), lastFullScanAt: fullScan ? Date.now() : previous.lastFullScanAt,
      items: unique, directories,
      stats: { total: unique.length, screenshots: unique.filter(item => item.type === 'screenshot').length, clips: unique.filter(item => item.type === 'clip').length, bytes: unique.reduce((total, item) => total + Number(item.size || 0), 0) },
      delta,
    };
    writeMediaCatalog(catalog);
    return catalogPacket(catalog, { cached: false, scan: { mode: fullScan ? 'full' : 'incremental', durationMs: Date.now() - startedAt, ...counters } });
  } });
  register({ name: 'media:fetch-thumb', classification: 'read-only', validate: object, handler: async input => {
    const cached = await cachedMedia(input.remotePath);
    return `/pork-cache/${encodeURI(cached.name)}`;
  } });
  register({ name: 'media:get-cache-path', classification: 'read-only', validate: object, handler: async input => (await cachedMedia(input.remotePath)).name });
  register({ name: 'media:fetch-video-preview', classification: 'read-only', validate: object, handler: async input => (await cachedMedia(input.remotePath, { partial: true })).name });
  register({ name: 'media:open', classification: 'read-only', validate: object, handler: async input => ({ url: `/pork-cache/${encodeURI((await cachedMedia(input.remotePath)).name)}` }) });
  register({ name: 'media:download', classification: 'mutating', validate: object, handler: async input => {
    ensureFtp();
    const game = String(input.game_id || 'Unknown').replace(/[^a-z0-9._-]/gi, '_');
    const filename = safeName(input.filename || path.basename(input.remotePath || 'media.bin'));
    const dir = path.join(mediaLocalRoot(), game);
    fs.mkdirSync(dir, { recursive: true });
    const localPath = path.join(dir, filename);
    await ftp.downloadFile(input.remotePath, localPath, progress => broadcast('media:download:progress', { remotePath: input.remotePath, ...progress }));
    return { success: true, localPath };
  } });
  register({ name: 'media:discord-send', classification: 'sensitive', validate: object, handler: async input => {
    const webhookUrl = secrets.get('discord.webhookUrl');
    if (!webhookUrl || !/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\//i.test(webhookUrl)) throw new Error('Configureer eerst een geldige Discord-webhook in Instellingen.');
    const cached = await cachedMedia(input.remotePath);
    const filename = safeName(input.filename || path.basename(input.remotePath || 'media.bin'));
    const stat = fs.statSync(cached.local);
    if (stat.size > 25 * 1024 * 1024) throw new Error('Dit mediabestand is groter dan de uploadlimiet van de webhook.');
    broadcast('media:discord:progress', { remotePath: input.remotePath, state: 'uploading', pct: 20 });
    const form = new FormData();
    form.append('payload_json', JSON.stringify({ content: `Chimera · ${String(input.game_id || 'PS5')} · ${filename}` }));
    form.append('files[0]', fs.createReadStream(cached.local), { filename, knownLength: stat.size });
    const response = await nodeFetch(`${webhookUrl}?wait=true`, { method: 'POST', body: form, headers: form.getHeaders(), timeout: 10 * 60 * 1000 });
    if (!response.ok) throw new Error(`Discord HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
    const result = await response.json().catch(() => ({}));
    broadcast('media:discord:progress', { remotePath: input.remotePath, state: 'done', pct: 100 });
    return { success: true, url: result.attachments?.[0]?.url || null };
  } });
  register({ name: 'media:clip-thumbs:load', classification: 'read-only', handler: () => {
    const result = {};
    for (const entry of fs.readdirSync(clipThumbCache, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[A-Za-z0-9_-]+\.jpg$/.test(entry.name)) continue;
      try {
        const remotePath = Buffer.from(entry.name.slice(0, -4), 'base64url').toString('utf8');
        if (remotePath.startsWith('/user/av_contents/')) result[remotePath] = `/pork-cache/media/clip-thumbs/${encodeURIComponent(entry.name)}`;
      } catch (_) {}
    }
    return result;
  } });
  register({ name: 'media:batch-clip-thumbs', classification: 'read-only', handler: async input => {
    const remotePaths = Array.isArray(input) ? [...new Set(input.map(String))] : [];
    if (!remotePaths.length) return { ok: true, done: 0, failed: 0 };
    if (remotePaths.length > 100) throw new Error('Maak maximaal 100 clip-thumbnails per batch.');
    let done = 0;
    let failed = 0;
    for (const remotePath of remotePaths) {
      let state = 'ok';
      try {
        if (!remotePath.startsWith('/user/av_contents/video/')) throw new Error('Ongeldig PS5-videopad.');
        const output = path.join(clipThumbCache, clipThumbName(remotePath));
        if (!fs.existsSync(output) || !fs.statSync(output).size) {
          broadcast('media:clip-thumb:progress', { remote: remotePath, state: 'downloading', done, total: remotePaths.length });
          const preview = await cachedMedia(remotePath, { partial: true });
          broadcast('media:clip-thumb:progress', { remote: remotePath, state: 'extracting', done, total: remotePaths.length });
          try { await extractVideoFrame(preview.local, output); }
          catch (previewError) {
            const full = path.join(mediaCache, mediaSafe(remotePath));
            if (!fs.existsSync(full) || !fs.statSync(full).size) throw previewError;
            await extractVideoFrame(full, output);
          }
        }
      } catch (error) {
        failed += 1;
        state = 'failed';
        logger.warn('[Media] Clip-thumbnail mislukt', { remotePath, error: error.message });
      }
      done += 1;
      broadcast('media:clip-thumb:progress', { remote: remotePath, state, done, total: remotePaths.length });
    }
    return { ok: failed === 0, done, failed };
  } });

  // General FTP file operations needed by avatar/media tools.
  register({ name: 'ftp:download-file', classification: 'read-only', validate: object, handler: async input => {
    ensureFtp(); const tmp = path.join(paths.tmp, `${Date.now()}-${safeName(path.basename(input.remotePath))}`);
    try { await ftp.downloadFile(input.remotePath, tmp); return fs.readFileSync(tmp); }
    finally { fs.rmSync(tmp, { force: true }); }
  } });
  register({ name: 'ftp:delete-file', classification: 'destructive', confirmation: 'VERWIJDER VAN PS5', validate: object, handler: async input => { ensureFtp(); await ftp.deleteRemote(input.remotePath); return { ok: true }; } });

  const y2jbCatalogRows = () => {
    const root = payloadRoot();
    const prefix = `${root}${path.sep}`;
    const files = typeof db.getPayloadCatalog === 'function' ? db.getPayloadCatalog().files || [] : [];
    return files.filter(file => {
      if (!file.local_path || !/\.(?:elf|bin|js|jar)$/i.test(String(file.asset_name || ''))) return false;
      const resolved = path.resolve(String(file.local_path));
      return resolved.startsWith(prefix) && fs.existsSync(resolved) && fs.statSync(resolved).isFile();
    }).map(file => ({
      id: String(file.id),
      name: safeName(file.asset_name),
      localPath: path.resolve(String(file.local_path)),
      size: Number(file.local_size || fs.statSync(file.local_path).size || 0),
      sha256: file.local_hash || null,
      version: file.local_version || file.version || '',
      source: file.source_name || '',
    }));
  };

  register({ name: 'y2jbgen:catalog', classification: 'read-only', handler: () => ({
    items: y2jbCatalogRows().map(({ localPath, ...item }) => item),
  }) });

  // Browser-native Y2JB generator. Payloads can come from a browser file
  // picker or from the already verified Chimera Payload Catalog.
  register({ name: 'y2jbgen:build', classification: 'mutating', validate: object, handler: async input => {
    const payloadFiles = [];
    const names = new Set();
    let totalBytes = 0;
    for (const payload of Array.isArray(input.payloads) ? input.payloads : []) {
      const name = safeName(payload?.name);
      if (!/\.(?:elf|bin|js|jar)$/i.test(name)) throw new Error(`Ongeldig Y2JB-payloadtype: ${name}`);
      const data = asBuffer(payload.data);
      totalBytes += data.length;
      if (totalBytes > 40 * 1024 * 1024) throw new Error('De geselecteerde Y2JB-payloads zijn samen groter dan 40 MB.');
      if (names.has(name)) throw new Error(`Dubbele Y2JB-payloadnaam: ${name}`);
      names.add(name);
      payloadFiles.push({ name, data });
    }
    const catalogRows = new Map(y2jbCatalogRows().map(item => [item.id, item]));
    const requestedIds = [...new Set((Array.isArray(input.catalogPayloadIds) ? input.catalogPayloadIds : []).map(String))];
    for (const id of requestedIds) {
      const payload = catalogRows.get(id);
      if (!payload) throw new Error(`Y2JB-cataloguspayload ${id} is niet meer lokaal beschikbaar.`);
      if (names.has(payload.name)) throw new Error(`Dubbele Y2JB-payloadnaam: ${payload.name}`);
      const data = fs.readFileSync(payload.localPath);
      totalBytes += data.length;
      if (totalBytes > 40 * 1024 * 1024) throw new Error('De geselecteerde Y2JB-payloads zijn samen groter dan 40 MB.');
      if (payload.sha256) {
        const digest = crypto.createHash('sha256').update(data).digest('hex');
        if (digest.toLowerCase() !== String(payload.sha256).toLowerCase()) {
          throw new Error(`Checksumcontrole mislukt voor ${payload.name}; synchroniseer de Payload Catalog opnieuw.`);
        }
      }
      names.add(payload.name);
      payloadFiles.push({ name: payload.name, data });
    }
    const root = await fs.promises.mkdtemp(path.join(paths.tmp, 'chimera-y2jb-'));
    const outputZip = path.join(root, 'y2jb_update.zip');
    try {
      const result = await buildY2jbUpdate({
        templateDir: path.join(appRoot, 'build', 'y2jb-template'),
        workspaceDir: path.join(root, 'workspace'),
        outputZip,
        entries: Array.isArray(input.entries) ? input.entries : [],
        payloadFiles,
      });
      logger.info('[Y2JB] Browserarchive gebouwd', { entryCount: result.entryCount, bytes: fs.statSync(outputZip).size });
      return { ...downloadCache(fs.readFileSync(outputZip), 'y2jb_update.zip'), outputZip: 'y2jb_update.zip', entryCount: result.entryCount, updateInfo: result.updateInfo };
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true }).catch(() => {});
    }
  } });

  const resolveY2jbRelease = async ({ refresh = false } = {}) => {
    const customUrl = String(settings.get('y2jb.zipUrl', '') || '');
    if (/^https:\/\//i.test(customUrl)) return { source: 'custom', url: github.validatedHttpsUrl(customUrl).href, version: '', digest: null, size: null };
    const cached = settings.get('y2jb.discoveredRelease', null);
    if (!refresh && cached?.url && cached?.checkedAt > Date.now() - 6 * 60 * 60 * 1000) return cached;
    let release;
    try {
      release = await github.fetchLatestRelease('https://github.com/Gezine/Y2JB');
    } catch (error) {
      // GitHub's unauthenticated release API is deliberately optional. Its HTML
      // release redirect remains a public, provenance-bound fallback.
      const response = await nodeFetch('https://github.com/Gezine/Y2JB/releases/latest', {
        headers: { 'User-Agent': 'Chimera/2.0', Accept: 'text/html' },
        redirect: 'follow', timeout: 15_000, size: 2 * 1024 * 1024,
      });
      if (!response.ok || new URL(response.url).hostname !== 'github.com') throw error;
      const html = await response.text();
      const links = [...html.matchAll(/href="(\/Gezine\/Y2JB\/releases\/download\/[^"]+\.zip(?:\?[^"]*)?)"/gi)]
        .map(match => new URL(match[1].replace(/&amp;/g, '&'), 'https://github.com').href);
      const selectedUrl = links.find(url => /y2jb.*(?:update|release)|(?:update|release).*y2jb/i.test(url))
        || links.find(url => /y2jb/i.test(url));
      if (!selectedUrl) throw error;
      const parts = new URL(response.url).pathname.split('/').filter(Boolean);
      release = {
        tag: parts.at(-1) || '',
        name: parts.at(-1) || '',
        date: null,
        assets: [{ name: path.basename(new URL(selectedUrl).pathname), url: selectedUrl, digest: null, size: null }],
      };
    }
    const candidates = (release.assets || []).filter(asset => /\.zip$/i.test(asset.name || ''));
    const selected = candidates.find(asset => /y2jb.*(?:update|release)|(?:update|release).*y2jb/i.test(asset.name))
      || candidates.find(asset => /y2jb/i.test(asset.name));
    if (!selected) throw new Error('De officiële Y2JB-release bevat geen herkenbaar ZIP-asset; gebruik de geavanceerde custom URL.');
    const result = {
      source: 'Gezine/Y2JB upstream release', version: release.tag || release.name || '',
      url: github.validatedHttpsUrl(selected.url).href, digest: selected.digest || null,
      size: Number(selected.size || 0) || null, publishedAt: release.date || null, checkedAt: Date.now(),
    };
    settings.set('y2jb.discoveredRelease', result);
    return result;
  };

  register({ name: 'y2jb:discover', classification: 'read-only', validate: input => input == null ? {} : object(input), handler: input => resolveY2jbRelease(input) });
  register({ name: 'y2jb:check', classification: 'read-only', handler: async () => {
    const release = await resolveY2jbRelease({});
    const response = await nodeFetch(release.url, { method: 'HEAD', redirect: 'follow', timeout: 10000 });
    if (!response.ok) throw new Error(`Y2JB-updatecontrole gaf HTTP ${response.status}.`);
    return { ...release, lastModified: response.headers.get('last-modified') || response.headers.get('date') || '', lastApplied: settings.get('y2jb.lastApplied', '') };
  } });

  register({ name: 'y2jb:apply', classification: 'sensitive', handler: async () => {
    ensureFtp();
    const release = await resolveY2jbRelease({});
    const response = await nodeFetch(release.url, { redirect: 'follow', timeout: 60000, size: 64 * 1024 * 1024 });
    if (!response.ok) throw new Error(`Y2JB-download gaf HTTP ${response.status}.`);
    const buffer = await response.buffer();
    if (buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) throw new Error('De Y2JB-download is geen geldig ZIP-archief.');
    const digest = crypto.createHash('sha256').update(buffer).digest('hex');
    if (release.digest && digest !== String(release.digest).toLowerCase()) throw new Error('De Y2JB-release komt niet overeen met de gepubliceerde SHA-256.');
    const filename = safeName(path.basename(new URL(release.url).pathname) || 'y2jb_update.zip');
    const local = path.join(paths.tmp, `${Date.now()}-${filename}`);
    const remoteRoot = String(settings.get('y2jb.ftpPath', '/data/') || '/data/').replace(/\/+$/, '');
    const remotePath = `${remoteRoot}/${filename}`;
    try {
      fs.writeFileSync(local, buffer);
      await ftp.uploadFile(local, remotePath, progress => broadcast('transfer:job-update', { label: 'Y2JB Update', direction: 'upload', ...progress }));
      settings.set('y2jb.lastApplied', new Date().toISOString());
      return { ok: true, remotePath, bytes: buffer.length, sha256: digest, version: release.version, upstreamDigestVerified: Boolean(release.digest) };
    } finally { fs.rmSync(local, { force: true }); }
  } });

  // BDJB works in server mode when a complete bdj-sdk (including its JDK8)
  // is mounted. The command itself is fully wired and reports prerequisites
  // precisely instead of disappearing behind a generic server-mode error.
  register({ name: 'bdjbgen:build', classification: 'mutating', validate: object, handler: async input => {
    const root = await fs.promises.mkdtemp(path.join(paths.tmp, 'chimera-bdjb-'));
    const workspaceDir = path.join(root, 'Cyberpunk');
    try {
      const staged = [];
      let totalBytes = 0;
      for (const payload of Array.isArray(input.payloads) ? input.payloads : []) {
        const name = safeName(payload?.name);
        if (!/\.(?:elf|bin)$/i.test(name)) throw new Error(`Ongeldig BDJB-payloadtype: ${name}`);
        const data = asBuffer(payload.data);
        totalBytes += data.length;
        if (totalBytes > 40 * 1024 * 1024) throw new Error('De geselecteerde BDJB-payloads zijn samen groter dan 40 MB.');
        const local = path.join(root, `upload-${staged.length}-${name}`);
        fs.writeFileSync(local, data, { mode: 0o600 });
        staged.push({ name, path: local });
      }
      broadcast('bdjbgen:progress', { stage: 'prepare', message: L('Preparing the BD-JB files.', 'De BDJB-werkmap wordt voorbereid.'), percent: 10 });
      const prepared = await prepareBdjbWorkspace({
        templateDir: path.join(appRoot, 'build', 'bdjb-template'),
        workspaceDir,
        payloads: staged,
        entries: Array.isArray(input.entries) ? input.entries : [],
        discTitle: input.discTitle,
        log: message => broadcast('bdjbgen:progress', { stage: 'prepare', message, percent: 20 }),
      });
      const candidates = [process.env.BDJ_SDK, '/tools/bdj-sdk', path.join(paths.root, 'tools', 'bdj-sdk')].filter(Boolean);
      const sdk = candidates.find(candidate => fs.existsSync(path.join(candidate, 'host', 'bin', 'makefs')));
      if (!sdk) throw new Error(`BDJ SDK ontbreekt. Koppel een volledige john-tornblom/bdj-sdk aan /tools/bdj-sdk (gezocht: ${candidates.join(', ')}).`);
      const javaCandidates = [process.env.JAVA8_HOME, path.join(sdk, 'host', 'jdk8')].filter(Boolean);
      const javaHome = javaCandidates.find(candidate => fs.existsSync(path.join(candidate, 'bin', 'javac')));
      if (!javaHome) throw new Error('Java 8 ontbreekt in de gekoppelde BDJ SDK (host/jdk8/bin/javac).');
      const env = { ...process.env, BDJSDK_HOME: sdk, JAVA8_HOME: javaHome };
      const progress = line => broadcast('bdjbgen:progress', { stage: 'compile', message: line, percent: 70 });
      broadcast('bdjbgen:progress', { stage: 'compile', message: 'BD-J-code compileren en ISO bouwen.', percent: 40 });
      await runCommand('make', ['clean'], { cwd: workspaceDir, env }, progress);
      await runCommand('make', ['all'], { cwd: workspaceDir, env }, progress);
      const generated = path.join(workspaceDir, 'cyberbdjb-autoloader.iso');
      if (!fs.existsSync(generated) || fs.statSync(generated).size < 1024) throw new Error('De BDJB-build leverde geen bruikbare ISO op.');
      const buffer = fs.readFileSync(generated);
      broadcast('bdjbgen:progress', { stage: 'done', message: 'BDJB ISO is klaar.', percent: 100 });
      return { ...downloadCache(buffer, 'chimera-bdjb-autoloader.iso'), outputIso: 'chimera-bdjb-autoloader.iso', bytes: buffer.length, payloadCount: prepared.payloadCount };
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true }).catch(() => {});
    }
  } });

  return {
    metadata,
    payloadManager,
    cheatsSync: syncLegacyCheats,
    payloadCatalog: { seed: seedCatalog, sync: syncPayloadSources, snapshot: catalogSnapshot, download: downloadCatalogAsset },
  };
}

module.exports = { registerFunctionalModules, safeName, asBuffer };
