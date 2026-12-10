'use strict';

// ROMs: pick games from the owner's library on the server and copy them to the folder an emulator on the
// PS5 reads. Plug and play: Chimera chooses the folder; a path only shows in Expert mode. Pointing an
// emulator at the folder is a separate yes/no step that the server checks (app closed, backup, read-back).
(() => {
  const t = (key, values) => (values ? window.tf : window.t)('ecosystem.roms.' + key, ...(values ? [undefined, values] : []));
  const esc = value => escHtml(String(value ?? ''));
  const api = () => window.pork;
  const cmd = (name, input) => api().nativeCmd(name, input);
  let library = null, games = null, targets = null, plan = null, here = new Set();
  let systemSequence = 0, planSequence = 0, presentSequence = 0, profileGeneration = 0;
  const selections = new Map();
  let recomps = null, recompSequence = 0, recompStatus = 'idle', recompError = '';
  let recompCopying = false;
  let page = 0, selectionOnly = false, pageItems = [], copying = false;
  const LIMIT = 200, PAGE_SIZE = 100;
  const size = bytes => (bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : Math.ceil(bytes / 1e6) + ' MB');
  const label = (key, tag = 'span') => `<${tag} data-i18n="ecosystem.roms.${key}">${esc(t(key))}</${tag}>`;

  function markup() {
    return `<div class="card" id="recomp-library"><div class="card-header ecosystem-card-header"><div>${label('recomps.title', 'h3')}<p class="hint">${label('recomps.description')}</p></div><button type="button" class="btn btn-sm" data-recomp-action="refresh">${label('recomps.refresh')}</button></div><p id="recomp-status" class="hint" role="status" aria-live="polite"></p><div id="recomp-list" class="rom-game-list"></div></div>
<div class="card" id="rom-library"><div class="card-header ecosystem-card-header"><div>${label('title', 'h3')}<p class="hint">${label('description')}</p></div></div>
<p id="rom-status" class="hint" role="status" aria-live="polite"></p>
<div class="ecosystem-filter-row"><label>${label('system')}<select id="rom-system"></select></label>
<label>${label('emulator')}<select id="rom-emulator"></select></label>
<label>${label('place')}<select id="rom-place"></select></label></div>
<p id="rom-folder" class="hint chimera-expert-only"></p>
<div id="rom-config" aria-live="polite"></div>
<div class="ecosystem-filter-row"><label>${label('search')}<input id="rom-search" type="search" autocomplete="off"></label>
<button type="button" class="btn btn-sm" data-rom-action="all">${label('selectAll')}</button>
<button type="button" class="btn btn-sm" data-rom-action="selected" aria-pressed="false">${label('showSelected')}</button>
<button type="button" class="btn btn-sm" data-rom-action="clear">${label('clearSelection')}</button>
<button type="button" class="btn btn-accent" data-rom-action="copy" disabled>${esc(t('copy'))}</button></div>
<p id="rom-selection-status" class="hint" role="status"></p>
<div id="rom-games" class="rom-game-list"></div>
<div class="ecosystem-inline-actions"><button type="button" class="btn btn-sm" data-rom-action="previous">${label('previousPage')}</button><span id="rom-page-status" class="hint" role="status"></span><button type="button" class="btn btn-sm" data-rom-action="next">${label('nextPage')}</button></div>
<details class="ecosystem-raw-config chimera-expert-only">${label('source', 'summary')}
<div class="ecosystem-filter-row"><label>${label('sourceFolder')}<input id="rom-source" type="text" autocomplete="off"></label><button type="button" class="btn btn-sm" data-rom-action="source">${label('sourceSave')}</button></div></details></div>`;
  }

  const selectedSystem = () => $('rom-system')?.value || '';
  const selectedEmulator = () => targets?.emulators.find(item => item.id === $('rom-emulator')?.value) || null;
  const selectedPlace = () => selectedEmulator()?.places.find(place => place.id === $('rom-place')?.value) || null;
  const actionButton = action => document.querySelector(`[data-rom-action="${action}"]`);

  function selection() {
    const system = selectedSystem();
    if (!selections.has(system)) selections.set(system, new Set());
    return selections.get(system);
  }

  function accepts(item) {
    const emulator = selectedEmulator();
    return Array.isArray(emulator?.accepted) ? emulator.accepted.includes(item.name) : !emulator?.only || item.name.toLowerCase().includes(emulator.only);
  }

  function selectionDetails() {
    const selected = selection(), names = [...selected];
    const items = (games?.items || []).filter(item => selected.has(item.name));
    return {
      names,
      bytes: items.reduce((total, item) => total + item.size, 0),
      unavailable: names.length - items.length,
      incompatible: items.filter(item => !accepts(item)).length,
    };
  }

  function planContext() {
    const emulator = selectedEmulator(), place = selectedPlace(), system = selectedSystem();
    if (!system || !emulator || !place) return null;
    return {
      key: JSON.stringify([profileGeneration, system, emulator.id, place.id, place.path]),
      input: { system, emulator: emulator.id, place: place.id },
      name: emulator.name,
    };
  }

  function invalidatePlan() {
    plan = null;
    return ++planSequence;
  }

  function planIsCurrent(review) {
    return review && plan === review && review.generation === planSequence && review.key === planContext()?.key;
  }

  function renderSystems() {
    const select = $('rom-system'); if (!select) return;
    if (!library?.available) {
      select.innerHTML = '';
      $('rom-status').textContent = t('noLibrary');
      if ($('rom-source')) $('rom-source').value = library?.root || '';
      return;
    }
    const prior = select.value;
    select.innerHTML = library.systems.map(system => `<option value="${esc(system.id)}">${esc(system.label)} (${system.count})</option>`).join('');
    if (library.systems.some(system => system.id === prior)) select.value = prior;
    if ($('rom-source')) $('rom-source').value = library.root || '';
    $('rom-status').textContent = library.systems.length ? '' : t('emptyLibrary');
  }

  function renderTargets(reload = true) {
    const emulator = $('rom-emulator'), place = $('rom-place'); if (!emulator || !place) return;
    const priorEmulator = emulator.value;
    emulator.innerHTML = (targets?.emulators || []).map(item => `<option value="${esc(item.id)}">${esc(item.name || t('folderOnly'))}${item.installed === false ? ' · ' + esc(t('notOnPs5')) : ''}</option>`).join('');
    const installed = targets?.emulators.find(item => item.installed);
    if (targets?.emulators.some(item => item.id === priorEmulator)) emulator.value = priorEmulator; else if (installed) emulator.value = installed.id;
    renderPlaces(reload);
  }
  function renderPlaces(reload = true) {
    const place = $('rom-place'); if (!place) return;
    const prior = place.value;
    place.innerHTML = (selectedEmulator()?.places || []).map(item => `<option value="${esc(item.id)}">${esc(item.id === 'internal' ? t('internal') : item.label)}</option>`).join('');
    if ([...place.options].some(option => option.value === prior)) place.value = prior;
    renderFolder(reload);
  }
  function renderFolder(reload = true) {
    const target = selectedPlace(), emulator = selectedEmulator();
    if ($('rom-folder')) $('rom-folder').textContent = target ? t('folder', { path: target.path }) : '';
    if (!reload) { renderConfig(configState, configError); return; }
    invalidatePlan();
    loadPresent();
    if (target && emulator?.settable && target.settable && emulator.installed !== false) loadPlan();
    else if (emulator?.installed === false) renderConfig('missing');
    else if (emulator?.id === 'folder') renderConfig('folder');
    else if (emulator && target) renderConfig('fixed');
    else renderConfig('unavailable');
  }

  let configState, configError;
  function renderConfig(state, error) {
    configState = state; configError = error;
    const box = $('rom-config'); if (!box) return;
    const name = selectedEmulator()?.name || '';
    const result = planIsCurrent(plan) ? plan.result : null;
    if (result?.needed) {
      box.innerHTML = `<div class="ecosystem-plan-safety"><strong>${esc(t('configNeeded', { name }))}</strong><span>${esc(t('configExplain', { name }))}</span><div class="ecosystem-inline-actions"><button type="button" class="btn btn-sm btn-accent" data-rom-action="point">${esc(t('point', { name }))}</button></div></div>`;
      return;
    }
    let text = error;
    if (result) {
      const key = { 'auto-search': 'configAuto', 'already-set': 'configSet' }[result.reason] || 'configFixed';
      text = t(key, { name });
    } else if (state === 'fixed') {
      const emulator = selectedEmulator();
      const key = emulator?.accepted?.length === 0 ? 'recompNoMatch' : emulator?.only ? 'recompOnly' : 'configFixed';
      text = t(key, { name });
    } else {
      const key = { missing: 'notInstalled', folder: 'folderHint', loading: 'configLoading', unavailable: 'configUnavailable' }[state];
      if (key) text = t(key, state === 'missing' ? { name } : undefined);
    }
    box.innerHTML = text ? `<p class="hint">${esc(text)}</p>` : '';
  }

  async function loadPlan() {
    const context = planContext();
    if (!context) return;
    const generation = invalidatePlan();
    const stillCurrent = () => generation === planSequence && context.key === planContext()?.key;
    renderConfig('loading');
    try {
      const result = await cmd('roms:config-plan', context.input);
      if (!stillCurrent()) return;
      plan = { ...context, generation, result };
      renderConfig();
    } catch (error) {
      if (stillCurrent()) renderConfig('error', plainTransportError(error.message));
    }
  }

  async function applyPlan() {
    const review = plan;
    if (!planIsCurrent(review) || !review.result?.needed || !review.result.planId) return;
    const { name, result } = review;
    const confirmed = await showConfirm(t('pointConfirm', { name, current: result.current || t('nothing'), next: result.next }));
    if (!confirmed || !planIsCurrent(review)) return;
    try {
      await cmd('roms:config-apply', { planId: result.planId, confirmation: 'CHANGE EMULATOR SETTINGS' });
    } catch (error) {
      if (!planIsCurrent(review)) return;
      void loadPlan();
      throw error;
    }
    if (!planIsCurrent(review)) return;
    showToast(t('pointDone', { name }), 'info', 8000);
    await loadPlan();
  }

  // Marks the games that already lie in the chosen folder on the PS5.
  async function loadPresent() {
    const mine = ++presentSequence, emulator = selectedEmulator(), target = selectedPlace();
    here = new Set(); renderGames();
    if (!emulator || !target) return;
    try {
      const result = await cmd('roms:present', { system: selectedSystem(), emulator: emulator.id, place: target.id });
      if (mine !== presentSequence) return;
      here = new Set(result?.names || []); renderGames();
    } catch (_) { /* the marks are a help; copying checks again */ }
  }

  function renderGames() {
    const list = $('rom-games'); if (!list) return;
    const query = String($('rom-search')?.value || '').trim().toLowerCase();
    const checked = selection();
    const items = (games?.items || []).filter(item => selectionOnly ? checked.has(item.name) : accepts(item) && (!query || item.name.toLowerCase().includes(query)));
    const lastPage = Math.max(0, Math.ceil(items.length / PAGE_SIZE) - 1);
    page = Math.min(page, lastPage);
    const start = page * PAGE_SIZE;
    pageItems = items.slice(start, start + PAGE_SIZE);
    for (const [action, disabled] of [['previous', page === 0], ['next', page === lastPage], ['all', selectionOnly || !pageItems.length]]) {
      const button = actionButton(action);
      if (button) button.disabled = disabled;
    }
    $('rom-page-status').textContent = t('pageRange', { start: items.length ? start + 1 : 0, end: start + pageItems.length, total: items.length });
    const focused = list.contains(document.activeElement) ? document.activeElement.value : null;
    list.innerHTML = pageItems.length ? pageItems.map(item => `<label class="rom-game-row"><input type="checkbox" value="${esc(item.name)}" ${checked.has(item.name) ? 'checked' : ''}><div><strong>${esc(item.name)}</strong><span>${esc(size(item.size))}${item.files.length > 1 ? ' · ' + esc(t('files', { count: item.files.length })) : ''}${here.has(item.name) ? ' · ' + esc(t('onConsole')) : ''}${!accepts(item) ? ' · ' + esc(t('incompatible', { count: 1 })) : ''}</span></div></label>`).join('')
      : `<p class="hint">${esc(games ? t('noGames') : '')}</p>`;
    if (focused) ([...list.querySelectorAll('input')].find(input => input.value === focused) || actionButton('selected'))?.focus();
    updateCopy();
  }
  function updateCopy() {
    const button = actionButton('copy'); if (!button) return;
    const { names, bytes, incompatible, unavailable } = selectionDetails();
    const count = names.length;
    button.disabled = copying || !count || count > LIMIT || incompatible > 0 || unavailable > 0 || !selectedPlace();
    button.textContent = copying ? window.t('common.loading') : count ? t('copyCount', { count, size: size(bytes) }) : t('copy');
    $('rom-selection-status').textContent = [t('selectionCount', { count, size: size(bytes) }),
      count > LIMIT && t('tooMany', { count: LIMIT }), incompatible && t('incompatible', { count: incompatible }),
      games && unavailable && t('selectionUnavailable', { count: unavailable }),
    ].filter(Boolean).join(' ');
    actionButton('selected')?.setAttribute('aria-pressed', String(selectionOnly));
  }

  async function loadSystem() {
    const system = selectedSystem(), mine = ++systemSequence;
    games = null; targets = null; renderGames(); renderTargets();
    if (!system) return;
    try {
      const [listed, places] = await Promise.all([cmd('roms:games', { system }), cmd('roms:targets', { system })]);
      if (mine !== systemSequence || system !== selectedSystem()) return;
      games = listed; targets = places; renderTargets(); renderGames();
    } catch (error) {
      if (mine === systemSequence && system === selectedSystem()) $('rom-status').textContent = plainTransportError(error.message);
    }
  }

  function renderRecomps() {
    const host = $('recomp-list'); if (!host) return;
    const status = $('recomp-status');
    if (status) status.textContent = recompStatus === 'loading' ? window.t('common.loading') : recompStatus === 'error' ? recompError : recompStatus === 'ready' && !recomps?.items?.length ? t('noGames') : '';
    if (!recomps?.items?.length) { host.innerHTML = ''; return; }
    host.innerHTML = recomps.items.map(item => {
      const badge = item.gamePresent === true
        ? `<span class="s-tag s-backed">${esc(t('recomps.present'))}</span>`
        : item.gamePresent === false
          ? `<span class="s-tag s-warn">${esc(t('recomps.missing'))}</span>`
          : `<span class="s-tag">${esc(t('recomps.offline'))}</span>`;
      const appHint = item.appInstalled === false ? ` · ${esc(t('recomps.appMissing'))}` : '';
      const action = item.gamePresent === false
        ? (item.serverMatches?.length
            ? `<button type="button" class="btn btn-sm btn-accent" ${recompCopying || recompStatus !== 'ready' ? 'disabled' : ''} data-recomp-action="copy" data-recomp-id="${esc(item.id)}" data-recomp-system="${esc(item.system)}" data-recomp-game="${esc(item.serverMatches[0])}" data-recomp-name="${esc(item.name)}">${esc(t('recomps.copy', { game: item.serverMatches[0] }))}</button>`
            : `<span class="hint">${esc(t('recomps.noServerCopy', { system: item.systemLabel, game: item.requiredGame }))}</span>`)
        : (item.presentFiles?.length ? `<span class="hint">${esc(item.presentFiles.join(', '))}</span>` : '');
      return `<div class="rom-game-row"><div><strong>${esc(item.name)}</strong><span>${esc(item.systemLabel)}${appHint}</span></div><div>${badge} ${action}</div></div>`;
    }).join('');
  }

  async function loadRecomps() {
    const generation = ++recompSequence, profile = profileGeneration;
    const current = () => generation === recompSequence && profile === profileGeneration;
    recomps = null; recompStatus = 'loading'; recompError = ''; renderRecomps();
    try {
      const result = await cmd('roms:recompilations');
      if (!current()) return;
      recomps = result; recompStatus = 'ready'; renderRecomps();
    } catch (error) {
      if (!current()) return;
      recompStatus = 'error'; recompError = plainTransportError(error.message); renderRecomps();
    }
  }

  async function copyRecomp(button) {
    if (recompCopying || recompStatus !== 'ready') return;
    const { recompId, recompSystem, recompGame } = button.dataset;
    const generation = recompSequence, profile = profileGeneration;
    const selected = () => recomps?.items?.find(item => item.id === recompId && item.system === recompSystem && item.gamePresent === false && item.serverMatches?.includes(recompGame));
    const current = () => generation === recompSequence && profile === profileGeneration && recompStatus === 'ready' && !!selected();
    const item = selected();
    if (!item) return;
    recompCopying = true; renderRecomps();
    try {
      if (!await showConfirm(t('recomps.copy', { game: recompGame }) + '?\n\n' + item.name + ' · ' + t('internal'))) return;
      if (!current()) { showToast(t('selectionChanged'), 'info', 8000); return; }
      const result = await cmd('roms:copy', { system: recompSystem, emulator: recompId, place: 'internal', names: [recompGame] });
      if (!current()) return;
      const count = result.jobs?.length || 0;
      const skipped = result.skipped?.length || 0;
      showToast(count ? t('copyStarted', { count }) + (skipped ? ' ' + t('copySkipped', { count: skipped }) : '') : t('allThere'), 'info', 8000);
      await loadRecomps();
    } catch (error) {
      if (current()) showToast(plainTransportError(error.message), 'error', 10000);
    } finally { recompCopying = false; renderRecomps(); }
  }

  async function load() {
    void loadRecomps();
    try {
      const next = await cmd('roms:library');
      if (library?.root !== next.root) selections.clear();
      library = next;
      renderSystems();
      await loadSystem();
    }
    catch (error) { if ($('rom-status')) $('rom-status').textContent = plainTransportError(error.message); }
  }

  function bind() {
    const card = $('recomp-library');
    if (card && !card.dataset.bound) {
      card.dataset.bound = 'true';
      card.addEventListener('click', event => {
        const button = event.target.closest('[data-recomp-action]');
        if (!button || button.disabled) return;
        if (button.dataset.recompAction === 'refresh') void loadRecomps();
        if (button.dataset.recompAction === 'copy') void copyRecomp(button);
      });
    }
    const root = $('rom-library'); if (!root || root.dataset.bound) return;
    root.dataset.bound = 'true';
    root.addEventListener('change', event => {
      if (event.target.id === 'rom-system') { page = 0; selectionOnly = false; loadSystem(); }
      if (event.target.id === 'rom-emulator') { page = 0; renderPlaces(); }
      if (event.target.id === 'rom-place') renderFolder();
      if (event.target.type === 'checkbox' && $('rom-games').contains(event.target)) {
        const checked = selection();
        if (event.target.checked) checked.add(event.target.value);
        else checked.delete(event.target.value);
        if (selectionOnly) renderGames(); else updateCopy();
      }
    });
    root.addEventListener('input', event => { if (event.target.id === 'rom-search') { page = 0; selectionOnly = false; renderGames(); } });
    root.addEventListener('click', async event => {
      const button = event.target.closest('[data-rom-action]'); if (!button || button.disabled) return;
      const action = button.dataset.romAction;
      if (action === 'all') {
        const choices = pageItems.filter(item => !here.has(item.name));
        const checked = selection(), all = choices.every(item => checked.has(item.name));
        for (const { name } of choices) {
          if (all) checked.delete(name);
          else checked.add(name);
        }
        renderGames(); return;
      }
      if (action === 'clear') { selection().clear(); renderGames(); return; }
      if (action === 'selected') { selectionOnly = !selectionOnly; page = 0; renderGames(); return; }
      if (action === 'previous' || action === 'next') { page += action === 'next' ? 1 : -1; renderGames(); return; }
      if (action === 'copy') {
        if (copying) return;
        copying = true;
      }
      try {
        await ecosystemBusy(button, async () => {
          if (action === 'copy') {
            const review = selectionDetails(), context = planContext(), target = selectedPlace(), generation = planSequence;
            if (!context || !review.names.length || review.names.length > LIMIT || review.incompatible || review.unavailable) return;
            const where = target.id === 'internal' ? t('internal') : target.label;
            const summary = t('copyConfirm', { count: review.names.length, size: size(review.bytes), name: context.name || t('folderOnly'), place: where });
            if (!await showConfirm(`${summary}\n\n${review.names.join('\n')}`)) return;
            const latest = selectionDetails();
            if (generation !== planSequence || context.key !== planContext()?.key || JSON.stringify(review) !== JSON.stringify(latest)) {
              $('rom-status').textContent = t('selectionChanged');
              return;
            }
            const result = await cmd('roms:copy', { ...context.input, names: review.names });
            const skipped = result.skipped?.length || 0;
            const message = !result.jobs.length ? t('allThere') : t('copyStarted', { count: result.jobs.length }) + (skipped ? ' ' + t('copySkipped', { count: skipped }) : '');
            $('rom-status').textContent = message;
            showToast(message, 'info', 8000);
          }
          if (action === 'point') await applyPlan();
          if (action === 'source') {
            await cmd('roms:source-set', { root: $('rom-source').value.trim() });
            await load();
          }
        });
      } catch (error) {
        showToast(plainTransportError(error.message), 'error', 10000);
      } finally {
        if (action === 'copy') { copying = false; updateCopy(); }
      }
    });
  }

  window.addEventListener('chimera:language-changed', () => {
    if (!$('rom-library')?.dataset.bound) return;
    if (!library?.systems?.length) $('rom-status').textContent = t(library?.available ? 'emptyLibrary' : 'noLibrary');
    renderRecomps();
    renderTargets(false);
    renderGames();
  });
  api()?.on?.('console-profile:changed', () => {
    profileGeneration++;
    targets = null;
    invalidatePlan();
    ++recompSequence; recomps = null; recompStatus = 'idle'; recompError = ''; renderRecomps();
    if ($('rom-library')?.dataset.bound) { void loadRecomps(); loadSystem(); }
  });
  window.ChimeraRomLibrary = { markup, bind, load };
})();
