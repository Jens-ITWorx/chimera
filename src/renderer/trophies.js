'use strict';

(function exposeTrophyUi(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.ChimeraTrophies = api;
    const start = () => { api.ensurePage(root); return api.mountBrowser(root).catch(error => console.error('[trophies]', error)); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function buildTrophyUi() {
  const DIFF_STATES = Object.freeze(['both', 'psn_only', 'local_only', 'metadata_mismatch', 'unmappable', 'unknown']);
  const escapeText = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const translate = (fn, key, fallback) => typeof fn === 'function' ? fn(key, fallback) : fallback;
  const formatDate = value => value ? new Date(value).toLocaleString() : '-';
  const localDateTime = value => { const date = new Date(value); const offset = date.getTimezoneOffset() * 60_000; return new Date(date.getTime() - offset).toISOString().slice(0, 16); };

  function normalizeActiveCatalog(value = {}) {
    if (value.available !== true) return { available: false, reason: String(value.reason || '') };
    const trophies = Array.isArray(value.trophies) ? value.trophies.map((item, index) => ({
      id: Number(item.id) === index ? index : -1, name: String(item.name || ''),
      description: String(item.description || ''), grade: String(item.grade || 'bronze'),
      hidden: item.hidden === true, unlocked: item.unlocked === true,
    })).filter(item => item.id >= 0) : [];
    return { available: true, readOnly: value.readOnly === true,
      platform: { family: value.platform?.family === 'legacy' ? 'legacy' : 'unknown',
        runsOn: value.platform?.runsOn === 'ps5' ? 'ps5' : 'unknown', nativePs5: value.platform?.nativePs5 === true },
      capabilities: { liveInventory: value.capabilities?.liveInventory === true,
        exactOneUnlock: value.capabilities?.exactOneUnlock === true },
      game: { title: String(value.game?.title || ''), trophyCount: Number(value.game?.trophyCount || trophies.length) },
      counts: { total: Number(value.counts?.total || trophies.length), unlocked: Number(value.counts?.unlocked || 0), locked: Number(value.counts?.locked || 0) }, trophies };
  }

  function normalizeInstalledCatalog(value = {}) {
    if (value.available !== true) return { available: false, reason: String(value.reason || '') };
    const games = Array.isArray(value.games) ? value.games.map(entry => ({
      game: { title: String(entry.game?.title || ''), trophyCount: Number(entry.game?.trophyCount || 0) },
      trophies: Array.isArray(entry.trophies) ? entry.trophies.map((item, index) => ({ id: index,
        name: String(item.name || ''), description: String(item.description || ''),
        grade: String(item.grade || 'bronze'), hidden: item.hidden === true })) : []
    })).filter(entry => entry.game.title && entry.trophies.length === entry.game.trophyCount) : [];
    return { available: true, readOnly: value.readOnly === true, count: games.length, games };
  }

  function normalizeProgressionCatalogs(value = {}) {
    const games = Array.isArray(value.games) ? value.games.map(entry => ({
      catalogKey: String(entry.catalogKey || ''), catalogSha256: String(entry.catalogSha256 || ''), revision: String(entry.revision || ''),
      game: { title: String(entry.game?.title || ''), trophyCount: Number(entry.game?.trophyCount || 0) },
      trophies: Array.isArray(entry.trophies) ? entry.trophies.map(item => ({ id: Number(item.id), groupId: String(item.groupId ?? '0'),
        grade: String(item.grade || 'bronze'), hidden: item.hidden === true, name: String(item.name || ''), description: String(item.description || ''),
        earned: item.earned === true, earnedDateTime: item.earnedDateTime || null })) : [],
    })).filter(entry => entry.catalogKey && entry.game.title && entry.trophies.length === entry.game.trophyCount) : [];
    return { available: value.available === true, games };
  }

  function trophyTitleKey(value) {
    return String(value || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'untitled';
  }

  function trophyCoverTone(value) {
    let hash = 0;
    for (const character of String(value || '')) hash = ((hash * 31) + character.charCodeAt(0)) >>> 0;
    return hash % 360;
  }

  function normalizeTrophyLibrary({ activeCatalog: activeValue, installedCatalog: installedValue, progressionCatalogs: progressionValue } = {}) {
    const active = normalizeActiveCatalog(activeValue);
    const installed = normalizeInstalledCatalog(installedValue);
    const progression = normalizeProgressionCatalogs(progressionValue);
    const games = new Map();
    const base = (title, trophyCount) => ({ key: trophyTitleKey(title), title: String(title || ''), platform: 'PS4',
      trophyCount: Number(trophyCount || 0), coverage: 'definitions', active: false, unlockAvailable: false,
      coverTone: trophyCoverTone(title), counts: { total: Number(trophyCount || 0), earned: null, locked: null }, trophies: [] });

    if (installed.available) for (const entry of installed.games) {
      const game = base(entry.game.title, entry.game.trophyCount);
      game.trophies = entry.trophies.map(item => ({ ...item, earned: null, earnedDateTime: null,
        stateKnown: false, unlockEligible: false }));
      games.set(game.key, game);
    }

    if (progression.available) for (const entry of progression.games) {
      const key = trophyTitleKey(entry.game.title); const game = games.get(key) || base(entry.game.title, entry.game.trophyCount);
      game.coverage = 'historical';
      game.trophies = entry.trophies.map(item => ({ id: item.id, name: item.name, description: item.description,
        grade: item.grade, hidden: item.hidden, earned: item.earned, earnedDateTime: item.earnedDateTime,
        stateKnown: true, unlockEligible: false }));
      game.trophyCount = game.trophies.length;
      game.counts = { total: game.trophies.length, earned: game.trophies.filter(item => item.earned).length,
        locked: game.trophies.filter(item => !item.earned).length };
      games.set(key, game);
    }

    if (active.available) {
      const key = trophyTitleKey(active.game.title); const game = games.get(key) || base(active.game.title, active.game.trophyCount);
      game.active = true; game.coverage = 'live'; game.unlockAvailable = active.capabilities.exactOneUnlock === true;
      game.trophies = active.trophies.map(item => ({ ...item, earned: item.unlocked, earnedDateTime: null,
        stateKnown: true, unlockEligible: active.capabilities.exactOneUnlock === true && !item.unlocked && item.grade !== 'platinum' }));
      game.trophyCount = game.trophies.length;
      game.counts = { total: active.counts.total, earned: active.counts.unlocked, locked: active.counts.locked };
      games.set(key, game);
    }

    const ordered = [...games.values()].sort((left, right) => Number(right.active) - Number(left.active)
      || ({ live: 0, historical: 1, definitions: 2 }[left.coverage] - { live: 0, historical: 1, definitions: 2 }[right.coverage])
      || left.title.localeCompare(right.title));
    const known = ordered.filter(game => game.counts.earned !== null);
    return { available: ordered.length > 0, games: ordered, activeGameKey: ordered.find(game => game.active)?.key || '',
      counts: { games: ordered.length, trophies: ordered.reduce((sum, game) => sum + game.trophyCount, 0),
        earned: known.reduce((sum, game) => sum + game.counts.earned, 0), liveGames: ordered.filter(game => game.coverage === 'live').length } };
  }

  function trophyLibraryMarkup(value, state = {}, t) {
    const library = value?.games ? value : normalizeTrophyLibrary(value);
    if (!library.available) return `<section class="trophy-library-shell card"><div class="trophy-library-empty"><span class="trophy-library-empty-icon" aria-hidden="true">◇</span><h2>${escapeText(translate(t, 'trophies.library.emptyTitle', 'No PS4 trophy games found'))}</h2><p>${escapeText(translate(t, 'trophies.library.emptyHelp', 'Start a supported PS4 game or refresh the console catalog to build your trophy library.'))}</p></div></section>`;
    const selectedKey = library.games.some(game => game.key === state.selectedGameKey) ? state.selectedGameKey : (library.activeGameKey || library.games[0].key);
    const selected = library.games.find(game => game.key === selectedKey) || library.games[0];
    const statusFilter = ['all', 'earned', 'locked'].includes(state.statusFilter) ? state.statusFilter : 'all';
    const gradeFilter = ['all', 'platinum', 'gold', 'silver', 'bronze'].includes(state.gradeFilter) ? state.gradeFilter : 'all';
    const query = String(state.query || '').trim().toLocaleLowerCase();
    const progress = selected.counts.earned === null || !selected.counts.total ? 0 : Math.round((selected.counts.earned / selected.counts.total) * 100);
    const cards = library.games.map(game => {
      const percentage = game.counts.earned === null || !game.counts.total ? 0 : Math.round((game.counts.earned / game.counts.total) * 100);
      const progressLabel = game.counts.earned === null
        ? translate(t, 'trophies.library.definitionsOnly', 'Definitions ready')
        : `${game.counts.earned} ${translate(t, 'trophies.library.of', 'of')} ${game.counts.total} ${translate(t, 'trophies.library.earnedLower', 'earned')}`;
      return `<button class="trophy-library-game-card${game.key === selected.key ? ' is-selected' : ''}${game.active ? ' is-live' : ''}" type="button" data-library-game="${escapeText(game.key)}" aria-pressed="${game.key === selected.key}">
        <span class="trophy-library-cover" style="--trophy-tone:${game.coverTone};--trophy-progress:${percentage}%" aria-hidden="true"><span class="trophy-library-cover-mark">${escapeText(game.title.slice(0, 2).toUpperCase())}</span><span class="trophy-library-cover-orbit"></span><span class="trophy-library-cover-progress">${percentage}%</span></span>
        <span class="trophy-library-card-copy"><span class="trophy-library-card-meta"><b>PS4</b>${game.active ? `<i>${escapeText(translate(t, 'trophies.library.live', 'Live'))}</i>` : ''}</span><strong>${escapeText(game.title)}</strong><small>${escapeText(progressLabel)}</small><span class="trophy-library-card-track"><i style="width:${percentage}%"></i></span></span>
      </button>`;
    }).join('');
    const visible = selected.trophies.filter(item => {
      if (statusFilter === 'earned' && item.earned !== true) return false;
      if (statusFilter === 'locked' && item.earned !== false) return false;
      if (gradeFilter !== 'all' && item.grade !== gradeFilter) return false;
      if (!query) return true;
      return `${item.name} ${item.description}`.toLocaleLowerCase().includes(query);
    });
    const selectedUnlockId = Number.isInteger(state.selectedUnlockId) ? state.selectedUnlockId : null;
    const selectedUnlock = selected.trophies.find(item => item.id === selectedUnlockId && item.unlockEligible) || null;
    const rows = visible.map(item => {
      const concealed = item.hidden && item.earned !== true && state.revealHidden !== true;
      const status = item.earned === true ? 'earned' : item.earned === false ? 'locked' : 'unknown';
      const statusLabel = status === 'earned' ? translate(t, 'trophies.library.earned', 'Earned')
        : status === 'locked' ? translate(t, 'trophies.active.locked', 'Locked') : translate(t, 'trophies.library.unknown', 'State unavailable');
      const action = item.unlockEligible && !concealed
        ? `<button class="btn btn-sm trophy-library-unlock" type="button" data-library-unlock-id="${item.id}">${escapeText(translate(t, 'trophies.library.unlock', 'Unlock trophy'))}</button>` : '';
      return `<article class="trophy-library-row is-${status}" data-library-status="${status}" data-library-grade="${escapeText(item.grade)}">
        <span class="trophy-library-medal" data-grade="${escapeText(item.grade)}" aria-hidden="true"><i></i></span>
        <span class="trophy-library-row-copy"><strong>${escapeText(concealed ? translate(t, 'trophies.active.hidden', 'Hidden trophy') : item.name)}</strong><small>${escapeText(concealed ? translate(t, 'trophies.hidden.concealed', 'Details concealed') : item.description)}</small><em>#${item.id} · ${escapeText(item.grade)}</em></span>
        <span class="trophy-library-row-state"><b>${escapeText(statusLabel)}</b>${item.earnedDateTime ? `<time datetime="${escapeText(item.earnedDateTime)}">${escapeText(formatDate(item.earnedDateTime))}</time>` : ''}${action}</span>
      </article>`;
    }).join('');
    const coverageNote = selected.coverage === 'live'
      ? translate(t, 'trophies.library.liveHelp', 'Live state from the active PS4 game. Unlocks are rechecked before and after the exact one-trophy operation.')
      : selected.coverage === 'historical'
        ? translate(t, 'trophies.library.historyHelp', 'Earned state comes from immutable imported history. Start this game for a live console check.')
        : translate(t, 'trophies.library.definitionHelp', 'Definitions are available. Start this PS4 game and refresh to read its live locked and earned state.');
    const unlockReview = selectedUnlock ? `<aside class="trophy-library-unlock-review" aria-labelledby="trophy-library-unlock-title">
      <div class="trophy-library-review-icon" aria-hidden="true">${selectedUnlock.id}</div><div><span>${escapeText(translate(t, 'trophies.library.reviewKicker', 'Protected local action'))}</span><h3 id="trophy-library-unlock-title">${escapeText(translate(t, 'trophies.library.reviewTitle', 'Unlock one trophy'))}</h3><p>${escapeText(selectedUnlock.name)} · ${escapeText(translate(t, 'trophies.library.noPsn', 'No PSN write; independent live verification required.'))}</p></div>
      <code id="trophy-library-unlock-phrase">UNLOCK ${selectedUnlock.id} ${escapeText(selected.title)}</code><input id="trophy-library-unlock-confirmation" type="text" maxlength="260" autocomplete="off" spellcheck="false" aria-label="${escapeText(translate(t, 'trophies.library.confirmation', 'Exact unlock confirmation'))}"><button id="trophy-library-unlock-execute" class="btn btn-danger" type="button" disabled>${escapeText(translate(t, 'trophies.library.confirmUnlock', 'Confirm single unlock'))}</button><button id="trophy-library-unlock-cancel" class="btn btn-ghost" type="button">${escapeText(translate(t, 'common.cancel', 'Cancel'))}</button>
      <p id="trophy-library-unlock-status" role="status">${escapeText(state.unlockMessage || '')}</p></aside>` : '';
    return `<section class="trophy-library-shell card" aria-labelledby="trophy-library-title"><div class="trophy-library-heading"><div><span>${escapeText(translate(t, 'trophies.library.kicker', 'PS4 trophy library'))}</span><h2 id="trophy-library-title">${escapeText(translate(t, 'trophies.library.title', 'Your games and trophies'))}</h2><p>${escapeText(translate(t, 'trophies.library.subtitle', 'Open a game to inspect every trophy and act only on a verified locked trophy.'))}</p></div><div class="trophy-library-totals"><strong>${library.counts.games}</strong><span>${escapeText(translate(t, 'trophies.library.games', 'games'))}</span><strong>${library.counts.trophies}</strong><span>${escapeText(translate(t, 'trophies.library.trophies', 'trophies'))}</span></div></div>
      <div class="trophy-library-grid" role="list" aria-label="${escapeText(translate(t, 'trophies.library.gameList', 'PS4 trophy games'))}">${cards}</div>
      <div class="trophy-library-detail"><header class="trophy-library-detail-header"><div class="trophy-library-progress-ring" style="--trophy-progress:${progress}%"><strong>${selected.counts.earned === null ? '—' : `${progress}%`}</strong></div><div><span class="trophy-library-platform">PS4${selected.active ? ` · ${escapeText(translate(t, 'trophies.library.liveState', 'live state'))}` : ''}</span><h3>${escapeText(selected.title)}</h3><p>${escapeText(coverageNote)}</p></div><dl><div><dt>${escapeText(translate(t, 'trophies.library.earned', 'Earned'))}</dt><dd>${selected.counts.earned ?? '—'}</dd></div><div><dt>${escapeText(translate(t, 'trophies.active.locked', 'Locked'))}</dt><dd>${selected.counts.locked ?? '—'}</dd></div><div><dt>${escapeText(translate(t, 'trophies.library.total', 'Total'))}</dt><dd>${selected.counts.total}</dd></div></dl></header>
        <div class="trophy-library-toolbar"><div class="trophy-library-segments" role="group" aria-label="${escapeText(translate(t, 'trophies.library.statusFilter', 'Trophy status'))}">${[['all', 'All'], ['earned', 'Earned'], ['locked', 'Locked']].map(([key, fallback]) => `<button type="button" data-library-status-filter="${key}" class="${statusFilter === key ? 'is-active' : ''}">${escapeText(translate(t, `trophies.library.filter.${key}`, fallback))}</button>`).join('')}</div><label class="trophy-library-search"><span class="sr-only">${escapeText(translate(t, 'trophies.library.search', 'Search trophies'))}</span><input id="trophy-library-search" type="search" value="${escapeText(state.query || '')}" placeholder="${escapeText(translate(t, 'trophies.library.search', 'Search trophies'))}"></label><label class="trophy-library-grade"><span class="sr-only">${escapeText(translate(t, 'trophies.library.grade', 'Trophy grade'))}</span><select id="trophy-library-grade"><option value="all">${escapeText(translate(t, 'trophies.library.allGrades', 'All grades'))}</option>${['platinum', 'gold', 'silver', 'bronze'].map(grade => `<option value="${grade}"${gradeFilter === grade ? ' selected' : ''}>${escapeText(translate(t, `trophies.grade.${grade}`, grade[0].toUpperCase() + grade.slice(1)))}</option>`).join('')}</select></label><label class="trophy-library-hidden"><input id="trophy-library-reveal-hidden" type="checkbox"${state.revealHidden ? ' checked' : ''}><span>${escapeText(translate(t, 'trophies.library.revealHidden', 'Reveal hidden'))}</span></label></div>
        <div class="trophy-library-list" role="list">${rows || `<div class="trophy-library-no-results"><strong>${escapeText(translate(t, 'trophies.library.noResults', 'No trophies match these filters'))}</strong><span>${escapeText(translate(t, 'trophies.library.noResultsHelp', 'Adjust the status, grade or search query.'))}</span></div>`}</div>${unlockReview}${state.unlockMessage && !selectedUnlock ? `<p class="trophy-library-result" role="status">${escapeText(state.unlockMessage)}</p>` : ''}</div></section>`;
  }

  function normalizeOverview(value = {}) {
    const source = value.source || {};
    const local = value.local || {};
    const plan = value.plan || null;
    return {
      source: { provider: String(source.provider || 'unavailable'), fetchedAt: source.fetchedAt || null, accountIdentity: String(source.accountIdentity || 'masked') },
      local: { profileIdentity: String(local.profileIdentity || 'not selected'), coverage: String(local.coverage || 'unknown'), differs: local.differs === true },
      diffs: Array.isArray(value.diffs) ? value.diffs.map(entry => ({
        state: DIFF_STATES.includes(entry.state) ? entry.state : 'unknown', title: String(entry.title || 'Unknown title'), identity: String(entry.identity || ''),
        sourceTimestamp: entry.sourceTimestamp || null, localTimestamp: entry.localTimestamp || null,
      })) : [],
      plan: plan ? {
        id: String(plan.id || ''), status: String(plan.status || 'unavailable'), confirmationPhrase: String(plan.confirmationPhrase || 'RECONSTRUCT LOCAL TROPHIES 0'),
        backup: { status: String(plan.backup?.status || 'required'), verified: plan.backup?.verified === true },
        adapter: { id: String(plan.adapter?.id || 'unbound'), version: String(plan.adapter?.version || 'unbound'), available: plan.adapter?.available === true },
        timestampPolicy: String(plan.timestampPolicy || 'unsupported'),
        items: Array.isArray(plan.items) ? plan.items.map(item => ({ title: String(item.title || 'Unknown title'), identity: String(item.identity || ''), eligible: item.eligible === true, reasons: Array.isArray(item.reasons) ? item.reasons.map(String) : [] })) : [],
      } : null,
    };
  }

  function canExecute(value, { expert = false, confirmation = '' } = {}) {
    const plan = normalizeOverview(value).plan;
    return Boolean(expert && plan?.id && plan.status === 'ready' && plan.items.length && plan.items.every(item => item.eligible)
      && plan.backup.verified && plan.adapter.available && plan.timestampPolicy === 'preserve_exact' && confirmation === plan.confirmationPhrase);
  }

  function stateLabel(state, t) {
    const fallback = { both: 'Present in both', psn_only: 'PSN proof only', local_only: 'Local only', metadata_mismatch: 'Metadata mismatch', unmappable: 'Unmappable', unknown: 'Unknown' };
    return translate(t, `trophies.diff.${state}`, fallback[state]);
  }

  function diffMarkup(model, t) {
    if (!model.diffs.length) return `<p class="trophy-empty">${escapeText(translate(t, 'trophies.diff.empty', 'No trophy diff evidence is available.'))}</p>`;
    return `<div class="trophy-diff-list" role="list">${model.diffs.map(entry => `
      <article class="trophy-diff-row" role="listitem" data-diff-state="${entry.state}">
        <span class="trophy-state trophy-state-${entry.state}">${escapeText(stateLabel(entry.state, t))}</span>
        <div><strong>${escapeText(entry.title)}</strong><small>${escapeText(entry.identity)}</small></div>
        <div class="trophy-times"><span>${escapeText(translate(t, 'trophies.sourceTime', 'PSN proof'))}: ${escapeText(formatDate(entry.sourceTimestamp))}</span><span>${escapeText(translate(t, 'trophies.localTime', 'Local'))}: ${escapeText(formatDate(entry.localTimestamp))}</span></div>
      </article>`).join('')}</div>`;
  }

  function expertMarkup(model, t) {
    const plan = model.plan;
    if (!plan) return `<section class="trophy-expert card" data-expert-only="true"><h2>${escapeText(translate(t, 'trophies.expert.title', 'Local reconstruction plan'))}</h2><p class="trophy-warning">${escapeText(translate(t, 'trophies.expert.unavailable', 'No immutable reconstruction plan is available.'))}</p></section>`;
    const items = plan.items.map(item => `<li class="trophy-plan-item ${item.eligible ? 'is-eligible' : 'is-ineligible'}"><span aria-hidden="true">${item.eligible ? '+' : '!'}</span><div><strong>${escapeText(item.title)}</strong><small>${escapeText(item.identity)}</small>${item.reasons.length ? `<ul aria-label="${escapeText(translate(t, 'trophies.expert.reasons', 'Eligibility reasons'))}">${item.reasons.map(reason => `<li>${escapeText(reason)}</li>`).join('')}</ul>` : `<p>${escapeText(translate(t, 'trophies.expert.eligible', 'Exact evidence and mappings are eligible.'))}</p>`}</div></li>`).join('');
    const preconditions = [
      [translate(t, 'trophies.expert.backup', 'Verified backup'), plan.backup.verified ? translate(t, 'common.yes', 'Yes') : `${translate(t, 'common.no', 'No')} (${plan.backup.status})`],
      [translate(t, 'trophies.expert.adapter', 'Pinned adapter'), `${plan.adapter.id} ${plan.adapter.version} - ${plan.adapter.available ? translate(t, 'trophies.available', 'available') : translate(t, 'trophies.unavailable', 'unavailable')}`],
      [translate(t, 'trophies.expert.timestamp', 'Timestamp policy'), plan.timestampPolicy], [translate(t, 'trophies.expert.status', 'Plan status'), plan.status],
    ];
    return `<section class="trophy-expert card" data-expert-only="true" aria-labelledby="trophy-plan-title">
      <div class="trophy-section-heading"><div><span>${escapeText(translate(t, 'trophies.expert.kicker', 'Expert / local action'))}</span><h2 id="trophy-plan-title">${escapeText(translate(t, 'trophies.expert.title', 'Local reconstruction plan'))}</h2></div><strong class="trophy-local-only">${escapeText(translate(t, 'trophies.expert.localOnly', 'Local PS5 only - never written to PSN'))}</strong></div>
      <p>${escapeText(translate(t, 'trophies.expert.description', 'Reconstruct locally from the frozen PSN snapshot. This is not trophy synchronization.'))}</p>
      <dl class="trophy-preconditions">${preconditions.map(([label, value]) => `<div><dt>${escapeText(label)}</dt><dd>${escapeText(value)}</dd></div>`).join('')}</dl>
      <h3>${escapeText(translate(t, 'trophies.expert.items', 'Frozen plan items'))}</h3><ol class="trophy-plan-list">${items || `<li>${escapeText(translate(t, 'trophies.expert.noItems', 'No eligible plan items.'))}</li>`}</ol>
      <form id="trophy-reconstruct-form" class="trophy-confirmation"><label for="trophy-confirmation"><span>${escapeText(translate(t, 'trophies.expert.confirmLabel', 'Type the exact confirmation phrase'))}</span><code>${escapeText(plan.confirmationPhrase)}</code></label>
        <input id="trophy-confirmation" name="confirmation" type="text" autocomplete="off" spellcheck="false" maxlength="120" aria-describedby="trophy-confirm-help"/><small id="trophy-confirm-help">${escapeText(translate(t, 'trophies.expert.confirmHelp', 'Apply remains blocked until every frozen item and safety precondition is valid.'))}</small>
        <button id="trophy-reconstruct-submit" class="btn btn-danger" type="submit" disabled>${escapeText(translate(t, 'trophies.expert.action', 'Reconstruct locally from PSN snapshot'))}</button></form>
      <div id="trophy-action-status" class="trophy-action-status" role="status" aria-live="assertive">${escapeText(translate(t, 'trophies.expert.notStarted', 'No local reconstruction started.'))}</div></section>`;
  }

  function hiddenDetailsToggleMarkup(revealHidden, t) {
    return `<section class="trophy-hidden-controls card" aria-labelledby="trophy-hidden-title"><div><h2 id="trophy-hidden-title">${escapeText(translate(t, 'trophies.hidden.title', 'Hidden trophy details'))}</h2><p>${escapeText(translate(t, 'trophies.hidden.help', 'Reveal hidden names and descriptions locally. This does not contact PSN or change console state.'))}</p></div><label class="trophy-hidden-toggle" for="trophy-reveal-hidden"><input id="trophy-reveal-hidden" type="checkbox"${revealHidden ? ' checked' : ''}><span>${escapeText(translate(t, 'trophies.hidden.show', 'Show hidden trophy details'))}</span></label></section>`;
  }

  function activeCatalogMarkup(value, t, revealHidden = false) {
    const catalog = normalizeActiveCatalog(value);
    if (!catalog.available) return `<section class="trophy-active card" aria-labelledby="trophy-active-title"><div class="trophy-section-heading"><div><span>${escapeText(translate(t, 'trophies.active.kicker', 'Live PS5 catalog'))}</span><h2 id="trophy-active-title">${escapeText(translate(t, 'trophies.active.title', 'Active game trophies'))}</h2></div></div><p class="trophy-warning">${escapeText(catalog.reason || translate(t, 'trophies.active.unavailable', 'The active trophy catalog is unavailable.'))}</p></section>`;
    const rows = catalog.trophies.map(item => {
      const concealed = item.hidden && !item.unlocked && !revealHidden;
      const selectable = catalog.capabilities.exactOneUnlock && !item.unlocked && item.grade !== 'platinum' && !concealed;
      return `<li class="trophy-active-row ${item.unlocked ? 'is-unlocked' : 'is-locked'}"><span class="trophy-active-id">${item.id}</span><div><strong>${escapeText(concealed ? translate(t, 'trophies.active.hidden', 'Hidden trophy') : item.name)}</strong><small>${escapeText(concealed ? translate(t, 'trophies.hidden.concealed', 'Details concealed') : item.description)}</small></div><span class="trophy-active-grade">${escapeText(item.grade)}</span><span class="trophy-active-state">${escapeText(item.unlocked ? translate(t, 'trophies.active.unlocked', 'Unlocked') : translate(t, 'trophies.active.locked', 'Locked'))}${selectable ? `<button class="btn btn-sm trophy-unlock-select" type="button" data-unlock-id="${item.id}">${escapeText(translate(t, 'trophies.unlock.select', 'Select'))}</button>` : ''}</span></li>`;
    }).join('');
    const capability = catalog.platform.family === 'legacy'
      ? translate(t, 'trophies.active.legacy', 'Legacy / PS4 trophy API running on PS5')
      : translate(t, 'trophies.active.unknownPlatform', 'Unclassified trophy API');
    const unlockPanel = catalog.capabilities.exactOneUnlock
      ? `<div class="trophy-unlock-panel"><p>${escapeText(translate(t, 'trophies.unlock.exact', 'Select one locked non-platinum trophy, then type the exact phrase shown.'))}</p><code id="trophy-unlock-phrase">-</code><input id="trophy-unlock-confirmation" type="text" maxlength="260" autocomplete="off" spellcheck="false"><button id="trophy-unlock-execute" class="btn btn-danger" type="button" disabled>${escapeText(translate(t, 'trophies.unlock.action', 'Unlock selected trophy locally'))}</button><p id="trophy-unlock-status" role="status"></p></div>`
      : `<p class="trophy-warning">${escapeText(translate(t, 'trophies.unlock.nativeUnavailable', 'Exact unlock is unavailable for this catalog. Native PS5 Trophy2 games are not supported yet.'))}</p>`;
    return `<section class="trophy-active card" aria-labelledby="trophy-active-title"><div class="trophy-section-heading"><div><span>${escapeText(translate(t, 'trophies.active.kicker', 'Live active-game catalog'))}</span><h2 id="trophy-active-title">${escapeText(catalog.game.title)}</h2></div><strong class="trophy-readonly-badge">${escapeText(translate(t, 'trophies.active.readOnly', 'Read-only live state'))}</strong></div><p class="trophy-capability-note">${escapeText(capability)}</p><div class="trophy-active-summary"><strong>${catalog.counts.unlocked}/${catalog.counts.total}</strong><span>${escapeText(translate(t, 'trophies.active.progress', 'trophies unlocked'))}</span></div><ol class="trophy-active-list">${rows}</ol>${unlockPanel}</section>`;
  }

  function installedCatalogMarkup(value, t, revealHidden = false) {
    const catalog = normalizeInstalledCatalog(value);
    if (!catalog.available) return `<section class="trophy-installed card"><h2>${escapeText(translate(t, 'trophies.installed.title', 'Available game catalogs'))}</h2><p class="trophy-warning">${escapeText(catalog.reason || translate(t, 'trophies.installed.unavailable', 'The installed trophy catalog is unavailable.'))}</p></section>`;
    const games = catalog.games.map(entry => `<details class="trophy-installed-game"><summary><strong>${escapeText(entry.game.title)}</strong><span>${entry.game.trophyCount} ${escapeText(translate(t, 'trophies.installed.trophies', 'trophies'))}</span></summary><ol class="trophy-active-list">${entry.trophies.map(item => `<li class="trophy-active-row"><span class="trophy-active-id">${item.id}</span><div><strong>${escapeText(item.hidden && !revealHidden ? translate(t, 'trophies.active.hidden', 'Hidden trophy') : item.name)}</strong><small>${escapeText(item.hidden && !revealHidden ? translate(t, 'trophies.hidden.concealed', 'Details concealed') : item.description)}</small></div><span class="trophy-active-grade">${escapeText(item.grade)}</span><span class="trophy-active-state">${escapeText(translate(t, 'trophies.installed.definition', 'Definition'))}</span></li>`).join('')}</ol></details>`).join('');
    return `<section class="trophy-installed card"><div class="trophy-section-heading"><div><span>${escapeText(translate(t, 'trophies.installed.kicker', 'Console catalog'))}</span><h2>${escapeText(translate(t, 'trophies.installed.title', 'Available game catalogs'))}</h2></div><strong class="trophy-readonly-badge">${catalog.count} ${escapeText(translate(t, 'trophies.installed.games', 'games'))}</strong></div>${games || `<p class="trophy-empty">${escapeText(translate(t, 'trophies.installed.empty', 'No trophy configurations found.'))}</p>`}</section>`;
  }

  function importedCatalogMarkup(value, t) {
    const catalog = normalizeInstalledCatalog(value);
    const games = catalog.available ? catalog.games.map(entry => `<details class="trophy-installed-game"><summary><strong>${escapeText(entry.game.title)}</strong><span>${entry.game.trophyCount} ${escapeText(translate(t, 'trophies.installed.trophies', 'trophies'))}</span></summary></details>`).join('') : '';
    return `<section class="trophy-installed card"><div class="trophy-section-heading"><div><span>${escapeText(translate(t, 'trophies.imported.kicker', 'Local library'))}</span><h2>${escapeText(translate(t, 'trophies.imported.title', 'Historical game catalogs'))}</h2></div><strong class="trophy-readonly-badge">${catalog.available ? catalog.count : 0} ${escapeText(translate(t, 'trophies.installed.games', 'games'))}</strong></div>${games}<details class="trophy-definition-import"><summary>${escapeText(translate(t, 'trophies.imported.action', 'Import definition package'))}</summary><label for="trophy-definition-json">${escapeText(translate(t, 'trophies.imported.label', 'Chimera trophy definition JSON'))}</label><textarea id="trophy-definition-json" rows="6" maxlength="1048576" spellcheck="false"></textarea><button id="trophy-import-submit" class="btn" type="button">${escapeText(translate(t, 'trophies.imported.submit', 'Import locally'))}</button><p id="trophy-import-status" role="status"></p></details></section>`;
  }

  function historyImportMarkup(status = {}, preview = null, selected = new Set(), message = '', t, snapshots = [], detail = null, revealHidden = false, browserAuthAvailable = false) {
    const configured = status.configured === true;
    const games = Array.isArray(preview?.games) ? preview.games : [];
    const rows = games.map(game => `<label class="trophy-history-game"><input type="checkbox" data-history-key="${escapeText(game.key)}"${selected.has(game.key) ? ' checked' : ''}><span><strong>${escapeText(game.name)}</strong><small>${escapeText(`${game.platform} · ${game.earned} ${translate(t, 'trophies.history.earned', 'earned')} · ${game.progress}% · ${formatDate(game.lastUpdatedDateTime)}`)}</small></span></label>`).join('');
    const snapshotOptions = snapshots.map(item => `<option value="${escapeText(item.id)}"${detail?.id === item.id ? ' selected' : ''}>${escapeText(`${item.account?.onlineId || 'PSN'} · ${item.titleCount} ${translate(t, 'trophies.installed.games', 'games')} · ${formatDate(item.fetchedAt)}`)}</option>`).join('');
    const detailMarkup = detail?.titles?.length ? `<div class="trophy-history-detail">${detail.titles.map(title => `<details><summary><strong>${escapeText(title.name || title.npCommunicationId)}</strong><span>${escapeText(`${title.platform} · ${title.trophies.filter(item => item.earned).length}/${title.trophies.length}`)}</span></summary><ol class="trophy-active-list">${title.trophies.map(trophy => { const concealed = trophy.hidden && !revealHidden; return `<li class="trophy-active-row ${trophy.earned ? 'is-unlocked' : 'is-locked'}"><span class="trophy-active-id">${trophy.trophyId}</span><div><strong>${escapeText(concealed ? translate(t, 'trophies.active.hidden', 'Hidden trophy') : trophy.name)}</strong><small>${escapeText(trophy.earned ? formatDate(trophy.earnedDateTime) : translate(t, 'trophies.active.locked', 'Locked'))}</small></div><span class="trophy-active-grade">${escapeText(trophy.grade)}</span></li>`; }).join('')}</ol></details>`).join('')}</div>` : '';
    return `<section class="trophy-history card" aria-labelledby="trophy-history-title"><div class="trophy-section-heading"><div><span>${escapeText(translate(t, 'trophies.history.kicker', 'Read-only PSN import'))}</span><h2 id="trophy-history-title">${escapeText(translate(t, 'trophies.history.title', 'Import historical trophies'))}</h2></div><strong class="trophy-readonly-badge">${escapeText(configured ? translate(t, 'trophies.history.connected', 'PSN session connected') : translate(t, 'trophies.history.connectionRequired', 'One-time connection required'))}</strong></div>
      <p>${escapeText(translate(t, 'trophies.history.help', 'Then enter only your PSN ID. Chimera preserves earned dates exactly and first creates a selectable preview; nothing is written to PSN.'))}</p>
      ${browserAuthAvailable && !configured ? `<button id="trophy-history-browser-auth" class="btn" type="button">${escapeText(translate(t, 'trophies.history.browserAuth', 'Sign in securely with Sony'))}</button><small>${escapeText(translate(t, 'trophies.history.browserAuthHelp', 'Opens a temporary isolated sign-in window; Chimera does not read or store your password.'))}</small>` : ''}
      <details class="trophy-history-auth"${configured ? '' : ' open'}><summary>${escapeText(configured ? translate(t, 'trophies.history.manageSession', 'Manage read-only PSN session') : translate(t, 'trophies.history.connectSession', 'Connect read-only PSN session'))}</summary><label for="trophy-history-npsso">${escapeText(translate(t, 'trophies.history.npsso', 'NPSSO token'))}</label><input id="trophy-history-npsso" type="password" maxlength="128" autocomplete="off" spellcheck="false"><button id="trophy-history-authenticate" class="btn" type="button">${escapeText(translate(t, 'trophies.history.connectEncrypted', 'Connect securely'))}</button>${configured ? `<button id="trophy-history-revoke" class="btn btn-sm" type="button">${escapeText(translate(t, 'trophies.history.revoke', 'Revoke connection'))}</button>` : ''}</details>
      <div class="trophy-history-search"><label for="trophy-history-online-id">${escapeText(translate(t, 'trophies.history.onlineId', 'PSN ID'))}</label><input id="trophy-history-online-id" type="text" maxlength="16" autocomplete="off" spellcheck="false" value="${escapeText(preview?.onlineId || '')}"><button id="trophy-history-preview" class="btn" type="button"${configured ? '' : ' disabled'}>${escapeText(translate(t, 'trophies.history.fetch', 'Fetch games'))}</button></div>
      ${games.length ? `<div class="trophy-history-selection"><div><strong>${games.length} ${escapeText(translate(t, 'trophies.history.gamesFound', 'games found'))}</strong><button id="trophy-history-select-all" class="btn btn-sm" type="button">${escapeText(translate(t, 'trophies.history.selectAll', 'Select all'))}</button></div><div class="trophy-history-games">${rows}</div><div><button id="trophy-history-import-selected" class="btn" type="button"${selected.size ? '' : ' disabled'}>${escapeText(translate(t, 'trophies.history.importSelected', 'Import selection'))} (${selected.size})</button><button id="trophy-history-import-all" class="btn" type="button">${escapeText(translate(t, 'trophies.history.importAll', 'Import all games'))}</button></div></div>` : ''}
      ${snapshots.length ? `<div class="trophy-history-snapshots"><label for="trophy-history-snapshot">${escapeText(translate(t, 'trophies.history.savedImports', 'Saved imports'))}</label><select id="trophy-history-snapshot">${snapshotOptions}</select></div>${detailMarkup}` : ''}
      <p id="trophy-history-status" role="status">${escapeText(message)}</p></section>`;
  }

  function progressionMarkup(state = {}, t) {
    const catalogs = normalizeProgressionCatalogs(state.catalogs);
    const mode = state.mode === 'timestamp_edit' ? 'timestamp_edit' : 'synthetic_unlock';
    const selected = state.selected instanceof Set ? state.selected : new Set();
    const activeKey = String(state.catalogKey || catalogs.games[0]?.catalogKey || '');
    const game = catalogs.games.find(item => item.catalogKey === activeKey) || catalogs.games[0] || null;
    const eligible = game?.trophies.filter(item => mode === 'timestamp_edit' ? item.earned && item.earnedDateTime : !item.earned) || [];
    const options = catalogs.games.map(item => `<option value="${escapeText(item.catalogKey)}"${item.catalogKey === activeKey ? ' selected' : ''}>${escapeText(item.game.title)}</option>`).join('');
    const rows = eligible.map(item => `<label class="trophy-progression-choice"><input type="checkbox" data-progression-id="${item.id}"${selected.has(item.id) ? ' checked' : ''}><span><strong>${escapeText(item.hidden ? translate(t, 'trophies.active.hidden', 'Hidden trophy') : item.name)}</strong><small>${escapeText(`${item.grade} · #${item.id}${item.earnedDateTime ? ` · ${formatDate(item.earnedDateTime)}` : ''}`)}</small></span></label>`).join('');
    const plan = state.plan;
    const timeline = plan?.items?.length ? `<div class="trophy-progression-preview"><div class="trophy-synthetic-warning"><strong>${escapeText(translate(t, 'trophies.progression.synthetic', 'Synthetic estimate — not original PSN history'))}</strong><span>${escapeText(translate(t, 'trophies.progression.applyBlocked', 'Live PS5 apply remains unavailable until exact timestamp write and rollback are proven.'))}</span></div><ol>${plan.items.map(item => `<li><time datetime="${escapeText(item.proposedEarnedDateTime)}">${escapeText(formatDate(item.proposedEarnedDateTime))}</time><div><strong>${escapeText(item.hidden ? translate(t, 'trophies.active.hidden', 'Hidden trophy') : item.name)}</strong><small>${escapeText(`${item.grade} · ${item.confidence?.level || 'estimated'}${item.originalEarnedDateTime ? ` · ${translate(t, 'trophies.progression.original', 'original')}: ${formatDate(item.originalEarnedDateTime)}` : ''}`)}</small></div></li>`).join('')}</ol><code>${escapeText(plan.confirmationPhrase || '')}</code></div>` : '';
    return `<section class="trophy-progression card" aria-labelledby="trophy-progression-title"><div class="trophy-section-heading"><div><span>${escapeText(translate(t, 'trophies.progression.kicker', 'Local-only planning'))}</span><h2 id="trophy-progression-title">${escapeText(translate(t, 'trophies.progression.title', 'Progression timeline planner'))}</h2></div><strong class="trophy-readonly-badge">${escapeText(translate(t, 'trophies.progression.planningOnly', 'Planning only'))}</strong></div>
      <p>${escapeText(translate(t, 'trophies.progression.help', 'Create a bounded historical estimate without a PSN import. Only trophies from an immutable local definition catalog can be selected.'))}</p>
      ${game ? `<div class="trophy-progression-controls"><label>${escapeText(translate(t, 'trophies.progression.catalog', 'Game catalog'))}<select id="trophy-progression-catalog">${options}</select></label><label>${escapeText(translate(t, 'trophies.progression.mode', 'Mode'))}<select id="trophy-progression-mode"><option value="synthetic_unlock"${mode === 'synthetic_unlock' ? ' selected' : ''}>${escapeText(translate(t, 'trophies.progression.unlockMode', 'Plan locked trophies'))}</option><option value="timestamp_edit"${mode === 'timestamp_edit' ? ' selected' : ''}>${escapeText(translate(t, 'trophies.progression.editMode', 'Edit existing local timestamps'))}</option></select></label><label>${escapeText(translate(t, 'trophies.progression.strategy', 'Strategy'))}<select id="trophy-progression-strategy"><option value="balanced"${state.strategy === 'balanced' ? ' selected' : ''}>${escapeText(translate(t, 'trophies.progression.balanced', 'Balanced'))}</option><option value="story_first"${state.strategy === 'story_first' ? ' selected' : ''}>${escapeText(translate(t, 'trophies.progression.storyFirst', 'Story first'))}</option><option value="completionist"${state.strategy === 'completionist' ? ' selected' : ''}>${escapeText(translate(t, 'trophies.progression.completionist', 'Completionist'))}</option></select></label><label>${escapeText(translate(t, 'trophies.progression.start', 'Historical start'))}<input id="trophy-progression-start" type="datetime-local" value="${escapeText(state.startDateTime || '')}"></label><label>${escapeText(translate(t, 'trophies.progression.end', 'Historical end'))}<input id="trophy-progression-end" type="datetime-local" value="${escapeText(state.endDateTime || '')}"></label><label>${escapeText(translate(t, 'trophies.progression.interval', 'Minimum minutes between trophies'))}<input id="trophy-progression-interval" type="number" min="1" max="10080" value="${Number(state.minimumIntervalMinutes || 30)}"></label></div><div class="trophy-progression-actions"><button id="trophy-progression-select-all" class="btn btn-sm" type="button">${escapeText(translate(t, 'trophies.progression.selectAll', 'Select eligible'))}</button><span>${eligible.length} ${escapeText(translate(t, 'trophies.progression.eligible', 'eligible trophies'))}</span></div><div class="trophy-progression-choices">${rows || `<p class="trophy-empty">${escapeText(mode === 'timestamp_edit' ? translate(t, 'trophies.progression.noOriginals', 'No exact existing local timestamps are available in this catalog.') : translate(t, 'trophies.progression.none', 'No locked trophies are available.'))}</p>`}</div><button id="trophy-progression-create" class="btn" type="button"${selected.size ? '' : ' disabled'}>${escapeText(translate(t, 'trophies.progression.preview', 'Generate timeline preview'))}</button>` : `<p class="trophy-warning">${escapeText(translate(t, 'trophies.progression.noCatalog', 'Import a local trophy definition package first. A PSN history import is not required.'))}</p>`}
      <p id="trophy-progression-status" role="status">${escapeText(state.message || '')}</p>${timeline}</section>`;
  }

  function buildTrophyMarkup(value, { expert = false, t, activeCatalog, installedCatalog, importedCatalog, historyStatus, historyPreview, historySelected, historyMessage, historySnapshots, historyDetail, historyBrowserAuthAvailable = false, progressionState, libraryState, revealHidden = false } = {}) {
    const model = normalizeOverview(value);
    const library = normalizeTrophyLibrary({ activeCatalog, installedCatalog, progressionCatalogs: progressionState?.catalogs });
    return `${trophyLibraryMarkup(library, { ...libraryState, revealHidden }, t)}<details class="trophy-advanced-workspace"><summary><span>${escapeText(translate(t, 'trophies.advanced.kicker', 'Evidence & planning'))}</span><strong>${escapeText(translate(t, 'trophies.advanced.title', 'Advanced trophy tools'))}</strong><small>${escapeText(translate(t, 'trophies.advanced.help', 'Imports, immutable evidence, historical planning and recovery controls'))}</small></summary><div class="trophy-advanced-content"><section class="trophy-evidence card" aria-labelledby="trophy-evidence-title"><div class="trophy-section-heading"><div><span>${escapeText(translate(t, 'trophies.readOnly', 'Read-only evidence'))}</span><h2 id="trophy-evidence-title">${escapeText(translate(t, 'trophies.overview', 'Profile trophy comparison'))}</h2></div><strong class="trophy-readonly-badge">${escapeText(translate(t, 'trophies.noWrite', 'No PSN write capability'))}</strong></div>
      <div class="trophy-snapshot-grid"><article><span>${escapeText(translate(t, 'trophies.source', 'PSN snapshot'))}</span><strong>${escapeText(model.source.accountIdentity)}</strong><small>${escapeText(model.source.provider)} / ${escapeText(formatDate(model.source.fetchedAt))}</small></article>
      <article><span>${escapeText(translate(t, 'trophies.localProfile', 'Local profile'))}</span><strong>${escapeText(model.local.profileIdentity)}</strong><small>${escapeText(translate(t, 'trophies.coverage', 'Coverage'))}: ${escapeText(model.local.coverage)}</small></article>
      <article class="${model.local.differs ? 'has-difference' : ''}"><span>${escapeText(translate(t, 'trophies.comparison', 'Comparison'))}</span><strong>${escapeText(model.local.differs ? translate(t, 'trophies.differs', 'Local profile differs') : translate(t, 'trophies.matches', 'Evidence matches'))}</strong><small>${escapeText(translate(t, 'trophies.differsHelp', 'Differences never trigger an automatic local or PSN action.'))}</small></article></div>
      <h3>${escapeText(translate(t, 'trophies.diff.title', 'Read-only diff'))}</h3>${diffMarkup(model, t)}</section>${historyImportMarkup(historyStatus, historyPreview, historySelected, historyMessage, t, historySnapshots, historyDetail, revealHidden, historyBrowserAuthAvailable)}${progressionMarkup(progressionState, t)}${hiddenDetailsToggleMarkup(revealHidden, t)}${importedCatalogMarkup(importedCatalog, t)}${expert ? expertMarkup(model, t) : ''}</div></details>`;
  }

  function renderTrophyOverview(root, value, options = {}) {
    if (!root) throw new TypeError('A trophy overview root is required.');
    const model = normalizeOverview(value); const expert = options.expert === true;
    root.innerHTML = buildTrophyMarkup(model, { expert, t: options.t, activeCatalog: options.activeCatalog, installedCatalog: options.installedCatalog, importedCatalog: options.importedCatalog, historyStatus: options.historyStatus, historyPreview: options.historyPreview, historySelected: options.historySelected, historyMessage: options.historyMessage, historySnapshots: options.historySnapshots, historyDetail: options.historyDetail, historyBrowserAuthAvailable: options.historyBrowserAuthAvailable, progressionState: options.progressionState, libraryState: options.libraryState, revealHidden: options.revealHidden === true });
    if (!expert || !model.plan) return model;
    const form = root.querySelector('#trophy-reconstruct-form'); const input = root.querySelector('#trophy-confirmation'); const submit = root.querySelector('#trophy-reconstruct-submit'); const status = root.querySelector('#trophy-action-status');
    const update = () => { submit.disabled = !canExecute(model, { expert, confirmation: input.value }); };
    input.addEventListener('input', update);
    form.addEventListener('submit', async event => { event.preventDefault(); update(); if (submit.disabled) return; submit.disabled = true;
      status.textContent = translate(options.t, 'trophies.expert.running', 'Creating a verified backup and reconstructing the frozen local plan...');
      try { if (typeof options.onExecute !== 'function') throw new Error(translate(options.t, 'trophies.expert.liveUnavailable', 'The version-pinned live adapter is unavailable.'));
        const result = await options.onExecute({ planId: model.plan.id, confirmation: input.value }); status.textContent = result?.status === 'completed' ? translate(options.t, 'trophies.expert.completed', 'Local reconstruction and post-scan completed.') : translate(options.t, 'trophies.expert.failed', 'Local reconstruction did not complete. Review recovery status.');
      } catch (error) { status.textContent = error.message; }
    }); update(); return model;
  }

  function ensurePage(root) {
    if (!root.document?.querySelector('link[data-trophy-styles]')) { for (const href of ['styles/trophies.css', 'styles/trophies-library.css', 'styles/trophies-live.css', 'styles/trophies-installed.css', 'styles/trophies-import.css', 'styles/trophies-unlock.css', 'styles/trophies-progression.css']) { const link = root.document?.createElement('link'); if (link) { link.rel = 'stylesheet'; link.href = href; link.dataset.trophyStyles = 'true'; root.document.head.appendChild(link); } } }
    let page = root.document?.getElementById('page-trophies');
    if (!page) { page = root.document?.createElement('div'); if (!page) return; page.id = 'page-trophies'; page.className = 'page'; root.document.getElementById('content')?.appendChild(page); }
    if (page.querySelector('#trophy-overview-root')) return;
    page.innerHTML = `<div class="page-header trophy-page-header"><div><h1 data-i18n="trophies.title">Trophies</h1><p class="page-subtitle" data-i18n="trophies.subtitle">Explore your PS4 games, inspect live progress and review locked trophies.</p></div><button id="trophy-refresh" class="btn btn-sm" type="button" data-i18n="common.refresh">Refresh</button></div><div id="trophy-overview-root" class="trophy-workspace" aria-live="polite"><p class="hint" data-i18n="common.loading">Loading...</p></div>`;
  }
  async function mountBrowser(root) {
    const target = root.document?.getElementById('trophy-overview-root'); if (!target || target.dataset.mounted === 'true') return; target.dataset.mounted = 'true';
    let model = normalizeOverview(); let activeCatalog = normalizeActiveCatalog(); let installedCatalog = normalizeInstalledCatalog(); let importedCatalog = normalizeInstalledCatalog(); let historyStatus = {}; let historyPreview = null; let historySelected = new Set(); let historyMessage = ''; let historySnapshots = []; let historyDetail = null; let revealHidden = false; const now = Date.now();
    const progression = { status: {}, catalogs: {}, catalogKey: '', mode: 'synthetic_unlock', strategy: 'balanced', selected: new Set(), plan: null, message: '', startDateTime: localDateTime(now - 7 * 24 * 60 * 60 * 1000), endDateTime: localDateTime(now), minimumIntervalMinutes: 30 };
    const libraryState = { selectedGameKey: '', statusFilter: 'all', gradeFilter: 'all', query: '', selectedUnlockId: null, unlockMessage: '' };
    let librarySearchTimer = 0;
    const t = (key, fallback) => root.t?.(key, fallback) || fallback;
    const execute = typeof root.pork?.trophyReconstructLocal === 'function' ? payload => root.pork.trophyReconstructLocal(payload) : null;
    const paint = () => {
      renderTrophyOverview(target, model, { expert: root.document.body.classList.contains('chimera-expert-mode'), t, onExecute: execute, activeCatalog, installedCatalog, importedCatalog, historyStatus, historyPreview, historySelected, historyMessage, historySnapshots, historyDetail, historyBrowserAuthAvailable: typeof root.pork?.trophyHistoryBrowserAuthenticate === 'function', progressionState: progression, libraryState, revealHidden });
      target.querySelector('#trophy-reveal-hidden')?.addEventListener('change', event => { revealHidden = event.currentTarget.checked === true; paint(); });
      for (const game of target.querySelectorAll('[data-library-game]')) game.addEventListener('click', () => {
        libraryState.selectedGameKey = game.dataset.libraryGame; libraryState.statusFilter = 'all'; libraryState.gradeFilter = 'all'; libraryState.query = ''; libraryState.selectedUnlockId = null; libraryState.unlockMessage = ''; paint();
      });
      for (const filter of target.querySelectorAll('[data-library-status-filter]')) filter.addEventListener('click', () => { libraryState.statusFilter = filter.dataset.libraryStatusFilter; libraryState.selectedUnlockId = null; paint(); });
      target.querySelector('#trophy-library-grade')?.addEventListener('change', event => { libraryState.gradeFilter = event.currentTarget.value; libraryState.selectedUnlockId = null; paint(); });
      target.querySelector('#trophy-library-search')?.addEventListener('input', event => {
        const query = event.currentTarget.value;
        const selection = event.currentTarget.selectionStart;
        clearTimeout(librarySearchTimer);
        librarySearchTimer = setTimeout(() => {
          libraryState.query = query;
          libraryState.selectedUnlockId = null;
          paint();
          const replacement = target.querySelector('#trophy-library-search');
          replacement?.focus({ preventScroll: true });
          if (Number.isInteger(selection)) replacement?.setSelectionRange(selection, selection);
        }, 120);
      });
      target.querySelector('#trophy-library-reveal-hidden')?.addEventListener('change', event => { revealHidden = event.currentTarget.checked === true; libraryState.selectedUnlockId = null; paint(); });
      for (const unlock of target.querySelectorAll('[data-library-unlock-id]')) unlock.addEventListener('click', () => {
        libraryState.selectedUnlockId = Number(unlock.dataset.libraryUnlockId); libraryState.unlockMessage = ''; paint(); target.querySelector('#trophy-library-unlock-confirmation')?.focus();
      });
      target.querySelector('#trophy-library-unlock-cancel')?.addEventListener('click', () => { libraryState.selectedUnlockId = null; libraryState.unlockMessage = ''; paint(); });
      const libraryUnlockInput = target.querySelector('#trophy-library-unlock-confirmation');
      const libraryUnlockExecute = target.querySelector('#trophy-library-unlock-execute');
      const selectedLibrary = normalizeTrophyLibrary({ activeCatalog, installedCatalog, progressionCatalogs: progression.catalogs });
      const selectedGame = selectedLibrary.games.find(game => game.key === libraryState.selectedGameKey) || selectedLibrary.games.find(game => game.active) || selectedLibrary.games[0];
      const expectedLibraryPhrase = selectedGame && Number.isInteger(libraryState.selectedUnlockId) ? `UNLOCK ${libraryState.selectedUnlockId} ${selectedGame.title}` : '';
      libraryUnlockInput?.addEventListener('input', () => { libraryUnlockExecute.disabled = libraryUnlockInput.value !== expectedLibraryPhrase; });
      if (libraryUnlockExecute && typeof root.pork?.trophyUnlockOne === 'function') libraryUnlockExecute.addEventListener('click', async () => {
        const status = target.querySelector('#trophy-library-unlock-status'); libraryUnlockExecute.disabled = true;
        status.textContent = translate(t, 'trophies.library.unlocking', 'Running the exact single-trophy operation and independent live verification...');
        try {
          await root.pork.trophyUnlockOne({ trophyId: libraryState.selectedUnlockId, confirmation: libraryUnlockInput.value });
          libraryState.unlockMessage = translate(t, 'trophies.unlock.done', 'Trophy unlocked and independently verified.'); libraryState.selectedUnlockId = null; await load();
        } catch (error) { status.textContent = error.message; }
      });
      const button = target.querySelector('#trophy-import-submit');
      if (button && typeof root.pork?.trophyImportDefinition === 'function') button.addEventListener('click', async () => {
        const status = target.querySelector('#trophy-import-status'); button.disabled = true;
        try { const result = await root.pork.trophyImportDefinition(target.querySelector('#trophy-definition-json')?.value || ''); importedCatalog = normalizeInstalledCatalog(result.catalog); paint(); target.querySelector('#trophy-import-status').textContent = translate(t, 'trophies.imported.done', 'Definition imported locally.'); }
        catch (error) { status.textContent = error.message; button.disabled = false; }
      });
      const authenticate = target.querySelector('#trophy-history-authenticate');
      authenticate?.addEventListener('click', async () => {
        authenticate.disabled = true; historyMessage = 'PSN-sessie wordt gekoppeld...';
        try { historyStatus = await root.pork.trophyHistoryAuthenticate({ npsso: target.querySelector('#trophy-history-npsso')?.value || '' }); historyMessage = 'Read-only PSN-sessie is versleuteld gekoppeld.'; }
        catch (error) { historyMessage = error.message; }
        paint();
      });
      const browserAuthenticate = target.querySelector('#trophy-history-browser-auth');
      browserAuthenticate?.addEventListener('click', async () => {
        browserAuthenticate.disabled = true; historyMessage = 'Meld je aan in het tijdelijke Sony-venster...'; paint();
        try { historyStatus = await root.pork.trophyHistoryBrowserAuthenticate(); historyMessage = 'Read-only PSN-sessie gekoppeld; tijdelijke browserdata is gewist.'; }
        catch (error) { historyMessage = error.message; }
        paint();
      });
      target.querySelector('#trophy-history-revoke')?.addEventListener('click', async () => { historyStatus = await root.pork.trophyHistoryRevoke(); historyPreview = null; historySelected = new Set(); historyMessage = 'PSN-koppeling ingetrokken; bestaande snapshots blijven bewaard.'; paint(); });
      const previewButton = target.querySelector('#trophy-history-preview');
      previewButton?.addEventListener('click', async () => {
        previewButton.disabled = true; historyMessage = 'Trophylijst wordt read-only opgehaald...';
        try { historyPreview = await root.pork.trophyHistoryPreview({ onlineId: target.querySelector('#trophy-history-online-id')?.value || '' }); historySelected = new Set(); historyMessage = `${historyPreview.gameCount} games gevonden. Kies je import.`; }
        catch (error) { historyMessage = error.message; }
        paint();
      });
      for (const checkbox of target.querySelectorAll('[data-history-key]')) checkbox.addEventListener('change', () => { checkbox.checked ? historySelected.add(checkbox.dataset.historyKey) : historySelected.delete(checkbox.dataset.historyKey); paint(); });
      target.querySelector('#trophy-history-select-all')?.addEventListener('click', () => { historySelected = new Set((historyPreview?.games || []).map(game => game.key)); paint(); });
      const applyHistory = async mode => {
        historyMessage = 'Historische trophies en originele timestamps worden geïmporteerd...'; paint();
        try { const result = await root.pork.trophyHistoryApply({ previewId: historyPreview.previewId, selection: mode === 'all' ? { mode: 'all' } : { mode: 'selected', keys: [...historySelected] } }); historyPreview = null; historySelected = new Set(); historySnapshots = await root.pork.trophyHistorySnapshots({ limit: 25 }); historyDetail = await root.pork.trophyHistorySnapshot({ id: result.snapshot.id }); historyMessage = `${result.games.length} games als onveranderlijke snapshot geïmporteerd.`; }
        catch (error) { historyMessage = error.message; }
        paint();
      };
      target.querySelector('#trophy-history-import-selected')?.addEventListener('click', () => applyHistory('selected'));
      target.querySelector('#trophy-history-import-all')?.addEventListener('click', () => applyHistory('all'));
      target.querySelector('#trophy-history-snapshot')?.addEventListener('change', async event => { try { historyDetail = await root.pork.trophyHistorySnapshot({ id: event.currentTarget.value }); historyMessage = ''; } catch (error) { historyMessage = error.message; } paint(); });
      target.querySelector('#trophy-progression-catalog')?.addEventListener('change', event => { progression.catalogKey = event.currentTarget.value; progression.selected = new Set(); progression.plan = null; progression.message = ''; paint(); });
      target.querySelector('#trophy-progression-mode')?.addEventListener('change', event => { progression.mode = event.currentTarget.value; progression.selected = new Set(); progression.plan = null; progression.message = ''; paint(); });
      target.querySelector('#trophy-progression-strategy')?.addEventListener('change', event => { progression.strategy = event.currentTarget.value; progression.plan = null; paint(); });
      target.querySelector('#trophy-progression-start')?.addEventListener('change', event => { progression.startDateTime = event.currentTarget.value; progression.plan = null; });
      target.querySelector('#trophy-progression-end')?.addEventListener('change', event => { progression.endDateTime = event.currentTarget.value; progression.plan = null; });
      target.querySelector('#trophy-progression-interval')?.addEventListener('change', event => { progression.minimumIntervalMinutes = Number(event.currentTarget.value || 30); progression.plan = null; });
      for (const checkbox of target.querySelectorAll('[data-progression-id]')) checkbox.addEventListener('change', () => { const id = Number(checkbox.dataset.progressionId); checkbox.checked ? progression.selected.add(id) : progression.selected.delete(id); progression.plan = null; paint(); });
      target.querySelector('#trophy-progression-select-all')?.addEventListener('click', () => { progression.selected = new Set([...target.querySelectorAll('[data-progression-id]')].map(item => Number(item.dataset.progressionId))); progression.plan = null; paint(); });
      target.querySelector('#trophy-progression-create')?.addEventListener('click', async event => {
        event.currentTarget.disabled = true; progression.message = translate(t, 'trophies.progression.generating', 'Generating a deterministic bounded timeline...'); progression.plan = null;
        try {
          progression.plan = await root.pork.trophyProgressionCreate({ catalogKey: progression.catalogKey || progression.catalogs.games?.[0]?.catalogKey,
            mode: progression.mode, strategy: progression.strategy, trophyIds: [...progression.selected],
            startDateTime: new Date(progression.startDateTime).toISOString(), endDateTime: new Date(progression.endDateTime).toISOString(),
            minimumIntervalMinutes: progression.minimumIntervalMinutes });
          progression.message = translate(t, 'trophies.progression.generated', 'Timeline preview stored immutably. No console action was executed.');
        } catch (error) { progression.message = error.message; }
        paint();
      });
    };
    const load = async () => {
      if (typeof root.pork?.trophyOverview === 'function') model = normalizeOverview(await root.pork.trophyOverview());
      if (typeof root.pork?.trophyActiveCatalog === 'function') {
        try { activeCatalog = normalizeActiveCatalog(await root.pork.trophyActiveCatalog()); }
        catch (error) { activeCatalog = normalizeActiveCatalog({ reason: error.message }); }
      }
      if (typeof root.pork?.trophyInstalledCatalog === 'function') {
        try { installedCatalog = normalizeInstalledCatalog(await root.pork.trophyInstalledCatalog()); }
        catch (error) { installedCatalog = normalizeInstalledCatalog({ reason: error.message }); }
      }
      if (typeof root.pork?.trophyImportedCatalog === 'function') {
        try { importedCatalog = normalizeInstalledCatalog(await root.pork.trophyImportedCatalog()); }
        catch (error) { importedCatalog = normalizeInstalledCatalog({ reason: error.message }); }
      }
      if (typeof root.pork?.trophyHistoryImportStatus === 'function') {
        try { historyStatus = await root.pork.trophyHistoryImportStatus(); }
        catch (error) { historyMessage = error.message; }
      }
      if (typeof root.pork?.trophyHistorySnapshots === 'function') {
        try { historySnapshots = await root.pork.trophyHistorySnapshots({ limit: 25 }); if (historySnapshots.length) historyDetail = await root.pork.trophyHistorySnapshot({ id: historySnapshots[0].id }); }
        catch (error) { historyMessage = error.message; }
      }
      if (typeof root.pork?.trophyProgressionStatus === 'function') {
        try { progression.status = await root.pork.trophyProgressionStatus(); progression.catalogs = normalizeProgressionCatalogs(await root.pork.trophyProgressionCatalogs()); progression.catalogKey ||= progression.catalogs.games?.[0]?.catalogKey || ''; }
        catch (error) { progression.message = error.message; }
      }
      paint();
    };
    root.document.getElementById('trophy-refresh')?.addEventListener('click', load);
    root.document.getElementById('chimera-route-refresh')?.addEventListener('click', () => {
      if (root.document.getElementById('page-trophies')?.classList.contains('active')) load();
    });
    root.addEventListener('chimera:expert-mode-changed', paint);
    root.addEventListener('chimera:language-changed', paint);
    await load();
  }

  return Object.freeze({ DIFF_STATES, normalizeOverview, normalizeActiveCatalog, normalizeInstalledCatalog, normalizeProgressionCatalogs,
    normalizeTrophyLibrary, trophyLibraryMarkup, hiddenDetailsToggleMarkup, activeCatalogMarkup, installedCatalogMarkup, importedCatalogMarkup, historyImportMarkup, progressionMarkup, canExecute, buildTrophyMarkup, renderTrophyOverview, ensurePage, mountBrowser });
});
