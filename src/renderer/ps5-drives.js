'use strict';

// Visual PS5 Drives & Storage overview: connected + historical external drives, disk usage bars,
// rename and forget historical drives, plus move controls for a qualified adapter.
(() => {
  if (typeof window.pork?.nativeCmd !== 'function') return;
  const tr = (key, values) => (values ? window.tf : window.t)('ecosystem.drives.' + key, ...(values ? [undefined, values] : []));
  const esc = value => escHtml(String(value ?? ''));
  const cmd = (name, payload) => window.pork.nativeCmd(name, payload);
  let state = null;
  let expandedGameKey = '', generation = 0, pending = false, loadStatus = 'idle', loadError = '';

  function fmtBytes(bytes) {
    const n = Number(bytes);
    if (bytes == null || !Number.isFinite(n) || n < 0) return tr('unknown');
    if (n === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
    return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
  }

  function fmtDate(value) {
    if (!value) return tr('unknown');
    try { return chimeraDateTime(Number(value) || value); } catch (_) { return tr('unknown'); }
  }

  function markup() {
    return `<div class="card" id="ps5-drives-root">
<div class="card-header ecosystem-card-header">
<div><h3>${esc(tr('title'))}</h3><p class="hint">${esc(tr('description'))}</p></div>
<div class="ecosystem-inline-actions"><span id="ps5-drives-summary" class="hint"></span><button type="button" class="btn btn-sm" data-drives-action="refresh">${esc(tr('refresh'))}</button></div>
</div>
<p id="ps5-drives-status" class="hint" role="status" aria-live="polite"></p>
<div id="ps5-drives-grid" class="ps5-drives-grid"></div>
</div>`;
  }

  function render() {
    const grid = $('ps5-drives-grid');
    const summary = $('ps5-drives-summary');
    const status = $('ps5-drives-status');
    if (!grid) return;
    const drives = state?.drives || [];
    if (summary) {
      summary.textContent = drives.length
        ? tr('summary', { connected: state.connectedCount || 0, historical: state.historicalCount || 0 }) + (state.unknownCount ? ' · ' + state.unknownCount + ' ' + tr('unknown') : '')
        : '';
    }
    if (!drives.length) {
      if (status) status.textContent = loadStatus === 'loading' ? tr('loading') : loadStatus === 'error' ? loadError : tr('empty');
      grid.innerHTML = '';
      return;
    }
    if (status) status.textContent = '';
    const connectedDrives = drives.filter(d => d.connected && d.volumeId != null);

    grid.innerHTML = drives.map(drive => {
      const pct = drive.percentUsed == null ? 0 : Math.max(0, Math.min(100, drive.percentUsed));
      const barTone = !drive.connected ? 'offline' : pct >= 95 ? 'danger' : pct >= 85 ? 'warn' : 'ok';
      const kindLabel = tr(`kind.${drive.kind}`) || drive.kind;
      // With the PS5 off, "connected" only describes the last scan.
      const badge = drive.connected
        ? `<span class="s-tag ${globalThis.chimeraConsoleConnected === false ? 's-warn' : 's-backed'}">${esc(tr(globalThis.chimeraConsoleConnected === false ? 'lastScan' : 'connected'))}</span>`
        : `<span class="s-tag s-warn">${esc(tr(drive.availabilityState === 'unavailable' ? 'historical' : 'unknown'))}</span>`;
      const spaceText = drive.capacityBytes != null
        ? tr('space', { used: fmtBytes(drive.usedBytes), total: fmtBytes(drive.capacityBytes), free: fmtBytes(drive.freeBytes) })
        : tr('spaceUnknown');
      const otherTargets = connectedDrives.filter(other => other.volumeId !== drive.volumeId);

      const gamesMarkup = drive.games.length
        ? `<div class="ps5-drive-games">${drive.games.map(game => {
          const gKey = `${drive.volumeId || drive.deviceId}:${game.titleId}`;
          const expanded = expandedGameKey === gKey;
          const moveControls = expanded ? (
            !drive.connected
              ? `<p class="hint">${esc(tr('moveOffline'))}</p>`
              : game.isNativeAppDb
                ? `<p class="hint">${esc(tr('moveNativeHint'))}</p>${game.hasServerBackup ? `<button type="button" class="btn btn-sm" data-drives-action="open-game" data-title-id="${esc(game.titleId)}">${esc(tr('openInLibrary'))}</button>` : ''}`
              : !state.canMoveGames
                ? `<p class="hint">${esc(tr('moveUnavailable'))}</p>`
                : !otherTargets.length
                ? `<p class="hint">${esc(tr('noOtherDrive'))}</p>`
                : `<div class="ps5-drive-move-row">
                    <select class="ps5-drive-move-target" aria-label="${esc(tr('moveButton'))}" data-move-select="${esc(gKey)}">${otherTargets.map(t => `<option value="${t.volumeId}">${esc(t.label)}${t.freeBytes != null ? ` (${esc(fmtBytes(t.freeBytes))} ${esc(tr('free'))})` : ''}</option>`).join('')}</select>
                    <button type="button" class="btn btn-sm btn-accent" data-drives-action="move" data-title-id="${esc(game.titleId)}" data-source-volume="${drive.volumeId}" data-game-key="${esc(gKey)}">${esc(tr('moveButton'))}</button>
                    ${game.isNativeAppDb && game.hasServerBackup ? `<button type="button" class="btn btn-sm" data-drives-action="open-game" data-title-id="${esc(game.titleId)}">${esc(tr('openInLibrary'))}</button>` : ''}
                  </div>`
          ) : '';
          return `<div class="ps5-drive-game${expanded ? ' is-open' : ''}">
            <button type="button" class="ps5-drive-game-head" aria-expanded="${expanded}" data-drives-action="toggle-game" data-game-key="${esc(gKey)}">
              <span><strong>${esc(game.name)}</strong><small>${esc(game.titleId)}${game.installedVersion ? ` · v${esc(game.installedVersion)}` : ''}</small></span>
              ${game.isNativeAppDb ? '' : `<span class="s-tag">${esc(tr('typeFolder'))}</span>`}
            </button>
            ${moveControls}
          </div>`;
        }).join('')}</div>`
        : `<p class="hint ps5-drive-no-games">${esc(tr('noGames'))}</p>`;

      return `<article class="ps5-drive-card${drive.connected ? '' : ' is-historical'}" data-device-id="${drive.deviceId}">
        <div class="ps5-drive-head">
          <div>
            <span class="ps5-drive-kind">${esc(kindLabel)}</span>
            <h4>${esc(drive.label)}</h4>
            <small class="hint">${drive.mountPath ? `<span class="chimera-expert-only">${esc(drive.mountPath)}${drive.connected ? '' : ' · '}</span>` : ''}${drive.connected ? '' : esc(tr('lastSeen', { when: fmtDate(drive.lastSeenAt) }))}</small>
          </div>
          <div class="ps5-drive-actions">
            ${badge}
            ${drive.deviceId == null ? '' : `<button type="button" class="btn btn-sm" data-drives-action="rename" data-device-id="${drive.deviceId}" data-current-label="${esc(drive.label)}">${esc(tr('rename'))}</button>`}
            ${drive.canForget ? `<button type="button" class="btn btn-sm btn-danger" data-drives-action="forget" data-device-id="${drive.deviceId}" data-label="${esc(drive.label)}">${esc(tr('forget'))}</button>` : ''}
          </div>
        </div>
        <div class="ps5-drive-usage">
          <div class="ps5-drive-bar" role="progressbar" aria-label="${esc(drive.label + ' · ' + spaceText)}" ${drive.percentUsed == null ? '' : `aria-valuenow="${pct}"`} aria-valuemin="0" aria-valuemax="100"><span class="ps5-drive-bar-fill is-${barTone}" style="width:${pct}%"></span></div>
          <div class="ps5-drive-usage-meta"><span>${esc(spaceText)}</span><strong>${drive.percentUsed == null ? '' : `${pct}%`}</strong></div>
        </div>
        <details class="ps5-drive-games-wrap"${drive.games.length && drive.connected ? ' open' : ''}>
          <summary>${esc(tr('gamesCount', { count: drive.gameCount }))}</summary>
          ${gamesMarkup}
        </details>
      </article>`;
    }).join('');
  }

  async function load() {
    const mine = ++generation;
    state = null; loadStatus = 'loading'; loadError = ''; render();
    try {
      const result = await cmd('storage:drives:overview');
      if (mine !== generation) return;
      state = result; loadStatus = 'ready'; render();
    } catch (error) {
      if (mine !== generation) return;
      loadStatus = 'error'; loadError = plainTransportError(error.message); render();
    }
  }

  function bind() {
    const root = $('ps5-drives-root');
    if (!root || root.dataset.bound) return;
    root.dataset.bound = 'true';
    root.addEventListener('click', async event => {
      const btn = event.target.closest('[data-drives-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.drivesAction;
      if (action === 'toggle-game') {
        const key = btn.dataset.gameKey || '';
        expandedGameKey = expandedGameKey === key ? '' : key;
        render();
        return;
      }
      if (action === 'open-game') {
        const titleId = btn.dataset.titleId;
        if (titleId && typeof window.openGameModal === 'function') window.openGameModal(titleId);
        return;
      }
      if (action === 'refresh') { await load(); return; }
      if (pending || loadStatus !== 'ready' || !state) return;
      const mine = generation;
      const current = () => mine === generation && loadStatus === 'ready';
      pending = true;
      try {
        await ecosystemBusy(btn, async () => {
          if (action === 'rename') {
            const deviceId = Number(btn.dataset.deviceId);
            const currentLabel = btn.dataset.currentLabel || '';
            const next = typeof window.prompt === 'function' ? window.prompt(tr('renamePrompt'), currentLabel) : null;
            if (!next || !next.trim() || next.trim() === currentLabel) return;
            if (!current()) return;
            await cmd('storage:drives:rename', { deviceId, label: next.trim() });
            if (!current()) return;
            showToast(tr('renamed'), 'ok', 5000);
            await load();
            return;
          }
          if (action === 'forget') {
            const deviceId = Number(btn.dataset.deviceId);
            const label = btn.dataset.label || '';
            if (!await showConfirm(tr('forgetConfirm', { label })) || !current()) return;
            if (!state.drives.some(d => d.deviceId === deviceId && d.canForget)) return;
            await cmd('storage:drives:forget', { deviceId });
            if (!current()) return;
            showToast(tr('forgotten', { label }), 'ok', 6000);
            await load();
            return;
          }
          if (action === 'move' && state.canMoveGames) {
            const titleId = btn.dataset.titleId;
            const sourceVolumeId = Number(btn.dataset.sourceVolume);
            const key = btn.dataset.gameKey;
            const select = root.querySelector(`[data-move-select="${CSS.escape(key)}"]`);
            const targetVolumeId = Number(select?.value);
            const from = state.drives.find(d => d.volumeId === sourceVolumeId && d.connected);
            const to = state.drives.find(d => d.volumeId === targetVolumeId && d.connected);
            const game = from?.games.find(item => item.titleId === titleId && !item.isNativeAppDb);
            if (!game || !to || sourceVolumeId === targetVolumeId) return;
            if (!await showConfirm(tr('moveButton') + ': ' + game.name + '?\n\n' + from.label + ' → ' + to.label)) return;
            if (!current() || Number(root.querySelector(`[data-move-select="${CSS.escape(key)}"]`)?.value) !== targetVolumeId) return;
            const res = await cmd('storage:drives:move-game', { titleId, sourceVolumeId, targetVolumeId });
            if (!current()) return;
            if (res?.ok && res.queued) {
              showToast(tr('moveQueued', { title: titleId, target: res.targetLabel || '' }), 'info', 8000);
              await load();
            } else {
              showToast(res?.message || tr('moveNativeHint'), 'warn', 10000);
            }
          }
        });
      } catch (error) {
        if (current()) showToast(plainTransportError(error.message), 'error', 10000);
      } finally { pending = false; }
    });
  }

  window.addEventListener('chimera:language-changed', () => {
    if ($('ps5-drives-root')?.dataset.bound) render();
  });
  window.pork?.on?.('console-profile:changed', () => {
    ++generation; state = null; expandedGameKey = ''; loadStatus = 'idle'; loadError = ''; render();
    if ($('ps5-drives-root')?.dataset.bound) void load();
  });
  window.ChimeraPs5Drives = { markup, bind, load };
})();
