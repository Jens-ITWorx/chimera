'use strict';

const fs = require('fs');
const path = require('path');
const nodeFetch = require('node-fetch');
const prospero = require('../prospero');
const { fetchPortraitCover } = require('./portrait-cover-provider');

const GAME_ID = /^(?:CUSA|PPSA)\d{5}$/i;

const ARTWORK_HOSTS = new Set(['cdn.prosperopatches.com', 'cdn.orbispatches.com', 'upload.wikimedia.org']);
const IMAGE_EXTENSIONS = Object.freeze({
  'image/webp': 'webp',
  'image/png': 'png',
  'image/jpeg': 'jpg',
});
const ARTWORK_REQUEST_INTERVAL_MS = 1_000;
let artworkRequestTail = Promise.resolve();
let nextArtworkRequestAt = 0;

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
}

function fetchArtworkResponse(url, options, fetchImpl) {
  if (fetchImpl !== nodeFetch) return fetchImpl(url, options);
  const request = artworkRequestTail.then(async () => {
    await wait(nextArtworkRequestAt - Date.now());
    nextArtworkRequestAt = Date.now() + ARTWORK_REQUEST_INTERVAL_MS;
    let response = await fetchImpl(url, options);
    if (response.status === 429) {
      const retryAfterSeconds = Math.min(15, Math.max(2, Number(response.headers?.get?.('retry-after') || 3)));
      await wait(retryAfterSeconds * 1_000);
      nextArtworkRequestAt = Date.now() + ARTWORK_REQUEST_INTERVAL_MS;
      response = await fetchImpl(url, options);
    }
    return response;
  });
  artworkRequestTail = request.catch(() => {});
  return request;
}

function detectImageExtension(buffer) {
  if (!Buffer.isBuffer(buffer)) return '';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  return '';
}

function createGameMetadataService({ db, logger = console, broadcast = () => {}, concurrency = 2, cacheDir = null, fetchImpl = nodeFetch, refreshAfterMs = 7 * 24 * 60 * 60 * 1000 } = {}) {
  const queued = [];
  const pending = new Set();
  let active = 0;
  let fetched = 0;
  let failed = 0;
  let cycleTotal = 0;

  async function cacheArtwork(gameId, kind, sourceUrl) {
    if (!cacheDir || !sourceUrl) return sourceUrl || '';
    const url = new URL(sourceUrl);
    if (url.protocol !== 'https:' || !ARTWORK_HOSTS.has(url.hostname)) throw new Error('Niet-toegestane artworkbron.');
    const response = await fetchArtworkResponse(url.toString(), {
      headers: { 'User-Agent': 'Chimera/1.0 game metadata cache', Accept: 'image/webp,image/png,image/jpeg' },
      redirect: 'follow',
      timeout: 15000,
    }, fetchImpl);
    if (!response.ok) throw new Error(`Artwork HTTP ${response.status}`);
    const finalUrl = new URL(response.url || url.toString());
    if (finalUrl.protocol !== 'https:' || !ARTWORK_HOSTS.has(finalUrl.hostname)) throw new Error('Artworkredirect ging naar een niet-toegestane bron.');
    const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const declaredSize = Number(response.headers.get('content-length') || 0);
    if (declaredSize > 8 * 1024 * 1024) throw new Error('Artwork is groter dan 8 MB.');
    const buffer = await response.buffer();
    if (!buffer.length || buffer.length > 8 * 1024 * 1024) throw new Error('Artwork heeft een ongeldige grootte.');
    const declaredExtension = IMAGE_EXTENSIONS[contentType] || '';
    const detectedExtension = detectImageExtension(buffer);
    if (!detectedExtension || (declaredExtension && declaredExtension !== detectedExtension)) {
      throw new Error(`Onverwacht artworkformaat: ${contentType || 'onbekend'}`);
    }
    const extension = declaredExtension || detectedExtension;

    const directory = path.join(cacheDir, 'game-metadata', gameId);
    fs.mkdirSync(directory, { recursive: true });
    for (const existing of fs.readdirSync(directory)) {
      if (existing.startsWith(`${kind}.`)) fs.rmSync(path.join(directory, existing), { force: true });
    }
    const filename = `${kind}.${extension}`;
    const destination = path.join(directory, filename);
    const temporary = `${destination}.tmp-${Date.now()}`;
    fs.writeFileSync(temporary, buffer, { mode: 0o644 });
    fs.renameSync(temporary, destination);
    return `/pork-cache/game-metadata/${encodeURIComponent(gameId)}/${filename}`;
  }

  async function localizeArtwork(gameId, data) {
    const localized = { ...data };
    for (const [field, kind] of [['iconUrl', 'icon'], ['bannerUrl', 'banner'], ['coverUrl', 'cover']]) {
      if (!localized[field]) continue;
      try { localized[field] = await cacheArtwork(gameId, kind, localized[field]); }
      catch (error) {
        logger.warn('[GameMetadata] Artwork cachen mislukt', { gameId, kind, error: error.message });
        if (kind === 'cover') {
          localized[field] = '';
          localized.coverCacheFailed = true;
        }
      }
    }
    return localized;
  }

  async function fetchOne(gameId) {
    const id = String(gameId || '').toUpperCase();
    if (!GAME_ID.test(id)) throw new Error('Ongeldige game-ID.');
    const providerData = await prospero.fetchGameMetadata(id);
    let cover = null;
    let coverFetchedAt = null;
    try {
      cover = await fetchPortraitCover({
        title: providerData.name,
        platform: id.startsWith('PPSA') ? 'PS5' : 'PS4',
        fetchImpl,
      });
      coverFetchedAt = Date.now();
    } catch (error) {
      logger.warn('[GameMetadata] Portretcover ophalen mislukt', { gameId: id, error: error.message });
    }
    const data = await localizeArtwork(id, {
      ...providerData,
      ...(cover || (coverFetchedAt ? { coverSource: 'catalog-no-match' } : {})),
      coverFetchedAt,
    });
    if (data.coverCacheFailed) {
      data.coverFetchedAt = null;
      delete data.coverCacheFailed;
    }
    db.updateProsperoData(id, data);
    broadcast('prospero:updated', { game_id: id, data });
    return data;
  }

  function emitProgress(gameId) {
    broadcast('prospero:queue:progress', {
      game_id: gameId,
      done: fetched + failed,
      total: cycleTotal,
      fetched,
      failed,
    });
  }

  function pump() {
    while (active < Math.max(1, Number(concurrency) || 2) && queued.length) {
      const gameId = queued.shift();
      active += 1;
      fetchOne(gameId)
        .then(() => { fetched += 1; })
        .catch(error => {
          failed += 1;
          const row = typeof db.getGame === 'function' ? db.getGame(gameId) : null;
          const failures = Math.max(1, Number(row?.metadata_failure_count || 0) + 1);
          const backoff = Math.min(24 * 60 * 60 * 1000, 5 * 60 * 1000 * (2 ** Math.min(failures - 1, 8)));
          if (typeof db.markMetadataFailure === 'function') db.markMetadataFailure(gameId, error.message, Date.now() + backoff);
          logger.warn('[Prospero] Metadata ophalen mislukt', { gameId, error: error.message });
        })
        .finally(() => {
          active -= 1;
          pending.delete(gameId);
          emitProgress(gameId);
          if (!queued.length && active === 0) {
            broadcast('prospero:queue:done', { fetched, failed, total: cycleTotal });
            fetched = 0;
            failed = 0;
            cycleTotal = 0;
          } else {
            pump();
          }
        });
    }
  }

  function queue(gameIds, { force = false } = {}) {
    const rows = db.listGames();
    const byId = new Map(rows.map(row => [row.game_id, row]));
    let added = 0;
    for (const raw of gameIds || []) {
      const id = String(raw || '').toUpperCase();
      if (!GAME_ID.test(id) || pending.has(id)) continue;
      const row = byId.get(id);
      if (!force && Number(row?.metadata_retry_at || 0) > Date.now()) continue;
      const fresh = row?.prospero_fetched_at && (Date.now() - Number(row.prospero_fetched_at)) < refreshAfterMs;
      const coverFresh = row?.cover_fetched_at && (Date.now() - Number(row.cover_fetched_at)) < refreshAfterMs;
      if (!force && fresh && coverFresh && row?.prospero_name && row?.prospero_icon_url) continue;
      pending.add(id);
      queued.push(id);
      added += 1;
    }
    cycleTotal += added;
    pump();
    return added;
  }

  async function fetchIcon(gameId) {
    const id = String(gameId || '').toUpperCase();
    if (!GAME_ID.test(id)) throw new Error('Ongeldige game-ID.');
    const existing = db.getGame(id);
    if (existing?.prospero_icon_url) return { iconUrl: existing.prospero_icon_url };
    const page = await localizeArtwork(id, await prospero.fetchPageMetadata(id));
    if (existing && page.iconUrl) {
      db.updateProsperoData(id, {
        name: page.name || existing.title || '',
        description: page.description || '',
        region: page.region || '', contentId: page.contentId || '',
        publisher: page.publisher || '', publisherId: page.publisherId || '',
        iconUrl: page.iconUrl, bannerUrl: page.bannerUrl || '',
        patches: [], additionalContent: [], otherRegions: [], fetchedAt: Date.now(),
      });
    }
    return { iconUrl: page.iconUrl || '' };
  }

  function queueDue({ limit = 100 } = {}) {
    const rows = typeof db.getGamesDueMetadata === 'function'
      ? db.getGamesDueMetadata({ maxAgeMs: refreshAfterMs })
      : db.listGames();
    return queue(rows.slice(0, Math.max(1, Number(limit) || 100)).map(row => row.game_id));
  }

  return { fetchOne, fetchIcon, queue, queueDue, status: () => ({ active, queued: queued.length, pending: pending.size }) };
}

module.exports = { GAME_ID, createGameMetadataService, detectImageExtension };
