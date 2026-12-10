// ── Connection state
function setConnected(on) {
  state.connected = on;
  globalThis.chimeraConsoleConnected = on;
  const dot   = $('conn-dot');
  const label = $('conn-label');
  const badge = $('dash-conn-badge');
  const shellHealth = $('chimera-shell-health');
  const shellHealthLabel = $('chimera-shell-health-label');
  const tr = (key, fallback) => typeof window.t === 'function' ? window.t(key, fallback) : fallback;

  dot.className   = `dot ${on ? 'green' : 'red'}`;
  label.textContent = on ? tr('connection.connected') : tr('connection.disconnected');
  badge.textContent = on ? tr('connection.online') : tr('connection.offline');
  badge.className   = `badge ${on ? 'badge-green' : 'badge-red'}`;
  if (shellHealth) {
    shellHealth.classList.toggle('is-online', on);
    shellHealth.classList.toggle('is-offline', !on);
  }
  if (shellHealthLabel) {
    shellHealthLabel.textContent = on
      ? tr('connection.ftpConnected')
      : tr('connection.disconnected');
    shellHealthLabel.dataset.i18n = on ? 'connection.ftpConnected' : 'connection.disconnected';
  }

  $('btn-connect').disabled    = on;
  $('btn-disconnect').disabled = !on;
  $('btn-scan').disabled       = !on;

  // Removing from the PS5 needs a connection and a stored location.
  const deleteBtn  = $('btn-manage-delete-ps5');
  if (deleteBtn) deleteBtn.disabled = !on || !state.currentGame?.ftp_path;
}

// ── Dashboard
let lastHomeReadiness = null;
let dashboardState = 'loading';

// Several places ask for the dashboard at start and on connection changes (2026-11-20: five reads went
// out twice and settings three times on one page load). A call during a load waits for it and gets at
// most one fresh load afterwards.
let dashboardLoad = null;
let dashboardAgain = false;
let dashboardReadAt = 0;
function loadDashboard({ fresh = false } = {}) {
  if (dashboardLoad) { dashboardAgain ||= fresh; return dashboardLoad; }
  // A call right after a finished load (the start sequence) reuses that answer; work that just changed
  // something asks for a fresh read.
  if (!fresh && dashboardState === 'ready' && Date.now() - dashboardReadAt < 1500) return Promise.resolve();
  dashboardLoad = (async () => {
    await readDashboard();
    if (dashboardAgain) await readDashboard();
  })().finally(() => {
    dashboardLoad = null;
    dashboardAgain = false;
  });
  return dashboardLoad;
}

function renderDashboardStatus(next = dashboardState) {
  dashboardState = next;
  const status = $('home-load-status'), retry = $('home-load-retry');
  if (!status || !retry) return;
  status.dataset.state = next;
  status.removeAttribute('data-i18n');
  status.textContent = next === 'stale' ? window.tf('home.load.stale', undefined, { time: chimeraDateTime(dashboardReadAt) }) : window.t('home.load.' + next);
  status.hidden = next === 'ready';
  retry.hidden = false;
  retry.dataset.i18n = next === 'ready' ? 'common.refresh' : 'common.retry';
  retry.textContent = window.t(retry.dataset.i18n);
  retry.disabled = next === 'loading';
  const action = $('home-next-action');
  action.hidden = next !== 'ready';
  const recommendation = action.closest?.('.chimera-home-recommendation');
  if (recommendation) recommendation.hidden = action.hidden;
}

async function readDashboard() {
  renderDashboardStatus('loading');
  const read = (method, options) => Promise.resolve().then(() => window.pork[method]?.(options));
  const [settingsResult, statsResult, ...extras] = await Promise.allSettled([
    read('getSettings'), read('getStats'), read('gameCatalogHealth'), read('ftpStatus'),
    read('listLibraryTitles', { limit: 1, installed: true, backed_up: false }),
  ]);
  const { value: settings } = settingsResult, { value: stats } = statsResult;
  if (!settings || !Number.isFinite(stats?.totalGames)) {
    renderDashboardStatus(dashboardReadAt ? 'stale' : 'error');
    return;
  }
  const [catalog, ftpStatus, notBackedUp] = extras.map(item => item.value ?? null);
  $('s-total').textContent = stats.totalGames;
  $('s-installed').textContent = stats.installed;
  $('s-backedup').textContent = stats.backedUp;
  $('s-backups').textContent = stats.totalBackups;
  if ($('d-host') && document.activeElement !== $('d-host') && !$('d-host').value) {
    $('d-host').value = settings.ftpHost || '';
  }
  if ($('d-ports') && document.activeElement !== $('d-ports') && !$('d-ports').value) {
    $('d-ports').value = (settings.ftpPorts && settings.ftpPorts.length) ? settings.ftpPorts.join(', ') : '1337, 2121, 21';
  }
  dashboardReadAt = Date.now();
  renderHomeReadiness({ settings, stats, catalog, connected: Boolean(ftpStatus?.connected ?? state.connected), notBackedUp });
  renderDashboardStatus(extras.every(item => item.value != null) ? 'ready' : 'partial');
}

function renderHomeReadiness({ settings = {}, stats, catalog, connected, notBackedUp }) {
  lastHomeReadiness = { settings, stats, catalog, connected, notBackedUp };
  const tr = (key, fallback) => typeof window.t === 'function' ? window.t(key, fallback) : fallback;
  const setIndicator = (id, stateName) => {
    const indicator = $(id);
    if (indicator) indicator.className = `chimera-readiness-dot ${stateName}`;
  };
  delete $('home-next-action')?.dataset.gamesFilter;
  const catalogKnown = Number.isFinite(catalog?.complete) && Number.isFinite(catalog?.total);
  const complete = catalogKnown ? catalog.complete : 0;
  const total = Number(stats.totalGames || 0);
  const catalogTotal = catalogKnown ? catalog.total : total;
  const missing = Math.max(0, catalogTotal - complete);
  const backedUp = Number(stats.backedUp || 0);
  const withoutBackup = Number(notBackedUp?.total ?? total - backedUp);
  const host = String(settings.ftpHost || '').trim();
  const hostConfigured = Boolean(host);
  const consoleStatus = $('home-console-status');
  const libraryStatus = $('home-library-status');
  const backupStatus = $('home-backup-status');
  const inspectorState = $('home-inspector-state');
  const inspectorReason = $('home-inspector-reason');
  const inspectorTarget = $('home-inspector-target');
  if (consoleStatus) consoleStatus.textContent = connected
    ? tr('home.consoleReady')
    : hostConfigured
      ? tr('home.targetConfiguredOffline')
      : tr('navigation.unavailable');
  if (libraryStatus) libraryStatus.textContent = !catalogTotal
    ? tr('home.noGames')
    : !catalogKnown ? tr('home.consoleUnknown')
    : `${complete}/${catalogTotal} ${tr('home.titlesEnriched')}${missing ? ` · ${missing} ${tr('home.toComplete')}` : ''}`;
  if (backupStatus) backupStatus.textContent = total
    ? window.tf('home.backedUpOf', '{backedUp} of {total} with a backup', { backedUp, total })
    : `${Number(stats.totalBackups || 0)} ${tr('home.backupFiles')}`;
  if (inspectorState) {
    inspectorState.textContent = connected
      ? tr('connection.ftpConnected')
      : hostConfigured
        ? tr('home.targetOffline')
        : tr('navigation.unavailable');
    inspectorState.className = `chimera-node-state ${connected ? 'ok' : hostConfigured ? 'attention' : 'unknown'}`;
  }
  if (inspectorReason) inspectorReason.textContent = connected
    ? tr('home.transportConnected')
    : hostConfigured
      ? tr('home.targetReasonOffline')
      : tr('home.targetReasonMissing');
  if (inspectorTarget) inspectorTarget.textContent = hostConfigured ? host : tr('navigation.unavailable');
  setIndicator('home-console-indicator', connected ? 'ok' : hostConfigured ? 'attention' : 'unknown');
  setIndicator('home-library-indicator', !catalogKnown || !catalogTotal ? 'unknown' : missing > 0 ? 'attention' : 'ok');
  setIndicator('home-backup-indicator', !total ? 'unknown' : withoutBackup > 0 ? 'attention' : 'ok');

  const title = $('home-next-title');
  const detail = $('home-next-detail');
  const action = $('home-next-action');
  if (!title || !detail || !action) return;
  delete action.dataset.focusTarget;
  delete action.dataset.homeAction;
  const journey = window.chimeraLibraryModel.journey(null, { total });
  if (journey.phase === 'empty' && !connected) {
    title.textContent = tr('library.journey.empty');
    detail.textContent = tr('library.journey.emptyHelp');
    action.textContent = tr('home.next.openLibrary');
    action.dataset.route = 'library/games';
  } else if (!hostConfigured) {
    title.textContent = tr('home.next.configureTitle');
    detail.textContent = tr('home.next.configureDetail');
    action.textContent = tr('home.next.configureAction');
    action.dataset.route = 'settings/general';
    action.dataset.focusTarget = 's-host';
  } else if (!connected) {
    title.textContent = tr('home.next.connectTitle');
    detail.textContent = tr('home.next.connectDetail');
    action.textContent = tr('home.next.connectAction');
    action.dataset.route = 'home';
    action.dataset.homeAction = 'connect';
  } else if (!total) {
    title.textContent = tr('home.next.scanTitle');
    detail.textContent = tr('home.next.scanDetail');
    action.textContent = tr('home.next.scanAction');
    action.dataset.route = 'library/games';
    action.dataset.homeAction = 'scan';
  } else if (catalogKnown && missing > 0) {
    title.textContent = `${tr('home.next.completeMetadata')} ${missing} ${missing === 1 ? tr('home.game') : tr('home.games')}`;
    detail.textContent = tr('home.next.metadataDetail');
    action.textContent = tr('home.next.openLibrary');
    action.dataset.route = 'library/games';
  } else if (withoutBackup > 0) {
    title.textContent = `${withoutBackup} ${withoutBackup === 1 ? tr('home.game') : tr('home.games')} ${tr('home.next.notProtected')}`;
    detail.textContent = tr('home.next.backupDetail');
    action.textContent = tr('home.next.showGames');
    action.dataset.route = 'library/games';
    action.dataset.gamesFilter = 'not_backed';
  } else {
    title.textContent = tr('home.next.reviewTitle');
    detail.textContent = tr('home.next.reviewDetail');
    action.textContent = tr('home.next.checkBackups');
    action.dataset.route = 'library/games';
    action.dataset.gamesFilter = 'backed_up';
  }
}

window.addEventListener('chimera:language-changed', () => {
  if (lastHomeReadiness) renderHomeReadiness(lastHomeReadiness);
  renderDashboardStatus();
});

// ── FTP Connect
// The next-step button drives the connect and scan buttons of the hidden dashboard card.
document.addEventListener('click', event => {
  const action = event.target.closest('[data-home-action]');
  if (!action) return;
  if (action.dataset.homeAction === 'scan' && !state.connected) return setStatus(window.t('connection.connectFirst', 'Connect to your PS5 first.'), 'error');
  if (window.connectionDraftChanged?.()) $('btn-connect').disabled = false;
  $(`btn-${action.dataset.homeAction}`)?.click();
});

$('btn-connect').addEventListener('click', async () => {
  if (window.connectionDraftChanged?.() && !(await saveConnectionDetails())) return;
  const host  = $('d-host').value.trim();
  const ports = $('d-ports').value.split(',').map(p => p.trim()).filter(Boolean);
  if (!ports.length) ports.push('21');
  if (!host) { setStatus(window.t('home.targetReasonMissing', 'Enter the address of your PS5 first.'), 'error'); return; }

  // Blank fields use the stored settings.
  const saved    = await window.pork.getSettings();
  const user     = $('d-user').value.trim() || saved.ftpUser || '';
  const password = $('d-pass').value        || saved.ftpPass || '';

  $('btn-connect').disabled = true;
  setStatus(window.t('connection.connecting', 'Connecting…'));
  try {
    const result = await window.pork.ftpConnect({ host, ports, user, password, ...(saved.consoleProfileContext ? { consoleProfileContext: saved.consoleProfileContext } : {}) });
    setConnected(true);
    setStatus(window.t('connection.connected', 'Connected'), 'ok');
    $('sb-sync').textContent = `${window.t('connection.connected', 'Connected')} :${result?.port || ports[0]} · ${chimeraTime()}`;
    loadDashboard();
  } catch (e) {
    setConnected(false);
    setStatus(e.message, 'error');
    $('btn-connect').disabled = false;
  }
});

// The server reconnects by itself.
window.pork.on('ftp:connection', ({ connected }) => {
  const changed = Boolean(connected) !== state.connected;
  setConnected(Boolean(connected));
  if (changed && connected) loadDashboard();
});

$('btn-disconnect').addEventListener('click', async () => {
  await window.pork.ftpDisconnect();
  setConnected(false);
  setStatus(window.t('connection.disconnected', 'Disconnected'));
});

// ── FTP Scan
$('btn-scan').addEventListener('click', async () => {
  const prog = $('scan-progress');
  prog.hidden = false;
  prog.textContent = window.t('home.scanning', 'Looking for games on your PS5…');
  setStatus(prog.textContent);
  $('btn-scan').disabled = true;

  window.pork.on('ftp:progress', ({ current, game }) => {
    prog.textContent = `[${current}] ${game.title || game.game_id}`;
    setStatus(prog.textContent);
  });

  try {
    const { count } = await window.pork.ftpScan();
    prog.textContent = `${count} ${window.t('home.gamesFound', 'games found')}`;
    $('sb-sync').textContent = chimeraTime();
    setStatus(prog.textContent, 'ok');
    await window.ChimeraModuleLoader.ensureForPage('games');
    await Promise.all([loadDashboard(), loadGames()]);
  } catch (e) {
    prog.textContent = `Error: ${plainTransportError(e.message)}`;
    setStatus(e.message, 'error');
  } finally {
    window.pork.off('ftp:progress');
    $('btn-scan').disabled = false;
  }
});
