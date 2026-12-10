

// Short timestamp; respects _timeFormat.
function _fmtDate(ms) {
  if (!ms) return '';
  const d   = new Date(ms);
  const now = new Date();
  let time;
  if (_timeFormat === '24h') {
    const pad = n => String(n).padStart(2, '0');
    time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } else {
    const h   = d.getHours();
    const m   = d.getMinutes();
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12  = h % 12 || 12;
    time = `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
  }
  const isSameDay = d.toDateString() === now.toDateString();
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  const isYesterday = d.toDateString() === yesterday.toDateString();
  if (isSameDay)   return `Today ${time}`;
  if (isYesterday) return `Yesterday ${time}`;
  const mo = d.toLocaleString(window.i18n?.current || 'en', { month: 'short' });
  return `${mo} ${d.getDate()}  ${time}`;
}

let _mediaItems       = [];   // all items returned by last scan
let _mediaFilter      = 'all';
let _mediaSort        = 'date-desc';
let _mediaSearch      = '';
let _mediaSearchTimer = null;
const _thumbCache     = new Map(); // remotePath → dataUrl (in-memory, cleared on new scan)
const _thumbFetching  = new Set(); // remotePaths currently being fetched
let _thumbQueued      = 0;          // total thumb loads enqueued in current render cycle
let _thumbDone        = 0;          // completed (success + failure)
let _mediaCacheStatus = { entries: [], metrics: {} };

function _mediaText(key, fallback) {
  return window.t ? window.t(key, fallback) : fallback;
}

function _renderMediaCacheStatus() {
  const metrics = _mediaCacheStatus.metrics || {};
  const target = $('media-cache-metrics');
  if (!target) return;
  target.textContent = metrics.managedCount
    ? `${metrics.managedCount} ${_mediaText('media.cache.assets', 'assets')} · ${fmt(metrics.managedBytes || 0)} · ${metrics.pinnedCount || 0} ${_mediaText('media.cache.pinned', 'pinned')}`
    : _mediaText('media.cache.empty', 'No managed cache assets.');
}

async function _refreshMediaCacheStatus({ rerender = false } = {}) {
  if (!window.pork.mediaCacheStatus) return;
  _mediaCacheStatus = await window.pork.mediaCacheStatus();
  _renderMediaCacheStatus();
  if (rerender) renderMediaGrid();
}

async function _mediaSha256(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function _renderImportedMedia(packet) {
  const target = $('media-imported-list');
  if (!target) return;
  const items = packet?.items || [];
  target.innerHTML = items.map(item => `<article class="media-imported-card">
    ${item.mime.startsWith('image/') ? `<img src="${escHtml(item.url)}" alt="">` : `<video src="${escHtml(item.url)}" controls preload="metadata"></video>`}
    <div><strong>${escHtml(item.titleId)} · ${escHtml(item.kind)}</strong><span>${escHtml(item.originalName)} · ${fmt(item.bytes)} · ${escHtml(item.provenance.provider)}</span>${item.kind === 'cover' ? `<button class="btn btn-sm" type="button" data-preferred-cover="${escHtml(item.id)}" data-title-id="${escHtml(item.titleId)}">${item.preferred ? _mediaText('media.import.preferredActive', 'Preferred') : _mediaText('media.import.makePreferred', 'Make preferred')}</button>` : ''}</div>
  </article>`).join('');
}

async function _loadImportedMedia() {
  if (!window.pork.mediaImportsList) return;
  _renderImportedMedia(await window.pork.mediaImportsList());
}

function _updateThumbStatus() {
  const el = $('media-thumb-status');
  if (!el) return;
  const pending = _thumbQueued - _thumbDone;
  if (pending <= 0 || _thumbQueued === 0) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = tf('media.thumbs.loading', '', { done: _thumbDone, total: _thumbQueued });
}

/** Show or update the thumb-status bar with an arbitrary message (for clip-batch). */
function _setThumbStatusMsg(msg) {
  const el = $('media-thumb-status');
  if (!el) return;
  if (msg == null) { el.hidden = true; return; }
  el.textContent = msg;
  el.hidden = false;
}

function _setCardLabel(remotePath, text) {
  const lbl = document.querySelector(`.thumb-label[data-remote="${CSS.escape(remotePath)}"]`);
  if (lbl) lbl.textContent = text;
}


// Previews come from the PS5: while it is off they wait quietly and load once it connects.
const _thumbsWaitingForPs5 = new Set();
function _waitForPs5(imgEl) {
  _thumbsWaitingForPs5.add(imgEl);
  const wrap = imgEl.closest('.media-card-thumb');
  if (!wrap || wrap.classList.contains('thumb-offline')) return;
  wrap.classList.add('thumb-offline');
  wrap.querySelector('.thumb-spin')?.remove();
  const label = document.createElement('div');
  label.className = 'thumb-label thumb-offline-label';
  label.textContent = t('media.thumbs.offline');
  wrap.prepend(label);
}
function _resumeMediaThumbs() {
  for (const imgEl of _thumbsWaitingForPs5) {
    const wrap = imgEl.closest('.media-card-thumb');
    wrap?.classList.remove('thumb-offline');
    wrap?.querySelector('.thumb-offline-label')?.remove();
    if (imgEl.isConnected) _thumbObserver.observe(imgEl);
  }
  _thumbsWaitingForPs5.clear();
}
// The connection dot turns green when the PS5 connects; this module loads after the shell, so it watches the dot.
const _connDot = document.getElementById('conn-dot');
if (_connDot) new MutationObserver(() => { if (globalThis.chimeraConsoleConnected && _thumbsWaitingForPs5.size) _resumeMediaThumbs(); }).observe(_connDot, { attributes: true, attributeFilter: ['class'] });

const _thumbObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const imgEl = entry.target;
    const remote = imgEl.dataset.remote;
    if (!remote) continue;
    _thumbObserver.unobserve(imgEl);
    if (!_thumbCache.has(remote) && globalThis.chimeraConsoleConnected === false) { _waitForPs5(imgEl); continue; }

    if (_thumbCache.has(remote)) {
      _applyThumb(imgEl, _thumbCache.get(remote));
      continue;
    }
    if (_thumbFetching.has(remote)) continue;
    _thumbFetching.add(remote);
    _thumbQueued++;
    _updateThumbStatus();

    const thumbPromise = window.pork.mediaFetchThumb(remote);

    thumbPromise
      .then(thumbUrl => {
        _thumbCache.set(remote, thumbUrl);
        document.querySelectorAll(`.media-thumb-img[data-remote="${CSS.escape(remote)}"]`).forEach(el => {
          _applyThumb(el, thumbUrl);
        });
      })
      .catch(err => {
        const card = imgEl.closest('.media-card');
        const wrap = imgEl.closest('.media-card-thumb');
        wrap?.classList.add('thumb-error');
        // Show a retry button so the user isn't left with a silent `!`
        if (card && !card.querySelector('.btn-thumb-retry')) {
          const retryBtn = document.createElement('button');
          retryBtn.className = 'btn btn-sm btn-thumb-retry';
          retryBtn.title = err?.message || t('media.thumbs.failed');
          retryBtn.textContent = t('media.retry');
          retryBtn.addEventListener('click', () => {
            _thumbFetching.delete(remote);
            _thumbCache.delete(remote);
            _thumbQueued = Math.max(0, _thumbQueued - 1);
            _thumbDone   = Math.max(0, _thumbDone   - 1);
            retryBtn.remove();
            wrap?.classList.remove('thumb-error');
            const newSpin = document.createElement('div');
            newSpin.className = 'thumb-spin';
            const newLbl = document.createElement('div');
            newLbl.className = 'thumb-label'; newLbl.dataset.remote = remote;
            newLbl.textContent = t('media.waiting');
            wrap?.prepend(newLbl);
            wrap?.prepend(newSpin);
            imgEl.src = ''; imgEl.classList.remove('thumb-loaded'); imgEl.classList.add('thumb-loading');
            _thumbObserver.observe(imgEl);
          });
          card.querySelector('.media-card-body')?.prepend(retryBtn);
        }
      })
      .finally(() => {
        _thumbFetching.delete(remote);
        _thumbDone++;
        _updateThumbStatus();
      });
  }
}, { rootMargin: '200px', threshold: 0 });

function _applyThumb(imgEl, dataUrl) {
  imgEl.src = dataUrl;
  imgEl.classList.remove('thumb-loading');
  imgEl.classList.add('thumb-loaded');
  const spin = imgEl.parentElement?.querySelector('.thumb-spin');
  if (spin) spin.remove();
}

async function loadMedia() {
  const gameContext = consumeGameWorkspaceContext('media');
  if (gameContext) {
    _mediaSearch = gameContext;
    if ($('media-search')) $('media-search').value = gameContext;
  }
  try {
    const s = await window.pork.getSettings();
    if (s.mediaLocalPath) $('media-save-path').value = s.mediaLocalPath;
  } catch (_) {}
  if (window.pork.mediaCatalog) {
    try {
      const catalog = await window.pork.mediaCatalog();
      if (Array.isArray(catalog?.items)) {
        _mediaItems = catalog.items;
        const status = $('media-scan-status');
        if (catalog.scannedAt) {
          status.textContent = tf('media.catalog', '', { count: catalog.stats?.total || catalog.items.length, date: _fmtDate(catalog.scannedAt) }) + (catalog.stale ? t('media.catalogStale') : '');
          status.hidden = false;
        }
      }
    } catch (_) {}
  }
  try { await _refreshMediaCacheStatus(); } catch (_) {}
  try { await _loadImportedMedia(); } catch (_) {}
  renderMediaGrid();
}

function getFilteredMedia() {
  const filtered = _mediaItems.filter(item => {
    if (_mediaFilter !== 'all' && item.type !== _mediaFilter) return false;
    if (_mediaSearch) {
      const q = _mediaSearch.toLowerCase();
      return item.game_id.toLowerCase().includes(q) || item.filename.toLowerCase().includes(q);
    }
    return true;
  });
  filtered.sort((a, b) => {
    switch (_mediaSort) {
      case 'date-asc':  return (a.capturedAt || 0) - (b.capturedAt || 0);
      case 'size-desc': return b.size - a.size;
      case 'name-asc':  return a.filename.localeCompare(b.filename);
      default:          return (b.capturedAt || 0) - (a.capturedAt || 0); // date-desc
    }
  });
  return filtered;
}

// One page of cards at a time; the page was many screens long.
const MEDIA_PAGE = 24;
let _mediaShown = MEDIA_PAGE;
let _mediaShownFor = '';

// Game names for the cards, also when My games was not opened first: asked once, then the grid redraws.
const _mediaGameTitles = new Map();
let _mediaTitlesAsked = false;
function _loadMediaGameTitles() {
  if (_mediaTitlesAsked || state.games?.length || typeof window.pork.listLibraryTitles !== 'function') return;
  _mediaTitlesAsked = true;
  window.pork.listLibraryTitles({ limit: 2000, offset: 0 }).then(library => {
    for (const game of library?.items || []) if (game.title) _mediaGameTitles.set(game.game_id, game.title);
    if (_mediaGameTitles.size) renderMediaGrid();
  }, () => { _mediaTitlesAsked = false; });
}

function renderMediaGrid() {
  _loadMediaGameTitles();
  const grid  = $('media-grid');
  const empty = $('media-empty');
  const all   = _mediaItems;
  const shots = all.filter(i => i.type === 'screenshot');
  const clips = all.filter(i => i.type === 'clip');

  $('media-count-all').textContent         = all.length   || '';
  $('media-count-screenshots').textContent = shots.length || '';
  $('media-count-clips').textContent       = clips.length || '';

  const clipThumbBtn = $('btn-clip-thumbs');
  if (clipThumbBtn) {
    const missing = clips.filter(c => !_thumbCache.has(c.remotePath)).length;
    clipThumbBtn.style.display = clips.length ? '' : 'none';
    clipThumbBtn.title = missing
      ? tf('media.clipThumbs.title', '', { count: missing, cached: clips.length - missing })
      : t('media.clipThumbs.allCached');
  }

  const matching = getFilteredMedia();
  const shownFor = `${_mediaFilter}|${_mediaSearch}|${_mediaSort}`;
  if (shownFor !== _mediaShownFor) { _mediaShownFor = shownFor; _mediaShown = MEDIA_PAGE; }
  const visible = matching.slice(0, _mediaShown);
  grid.innerHTML = '';
  let more = $('media-more');
  if (!more) {
    more = document.createElement('button');
    more.id = 'media-more'; more.type = 'button'; more.className = 'btn media-more';
    more.addEventListener('click', () => { _mediaShown += MEDIA_PAGE; renderMediaGrid(); });
    grid.after(more);
  }
  const left = matching.length - visible.length;
  more.hidden = left <= 0;
  more.textContent = _mediaText('media.showMore', 'Show {count} more ({left} left)').replace('{count}', String(Math.min(MEDIA_PAGE, left))).replace('{left}', String(left));

  if (!visible.length) {
    empty.dataset.i18n = _mediaSearch ? 'library.workspace.noMedia' : 'media.emptyScan';
    empty.textContent = t(empty.dataset.i18n);
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  const iconMap = new Map((state.games || []).map(g => [g.game_id, g.prospero_icon_url || '']));
  const titleMap = new Map([..._mediaGameTitles, ...(state.games || []).filter(g => g.title).map(g => [g.game_id, g.title])]);

  for (const item of visible) {
    const card     = document.createElement('div');
    card.className = 'media-card';
    card.dataset.remote = item.remotePath;
    card.dataset.type   = item.type;

    const icon    = iconMap.get(item.game_id) || '';
    const iconHtml = icon
      ? `<img src="${escHtml(icon)}" class="media-card-game-icon" alt="" loading="lazy" data-image-error="hide">`
      : `<div class="media-card-game-icon-empty"></div>`;

    // Thumbnail area — real <img> for screenshots (lazy-loaded), styled placeholder for clips
    let thumbHtml;
    if (item.type === 'screenshot') {
      const cached = _thumbCache.get(item.remotePath);
      if (cached) {
        thumbHtml = `
          <div class="media-card-thumb type-screenshot media-thumb-wrap">
            <img src="${escHtml(cached)}" class="media-thumb-img thumb-loaded"
                 data-remote="${escHtml(item.remotePath)}" alt=""/>
          </div>`;
      } else {
        thumbHtml = `
          <div class="media-card-thumb type-screenshot media-thumb-wrap">
            <div class="thumb-spin"></div>
            <img src="" class="media-thumb-img thumb-loading"
                 data-remote="${escHtml(item.remotePath)}" alt=""/>
          </div>`;
      }
    } else {
      // Video clip — static WEBM badge + play overlay; no thumbnail download.
      const cachedClip = _thumbCache.get(item.remotePath);
      const clipImg = cachedClip
        ? `<img src="${escHtml(cachedClip)}" class="media-thumb-img thumb-loaded" data-remote="${escHtml(item.remotePath)}" alt=""/>`
        : `<div class="clip-type-badge">WEBM</div>`;
      thumbHtml = `
        <div class="media-card-thumb type-clip media-thumb-wrap">
          ${clipImg}
          <div class="clip-play-overlay">
            <svg viewBox="0 0 40 40" width="36" height="36" fill="none">
              <circle cx="20" cy="20" r="18" fill="rgba(0,0,0,.45)" stroke="rgba(255,255,255,.25)" stroke-width="1"/>
              <polygon points="16,13 30,20 16,27" fill="white" opacity=".9"/>
            </svg>
          </div>
        </div>`;
    }

    const cachedAsset = item.cache || (_mediaCacheStatus.entries || []).find(entry => entry.origin?.locator === item.remotePath && entry.kind === 'cached');
    const provenance = item.provenance || { type: 'remote', provider: 'ps5-ftp' };
    const originLabel = provenance.type === 'remote'
      ? _mediaText('media.cache.remote', 'Remote PS5')
      : provenance.type === 'imported' ? _mediaText('media.cache.imported', 'Imported original') : _mediaText('media.cache.generated', 'Generated');
    card.innerHTML = `
      ${thumbHtml}
      <div class="media-card-body">
        <div class="media-card-game">
          ${iconHtml}
          <span class="media-card-game-id" title="${escHtml(item.game_id)}">${escHtml(titleMap.get(item.game_id) || item.game_id)}</span>
        </div>
        <div class="media-card-filename" title="${escHtml(item.filename)}">${escHtml(item.filename)}</div>
        <div class="media-card-meta">
          <span class="media-card-size">${fmt(item.size)}</span>
          ${item.capturedAt ? `<span class="media-card-date" title="${chimeraDateTime(item.capturedAt)}">${_fmtDate(item.capturedAt)}</span>` : ''}
        </div>
        <div class="media-card-provenance"><span>${escHtml(originLabel)}</span><span>${escHtml(provenance.provider || '')}</span>${cachedAsset ? `<button class="btn-cache-pin" type="button" data-cache-pin="${escHtml(cachedAsset.id)}" data-pinned="${cachedAsset.pinned ? 'true' : 'false'}" aria-pressed="${cachedAsset.pinned ? 'true' : 'false'}">${cachedAsset.pinned ? _mediaText('media.cache.unpin', 'Unpin') : _mediaText('media.cache.pin', 'Pin cache')}</button>` : ''}</div>
        <div class="media-card-actions">
          ${item.type === 'clip'
            ? `<button class="btn btn-sm btn-accent btn-media-play"
                data-remote="${escHtml(item.remotePath)}"
                data-file="${escHtml(item.filename)}">${t('media.play')}</button>`
            : ''}
          <button class="btn btn-sm btn-media-dl"
            data-remote="${escHtml(item.remotePath)}"
            data-game="${escHtml(item.game_id)}"
            data-file="${escHtml(item.filename)}">${t('media.download')}</button>
          <button class="btn btn-sm btn-media-share"
            data-remote="${escHtml(item.remotePath)}"
            data-game="${escHtml(item.game_id)}"
            data-file="${escHtml(item.filename)}"
            data-type="${escHtml(item.type)}">${t('media.discord')}</button>
        </div>
      </div>`;
    grid.appendChild(card);

    // Register lazy loading — screenshots only; clips show a static WEBM badge.
    if (item.type === 'screenshot' && !_thumbCache.has(item.remotePath)) {
      const imgEl = card.querySelector('.media-thumb-img');
      if (imgEl) _thumbObserver.observe(imgEl);
    }
  }
}

window.addEventListener('chimera:time-format-changed', renderMediaGrid);

$('media-grid').addEventListener('click', async event => {
  const button = event.target.closest('[data-cache-pin]');
  if (!button || !window.pork.mediaCachePin) return;
  button.disabled = true;
  try {
    await window.pork.mediaCachePin(button.dataset.cachePin, button.dataset.pinned !== 'true');
    await _refreshMediaCacheStatus({ rerender: true });
  } catch (error) {
    setStatus(error.message, 'error');
    button.disabled = false;
  }
});

async function _clearMediaCache(options) {
  if (!window.pork.mediaCacheClear) return;
  const result = await window.pork.mediaCacheClear(options);
  _thumbCache.clear();
  await _refreshMediaCacheStatus({ rerender: true });
  setStatus(`${result.removed || 0} ${_mediaText('media.cache.cleared', 'cache assets cleared')}.`, 'ok');
}

$('btn-media-cache-expired').addEventListener('click', () => _clearMediaCache({ expiredOnly: true }).catch(error => setStatus(error.message, 'error')));
$('btn-media-cache-unpinned').addEventListener('click', async () => {
  const ok = await showConfirm(_mediaText('media.cache.clearConfirm', 'Clear all unpinned generated and cached media? Imported originals are never deleted.'));
  if (ok) await _clearMediaCache({});
});

$('btn-media-import').addEventListener('click', async () => {
  const button = $('btn-media-import');
  const status = $('media-import-status');
  const file = $('media-import-file').files?.[0];
  const titleId = $('media-import-title-id').value.trim().toUpperCase();
  const kind = $('media-import-kind').value;
  if (!file || !/^(CUSA|PPSA)\d{5}$/.test(titleId)) return setStatus(_mediaText('media.import.invalid', 'Select a file and valid title ID.'), 'error');
  button.disabled = true;
  try {
    const session = await window.pork.importUploadCreate([{ relativePath: file.name, size: file.size }]);
    const staged = session.files[0];
    let offset = 0;
    while (offset < file.size) {
      const chunk = file.slice(offset, Math.min(file.size, offset + 4 * 1024 * 1024));
      const progress = await window.pork.importUploadChunk(session.id, staged.id, offset, chunk, await _mediaSha256(chunk));
      offset = Number(progress.files[0].offset);
      status.textContent = `${Math.round(offset / file.size * 100)}%`;
    }
    const crop = $('media-import-crop').value === 'center' ? { x: 0.125, y: 0, width: 0.75, height: 1 } : { x: 0, y: 0, width: 1, height: 1 };
    await window.pork.mediaImportFinalize({ sessionId: session.id, fileId: staged.id, titleId, kind, crop: kind === 'cover' ? crop : null, preferred: kind === 'cover' && $('media-import-preferred').checked });
    status.textContent = _mediaText('media.import.done', 'Import complete.');
    $('media-import-file').value = '';
    $('media-import-file-name').textContent = '';
    await _loadImportedMedia();
  } catch (error) { status.textContent = plainTransportError(error.message); setStatus(plainTransportError(error.message), 'error'); }
  finally { button.disabled = false; }
});

$('media-imported-list').addEventListener('click', async event => {
  const button = event.target.closest('[data-preferred-cover]');
  if (!button || !window.pork.mediaImportPreferred) return;
  await window.pork.mediaImportPreferred(button.dataset.titleId, button.dataset.preferredCover);
  await _loadImportedMedia();
});

window.pork.on('media:clip-thumb:progress', ({ done, total, remote, state }) => {
  const label = remote ? remote.split('/').pop() : '';
  if (state === 'downloading') {
    _setThumbStatusMsg(tf('media.clipThumbs.downloading', '', { done, total, label }));
  } else if (state === 'extracting') {
    _setThumbStatusMsg(tf('media.clipThumbs.extracting', '', { done, total }));
  } else {
    if (done >= total) {
      const clips   = _mediaItems.filter(i => i.type === 'clip');
      const missing = clips.filter(c => !_thumbCache.has(c.remotePath)).length;
      _setThumbStatusMsg(`Done — fetched ${done} clip thumbnail${done !== 1 ? 's' : ''}${missing ? `, ${missing} still missing (partial download may not have contained a keyframe)` : ''}`);
      setTimeout(() => _setThumbStatusMsg(null), 8000);
      const clipThumbBtn = $('btn-clip-thumbs');
      if (clipThumbBtn) {
        clipThumbBtn.disabled    = false;
        clipThumbBtn.textContent = t('media.clipThumbs.button');
      }
      renderMediaGrid();
    } else {
      _setThumbStatusMsg(tf('media.clipThumbs.progress', '', { done, total }) + (state === 'failed' ? t('media.clipThumbs.lastFailed') : ''));
    }
  }
});

$('btn-clip-thumbs').addEventListener('click', async () => {
  const clips   = _mediaItems.filter(i => i.type === 'clip');
  const missing = clips.filter(c => !_thumbCache.has(c.remotePath));

  if (missing.length === 0) {
    setStatus(t('media.clipThumbs.allCached'), 'ok');
    return;
  }

  // Slow: each clip needs an FTP download and ffmpeg.
  const warnThreshold = 5;
  if (missing.length > warnThreshold) {
    const ok = await showConfirm(
      tf('media.clipThumbs.confirm', '', { count: missing.length })
    );
    if (!ok) return;
  }

  const btn = $('btn-clip-thumbs');
  btn.disabled    = true;
  btn.textContent = t('media.fetching');
  _setThumbStatusMsg(tf('media.clipThumbs.starting', '', { count: missing.length }));

  try {
    await window.pork.mediaFetchClipThumbs(missing.map(c => c.remotePath));
  } catch (err) {
    setStatus(t('media.clipThumbs.failed') + plainTransportError(err.message), 'error');
    _setThumbStatusMsg(null);
    btn.disabled    = false;
    btn.textContent = t('media.clipThumbs.button');
  }
});

async function runMediaScan(force = false) {
  const btn    = $('btn-media-scan');
  const forceBtn = $('btn-media-force-scan');
  const cancelBtn = $('btn-media-cancel-scan');
  const status = $('media-scan-status');
  btn.disabled = true;
  forceBtn.disabled = true;
  cancelBtn.hidden = !window.pork.mediaScanCancel;
  btn.textContent = force ? window.t('media.scan.full', 'Full scan…') : window.t('media.scan.running', 'Scanning…');
  status.textContent = t('media.connecting');
  status.hidden = false;

  try {
    const result = await window.pork.mediaScan({ force });
    const packet = Array.isArray(result) ? { items: result, stats: { total: result.length }, scan: { mode: 'full' }, delta: {} } : result;
    if (!Array.isArray(packet?.items)) throw new Error(t('media.scan.invalid'));
    _mediaItems = packet.items;
    const mode = packet.cached ? 'cache' : packet.scan?.mode === 'incremental' ? window.t('media.scan.incremental', 'incremental') : window.t('media.scan.fullMode', 'full');
    const delta = packet.delta || {};
    status.textContent = tf('media.scan.result', '', { count: _mediaItems.length, mode: mode === 'cache' ? t('media.scan.cacheMode') : mode, added: delta.added || 0, removed: delta.removed || 0, changed: delta.changed || 0 }) + (packet.scan?.reusedDirectories ? tf('media.scan.reused', '', { count: packet.scan.reusedDirectories }) : '') + (packet.scan?.errors?.length ? tf('media.scan.ftpErrors', '', { count: packet.scan.errors.length }) : '');
    status.style.color = '';
    try {
      const diskCache = await window.pork.mediaLoadClipThumbs();
      for (const [rp, du] of Object.entries(diskCache || {})) _thumbCache.set(rp, du);
    } catch (_) {}
    renderMediaGrid();
  } catch (e) {
    status.textContent = t('media.scan.failed') + plainTransportError(e.message);
    status.style.cssText += ';color:var(--red)';
    status.style.animationName = 'none';
  } finally {
    btn.disabled = false;
    forceBtn.disabled = false;
    cancelBtn.hidden = true;
    btn.textContent = t('media.scanNew');
  }
}

$('btn-media-scan').addEventListener('click', () => runMediaScan(false));
$('btn-media-force-scan').addEventListener('click', () => runMediaScan(true));
$('btn-media-cancel-scan').addEventListener('click', async event => { const actionTarget = event.currentTarget;
  actionTarget.disabled = true;
  try { await window.pork.mediaScanCancel(); $('media-scan-status').textContent = window.t('media.scan.cancelling', 'Cancelling scan…'); }
  catch (error) { setStatus(error.message, 'error'); }
  finally { actionTarget.disabled = false; }
});

window.pork.on('media:thumb:progress', ({ remotePath, state }) => {
  const labels = { downloading: t('media.downloading'), decoding: t('media.processing') };
  if (labels[state]) _setCardLabel(remotePath, labels[state]);
});

window.pork.on('media:scan:progress', ({ game_id, type, found, scannedDirectories, reusedDirectories }) => {
  const status = $('media-scan-status');
  if (!status.hidden) {
    status.textContent = tf(type === 'screenshot' ? 'media.scan.shots' : 'media.scan.clips', '', { count: found }) + (game_id ? ` (${game_id})` : '') + (scannedDirectories ? tf('media.scan.read', '', { count: scannedDirectories }) : '') + (reusedDirectories ? tf('media.scan.reused', '', { count: reusedDirectories }) : '');
  }
});

// Discord share progress; resolved paths ignore late events.
const _discordCompleted = new Set();

window.pork.on('media:discord:progress', ({ remotePath, state, pct, attempt, max }) => {
  if (_discordCompleted.has(remotePath)) return;
  const btn = document.querySelector(`.btn-media-share[data-remote="${CSS.escape(remotePath)}"]`);
  if (!btn) return;

  if (state === 'downloading') {
    btn.classList.remove('uploading');
    btn.textContent = pct != null ? tf('media.downloadingPct', '', { pct }) : t('media.downloading');
  } else if (state === 'converting') {
    btn.classList.remove('uploading');
    btn.textContent = pct != null ? tf('media.convertingPct', '', { pct }) : t('media.converting');
  } else if (state === 'uploading-video') {
    btn.classList.add('uploading');
    btn.style.setProperty('--upload-pct', `${pct ?? 0}%`);
    btn.textContent = pct != null ? tf('media.uploadingPct', '', { pct }) : t('gameDetail.uploading');
  } else if (state === 'retrying') {
    btn.classList.remove('uploading');
    btn.style.removeProperty('--upload-pct');
    btn.textContent = tf('media.retrying', '', { attempt, max });
  } else {
    btn.classList.remove('uploading');
    btn.style.removeProperty('--upload-pct');
    const labels = { sending: t('psn.sending'), uploading: t('gameDetail.uploading') };
    if (labels[state]) btn.textContent = labels[state];
  }
});

// Discord share thumbnail: patch the clip card at once.
window.pork.on('media:discord:thumb', ({ remotePath, dataUrl }) => {
  if (!remotePath || !dataUrl) return;
  _thumbCache.set(remotePath, dataUrl);
  // Find every clip card for this path and swap the background → actual thumb
  document.querySelectorAll(`.media-card[data-remote="${CSS.escape(remotePath)}"]`).forEach(card => {
    const wrap = card.querySelector('.media-card-thumb');
    if (!wrap) return;
    const badge = wrap.querySelector('.clip-type-badge');
    if (badge) badge.remove();
    let img = wrap.querySelector('.media-thumb-img');
    if (!img) {
      img = document.createElement('img');
      img.className  = 'media-thumb-img';
      img.alt        = '';
      img.dataset.remote = remotePath;
      wrap.insertBefore(img, wrap.firstChild);
    }
    img.src = dataUrl;
    img.classList.add('thumb-loaded');
    img.classList.remove('thumb-loading');
  });
});

$('btn-media-save-browse').addEventListener('click', async () => {
  const folder = await window.pork.selectFolder();
  if (!folder) return;
  $('media-save-path').value = folder;
  await window.pork.setSettings({ mediaLocalPath: folder });
});

$('btn-media-open-folder').addEventListener('click', () => {
  const folder = $('media-save-path').value;
  if (folder) window.pork.openShell(folder);
  else setStatus(t('media.noFolder'), 'error');
});

// Live update when main process falls back to a default path (e.g. configured drive missing)
window.pork.on('settings:updated', (patch) => {
  if (patch?.mediaLocalPath) {
    const el = $('media-save-path');
    if (el) el.value = patch.mediaLocalPath;
    setStatus(tf('media.folderMoved', '', { path: patch.mediaLocalPath }), 'ok');
  }
});

$('media-sort').addEventListener('change', e => {
  _mediaSort = e.target.value;
  renderMediaGrid();
});

document.querySelectorAll('[data-mfilter]').forEach(btn =>
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-mfilter]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    _mediaFilter = btn.dataset.mfilter;
    renderMediaGrid();
  })
);

$('media-search').addEventListener('input', () => {
  clearTimeout(_mediaSearchTimer);
  _mediaSearchTimer = setTimeout(() => {
    _mediaSearch = $('media-search').value.trim();
    renderMediaGrid();
  }, 250);
});

let _lightboxItem = null; // current { remotePath, game_id, filename }

function openLightbox(item) {
  _lightboxItem = item;
  const box  = $('media-lightbox');
  const img  = $('lightbox-img');
  const spin = $('lightbox-spinner');
  const meta = $('lightbox-meta');

  img.src = '';
  img.hidden = true;
  spin.hidden = false;
  meta.textContent = `${item.game_id} — ${item.filename}`;
  box.hidden = false;
  document.body.classList.add('lightbox-open');

  const cached = _thumbCache.get(item.remotePath);
  if (cached) {
    img.src = cached;
    img.hidden = false;
    spin.hidden = true;
  } else {
    window.pork.mediaFetchThumb(item.remotePath)
      .then(dataUrl => {
        _thumbCache.set(item.remotePath, dataUrl);
        if (_lightboxItem?.remotePath === item.remotePath) {
          img.src = dataUrl;
          img.hidden = false;
          spin.hidden = true;
        }
      })
      .catch(err => {
        spin.hidden = true;
        meta.textContent += ` — ${t('media.loadFailed')}${plainTransportError(err.message)}`;
      });
  }
}

function closeLightbox() {
  $('media-lightbox').hidden = true;
  document.body.classList.remove('lightbox-open');
  $('lightbox-img').src = '';
  _lightboxItem = null;
}

$('btn-lightbox-close').addEventListener('click', closeLightbox);
$('media-lightbox').addEventListener('click', e => {
  if (e.target === $('media-lightbox') || e.target.classList.contains('media-lightbox-backdrop')) closeLightbox();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('media-lightbox').hidden) closeLightbox();
});

$('btn-lightbox-dl').addEventListener('click', async () => {
  if (!_lightboxItem) return;
  const btn = $('btn-lightbox-dl');
  btn.disabled = true;
  btn.textContent = t('media.queued');
  try {
    await window.pork.mediaDownload({
      remotePath: _lightboxItem.remotePath,
      game_id:    _lightboxItem.game_id,
      filename:   _lightboxItem.filename,
    });
    setStatus(tf('media.queuedFile', '', { file: _lightboxItem.filename }), 'ok');
  } catch (err) {
    setStatus(err.message, 'error');
  } finally {
    setTimeout(() => { btn.disabled = false; btn.textContent = t('media.saveToPc'); }, 2000);
  }
});

$('media-grid').addEventListener('click', async e => {
  const shareBtn = e.target.closest('.btn-media-share');
  if (shareBtn) {
    shareBtn.disabled = true;
    shareBtn.textContent = t('media.preparing');
    try {
      const res = await window.pork.mediaDiscordSend({
        remotePath: shareBtn.dataset.remote,
        game_id:    shareBtn.dataset.game,
        filename:   shareBtn.dataset.file,
        type:       shareBtn.dataset.type,
      });
      _discordCompleted.add(shareBtn.dataset.remote);
      shareBtn.classList.remove('uploading');
      shareBtn.style.removeProperty('--upload-pct');
      shareBtn.textContent = t('media.sent');
      const detail = res?.url ? ` • ${res.url}` : '';
      setStatus(tf('media.shared', '', { file: shareBtn.dataset.file }) + detail, 'ok');
      setTimeout(() => {
        shareBtn.disabled = false;
        shareBtn.textContent = t('media.discord');
        _discordCompleted.delete(shareBtn.dataset.remote);
      }, 3000);
    } catch (err) {
      _discordCompleted.add(shareBtn.dataset.remote);
      shareBtn.classList.remove('uploading');
      shareBtn.style.removeProperty('--upload-pct');
      shareBtn.disabled = false;
      shareBtn.textContent = t('media.discord');
      _discordCompleted.delete(shareBtn.dataset.remote);
      setStatus(t('media.shareFailed') + plainTransportError(err.message), 'error');
    }
    return;
  }

  const dlBtn = e.target.closest('.btn-media-dl');
  if (dlBtn) {
    dlBtn.disabled = true;
    dlBtn.textContent = t('media.queued');
    try {
      await window.pork.mediaDownload({
        remotePath: dlBtn.dataset.remote,
        game_id:    dlBtn.dataset.game,
        filename:   dlBtn.dataset.file,
      });
      setStatus(tf('media.queuedFile', '', { file: dlBtn.dataset.file }), 'ok');
    } catch (err) {
      setStatus(err.message, 'error');
    }
    dlBtn.disabled = false;
    dlBtn.textContent = t('media.download');
    return;
  }

  const playBtn = e.target.closest('.btn-media-play');
  if (playBtn) {
    playBtn.disabled = true;
    playBtn.textContent = t('media.opening');
    try {
      await window.pork.mediaOpen(playBtn.dataset.remote);
    } catch (err) {
      setStatus(err.message, 'error');
    } finally {
      setTimeout(() => { playBtn.disabled = false; playBtn.textContent = t('media.play'); }, 1500);
    }
    return;
  }

  const card = e.target.closest('.media-card[data-type="screenshot"]');
  if (card && !e.target.closest('button')) {
    const remote   = card.dataset.remote;
    const mediaItem = _mediaItems.find(i => i.remotePath === remote);
    if (mediaItem) openLightbox(mediaItem);
  }
});

// The browser's own file control shows the browser language, so Chimera offers its own button.
$('btn-media-import-choose')?.addEventListener('click', () => $('media-import-file').click());
$('media-import-file')?.addEventListener('change', event => {
  $('media-import-file-name').textContent = event.target.files?.[0]?.name || '';
});
