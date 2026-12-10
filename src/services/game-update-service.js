'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const nodeFetch = require('node-fetch');
const { atomicWrite } = require('../persistence/settings-store');

const TITLE_ID = /(?:CUSA|PPSA)\d{5}/i;
const PLAN_TTL_MS = 30 * 60 * 1000;
const MAX_PACKAGE_BYTES = 250 * 1024 * 1024 * 1024;
const MAX_PIECES = 2_048;
const MAX_VERSION_XML_BYTES = 2 * 1024 * 1024;
const MAX_PARAM_JSON_BYTES = 2 * 1024 * 1024;
const PS4_UPDATE_HMAC_KEY = Buffer.from('AD62E37F905E06BC19593142281C112CEC0E7EC3E97EFDCAEFCDBAAFA6378D84', 'hex');

function officialSonyUrl(value) {
  const url = new URL(String(value || ''));
  const hostname = url.hostname.toLowerCase();
  if (!['http:', 'https:'].includes(url.protocol) || !(hostname === 'playstation.net' || hostname.endsWith('.playstation.net'))) {
    throw new Error('Alleen officiële playstation.net-manifesten en packagebestanden zijn toegestaan.');
  }
  if (url.username || url.password || url.port) throw new Error('Sony-URL mag geen credentials of afwijkende poort bevatten.');
  return url;
}

function shaFile(file, algorithm = 'sha256') {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    fs.createReadStream(file).on('data', chunk => hash.update(chunk)).once('error', reject).once('end', () => resolve(hash.digest('hex')));
  });
}

function safeFilename(value) {
  const name = path.posix.basename(String(value || '').replace(/\\/g, '/')).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 220);
  if (!name || !name.toLowerCase().endsWith('.pkg')) throw new Error('Sony-manifest verwijst niet naar een herkenbaar .pkg-bestand.');
  return name;
}

function ps4VersionUrl(gameId) {
  const id = String(gameId || '').trim().toUpperCase();
  if (!/^CUSA\d{5}$/.test(id)) throw new Error('Automatische PS4-updatecontrole vereist een geldige CUSA-title-ID.');
  const digest = crypto.createHmac('sha256', PS4_UPDATE_HMAC_KEY).update(`np_${id}`).digest('hex');
  return `http://gs-sec.ww.np.dl.playstation.net/plo/np/${id}/${digest}/${id}-ver.xml`;
}

function decodeXmlAttribute(value) {
  return String(value || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function parseVersionXml(xml, expectedGameId = '') {
  const text = String(xml || '');
  if (!text || text.length > MAX_VERSION_XML_BYTES) throw new Error('Sony-versie-XML ontbreekt of is te groot.');
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('Sony-versie-XML bevat niet-toegestane declaraties.');
  const expected = String(expectedGameId || '').trim().toUpperCase();
  const declared = (text.match(/<(?:titlepatch|title)\b[^>]*\b(?:titleid|nptitleid)="([^"]+)"/i)?.[1] || '').toUpperCase();
  if (expected && declared && !declared.includes(expected)) throw new Error(`Sony-versie-XML hoort niet bij ${expected}.`);
  const packages = [...text.matchAll(/<package\b([^>]*)>/gi)].map(match => {
    const attributes = match[1];
    const read = name => decodeXmlAttribute(attributes.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'))?.[1] || '');
    return {
      manifestUrl: read('manifest_url'),
      version: read('content_ver') || read('version'),
      systemVersion: read('system_ver'),
      digest: read('digest').toLowerCase(),
    };
  }).filter(item => item.manifestUrl);
  if (!packages.length) throw new Error('Sony-versie-XML bevat geen update-manifest.');
  const selected = packages[0];
  const manifest = officialSonyUrl(selected.manifestUrl);
  if (!manifest.pathname.toLowerCase().endsWith('.json')) throw new Error('Sony-versie-XML verwijst niet naar een JSON-manifest.');
  if (expected && !manifest.href.toUpperCase().includes(expected)) throw new Error(`Sony-manifest kon niet betrouwbaar aan ${expected} worden gekoppeld.`);
  return { ...selected, manifestUrl: manifest.href, packageCount: packages.length };
}

function findVersionFileUri(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 12) return '';
  if (typeof value.versionFileUri === 'string') return value.versionFileUri.trim();
  for (const nested of Object.values(value)) {
    const found = findVersionFileUri(nested, depth + 1);
    if (found) return found;
  }
  return '';
}

function parsePatches(row) {
  try { return Array.isArray(row.prospero_patches) ? row.prospero_patches : JSON.parse(row.prospero_patches || '[]'); }
  catch (_) { return []; }
}

function compareNumericVersions(installed, available) {
  if (!/^\d+(?:\.\d+)*$/.test(String(installed || '')) || !/^\d+(?:\.\d+)*$/.test(String(available || ''))) return null;
  const left = String(installed).split('.').map(Number);
  const right = String(available).split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    if ((left[index] || 0) === (right[index] || 0)) continue;
    return (left[index] || 0) < (right[index] || 0) ? -1 : 1;
  }
  return 0;
}

function comparableFirmware(value) {
  const normalized = String(value || '').replace(/^0+/, '').replace(/[^0-9.]/g, '');
  return normalized || '';
}

function checkUpdateCompatibility(update, install) {
  const checks = [];
  const checkExact = (kind, required, observed) => {
    if (!required) return;
    if (!observed) checks.push({ kind, status: 'unknown', required, observed: null });
    else checks.push({ kind, status: String(required).toUpperCase() === String(observed).toUpperCase() ? 'compatible' : 'incompatible', required, observed });
  };
  checkExact('region', update.region, install.region);
  checkExact('content', update.contentId, install.contentId);
  if (update.requiredFirmware) {
    const required = comparableFirmware(update.requiredFirmware);
    const observed = comparableFirmware(install.consoleFirmware);
    const comparison = observed && required ? compareNumericVersions(observed, required) : null;
    checks.push({ kind: 'firmware', status: comparison == null ? 'unknown' : comparison >= 0 ? 'compatible' : 'incompatible', required: update.requiredFirmware, observed: install.consoleFirmware || null });
  }
  const status = checks.some(check => check.status === 'incompatible') ? 'incompatible' : checks.some(check => check.status === 'unknown') ? 'unknown' : 'compatible';
  return { status, checks };
}

function normalizeInstallEvidence(raw, game = {}) {
  const evidence = raw?.versionEvidence && typeof raw.versionEvidence === 'object' ? raw.versionEvidence : {};
  return {
    installId: raw?.id ?? raw?.installId ?? null,
    version: String(raw?.installedVersion ?? raw?.version ?? '').trim(),
    installState: String(raw?.installState || '').toLowerCase(),
    consoleProfileId: String(raw?.consoleProfileId || ''),
    volumeId: String(raw?.volume?.id ?? raw?.volumeId ?? ''),
    volumeLabel: String(raw?.volume?.label || raw?.volume?.friendlyLabel || raw?.volume?.stableKey || raw?.volume?.stable_volume_key || raw?.volumeLabel || raw?.remoteLocationKey || ''),
    location: raw?.remoteLocationKey || raw?.location || null,
    source: String(raw?.versionSource || evidence.source || ''),
    confidence: String(raw?.versionConfidence || evidence.confidence || 'unknown'),
    observedAt: Number(raw?.versionObservedAt || evidence.observedAt || raw?.lastSeenAt || 0) || 0,
    region: String(raw?.region || evidence.region || game.region || ''),
    contentId: String(raw?.contentId || evidence.contentId || game.contentId || game.content_id || ''),
    consoleFirmware: String(raw?.consoleFirmware || evidence.consoleFirmware || evidence.firmware || ''),
    rawEvidence: evidence,
  };
}

function evaluateOfficialUpdate({ game = {}, update = {}, installs = [] } = {}) {
  const latestVersion = String(update.version || '').trim();
  const normalized = installs.map(install => normalizeInstallEvidence(install, game));
  const locations = normalized.map(install => {
    const compatibility = checkUpdateCompatibility(update, install);
    const comparison = compareNumericVersions(install.version, latestVersion);
    const proven = ['observed', 'confirmed', 'installed'].includes(install.installState) && Boolean(install.source) && !['unknown', 'legacy', 'manual'].includes(install.source.toLowerCase()) && install.observedAt > 0;
    let status = 'unknown';
    if (install.installState === 'absent') status = 'absent';
    else if (!proven) status = 'unknown-provenance';
    else if (comparison == null) status = 'unknown-version';
    else if (compatibility.status === 'incompatible') status = 'incompatible';
    else if (compatibility.status === 'unknown') status = 'compatibility-unknown';
    else if (comparison < 0) status = 'update-available';
    else if (comparison === 0) status = 'current';
    else status = 'newer-than-official';
    return { ...install, status, updateAvailable: status === 'update-available', compatibility };
  });
  const updateAvailable = locations.some(location => location.updateAvailable);
  const distinctStates = [...new Set(locations.map(location => location.status))];
  return {
    latestVersion,
    updateAvailable,
    status: updateAvailable ? 'update-available' : distinctStates.length === 1 ? distinctStates[0] : distinctStates.length ? 'mixed' : 'unknown',
    installedVersion: locations.length === 1 ? locations[0].version : '',
    locations,
    sourceEvidence: { source: update.source || 'sony-official', observedAt: Number(update.observedAt || 0) || null },
  };
}

function normalizeManifest(data, sourceUrl, expectedGameId = '') {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Sony-manifest is geen JSON-object.');
  const originalFileSize = Number(data.originalFileSize);
  const pieces = Array.isArray(data.pieces) ? data.pieces : [];
  if (!Number.isSafeInteger(originalFileSize) || originalFileSize <= 0 || originalFileSize > MAX_PACKAGE_BYTES) throw new Error('Sony-manifest bevat een ongeldige packagegrootte.');
  if (!pieces.length || pieces.length > MAX_PIECES) throw new Error(`Sony-manifest moet 1 tot ${MAX_PIECES} delen bevatten.`);
  const packageDigest = String(data.packageDigest || '').toLowerCase();
  if (packageDigest && !/^[a-f0-9]{64}$/.test(packageDigest)) throw new Error('Package SHA-256 in Sony-manifest is ongeldig.');
  const normalized = pieces.map((piece, index) => {
    const url = officialSonyUrl(piece.url);
    const fileOffset = Number(piece.fileOffset);
    const fileSize = Number(piece.fileSize);
    const hashValue = String(piece.hashValue || '').toLowerCase();
    if (!Number.isSafeInteger(fileOffset) || fileOffset < 0 || !Number.isSafeInteger(fileSize) || fileSize <= 0) throw new Error(`Manifestdeel ${index + 1} heeft ongeldige offsets.`);
    if (fileOffset + fileSize > originalFileSize) throw new Error(`Manifestdeel ${index + 1} valt buiten de packagegrootte.`);
    if (!/^[a-f0-9]{40}$/.test(hashValue)) throw new Error(`Manifestdeel ${index + 1} mist een geldige SHA-1.`);
    return { index, url: url.href, fileOffset, fileSize, sha1: hashValue };
  }).sort((left, right) => left.fileOffset - right.fileOffset);
  let expectedOffset = 0;
  for (const piece of normalized) {
    if (piece.fileOffset !== expectedOffset) throw new Error('Manifestdelen zijn niet exact aaneensluitend; download is geblokkeerd.');
    expectedOffset += piece.fileSize;
  }
  if (expectedOffset !== originalFileSize) throw new Error('Manifestdelen dekken niet de volledige package.');
  const titleIds = [...new Set([sourceUrl, ...normalized.map(piece => piece.url)].flatMap(value => String(value).match(new RegExp(TITLE_ID.source, 'ig')) || []).map(value => value.toUpperCase()))];
  const expected = String(expectedGameId || '').toUpperCase();
  if (expected && (!TITLE_ID.test(expected) || !titleIds.includes(expected))) throw new Error(`Manifest kon niet betrouwbaar aan ${expected} worden gekoppeld.`);
  if (titleIds.length !== 1) throw new Error('Manifest bevat geen eenduidige CUSA/PPSA-title ID.');
  return {
    schema: 1, gameId: titleIds[0], sourceUrl, originalFileSize, packageDigest: packageDigest || null,
    pieces: normalized, filename: safeFilename(normalized[0].url), numberOfSplitFiles: normalized.length,
  };
}

function createGameUpdateService({ db, ftp, paths, settings = null, logger = console, broadcast = () => {}, fetchImpl = nodeFetch }) {
  const outputRoot = path.join(paths.backups, 'game-updates');
  const jobsFile = path.join(paths.cache, 'game-updates', 'jobs.json');
  const discoveryFile = path.join(paths.cache, 'game-updates', 'discovery.json');
  fs.mkdirSync(outputRoot, { recursive: true, mode: 0o750 });
  fs.mkdirSync(path.dirname(jobsFile), { recursive: true, mode: 0o750 });
  const plans = new Map();
  const controllers = new Map();
  const handoffs = new Map();
  let jobs = [];
  try { jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8')); } catch (_) { jobs = []; }
  jobs = jobs.map(job => ['queued', 'downloading', 'verifying', 'staging'].includes(job.status) ? { ...job, status: 'interrupted', error: 'Chimera werd herstart; start de download opnieuw.' } : job).slice(-100);
  let discoveries = {};
  try { discoveries = JSON.parse(fs.readFileSync(discoveryFile, 'utf8')); } catch (_) { discoveries = {}; }
  if (!discoveries || typeof discoveries !== 'object' || Array.isArray(discoveries)) discoveries = {};

  const saveJobs = () => atomicWrite(jobsFile, JSON.stringify(jobs.slice(-100), null, 2) + '\n', 0o640);
  const saveDiscoveries = () => atomicWrite(discoveryFile, JSON.stringify(discoveries, null, 2) + '\n', 0o640);
  const publish = job => { saveJobs(); broadcast('game-updates:progress', { ...job }); };
  const publicJob = job => ({ ...job, manifest: job.manifest ? { ...job.manifest, pieces: job.manifest.pieces.map(piece => ({ ...piece })) } : null });

  function catalog() {
    const library = db.listLibraryTitles?.() || [];
    const sourceGames = library.length ? library : (db.listGames?.() || []);
    const games = sourceGames.map(game => {
      const patches = parsePatches(game);
      const latest = patches.find(patch => patch.isLatest) || patches[patches.length - 1] || null;
      const latestVersion = String(latest?.contentVer || game.prospero_version || '').trim();
      const discovery = discoveries[game.game_id] ? { ...discoveries[game.game_id] } : {
        status: /^CUSA\d{5}$/.test(game.game_id) ? 'discoverable' : 'source-required',
        source: /^CUSA\d{5}$/.test(game.game_id) ? 'ps4-title-id' : null,
      };
      const update = {
        version: latestVersion,
        region: latest?.region || latest?.regionCode || game.region || '',
        contentId: latest?.contentId || latest?.content_id || game.contentId || game.content_id || '',
        requiredFirmware: latest?.requiredFirmware || latest?.systemVersion || '',
        source: latest?.source || discovery.source || 'sony-official',
        observedAt: latest?.observedAt || discovery.checkedAt || game.metadata?.seenAt || game.prospero_fetched_at || 0,
      };
      const evaluation = evaluateOfficialUpdate({ game, update, installs: game.consoleInstalls || [] });
      return {
        gameId: game.game_id, title: game.prospero_name || game.title || game.game_id,
        ...evaluation, patchCount: patches.length,
        latestPatch: latest ? { contentVer: latest.contentVer || '', filesize: latest.filesize || '', requiredFirmware: latest.requiredFirmware || '', changelog: latest.changelogPreview || '' } : null,
        artwork: game.prospero_icon_url || '',
        discovery,
      };
    });
    return { checkedAt: Date.now(), games, stats: { total: games.length, updates: games.filter(game => game.updateAvailable).length, metadataKnown: games.filter(game => game.latestVersion).length } };
  }

  async function fetchOfficial(url, options = {}, redirects = 0) {
    const validated = officialSonyUrl(url);
    const response = await fetchImpl(validated.href, { redirect: 'manual', timeout: options.timeout || 30_000, size: options.size ?? 2 * 1024 * 1024, signal: options.signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirects >= 3) throw new Error('Te veel Sony-doorverwijzingen.');
      const location = response.headers.get('location');
      if (!location) throw new Error('Sony-doorverwijzing mist een locatie.');
      return fetchOfficial(new URL(location, validated).href, options, redirects + 1);
    }
    if (!response.ok) throw new Error(`Sony-download antwoordde met HTTP ${response.status}.`);
    officialSonyUrl(response.url || validated.href);
    return response;
  }

  async function ps5VersionUrlFromBackups(gameId) {
    const backups = typeof db.listBackups === 'function' ? db.listBackups(gameId) : [];
    const candidates = [];
    for (const backup of backups.slice(0, 32)) {
      const root = String(backup.backup_path || '');
      if (!root) continue;
      let stat;
      try { stat = fs.statSync(root); } catch (_) { continue; }
      if (!stat.isDirectory()) continue;
      for (const relative of ['param.json', path.join('sce_sys', 'param.json'), path.join('Image0', 'sce_sys', 'param.json')]) {
        candidates.push(path.join(root, relative));
      }
      try {
        for (const child of fs.readdirSync(root, { withFileTypes: true }).slice(0, 64)) {
          if (child.isDirectory()) candidates.push(path.join(root, child.name, 'sce_sys', 'param.json'));
        }
      } catch (_) {}
    }
    for (const candidate of candidates.slice(0, 256)) {
      try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile() || !stat.size || stat.size > MAX_PARAM_JSON_BYTES) continue;
        const data = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        const declared = String(data.titleId || data.title_id || '').toUpperCase();
        if (declared && !declared.includes(gameId)) continue;
        const value = findVersionFileUri(data);
        if (!value) continue;
        const url = officialSonyUrl(value);
        if (!url.pathname.toLowerCase().endsWith('-version.xml') || !url.href.toUpperCase().includes(gameId)) continue;
        return { url: url.href, source: 'local-param-json', evidence: path.basename(candidate) };
      } catch (_) {}
    }
    return null;
  }

  async function discoverManifest({ gameId, refresh = false } = {}) {
    const id = String(gameId || '').trim().toUpperCase();
    if (!TITLE_ID.test(id) || id.match(TITLE_ID)?.[0] !== id) throw new Error('Selecteer een geldige CUSA/PPSA-game.');
    if (!refresh && discoveries[id]?.status === 'available' && discoveries[id].manifestUrl) return { ...discoveries[id] };
    let version;
    if (id.startsWith('CUSA')) {
      version = { url: ps4VersionUrl(id), source: 'ps4-title-id-hmac', evidence: id };
    } else {
      const cached = discoveries[id]?.versionUrl;
      if (cached) {
        try { version = { url: officialSonyUrl(cached).href, source: discoveries[id].source || 'verified-cache', evidence: discoveries[id].evidence || 'cache' }; } catch (_) {}
      }
      if (!version) version = await ps5VersionUrlFromBackups(id);
      if (!version) {
        const unavailable = {
          gameId: id, status: 'source-required', checkedAt: Date.now(), source: null,
          reason: L('Chimera cannot find the update address of this game in its local copy. Add a readable copy of the game or use Advanced.', 'PS5-versionFileUri niet gevonden in lokale param.json. Voeg een leesbare gamebron toe of gebruik Advanced.'),
        };
        discoveries[id] = unavailable; saveDiscoveries();
        return { ...unavailable };
      }
    }
    try {
      const response = await fetchOfficial(version.url, { size: MAX_VERSION_XML_BYTES, timeout: 30_000 });
      const parsed = parseVersionXml(await response.text(), id);
      const available = {
        gameId: id, status: 'available', checkedAt: Date.now(), source: version.source, evidence: version.evidence,
        versionUrl: version.url, manifestUrl: parsed.manifestUrl, latestVersion: parsed.version || '',
        requiredSystemVersion: parsed.systemVersion || '', packageDigest: parsed.digest || '', packageCount: parsed.packageCount,
      };
      discoveries[id] = available; saveDiscoveries();
      broadcast('game-updates:discovery', { ...available });
      return { ...available };
    } catch (error) {
      const failed = { gameId: id, status: 'failed', checkedAt: Date.now(), source: version.source, versionUrl: version.url, error: error.message };
      discoveries[id] = failed; saveDiscoveries();
      return { ...failed };
    }
  }

  async function inspectAutomatic({ gameId, refresh = false } = {}) {
    const discovery = await discoverManifest({ gameId, refresh });
    if (discovery.status !== 'available' || !discovery.manifestUrl) throw new Error(discovery.reason || discovery.error || 'Geen officieel Sony-manifest gevonden.');
    return inspectManifest({ url: discovery.manifestUrl, gameId: discovery.gameId });
  }

  async function refreshDiscoveries({ limit = 100 } = {}) {
    const games = (db.listGames?.() || []).slice(0, Math.max(1, Math.min(500, Number(limit) || 100)));
    const results = [];
    for (const game of games) {
      results.push(await discoverManifest({ gameId: game.game_id, refresh: true }));
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return {
      checkedAt: Date.now(), total: results.length,
      available: results.filter(item => item.status === 'available').length,
      sourceRequired: results.filter(item => item.status === 'source-required').length,
      failed: results.filter(item => item.status === 'failed').length,
      results,
    };
  }

  async function inspectManifest({ url, gameId = '' } = {}) {
    const source = officialSonyUrl(url);
    if (!source.pathname.toLowerCase().endsWith('.json')) throw new Error('Updatebron moet een officieel Sony JSON-manifest zijn.');
    const response = await fetchOfficial(source.href, { size: 2 * 1024 * 1024, timeout: 30_000 });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch (_) { throw new Error('Sony-updatebron bevat ongeldige JSON.'); }
    const manifest = normalizeManifest(data, source.href, gameId);
    const stat = fs.statfsSync(outputRoot);
    const availableBytes = Number(stat.bavail) * Number(stat.bsize);
    const requiredBytes = Math.ceil(manifest.originalFileSize * 1.05);
    const token = crypto.randomBytes(32).toString('base64url');
    const plan = { token, createdAt: Date.now(), expiresAt: Date.now() + PLAN_TTL_MS, manifest, availableBytes, requiredBytes, enoughSpace: availableBytes >= requiredBytes };
    plans.set(token, plan);
    return plan;
  }

  async function runDownload(job, controller) {
    const directory = path.join(outputRoot, job.manifest.gameId);
    fs.mkdirSync(directory, { recursive: true, mode: 0o750 });
    const finalPath = path.join(directory, job.manifest.filename);
    const temporary = `${finalPath}.part`;
    fs.rmSync(temporary, { force: true });
    job.status = 'downloading'; job.startedAt = Date.now(); job.bytesDownloaded = 0; publish(job);
    try {
      for (const piece of job.manifest.pieces) {
        if (controller.signal.aborted) throw Object.assign(new Error('Download geannuleerd.'), { cancelled: true });
        const response = await fetchOfficial(piece.url, { timeout: 60 * 60 * 1000, size: 0, signal: controller.signal });
        const contentLength = response.headers.get('content-length');
        if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) !== piece.fileSize)) {
          response.body.destroy();
          throw new Error(`Sony-deel ${piece.index + 1} meldt een onverwachte Content-Length.`);
        }
        const hash = crypto.createHash('sha1');
        let written = 0;
        const limiter = new Transform({
          transform(chunk, _encoding, callback) {
            if (written + chunk.length > piece.fileSize) {
              callback(new Error(`Sony-deel ${piece.index + 1} overschrijdt de verwachte grootte.`));
              return;
            }
            written += chunk.length; job.bytesDownloaded += chunk.length; hash.update(chunk);
            job.progress = Math.min(99, Math.floor((job.bytesDownloaded / job.manifest.originalFileSize) * 100));
            if (job.bytesDownloaded % (16 * 1024 * 1024) < chunk.length) publish(job);
            callback(null, chunk);
          },
        });
        const output = fs.createWriteStream(temporary, { flags: piece.index === 0 ? 'w' : 'r+', start: piece.fileOffset, mode: 0o640 });
        await pipeline(response.body, limiter, output);
        if (written !== piece.fileSize) throw new Error(`Sony-deel ${piece.index + 1} had ${written} bytes in plaats van ${piece.fileSize}.`);
        if (hash.digest('hex') !== piece.sha1) throw new Error(`SHA-1 van Sony-deel ${piece.index + 1} komt niet overeen.`);
      }
      job.status = 'verifying'; job.progress = 99; publish(job);
      const digest = await shaFile(temporary, 'sha256');
      if (job.manifest.packageDigest && digest !== job.manifest.packageDigest) throw new Error('Volledige package SHA-256 komt niet overeen met het Sony-manifest.');
      fs.renameSync(temporary, finalPath);
      job.status = 'completed'; job.progress = 100; job.completedAt = Date.now(); job.localPath = finalPath; job.sha256 = digest; job.error = null;
      publish(job);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      job.status = error.cancelled || controller.signal.aborted ? 'cancelled' : 'failed'; job.error = error.message; job.completedAt = Date.now();
      publish(job);
      logger.warn('[GameUpdates] Download gestopt', { gameId: job.manifest.gameId, error: error.message });
    } finally { controllers.delete(job.id); }
  }

  function queueDownload({ token } = {}) {
    const plan = plans.get(String(token || ''));
    if (!plan || plan.expiresAt <= Date.now()) throw new Error('Updateplan ontbreekt of is verlopen; inspecteer het manifest opnieuw.');
    if (!plan.enoughSpace) throw new Error('Onvoldoende vrije opslag voor package plus veiligheidsmarge.');
    plans.delete(plan.token);
    const job = { id: crypto.randomUUID(), createdAt: Date.now(), status: 'queued', progress: 0, bytesDownloaded: 0, manifest: plan.manifest, localPath: null, sha256: null, error: null };
    jobs.push(job); jobs = jobs.slice(-100); publish(job);
    const controller = new AbortController(); controllers.set(job.id, controller);
    setImmediate(() => runDownload(job, controller));
    return publicJob(job);
  }

  function listJobs() { return jobs.slice().reverse().map(publicJob); }
  function cancelJob({ id } = {}) {
    const job = jobs.find(item => item.id === String(id || ''));
    if (!job) throw new Error('Updatejob niet gevonden.');
    const controller = controllers.get(job.id);
    if (!controller) throw new Error('Deze updatejob is niet actief.');
    controller.abort();
    return { ok: true, id: job.id };
  }

  async function stageToConsole({ id } = {}) {
    const job = jobs.find(item => item.id === String(id || ''));
    if (!job || job.status !== 'completed' || !job.localPath || !fs.existsSync(job.localPath)) throw new Error('Alleen een volledig geverifieerde package kan naar de PS5 worden gestuurd.');
    if (!ftp.isConnected() && !ftp.hasCredentials()) throw new Error('Maak eerst verbinding met de PS5 via FTP.');
    const digest = await shaFile(job.localPath, 'sha256');
    if (digest !== job.sha256 || (job.manifest.packageDigest && digest !== job.manifest.packageDigest)) throw new Error('Lokale package wijzigde na verificatie; staging is geblokkeerd.');
    const remotePath = `/data/chimera-updates/${job.manifest.gameId}/${job.manifest.filename}`;
    job.status = 'staging'; job.stageProgress = 0; publish(job);
    try {
      await ftp.uploadFile(job.localPath, remotePath, info => {
        job.stageProgress = Number(info?.percent || 0); broadcast('game-updates:progress', publicJob(job));
      });
      job.status = 'completed'; job.stagedAt = Date.now(); job.remotePath = remotePath; job.stageProgress = 100; publish(job);
      return { ok: true, id: job.id, remotePath, sha256: digest, installExecuted: false };
    } catch (error) { job.status = 'completed'; job.stageError = error.message; publish(job); throw error; }
  }

  function deleteJob({ id } = {}) {
    const index = jobs.findIndex(item => item.id === String(id || ''));
    if (index < 0) return { ok: false };
    const job = jobs[index];
    if (controllers.has(job.id)) throw new Error('Annuleer de actieve job voordat je hem verwijdert.');
    if (job.localPath && fs.existsSync(job.localPath)) fs.rmSync(job.localPath, { force: true });
    jobs.splice(index, 1); saveJobs();
    return { ok: true };
  }

  async function preparePackageHandoff({ id } = {}) {
    const job = jobs.find(item => item.id === String(id || ''));
    if (!job || job.status !== 'completed' || !job.localPath || !fs.existsSync(job.localPath)) throw new Error('Alleen een volledig gedownloade update kan via HTTPS worden aangeboden.');
    const resolvedRoot = path.resolve(outputRoot);
    const resolvedFile = path.resolve(job.localPath);
    if (resolvedFile !== resolvedRoot && !resolvedFile.startsWith(`${resolvedRoot}${path.sep}`)) throw new Error('Packagebestand valt buiten de beheerde Chimera-opslag.');
    if (!/\.pkg$/i.test(job.manifest.filename)) throw new Error('Alleen een geverifieerde PKG kan via deze route worden aangeboden.');
    const origin = String(settings?.get?.('publicOrigin', '') || process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '').replace(/\/+$/, '');
    let parsed;
    try { parsed = new URL(origin); } catch (_) { throw new Error('Configureer eerst CHIMERA_PUBLIC_ORIGIN als publieke HTTPS-origin.'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('Configureer eerst een publieke HTTPS-origin zonder pad of credentials.');
    const digest = await shaFile(job.localPath, 'sha256');
    if (digest !== job.sha256 || (job.manifest.packageDigest && digest !== job.manifest.packageDigest)) throw new Error('Package-integriteit is gewijzigd; HTTPS-overdracht is geblokkeerd.');
    const bytes = fs.statSync(job.localPath).size;
    if (bytes !== Number(job.manifest.originalFileSize)) throw new Error('Packagegrootte is gewijzigd; HTTPS-overdracht is geblokkeerd.');
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + 30 * 60 * 1000;
    handoffs.set(token, { file: resolvedFile, filename: job.manifest.filename, expiresAt, sha256: digest, bytes });
    return {
      id: job.id, url: `${parsed.origin}/game-update-package/${token}/${encodeURIComponent(job.manifest.filename)}`,
      expiresAt, sha256: digest, bytes, installExecuted: false,
    };
  }

  function resolvePackageHandoff(pathname) {
    const match = String(pathname || '').match(/^\/game-update-package\/([A-Za-z0-9_-]{43})\/([^/]+)$/);
    if (!match) return null;
    const item = handoffs.get(match[1]);
    if (!item || item.expiresAt <= Date.now()) { if (item) handoffs.delete(match[1]); return null; }
    let requestedName;
    try { requestedName = decodeURIComponent(match[2]); } catch (_) { return null; }
    if (requestedName !== item.filename || !fs.existsSync(item.file)) return null;
    return { ...item };
  }

  return {
    catalog, discoverManifest, inspectAutomatic, refreshDiscoveries,
    inspectManifest, queueDownload, listJobs, cancelJob, stageToConsole, deleteJob,
    preparePackageHandoff, resolvePackageHandoff,
  };
}

module.exports = {
  createGameUpdateService, normalizeManifest, officialSonyUrl,
  ps4VersionUrl, parseVersionXml, findVersionFileUri,
  compareNumericVersions, checkUpdateCompatibility, evaluateOfficialUpdate,
};
