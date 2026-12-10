let gamesSearchTimer;
let gamesRequestSequence = 0;
let gamesPageLoading = false;
let gamesQuery = '';
let gamesRenderContext = '';
const gamesRendered = new Map();
const quickConversions = new Map();
let gamesEnrichmentTimer;
let gamesConversionBatch = null;
function scheduleGamesEnrichment(sequence) {
  clearTimeout(gamesEnrichmentTimer);
  gamesEnrichmentTimer = setTimeout(() => { if (sequence === gamesRequestSequence) renderGames(); }, 40);
}
// Another console profile: the old cards (and their firmware tags) belong to the other PS5, so they go at
// once; older responses lose their generation.
function invalidateLibraryGames() {
  gamesRequestSequence++; state.games=[]; renderGames(); void loadGames();
}
// A reconnect or a finished scan: the cards stay until the new answer arrives (2026-11-20). Emptying the
// list made every scan or reconnect flash the empty state, jump to the top and decode every cover again.
function refreshLibraryGames() {
  void loadGames({ keepLength: true });
}
window.addEventListener?.('chimera:console-profile-changed',invalidateLibraryGames);
window.addEventListener?.('chimera:reconnected',refreshLibraryGames);
window.pork.on?.('console-profile:changed',invalidateLibraryGames);

function setGamesOptionalStatus(sequence, area, error = null) {
  if (sequence !== gamesRequestSequence) return;
  if (error) gamesOptionalErrors.set(area,true); else gamesOptionalErrors.delete(area);
  const anchor = $('games-request-status'); if (!anchor || typeof anchor.after !== 'function') return;
  let target = $('games-enrichment-status');
  if (!target) { target = document.createElement('p'); target.id = 'games-enrichment-status'; target.className = 'hint'; target.setAttribute('role','status'); anchor.after(target); }
  target.hidden = gamesOptionalErrors.size === 0;
  const areas = [...gamesOptionalErrors.keys()].map(key => window.t('games.enrichment.' + key,key)).join(', ');
  target.textContent = window.tf('games.enrichment.unavailable','Some details are unavailable ({areas}). Use Refresh to try again.',{ areas });
}
const gamesOptionalErrors = new Map();


async function loadGames({ append = false, keepLength = false } = {}) {
  if (append && gamesPageLoading) return;
  const sequence = ++gamesRequestSequence;
  gamesOptionalErrors.clear(); setGamesOptionalStatus(sequence,'library');
  gamesPageLoading = true;
  const requestStatus = $('games-request-status');
  if (requestStatus) { requestStatus.hidden = false; requestStatus.textContent = window.t('games.request.loading', 'Loading games…'); }
  const more = $('btn-games-load-more'); if (more) more.disabled = true;
  try {
    const query = JSON.stringify([state.search, state.platformFilter, state.firmwareFilter, state.sortCol, state.sortDir, state.filter]);
    append = append && gamesQuery === query;
    const offset = append ? state.games.length : 0;
    const limit = keepLength && !append ? Math.min(Math.max(160, state.games.length), 2000) : 160;
    const filter = { limit, offset, search: state.search, platform: state.platformFilter,
      // Platform counts only change with the query, so "Load more" does not ask for them again.
      firmware: state.firmwareFilter, sort: state.sortCol, direction: state.sortDir, includeCounts: !append };
    if (state.filter === 'installed' || state.filter === 'not_backed') filter.installed = true;
    if (state.filter === 'backed_up') filter.backed_up = true;
    if (state.filter === 'not_backed') filter.backed_up = false;
    if (state.filter === 'convertible') filter.convertible = true;
    const library = await window.pork.listLibraryTitles(filter);
    if (sequence !== gamesRequestSequence) return;
    gamesQuery = query;
    state.libraryPage = append && !library.platformCounts ? { ...library, platformCounts: state.libraryPage?.platformCounts } : library;
    state.games = append ? [...state.games, ...window.chimeraLibraryModel.items(library)] : window.chimeraLibraryModel.items(library);
    state.gameRenderLimit = state.games.length;
    if (window.document?.body.matches('.chimera-expert-mode')) window.pork.shadowMountStatus?.({ maxAgeMs: 120000 }).then(result => {
      if (sequence !== gamesRequestSequence) return;
      const byGame = new Map();
      for (const entry of (result.model?.entries || [])) {
        if (!entry.titleId) continue;
        const current = byGame.get(entry.titleId) || [];
        current.push(entry);
        byGame.set(entry.titleId, current);
      }
      state.games = state.games.map(game => {
        const matches = byGame.get(game.game_id) || [];
        if (!matches.length) return game;
        return { ...game, shadow_mount: {
          state: matches.some(entry => entry.state === 'installed') ? 'installed' : matches[0].state,
          sources: matches.length,
          experimental: matches.some(entry => entry.format?.support === 'experimental'),
          formats: [...new Set(matches.map(entry => entry.format?.id).filter(Boolean))],
        } };
      });
      setGamesOptionalStatus(sequence,'mount'); scheduleGamesEnrichment(sequence);
    }).catch(error => setGamesOptionalStatus(sequence,'mount',error));
    window.pork.hashGameSummary().then(summaries => {
      if (sequence !== gamesRequestSequence) return;
      _populateHashMaps(summaries);
      setGamesOptionalStatus(sequence,'hashes'); scheduleGamesEnrichment(sequence);
    }).catch(error => setGamesOptionalStatus(sequence,'hashes',error));
    renderGames();
    if (!append) window.dispatchEvent(new CustomEvent('chimera:library-updated'));
    if (requestStatus) requestStatus.hidden = true;
    for (const [area, work] of [['firmware',refreshFirmwareFilters],['queue',refreshConvQueuePanel],['health',refreshGameCatalogHealth]]) {
      void Promise.resolve().then(work).then(result => { if (result !== false) setGamesOptionalStatus(sequence,area); }).catch(error => setGamesOptionalStatus(sequence,area,error));
    }
    const conversionQueue = $('conv-queue-panel'), gamesPage = $('page-games');
    if (conversionQueue && gamesPage) gamesPage.append(conversionQueue);
  } catch (e) {
    if (sequence === gamesRequestSequence) {
      setStatus(e.message, 'error');
      if (requestStatus) { requestStatus.hidden = false; requestStatus.textContent = window.t('games.request.failed', 'Games could not be loaded. Use Refresh to retry.') + ' ' + plainTransportError(e.message); }
    }
  } finally {
    if (sequence === gamesRequestSequence) { gamesPageLoading = false; if (more) more.disabled = false; }
  }
}
async function refreshGameCatalogHealth() {
  const sequence = gamesRequestSequence;
  if (!window.pork.gameCatalogHealth || !$('game-catalog-health')) return;
  try {
    const health = await window.pork.gameCatalogHealth();
    if (sequence !== gamesRequestSequence) return false;
    $('catalog-health-complete').textContent = `${Number(health.complete || 0)} / ${Number(health.total || 0)}`;
    $('catalog-health-missing').textContent = String(Number(health.missing_metadata || 0));
    $('catalog-health-artwork').textContent = String(Number(health.missing_artwork || 0));
    const scan = health.scan || {};
    $('catalog-health-scan').textContent = scan.running ? 'Scanning…' : (scan.lastError || scan.result?.success === false ? window.t('games.health.incomplete', 'Not fully scanned') : window.t('games.health.ready', 'Ready'));
    $('catalog-health-scan-detail').textContent = scan.lastError
      ? plainTransportError(String(scan.lastError))
      : (scan.lastCompleted
        ? window.tf('games.health.lastScan', 'last scan {date}', { date: chimeraDateTime(scan.lastCompleted) })
        : window.t('games.health.interval', 'source check every 15 min'));
    setGamesOptionalStatus(sequence,'health'); return true;
  } catch (error) { setGamesOptionalStatus(sequence,'health',error); return false; }
}

window.pork.on('local:scan:started', refreshGameCatalogHealth);
window.pork.on('local:scan:complete', refreshLibraryGames);
window.pork.on('prospero:queue:done', refreshGameCatalogHealth);

function gamePlatform(game) {
  const explicit = String(game?.platform || '').toLowerCase();
  if (explicit === 'ps4' || explicit === 'ps5') return explicit;
  const identity = [
    game?.game_id,
    game?.content_id,
    game?.prospero_content_id,
  ].filter(Boolean).join(' ').toUpperCase();
  if (/CUSA\d{5}/.test(identity)) return 'ps4';
  if (/PPSA\d{5}/.test(identity)) return 'ps5';
  return 'unknown';
}

// width asks the server for a small copy (see artwork-thumbnails.js); the full picture is for the detail view.
function versionedArtworkUrl(url, fetchedAt, width = 0) {
  const source = String(url || '');
  if (!source.startsWith('/pork-cache/')) return source;
  const revision = Number(fetchedAt || 0);
  const query = [revision > 0 ? `v=${Math.trunc(revision)}` : '', width > 0 ? `w=${width}` : ''].filter(Boolean).join('&');
  return query ? `${source}?${query}` : source;
}

function disconnectedDriveLabels(game) {
  const labels = [];
  for (const copy of [...(Array.isArray(game?.localCopies) ? game.localCopies : []), ...(Array.isArray(game?.consoleInstalls) ? game.consoleInstalls : [])]) {
    const device = copy.device || copy.storageDevice || copy.volume?.device || {};
    const states = [device.availabilityState, copy.volume?.availabilityState, copy.availabilityState].map(value=>String(value||'').toLowerCase());
    if (!states.some(value=>['unavailable', 'disconnected', 'offline', 'missing'].includes(value))) continue;
    labels.push(device.friendlyLabel || device.displayName || device.label || device.stableFingerprint || copy.volume?.stableVolumeKey || 'external drive');
  }
  return [...new Set(labels.map(String))];
}

function renderGamePlatformFilters() {
  const counts = state.libraryPage?.platformCounts || { all: state.games.length, ps4: 0, ps5: 0, unknown: 0 };
  if (!state.libraryPage?.platformCounts) for (const game of state.games) counts[gamePlatform(game)] += 1;
  for (const platform of Object.keys(counts)) {
    const count = $(`games-platform-count-${platform}`);
    if (count) count.textContent = String(counts[platform]);
  }
  document.querySelectorAll('[data-game-platform]').forEach(button => {
    const platform = button.dataset.gamePlatform;
    const active = platform === state.platformFilter;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
    if (platform === 'unknown') button.hidden = counts.unknown === 0 && !active;
  });
}

function getFilteredGames() {
  return state.games;
}

function updateGameConversionControls() {
  const bulk = $('btn-games-convert-all');
  if (bulk) {
    bulk.disabled = Boolean(gamesConversionBatch) || state.filter !== 'convertible' || !state.games.length;
    bulk.setAttribute('aria-busy', String(Boolean(gamesConversionBatch)));
  }
  for (const button of document.querySelectorAll('[data-action="quick-convert"]')) {
    const id = button.dataset.id;
    const busy = Boolean(gamesConversionBatch?.ids.has(id) || quickConversions.has(id));
    button.disabled = busy || button.dataset.conversionUnavailable === 'true';
    button.setAttribute('aria-busy', String(busy));
  }
}

function quickConvertGame(titleId, explain = true) {
  const existing = quickConversions.get(titleId);
  if (existing) return existing;
  const promise = Promise.resolve().then(async () => {
    const available = (await window.pork.ps5NativeFolderSources(titleId) || []).filter(item => item.eligible);
    const folders = available.filter(item => item.kind !== 'archive');
    const candidates = folders.length ? folders : available;
    const choice = candidates.length === 1 ? candidates[0] : null;
    const candidatesBackports = choice?.backports || [];
    const recommended = candidatesBackports.filter(item => item.recommended);
    if (!choice || candidatesBackports.length && recommended.length !== 1) { if (explain) await openInstallModal(titleId, 'build'); return false; }
    const job = await window.pork.ps5NativeFolderConvert({ titleId, copyId: choice.copyId, sourceKey: choice.sourceKey, ...(recommended.length ? { backportKey: recommended[0].key } : {}) });
    if (job?.status === 'package_blocked' || job?.status === 'failed') {
      return false;
    }
    return true;
  }).finally(() => {
    quickConversions.delete(titleId);
    updateGameConversionControls();
  });
  quickConversions.set(titleId, promise);
  updateGameConversionControls();
  return promise;
}

function startGamesConversionBatch() {
  if (gamesConversionBatch) return gamesConversionBatch.promise;
  if (state.filter !== 'convertible') return;
  const ids = new Set(state.games.map(game => game.game_id).filter(Boolean));
  if (!ids.size) return;

  const promise = Promise.resolve().then(async () => {
    let queued = 0;
    let skipped = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        if (await quickConvertGame(id, false)) queued++;
        else skipped++;
      } catch {
        failed++;
      }
    }
    const summary = [window.tf('games.convert.queuedCount', undefined, { count: queued })];
    if (skipped) summary.push(window.tf('games.convert.skippedCount', undefined, { count: skipped }));
    if (failed) summary.push(window.tf('games.convert.failedCount', undefined, { count: failed }));
    showToast(summary.join(' '), queued ? (skipped || failed ? 'info' : 'ok') : 'error');
  }).finally(() => {
    gamesConversionBatch = null;
    updateGameConversionControls();
  });
  gamesConversionBatch = { ids, promise };
  updateGameConversionControls();
  return promise;
}

function renderGames() {
  renderGamePlatformFilters();
  const allGames = getFilteredGames();
  const list  = allGames.slice(0, state.gameRenderLimit);
  const tbody = $('games-tbody');
  const grid = $('games-grid');
  const tableWrap = $('games-table-wrap');
  const empty = $('games-empty');
  const emptyDetail = $('games-empty-detail');
  const emptyScan = $('btn-games-empty-scan');
  const emptyReset = $('btn-games-empty-reset');
  const loadMore = $('btn-games-load-more');
  const resultCount = $('games-result-count');
  const filtersActive = Boolean(
    (
      state.search ||
      state.filter !== 'all' ||
      state.platformFilter !== 'all' ||
      state.firmwareFilter !== 'all'
    )
  );

  const context = JSON.stringify([gamesQuery, state.gameView, window.i18n?.current]);
  if (gamesRenderContext !== context) {
    tbody.innerHTML = ''; grid.innerHTML = ''; gamesRendered.clear(); gamesRenderContext = context;
  }
  const visibleIds = new Set(list.map(game => game.game_id));
  for (const [id, entry] of gamesRendered) if (!visibleIds.has(id)) { entry.node.remove(); gamesRendered.delete(id); }
  empty.hidden = allGames.length !== 0;
  emptyDetail.textContent = filtersActive
    ? window.t('games.empty.filtered', 'No games match the selected platform and filters.')
    : window.t('games.empty.detail', 'Connect your PS5 and scan it, or scan your own folders.');
  emptyScan.hidden = filtersActive;
  emptyScan.textContent = state.connected ? window.t('games.scanPs5', '↻ Scan PS5') : window.t('games.scanSources', '↻ Scan source folders');
  emptyReset.hidden = !filtersActive;
  grid.hidden = !allGames.length || state.gameView !== 'grid';
  tableWrap.hidden = !allGames.length || state.gameView !== 'table';
  loadMore.hidden = state.libraryPage ? !state.libraryPage.hasMore : list.length >= allGames.length;
  resultCount.textContent = allGames.length
    ? window.tf('games.resultCount', '{visible} of {total}', { visible: list.length, total: state.libraryPage?.total ?? allGames.length })
    : '';
  document.querySelectorAll('[data-game-view]').forEach(button => {
    const active = button.dataset.gameView === state.gameView;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });

  for (const g of list) {
    const previous = gamesRendered.get(g.game_id);
    const signature = JSON.stringify([g, state.filter, _gameHashSummary.get(g.game_id)]);
    if (previous?.signature === signature) continue;
    const patchesOnly = !window.chimeraLibraryModel.hasLocalCopy(g) && g.backup_count === 0 && g.backpork_count > 0;
    const _hs = _gameHashSummary.get(g.game_id);
    const hashTag = _hs
      ? _hs.community_mismatch
        ? `<span class="s-tag s-hash-fail" title="${escHtml(window.t('games.hash.failTitle'))}">⚠ ${escHtml(window.t('games.hash.fail'))}</span>`
        : _hs.community_matches > 0
          ? `<span class="s-tag s-hash-ok" title="${escHtml(window.tf('games.hash.verifiedTitle', undefined, { matches: _hs.community_matches, total: _hs.hash_count }))}">✓ ${escHtml(window.t('games.hash.verified'))}</span>`
          : `<span class="s-tag s-hash-local" title="${escHtml(window.tf('games.hash.localTitle', undefined, { total: _hs.hash_count }))}">⧭ ${escHtml(window.t('games.hash.local'))}</span>`
      : '';
    // Only a firmware state that asks something of the owner is shown; "unknown" and "minimum met"
    // were on nearly every card and said nothing (owner, 2026-11-11). Detail still shows every state.
    const firmwareWorthShowing = g.firmware?.needsBackport === true || g.firmware?.labelKey === 'games.firmware.mixed';
    const firmwareTag = g.firmware?.labelKey && firmwareWorthShowing ? `<span class="s-tag ${g.firmware.needsBackport ? 's-warn' : 's-num'}" title="${escHtml(window.t('games.firmware.scope')+'\n'+g.firmware.details)}">${escHtml(window.t(g.firmware.labelKey))}</span>` : '';
    const fwLabels = (g.firmware_labels || '').split(',').filter(Boolean);
    const patchedTag = fwLabels.length
      ? `<span class="s-tag s-patched" title="${escHtml(window.t('games.backportedFor', 'Backported for'))}: ${escHtml(fwLabels.join(', '))}">&#x1F527; ${escHtml(fwLabels.join(', '))}</span>`
      : '';
    const shadowTag = g.shadow_mount
      ? `<span class="s-tag ${g.shadow_mount.state === 'installed' ? 's-backed' : 's-warn'}" title="ShadowMount: ${escHtml(window.tf('games.mount.sources', '', { count: g.shadow_mount.sources }))} · ${escHtml((g.shadow_mount.formats || []).join(', ') || window.t('games.mount.unknownFormat', 'unknown format'))}${g.shadow_mount.experimental ? ' · ' + escHtml(window.t('games.mount.experimental', 'experimental format')) : ''}">&#9673; Mount ${escHtml(window.t('games.mount.state.' + g.shadow_mount.state, g.shadow_mount.state))}</span>`
      : '';
    const variantTag = g.regional_variants?.length
      ? `<span class="s-tag s-num" title="${escHtml(g.regional_variants.map(item => `${item.titleId}${item.region ? ` (${item.region})` : ''}`).join(' · '))}">${g.regional_variants.length} ${escHtml(g.regional_variants.length === 1 ? window.t('games.region', 'region') : window.t('games.regions', 'regions'))}</span>`
      : '';
    const platform = gamePlatform(g);
    const platformLabel = platform === 'unknown'
      ? window.t('games.platform.unknown', 'Unknown')
      : platform.toUpperCase();
    const platformTag = `<span class="s-tag s-platform-${platform}">${escHtml(platformLabel)}</span>`;
    const requiredDrives = disconnectedDriveLabels(g);
    const requiredDriveTag = requiredDrives.length
      ? `<span class="s-tag s-warn s-required-drive" title="${escHtml(window.t('games.requiredDrive.title', 'Reconnect the named drive to access this copy'))}">${escHtml(window.t('games.requiredDrive', 'Needs drive'))}: ${escHtml(requiredDrives.join(', '))}</span>`
      : '';
    const statusHtml = `<div class="game-status-col">
      ${platformTag}
      ${requiredDriveTag}
      ${firmwareTag}
      ${window.chimeraLibraryModel.isInstalled(g) ? `<span class="s-tag s-installed" title="${escHtml(window.t('games.status.installedTitle', 'Currently installed on the PS5'))}">${escHtml(window.t('games.status.installed', 'Installed'))}</span>` : ''}
      ${!window.chimeraLibraryModel.isInstalled(g) && Number(g.availability?.unavailableInstallCount || 0) > 0 ? `<span class="s-tag s-warn" title="${escHtml(window.t('games.status.driveDisconnectedTitle'))}">${escHtml(window.t('games.status.driveDisconnected', 'Drive not connected'))}</span>` : ''}
      ${window.chimeraLibraryModel.needsProtection(g) ? `<span class="s-tag s-warn">${escHtml(window.t('games.card.noBackup', 'Backup missing'))}</span>` : ''}
      ${patchesOnly ? `<span class="s-tag s-warn" title="${escHtml(window.t('games.status.patchesOnlyTitle'))}">${escHtml(window.t('games.status.patchesOnly', 'Patches only'))}</span>` : ''}
      ${patchedTag}
      ${shadowTag}
      ${hashTag}
      ${variantTag}
    </div>`;
    const displayTitle = g.prospero_name || g.title || g.game_id;
    const coverUrl = g.prospero_cover_url || '';
    const renderedCoverUrl = versionedArtworkUrl(coverUrl, g.cover_fetched_at, state.gameView === 'grid' ? 360 : 120);
    const iconUrl = g.prospero_icon_url || '';
    const localIcon = g.metadata?.localIconUrl || g.metadata?.consoleIconUrl || '';
    const iconFallback = iconUrl && iconUrl !== coverUrl ? ` data-fallback-src="${escHtml(iconUrl)}"` : '';
    const coverPlaceholder = `<div class="game-card-cover-fallback" hidden><span>${escHtml(platformLabel)}</span><strong>${escHtml(displayTitle)}</strong><small>${escHtml(g.game_id)}</small></div>`;
    const cover = renderedCoverUrl
      ? `<div class="game-card-cover-case has-native-cover">
           <img src="${escHtml(renderedCoverUrl)}" class="game-card-cover" alt="${escHtml(displayTitle)}" loading="lazy" decoding="async" data-image-error="fallback"${iconFallback}>
           ${coverPlaceholder}
         </div>`
      : iconUrl
      ? `<img src="${escHtml(iconUrl)}" class="game-card-cover game-card-artwork-fallback" alt="${escHtml(displayTitle)}" loading="lazy" decoding="async" data-image-error="fallback"${localIcon && localIcon !== iconUrl ? ` data-fallback-src="${escHtml(localIcon)}"` : ''}>${coverPlaceholder}`
      : `<div class="game-card-cover-fallback is-visible" aria-label="${escHtml(window.t?.('games.coverMissing', 'Cover unavailable') || 'Cover unavailable')}"><span>${escHtml(platformLabel)}</span><strong>${escHtml(displayTitle)}</strong><small>${escHtml(g.game_id || '?')}</small></div>`;
    // Grid cards show one state, picked by what matters most, below the cover so the art stays clean;
    // the list view keeps every detail.
    const installedOnPs5 = window.chimeraLibraryModel.isInstalled(g);
    const cardState = _hs?.community_mismatch ? ['danger', window.t('games.card.checkFailed', 'Check failed')]
      : window.chimeraLibraryModel.needsProtection(g) ? ['warn', window.t('games.card.noBackup', 'Backup missing')]
      : requiredDrives.length ? ['warn', window.t('games.requiredDrive', 'Needs drive')]
      : patchesOnly ? ['neutral', window.t('games.status.patchesOnly', 'Patches only')] : null;
    const cardMeta = [installedOnPs5 && cardState ? window.t('games.card.onPs5', 'On your PS5') : '', g.prospero_publisher].filter(Boolean).join(' · ');
    const hasCopy = window.chimeraLibraryModel.hasLocalCopy(g);
    const ps4 = /^CUSA\d{5}$/.test(g.game_id);
    const packageAction = /^(?:CUSA|PPS[AB])\d{5}$/.test(g.game_id) ? window.chimeraTitleWorkspace?.packageActions(g) : null;
    const journey = window.chimeraLibraryModel.journey(g, { ...packageAction, missingDrive: requiredDrives.length > 0, connected: state.connected });
    const [stateTone, stateLabel] = cardState || [journey.phase === 'installed' ? 'ok' : 'neutral', window.t('library.journey.' + journey.phase)];
    const detailsLabel = window.tf('games.detailsFor', '', { title: displayTitle });
    let rendered;
    const actionName = state.filter === 'convertible' ? 'quick-convert' : journey.next === 'build' ? (ps4 ? 'ps4-build' : 'convert') : journey.next === 'install' || !packageAction && hasCopy ? 'install' : 'details';
    const actionDisabled = actionName === 'details';
    const actionLabel = window.t(actionName === 'install' ? 'install.plan.install' : 'games.convert.create');
    if (state.gameView === 'grid') {
    const card = document.createElement('article');
    card.className = 'game-card';
    card.dataset.id = g.game_id;
    if (g.id != null) card.dataset.titlePk = g.id;
    card.dataset.platform = platform;
    card.style.setProperty('--card-hue', String(titleHue(g.game_id)));
    card.innerHTML = `
      <div class="game-card-art">${cover}
        <div class="game-card-actions">
          <button type="button" class="btn btn-sm game-card-open" data-game-detail data-action="open" data-id="${escHtml(g.game_id)}" aria-label="${escHtml(detailsLabel)}">${escHtml(window.t('games.card.details', 'Details'))}<span aria-hidden="true"> ↗</span></button>
          ${patchesOnly || actionDisabled ? '' : `<button type="button" class="btn btn-sm btn-accent" data-action="${actionName}" data-id="${escHtml(g.game_id)}">${escHtml(actionLabel)}</button>`}
        </div>
      </div>
      <div class="game-card-body">
        <div class="game-card-heading">
          <strong title="${escHtml(`${displayTitle} · ${g.game_id}`)}">${escHtml(displayTitle)}</strong>
        </div>
        <div class="game-card-tags"><span class="game-card-platform">${escHtml(platformLabel)}</span><span class="game-card-state is-${stateTone}">${escHtml(stateLabel)}</span></div>
        ${cardMeta ? `<span class="game-card-meta">${escHtml(cardMeta)}</span>` : ''}
        ${firmwareTag}
      </div>`;
    const nativeCover = card.querySelector('.game-card-cover-case.has-native-cover .game-card-cover');
    if (nativeCover) {
      const applyNaturalCoverRatio = () => {
        const width = nativeCover.naturalWidth;
        const height = nativeCover.naturalHeight;
        const ratio = height > 0 ? width / height : 0;
        if (!nativeCover.classList.contains('is-fallback-artwork') && width >= 160 && height >= 240 && ratio >= 0.52 && ratio <= 0.86) {
          card.style.setProperty('--game-cover-ratio', `${width} / ${height}`);
        }
      };
      if (nativeCover.complete) applyNaturalCoverRatio();
      else nativeCover.addEventListener('load', applyNaturalCoverRatio, { once: true });
    }
    rendered = card;
    } else {
    const rowMetadata = [g.prospero_publisher, g.prospero_region].filter(Boolean).join(' · ');
    const tr = document.createElement('tr');
    tr.className = 'game-row';
    tr.dataset.id = g.game_id;
    if (g.id != null) tr.dataset.titlePk = g.id;
    if (patchesOnly) tr.classList.add('game-row-patches-only');
    tr.innerHTML = `
      <td>
        <div class="game-title-cell">
          ${renderedCoverUrl || g.prospero_icon_url
            ? `<img src="${escHtml(renderedCoverUrl || g.prospero_icon_url)}" class="game-row-icon${renderedCoverUrl ? ' is-portrait' : ''}" alt="${escHtml(window.t('games.coverFor', 'Cover for'))} ${escHtml(g.prospero_name || g.title || g.game_id)}" loading="lazy" decoding="async" data-image-error="fallback"${renderedCoverUrl && g.prospero_icon_url ? ` data-fallback-src="${escHtml(g.prospero_icon_url)}"` : ''}>`
            : '<div class="game-row-icon game-row-icon-empty"></div>'}
          ${renderedCoverUrl || g.prospero_icon_url ? '<div class="game-row-icon game-row-icon-empty" hidden></div>' : ''}
          <span class="game-title-copy">
            <button type="button" class="game-row-open" data-action="open" data-id="${escHtml(g.game_id)}" aria-label="${escHtml(detailsLabel)}">${escHtml(displayTitle)}</button>
            ${rowMetadata ? `<small>${escHtml(rowMetadata)}</small>` : ''}
          </span>
        </div>
      </td>
      <td><code>${escHtml(g.game_id)}</code></td>
      <td>${escHtml(g.version || g.prospero_version || '—')}</td>
      <td>${g.backup_size ? fmt(g.backup_size) : (g.size ? fmt(g.size) : (g.prospero_size || '—'))}</td>
      <td>${renderFwPills(g.firmware_labels)}</td>
      <td>${statusHtml}</td>
      <td class="game-actions-cell">
        ${patchesOnly
          ? `<span class="patches-only-hint" title="${escHtml(window.t('games.noBackupDetail', 'No game backup was found.'))}">&#9888; ${escHtml(window.t('games.noBackup', 'No game backup'))}</span>`
          : actionName === 'details' ? '' : `<button class="btn btn-sm btn-teal" data-action="${actionName}" data-id="${escHtml(g.game_id)}">
          &#11014; ${escHtml(actionLabel)}
        </button>
        ${packageAction ? '' : `<button class="btn btn-sm" data-action="convert" data-id="${escHtml(g.game_id)}" title="${escHtml(window.t('games.convertTitle', 'Convert the game and optionally upload it to the PS5'))}">
          &#9881; ${escHtml(window.t('games.convert', 'Convert'))}
        </button>`}`
        }
        <button class="btn btn-sm" data-action="metadata" data-id="${escHtml(g.game_id)}" title="${escHtml(window.t('games.metadataEditTitle', 'Edit game details'))}">${escHtml(window.t('games.metadataEdit', 'Metadata'))}</button>
      </td>`;
    rendered = tr;
    }
    if (previous) previous.node.replaceWith(rendered);
    else (state.gameView === 'grid' ? grid : tbody).appendChild(rendered);
    gamesRendered.set(g.game_id, { signature, node: rendered });
  }

  // Opening the PS5 workspace is not an installation. Its preflight explains unavailable services;
  // local conversion also works with the console off. Actual dispatch retains its own gates.
  async function installFromCard(titleId, titlePk) {
    const plan = typeof window.pork.installRoute === 'function' ? await window.pork.installRoute({ titleId }).catch(() => null) : null;
    if (plan?.route === 'ps5-package' || plan?.route === 'build-then-install') {
      await openInstallModal(titleId, plan.route === 'build-then-install' ? 'build' : 'pfs', null, titlePk);
      return;
    }
    if (/^PPS[AB]\d{5}$/.test(titleId)) { await openInstallModal(titleId, 'pkg', null, titlePk); return; }
    await openModal(titleId, titlePk);
    if (plan?.route === 'ps4-package' && state.currentGame?.game_id === titleId && (titlePk == null || Number(state.currentGame.id) === Number(titlePk))) await openPs4PackageWorkspace(null, 'install');
  }

  const handleLibraryClick = async e => {
    const btn = e.target.closest('[data-action]');
    if (btn) {
      const titlePk = btn.closest('.game-card, .game-row')?.dataset.titlePk;
      try {
        if (btn.dataset.action === 'install') {
          await installFromCard(btn.dataset.id, titlePk);
        } else if (['convert', 'quick-convert'].includes(btn.dataset.action)) {
          await openInstallModal(btn.dataset.id, 'build', null, titlePk);
        } else if (btn.dataset.action === 'ps4-build') {
          await openModal(btn.dataset.id, titlePk);
          if (state.currentGame?.game_id === btn.dataset.id && (titlePk == null || Number(state.currentGame.id) === Number(titlePk))) await openPs4PackageWorkspace(null, 'build');
        } else if (btn.dataset.action === 'open' || btn.dataset.action === 'details') {
          await openModal(btn.dataset.id, titlePk);
        } else if (btn.dataset.action === 'metadata') {
          await editGameMetadata(btn.dataset.id);
        }
      } catch (error) {
        setStatus(error.message, 'error');
        toastError(error, 9000);
      }
      return;
    }
    const item = e.target.closest('[data-id].game-row, [data-id].game-card');
    if (item) openModal(item.dataset.id, item.dataset.titlePk);
  };
  tbody.onclick = handleLibraryClick;
  grid.onclick = handleLibraryClick;
  window.i18n?.apply(grid);
  window.i18n?.apply(tbody);
  updateGameConversionControls();
}

async function editGameMetadata(gameId) {
  await window.ChimeraModuleLoader.ensureForPage('game-metadata-editor');
  return window.ChimeraGameMetadataEditor.open(gameId);
}

$('btn-games-convert-all')?.addEventListener('click', startGamesConversionBatch);

// Sorting
document.querySelectorAll('#games-table th[data-col]').forEach(th => {
  th.tabIndex = 0;
  th.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); th.click(); } });
  th.addEventListener('click', () => {
    if (state.sortCol === th.dataset.col) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
    else { state.sortCol = th.dataset.col; state.sortDir = 'asc'; }
    chimeraPreferences.setItem('chimera.games.sortCol', state.sortCol);
    chimeraPreferences.setItem('chimera.games.sortDir', state.sortDir);
    document.querySelectorAll('#games-table th[data-col]').forEach(header => header.setAttribute('aria-sort', header.dataset.col === state.sortCol ? state.sortDir === 'asc' ? 'ascending' : 'descending' : 'none'));
    loadGames();
  });
});

// Filter buttons
document.querySelectorAll('.fbtn').forEach(btn =>
  btn.addEventListener('click', () => {
    document.querySelectorAll('.fbtn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.filter = btn.dataset.filter;
    state.gameRenderLimit = 160;
    chimeraPreferences.setItem('chimera.games.filter', state.filter);
    loadGames();
  })
);

document.querySelectorAll('[data-game-platform]').forEach(button => {
  button.addEventListener('click', () => {
    state.platformFilter = ['ps4', 'ps5', 'unknown'].includes(button.dataset.gamePlatform)
      ? button.dataset.gamePlatform
      : 'all';
    state.gameRenderLimit = 160;
    chimeraPreferences.setItem('chimera.games.platform', state.platformFilter);
    loadGames();
  });
});

$('games-search').addEventListener('input', e => {
  state.search = e.target.value;
  state.gameRenderLimit = 160;
  clearTimeout(gamesSearchTimer);
  ++gamesRequestSequence;
  gamesPageLoading = true;
  const more = $('btn-games-load-more'); if (more) more.disabled = true;
  gamesSearchTimer = setTimeout(() => loadGames(), 180);
});

document.querySelectorAll('[data-game-view]').forEach(button => {
  button.addEventListener('click', () => {
    state.gameView = button.dataset.gameView === 'table' ? 'table' : 'grid';
    chimeraPreferences.setItem('chimera.games.view', state.gameView);
    renderGames();
  });
});

$('btn-games-load-more')?.addEventListener('click', () => {
  loadGames({ append: true });
});

$('btn-games-empty-scan')?.addEventListener('click', () => $(state.connected ? 'btn-scan' : 'btn-rescan-game-sources')?.click());
$('btn-games-empty-reset')?.addEventListener('click', () => {
  state.search = '';
  state.filter = 'all';
  state.platformFilter = 'all';
  state.firmwareFilter = 'all';
  state.gameRenderLimit = 160;
  $('games-search').value = '';
  chimeraPreferences.setItem('chimera.games.filter', 'all');
  chimeraPreferences.setItem('chimera.games.platform', 'all');
  document.querySelectorAll('.fwbtn').forEach(button => {
    button.classList.toggle('active', button.dataset.fw === 'all');
  });
  loadGames();
});

document.querySelectorAll('.fbtn').forEach(button => {
  button.classList.toggle('active', button.dataset.filter === state.filter);
});

window.addEventListener('chimera:language-changed', () => renderGames());
