// Claude control (owner decisions B1–B6, 2026-11-15): the card under Settings, Security. The owner
// turns control on or off, pairs the Remote Play bridge, registers this PS5, marks the screens Claude
// may not use and makes the access key for the Claude session. Texts live under claudeControl.* in
// the language files. Owner decision of the same day: a yes/no dialog, never a typed confirmation.
(function claudeControlCard(root) {
  'use strict';
  const $ = id => root.document.getElementById(id);
  const tr = (key, values) => { const text = root.t(`claudeControl.${key}`, ''); return values ? text.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '') : text; };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const call = (name, input) => root.pork.nativeCmd(name, input);
  const fail = error => root.showToast(root.plainTransportError(error.message), 'error', 9000);
  const when = value => (value ? root.chimeraDateTime(value) : tr('never'));
  let secret = '';
  // Live view (2026-11-17): the owner sees what Claude sees, one picture a second, for at most five
  // minutes and only while the card is on screen.
  let live = null;
  function stopLive() { if (live) { root.clearTimeout(live.timer); live = null; } const button = $('cc-preview'); if (button) { button.textContent = tr('liveStart'); button.setAttribute('aria-pressed', 'false'); } }
  async function liveTick() {
    const cycle = live;
    const image = $('cc-preview-image');
    // offsetParent is null once the page with the card is no longer shown (another route), so the
    // preview stops there too instead of fetching a picture a second for minutes (2026-11-20).
    if (!cycle || !image || root.document.hidden || image.offsetParent === null || Date.now() > cycle.until) { stopLive(); return; }
    try {
      const shot = await call('ps5-control:preview', {});
      if (live !== cycle) return;
      if (root.document.hidden || image.offsetParent === null) { stopLive(); return; }
      let img = image.querySelector('img');
      if (!img) { image.innerHTML = `<img class="claude-control-preview" alt="${esc(tr('previewAlt'))}">`; img = image.querySelector('img'); }
      img.src = shot.image;
      cycle.failures = 0;
    } catch (error) {
      if (live !== cycle) return;
      cycle.failures += 1;
      if (cycle.failures >= 5) { stopLive(); fail(error); return; }
    }
    if (live === cycle) cycle.timer = root.setTimeout(liveTick, 1000);
  }

  async function act(work, after = render) {
    try { await work(); } catch (error) { fail(error); }
    await after();
  }

  function section(title, body) { return `<section class="companion-step"><h4>${esc(title)}</h4>${body}</section>`; }

  async function render() {
    const box = $('operations-claude-control');
    const shell = $('operations-claude-control-card');
    if (!box || !shell || !root.pork?.nativeCmd) return;
    const status = await call('ps5-control:status').catch(() => null);
    if (!status) { shell.dataset.empty = 'true'; box.innerHTML = ''; return; }
    delete shell.dataset.empty;
    if (!shell.hasAttribute('data-route-hidden')) shell.hidden = false;
    const bridge = status.bridge || {};
    const coverage = status.guard.coverage;
    const modes = ['off', 'view', 'control'].map(mode => `<button type="button" class="btn btn-sm${status.mode === mode ? ' btn-accent' : ''}" data-cc-mode="${mode}" aria-pressed="${status.mode === mode}">${esc(tr(`mode.${mode}`))}</button>`).join('');
    // App IDs the guard learned as the Store; the owner can take one back.
    const learned = (status.guard.learned || []).map(item => `<div class="operations-recovery-item"><div class="operations-recovery-info"><strong>${esc(tr('learned'))}</strong><span>${esc(item.titleId)}${item.name ? ` · ${esc(item.name)}` : ''} · ${esc(when(item.learnedAt))}</span></div><button class="btn btn-sm" data-cc-forget-title="${esc(item.titleId)}">${esc(tr('remove'))}</button></div>`).join('');
    const marks = status.guard.marked.map(item => `<div class="operations-recovery-item"><div class="operations-recovery-info"><strong>${esc(tr(`category.${item.category}`))}</strong><span>${esc(item.label || '')} · ${esc(when(item.createdAt))}</span></div><button class="btn btn-sm" data-cc-unmark="${esc(item.id)}">${esc(tr('remove'))}</button></div>`).join('');
    const pictures = item => (item.images || []).map(which => ` <button type="button" class="btn btn-sm btn-link" data-cc-image="${esc(item.id)}" data-cc-which="${esc(which)}">${esc(tr(`image.${which}`))}</button>`).join('');
    const recent = (status.recent || []).slice(0, 8).map(item => `<li>${esc(when(item.at))} · ${esc(tr(`event.${item.event}`) || item.event)}${item.button ? ` · ${esc(item.button)}` : ''}${item.titleId ? ` · ${esc(item.titleId)}` : ''}${item.reason && item.event === 'ps5-control-refused' ? ` · ${esc(tr(`reason.${item.reason}`) || item.reason)}` : ''}${pictures(item)}</li>`).join('');
    box.innerHTML = `<p class="companion-state" data-tone="${status.mode === 'off' ? 'unknown' : 'attention'}" role="status">${esc(tr(`state.${status.mode}`))}${status.simulated ? ` ${esc(tr('simulated'))}` : ''}</p>`
      + `<div class="operations-inline-actions" role="group" aria-label="${esc(tr('modeLabel'))}">${modes}</div>`
      + (secret ? `<div class="companion-state claude-control-secret-box" data-tone="attention" role="status"><p>${esc(tr('secretOnce'))}</p><pre class="claude-control-secret" tabindex="0">${esc(secret)}</pre><button type="button" class="btn btn-sm" id="cc-secret-done">${esc(tr('secretDone'))}</button></div>` : '')
      + '<div class="companion-steps">'
      + section(tr('bridgeTitle'), `<p class="hint">${esc(bridge.paired ? tr(bridge.online ? 'bridgeOnline' : 'bridgeOffline', { when: when(bridge.lastSeenAt) }) : tr('bridgeNone'))}</p>`
        + `<div class="operations-inline-actions"><button type="button" class="btn btn-sm${bridge.paired ? '' : ' btn-accent'}" id="cc-bridge-pair">${esc(tr(bridge.paired ? 'bridgeRepair' : 'bridgePair'))}</button>${bridge.paired ? `<button type="button" class="btn btn-sm" id="cc-bridge-remove">${esc(tr('remove'))}</button>` : ''}</div>`)
      + section(tr('registerTitle'), status.registered
        ? `<p class="hint">${esc(tr('registered'))}</p><div class="operations-inline-actions"><button type="button" class="btn btn-sm" id="cc-forget">${esc(tr('forget'))}</button></div>`
        : `<p class="hint">${esc(tr('offline.intro'))}</p><div id="cc-offline" class="claude-control-offline" aria-live="polite"><p class="hint">${esc(tr('offline.checking'))}</p></div><p class="hint">${esc(tr('registerHint'))}</p><form id="cc-register" class="form-grid"><label>${esc(tr('accountId'))}<input id="cc-account" autocomplete="off" spellcheck="false" maxlength="16"></label><label>${esc(tr('pin'))}<input id="cc-pin" inputmode="numeric" autocomplete="off" maxlength="9"></label><button class="btn btn-sm btn-accent">${esc(tr('register'))}</button></form>`)
      + section(tr('guardTitle'), `<p class="hint">${esc(tr(coverage.complete ? 'guardComplete' : 'guardIncomplete'))}</p>`
        + `<p class="hint">${status.categories.map(category => `${esc(tr(`category.${category}`))}: ${coverage.categories[category] || 0}`).join(' · ')}</p>`
        + `<form id="cc-mark" class="form-grid"><label>${esc(tr('markCategory'))}<select id="cc-mark-category">${status.categories.map(category => `<option value="${category}">${esc(tr(`category.${category}`))}</option>`).join('')}</select></label><label>${esc(tr('markLabel'))}<input id="cc-mark-label" maxlength="80" autocomplete="off"></label><button class="btn btn-sm"${status.mode === 'off' ? ' disabled' : ''}>${esc(tr('mark'))}</button></form>${marks}${learned}`)
      + section(tr('accessTitle'), `<p class="hint">${esc(status.token.configured ? tr('accessReady', { when: when(status.token.lastUsedAt) }) : tr('accessNone'))}</p>`
        + `<div class="operations-inline-actions"><button type="button" class="btn btn-sm${status.token.configured ? '' : ' btn-accent'}" id="cc-token">${esc(tr(status.token.configured ? 'accessRenew' : 'accessMake'))}</button>${status.token.configured ? `<button type="button" class="btn btn-sm" id="cc-token-revoke">${esc(tr('accessRevoke'))}</button>` : ''}</div>`)
      + section(tr('chatGptTitle'), `<p class="hint">${esc(tr(status.chatGptMcpUrl ? 'chatGptHelp' : 'chatGptUnavailable'))}</p>`
        + (status.chatGptMcpUrl ? `<code>${esc(status.chatGptMcpUrl)}</code> <button type="button" class="btn btn-sm" id="cc-chatgpt">${esc(tr(status.chatGptEnabled ? 'chatGptDisable' : 'chatGptEnable'))}</button>` : ''))
      + '</div>'
      + `<div class="companion-paired"><h4>${esc(tr('previewTitle'))}</h4><p class="hint">${esc(tr('previewDescription'))}</p><div class="operations-inline-actions"><button type="button" class="btn btn-sm" id="cc-preview" aria-pressed="${Boolean(live)}"${status.mode === 'off' ? ' disabled' : ''}>${esc(tr(live ? 'liveStop' : 'liveStart'))}</button><button type="button" class="btn btn-sm" id="cc-release">${esc(tr('release'))}</button><label class="claude-control-resolution">${esc(tr('resolution'))} <select id="cc-resolution"><option value="1080p"${status.resolution !== '720p' ? ' selected' : ''}>1080p</option><option value="720p"${status.resolution === '720p' ? ' selected' : ''}>720p</option></select></label></div><div id="cc-preview-image"></div>`
      + `<h4>${esc(tr('recentTitle'))}</h4>${recent ? `<ul class="claude-control-recent">${recent}</ul>` : `<p class="hint">${esc(tr('recentNone'))}</p>`}</div>`
      + (status.registered ? `<div class="companion-paired"><h4>${esc(tr('boot.title'))}</h4><p class="hint">${esc(tr('boot.intro'))}</p><div id="cc-boot" aria-live="polite"><p class="hint">${esc(tr('boot.loading'))}</p></div></div>` : '');
    wire(status);
    if (!status.registered) renderOffline().catch(() => {});
    else renderBoot(status).catch(() => {});
  }

  // Remote Play without PSN (2026-11-16): websrv, then OffAct and LinkDev, one step at a time.
  async function renderOffline() {
    const box = $('cc-offline');
    if (!box) return;
    const state = await call('ps5-control:offline-link-status').catch(error => ({ error }));
    if (!$('cc-offline')) return;
    if (state.error) { box.innerHTML = `<p class="hint">${esc(root.plainTransportError(state.error.message))}</p>`; return; }
    const placed = state.packages.every(item => item.state === 'placed');
    const step = (n, done, text, button) => `<li class="claude-control-step" data-done="${done}"><span>${esc(tr(`offline.step${n}`))}</span>${text ? `<small>${esc(text)}</small>` : ''}${button || ''}</li>`;
    const btn = (attr, key, enabled) => `<button type="button" class="btn btn-sm" ${attr}${enabled ? '' : ' disabled'}>${esc(tr(key))}</button>`;
    box.innerHTML = '<ol class="claude-control-steps">'
      + step(1, state.websrv, tr(state.websrv ? 'offline.websrvOn' : 'offline.websrvOff'), state.websrv ? '' : btn('id="cc-ol-websrv"', 'offline.websrvStart', state.connected))
      + step(2, placed, state.connected ? state.packages.map(item => `${item.name}: ${tr(`offline.state.${item.state}`)}`).join(' · ') : tr('offline.notConnected'), btn('id="cc-ol-place"', placed ? 'offline.placeAgain' : 'offline.place', state.connected))
      + step(3, false, tr('offline.offactHint'), btn('id="cc-ol-offact"', 'offline.offactStart', state.websrv && placed))
      + step(4, false, tr('offline.linkdevHint'), btn('id="cc-ol-linkdev"', 'offline.linkdevStart', state.websrv && placed))
      + '</ol>';
    $('cc-ol-websrv')?.addEventListener('click', async () => { if (await root.showConfirm(tr('offline.confirm.websrv'))) await act(() => call('ps5-control:offline-link-websrv', {}), renderOffline); });
    $('cc-ol-place')?.addEventListener('click', async () => {
      if (!await root.showConfirm(tr('offline.confirm.place'))) return;
      root.showToast(tr('offline.placing'), 'info');
      await act(async () => { for (const id of ['offact', 'linkdev']) await call('ps5-control:offline-link-place', { id }); root.showToast(tr('offline.placed'), 'ok'); }, renderOffline);
    });
    $('cc-ol-offact')?.addEventListener('click', async () => { if (await root.showConfirm(tr('offline.confirm.offact'))) await act(() => call('ps5-control:offline-link-launch', { id: 'offact' }), renderOffline); });
    $('cc-ol-linkdev')?.addEventListener('click', async () => {
      if (!await root.showConfirm(tr('offline.confirm.linkdev'))) return;
      await act(async () => { await call('ps5-control:offline-link-launch', { id: 'linkdev' }); root.showToast(tr('offline.linkdevStarted'), 'ok', 10000); }, renderOffline);
      $('cc-account')?.focus();
    });
  }

  // Boot checks (2026-11-18): Chimera opens a game from its tile and watches whether it keeps running.
  // That is evidence; only the owner's "works" counts before the archive and folder may go.
  let bootRunning = '';
  async function renderBoot(status) {
    const box = $('cc-boot');
    if (!box) return;
    const [games, checks] = await Promise.all([call('ps5-control:games').catch(() => ({ games: [] })), call('ps5-control:boot-checks').catch(() => ({ checks: [] }))]);
    if (!$('cc-boot')) return;
    const nameOf = id => (games.games || []).find(game => game.titleId === id)?.name || '';
    const options = (games.games || []).map(game => `<option value="${esc(game.titleId)}">${esc(game.name || game.titleId)} (${esc(game.titleId)})</option>`).join('');
    const controlOn = status.mode === 'control';
    const items = (checks.checks || []).slice(0, 20).map(check => {
      const owner = tr(`boot.owner.${check.ownerConfirmed || 'none'}`);
      const pictures = (check.images || []).map((name, index) => `<button type="button" class="btn btn-sm btn-link" data-cc-boot-image="${esc(name)}">${esc(tr('boot.picture', { n: index + 1 }))}</button>`).join('');
      return `<div class="operations-recovery-item" data-outcome="${esc(check.outcome)}"><div class="operations-recovery-info"><strong>${esc(check.name || nameOf(check.titleId) || check.titleId)}</strong>`
        + `<span>${esc(tr(`boot.outcome.${check.outcome}`) || check.outcome)} · ${esc(when(check.checkedAt))} · ${esc(owner)}</span><span>${pictures}</span></div>`
        + `<div class="operations-inline-actions"><button type="button" class="btn btn-sm${check.ownerConfirmed === 'works' ? ' btn-accent' : ''}" data-cc-boot-works="${esc(check.titleId)}" data-cc-checked-at="${esc(check.checkedAt)}" aria-pressed="${check.ownerConfirmed === 'works'}">${esc(tr('boot.works'))}</button>`
        + `<button type="button" class="btn btn-sm${check.ownerConfirmed === 'broken' ? ' btn-accent' : ''}" data-cc-boot-broken="${esc(check.titleId)}" data-cc-checked-at="${esc(check.checkedAt)}" aria-pressed="${check.ownerConfirmed === 'broken'}">${esc(tr('boot.broken'))}</button></div>`
        + '<div class="claude-control-boot-view" data-cc-boot-view></div></div>';
    }).join('');
    box.innerHTML = (options
      ? `<form id="cc-boot-form" class="form-grid"><label>${esc(tr('boot.game'))}<select id="cc-boot-game">${options}</select></label><button class="btn btn-sm btn-accent"${controlOn && !bootRunning ? '' : ' disabled'}>${esc(tr(bootRunning ? 'boot.running' : 'boot.start'))}</button></form>${controlOn ? '' : `<p class="hint">${esc(tr('boot.needsControl'))}</p>`}`
      : `<p class="hint">${esc(tr('boot.noGames'))}</p>`)
      + (items || `<p class="hint">${esc(tr('boot.none'))}</p>`);
    $('cc-boot-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const titleId = $('cc-boot-game').value;
      if (bootRunning || !titleId || !await root.showConfirm(tr('boot.confirm', { game: nameOf(titleId) || titleId }))) return;
      bootRunning = titleId;
      // The form is redrawn only when the check ends, so the button is turned off here (2026-11-20).
      const submit = $('cc-boot-form')?.querySelector('button');
      if (submit) { submit.disabled = true; submit.textContent = tr('boot.running'); }
      root.showToast(tr('boot.started'), 'info', 8000);
      await act(async () => {
        try {
          const result = await call('ps5-control:boot-check', { titleId });
          root.showToast(tr(`boot.outcome.${result.outcome}`) || result.outcome, result.outcome === 'booted' ? 'ok' : 'error', 9000);
        } finally { bootRunning = ''; }
      });
    });
    const answer = (attribute, works) => box.querySelectorAll(`[${attribute}]`).forEach(button => button.addEventListener('click', () => act(() => call('ps5-control:boot-check-confirm', { titleId: button.getAttribute(attribute), works, checkedAt: Number(button.dataset.ccCheckedAt) }))));
    answer('data-cc-boot-works', true);
    answer('data-cc-boot-broken', false);
    // The picture opens under its own game; the same button closes it again.
    box.querySelectorAll('[data-cc-boot-image]').forEach(button => button.addEventListener('click', async () => {
      const view = button.closest('.operations-recovery-item')?.querySelector('[data-cc-boot-view]');
      if (!view) return;
      if (view.dataset.showing === button.dataset.ccBootImage) { view.innerHTML = ''; delete view.dataset.showing; button.setAttribute('aria-expanded', 'false'); return; }
      try {
        const shot = await call('ps5-control:boot-check-image', { name: button.dataset.ccBootImage });
        view.innerHTML = `<img class="claude-control-preview" alt="${esc(button.textContent)}" src="${esc(shot.image)}">`;
        view.dataset.showing = button.dataset.ccBootImage;
        view.closest('.operations-recovery-item').querySelectorAll('[data-cc-boot-image]').forEach(other => other.setAttribute('aria-expanded', String(other === button)));
      } catch (error) { fail(error); }
    }));
  }

  function wire(status) {
    $('cc-chatgpt')?.addEventListener('click', async () => {
      const enabled = !status.chatGptEnabled;
      if (enabled && !await root.showConfirm(tr('chatGptConfirm'))) return;
      await act(() => call('ps5-control:set-chatgpt-access', { enabled }));
    });
    root.document.querySelectorAll('[data-cc-mode]').forEach(button => button.addEventListener('click', async () => {
      const mode = button.dataset.ccMode;
      if (mode === status.mode) return;
      if (mode !== 'off' && !await root.showConfirm(tr(`confirm.${mode}`))) return;
      await act(() => call('ps5-control:set-mode', { mode }));
      root.dispatchEvent?.(new root.CustomEvent('chimera:claude-control-changed'));
    }));
    $('cc-secret-done')?.addEventListener('click', () => { secret = ''; render(); });
    $('cc-bridge-pair')?.addEventListener('click', async () => {
      if (status.bridge?.paired && !await root.showConfirm(tr('confirm.repair'))) return;
      await act(async () => { const result = await call('ps5-control:bridge-pair', {}); secret = `BRIDGE_ID=${result.bridgeId}\nBRIDGE_KEY=${result.bridgeKey}\nCHIMERA_ORIGIN=${root.location.origin}`; });
    });
    $('cc-bridge-remove')?.addEventListener('click', async () => { if (await root.showConfirm(tr('confirm.bridgeRemove'))) await act(() => call('ps5-control:bridge-remove', {})); });
    $('cc-forget')?.addEventListener('click', async () => { if (await root.showConfirm(tr('confirm.forget'))) await act(() => call('ps5-control:forget-registration', {})); });
    $('cc-register')?.addEventListener('submit', async event => {
      event.preventDefault();
      root.showToast(tr('registering'), 'info');
      await act(async () => { await call('ps5-control:register', { accountId: $('cc-account').value, pin: $('cc-pin').value }); root.showToast(tr('registeredToast'), 'ok'); });
    });
    $('cc-mark')?.addEventListener('submit', async event => {
      event.preventDefault();
      await act(async () => { await call('ps5-control:mark-screen', { category: $('cc-mark-category').value, label: $('cc-mark-label').value }); root.showToast(tr('markedToast'), 'ok'); });
    });
    root.document.querySelectorAll('[data-cc-forget-title]').forEach(button => button.addEventListener('click', async () => {
      if (await root.showConfirm(tr('confirm.forgetTitle'))) await act(() => call('ps5-control:forget-learned-title', { titleId: button.dataset.ccForgetTitle }));
    }));
    root.document.querySelectorAll('[data-cc-unmark]').forEach(button => button.addEventListener('click', async () => {
      if (await root.showConfirm(tr('confirm.unmark'))) await act(() => call('ps5-control:unmark-screen', { id: button.dataset.ccUnmark }));
    }));
    $('cc-token')?.addEventListener('click', async () => {
      if (status.token.configured && !await root.showConfirm(tr('confirm.renew'))) return;
      await act(async () => {
        const { token } = await call('ps5-control:token-create', {});
        const url = `${root.location.origin}/mcp/ps5-control`;
        secret = `${url}\n\nclaude mcp add --transport http chimera-ps5 ${url} --header "Authorization: Bearer ${token}"`;
      });
    });
    $('cc-token-revoke')?.addEventListener('click', async () => { if (await root.showConfirm(tr('confirm.revoke'))) await act(() => call('ps5-control:token-revoke', {})); });
    $('cc-preview')?.addEventListener('click', () => {
      if (live) { stopLive(); return; }
      live = { until: Date.now() + 5 * 60_000, failures: 0, timer: null };
      const button = $('cc-preview'); button.textContent = tr('liveStop'); button.setAttribute('aria-pressed', 'true');
      liveTick();
    });
    if (status.mode === 'off') stopLive();
    $('cc-release')?.addEventListener('click', () => { stopLive(); act(() => call('ps5-control:release', {})); });
    $('cc-resolution')?.addEventListener('change', event => { stopLive(); act(() => call('ps5-control:set-resolution', { resolution: event.target.value })); });
    root.document.querySelectorAll('[data-cc-image]').forEach(button => button.addEventListener('click', async () => {
      stopLive();
      try {
        const shot = await call('ps5-control:audit-image', { id: button.dataset.ccImage, which: button.dataset.ccWhich });
        $('cc-preview-image').innerHTML = `<img class="claude-control-preview" alt="${esc(tr(`image.${button.dataset.ccWhich}`))}" src="${esc(shot.image)}">`;
      } catch (error) { fail(error); }
    }));
  }

  root.renderClaudeControl = render;
}(globalThis));
