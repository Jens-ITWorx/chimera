for (const href of ['styles/ps4-packages.css', 'styles/ps5-native-packages.css']) {
  if (!document.head.querySelector(`link[href="${href}"]`)) {
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = href; document.head.appendChild(link);
  }
}

// CH-1904: five tabs for normal users. Media, files and cheats are sections shown with the tab they
// belong to (data-mwith), so nothing is lost and nothing needs its own tab.
function showModalTab(tab) {
  document.querySelectorAll('.modal-tab').forEach(t => { t.classList.remove('active'); t.setAttribute('aria-selected', 'false'); t.tabIndex = -1; });
  document.querySelectorAll('.modal-panel').forEach(p => { p.classList.remove('active'); p.hidden = true; });
  tab.classList.add('active');
  tab.setAttribute('aria-selected', 'true');
  tab.tabIndex = 0;
  for (const name of [tab.dataset.mtab, ...String(tab.dataset.mwith || '').split(' ').filter(Boolean)]) {
    const panel = $(`mpanel-${name}`);
    panel.classList.add('active');
    panel.hidden = false;
  }
}
document.querySelectorAll('.modal-tab').forEach(tab => tab.addEventListener('click', () => showModalTab(tab)));

function resetModalTabs() {
  showModalTab(document.querySelector('.modal-tab[data-mtab="info"]'));
}

// The main action follows the state of the game; every other footer button stays a plain button.
const MAIN_ACTION_BUTTONS = { install: 'btn-modal-install', backup: 'btn-modal-backup' };
function applyMainAction(g) {
  if (!g || !window.chimeraTitleWorkspace?.mainAction) return;
  const install = $('btn-modal-install');
  const packageAction = window.chimeraTitleWorkspace.packageActions(g);
  const journey = window.chimeraLibraryModel.journey(g, {
    ...packageAction, hasPackage: packageAction.hasPackage || ['ps4-package', 'ps5-package'].includes(install.dataset.installRoute),
    missingDrive: Boolean(g.availability?.missingDeviceCount), connected: state.connected,
  });
  const proof = journey.observedAt ? ' · ' + chimeraDateTime(journey.observedAt) : '';
  $('modal-journey').textContent = window.t('library.journey.' + journey.phase) + proof
    + (journey.blocker ? ' · ' + window.t('library.journey.' + journey.blocker) : '');
  const action = window.chimeraTitleWorkspace.mainAction({ installed: window.chimeraLibraryModel.isInstalled(g), localCopy: window.chimeraLibraryModel.hasLocalCopy(g), canInstall: !install.hidden && !install.disabled });
  for (const [name, id] of Object.entries(MAIN_ACTION_BUTTONS)) $(id).classList.toggle('btn-accent', name === action);
  document.querySelector('#modal-workspace-links [data-game-target="updates"]')?.classList.toggle('is-main', action === 'updates');
}

function renderModalMetrics(g, infoRows) {
  let host = $('modal-metrics');
  const panel = $('mpanel-info');
  if (!panel) return;
  if (!host) {
    host = document.createElement('div');
    host.id = 'modal-metrics'; host.className = 'modal-metrics';
    panel.insertBefore(host, $('modal-info'));
  }
  const at = k => (infoRows.find(r => r[0] === k) || [])[1] || '—';
  const on = window.chimeraLibraryModel.isInstalled(g), copy = window.chimeraLibraryModel.hasLocalCopy(g);
  host.innerHTML = [
    [window.t('modal.metric.size', 'Size'), at('Size'), ''], [window.t('modal.metric.version', 'Version'), at('Version'), ''],
    [window.t('modal.metric.onConsole', 'On console'), on ? window.t('library.installedConfirmed', 'Installed (confirmed)') : window.t('library.installUnconfirmed', 'Installation not confirmed'), on ? 'ok' : 'idle'],
    [window.t('modal.metric.localCopy', 'Local copy'), copy ? window.t('library.copyPresent', 'Copy present') : window.t('library.copyMissing', 'No local copy'), copy ? 'ok' : 'warn'],
  ].map(([l, v, t]) => `<div class="modal-metric${t ? ' is-' + t : ''}"><span>${escHtml(l)}</span><strong>${escHtml(v)}</strong></div>`).join('');
}
function renderProsperoData(g) {
  const revision = modalRevision;
  const hasProspero = !!g.prospero_fetched_at;

  const banner = $('modal-banner');
  $('modal').style.setProperty('--modal-hue', String(titleHue(g.game_id)));
  const art = g.prospero_banner_url || g.prospero_cover_url || g.prospero_icon_url || '';
  const setArt = url => { banner.style.backgroundImage = url ? `url('${url}')` : ''; banner.classList.toggle('has-art', !!url); };
  setArt('');
  if (art) { const i = new Image(); i.onload = () => { if (revision === modalRevision) setArt(art); }; i.src = art; }

  const icon = $('modal-icon');
  icon.onerror = () => { icon.hidden = true; };
  if (g.prospero_icon_url) {
    icon.src    = g.prospero_icon_url;
    icon.hidden = false;
  } else {
    icon.hidden = true;
    icon.src    = '';
  }

  const patchCount   = hasProspero ? (g.prospero_patch_count || 0) : 0;
  const dlcArr       = hasProspero ? tryParseJson(g.prospero_dlc, []) : [];
  const regionArr    = hasProspero ? tryParseJson(g.prospero_other_regions, []) : [];
  $('mtab-patch-count').textContent   = patchCount  || '';
  $('mtab-dlc-count').textContent     = dlcArr.length   || '';
  $('mtab-regions-count').textContent = regionArr.length || '';

  if (!hasProspero) {
    $('modal-patches-content').innerHTML = '<div class="prospero-placeholder">Loading update data…</div>';
    $('modal-dlc-content').innerHTML     = '<div class="prospero-placeholder">Loading DLC data…</div>';
    $('modal-regions-content').innerHTML = '<div class="prospero-placeholder">Loading region data…</div>';
    return;
  }

  $('modal-description').hidden = true;

  const patches = tryParseJson(g.prospero_patches, []);
  if (patches.length) {
    $('modal-patches-content').innerHTML = `
      <ul class="patch-list">
        ${patches.map(p => `
          <li class="patch-item${p.isLatest ? ' patch-item-latest' : ''}">
            <div class="patch-header">
              <span class="patch-ver">v${escHtml(p.contentVer || '?')}</span>
              ${p.isLatest ? '<span class="patch-latest">LATEST</span>' : ''}
              <span class="patch-meta">
                <span title="File size">${escHtml(p.filesize || '—')}</span>
                <span title="Required firmware">FW ${escHtml(p.requiredFirmware || '?')}</span>
                <span title="Import date">${escHtml(p.importDate || '')}</span>
              </span>
            </div>
            ${p.changelogPreview ? `<div class="patch-changelog">${escHtml(p.changelogPreview)}</div>` : ''}
          </li>`).join('')}
      </ul>`;
  } else {
    $('modal-patches-content').innerHTML = '<div class="prospero-placeholder">No patch updates found</div>';
  }

  const dlc = dlcArr;
  if (dlc.length) {
    $('modal-dlc-content').innerHTML = `
      <ul class="dlc-list">
        ${dlc.map(d => `
          <li class="dlc-item">
            ${d.iconUrl ? `<img class="dlc-icon" src="${escHtml(d.iconUrl)}" alt="" loading="lazy" data-image-error="hide"/>` : '<div class="dlc-icon"></div>'}
            <div>
              <div class="dlc-name">${escHtml(d.name || d.contentid || '—')}</div>
              <div class="dlc-meta">
                ${d.contentVer ? `v${escHtml(d.contentVer)}` : ''}
                ${d.filesize   ? ` · ${escHtml(d.filesize)}` : ''}
                ${d.requiredFirmware ? ` · FW ${escHtml(d.requiredFirmware)}` : ''}
              </div>
            </div>
          </li>`).join('')}
      </ul>`;
  } else {
    $('modal-dlc-content').innerHTML = '<div class="prospero-placeholder">No additional content</div>';
  }

  const regions = regionArr;
  if (regions.length) {
    $('modal-regions-content').innerHTML = `
      <div class="region-pills">
        ${regions.map(r => {
          const isOwned = r.titleid === g.game_id;
          return `
            <button class="region-pill${isOwned ? ' owned' : ''}" data-tid="${escHtml(r.titleid)}">
              <code>${escHtml(r.titleid)}</code>
              <span>${escHtml(r.region || '')}</span>
            </button>`;
        }).join('')}
      </div>`;
    $('modal-regions-content').querySelector('.region-pills')?.addEventListener('click', e => {
      const pill = e.target.closest('[data-tid]');
      if (pill) openModal(pill.dataset.tid);
    });
  } else {
    $('modal-regions-content').innerHTML = '<div class="prospero-placeholder">No other regions found</div>';
  }
}

function tryParseJson(str, fallback) {
  try { return str ? JSON.parse(str) : fallback; } catch (_) { return fallback; }
}


const convJobsCache = new Map();

function patchConvJobCard(job) {
  convJobsCache.set(job.id, job);
  const card = document.querySelector(`.conv-job-row[data-conv-id="${job.id}"]`);
  if (!card || card.dataset.convStatus !== job.status) {
    refreshConvQueuePanel().catch(() => {});
    return;
  }
  const pct = Math.max(0, Math.min(100, Number(job.progress?.percent) || 0));
  const bar = card.querySelector('.conv-job-bar');
  if (bar) bar.style.width = `${pct}%`;
  card.querySelector('[role="progressbar"]')?.setAttribute('aria-valuenow', String(pct));

  const phaseEl = card.querySelector('.conv-job-phase');
  if (phaseEl) phaseEl.textContent = job.progress?.phase || job.status;

  const log     = (job.progress?.log ?? []).join('\n');
  const showLog = (job.status === 'running' || job.status === 'error') && log;
  let lb = card.querySelector('.conv-log-box');
  if (showLog) {
    if (!lb) {
      lb = document.createElement('pre');
      lb.className      = 'conv-log-box';
      lb.dataset.logLen = '0';
      card.appendChild(lb);
    }
    if (lb.dataset.logLen !== String(job.progress?.log?.length)) {
      lb.textContent    = log;
      lb.scrollTop      = lb.scrollHeight;
      lb.dataset.logLen = String(job.progress?.log?.length ?? 0);
    }
  }
}

async function refreshConvQueuePanel() {
  try {
    const jobs   = await window.pork.convQueueList();
    const paused = await window.pork.convQueueIsPaused();
    const s      = await window.pork.getSettings();
    const panel  = $('conv-queue-panel');
    if (!panel) return;
    panel.hidden = !(Array.isArray(jobs) && jobs.length);
    panel.querySelector('[data-queue-error]')?.remove();
    panel.dataset.refreshedAt = String(Date.now());

    const mode = s.gameConversionMode || 'pfs';

    document.querySelectorAll('.conv-mode-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.convMode === mode);
      // CH-1931: Windows-only conversions exist in the desktop app only.
      if (window.pork.isWebMode && ['ffpkg', 'exfat'].includes(btn.dataset.convMode)) btn.hidden = btn.disabled = true;
    });

    const warnEl  = $('conv-mode-warn');
    const warnTxt = $('conv-mode-warn-text');
    let warnMsg = '';
    if (mode === 'ffpkg') {
      const info = await window.pork.convToolInfo().catch(() => ({ supported: false, reason: window.t('queue.toolUnavailable') }));
      warnMsg = info && !info.supported
        ? info.reason
        : (!s.ufs2ToolPath ? 'FFPKG mode requires UFS2Tool.exe — set the path in Game Conversion settings.' : '');
    } else if (mode === 'exfat') {
      const info = await window.pork.convExfatToolInfo().catch(() => ({ supported: false, reason: window.t('queue.toolUnavailable') }));
      warnMsg = info && !info.supported
        ? info.reason
        : (!s.osfmountPath ? 'ExFAT mode requires OSFMount — configure it in Game Conversion settings.' : '');
    }
    if (warnEl) {
      warnEl.hidden = !warnMsg;
      if (warnTxt) warnTxt.textContent = warnMsg;
    }
    const adminWarnEl = $('conv-admin-warn');
    if (adminWarnEl) {
      if (mode === 'ffpkg' || mode === 'exfat') {
        let isElevated = false;
        try { isElevated = await window.pork.isAdmin(); } catch (_) {}
        adminWarnEl.hidden = isElevated;
      } else {
        adminWarnEl.hidden = true;
      }
    }

    const listEl  = $('conv-queue-list');
    const emptyEl = $('conv-queue-empty');
    if (listEl) {
      listEl.innerHTML = jobs.map(j => renderConvJobRowHtml(j)).join('');
      jobs.forEach(j => convJobsCache.set(j.id, j));
      listEl.querySelectorAll('.conv-log-box').forEach(lb => { lb.scrollTop = lb.scrollHeight; });
    }
    if (emptyEl) emptyEl.hidden   = jobs.length > 0;

    const startBtn = $('btn-conv-start');
    if (startBtn) {
      const hasQueued = jobs.some(j => j.status === 'queued');
      startBtn.disabled    = !paused || !hasQueued;
      startBtn.textContent = paused ? '▶ Start Queue' : '⏸ Running…';
    }
  } catch (error) {
    const panel = $('conv-queue-panel');
    if (panel) {
      panel.hidden = false;
      let message = panel.querySelector('[data-queue-error]');
      if (!message) { message = document.createElement('div'); message.dataset.queueError = 'true'; message.setAttribute('role', 'alert'); panel.prepend(message); }
      message.textContent = window.t('queue.stale');
      const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn btn-sm'; retry.textContent = window.t('common.retry'); retry.addEventListener('click', refreshConvQueuePanel); message.append(retry);
    }
  }
}

$('conv-queue-panel').addEventListener('click', async e => {
  const modeBtn = e.target.closest('.conv-mode-btn');
  if (modeBtn) {
    const mode = modeBtn.dataset.convMode;
    await window.pork.setSettings({ gameConversionMode: mode });
    const radio = document.querySelector(`#conv-mode-${mode}`);
    if (radio) radio.checked = true;
    applyConvModeUI(mode);
    await refreshConvQueuePanel();
    return;
  }
  if (e.target.closest('#btn-conv-goto-settings')) {
    navigate('settings');
    setTimeout(() => {
      const card = $('settings-conversion-card');
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
  }
});

function renderConvJobRowHtml(job) {
  const pct      = Math.max(0, Math.min(100, Number(job.progress?.percent) || 0));
  const phase    = escHtml(job.progress?.phase || job.status);
  const log      = (job.progress?.log ?? []).join('\n');
  const showLog  = (job.status === 'running' || job.status === 'error') && log;
  const barClass = job.status === 'done'    ? 'conv-bar-done'
                 : job.status === 'error'   ? 'conv-bar-error'
                 : job.status === 'running' ? 'conv-bar-running'
                 : '';
  const cancelBtn = (job.status === 'queued' || job.status === 'running')
    ? `<button class="btn btn-sm btn-danger" aria-label="${escHtml(window.t('queue.cancel'))}" data-conv-cancel="${job.id}" style="padding:2px 6px;font-size:10px">✕</button>`
    : '';
  const retryBtn = (job.status === 'error' || job.status === 'cancelled')
    ? `<button class="btn btn-sm" aria-label="${escHtml(window.t('queue.retry'))}" data-conv-retry="${job.id}" style="padding:2px 6px;font-size:10px">↺</button>`
    : '';
  return `<div class="conv-job-row" data-conv-id="${job.id}" data-conv-status="${escHtml(job.status)}">
    <div class="conv-job-summary">
      <span class="conv-job-id">#${job.id}</span>
      <span class="conv-job-game" title="${escHtml(job.game_id)}">${escHtml(job.game_name || job.game_id)}</span>
      <span class="conv-job-mode">${escHtml((job.mode || '').toUpperCase())}</span>
      <span class="conv-job-phase">${phase}</span>
      <div class="conv-job-bar-wrap" role="progressbar" aria-label="${escHtml(window.t('queue.progress'))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="conv-job-bar ${barClass}" style="width:${pct}%"></div></div>
      <span class="conv-job-status conv-status-${job.status}">${escHtml(job.status)}</span>
      <div class="conv-job-actions">${cancelBtn}${retryBtn}</div>
    </div>
    ${showLog ? `<pre class="conv-log-box" data-log-len="${(job.progress?.log?.length ?? 0)}">${escHtml(log)}</pre>` : ''}
    ${job.error ? `<div class="conv-job-error">✗ ${escHtml(job.error)}</div>` : ''}
  </div>`;
}

function showAdminWarning() {
  openAccessibleDialog($('admin-warn-overlay'), $('admin-warn-close'));
}
$('admin-warn-close').addEventListener('click', () => {
  closeAccessibleDialog($('admin-warn-overlay'));
});
$('admin-warn-overlay').addEventListener('click', (e) => {
  if (e.target === $('admin-warn-overlay')) closeAccessibleDialog($('admin-warn-overlay'));
});

async function guardAdminForConv() {
  const s    = await window.pork.getSettings();
  const mode = s.gameConversionMode || 'pfs';
  if (mode === 'pfs' || mode === 'ffpfsc') return true;
  let ok = false;
  try {
    ok = await window.pork.isAdmin();
  } catch (_) {
    ok = false;
  }
  if (!ok) { showAdminWarning(); return false; }
  return true;
}

$('btn-conv-start').addEventListener('click', async () => {
  if (!await guardAdminForConv()) return;
  await window.pork.convQueueStart();
  await refreshConvQueuePanel();
});

$('btn-conv-clear-done').addEventListener('click', async () => {
  await window.pork.convQueueClearDone();
  await refreshConvQueuePanel();
});

$('btn-conv-cleanup-temp').addEventListener('click', async () => {
  const btn = $('btn-conv-cleanup-temp');
  btn.disabled = true;
  btn.textContent = window.t('conv.cleaning', 'Cleaning up\u2026');
  try {
    const res = await window.pork.convQueueCleanupTemp();
    const parts = [];
    if (res.deletedDirs)  parts.push(`${res.deletedDirs} temp folder${res.deletedDirs  > 1 ? 's' : ''}`);
    if (res.deletedFiles) parts.push(`${res.deletedFiles} partial file${res.deletedFiles > 1 ? 's' : ''}`);
    btn.textContent = parts.length ? `\u2713 Removed ${parts.join(' + ')}` : '\u2713 Nothing to clean';
    if (res.errors?.length) console.warn('[CleanTemp]', res.errors);
  } catch (e) {
    btn.textContent = '\u2717 Cleanup failed';
  }
  setTimeout(() => { btn.disabled = false; btn.textContent = window.t('conv.cleanup'); }, 3000);
});

$('btn-conv-queue-toggle').addEventListener('click', () => {
  const body = $('conv-queue-body');
  const collapsed = body.hidden;
  body.hidden = !collapsed;
  $('btn-conv-queue-toggle').textContent = collapsed ? '↑' : '↓';
});

$('conv-queue-list').addEventListener('click', async e => {
  const cancelBtn = e.target.closest('[data-conv-cancel]');
  if (cancelBtn) {
    await window.pork.convQueueCancel(Number(cancelBtn.dataset.convCancel));
    await refreshConvQueuePanel();
    return;
  }
  const retryBtn = e.target.closest('[data-conv-retry]');
  if (retryBtn) {
    await window.pork.convQueueRetry(Number(retryBtn.dataset.convRetry));
    await refreshConvQueuePanel();
  }
});


let _installBackporkEntries = [];

async function openInstallModal(game_id, startMode, packageSetId, titlePk, prepare = false, activityJobId) {
  const revision = ++modalRevision;
  const [games, s] = await Promise.all([
    window.pork.listLibraryTitles({ search: game_id, ...(titlePk != null ? { titlePk } : {}), limit: 10 }).then(window.chimeraLibraryModel.items),
    isPs5NativeWorkspaceTitle(game_id) ? null : window.pork.getSettings(),
  ]);
  const g = games.find(x => x.game_id === game_id && (titlePk == null || Number(x.id) === Number(titlePk)));
  if (revision !== modalRevision) return;
  if (!g) { showToast(window.tf('installDlg.titleMissing', 'Chimera no longer finds {id} in your library. Refresh the list and try again.', { id: game_id }), 'error'); return false; }
  if (isPs5NativeWorkspaceTitle(game_id)) {
    state.currentGame = g;
    return openPs5NativePackageWorkspace({ intent: !startMode || ['pfs', 'pkg', 'ffpfsc'].includes(startMode) ? 'install' : 'build', packageSetId, prepare, activityJobId });
  }
  const remotePaths = Array.isArray(s.remoteGamePaths) ? s.remoteGamePaths : [];

  $('install-modal-game-label').textContent = g.prospero_name || g.title || game_id;
  $('install-overlay').dataset.gameId   = game_id;
  $('install-overlay').dataset.gameName = g.prospero_name || g.title || game_id;

  const backups     = await window.pork.listBackups(game_id);
  const localBackup = backups.find(b => b.source === 'local' && b.backup_type === 'folder')
                   ?? backups.find(b => b.source === 'local')
                   ?? backups[0];
  const latest = localBackup;
  $('install-overlay').dataset.backupPath = latest?.backup_path || '';

  for (const el of [$('install-backup-hint'), $('install-conv-backup-hint')]) {
    if (!el) continue;
    el.textContent = latest ? `Source: ${latest.backup_path}` : 'No local backup found — use Browse folder to select one';
    el.title = latest ? latest.backup_path : '';
  }

  let ftpPath = g.ftp_path || '';
  const noPathsConfigured = remotePaths.length === 0;
  if (!ftpPath && !noPathsConfigured) {
    const base = remotePaths[0].path.replace(/\/?$/, '/');
    ftpPath = base + game_id + '-app';
  }
  const ftpPathEl = $('install-ftp-path');
  if (ftpPathEl) ftpPathEl.value = ftpPath;
  const warn = $('install-no-path-warn');
  if (warn) warn.hidden = !!ftpPath;
  $('install-overlay').dataset.requiredBytes = String(Number(latest?.size || 0));
  if (window.chimeraInstallDestination) {
    await window.chimeraInstallDestination.load({ titleId: game_id, required: Number(latest?.size || 0), legacyPath: ftpPath }).catch(() => null);
  }

  const entries = await window.pork.backporksEntries(game_id);
  if (revision !== modalRevision) return;
  _installBackporkEntries = entries;
  const bpOpts = onlyGame => '<option value="">None</option>' + entries.map((e, i) => !onlyGame || e.game_path ? `<option value="${i}">${escHtml(e.folder_name)}</option>` : '').join('');
  if ($('install-backpork-select')) $('install-backpork-select').innerHTML = bpOpts(false);
  if ($('install-conv-backpork-select')) $('install-conv-backpork-select').innerHTML = bpOpts(true);

  const convFtpPathEl = $('install-conv-ftp-path');
  if (convFtpPathEl) {
    let convDir = '';
    if (g.ftp_path) {
      convDir = g.ftp_path.replace(/\/[^\/]+\/?$/, '') || '/';
      if (!convDir.endsWith('/')) convDir += '/';
    } else if (!noPathsConfigured) {
      convDir = remotePaths[0].path.replace(/\/?$/, '/');
    }
    convFtpPathEl.value = convDir;
  }

  const convFtpUploadEl = $('install-conv-ftp-upload');
  if (convFtpUploadEl) {
    convFtpUploadEl.checked = !!s.convFtpUpload;
    const convFtpFields = $('install-conv-ftp-fields');
    if (convFtpFields) convFtpFields.style.display = convFtpUploadEl.checked ? 'block' : 'none';
  }
  const convDelEl = $('install-conv-delete-after');
  if (convDelEl) convDelEl.checked = !!s.convDeleteAfter;

  const convToolWarn = $('install-conv-tool-warn');
  if (convToolWarn) {
    const currentMode = s.gameConversionMode || 'pfs';
    if (currentMode === 'ffpkg') {
      const info = s.ufs2ToolPath ? await window.pork.convToolInfo().catch(() => ({ supported: false, reason: window.t('queue.toolUnavailable') })) : null;
      convToolWarn.hidden = !!info?.toolAvailable;
    } else if (currentMode === 'exfat') {
      const info = await window.pork.convExfatToolInfo().catch(() => ({ supported: false, reason: window.t('queue.toolUnavailable') }));
      convToolWarn.hidden = !!info?.toolAvailable;
    } else {
      convToolWarn.hidden = true;
    }
  }

  const modes = window.pork.isWebMode ? ['pfs'] : ['pfs', 'ffpkg', 'exfat'];
  const currentMode = [startMode, s.gameConversionMode].find(mode => modes.includes(mode)) || 'pfs';
  _applyInstallModeTab(currentMode);

  updateInstallConfirmState(currentMode);
  openAccessibleDialog($('install-overlay'), $('install-close'));
}

function _applyInstallModeTab(mode) {
  document.querySelectorAll('.install-mode-tab').forEach(t =>
    t.classList.toggle('active', t.dataset.installMode === mode)
  );
  const pfsSec  = $('install-pfs-section');
  const convSec = $('install-conv-section');
  if (pfsSec)  pfsSec.hidden  = mode !== 'pfs';
  if (convSec) convSec.hidden = mode === 'pfs';
}

function updateInstallConfirmState(mode) {
  const confirmBtn = $('btn-install-confirm');
  if (confirmBtn) confirmBtn.disabled = !$('install-overlay').dataset.backupPath || (mode === 'pfs' && (!state.connected || !window.chimeraInstallDestination?.isReady()));
}

$('install-overlay').addEventListener('click', e => {
  if (e.target === $('install-overlay')) {
    closeAccessibleDialog($('install-overlay'));
    return;
  }
  const tab = e.target.closest('.install-mode-tab');
  if (!tab) return;
  const mode = tab.dataset.installMode;
  _applyInstallModeTab(mode);
  updateInstallConfirmState(mode);
});

$('btn-install-browse-local').addEventListener('click', async () => {
  const folder = await window.pork.selectFolder();
  if (!folder) return;
  $('install-overlay').dataset.backupPath = folder;
  const sourceText = window.tf('installDlg.source', 'Source: {path}', { path: folder });
  $('install-backup-hint').textContent = sourceText;
  $('install-backup-hint').title = folder;
  const convHint = $('install-conv-backup-hint');
  if (convHint) { convHint.textContent = sourceText; convHint.title = folder; }
  // The active tab decides what the button needs: converting does not need the PS5 (2026-11-20).
  updateInstallConfirmState(document.querySelector('.install-mode-tab.active')?.dataset.installMode || 'pfs');
});

$('btn-install-browse-ftp').addEventListener('click', async () => {
  $('install-expert-destination').open = true;
  const current = $('install-ftp-path').value.replace('(searching PS5…)', '') || '/';
  const selected = await openFtpBrowser(current);
  if (selected) $('install-ftp-path').value = selected;
});

$('btn-install-confirm').addEventListener('click', async () => {
  const game_id    = $('install-overlay').dataset.gameId;
  const backupPath = $('install-overlay').dataset.backupPath;
  const revision = modalRevision;

  const activeTab = document.querySelector('.install-mode-tab.active');
  const mode = activeTab?.dataset.installMode || 'pfs';

  if (!backupPath) { setStatus('No local backup found for this game', 'error'); return; }

  $('btn-install-confirm').disabled = true;
  $('btn-install-confirm').textContent = window.t('installDlg.queueing');

  // The dialog closes only once the work is queued (2026-11-20): a check or a failure used to close it
  // through the finally below, hide the reason and leave the page unable to scroll.
  let queued = false;
  try {
    if (mode === 'pfs') {
      const destination = window.chimeraInstallDestination?.selection();
      if (!destination)    { setStatus(window.t('installDlg.needDestination'), 'error'); return; }
      const ftpPath = destination.remotePath;
      if (!state.connected){ setStatus(window.t('installDlg.needConnection'), 'error'); return; }
      const volume = $('install-destination-volume').selectedOptions[0]?.textContent || '';
      if (!await showConfirm(window.tf('install.destination.confirm', '', { title: $('install-overlay').dataset.gameName, volume }))) return;
      const latest = window.chimeraInstallDestination.selection();
      if (revision !== modalRevision || !state.connected || backupPath !== $('install-overlay').dataset.backupPath
        || JSON.stringify(latest) !== JSON.stringify(destination)) {
        setStatus(window.t('install.destination.reviewAgain'), 'error');
        return;
      }

      const bpIdx = $('install-backpork-select').value;
      let pork = null;
      if (bpIdx !== '') {
        const bp = _installBackporkEntries[Number(bpIdx)];
        if (bp) pork = { folder_name: bp.folder_name, folder_path: bp.folder_path };
      }

      await window.pork.ftpInstallPfs({
        game_id,
        localPath: backupPath,
        remotePath: ftpPath,
        destinationVolumeId: destination.destinationVolumeId,
        expertRawPath: destination.expertRawPath,
        pork,
      });

      queued = true;
      setStatus(window.t('installDlg.queuedInstall'), 'ok');

    } else {
      const ftpUploadCb = $('install-conv-ftp-upload');
      const ftpUpload   = ftpUploadCb?.checked ?? false;
      const ftpPath     = ftpUpload ? ($('install-conv-ftp-path')?.value?.trim() || '') : '';
      const deleteAfter = ftpUpload && ($('install-conv-delete-after')?.checked ?? false);

      const bpIdx = $('install-conv-backpork-select')?.value ?? '';
      let backpork_path = '';
      let firmware_label = '';
      if (bpIdx !== '') {
        const bp = _installBackporkEntries[Number(bpIdx)];
        if (bp && bp.game_path) { backpork_path = bp.game_path; firmware_label = bp.folder_name; }
      }

      const game_name = $('install-overlay').dataset.gameName || game_id;
      await window.pork.convQueueAdd({
        game_id,
        game_name,
        game_path:      backupPath,
        backpork_path,
        firmware_label,
        mode,
        ftpUpload,
        ftpRemotePath:  ftpPath,
        deleteAfter,
      });

      queued = true;
      await refreshConvQueuePanel();
      setStatus(window.tf('installDlg.queuedConversion', '{mode} conversion queued — see Conversion Queue on Games page', { mode: mode.toUpperCase() }), 'ok');
    }
  } catch (e) {
    setStatus(window.tf('installDlg.queueFailed', 'Queue failed: {error}', { error: e.message }), 'error');
  } finally {
    if (queued) closeAccessibleDialog($('install-overlay'));
    updateInstallConfirmState(mode);
    $('btn-install-confirm').textContent = window.t('installDlg.queue');
  }
});

['install-close', 'btn-install-cancel'].forEach(id =>
  $(id).addEventListener('click', () => closeAccessibleDialog($('install-overlay')))
);
$('install-overlay').addEventListener('keydown', event => {
  if (event.key === 'Escape') closeAccessibleDialog($('install-overlay'));
});

$('install-conv-ftp-upload').addEventListener('change', function () {
  const fields = $('install-conv-ftp-fields');
  if (fields) fields.style.display = this.checked ? 'block' : 'none';
});

$('btn-install-conv-browse-local').addEventListener('click', async () => {
  const folder = await window.pork.selectFolder();
  if (!folder) return;
  $('install-overlay').dataset.backupPath = folder;
  const hint     = $('install-backup-hint');
  const convHint = $('install-conv-backup-hint');
  const sourceText = window.tf('installDlg.source', 'Source: {path}', { path: folder });
  if (hint)     { hint.textContent = sourceText; hint.title = folder; }
  if (convHint) { convHint.textContent = sourceText; convHint.title = folder; }
  updateInstallConfirmState(document.querySelector('.install-mode-tab.active')?.dataset.installMode || 'pfs');
});

$('btn-install-conv-browse-ftp').addEventListener('click', async () => {
  const current = $('install-conv-ftp-path')?.value?.replace('(searching PS5…)', '') || '/';
  const selected = await openFtpBrowser(current);
  if (selected && $('install-conv-ftp-path')) $('install-conv-ftp-path').value = selected;
});

function isPs5NativeWorkspaceTitle(gameId) {
  return /^PPS[AB]\d{5}$/.test(String(gameId || '').toUpperCase()) || String(gameId || '').toUpperCase() === 'FAKE00000';
}

function selectPs5RestoreQualificationOperation(installs, titleId, packageSetId = null) {
  const expectedTitleId = String(titleId || '').toUpperCase();
  const matching = (Array.isArray(installs) ? installs : []).filter(item => String(item?.titleId || '').toUpperCase() === expectedTitleId)
    .sort((a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0));
  const pending = matching.find(item => ['launch_preflight_pending', 'launch_test_pending', 'launching'].includes(item.status) || (item.status === 'interrupted' && item.launchOutcome === 'outcome_unknown'));
  const candidates = matching.filter(item => packageSetId == null || Number(item.packageSetId) === Number(packageSetId));
  return pending || candidates.find(item => ['queued', 'preparing', 'staging', 'installing', 'awaiting_post_scan'].includes(item.status)) || candidates.find(item => ['installed_observed', 'launch_test_pending', 'launching', 'launch_verified', 'launch_failed'].includes(item.status)) || candidates[0] || null;
}

const pendingLibraryBackups = new Set();
let modalRevision = 0;
async function openModal(game_id, titlePk = null) {
  const revision = ++modalRevision, current = () => revision === modalRevision;
  const exactTitle = Number.isSafeInteger(titlePk) && titlePk > 0;
  try {
    const games = window.chimeraLibraryModel.items(await window.pork.listLibraryTitles({ search: game_id, ...(titlePk != null ? { titlePk } : {}), limit: 10 }));
    if (!current()) return;
    const g = games.find(x => x.game_id === game_id && (titlePk == null || Number(x.id) === Number(titlePk)));
    if (!g) return;
    state.currentGame = g;
    $('btn-modal-install').dataset.installRoute = '';

    if (window.chimeraTitleWorkspace) window.chimeraTitleWorkspace.render(g);
    resetModalTabs();

    const displayName = g.prospero_name || g.title || g.game_id;
    $('modal-title').textContent    = displayName;
    $('modal-subtitle').textContent = `${g.game_id}  ·  ${g.prospero_region || g.version ? (g.prospero_region || '') + (g.version ? '  v' + g.version : '') : (window.t?.('modal.versionUnknown', 'version unknown') || 'version unknown')}`;

    const patches      = tryParseJson(g.prospero_patches, []);
    const fwVersions   = [...new Set(patches.map(p => p.requiredFirmware).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const fwDisplay    = fwVersions.length > 1 ? `${fwVersions[0]} – ${fwVersions.at(-1)}` : fwVersions[0] || '—';
    const dlc          = tryParseJson(g.prospero_dlc, []);
    const infoRows = [
      ['Game ID',              g.game_id],
      ['Content ID',           g.content_id || g.prospero_content_id || '—'],
      ['Version',              g.version || g.prospero_version || '—'],
      ['Size',                 g.backup_size ? fmt(g.backup_size) : (g.size ? fmt(g.size) : (g.prospero_size || '—'))],
      ['Installed',            window.chimeraLibraryModel.isInstalled(g) ? 'Yes' : 'No'],
      ['Local Copy',           window.chimeraLibraryModel.hasLocalCopy(g) ? 'Yes' : 'No'],
      ['Prepared for firmware', g.porked_firmware ? `${g.porked_firmware}${g.porked_at ? '  (' + chimeraDate(g.porked_at) + ')' : ''}` : '—'],
      ['Publisher',            g.prospero_publisher    || '—'],
      ['Publisher ID',         g.prospero_publisher_id || '—'],
      ['Region',               g.prospero_region       || '—'],
      ['Last Updated',         g.prospero_last_updated || '—'],
      ['Required Firmware',    fwDisplay],
      ['DLC Available',        dlc.length ? window.tf('games.dlcCount', '', { count: dlc.length }) : 'None'],
      ['FTP Path',             g.ftp_path   || '—'],
      ['Last Scanned',         formatGameTimestamp(g.last_scanned)],
      ['Metadata Age',         g.prospero_fetched_at ? fmtAge(Date.now() - g.prospero_fetched_at) : 'Never fetched'],
    ];
    renderModalMetrics(g, infoRows);
    // The tiles above already show size, version and where the game is; paths and IDs are for experts.
    const expert = document.body.classList.contains('chimera-expert-mode');
    const REPEATED_INFO_ROWS = new Set(['Size', 'Version', 'Installed', 'Local Copy']), EXPERT_INFO_ROWS = new Set(['FTP Path', 'Content ID', 'Publisher ID']);
    $('modal-info').innerHTML = infoRows.filter(([k, v]) => !REPEATED_INFO_ROWS.has(k) && (expert || (!EXPERT_INFO_ROWS.has(k) && v !== '—'))).map(([k, v]) => `<tr><th>${escHtml(k)}</th><td>${escHtml(v)}</td></tr>`).join('');

    const [backups, packageData] = await Promise.all([window.pork.listBackups(game_id), isPs5NativeWorkspaceTitle(game_id) ? window.pork.packageRecipesList(g.id) : Promise.resolve(null)]);
    if (!current()) return;
    if (packageData && window.chimeraTitleWorkspace?.packageEvidence) { g.packages = window.chimeraTitleWorkspace.packageEvidence(g, packageData.packageSets); window.chimeraTitleWorkspace.render(g); }
    const packageActions = packageData && window.chimeraTitleWorkspace?.packageActions?.(g, packageData.packageSets);
    $('modal-hash-section').hidden = true;
    $('manage-backpork-section').hidden = true;
    renderProsperoData(g);

    renderCheatsPanel(g, current);

    $('btn-modal-backup').disabled  = true; // enabled async below if folder found on FTP
    $('btn-modal-install').disabled = isPs5NativeWorkspaceTitle(game_id) ? !packageActions?.hasPackage : !state.connected || !backups.length;
    applyMainAction(g);
    if (typeof applyInstallPlan === 'function') applyInstallPlan(game_id, current);
    $('btn-modal-ps4-packages').hidden = !/^CUSA\d{5}$/.test(game_id);
    // One pkg action per game: the main install button already reads "Create .pkg" when the route
    // builds first and opens this same workspace, so this second button stays hidden (2026-11-11).
    $('btn-modal-ps5-native-packages').hidden = true;
    if (typeof openAccessibleDialog === 'function') openAccessibleDialog($('modal-overlay'), $('modal-close'));
    else $('modal-overlay').hidden = false;

    if (state.connected) {
      window.pork.ftpFindGame(game_id).then(ftpPath => {
        if (!current()) return;
        if (ftpPath) {
          $('btn-modal-backup').disabled = pendingLibraryBackups.has(game_id);
          state.currentGame.ftp_path = ftpPath;
          applyMainAction(state.currentGame);
        }
      }).catch(() => {});
    }
    if (/^(?:CUSA|PPSA)\d{5}$/.test(game_id)) {
      await renderHashSection(game_id, backups, current);
      if (!current()) return;
      await renderManagePanel(g, backups, current);
    }
  } catch (e) {
    if (current()) setStatus(e.message, 'error');
  }
}

function fmtAge(ms) {
  if (ms < 60000)       return 'Just now';
  if (ms < 3600000)     return `${Math.floor(ms / 60000)}m ago`;
  if (ms < 86400000)    return `${Math.floor(ms / 3600000)}h ago`;
  return `${Math.floor(ms / 86400000)}d ago`;
}

function formatGameTimestamp(value) {
  if (value == null || value === '') return '—';
  const numeric = Number(value);
  const date = Number.isFinite(numeric) ? new Date(numeric) : new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : chimeraDateTime(date);
}


function ps4PackageText(key, fallback) { return typeof window.t === 'function' ? window.t(key, fallback) : fallback; }
function setPs4PackageReadiness(message, stateName = '') {
  const element = $('ps4-package-readiness');
  element.hidden = !message;
  element.textContent = stateName === 'blocked' && typeof friendlyMessage === 'function' ? friendlyMessage(message) : message;
  element.dataset.state = stateName;
}
async function refreshPs4PackageWorkspace() {
  const game = state.currentGame;
  if (!game || !/^CUSA\d{5}$/.test(game.game_id)) return;
  const overlay = $('ps4-packages-overlay');
  const mode = overlay.dataset.mode;
  const [builder, jobs, packageData] = await Promise.all([
    mode === 'build' ? window.pork.ps4PackageBuilderStatus() : null,
    mode === 'build' ? window.pork.ps4PackageJobs() : [],
    mode === 'install' ? window.pork.packageRecipesList(game.id) : {},
  ]);
  if (game !== state.currentGame || mode !== overlay.dataset.mode) return;
  overlay.dataset.builderReady = String(builder?.available === true);
  if (builder) setPs4PackageReadiness(builder.available
    ? ps4PackageText('ps4Packages.builder.ready', 'Package builder ready.')
    : ps4PackageText('ps4Packages.builder.blocked', 'Configure the PS4 package builder in Settings.'), builder.available ? 'ready' : 'blocked');
  $('ps4-package-create').disabled = !builder?.available || !$('ps4-package-base').value;
  const sets = (packageData.packageSets || []).filter(item => item.platform === 'ps4' && item.components?.some(component => component.type === 'base'));
  $('ps4-package-set').innerHTML = sets.length
    ? sets.map(item => `<option value="${item.id}">${escHtml(item.label || item.setKey)} · ${item.components.length} PKG</option>`).join('')
    : `<option value="">${escHtml(ps4PackageText('ps4Packages.packageSet.empty', 'No verified package set available'))}</option>`;
  $('ps4-package-restore').disabled = !sets.length;
  if (mode === 'install') {
    const missing = ps4PackageText('ps4Packages.packageSet.empty', 'No verified package set available.');
    setPs4PackageReadiness(sets.length ? '' : missing, sets.length ? '' : 'blocked');
  }
  const titleJobs = jobs.filter(job => job.titleId === game.game_id).sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  $('ps4-package-jobs').innerHTML = titleJobs.length ? titleJobs.map(job => `
    <div class="ps4-package-job" data-job-id="${escHtml(job.id)}">
      <strong>${escHtml(job.titleId)} · ${job.children.length} PKG</strong><span class="ps4-package-job-state">${escHtml(job.status)}</span>
      <small>${escHtml(job.children.map(child => `${child.type} ${child.version || ''}`).join(' · '))}</small>
      ${['failed', 'interrupted'].includes(job.status) ? `<button class="btn btn-sm" data-ps4-resume="${escHtml(job.id)}">${escHtml(ps4PackageText('ps4Packages.jobs.resume', 'Resume'))}</button>` : '<span></span>'}
    </div>`).join('') : `<p class="hint">${escHtml(ps4PackageText('ps4Packages.jobs.empty', 'No package activity for this title yet.'))}</p>`;
  window.i18n?.apply($('ps4-packages-overlay'));
}
async function openPs4PackageWorkspace(selectedSource = null, mode = 'build') {
  const game = state.currentGame;
  if (!game || !/^CUSA\d{5}$/.test(game.game_id)) return;
  $('ps4-packages-game').textContent = `${game.prospero_name || game.title || game.game_id} · ${game.game_id}`;
  const overlay = $('ps4-packages-overlay');
  overlay.dataset.mode = mode;
  overlay.dataset.builderReady = 'false';
  $('ps4-package-build-panel').hidden = mode !== 'build';
  $('ps4-package-install-panel').hidden = mode !== 'install';
  $('ps4-package-jobs-panel').hidden = mode !== 'build';
  $('ps4-packages-title').dataset.i18n = mode === 'install' ? 'ps4Packages.restore.title' : 'ps4Packages.create.title';
  setPs4PackageReadiness(ps4PackageText('common.loading', 'Loading…'));
  $('ps4-package-restore').disabled = true;
  const registeredBackups = mode === 'build' ? await window.pork.listBackups(game.game_id).catch(() => []) : [];
  if (game !== state.currentGame || mode !== overlay.dataset.mode) return;
  const folderBackup = registeredBackups.find(item => item.source !== 'backpork' && item.backup_type === 'folder');
  $('ps4-package-base').value = selectedSource?.sourcePath || folderBackup?.backup_path || '';
  $('ps4-packages-overlay').dataset.localCopyId = selectedSource?.localCopyId || '';
  $('ps4-package-update').value = '';
  $('ps4-package-create').disabled = true;
  window.i18n?.apply(overlay);
  if (typeof openAccessibleDialog === 'function') openAccessibleDialog(overlay, $('ps4-packages-close'));
  else $('ps4-packages-overlay').hidden = false;
  try { await refreshPs4PackageWorkspace(); } catch (error) { setPs4PackageReadiness(error.message, 'blocked'); }
}
function closePs4PackageWorkspace() {
  if (typeof closeAccessibleDialog === 'function') closeAccessibleDialog($('ps4-packages-overlay'));
  else $('ps4-packages-overlay').hidden = true;
}

$('btn-modal-ps4-packages').addEventListener('click', () => openPs4PackageWorkspace());
['ps4-packages-close', 'ps4-packages-done'].forEach(id => $(id).addEventListener('click', closePs4PackageWorkspace));
['base', 'update'].forEach(type => $(`ps4-package-${type}-browse`).addEventListener('click', async () => {
  const folder = await window.pork.selectFolder();
  if (!folder) return;
  $(`ps4-package-${type}`).value = folder;
  $('ps4-package-create').disabled = $('ps4-packages-overlay').dataset.builderReady !== 'true' || !$('ps4-package-base').value;
}));
$('ps4-package-refresh').addEventListener('click', () => refreshPs4PackageWorkspace().catch(error => setPs4PackageReadiness(error.message, 'blocked')));
$('ps4-package-create').addEventListener('click', async () => {
  const game = state.currentGame;
  const sources = [{ sourcePath: $('ps4-package-base').value, componentType: 'base' }];
  if ($('ps4-package-update').value) sources.push({ sourcePath: $('ps4-package-update').value, componentType: 'update' });
  $('ps4-package-create').disabled = true;
  setPs4PackageReadiness(ps4PackageText('ps4Packages.create.running', 'Validating dump evidence and building verified packages…'));
  try {
    const job = await window.pork.ps4PackageCreate({ expectedTitleId: game.game_id, sources });
    await window.pork.ps4PackageRun(job.id);
    await refreshPs4PackageWorkspace();
    if (game === state.currentGame && !$('ps4-packages-overlay').hidden) setPs4PackageReadiness(ps4PackageText('ps4Packages.create.completed', 'PKG created and added to your library.'), 'ready');
  } catch (error) { setPs4PackageReadiness(error.message, 'blocked'); }
  finally { $('ps4-package-create').disabled = $('ps4-packages-overlay').dataset.builderReady !== 'true' || !$('ps4-package-base').value; }
});
async function installPs4PackageFromWorkspace() {
  const game = state.currentGame;
  const packageSetId = Number($('ps4-package-set').value);
  if (!game || !packageSetId) return;
  const button = $('ps4-package-restore');
  button.disabled = true;
  try {
    const plan = await window.pork.ps4PackageRestorePlan({ titleId: game.id, packageSetId });
    if (game !== state.currentGame) return;
    if (plan.installer?.reachable !== true) {
      const key = plan.installer?.reason === 'server-origin-required' ? 'serverRequired' : 'installerOffline';
      setPs4PackageReadiness(ps4PackageText(`ps4Packages.restore.${key}`), 'blocked');
      return;
    }
    const title = game.prospero_name || game.title || game.game_id;
    const message = window.tf('ps4Packages.restore.confirmGame', 'Install {game} on your PS5?', { game: title });
    const confirmation = await showExactConfirmation(message, 'INSTALL PS4 PACKAGES');
    if (!confirmation || game !== state.currentGame || $('ps4-packages-overlay').hidden || Number($('ps4-package-set').value) !== packageSetId) return;
    setPs4PackageReadiness(ps4PackageText('ps4Packages.restore.running', 'Sending ordered PKG handoffs…'));
    const result = await window.pork.ps4PackageRestore({ titleId: game.id, packageSetId, confirmation });
    setPs4PackageReadiness(result.status === 'awaiting_post_scan' ? ps4PackageText('ps4Packages.restore.awaitingScan', 'Handoffs accepted. Installation is not yet verified; run the post-install scan.') : result.status, 'ready');
  } catch (error) { setPs4PackageReadiness(error.message, 'blocked'); }
  finally { if (game === state.currentGame) button.disabled = !Number($('ps4-package-set').value); }
}
$('ps4-package-restore').addEventListener('click', installPs4PackageFromWorkspace);
$('ps4-package-verify').addEventListener('click', async () => {
  const game = state.currentGame;
  setPs4PackageReadiness(ps4PackageText('ps4Packages.verify.running', 'Scanning the console for installed evidence…'));
  try {
    const result = await window.pork.ps4PackageRestoreVerify(game.game_id);
    setPs4PackageReadiness(result.verified ? ps4PackageText('ps4Packages.verify.completed', 'Console scan verified the installation.') : ps4PackageText('ps4Packages.verify.notObserved', 'The console scan did not observe the installation yet.'), result.verified ? 'ready' : 'blocked');
  } catch (error) { setPs4PackageReadiness(error.message, 'blocked'); }
});
$('ps4-package-jobs').addEventListener('click', async event => {
  const button = event.target.closest('[data-ps4-resume]'); if (!button) return;
  try { await window.pork.ps4PackageResume(button.dataset.ps4Resume); await window.pork.ps4PackageRun(button.dataset.ps4Resume); await refreshPs4PackageWorkspace(); }
  catch (error) { setPs4PackageReadiness(error.message, 'blocked'); }
});

function ps5Text(key, fallback) { return typeof window.t === 'function' ? window.t(`ps5NativePackages.${key}`, fallback) : fallback; }
function ps5A10Text(key) { return ps5Text(`a10Control.${key}`, key); }
function confirmPs5A10(prompt, boundary, phrase, evidence = '') { return showExactConfirmation(`${ps5A10Text(prompt)}${evidence ? `\n\n${evidence}` : ''}\n\n${ps5A10Text(boundary)}`, phrase); }
let ps5Discovery = null;
let ps5Sources = null;
let ps5CaptureGeneration = 0;
let ps5CaptureMonitor = null;
let ps5InstallId = null;
let ps5InstallFlow = null;
let ps5ControlId = null;
let ps5ReferenceId = null;
let ps5A8ControlPlan = null;
let ps5A8Id = null;
let ps5A10ControlPlan = null;
let ps5A10Id = null;
let ps5P15R2LastPreflight = null;
let ps5P15R2QualificationAttempted = false;
let ps5FolderState = null;
let ps5BuildMonitor = null;
let ps5WorkspaceRefreshSequence = 0;
let ps5ComponentSelection = null;
const ps5FolderText = key => window.t(`ps5Folder.${key}`);
function ps5FolderContinuationPending(job) {
  return ['awaiting_analysis', 'dispatching', 'queued'].includes(job?.continuation?.state);
}
function ps5FolderStep(folder) {
  if (folder.busy || folder.job?.status === 'analyzing' || folder.job?.status === 'package_ready' && ps5FolderContinuationPending(folder.job)) return 'checking';
  if (!folder.sourceKey && !folder.activityJobId) return folder.sources.length ? 'choose' : 'empty';
  if (folder.job?.phase === 'analysis_cancelled' || folder.job?.status === 'cancelled') return 'cancelled';
  const status = folder.job?.status;
  if (status === 'registration_pending' && folder.job.registrationRunning === false) return 'failed';
  return !status ? 'unchecked' : status === 'package_ready' ? 'ready' : status === 'package_blocked' ? 'blocked' : status === 'artifact_registered' ? 'done' : (['failed', 'interrupted', 'built_unregistered'].includes(status) || status === 'registration_pending' && folder.job.error) ? 'failed' : 'building';
}
function renderPs5Folder() {
  const folder = ps5FolderState; if (!folder) return;
  const step = ps5FolderStep(folder); const job = folder.job;
  const working = folder.busy || ['building', 'checking'].includes(step);
  $('ps5-folder-conversion').setAttribute('aria-busy', String(working));
  $('ps5-folder-source').disabled = working;
  $('ps5-folder-convert').hidden = ['ready', 'done'].includes(step);
  $('ps5-folder-convert').disabled = working || !folder.sourceKey;
  $('ps5-folder-review').hidden = !folder.sources.length || ['ready', 'done'].includes(step);
  $('ps5-folder-review').disabled = working || !folder.sourceKey;
  $('ps5-folder-build').hidden = step !== 'ready';
  $('ps5-folder-build').disabled = step !== 'ready';
  $('ps5-folder-cancel').hidden = !['analyzing','queued','source_validating','building','package_validating'].includes(job?.status);
  $('ps5-folder-cancel').disabled = Boolean(folder.cancelBusy || job?.cancellation?.state === 'requested');
  $('ps5-folder-organize').hidden = !folder.sourceKey || ['building', 'checking'].includes(step);
  const selected = folder.sources.find(source => source.sourceKey === folder.sourceKey);
  const patches = selected?.backports || [];
  $('ps5-folder-backport-options').hidden = !patches.length;
  const included = patches.find(patch => patch.key === folder.backportKey);
  const patch = included || patches.find(item => item.key === folder.backportChoiceKey) || patches[0];
  $('ps5-folder-include-backport').checked = Boolean(included);
  $('ps5-folder-include-backport').disabled = working;
  $('ps5-folder-include-backport-label').textContent = patches.length === 1
    ? ps5FolderText('backport.includeDetected').replace('{version}', patch.version || '—').replace('{label}', patch.label)
    : ps5FolderText('backport.include');
  $('ps5-folder-backport-picker').hidden = patches.length < 2;
  $('ps5-folder-backport').innerHTML = patches.map(item => `<option value="${escHtml(item.key)}">${escHtml(item.label)} · v${escHtml(item.version)}${item.trust ? ` · ${escHtml(ps5FolderText(`backport.trust.${item.trust}`).replace('{firmware}', item.firmware || '—'))}` : ''}</option>`).join('');
  renderPs5FolderFirmware(selected, included);
  $('ps5-folder-make-backport').hidden = !selected?.firmware?.needsBackport || patches.some(patch => patch.trust === 'fits') || working;
  $('ps5-folder-make-backport').disabled = folder.busy;
  // Loaded with the package window (ps5-install-progress), outside the games route budget.
  if (typeof renderPs5FolderFakelib === 'function') renderPs5FolderFakelib(folder, Boolean(selected?.firmware?.needsBackport), working);
  $('ps5-folder-backport').value = patch?.key || '';
  $('ps5-folder-backport').disabled = working;
  const base = job?.components?.find(item => item.componentType === 'base');
  const progress = job?.status === 'analyzing' && job.analysisProgress;
  const details = progress ? [Number.isFinite(progress.bytes) ? fmt(progress.bytes) : '', Number.isFinite(progress.files) ? String(progress.files.toLocaleString()) + ' ' + ps5FolderText('filesChecked') : '', typeof progress.currentFile === 'string' ? progress.currentFile : ''].filter(Boolean) : [];
  if (job?.analysisQueue?.queued && job.analysisQueue.position > 0) details.unshift(ps5FolderText('queuePosition').replace('{position}', job.analysisQueue.position));
  const analysisDetail = details.length ? ' · ' + details.join(' · ') : '';
  const phase = job?.cancellation?.state === 'requested' ? ps5FolderText('cancelRequested') : job?.status === 'analyzing' && ['analysis_queued', 'archive_snapshot', 'archive_extract', 'archive_verify', 'backport_manifest'].includes(job.phase) ? ps5FolderText(`phase.${job.phase}`) : ps5FolderText(step);
  $('ps5-folder-state').textContent = folder.error || folder.monitorError || job?.error || `${phase}${analysisDetail}${base ? ` · ${job.titleId} · v${job.version || '—'} · ${fmt(base.size)} · ${Number(base.fileCount || 0).toLocaleString()}` : ''}`;
  // One line per problem kind, naming the files it is about (e.g. eboot.bin, sce_sys/about/right.sprx).
  const grouped = new Map();
  for (const issue of job?.blockers || []) { const entry = grouped.get(issue.code) || { ...issue, files: [] }; if (issue.details?.relativePath) entry.files.push(issue.details.relativePath); grouped.set(issue.code, entry); }
  const issues = [...grouped.values(), ...(folder.rejectedSources || []).map(source => ({ message: `${source.label}: ${window.t(`ps5Folder.source.${source.reason}`)}` }))];
  $('ps5-folder-issues').hidden = !issues.length;
  $('ps5-folder-issues').innerHTML = issues.map(issue => `<li>${escHtml(issue.code ? window.t(`ps5Folder.issue.${issue.code}`, issue.message || issue.code) : issue.message)}${issue.files?.length ? `<br><small>${escHtml(issue.files.slice(0, 4).join(', '))}${issue.files.length > 4 ? ` +${issue.files.length - 4}` : ''}</small>` : ''}</li>`).join('');
}
// Says before building whether the game needs newer firmware than the PS5 runs, and what the chosen backport changes.
function renderPs5FolderFirmware(source, patch) {
  const need = source?.firmware;
  const key = !need?.needsBackport ? '' : patch?.trust === 'fits' ? 'withBackport' : source.backports?.length ? 'choose' : 'none';
  $('ps5-folder-firmware').hidden = !key;
  $('ps5-folder-firmware').textContent = key ? ps5FolderText(`firmware.${key}`).replace('{required}', need.required).replace('{console}', need.console).replace('{backport}', patch?.firmware || '') : '';
}
// Exactly one backport whose executables fit this PS5, for a game that needs one: Chimera picks it.
function ps5FolderRecommendedBackport(folder) {
  const recommended = (folder.sources.find(source => source.sourceKey === folder.sourceKey)?.backports || []).filter(patch => patch.recommended);
  return recommended.length === 1 ? recommended[0].key : '';
}
function ps5FolderSelection(folder = ps5FolderState) {
  const source = folder?.sources.find(item => item.sourceKey === folder.sourceKey);
  if (!source) throw new Error(ps5FolderText('choose'));
  return { titleId: folder.titleId, copyId: source.copyId, sourceKey: source.sourceKey, ...(folder.backportKey ? { backportKey: folder.backportKey } : {}) };
}
// Re-read the folder choices (after a check or an organize step); keeps the choice, or the same copy's new key.
async function reloadPs5FolderSources(folder, copyId) {
  const choices = await window.pork.ps5NativeFolderSources(folder.titleId, true);
  if (ps5FolderState !== folder) return false;
  folder.rejectedSources = choices.filter(source => source.eligible === false); folder.sources = choices.filter(source => source.eligible !== false);
  if (!folder.sources.some(source => source.sourceKey === folder.sourceKey)) {
    const sameCopy = copyId ? folder.sources.filter(source => String(source.copyId) === String(copyId)) : [];
    folder.sourceKey = sameCopy.length === 1 ? sameCopy[0].sourceKey : ''; folder.backportKey = '';
  }
  if (folder.backportKey && !folder.sources.find(source => source.sourceKey === folder.sourceKey)?.backports?.some(patch => patch.key === folder.backportKey)) folder.backportKey = '';
  if (!folder.backportKey && !folder.backportChosen && !folder.job) folder.backportKey = ps5FolderRecommendedBackport(folder);
  $('ps5-folder-source').innerHTML = `<option value="">${escHtml(ps5FolderText('choose'))}</option>` + folder.sources.map(source => `<option value="${escHtml(source.sourceKey)}">${escHtml(source.label)}${source.version ? ` · v${escHtml(source.version)}` : ''}</option>`).join('');
  $('ps5-folder-source').value = folder.sourceKey;
  return true;
}
$('ps5-folder-source').addEventListener('change', () => {
  if (!ps5FolderState || ps5FolderState.busy || ['checking', 'building'].includes(ps5FolderStep(ps5FolderState))) return;
  ps5FolderState.activityJobId = null;
  ps5BuildMonitor = null;
  ps5FolderState = { ...ps5FolderState, sourceKey: $('ps5-folder-source').value, backportKey: '', backportChosen: false, job: null, error: null, monitorError: null, restoreActiveJob: false, busy: false };
  ps5FolderState.backportKey = ps5FolderRecommendedBackport(ps5FolderState); renderPs5Folder();
});
function choosePs5FolderBackport() {
  if (!ps5FolderState || ps5FolderState.busy || ['checking', 'building'].includes(ps5FolderStep(ps5FolderState))) return;
  ps5FolderState.activityJobId = null;
  ps5BuildMonitor = null;
  const backportChoiceKey = $('ps5-folder-backport').value;
  ps5FolderState = { ...ps5FolderState, backportChoiceKey, backportKey: $('ps5-folder-include-backport').checked ? backportChoiceKey : '', backportChosen: true, job: null, error: null, monitorError: null, busy: false }; renderPs5Folder();
}
$('ps5-folder-backport').addEventListener('change', choosePs5FolderBackport);
$('ps5-folder-include-backport').addEventListener('change', choosePs5FolderBackport);
// Keep organization separate from active analysis/builds and recheck the dialog
// after every confirmation. Closing or changing the title never dispatches work.
$('ps5-folder-organize').addEventListener('click', async () => {
  const folder = ps5FolderState; if (!folder || folder.busy || ['checking', 'building'].includes(ps5FolderStep(folder))) return;
  let selection;
  const say = text => { folder.error = text; renderPs5Folder(); };
  folder.busy = true; folder.error = null; renderPs5Folder();
  try {
    selection = ps5FolderSelection(folder);
    const plan = await window.pork.ps5NativeFolderOrganize({ action: 'plan', ...selection });
    if (ps5FolderState !== folder) return;
    if (plan.busy) { say(ps5FolderText('organize.busy')); return; }
    let result;
    if (plan.undoAvailable) {
      if (!await showConfirm(ps5FolderText('organize.undoAsk')) || ps5FolderState !== folder) return;
      result = await window.pork.ps5NativeFolderOrganize({ action: 'undo', ...selection });
    } else {
      if (!plan.moves.length) { say(ps5FolderText('organize.tidy')); return; }
      const lines = plan.moves.map(move => window.t('ps5Folder.organize.kind.' + move.kind) + ': ' + move.from + ' → ' + move.to);
      if (plan.unknown.length) lines.push(ps5FolderText('organize.untouched') + ': ' + plan.unknown.join(', '));
      if (!await showConfirm(ps5FolderText('organize.ask') + '\n\n' + lines.join('\n')) || ps5FolderState !== folder) return;
      result = await window.pork.ps5NativeFolderOrganize({ action: 'apply', ...selection, token: plan.token });
    }
    if (ps5FolderState !== folder) return;
    folder.job = null; folder.backportKey = ''; folder.monitorError = null;
    if (!await reloadPs5FolderSources(folder, selection.copyId)) return;
    say(ps5FolderText(result.restored !== undefined ? 'organize.undone' : 'organize.done'));
  } catch (error) { if (ps5FolderState === folder) say(plainTransportError(error.message)); }
  finally { if (ps5FolderState === folder) { folder.busy = false; renderPs5Folder(); } }
});
// Make a backport for this PS5 in the game folder's backports folder, then offer it for the build.
$('ps5-folder-make-backport').addEventListener('click', async () => {
  const folder = ps5FolderState; if (!folder || folder.busy || ['checking', 'building'].includes(ps5FolderStep(folder))) return;
  const say = text => { folder.error = text; renderPs5Folder(); };
  let selection;
  try { selection = { ...ps5FolderSelection(folder) }; delete selection.backportKey; } catch (error) { say(error.message); return; }
  folder.busy = true; say(ps5FolderText('backport.making'));
  try {
    const made = await window.pork.ps5NativeFolderMakeBackport(selection);
    if (ps5FolderState !== folder) return;
    folder.job = null; folder.backportKey = ''; folder.backportChosen = false; folder.monitorError = null;
    if (!await reloadPs5FolderSources(folder, selection.copyId)) return;
    say(ps5FolderText('backport.made').replace('{firmware}', made.sdkFirmware).replace('{label}', made.label) + (made.fakelib ? '' : ' ' + ps5FolderText('backport.noFakelib')));
  } catch (error) { if (ps5FolderState === folder) say(plainTransportError(error.message)); }
  finally { if (ps5FolderState === folder) { folder.busy = false; renderPs5Folder(); } }
});
$('ps5-folder-review').addEventListener('click', async () => {
  const folder = ps5FolderState; if (!folder || folder.busy) return;
  folder.busy = true; folder.error = null; folder.monitorError = null; renderPs5Folder();
  try {
    const selection = ps5FolderSelection(folder);
    await window.pork.setSettings({ ps5FpkgBuilder: 'ps5upload-plaintext' });
    const job = await window.pork.ps5NativeFolderPrepare(selection);
    if (ps5FolderState !== folder) return;
    folder.activityJobId = null;
    folder.job = job; if (job.status === 'analyzing') void monitorPs5NativePackageBuild(job.id);
    await refreshPs5PackageWorkspace().catch(error => { if (ps5FolderState === folder) { folder.monitorError = plainTransportError(error.message); renderPs5Folder(); } });
  } catch (error) { if (ps5FolderState === folder) folder.error = error.message; }
  finally { if (ps5FolderState === folder) { folder.busy = false; renderPs5Folder(); } }
});
$('ps5-folder-convert').addEventListener('click', async () => {
  const folder = ps5FolderState;
  if (!folder || ['checking', 'building', 'ready', 'done'].includes(ps5FolderStep(folder))) return;
  folder.busy = true; folder.error = null; folder.monitorError = null; renderPs5Folder();
  try {
    const selection = ps5FolderSelection(folder);
    await window.pork.setSettings({ ps5FpkgBuilder: 'ps5upload-plaintext' });
    if (ps5FolderState !== folder) return;
    const job = await window.pork.ps5NativeFolderConvert(selection);
    if (ps5FolderState !== folder) return;
    folder.activityJobId = null;
    folder.job = job; void monitorPs5NativePackageBuild(job.id);
  } catch (error) { if (ps5FolderState === folder) folder.error = plainTransportError(error.message); }
  finally { if (ps5FolderState === folder) { folder.busy = false; renderPs5Folder(); } }
});
$('ps5-folder-build').addEventListener('click', async () => {
  const folder = ps5FolderState; if (!folder || ps5FolderStep(folder) !== 'ready') return;
  folder.busy = true; folder.error = null; renderPs5Folder();
  try {
    const job = await window.pork.ps5NativeFolderStart({ ...ps5FolderSelection(folder), jobId: folder.job.id });
    if (ps5FolderState !== folder) return;
    folder.job = job; void monitorPs5NativePackageBuild(job.id);
  } catch (error) { if (ps5FolderState === folder) folder.error = error.message; }
  finally { if (ps5FolderState === folder) { folder.busy = false; renderPs5Folder(); } }
});
$('ps5-folder-cancel').addEventListener('click', async () => {
  const folder = ps5FolderState; if (!folder?.job || folder.cancelBusy || folder.job.cancellation?.state==='requested') return;
  folder.cancelBusy = true; renderPs5Folder();
  try {
    const job = await window.pork.ps5NativeFolderCancel({ titleId: folder.titleId, jobId: folder.job.id, ...folder.job.sourceSelection });
    if (ps5FolderState === folder) { folder.job = job; folder.error = null; folder.monitorError = null; if(job.status==='cancelled'||job.phase==='analysis_cancelled')ps5BuildMonitor = null; }
  } catch (error) { if (ps5FolderState === folder) folder.error = plainTransportError(error.message); }
  finally { if (ps5FolderState === folder) { folder.cancelBusy = false; renderPs5Folder(); } }
});
$('ps5-folder-console').addEventListener('toggle', () => { if ($('ps5-folder-console').open) void renderPs5FpkgConsoleReadiness(); });
$('ps5-native-packages-overlay').querySelector('.ps5-fpkg-advanced').addEventListener('toggle', event => {
  $('ps5-native-package-jobs').closest('section').hidden = !event.target.open;
  if (event.target.open) void refreshPs5PackageWorkspace().catch(error => setPs5Status(error.message, 'blocked'));
});

const ps5Control = suffix => $(`ps5-upstream-control-${suffix}`);
const ps5A8Control = suffix => $(`ps5-a8-control-${suffix}`);
const ps5A10Control = suffix => $(`ps5-a10-control-${suffix}`);
const ps5LaunchReference = suffix => $(`ps5-launch-reference-${suffix}`);
function ps5SourcesFromStagedJob(job) {
  if (!job?.stagedPath || !job?.manifest?.components) return null;
  const sources = job.manifest.components.filter(item => item.packageBuild?.supported === true).map(item => ({ componentType: item.type, sourcePath: `${job.stagedPath}/components/${item.id}` }));
  return sources.some(item => item.componentType === 'base') ? sources : null;
}
function syncPs5WorkspaceSource(titleStageJobs) {
  if (!ps5Sources) ps5Sources = ps5SourcesFromStagedJob(titleStageJobs.find(job => job.status === 'staged'));
  if (ps5Sources?.length) $('ps5-native-package-source').value = ps5Sources.find(item => item.componentType === 'base')?.sourcePath || '';
}
function setPs5Status(message, stateName = '') { if (ps5InstallFlowCurrent()) return; const element = $('ps5-native-package-readiness'); element.textContent = stateName === 'blocked' && typeof friendlyMessage === 'function' ? friendlyMessage(message) : message; element.dataset.state = stateName; element.hidden = !message; }


function ps5InstallFlowCurrent(flow = ps5InstallFlow) {
  return !!flow && ps5InstallFlow === flow && flow.game === state.currentGame && flow.generation === ps5CaptureGeneration
    && String(flow.packageSetId) === $('ps5-native-package-set').value && !$('ps5-native-packages-overlay').hidden;
}
async function ps5InstallContextCurrent(flow) {
  if (!ps5InstallFlowCurrent(flow)) return false;
  try {
    const profile = await ps5CaptureProfile();
    if (!ps5InstallFlowCurrent(flow)) return false;
    if (!flow.profile || !profile || profile.id !== flow.profile.id || profile.revision !== flow.profile.revision) {
      flow.phase = 'blocked'; flow.percent = null; flow.error = window.t('ps5Install.contextChanged'); renderPs5InstallFlow(); return false;
    }
    return true;
  } catch (_) {
    if (ps5InstallFlowCurrent(flow)) { flow.phase = ps5InstallId || flow.uncertain ? 'interrupted' : 'blocked'; flow.percent = null; flow.error = window.t('ps5Install.contextUnavailable'); renderPs5InstallFlow(); }
    return false;
  }
}
async function reconcilePs5PackageInstall(flow) {
  if (!await ps5InstallContextCurrent(flow)) return;
  try {
    const operations = await window.pork.ps5NativePackageRestoreList();
    if (!await ps5InstallContextCurrent(flow)) return;
    const matches = operations.filter(operation => operation.approvedPlan?.tokenSha256 === flow.plan.planIdentitySha256
      && operation.titleId === flow.game.game_id && Number(operation.packageSetId) === flow.packageSetId
      && operation.consoleContext?.id === flow.profile.id && operation.consoleContext?.revision === flow.profile.revision);
    if (matches.length === 1) {
      ps5InstallId = matches[0].id; flow.uncertain = false; flow.error = null; Object.assign(flow, ps5InstallProgress(matches[0])); renderPs5InstallFlow();
      void monitorPs5NativePackageInstall(ps5InstallId); return;
    }
    // Absence in a read-only listing does not prove that a pending request never arrived.
    flow.phase = 'interrupted'; flow.percent = null; flow.error = window.t('ps5Install.outcomeUnknown'); renderPs5InstallFlow();
  } catch (_) { if (ps5InstallFlowCurrent(flow)) { flow.phase = 'interrupted'; renderPs5InstallFlow(); } }
}
function ps5InstallProgress(operation) {
  const component = operation.components?.[operation.currentIndex] || {};
  const timing = { startedAt: operation.createdAt, lastUpdateAt: operation.updatedAt, stagePhase: null };
  if (operation.status === 'queued') return { phase: 'queued', percent: null, queueDetail: operation.queueDetail };
  if (['preparing', 'staging', 'installing'].includes(operation.status) && ['provider_preflight', 'target_scan', 'remote_verification', 'submitting'].includes(operation.preparationPhase)) {
    const stageProgress = operation.preparationPhase === 'remote_verification' ? component.stagingProgress : component.preparationProgress;
    return { ...timing, phase: 'staging', stagePhase: operation.preparationPhase, stageProgress, percent: stageProgress?.total > 0 && Number.isFinite(stageProgress.transferred) ? Math.min(100, Math.floor(stageProgress.transferred / stageProgress.total * 100)) : null };
  }
  if (operation.status === 'staging') {
    const progress = component.stagingProgress || {}, stagePhase = ['source_validation', 'uploading', 'source_recheck'].includes(progress.phase) ? progress.phase : 'uploading';
    return { ...timing, phase: 'staging', stagePhase, stageProgress: progress, percent: stagePhase === 'uploading' && Number.isFinite(progress.percent) ? Math.max(0, Math.min(100, progress.percent)) : null };
  }
  if (operation.status === 'installed_observed') return { phase: 'done', percent: 100 };
  if (operation.status === 'awaiting_post_scan') return { ...timing, phase: 'verifying', percent: null };
  if (operation.status === 'installing') {
    const total = Number(component.total || component.size || 0), bytes = Number(component.installedBytes || component.downloaded || 0);
    return { ...timing, phase: 'installing', stageProgress: { total, transferred: bytes }, percent: total > 0 && bytes > 0 ? Math.min(100, Math.floor(bytes / total * 100)) : null };
  }
  return { phase: operation.status === 'preparing' ? 'starting' : 'blocked', percent: null };
}
function renderPs5InstallFlow() {
  const flow = ps5InstallFlowCurrent() ? ps5InstallFlow : null, box = $('ps5-install-feedback');
  box.hidden = !flow;
  for (const input of $('ps5-package-component-options').querySelectorAll('[data-ps5-component]')) {
    const required = ps5ComponentSelection?.components.find(item => String(item.componentId) === input.dataset.ps5Component)?.required;
    input.disabled = Boolean(required || flow && !['blocked', 'done'].includes(flow.phase));
  }
  if (!flow) return;
  if (flow.phase !== 'checking' && flow.clock) { clearInterval(flow.clock); flow.clock = null; }
  const busy = ['checking', 'queued', 'starting', 'staging', 'installing', 'verifying'].includes(flow.phase);
  box.setAttribute('aria-busy', String(busy)); box.dataset.state = flow.phase;
  $('ps5-install-minimize').hidden = !busy || flow.phase === 'checking';
  $('ps5-native-package-readiness').hidden = true;
  $('ps5-native-package-set').disabled = busy || flow.phase === 'review';
  const next = $('ps5-fpkg-guided-next'); next.disabled = flow.phase !== 'blocked'; next.hidden = next.disabled;
  if (!next.disabled) next.textContent = window.t('ps5Install.retry');
  const preparation = flow.phase === 'checking' ? flow.preparation : null;
  const label = flow.error || window.t(preparation ? `ps5Install.prepare.${preparation.phase}` : flow.phase === 'staging' && flow.stagePhase ? `ps5Install.stage.${flow.stagePhase}` : `ps5Install.${flow.phase}`);
  $('ps5-install-progress-label').textContent = `${label}${Number.isFinite(flow.percent) ? ` · ${flow.percent}%` : ''}`;
  const detail = $('ps5-install-detail');
  const transfer = preparation || flow.stageProgress || {};
  const scan = preparation?.phase === 'consoleScan' || flow.phase === 'staging' && flow.stagePhase === 'target_scan';
  const bytes = preparation ? transfer.bytesRead : transfer.transferred;
  const total = preparation ? transfer.totalBytes : transfer.total;
  const showBytes = preparation?.phase === 'hash' || flow.phase === 'staging' && ['uploading', 'remote_verification', 'provider_preflight'].includes(flow.stagePhase)
    || flow.phase === 'installing' && bytes > 0;
  detail.textContent = flow.phase === 'queued' ? flow.queueDetail || ''
    : scan ? `${transfer.rootIndex || '—'}/${transfer.rootCount || (preparation ? 3 : '—')} ${window.t('ps5Install.locations')} · ${transfer.items || 0} ${window.t('ps5Install.gamesChecked')}`
    : showBytes && total > 0 ? `${fmt(bytes || 0)} / ${fmt(total)}` : '';
  detail.hidden = !detail.textContent;
  renderPs5PreparationClock(flow); renderPs5InstallSteps(flow);
  $('ps5-fpkg-guided-step').textContent = '';
  const progress = $('ps5-install-progress'); progress.hidden = !busy && flow.phase !== 'done';
  if (Number.isFinite(flow.percent)) progress.setAttribute('value', flow.percent); else progress.removeAttribute('value');
  const reviewing = flow.phase === 'review', retry = ['verifyPending', 'interrupted'].includes(flow.phase);
  $('ps5-install-review').hidden = !reviewing;
  if (reviewing) $('ps5-install-review').textContent = `${flow.game.prospero_name || flow.game.title || flow.game.game_id} (${flow.game.game_id}) · ${flow.plan.orderedComponents.map(item => { const role = item.type === 'data-dlc' ? 'dlc' : ['base', 'update', 'dlc'].includes(item.type) ? item.type : 'package'; return `${window.t('ps5Install.component.' + role)} · v${item.version || '—'} · ${fmt(item.size)}`; }).join(' + ')}`;
  const confirm = $('ps5-install-confirm'); confirm.hidden = !reviewing && !retry; confirm.disabled = busy;
  $('ps5-install-backport').hidden = !(flow.phase === 'blocked' && flow.backportOffer); $('ps5-install-backport').disabled = Boolean(flow.backportBusy);
  confirm.textContent = window.t(retry ? 'ps5Install.checkAgain' : 'ps5Install.confirm');
  $('ps5-install-back').hidden = !reviewing && flow.phase !== 'checking';
}
async function confirmPs5PackageInstall() {
  const flow = ps5InstallFlow;
  if (!ps5InstallFlowCurrent(flow)) return;
  if (['verifyPending', 'interrupted'].includes(flow.phase)) { flow.phase = 'verifying'; flow.error = null; renderPs5InstallFlow(); if (flow.uncertain) await reconcilePs5PackageInstall(flow); else if (await ps5InstallContextCurrent(flow)) void monitorPs5NativePackageInstall(ps5InstallId); return; }
  if (flow.phase !== 'review') return;
  if (!flow.plan.expiresAt || flow.plan.expiresAt <= Date.now()) { flow.phase = 'blocked'; flow.error = window.t('ps5Install.expired'); renderPs5InstallFlow(); return; }
  flow.phase = 'starting'; flow.percent = null; renderPs5InstallFlow();
  ps5FpkgGuidedAuto = new Set();
  try {
    if (!await ps5InstallContextCurrent(flow)) return;
    const result = await window.pork.ps5NativePackageRestore({ titleId: flow.game.id, packageSetId: flow.packageSetId, componentIds: flow.componentIds, planToken: flow.plan.planToken, confirmation: flow.plan.confirmation });
    if (!await ps5InstallContextCurrent(flow)) return;
    ps5InstallId = result.operationId;
    if (result.status === 'queued') { Object.assign(flow, ps5InstallProgress(result)); renderPs5InstallFlow(); }
    void monitorPs5NativePackageInstall(result.operationId);
  } catch (error) {
    if (!ps5InstallFlowCurrent(flow)) return;
    if (['PS5_PKG_INSTALL_PREFLIGHT', 'PS5_FPKG_INSTALL_RUNTIME_NOT_READY', 'PS5_FPKG_DPI_V2_NOT_READY', 'PS5_PKG_PLAN_CHANGED', 'PS5_PKG_PROVIDER_CHANGED', 'PS5_PKG_TARGET_PRESENT', 'PS5_PKG_INSTALL_BUSY', 'PS5_PKG_QUEUE_LIMIT', 'PS5_PKG_RECONCILIATION_REQUIRED', 'PS5_PKG_COMPONENT_POST_SCAN_REQUIRED', 'PS5_PKG_INSTALL_KNOWN_REJECTED'].includes(error.code)) { flow.phase = 'blocked'; flow.error = error.message; renderPs5InstallFlow(); return; }
    flow.phase = 'interrupted'; flow.percent = null; flow.uncertain = true; flow.error = null; renderPs5InstallFlow();
    await reconcilePs5PackageInstall(flow);
  }
}
function cancelPs5PackageInstallPreparation() {
  if (!ps5InstallFlowCurrent() || !['checking', 'review'].includes(ps5InstallFlow.phase)) return;
  ps5InstallFlow = null; $('ps5-native-package-set').disabled = false; $('ps5-fpkg-guided-next').disabled = false;
  $('ps5-native-package-readiness').hidden = false; renderPs5FpkgGuided(); renderPs5InstallFlow();
}
function resumePs5PackageInstall(operation) {
  if (ps5InstallFlowCurrent() || !operation || !['queued', 'preparing', 'staging', 'installing', 'awaiting_post_scan'].includes(operation.status)
    || operation.titleId !== state.currentGame?.game_id || String(operation.packageSetId) !== $('ps5-native-package-set').value) return;
  ps5InstallId = operation.id;
  ps5InstallFlow = { game: state.currentGame, generation: ps5CaptureGeneration, packageSetId: operation.packageSetId, profile: operation.consoleContext, ...ps5InstallProgress(operation) };
  renderPs5InstallFlow(); void monitorPs5NativePackageInstall(operation.id);
}
// Plaintext fPKGs only start when the PS5 boot chain has what they need; this check only reads.
// The standard builder only gets a recommendation; switching stays the user's click.
async function renderPs5FpkgConsoleReadiness() {
  const box = $('ps5-fpkg-guided-console'); const plaintext = ps5FpkgGuided?.builderKind === 'ps5upload-plaintext';
  box.hidden = true; $('ps5-fpkg-guided-recommend').hidden = true;
  if ($('ps5-native-packages-overlay').dataset.intent === 'install') return;
  if (!ps5FpkgGuided || typeof window.pork.ps5FpkgConsoleReadiness !== 'function') return;
  const pending = ps5FpkgGuided;
  pending.consoleConfigured = false; renderPs5FpkgGuided();
  let result;
  try { result = await window.pork.ps5FpkgConsoleReadiness(); }
  catch (error) { if (plaintext) { box.hidden = false; $('ps5-fpkg-guided-console-summary').textContent = plainTransportError(error.message); $('ps5-fpkg-guided-checks').innerHTML = ''; } return; }
  if (ps5FpkgGuided !== pending) return;
  if (!plaintext) { $('ps5-fpkg-guided-recommend').hidden = result.checks.find(check => check.id === 'firmware')?.status !== 'ok'; return; }
  $('ps5-fpkg-guided-console-summary').textContent = window.t(result.configurationReady === true ? 'ps5Fpkg.console.ready' : 'ps5Fpkg.console.summary');
  $('ps5-fpkg-guided-checks').innerHTML = result.checks.map(check => {
    const text = window.tf(`ps5Fpkg.console.${check.id}.${check.status}`, check.id, { value: check.value || check.available || '—', required: check.required });
    const conflict = check.conflicts?.length ? ` ${window.tf('ps5Fpkg.console.kstuffLite.conflict', '', { conflicts: check.conflicts.join(', ') })}` : '';
    return `<li data-state="${escHtml(check.status)}">${escHtml(text + conflict)}</li>`;
  }).join('');
  box.hidden = false; $('ps5-fpkg-guided-recheck').hidden = false;
  ps5FpkgGuided.consoleConfigured = result.configurationReady === true; renderPs5FpkgGuided();
}
function ps5FpkgGuidedSteps({ builderAvailable, discovered, captured, capturing, captureBusy, building, sets, install, launchOutcome, contentVerified, consoleConfigured, builderKind, installOnly, unverified, onConsole = true }) {
  const backup = capturing ? ['copying'] : captureBusy ? ['captureBusy'] : building ? ['building'] : sets ? ['done'] : captured ? (builderAvailable ? ['build', 'ps5-native-package-create'] : ['builderMissing']) : discovered ? ['copy', 'ps5-staging-run'] : ['find', 'ps5-staging-discover'];
  const finished = ['installed_observed', 'launch_verified', 'launch_failed'].includes(install);
  const installed = finished && !installOnly && onConsole !== false;
  const current = finished && !installed ? null : install;
  const next = launchOutcome === 'outcome_unknown' && !(finished && !installed) ? ['outcomeUnknown'] : current === 'interrupted' ? ['reconcile','ps5-native-package-reconcile'] : !sets ? [unverified ? 'verifyPackage' : 'needPackage'] : ['queued', 'preparing', 'staging', 'installing', 'launch_preflight_pending', 'launch_test_pending', 'launching'].includes(current) ? ['busy'] : current === 'awaiting_post_scan' ? ['check', 'ps5-native-package-verify'] : current === 'installed_observed' ? ['launch', 'ps5-native-package-launch'] : current === 'launch_verified' ? [contentVerified ? 'done' : 'contentUnverified'] : current === 'launch_failed' ? ['launchFailed'] : !installOnly && builderKind === 'ps5upload-plaintext' && consoleConfigured !== true ? ['consoleNotReady'] : ['install', 'ps5-native-package-restore'];
  const progress = {
    copy: captured ? 'done' : sets ? 'skipped' : 'current',
    package: sets ? 'done' : captured ? 'current' : 'todo',
    install: installed ? 'done' : sets ? 'current' : 'todo',
    launch: current === 'launch_verified' && contentVerified ? 'done' : current === 'launch_failed' ? 'failed' : installed ? 'current' : 'todo',
  };
  const steps = { backup: { step: backup[0], action: backup[1] || null }, install: { step: next[0], action: next[1] || null } };
  return { ...steps, next: sets || installOnly ? steps.install : steps.backup, progress };
}
const PS5_FPKG_GUIDED_AUTO_STEPS = ['copy', 'build', 'check'];
let ps5FpkgGuided = null; let ps5FpkgGuidedAuto = null;
const ps5FpkgGuidedCurrent = () => ps5FpkgGuidedSteps({ ...ps5FpkgGuided, discovered: Boolean(ps5Discovery?.components?.length) });
function renderPs5FpkgGuided(input) {
  if (input) ps5FpkgGuided = input; if (!ps5FpkgGuided) return;
  const steps = ps5FpkgGuidedCurrent(); const next = steps.next;
  $('ps5-fpkg-guided-builder').value = ps5FpkgGuided.builderKind;
  for (const item of $('ps5-fpkg-guided-progress').children) item.dataset.state = steps.progress[item.dataset.stage];
  $('ps5-fpkg-guided-step').textContent = window.t(`ps5Fpkg.guided.${steps.next === steps.install ? 'install' : 'backup'}.step.${next.step}`);
  const button = $('ps5-fpkg-guided-next'); button.hidden = !next.action;
  if (next.action) button.textContent = window.t(`ps5Fpkg.guided.next.${next.step}`);
  if (ps5FpkgGuidedAuto && next.action && PS5_FPKG_GUIDED_AUTO_STEPS.includes(next.step) && !ps5FpkgGuidedAuto.has(next.step)) { ps5FpkgGuidedAuto.add(next.step); $(next.action).click(); }
  renderPs5InstallFlow();
}
function setPs5FpkgEvidence(id, message, stateName = 'unknown') { const element = $(id); if (!element) return; element.removeAttribute('data-i18n'); element.textContent = message; element.dataset.state = stateName; }
const ps5Qualified = op => op?.productionRestorable === true && op?.installedContentVerified === true;
function renderPs5RestoreQualification(operation) {
  renderPs5InstallDiagnostics(operation);
  const launchButton = $('ps5-native-package-launch');
  launchButton.disabled = true;
  if (!operation) {
    ps5InstallId = null;
    setPs5FpkgEvidence('ps5-native-restore-evidence', ps5Text('evidence.notInstalled'), 'unproven');
    return;
  }
  ps5InstallId = operation.id;
  if (operation.status === 'launch_verified') {
    setPs5FpkgEvidence('ps5-native-restore-evidence', ps5Text(ps5Qualified(operation) ? 'launch.qualified' : 'launch.contentUnverified'), ps5Qualified(operation) ? 'qualified' : 'unproven');
  } else if (operation.status === 'launch_failed') {
    setPs5FpkgEvidence('ps5-native-restore-evidence', `${ps5Text('launch.failed')} · ${operation.error?.code || 'PS5_FPKG_LAUNCH_UNVERIFIED'}`, 'failed');
  } else if (operation.status === 'launching') {
    setPs5FpkgEvidence('ps5-native-restore-evidence', ps5Text('launch.observing'), 'running');
  } else if (operation.status === 'interrupted' && operation.launchOutcome === 'outcome_unknown') {
    setPs5FpkgEvidence('ps5-native-restore-evidence', ps5Text('launch.unknown'), 'failed');
  } else if (operation.status === 'installed_observed') {
    setPs5FpkgEvidence('ps5-native-restore-evidence', ps5Text('launch.pending', 'Installed · launch verification pending'), 'pending');
    launchButton.disabled = false;
  } else {
    setPs5FpkgEvidence('ps5-native-restore-evidence', ps5Text('evidence.installPending'), 'unproven');
  }
}
function renderPs5UpstreamControl(control = {}) {
  const ready = control.status === 'ready'; const proven = control.installTrust?.status === 'post-scan-proven';
  ps5Control('trust').textContent = proven ? ps5Text('control.proven') : ps5Text('control.unproven', 'Unproven');
  ps5Control('trust').dataset.trust = proven ? 'post-scan-proven' : 'unproven';
  ps5Control('status').textContent = ready ? `${ps5Text('control.ready')} · ${String(control.sha256 || '').slice(0, 12)}…` : ps5Text('control.notImported');
  ps5Control('import').disabled = ready;
  ps5Control('restore').disabled = !ready;
  ps5Control('verify').disabled = !ps5ControlId;
}


function renderPs5P15R2Qualification(status = {}, preflight = ps5P15R2LastPreflight) {
  const matrix = Array.isArray(preflight?.matrix) ? preflight.matrix : [];
  const body = $('ps5-p15-r2-matrix');
  body.innerHTML = matrix.length
    ? matrix.map(row => {
      const kstuff = row.gate === 'kstuff' ? preflight?.evidence?.kstuff : null;
      const evidence = kstuff
        ? `<code class="ps5-p15-r2-kstuff-evidence">${escHtml(JSON.stringify({ reason: row.reason || null, ...kstuff }))}</code>`
        : escHtml(row.reason || 'exact');
      return `<tr><td>${escHtml(row.gate)}</td><td data-result="${escHtml(row.result)}">${escHtml(row.result)}</td><td>${evidence}</td></tr>`;
    }).join('')
    : `<tr><td colspan="3">${escHtml(ps5Text('r4.notCollected'))}</td></tr>`;
  const profileCreated = Boolean(status.profile);
  const budget = status.budget || { state: 'blocked', used: 0, total: 1 };
  const ready = preflight?.allGatesPass === true;
  const label = profileCreated
    ? ps5Text('r4.ready')
    : preflight
      ? ready ? ps5Text('r4.allPass') : ps5Text('r4.blocked')
      : ps5Text('r4.statusPending');
  $('ps5-p15-r2-state').textContent = `${label} · ${budget.used || 0}/${budget.total || 1}`;
  $('ps5-p15-r2-qualify').disabled = !ready || profileCreated || budget.state === 'consumed' || ps5P15R2QualificationAttempted;
}
function renderPs5LaunchReference(reference = {}) {
  const ready = reference.status === 'ready'; const installed = reference.installTrust?.status === 'post-scan-proven';
  ps5LaunchReference('trust').textContent = installed ? ps5Text('launchReference.launchRequired') : ps5Text('launchReference.unproven', 'Unproven');
  ps5LaunchReference('trust').dataset.trust = installed ? 'post-scan-proven' : 'unproven';
  ps5LaunchReference('status').textContent = ready ? `${ps5Text('launchReference.ready', 'Verified websrv launcher.')} · ${String(reference.sha256 || '').slice(0, 12)}…` : ps5Text('launchReference.notImported', 'Not imported.');
  ps5LaunchReference('import').disabled = ready;
  ps5LaunchReference('restore').disabled = !ready;
  ps5LaunchReference('verify').disabled = !ps5ReferenceId;
}
async function monitorPs5ReferenceInstall(operationId, { active, element, key, label, awaiting, dpiAwaiting, completed }) {
  while (active() === operationId) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    let operation;
    try { operation = await window.pork.ps5NativePackageRestoreStatus(operationId); }
    catch (error) { element('status').textContent = plainTransportError(error.message); return; }
    const component = operation.components?.[operation.currentIndex];
    if (operation.status === 'staging' || operation.status === 'installing') {
      const progress = operation.status === 'staging' ? Number(component?.stagingProgress?.percent || 0) : (() => { const total = Number(component?.total || component?.size || 0); return total > 0 ? Math.min(100, Math.floor((Number(component?.downloaded || component?.installedBytes || 0) / total) * 100)) : 0; })();
      element('status').textContent = `${ps5Text(`${key}.${operation.status}`, `${operation.status === 'staging' ? 'Staging' : 'Installing'} ${label}`)} · ${progress}%`;
      continue;
    }
    if (operation.status === 'awaiting_post_scan') { element('status').textContent = component?.acceptedUnverified && dpiAwaiting ? ps5Text(`${key}.dpiAwaitingScan`, dpiAwaiting) : ps5Text(`${key}.awaitingScan`, awaiting); element('verify').disabled = false; return; }
    if (operation.status === 'installed_observed' && completed) { element('status').textContent = completed; return; }
    element('status').textContent = operation.error?.message || operation.status; return;
  }
}
async function monitorPs5A8ControlLaunch(operationId) {
  while (ps5A8Id === operationId) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    let operation;
    try { operation = await window.pork.ps5NativePackageRestoreLaunchStatus(operationId); }
    catch (error) { ps5A8Control('status').textContent = plainTransportError(error.message); return; }
    renderPs5A8Control({ status: 'ready' }, operation);
    if (operation.status === 'launch_verified' || operation.status === 'launch_failed') return;
    if (operation.status !== 'launching') { ps5A8Control('status').textContent = operation.error?.message || operation.status; return; }
  }
}
async function monitorPs5A10ControlLaunch(operationId) {
  while (ps5A10Id === operationId) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    let operation; let runtime;
    try {
      [operation, runtime] = await Promise.all([
        window.pork.ps5NativePackageRestoreLaunchStatus(operationId),
        window.pork.ps5P15A10('runtime-status'),
      ]);
    } catch (error) { ps5A10Control('status').textContent = plainTransportError(error.message); return; }
    renderPs5A10Control({ status: 'ready' }, operation, runtime);
    if (operation.status === 'launch_verified' || operation.status === 'launch_failed') return;
    if (operation.status !== 'launching') { ps5A10Control('status').textContent = operation.error?.message || operation.status; return; }
  }
}
async function monitorPs5NativePackageInstall(operationId) {
  const game = state.currentGame, generation = ps5CaptureGeneration, flow = ps5InstallFlow;
  const current = () => ps5InstallId === operationId && state.currentGame === game && ps5CaptureGeneration === generation;
  // A status read can fail once during a long install (a network hiccup, a server restart); it is tried
  // again with a growing wait before the flow says "interrupted" (2026-11-20, like the build tracker).
  let readFailures = 0;
  while (current()) {
    await new Promise(resolve => setTimeout(resolve, readFailures ? Math.min(30_000, 2000 * 2 ** readFailures) : 2000));
    if (!current()) return;
    let operation;
    try { operation = await window.pork.ps5NativePackageRestoreStatus(operationId); readFailures = 0; }
    catch (error) {
      if (++readFailures <= 3 && current()) continue;
      if (current()) {
        if (ps5InstallFlowCurrent(flow)) { flow.phase = 'interrupted'; flow.percent = null; flow.error = null; renderPs5InstallFlow(); }
        else setPs5Status(error.message, 'blocked');
      }
      return;
    }
    if (!current()) return;
    if (flow && !await ps5InstallContextCurrent(flow)) return;
    const progress = ps5InstallProgress(operation);
    if (ps5InstallFlowCurrent(flow)) { Object.assign(flow, progress); renderPs5InstallFlow(); }
    if (['queued', 'preparing', 'staging', 'installing'].includes(operation.status)) {
      $('ps5-native-package-cancel').disabled = !['queued', 'installing'].includes(operation.status);
      continue;
    }
    $('ps5-native-package-cancel').disabled = true;
    if (operation.status === 'awaiting_post_scan') {
      ps5FpkgGuidedAuto?.add('check');
      try {
        const result = await window.pork.ps5NativePackageRestoreVerify({ titleId: game.game_id, operationId });
        if (!current() || flow && !await ps5InstallContextCurrent(flow)) return;
        if (ps5InstallFlowCurrent(flow)) { flow.phase = result.verified === true ? 'done' : 'verifyPending'; flow.percent = result.verified === true ? 100 : null; flow.error = null; renderPs5InstallFlow(); }
        await refreshPs5PackageWorkspace();
      } catch (error) { if (current() && ps5InstallFlowCurrent(flow)) { flow.phase = 'verifyPending'; flow.percent = null; flow.error = error.message; renderPs5InstallFlow(); } }
      return;
    }
    if (operation.status === 'installed_observed') {
      await refreshPs5PackageWorkspace(); if (current() && (!flow || await ps5InstallContextCurrent(flow))) { renderPs5RestoreQualification(operation); renderPs5InstallFlow(); } return;
    }
    if (ps5InstallFlowCurrent(flow)) { flow.phase = operation.status === 'interrupted' ? 'interrupted' : 'blocked'; flow.percent = null; flow.error = operation.error?.message || window.t('ps5Install.blocked'); flow.backportOffer = operation.error?.code === 'PS5_PKG_FIRMWARE_TOO_NEW'; renderPs5InstallFlow(); }
    else setPs5Status(operation.error?.message || operation.status, 'blocked');
    return;
  }
}
async function monitorPs5NativePackageBuild(jobId) {
  const generation = ps5CaptureGeneration, folderContext = ps5FolderState;
  if (ps5BuildMonitor?.id === jobId && ps5BuildMonitor.generation === generation) return;
  const monitor = ps5BuildMonitor = { id: jobId, generation };
  const current = () => ps5CaptureGeneration === generation && (!folderContext || ps5FolderState === folderContext);
  const phaseKeys = {
    analysis_queued: ['phase.queued', 'Queued'], source_analysis: ['phase.sourceAnalysis'],
    queued: ['phase.queued', 'Queued'], source_validation: ['phase.sourceValidation', 'Validating source evidence'],
    component_build: ['phase.componentBuild', 'Building package components'], artifact_verification: ['phase.artifactVerification', 'Validating FIH and CNT structures'],
    built: ['phase.built', 'Artifacts built'], registering: ['phase.registering', 'Registering verified artifacts'],
    registration_pending: ['phase.registrationPending', 'Registration retry queued'],
  };
  let failures = 0, delay = 0;
  const showReadError = message => {
    if (folderContext && current()) { folderContext.monitorError = message; renderPs5Folder(); }
    setPs5Status(message, 'blocked');
  };
  try {
    while (ps5BuildMonitor === monitor && current()) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (ps5BuildMonitor !== monitor || !current()) return;
      let job;
      try { job = await window.pork.ps5NativePackageJob(jobId); }
      catch (error) {
        if (ps5BuildMonitor !== monitor || !current()) return;
        const terminal = [401, 403].includes(error.status) || ['SESSION_CHANGED', 'PS5_PACKAGE_JOB_NOT_FOUND'].includes(error.code);
        failures++; delay = Math.min(16000, 2000 * 2 ** failures);
        if (terminal || failures > 3) { showReadError(plainTransportError(error.message)); return; }
        showReadError(ps5FolderText('reconnecting')); continue;
      }
      if (ps5BuildMonitor !== monitor || !current()) return;
      failures = 0; delay = 2000;
      if (ps5FolderState?.job?.id === jobId) { ps5FolderState.job = job; ps5FolderState.monitorError = null; renderPs5Folder(); }
      const terminal = job.status === 'package_ready' && !ps5FolderContinuationPending(job)
        || ['package_blocked', 'artifact_registered', 'built_unregistered', 'failed', 'interrupted','cancelled'].includes(job.status)
        || job.status === 'registration_pending' && job.error;
      if (terminal) {
        ps5BuildMonitor = null;
        await refreshPs5PackageWorkspace();
        if (!current()) return;
        if (job.status === 'artifact_registered' && job.registration?.packageSetId) {
          $('ps5-native-package-set').value = String(job.registration.packageSetId);
          await refreshPs5PackageWorkspace();
          if (current()) setPs5Status(ps5Text('create.completed'), 'ready');
        } else if(job.status==='cancelled'||job.phase==='analysis_cancelled'){
          setPs5Status(ps5FolderText('cancelled'),'blocked');
        } else if (!['package_ready', 'package_blocked'].includes(job.status)) {
          setPs5Status(job.error || ps5Text('create.unregistered'), 'blocked');
        }
        return;
      }
      const [key, fallback] = phaseKeys[job.phase] || ['phase.running', 'Build in progress'];
      const component = job.componentProgress?.find(item => ['building', 'verifying'].includes(item.status));
      const suffix = component ? ' · ' + String(component.type || '').toUpperCase() : '';
      setPs5Status(ps5Text(key, fallback) + suffix, 'running');
    }
  } catch (error) { if (current()) showReadError(plainTransportError(error.message)); }
  finally { if (ps5BuildMonitor === monitor) ps5BuildMonitor = null; }
}
function ps5PackageJobWorking(job) {
  return ['analyzing', 'queued', 'source_validating', 'building', 'package_validating', 'registering'].includes(job?.status)
    || job?.status === 'registration_pending' && (job.registrationRunning ?? !job.error);
}
function syncPs5PackageIntent(installing) {
  $('ps5-native-packages-overlay').dataset.intent = installing ? 'install' : 'build';
  $('ps5-native-packages-title').textContent = ps5Text(installing ? 'install' : 'title');
  $('ps5-native-packages-title').dataset.i18n = `ps5NativePackages.${installing ? 'install' : 'title'}`;
  $('ps5-fpkg-guided-title').textContent = installing ? ps5Text('install') : window.t('ps5Fpkg.guided.title');
  $('ps5-fpkg-guided-title').dataset.i18n = installing ? 'ps5NativePackages.install' : 'ps5Fpkg.guided.title';
  $('ps5-fpkg-guided-progress').hidden = installing;
  $('ps5-native-package-jobs').closest('section').hidden = !$('ps5-native-packages-overlay').querySelector('.ps5-fpkg-advanced').open;
  $('ps5-folder-console').querySelector('summary').hidden = installing;
  if (installing) $('ps5-folder-console').open = true;
}
function renderPs5PackageComparison(result) {
  const trustText = trust => trust.status === 'post-scan-proven'
    ? ps5Text('compare.proven')
    : trust.status === 'appinst-rejected'
      ? `${ps5Text('compare.rejected', 'AppInst rejected')} · 0x${Number(trust.appInstError || 0).toString(16).toUpperCase()}`
      : ps5Text('compare.unproven');
  const differenceRows = result.differences.length
    ? result.differences.map(item => `<li><strong>${escHtml(item.component)}</strong><span>${escHtml(item.kind)} · ${escHtml(item.fields.join(', '))}</span></li>`).join('')
    : `<li><strong>${escHtml(ps5Text('compare.identical'))}</strong><span>${escHtml(ps5Text('compare.identicalDetail'))}</span></li>`;
  $('ps5-package-comparison-result').innerHTML = `<div class="ps5-package-comparison-trust"><span><small>${escHtml(ps5Text('compare.candidate', 'Candidate'))}</small><strong data-trust="${escHtml(result.candidateTrust.status)}">${escHtml(trustText(result.candidateTrust))}</strong></span><i aria-hidden="true">↔</i><span><small>${escHtml(ps5Text('compare.reference', 'Reference'))}</small><strong data-trust="${escHtml(result.referenceTrust.status)}">${escHtml(trustText(result.referenceTrust))}</strong></span></div><ul>${differenceRows}</ul><p>${escHtml(ps5Text(`compare.next.${result.nextAction}`, result.nextAction))}</p>`;
}
async function refreshPs5PackageWorkspace(requestedSetId) {
  const workspaceCurrent = ps5CaptureWorkspaceCurrent(), sequence = ++ps5WorkspaceRefreshSequence;
  const current = () => workspaceCurrent() && sequence === ps5WorkspaceRefreshSequence;
  const game = state.currentGame; if (!game || !isPs5NativeWorkspaceTitle(game.game_id)) return;
  await window.ChimeraModuleLoader.ensureForPage('ps5-package-controls');
  if(!current())return;
  const advanced = $('ps5-native-packages-overlay').querySelector('.ps5-fpkg-advanced')?.open;
  const diagnostic = (method, ...args) => advanced ? window.pork[method](...args).catch(error => ({ status: 'unavailable', reason: plainTransportError(error.message) })) : Promise.resolve({});
  const profile = await ps5CaptureProfile();
  const [builder, jobs, stageJobs, packageData, control, a8Control, a10Control, a10Runtime, launchReference, installs, r2Status] = await Promise.all([window.pork.ps5NativePackageBuilderStatus(), window.pork.ps5NativePackageJobs(), window.pork.ps5ConsoleStagingJobs(), window.pork.packageRecipesList(game.id), diagnostic('ps5UpstreamControl', 'status'), diagnostic('ps5A8DistinctControl', 'status'), diagnostic('ps5A10TransitionControl', 'status'), diagnostic('ps5P15A10', 'runtime-status'), diagnostic('ps5LaunchReference', 'status'), window.pork.ps5NativePackageRestoreList(), diagnostic('ps5P15R2Status')]);
  const currentProfile = await ps5CaptureProfile();
  if (!current() || !samePs5CaptureProfile(profile, currentProfile)) return;
  if (ps5InstallFlow?.profile && (!profile || ps5InstallFlow.profile.id !== profile.id || ps5InstallFlow.profile.revision !== profile.revision)) {
    ps5InstallId = null; ps5InstallFlow.phase = 'blocked'; ps5InstallFlow.percent = null;
    ps5InstallFlow.error = window.t('ps5Install.contextChanged'); renderPs5InstallFlow();
  }
  const awaiting = (installs || []).filter(item => item.status === 'awaiting_post_scan').sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  const a8Operation = (installs || []).filter(item => item.titleId === 'CHIM00002'
    && Number(item.packageSetId) === Number(a8Control.packageSetId)
    && item.components?.length === 1
    && item.components[0]?.sha256 === a8Control.sha256
    && Number(item.components[0]?.size) === Number(a8Control.size)).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))[0] || null;
  const a10Operation = (installs || []).filter(item => item.titleId === 'CHIM00003'
    && Number(item.packageSetId) === Number(a10Control.packageSetId)
    && item.components?.length === 1
    && item.components[0]?.sha256 === a10Control.sha256
    && Number(item.components[0]?.size) === Number(a10Control.size)).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))[0] || null;
  ps5ControlId = awaiting.find(item => item.titleId === 'PPSA99099')?.id || null;
  ps5ReferenceId = awaiting.find(item => item.titleId === 'FAKE00000')?.id || null;
  ps5A8Id = a8Operation?.id || null;
  ps5A10Id = a10Operation?.id || null;
  if (a8Operation || a8Control.status !== 'ready') ps5A8ControlPlan = null;
  if (a10Operation || a10Control.status !== 'ready') ps5A10ControlPlan = null;
  renderPs5UpstreamControl(control);
  renderPs5P15R2Qualification(r2Status);
  renderPs5A8Control(a8Control, a8Operation);
  renderPs5A10Control(a10Control, a10Operation, a10Runtime);
  renderPs5LaunchReference(launchReference);
  setPs5Status(builder.available ? '' : ps5Text('builder.blocked'), builder.available ? 'ready' : 'blocked');
  const registered = (packageData.packageSets || []).filter(item => item.platform === 'ps5' && item.manifest?.packageFormat?.container === 'FIH');
  const actions = window.chimeraTitleWorkspace?.packageActions?.(game, registered, ps5FolderState?.sources);
  const sets = actions ? registered.filter(set => actions.packages.some(item => item.packageSetId === set.id)) : registered;
  const installing = !ps5FolderState?.explicitBuild && !ps5FolderState?.backportRebuild && !ps5FolderState?.activityJobId
    && ($('ps5-native-packages-overlay').dataset.intent === 'install' || actions?.hasPackage);
  syncPs5PackageIntent(installing);
  if (installing) setPs5Status('');
  $('ps5-folder-conversion').hidden = installing;
  $('btn-modal-ps5-native-packages').hidden = true;
  $('ps5-local-packages').innerHTML = (actions?.packages || []).filter(item => item.copyId).map(item => `<button class="btn${sets.length ? '' : ' btn-accent'}" data-ps5-package-copy="${item.copyId}">${escHtml(window.t('library.workspace.checkAndContinue'))} · ${escHtml(item.name)}</button>`).join('');
  if (window.chimeraTitleWorkspace?.packageEvidence) { game.packages = actions?.packages || window.chimeraTitleWorkspace.packageEvidence(game, sets); window.chimeraTitleWorkspace.render(game); }
  const setSelect = $('ps5-native-package-set');
  const selectedSet = requestedSetId != null ? String(requestedSetId) : setSelect.value || setSelect.dataset.missingSet;
  const missingSet = selectedSet && !sets.some(item => String(item.id) === selectedSet);
  setSelect.dataset.missingSet = missingSet ? selectedSet : '';
  const builderKind = builder.builderKind === 'ps5upload-plaintext' ? 'ps5upload-plaintext' : 'libprospero';
  const guidedSets = sets.filter(item => (item.manifest?.builder?.product === 'ps5upload-fpkg') === (builderKind === 'ps5upload-plaintext'));
  setSelect.innerHTML = sets.length ? sets.map(item => { const component = item.components[0], file = String(component?.metadata?.absolutePath || component?.originalRelativePath || '').split(/[\\/]/).pop(); const label = installing && item.components.length === 1 && file ? `${file} · ${fmt(component.size)}` : `${ps5NativePackageSetOptionLabel(item)} · ${item.components.length} PKG`; return `<option value="${item.id}">${escHtml(label)}</option>`; }).join('') : `<option value="">${escHtml(ps5Text('packageSet.empty'))}</option>`;
  // Package sets arrive in registration order. The one registered last is the one the owner just made
  // (for example with a backport for this PS5), so the Install window starts on it, not on the oldest.
  setSelect.value = missingSet ? '' : selectedSet || String((guidedSets.at(-1) || sets.at(-1))?.id || '');
  setSelect.closest('label').hidden = !sets.length;
  const comparisonOptions = sets.map(item => `<option value="${item.id}">${escHtml(ps5NativePackageSetOptionLabel(item))}</option>`).join('');
  $('ps5-package-comparison-candidate').innerHTML = comparisonOptions || '<option value="">—</option>';
  $('ps5-package-comparison-reference').innerHTML = comparisonOptions || '<option value="">—</option>';
  if (sets.length > 1) $('ps5-package-comparison-reference').value = String(sets[1].id);
  $('ps5-package-comparison-run').disabled = sets.length < 2;
  renderPs5ComponentChoices(sets.find(set => String(set.id) === setSelect.value));
  const organizationInput = { titleId: game.id, packageSetId: Number(setSelect.value) };
  const installBusy = Boolean(ps5InstallFlowCurrent() && !['blocked', 'done'].includes(ps5InstallFlow.phase));
  $('ps5-package-organize').disabled = !organizationInput.packageSetId || installBusy;
  $('ps5-package-organize-undo').hidden = true;
  $('ps5-package-organize-undo').disabled = installBusy;
  if (organizationInput.packageSetId) void window.pork.ps5PackageOrganizationLatest(organizationInput).then(record => {
    if (!current() || Number(setSelect.value) !== organizationInput.packageSetId) return;
    $('ps5-package-organize-undo').hidden = !record || !['applied', 'recovery_required', 'applying', 'restoring'].includes(record.status);
  }).catch(error => { if (current()) $('ps5-package-organize-state').textContent = plainTransportError(error.message); });
  $('ps5-native-package-restore').disabled = !sets.length || Boolean(missingSet);
  const titleJobs = jobs.filter(job => job.titleId === game.game_id).sort((a, b) => Number(b.createdAt) - Number(a.createdAt));

  const titleStageJobs = stageJobs.filter(job => job.titleId === game.game_id).sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  const busyCapture = stageJobs.find(job => ['inventorying', 'transferring', 'verifying', 'publishing'].includes(job.status));
  const activeCapture = titleStageJobs.find(job => ['inventorying', 'transferring', 'verifying', 'publishing'].includes(job.status) && (!profile || job.sourceIdentity?.profileId === profile.id));
  $('ps5-staging-run').disabled = Boolean(busyCapture) || !ps5Discovery?.components?.length;
  $('ps5-staging-discover').disabled = Boolean(busyCapture);
  const selectedSetValue = setSelect.value;
  const qualificationOperation = ps5WorkspaceInstallOperation(installs, game.game_id, selectedSetValue, $('ps5-native-packages-overlay').dataset.activityInstallId);
  renderPs5RestoreQualification(qualificationOperation);
  if (!profile || qualificationOperation?.consoleContext?.id === profile.id) resumePs5PackageInstall(qualificationOperation);
  const captured = titleStageJobs.find(job => job.status === 'staged' && job.manifest?.components?.length);
  if (captured) {
    const components = captured.manifest.components;
    const complete = components.every(item => item.preservation?.complete === true && item.preservation?.verified === true);
    const files = components.reduce((sum, item) => sum + Number(item.preservation?.fileCount || item.fileCount || 0), 0);
    setPs5FpkgEvidence('ps5-native-preservation-evidence', complete ? `${ps5Text('evidence.backupSafe')} · ${files.toLocaleString()} ${ps5Text('evidence.filesVerified')}` : ps5Text('evidence.backupIncomplete'), complete ? 'safe' : 'failed');
    const baseReadiness = components.find(item => item.type === 'base')?.fpkgReadiness;
    if (baseReadiness?.ready === true) {
      const modules = Number(baseReadiness.modules?.total || 0); const unresolved = Number(baseReadiness.modules?.unresolved || 0);
      setPs5FpkgEvidence('ps5-native-fpkg-readiness-evidence', `${ps5Text('evidence.ready')} · ${modules} ${ps5Text('evidence.modulesInspected')} · ${unresolved} ${ps5Text('evidence.unresolved', 'unresolved')}`, 'ready');
    } else {
      const unresolved = Number(baseReadiness?.modules?.unresolved || 0);
      setPs5FpkgEvidence('ps5-native-fpkg-readiness-evidence', `${ps5Text('evidence.buildBlocked')} · ${unresolved} ${ps5Text('evidence.unresolved', 'unresolved')}`, 'blocked');
    }
  } else {
    setPs5FpkgEvidence('ps5-native-preservation-evidence', ps5Text('evidence.notCaptured'), 'unknown');
    setPs5FpkgEvidence('ps5-native-fpkg-readiness-evidence', ps5Text('evidence.notAnalyzed'), 'unknown');
  }
  syncPs5WorkspaceSource(titleStageJobs);
  $('ps5-native-package-create').disabled = !builder.available || !$('ps5-native-package-source').value;
  const stageRows = titleStageJobs.map(job => `<div class="ps4-package-job"><strong>${escHtml(job.titleId)} · console capture</strong><span class="ps4-package-job-state">${escHtml(job.status)}</span><small>${escHtml((job.components || []).map(item => item.type).join(' + '))} · ${job.manifest ? escHtml(`${job.manifest.components.reduce((sum, item) => sum + item.fileCount, 0)} hashed files`) : escHtml(ps5Text('stage.awaiting'))}</small>${['failed', 'interrupted'].includes(job.status) ? `<button class="btn btn-sm" data-ps5-stage-resume="${escHtml(job.id)}">${escHtml(ps5Text('jobs.resume', 'Resume'))}</button>` : '<span></span>'}</div>`);
  const packageRows = titleJobs.map(job => `<div class="ps4-package-job"><strong>${escHtml(job.titleId)} · native .pkg</strong><span class="ps4-package-job-state">${escHtml(job.status)}</span><small>${escHtml(job.version || '—')} · ${escHtml(`${countOf(job.components?.length || 1, 'component')}`)} · ${escHtml(job.phase || job.container?.validation?.validationLevel || 'awaiting FIH verification')}${job.registration?.folderOutput ? ` · ${escHtml(job.registration.folderOutput)}` : ''}${job.registration?.cleanup ? ` · ${escHtml(ps5Text('workspace.' + job.registration.cleanup.state))}` : ''}</small>${job.status === 'artifact_registered' && sets.some(set => set.id === job.registration?.packageSetId) ? (job.manifest?.components || []).map(component => `<button class="btn btn-sm" data-ps5-native-download="${escHtml(job.id)}" data-component-id="${escHtml(component.id)}">${escHtml(ps5FolderText('download'))} · ${escHtml(component.originalRelativePath)} · ${fmt(component.size)}</button>`).join('') : ['failed', 'interrupted', 'built_unregistered', 'registration_pending'].includes(job.status) ? `<button class="btn btn-sm" data-ps5-native-resume="${escHtml(job.id)}">${escHtml(ps5Text('jobs.resume', 'Resume'))}</button>` : '<span></span>'}</div>`);
  renderPs5FpkgGuided({ builderKind, installOnly: installing, onConsole: window.chimeraLibraryModel?.isInstalled?.(game) !== false, unverified: actions?.packages.some(item => item.copyId), consoleConfigured: builderKind === ps5FpkgGuided?.builderKind ? ps5FpkgGuided.consoleConfigured : undefined, builderAvailable: builder.available, captured: Boolean(captured), capturing: Boolean(activeCapture), captureBusy: Boolean(busyCapture), building: titleJobs.some(ps5PackageJobWorking), sets: sets.length, install: qualificationOperation?.status || null, launchOutcome: qualificationOperation?.launchOutcome, contentVerified: ps5Qualified(qualificationOperation) });
  if ($('ps5-folder-console').open) void renderPs5FpkgConsoleReadiness();
  $('ps5-native-package-jobs').innerHTML = stageRows.length || packageRows.length ? [...stageRows, ...packageRows].join('') : `<p class="hint">${escHtml(ps5Text('jobs.empty'))}</p>`;
  window.i18n?.apply($('ps5-native-packages-overlay'));
  if (ps5FolderState) {
    const folder = ps5FolderState;
    if (folder.activityJobId) bindPs5ActivityFolderJob(folder, titleJobs);
    else if (folder.restoreActiveJob) {
      const active = titleJobs.filter(job => {
        const source = folder.sources.find(item => item.sourceKey === job.sourceSelection?.sourceKey && String(item.copyId) === String(job.sourceSelection?.copyId));
        return ps5PackageJobWorking(job) && source && (!folder.preferredCopyId || String(source.copyId) === folder.preferredCopyId)
          && (!job.sourceSelection.backportKey || source.backports?.some(patch => patch.key === job.sourceSelection.backportKey));
      });
      // Reattach only a single existing operation with an exact available source.
      // Several active variants keep the source picker explicit.
      if (active.length === 1) {
        folder.sourceKey = active[0].sourceSelection.sourceKey; folder.backportKey = active[0].sourceSelection.backportKey || '';
        $('ps5-folder-source').value = folder.sourceKey;
      }
      folder.restoreActiveJob = false;
    }
    if (!folder.activityJobId) folder.job = titleJobs.find(job => job.id === folder.job?.id && ps5FolderJobMatches(folder, job))
      || (ps5FolderJobMatches(folder, folder.job) ? folder.job : null) || titleJobs.find(job => ps5FolderJobMatches(folder, job)) || null;
    if (!folder.activityJobId && folder.job && ['package_ready', 'package_blocked'].includes(folder.job.status) && folder.refreshedJobId !== folder.job.id) {
      folder.refreshedJobId = folder.job.id;
      if (!await reloadPs5FolderSources(folder, folder.job.sourceSelection?.copyId)) return;
      if (!ps5FolderJobMatches(folder, folder.job)) { folder.job = null; folder.error = ps5FolderText('selectionChanged'); }
    }
    renderPs5Folder();
    if (folder.job && (ps5FolderStep(folder) === 'building' || folder.job.status === 'analyzing' || ps5FolderContinuationPending(folder.job))) void monitorPs5NativePackageBuild(folder.job.id);
  }
  if (missingSet) setPs5Status(window.t('library.workspace.packageChanged'), 'blocked');
  if (activeCapture && (!profile || activeCapture.sourceIdentity?.profileId === profile.id)) void monitorPs5ConsoleCapture(activeCapture.id, undefined, profile);
  renderPs5InstallFlow();
}
async function openPs5NativePackageWorkspace(selectedSource = null) {
  ps5CaptureGeneration++; ps5CaptureMonitor = null; ps5BuildMonitor = null;
  const game = state.currentGame; if (!game || !isPs5NativeWorkspaceTitle(game.game_id)) return;
  const openingGeneration = ps5CaptureGeneration, openingRevision = modalRevision;
  await Promise.all(['ps5-install-progress','ps5-package-controls'].map(page=>window.ChimeraModuleLoader.ensureForPage(page)));
  if (state.currentGame !== game || ps5CaptureGeneration !== openingGeneration || modalRevision !== openingRevision) return;
  const current = ps5CaptureWorkspaceCurrent();
  const installing = selectedSource?.intent
    ? selectedSource.intent === 'install'
    : window.chimeraTitleWorkspace?.packageActions?.(game).hasPackage;
  syncPs5PackageIntent(installing);
  $('ps5-folder-conversion').hidden = installing;
  $('ps5-folder-console').querySelector('summary').hidden = installing;
  ps5ComponentSelection = null;
  const conversion = ps5FolderState = { titleId: game.game_id, sources: [], sourceKey: '', job: null, busy: true, restoreActiveJob: true, explicitBuild: selectedSource?.intent === 'build', activityJobId: installing ? null : selectedSource?.activityJobId, preferredCopyId: selectedSource?.localCopyId != null ? String(selectedSource.localCopyId) : null };
  $('ps5-native-packages-overlay').dataset.activityInstallId = installing ? selectedSource?.activityJobId || '' : '';
  $('ps5-folder-console').open = installing;
  $('ps5-native-package-set').value = ''; $('ps5-native-package-set').dataset.missingSet = '';
  $('ps5-native-packages-overlay').querySelector('.ps5-fpkg-advanced').open = false;
  $('ps5-folder-source').innerHTML = '';
  renderPs5Folder();
  ps5FpkgGuided = null; ps5FpkgGuidedAuto = null; ps5InstallFlow = null; $('ps5-install-feedback').hidden = true; $('ps5-native-package-set').disabled = false; $('ps5-fpkg-guided-next').disabled = false; $('ps5-native-package-readiness').hidden = false;
  ps5Discovery = null; ps5Sources = null; ps5A8ControlPlan = null; ps5A10ControlPlan = null; ps5P15R2LastPreflight = null; ps5P15R2QualificationAttempted = false;
  const r4Card = $('ps5-p15-r2-card');
  r4Card.className = 'ps5-upstream-control ps5-p15-r2-qualification chimera-expert-only';
  r4Card.setAttribute('aria-labelledby', 'ps5-p15-r2-title');
  $('ps5-p15-r2-title').textContent = ps5Text('r4.title');
  $('ps5-p15-r2-state').className = 'ps5-upstream-control-status';
  $('ps5-p15-r2-matrix').closest('table').className = 'ps5-p15-r2-matrix';
  Object.assign($('ps5-p15-r2-preflight'), { className: 'btn btn-accent', textContent: ps5Text('r4.preflight') });
  Object.assign($('ps5-p15-r2-qualify'), { className: 'btn btn-teal', textContent: ps5Text('r4.qualify') });
  $('ps5-native-packages-game').textContent = `${game.prospero_name || game.title || game.game_id} · ${game.game_id}`;
  if (typeof openAccessibleDialog === 'function') openAccessibleDialog($('ps5-native-packages-overlay'), $(installing ? 'ps5-native-package-set' : 'ps5-native-packages-close')); else $('ps5-native-packages-overlay').hidden = false;
  let backups = [];
  try {
    [conversion.sources, backups] = installing ? [[], []] : await Promise.all([window.pork.ps5NativeFolderSources(game.game_id, true), window.pork.listBackups(game.game_id).catch(() => [])]);
  } catch (error) { conversion.error = error.message; }
  if (!current()) return;
  conversion.busy = false;
  conversion.rejectedSources = conversion.sources.filter(source => source.eligible === false);
  conversion.sources = conversion.sources.filter(source => source.eligible !== false);
  const preferred = conversion.sources.filter(source => source.copyId === String(selectedSource?.localCopyId));
  conversion.sourceKey = preferred.length === 1 ? preferred[0].sourceKey : conversion.sources.length === 1 ? conversion.sources[0].sourceKey : '';
  if (conversion.sourceKey) conversion.backportKey = ps5FolderRecommendedBackport(conversion);
  $('ps5-folder-source').innerHTML = `<option value="">${escHtml(ps5FolderText('choose'))}</option>` + conversion.sources.map(source => `<option value="${escHtml(source.sourceKey)}">${escHtml(source.label)}${source.version ? ` · v${escHtml(source.version)}` : ''}</option>`).join('');
  $('ps5-folder-source').value = conversion.sourceKey; renderPs5Folder();
  const folder = backups.find(item => item.source !== 'backpork' && item.backup_type === 'folder');
  $('ps5-native-package-source').value = selectedSource?.sourcePath || folder?.backup_path || '';
  if (selectedSource?.sourcePath) ps5Sources = [{ componentType: 'base', sourcePath: selectedSource.sourcePath }];
  $('ps5-native-packages-overlay').dataset.localCopyId = selectedSource?.localCopyId || '';
  try {
    await refreshPs5PackageWorkspace(selectedSource?.packageSetId);
    if (!current()) return;
    if (selectedSource?.packageSetId != null) {
      const requested = String(selectedSource.packageSetId), available = [...$('ps5-native-package-set').options].some(option => option.value === requested);
      if (!available || $('ps5-native-package-set').value !== requested) {
        $('ps5-native-package-set').value = ''; $('ps5-native-package-set').dataset.missingSet = requested; $('ps5-native-package-restore').disabled = true; renderPs5RestoreQualification(null);
        $('ps5-folder-console').open = true; $('ps5-native-package-set').focus(); setPs5Status(window.t('library.workspace.packageChanged'), 'blocked'); return;
      }
    }
    if (current() && installing) {
      $('ps5-folder-console').open = true;
      const picker = $('ps5-native-package-set');
      (picker.value ? picker : $('ps5-local-packages').querySelector('button') || $('ps5-native-packages-close')).focus();
      if (selectedSource?.prepare && selectedSource.packageSetId != null) void preparePs5PackageInstall();
    }
  } catch (error) { setPs5Status(error.message, 'blocked'); }
}
function closePs5NativePackageWorkspace() {
  ps5CaptureGeneration++; ps5CaptureMonitor = null; ps5BuildMonitor = null; ps5FolderState = null; ps5InstallFlow = null;
  // Stop the status monitors: they write into this shared dialog, which the next title reuses.
  ps5InstallId = null; ps5ControlId = null; ps5ReferenceId = null;
  ps5A8Id = null; ps5A10Id = null; ps5FpkgGuidedAuto = null;
  if (typeof closeAccessibleDialog === 'function') closeAccessibleDialog($('ps5-native-packages-overlay')); else $('ps5-native-packages-overlay').hidden = true;
}
$('btn-modal-ps5-native-packages').addEventListener('click', openPs5NativePackageWorkspace);
['ps5-native-packages-close', 'ps5-native-packages-done'].forEach(id => $(id).addEventListener('click', closePs5NativePackageWorkspace));
$('ps5-native-package-source-browse').addEventListener('click', async () => { const folder = await window.pork.selectFolder(); if (!folder) return; ps5Sources = [{ componentType: 'base', sourcePath: folder }]; $('ps5-native-package-source').value = folder; await refreshPs5PackageWorkspace().catch(error => setPs5Status(error.message, 'blocked')); });
$('ps5-native-package-refresh').addEventListener('click', () => refreshPs5PackageWorkspace().catch(error => setPs5Status(error.message, 'blocked')));
for (const action of ['apply', 'restore']) $(action === 'apply' ? 'ps5-package-cleanup' : 'ps5-package-cleanup-undo').addEventListener('click', async () => {
  const current = ps5CaptureWorkspaceCurrent(), game = state.currentGame;
  try {
    const plan = await window.pork.ps5PackageCleanup(action === 'apply' ? { action: 'plan', titleId: game.id, packageSetId: Number($('ps5-native-package-set').value) } : { action: 'latest', titleId: game.id });
    if (!current()) return;
    if (!plan?.files?.length) { setPs5Status(ps5Text('cleanupEmpty'), 'blocked'); return; }
    const confirmation = await showExactConfirmation(`${ps5Text('cleanupBoundary')}\n\n${plan.replacementPath}\n${plan.replacementSha256}\n\n${plan.files.map(file => `${file.path}\n${file.sha256}`).join('\n\n')}`, action === 'apply' ? plan.confirmation : plan.restoreConfirmation);
    if (!confirmation || !current()) return;
    await window.pork.ps5PackageCleanup({ action, id: plan.id, confirmation });
    if (current()) await refreshPs5PackageWorkspace();
  } catch (error) { if (current()) setPs5Status(error.message, 'blocked'); }
});
$('ps5-package-comparison-run').addEventListener('click', async () => {
  const game = state.currentGame; const candidatePackageSetId = Number($('ps5-package-comparison-candidate').value); const referencePackageSetId = Number($('ps5-package-comparison-reference').value);
  if (!candidatePackageSetId || !referencePackageSetId) return;
  $('ps5-package-comparison-run').disabled = true;
  try { renderPs5PackageComparison(await window.pork.ps5PackageComparison({ titleId: game.id, candidatePackageSetId, referencePackageSetId })); }
  catch (error) { $('ps5-package-comparison-result').innerHTML = `<p class="hint">${escHtml(plainTransportError(error.message))}</p>`; }
  finally { $('ps5-package-comparison-run').disabled = false; }
});
ps5Control('import').addEventListener('click', async () => {
  ps5Control('import').disabled = true; ps5Control('status').textContent = ps5Text('control.importing');
  try { renderPs5UpstreamControl(await window.pork.ps5UpstreamControl('import')); }
  catch (error) { ps5Control('status').textContent = plainTransportError(error.message); ps5Control('import').disabled = false; }
});
ps5Control('restore').addEventListener('click', async () => {
  const confirmation = await showExactConfirmation(`${ps5Text('control.confirm')}\n\n${ps5Text('control.boundary')}`, 'INSTALL PS5 UPSTREAM CONTROL PACKAGE');
  if (!confirmation) return;
  ps5Control('restore').disabled = true; ps5Control('status').textContent = ps5Text('control.starting');
  try { const result = await window.pork.ps5UpstreamControl('restore', { confirmation }); ps5ControlId = result.operationId; void monitorPs5ReferenceInstall(result.operationId, { active: () => ps5ControlId, element: ps5Control, key: 'control', label: 'control package', awaiting: 'Installer completed. Run the independent control post-scan.', dpiAwaiting: 'Standalone DPI accepted the package. Only the independent control post-scan can prove installation.', completed: ps5Text('control.proven') }); }
  catch (error) { ps5Control('status').textContent = plainTransportError(error.message); ps5Control('restore').disabled = false; }
});
ps5Control('verify').addEventListener('click', async () => {
  if (!ps5ControlId) return;
  ps5Control('verify').disabled = true; ps5Control('status').textContent = ps5Text('control.scanning');
  try { const result = await window.pork.ps5UpstreamControl('restore-verify', { operationId: ps5ControlId }); ps5Control('status').textContent = result.verified ? ps5Text('control.proven') : ps5Text('control.notObserved'); ps5Control('trust').textContent = result.verified ? ps5Text('control.proven') : ps5Text('control.unproven', 'Unproven'); ps5Control('trust').dataset.trust = result.verified ? 'post-scan-proven' : 'unproven'; if (!result.verified) ps5Control('verify').disabled = false; }
  catch (error) { ps5Control('status').textContent = plainTransportError(error.message); ps5Control('verify').disabled = false; }
});
ps5A8Control('prepare').addEventListener('click', async () => {
  ps5A8ControlPlan = null;
  ps5A8Control('prepare').disabled = true;
  ps5A8Control('status').textContent = ps5Text('a8Control.preparing');
  try { renderPs5A8Control(await window.pork.ps5A8DistinctControl('prepare')); await refreshPs5PackageWorkspace(); }
  catch (error) { ps5A8Control('status').textContent = plainTransportError(error.message); ps5A8Control('prepare').disabled = false; }
});
ps5A8Control('preflight').addEventListener('click', async () => {
  ps5A8ControlPlan = null;
  ps5A8Control('preflight').disabled = true;
  ps5A8Control('install').disabled = true;
  ps5A8Control('status').textContent = ps5Text('a8Control.preflighting');
  try {
    ps5A8ControlPlan = await window.pork.ps5A8DistinctControl('install-plan');
    ps5A8Control('status').textContent = ps5Text('a8Control.preflightReady');
    ps5A8Control('install').disabled = false;
  } catch (error) { ps5A8Control('status').textContent = plainTransportError(error.message); ps5A8Control('preflight').disabled = false; }
});
ps5A8Control('install').addEventListener('click', async () => {
  if (!ps5A8ControlPlan) return;
  const plan = ps5A8ControlPlan;
  const confirmation = await showExactConfirmation(`${ps5Text('a8Control.confirm')}\n\n${plan.artifactSha256}\n\n${ps5Text('a8Control.boundary')}`, plan.confirmation);
  if (!confirmation) return;
  ps5A8Control('install').disabled = true;
  ps5A8Control('status').textContent = ps5Text('a8Control.installing');
  try {
    const result = await window.pork.ps5A8DistinctControl('install', { planDigest: plan.planDigest, confirmation });
    ps5A8ControlPlan = null;
    ps5A8Id = result.operationId;
    void monitorPs5ReferenceInstall(result.operationId, { active: () => ps5A8Id, element: ps5A8Control, key: 'a8Control', label: 'CHIM00002 control', awaiting: 'Installer completed. Run the independent CHIM00002 post-scan.', dpiAwaiting: 'Standalone DPI accepted CHIM00002. Only the independent post-scan can prove installation.' });
  } catch (error) { ps5A8ControlPlan = null; ps5A8Control('status').textContent = plainTransportError(error.message); ps5A8Control('preflight').disabled = false; }
});
ps5A8Control('verify').addEventListener('click', async () => {
  if (!ps5A8Id) return;
  ps5A8Control('verify').disabled = true;
  ps5A8Control('status').textContent = ps5Text('a8Control.scanning');
  try {
    const result = await window.pork.ps5NativePackageRestoreVerify({ titleId: 'CHIM00002', operationId: ps5A8Id });
    if (result.operation) renderPs5A8Control({ status: 'ready' }, result.operation);
    if (!result.verified) { ps5A8Control('status').textContent = ps5Text('a8Control.notObserved'); ps5A8Control('verify').disabled = false; }
  } catch (error) { ps5A8Control('status').textContent = plainTransportError(error.message); ps5A8Control('verify').disabled = false; }
});
ps5A8Control('launch').addEventListener('click', async () => {
  if (!ps5A8Id) return;
  try {
    const plan = await window.pork.ps5NativePackageRestoreLaunchPlan(ps5A8Id);
    const confirmation = await showExactConfirmation(`${ps5Text('a8Control.launchConfirm')}\n\n${plan.packageIdentitySha256}\n\n${ps5Text('a8Control.launchBoundary')}`, plan.confirmation);
    if (!confirmation) return;
    ps5A8Control('launch').disabled = true;
    ps5A8Control('status').textContent = ps5Text('a8Control.launching');
    const operation = await window.pork.ps5NativePackageRestoreLaunch({ operationId: ps5A8Id, confirmation });
    renderPs5A8Control({ status: 'ready' }, operation);
    void monitorPs5A8ControlLaunch(operation.id);
  } catch (error) { ps5A8Control('status').textContent = plainTransportError(error.message); }
});
$('ps5-a10-control-card').addEventListener('click', async event => {
  const button = event.target.closest('button[id^="ps5-a10-control-"]'); if (!button || button.disabled) return;
  const action = button.id.slice('ps5-a10-control-'.length); const status = ps5A10Control('status'); button.disabled = true;
  try {
    if (action === 'prepare') { ps5A10ControlPlan = null; status.textContent = ps5A10Text('preparing'); await window.pork.ps5A10TransitionControl('prepare'); }
    else if (action === 'preflight') { ps5A10ControlPlan = null; status.textContent = ps5A10Text('preflighting'); ps5A10ControlPlan = await window.pork.ps5A10TransitionControl('install-plan'); status.textContent = ps5A10Text('preflightReady'); ps5A10Control('install').disabled = false; return; }
    else if (action === 'install') {
      const plan = ps5A10ControlPlan; if (!plan) return; const confirmation = await confirmPs5A10('confirm', 'boundary', plan.confirmation, plan.artifactSha256); if (!confirmation) { button.disabled = false; return; }
      status.textContent = ps5A10Text('installing'); const result = await window.pork.ps5A10TransitionControl('install', { planDigest: plan.planDigest, confirmation });
      ps5A10ControlPlan = null; ps5A10Id = result.operationId;
      void monitorPs5ReferenceInstall(result.operationId, { active: () => ps5A10Id, element: ps5A10Control, key: 'a10Control', label: 'CHIM00003', awaiting: ps5A10Text('awaitingScan'), dpiAwaiting: ps5A10Text('dpiAwaitingScan') }); return;
    } else if (action === 'verify') { status.textContent = ps5A10Text('scanning'); const result = await window.pork.ps5NativePackageRestoreVerify({ titleId: 'CHIM00003', operationId: ps5A10Id }); if (!result.verified) { status.textContent = ps5A10Text('notObserved'); button.disabled = false; return; } }
    else if (action === 'stage') { const plan = await window.pork.ps5P15A10('runtime-plan'); const confirmation = await confirmPs5A10('stageConfirm', 'stageBoundary', plan.confirmation, plan.diagnosticEngineSha256); if (!confirmation) { status.textContent = ps5A10Text('planExpires'); return; } await window.pork.ps5P15A10('runtime-stage', { planDigest: plan.planDigest, confirmation }); }
    else if (action === 'payload') { const confirmation = await confirmPs5A10('payloadConfirm', 'payloadBoundary', 'START PS5 A10 PROFILE PAYLOAD'); if (!confirmation) { button.disabled = false; return; } await window.pork.ps5P15A10('payload-start', { confirmation }); }
    else if (action === 'launch') {
      const plan = await window.pork.ps5NativePackageRestoreLaunchPlan(ps5A10Id); const confirmation = await confirmPs5A10('launchConfirm', 'launchBoundary', plan.confirmation, plan.packageIdentitySha256); if (!confirmation) { button.disabled = false; return; }
      status.textContent = ps5A10Text('launching'); const operation = await window.pork.ps5NativePackageRestoreLaunch({ operationId: ps5A10Id, confirmation }); void monitorPs5A10ControlLaunch(operation.id); return;
    } else if (action === 'restore') { const confirmation = await confirmPs5A10('restoreConfirm', 'restoreBoundary', 'RESTORE PS5 PRODUCTION PROFILE RUNTIME'); if (!confirmation) { button.disabled = false; return; } await window.pork.ps5P15A10('runtime-restore', { confirmation }); }
    else if (action === 'evidence') { const e = await window.pork.ps5NativePackageRetainedLaunchEvidence(ps5A10Id), a = e.analysis || {}, s = $('ps5-a10-control-evidence-summary'), b = a.firstUnprovenBoundary === 'after-accepted-shellui-lnc-before-stable-exact-title-process' ? ps5A10Text('evidencePostLnc') : a.stableExactTitleProcess ? ps5A10Text('evidenceVerified') : ps5A10Text('evidenceInconclusive'); s.hidden = false; s.dataset.operationId = String(e.operation.id); s.textContent = `${b} · ${ps5A10Text('evidenceExactProcesses')}: ${Number(a.exactTitleProcessObservationCount || 0)} · ${e.retention?.rawSourceComplete ? ps5A10Text('evidenceCaptureComplete') : ps5A10Text('evidenceCapturePartial')} · SHA-256 ${String(e.integrity?.retainedLaunchEvidenceSha256 || '').slice(0, 12)}… · ${ps5A10Text('evidenceDownloaded')}`; (window.pork.download || window.xavatarAPI?.download)(new TextEncoder().encode(JSON.stringify(e, null, 2)), `chimera-ps5-launch-evidence-${e.operation.titleId}-${e.operation.id}.json`); button.disabled = false; return; }
    await refreshPs5PackageWorkspace();
  } catch (error) { status.textContent = plainTransportError(error.message); button.disabled = false; }
});
$('ps5-p15-r2-preflight').addEventListener('click', async () => {
  const button = $('ps5-p15-r2-preflight'); button.disabled = true;
  $('ps5-p15-r2-state').textContent = ps5Text('r4.collecting');
  try {
    ps5P15R2LastPreflight = await window.pork.ps5P15R2Preflight();
    renderPs5P15R2Qualification(await window.pork.ps5P15R2Status(), ps5P15R2LastPreflight);
  } catch (error) { $('ps5-p15-r2-state').textContent = plainTransportError(error.message); }
  finally { button.disabled = false; }
});
$('ps5-p15-r2-qualify').addEventListener('click', async () => {
  if (ps5P15R2LastPreflight?.allGatesPass !== true || ps5P15R2QualificationAttempted) return;
  ps5P15R2QualificationAttempted = true;
  $('ps5-p15-r2-qualify').disabled = true;
  $('ps5-p15-r2-state').textContent = ps5Text('r4.qualifying');
  try {
    const status = await window.pork.ps5P15R2Qualify();
    const before = ps5P15R2LastPreflight.matrix.map(row => `${row.gate}:${row.result}`).join('|');
    const after = (status.lastQualification?.matrix || []).map(row => `${row.gate}:${row.result}`).join('|');
    if (!status.profile || status.readiness?.launchEligible !== true || before !== after) throw new Error(ps5Text('r4.drift'));
    renderPs5P15R2Qualification(status, status.lastQualification);
  } catch (error) { $('ps5-p15-r2-state').textContent = plainTransportError(error.message); }
});
window.addEventListener('chimera:language-changed', () => { const e = $('ps5-a10-control-evidence-summary'); e.hidden = true; e.textContent = ''; });
ps5LaunchReference('import').addEventListener('click', async () => {
  ps5LaunchReference('import').disabled = true; ps5LaunchReference('status').textContent = ps5Text('launchReference.importing');
  try { renderPs5LaunchReference(await window.pork.ps5LaunchReference('import')); }
  catch (error) { ps5LaunchReference('status').textContent = plainTransportError(error.message); ps5LaunchReference('import').disabled = false; }
});
ps5LaunchReference('restore').addEventListener('click', async () => {
  const confirmation = await showExactConfirmation(`${ps5Text('launchReference.confirm')}\n\n${ps5Text('launchReference.boundary')}`, 'INSTALL PS5 LAUNCH REFERENCE');
  if (!confirmation) return;
  ps5LaunchReference('restore').disabled = true; ps5LaunchReference('status').textContent = ps5Text('launchReference.starting');
  try { const result = await window.pork.ps5LaunchReference('restore', { confirmation }); ps5ReferenceId = result.operationId; void monitorPs5ReferenceInstall(result.operationId, { active: () => ps5ReferenceId, element: ps5LaunchReference, key: 'launchReference', label: 'reference', awaiting: 'Installer completed. Run the post-scan.' }); }
  catch (error) { ps5LaunchReference('status').textContent = plainTransportError(error.message); ps5LaunchReference('restore').disabled = false; }
});
ps5LaunchReference('verify').addEventListener('click', async () => {
  if (!ps5ReferenceId) return;
  ps5LaunchReference('verify').disabled = true; ps5LaunchReference('status').textContent = ps5Text('launchReference.scanning');
  try { const result = await window.pork.ps5LaunchReference('restore-verify', { operationId: ps5ReferenceId }); ps5LaunchReference('status').textContent = result.verified ? ps5Text('launchReference.manualLaunch', 'Installation proven. Launch Homebrew Launcher manually on the PS5; launch is not yet proven.') : ps5Text('launchReference.notObserved'); ps5LaunchReference('trust').textContent = result.verified ? ps5Text('launchReference.launchRequired') : ps5Text('launchReference.unproven', 'Unproven'); ps5LaunchReference('trust').dataset.trust = result.verified ? 'post-scan-proven' : 'unproven'; if (!result.verified) ps5LaunchReference('verify').disabled = false; }
  catch (error) { ps5LaunchReference('status').textContent = plainTransportError(error.message); ps5LaunchReference('verify').disabled = false; }
});
$('ps5-fpkg-guided-next').addEventListener('click', () => { const step = ps5FpkgGuidedCurrent().next; if (!step.action) return; if (step.step !== 'build' && !state.connected) return setPs5Status(window.t('connection.connectFirst'), 'blocked'); ps5FpkgGuidedAuto = new Set(); $(step.action).click(); });
async function setPs5FpkgBuilder(value) {
  try { await window.pork.setSettings({ ps5FpkgBuilder: value }); await refreshPs5PackageWorkspace(); }
  catch (error) { setPs5Status(error.message, 'blocked'); }
}
$('ps5-fpkg-guided-builder').addEventListener('change', () => setPs5FpkgBuilder($('ps5-fpkg-guided-builder').value));
$('ps5-fpkg-guided-use-recommended').addEventListener('click', () => setPs5FpkgBuilder('ps5upload-plaintext'));
$('ps5-fpkg-guided-recheck').addEventListener('click', () => { void renderPs5FpkgConsoleReadiness(); });
$('ps5-staging-discover').addEventListener('click', async () => {
  const game = state.currentGame; $('ps5-staging-discover').disabled = true; setPs5Status(ps5Text('stage.discovering'));
  try {
    ps5Discovery = await window.pork.ps5ConsoleStagingDiscover(game.game_id);
    $('ps5-staging-components').innerHTML = ps5Discovery.components.length ? ps5Discovery.components.map(item => `<label class="ps5-staging-component"><input type="checkbox" data-ps5-stage-component="${escHtml(item.id)}" checked><span><strong>${escHtml(item.type)}</strong><small title="${escHtml(item.remotePath)}">${escHtml(item.remotePath)}</small></span><em>${escHtml(item.type === 'update' ? ps5Text('stage.preserveOnly') : ps5Text('stage.captureEligible'))}</em></label>`).join('') : `<p class="hint">${escHtml(ps5Text('stage.none'))}</p>`;
    $('ps5-staging-run').disabled = !ps5Discovery.components.length; renderPs5FpkgGuided();
    setPs5Status(ps5Discovery.components.length ? ps5Text('stage.discovered') : ps5Text('stage.none'), ps5Discovery.components.length ? 'ready' : 'blocked');
  } catch (error) { setPs5Status(error.message, 'blocked'); }
  finally { $('ps5-staging-discover').disabled = false; }
});
$('ps5-staging-run').addEventListener('click', async () => {
  if (!ps5Discovery) return;
  const current = ps5CaptureWorkspaceCurrent();
  const componentIds = [...document.querySelectorAll('[data-ps5-stage-component]:checked')].map(item => item.dataset.ps5StageComponent);
  $('ps5-staging-run').disabled = true; $('ps5-staging-discover').disabled = true; setPs5Status(ps5Text('stage.running'));
  try {
    const profile = await ps5CaptureProfile();
    if (!current()) return;
    const created = await window.pork.ps5ConsoleStagingCreate({ discoveryId: ps5Discovery.id, componentIds });
    if (!current()) return;
    await monitorPs5ConsoleCapture(created.id, () => current() ? window.pork.ps5ConsoleStagingRun(created.id) : undefined, profile);
  } catch (error) { if (current()) { setPs5Status(error.message, 'blocked'); $('ps5-staging-run').disabled = false; $('ps5-staging-discover').disabled = false; } }
});
$('ps5-native-package-create').addEventListener('click', async () => {
  const game = state.currentGame; $('ps5-native-package-create').disabled = true; setPs5Status(ps5Text('create.running', 'Verifying decrypted modules and building a native FIH package…'));
  try { const input = ps5Sources?.length ? { sources: ps5Sources, expectedTitleId: game.game_id } : { sourcePath: $('ps5-native-package-source').value, expectedTitleId: game.game_id }; const job = await window.pork.ps5NativePackageCreate(input); await window.pork.ps5NativePackageRun(job.id); void monitorPs5NativePackageBuild(job.id); await refreshPs5PackageWorkspace(); setPs5Status(ps5Text('create.queued'), 'running'); }
  catch (error) { setPs5Status(error.message, 'blocked'); }
  finally { $('ps5-native-package-create').disabled = !$('ps5-native-package-source').value; }
});
$('ps5-native-package-restore').addEventListener('click', () => preparePs5PackageInstall({ startAfterCheck: true }));
$('ps5-install-confirm').addEventListener('click', confirmPs5PackageInstall);
$('ps5-install-back').addEventListener('click', cancelPs5PackageInstallPreparation);
window.pork.on?.('console-profile:changed', () => {
  if (!ps5InstallFlowCurrent()) return;
  ps5InstallId = null; ps5InstallFlow.phase = 'blocked'; ps5InstallFlow.percent = null;
  ps5InstallFlow.error = window.t('ps5Install.contextChanged'); renderPs5InstallFlow();
});
$('ps5-native-package-cancel').addEventListener('click', async () => { if (!ps5InstallId) return; try { const confirmation = await showExactConfirmation(ps5Text('restore.cancelConfirm'), 'CANCEL PS5 PACKAGE INSTALL'); if (!confirmation) return; await window.pork.ps5NativePackageRestoreCancel(ps5InstallId, confirmation); ps5InstallId = null; $('ps5-native-package-cancel').disabled = true; setPs5Status(ps5Text('restore.cancelled'), 'blocked'); } catch (error) { setPs5Status(error.message, 'blocked'); } });
$('ps5-native-package-verify').addEventListener('click', async () => { const game = state.currentGame; setPs5Status(ps5Text('verify.running')); try { const result = await window.pork.ps5NativePackageRestoreVerify({ titleId: game.game_id, operationId: ps5InstallId }); await refreshPs5PackageWorkspace(); if (result.operation) renderPs5RestoreQualification(result.operation); setPs5Status(result.verified ? ps5Text('verify.completedPendingLaunch') : ps5Text('verify.notObserved'), result.verified ? 'ready' : 'blocked'); } catch (error) { setPs5Status(error.message, 'blocked'); } });
for (const action of ['plan', 'undo']) $(action === 'plan' ? 'ps5-package-organize' : 'ps5-package-organize-undo').addEventListener('click', async () => {
  const current = ps5CaptureWorkspaceCurrent(), game = state.currentGame, packageSetId = Number($('ps5-native-package-set').value);
  if (!current() || !packageSetId) return;
  try {
    await window.ChimeraModuleLoader.ensureForPage('package-organization');
    if (current() && Number($('ps5-native-package-set').value) === packageSetId) await window.Ps5PackageOrganization.open(action, { titleId: game.id, packageSetId, current });
  } catch (error) { if (current()) $('ps5-package-organize-state').textContent = plainTransportError(error.message); }
});
$('ps5-native-package-set').addEventListener('change', () => {
  $('ps5-native-packages-overlay').dataset.activityInstallId = '';
  ps5ComponentSelection = null; ps5InstallFlow = null; renderPs5InstallFlow(); $('ps5-native-package-set').dataset.missingSet = ''; ps5InstallId = null; $('ps5-native-package-launch').disabled = true;
  void refreshPs5PackageWorkspace().catch(error => setPs5Status(error.message, 'blocked'));
});
async function monitorPs5NativePackageLaunch(operationId) {
  while (ps5InstallId === operationId) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    let operation;
    try { operation = await window.pork.ps5NativePackageRestoreLaunchStatus(operationId); }
    catch (error) { setPs5Status(error.message, 'blocked'); return; }
    renderPs5RestoreQualification(operation);
    if (operation.status !== 'launching') await refreshPs5PackageWorkspace().catch(error => setPs5Status(error.message, 'blocked'));
    if (operation.status === 'launch_verified') { setPs5Status(ps5Text(ps5Qualified(operation) ? 'launch.qualified' : 'launch.contentUnverified'), ps5Qualified(operation) ? 'ready' : 'blocked'); return; }
    if (operation.status === 'launch_failed') { setPs5Status(`${ps5Text('launch.failedBoundary', 'Installed — launch failed. Not qualified for restore.')} · ${operation.error?.code || ''}`, 'blocked'); return; }
    if (operation.status !== 'launching') { setPs5Status(operation.error?.message || operation.status, 'blocked'); return; }
  }
}
$('ps5-native-package-launch').addEventListener('click', async () => {
  const operationId = ps5InstallId;
  if (!operationId) return;
  try {
    const plan = await window.pork.ps5NativePackageRestoreLaunchPlan(operationId);
    const confirmation = await showExactConfirmation(`${ps5Text('launch.confirm')}\n\n${plan.titleId}\n${plan.packageIdentitySha256}\n\n${ps5Text('launch.boundary')}`, plan.confirmation);
    if (!confirmation || ps5InstallId !== operationId) return;
    $('ps5-native-package-launch').disabled = true;
    setPs5Status(ps5Text('launch.starting'), 'running');
    const operation = await window.pork.ps5NativePackageRestoreLaunch({ operationId, confirmation });
    renderPs5RestoreQualification(operation);
    void monitorPs5NativePackageLaunch(operation.id);
  } catch (error) { setPs5Status(error.message, 'blocked'); }
});
$('ps5-native-package-jobs').addEventListener('click', async event => { const packageButton = event.target.closest('[data-ps5-native-resume]'); const stageButton = event.target.closest('[data-ps5-stage-resume]'); if (!packageButton && !stageButton) return; try { if (stageButton) { await resumePs5ConsoleCapture(stageButton.dataset.ps5StageResume); return; } else { await window.pork.ps5NativePackageResume(packageButton.dataset.ps5NativeResume); await window.pork.ps5NativePackageRun(packageButton.dataset.ps5NativeResume); void monitorPs5NativePackageBuild(packageButton.dataset.ps5NativeResume); } await refreshPs5PackageWorkspace(); } catch (error) { setPs5Status(error.message, 'blocked'); } });

$('btn-modal-backup').addEventListener('click', async () => {
  if (!state.currentGame || !state.connected) return;
  const { ftp_path, game_id } = state.currentGame;
  if (!ftp_path) { setStatus(window.t('games.backup.noLocation'), 'error'); return; }
  if (pendingLibraryBackups.has(game_id)) return;
  const revision = modalRevision;
  pendingLibraryBackups.add(game_id);
  $('btn-modal-backup').disabled = true;
  try {
    await window.pork.ftpDownloadFolder(game_id);
    setStatus(window.t('games.backup.queued', 'Backup started. Follow it in the Action Center.'), 'ok');
    if (revision === modalRevision) closeModal();
  } catch (e) {
    setStatus(e.message, 'error');
  } finally {
    pendingLibraryBackups.delete(game_id);
    if (state.currentGame?.game_id === game_id && state.currentGame.ftp_path && state.connected) $('btn-modal-backup').disabled = false;
  }
});

async function openLibraryPackage(event) {
  const button = event.target.closest('[data-ps5-package-set],[data-ps5-package-copy]');
  const game = state.currentGame; if (!button || !game) return;
  if (button.dataset.ps5PackageSet) { try { await openInstallModal(game.game_id, 'pkg', Number(button.dataset.ps5PackageSet)); } catch (error) { toastError(error); } return; }
  const source = game.packages?.find(item => item.copyId === Number(button.dataset.ps5PackageCopy));
  if (!source || button.disabled) return;
  const revision = modalRevision; button.disabled = true; const label = button.textContent;
  const workspace = button.closest?.('#ps5-native-packages-overlay');
  const generation = workspace && ps5CaptureGeneration;
  const current = () => modalRevision === revision && state.currentGame === game && (!workspace || !workspace.hidden && ps5CaptureGeneration === generation);
  let showProgress;
  button.textContent = window.t('library.workspace.verifyingPackage');
  try {
    if (window.ChimeraModuleLoader) await window.ChimeraModuleLoader.ensureForPage('ps5-install-progress');
    if (!current()) return;
    showProgress = typeof showPs5ImportProgress === 'function' ? showPs5ImportProgress(button) : null;
    const requestId = window.crypto?.randomUUID?.();
    const input = { filePath: source.path, expectedTitleId: game.game_id, version: source.version || '', ...(requestId ? { requestId } : {}) };
    let result;
    do {
      result = await window.pork.ps5NativePackageImportFile(input);
      if (!current()) return;
      if (result?.pending) showProgress?.update(result.progress);
    } while (requestId && result?.pending && result.requestId === requestId);
    if (!result?.registration?.packageSetId) throw new Error(window.t('library.workspace.packageChanged'));
    await openInstallModal(game.game_id, 'pkg', result.registration.packageSetId, game.id, true);
  } catch (error) {
    if (current() && !$('ps5-native-packages-overlay').hidden) setPs5Status(error.message, 'blocked');
    else if (current()) toastError(error);
  }
  finally { showProgress?.close(); button.disabled = false; button.textContent = label; }
}
$('modal-packages-content').addEventListener('click', openLibraryPackage);
$('ps5-local-packages').addEventListener('click', openLibraryPackage);

// One "Install on PS5" per game: the server picks the route, the button says what it will do and the
// line under it says what is missing and how far the route is proven. Each route keeps its own gates.
const INSTALL_HELPER_NAMES = { ftp: 'FTP', ps5upload: 'ps5upload', dpi: 'etaHEN DPI' };
const RELATION_NOTES = { reinstall: 'Version {version} is already on your PS5; installing again replaces it.', downgrade: 'Your PS5 has a newer version ({version}); this installs an older one.', upgrade: 'Replaces version {version} on your PS5.' };
async function applyInstallPlan(gameId, current) {
  const button = $('btn-modal-install'); const note = $('modal-install-plan');
  if (!button || !note || typeof window.pork?.installRoute !== 'function') return;
  const tr = (key, fallback) => window.t(`install.plan.${key}`, fallback);
  let plan;
  try { plan = await window.pork.installRoute({ titleId: gameId }); }
  catch (error) { if (current()) note.textContent = plainTransportError(error.message); return; }
  if (!current()) return;
  button.dataset.installRoute = plan.route || '';
  button.hidden = plan.route === 'copy-only' && !document.body.classList.contains('chimera-expert-mode');
  button.textContent = plan.route === 'build-then-install' ? tr('buildOnly', 'Create .pkg')
    : plan.route === 'copy-only' ? tr('copy', 'Copy to PS5 (not an install)') : tr('install', 'Install on PS5');
  const ps5Workspace = plan.route === 'ps5-package' || plan.route === 'build-then-install';
  button.disabled = !plan.route || (!ps5Workspace && plan.state !== 'ready');
  const reasons = { 'updates-not-supported': tr('reasonUpdates', "Updates for PS5 games can't be installed yet."), 'no-source': tr('reasonNoSource', 'There is no copy or package of this game to install yet.') };
  const expert = window.document?.body.classList.contains('chimera-expert-mode');
  const parts = !plan.route ? [reasons[plan.reason] || tr('reasonUnknown', 'This game cannot be installed from Chimera.')]
    : [plan.sourceOffline ? window.tf('install.plan.sourceOffline', 'Connect {device} first; the copy of this game is on it.', plan.sourceOffline) : '',
      plan.state === 'waiting' && plan.missing?.length ? window.tf('install.plan.waiting', 'Start {helpers} on your PS5 first.', { helpers: new Intl.ListFormat(window.i18n?.current || 'en', { type: 'conjunction' }).format(plan.missing.map(id => INSTALL_HELPER_NAMES[id] || id)) }) : '',
      RELATION_NOTES[plan.relation] ? window.tf(`install.plan.${plan.relation}`, RELATION_NOTES[plan.relation], { version: plan.installedVersion }) : '',
      // CH-1911: for fake packages say exactly what is proven, and keep the reported power-off in view.
      ps5Workspace ? (expert ? tr('fpkgProof') : '')
        : plan.proof === 'partial' ? tr('proofPartial', 'Works for some games; your PS5 confirms the result.') : tr('proofUnproven', 'Not proven on a real PS5 yet; your PS5 confirms the result.'),
      ps5Workspace && expert ? tr('powerOff') : '',
      plan.firmwareWarning ? tr('firmware', 'Above firmware 11.60 a fake package may not start.') : ''];
  note.textContent = parts.filter(Boolean).join(' ');
  applyMainAction(state.currentGame);
}

$('btn-modal-install').addEventListener('click', async () => {
  if (!state.currentGame) return;
  const { game_id: gameId, id: titlePk } = state.currentGame;
  const route = $('btn-modal-install').dataset?.installRoute;
  if (route === 'ps4-package') { await openPs4PackageWorkspace(null, 'install'); return; }
  closeModal();
  try {
    await openInstallModal(gameId, route === 'build-then-install' ? 'build' : 'pfs', null, titlePk);
  } catch (e) {
    setStatus(e.message, 'error'); toastError(e);
  }
});

$('btn-modal-refresh').addEventListener('click', async () => {
  if (!state.currentGame) return;
  const { game_id } = state.currentGame;
  $('btn-modal-refresh').disabled = true;
  setStatus('Refreshing metadata…');
  try {
    await window.pork.prosperoFetch(game_id);
    setStatus('Metadata refreshed', 'ok');
  } catch (e) {
    setStatus(`Refresh failed: ${e.message}`, 'error');
  } finally {
    $('btn-modal-refresh').disabled = false;
  }
});

function closeModal() {
  modalRevision++;
  if (typeof closeAccessibleDialog === 'function') closeAccessibleDialog($('modal-overlay'));
  else $('modal-overlay').hidden = true;
  state.currentGame = null;
  $('modal-banner').style.backgroundImage = '';
  const icon = $('modal-icon');
  icon.src = ''; icon.hidden = true;
  $('modal-description').hidden = true;
  $('modal-description').textContent = '';
  for (const el of [$('modal-hash-section'), $('modal-hash-progress'), $('manage-upload-log'), $('manage-backpork-section'), $('manage-pork-progress')]) el.hidden = true;
  $('hash-progress-fill').style.width = '0%';
  $('pork-progress-fill').style.width = '0%';
  uploadLocalPath = null;
  uploadInProgress = false;
  porkInProgress   = false;
  const remotePath = $('manage-remote-path');
  remotePath.value = '';
  remotePath.readOnly = true;
  $('btn-manage-upload').disabled = true;
  $('mtab-manage-count').textContent = '';
}

$('modal-close').addEventListener('click', closeModal);
window.addEventListener('chimera:route-changed', () => { if (!$('modal-overlay').hidden) closeModal(); });
$('btn-modal-close2').addEventListener('click', closeModal);
$('modal-overlay').addEventListener('click', e => { if (e.target === $('modal-overlay')) closeModal(); });
$('modal-overlay').addEventListener('click', event => {
  const button = event.target.closest('[data-game-route][data-game-target]');
  const game = state.currentGame;
  if (!button || !game || !setGameWorkspaceContext(game.game_id, button.dataset.gameTarget, game.id)) return;
  closeModal();
  window.chimeraNavigate?.(button.dataset.gameRoute, { force: true, workspaceOrigin: game.game_id });
});


$('ps5-native-package-jobs').addEventListener('click', async event => {
  const button = event.target.closest('[data-ps5-native-download]'); if (!button || button.disabled) return;
  const current = ps5CaptureWorkspaceCurrent(); button.disabled = true; button.textContent = ps5FolderText('downloading');
  try { await window.pork.ps5NativePackageDownload({ id: button.dataset.ps5NativeDownload, componentId: button.dataset.componentId }); }
  catch (error) { if (current()) setPs5Status(error.message, 'blocked'); }
  finally { if (current()) await refreshPs5PackageWorkspace().catch(error => setPs5Status(error.message, 'blocked')); }
});
