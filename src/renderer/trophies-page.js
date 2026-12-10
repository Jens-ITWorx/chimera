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
  // Owner decision 2026-11-15: a confirmation is a plain yes/no, never a typed phrase.
  const confirmYes = async (t, key, fallback) => typeof globalThis.showConfirm !== 'function' || await globalThis.showConfirm(translate(t, key, fallback));
  async function runPs5ExactOne(pork, input, t) {
    const failure = () => new Error(translate(t, 'trophies.library.ps5DryRunMismatch', 'The dry-run did not verify this exact trophy selection. Nothing was changed.'));
    if (typeof pork?.trophyPs5UnlockOne !== 'function' || !input.consoleProfileContext) throw failure();
    const selection = { titleId: input.titleId, trophyId: input.trophyId, confirmation: input.confirmation, consoleProfileContext: input.consoleProfileContext, ...(input.closed ? { closed: true } : {}) };
    const plan = await pork.trophyPs5UnlockOne({ ...selection, dryRun: true });
    if (plan?.status !== 'dry-run' || plan.titleId !== selection.titleId || plan.trophyId !== selection.trophyId
      || typeof plan.reviewToken !== 'string' || !/^[a-f0-9]{48}$/.test(plan.reviewToken) || !Number.isFinite(plan.expiresAt) || plan.expiresAt <= Date.now()
      || plan.requiredConfirmation !== selection.confirmation || JSON.stringify(plan.consoleProfileContext) !== JSON.stringify(selection.consoleProfileContext))
      throw failure();
    return pork.trophyPs5UnlockOne({...selection,reviewToken:plan.reviewToken});
  }
  async function runPs5HistoryCopy(pork, selection, reviewed, t) {
    const failure = () => Object.assign(new Error(translate(t, 'trophies.library.ps5DryRunMismatch', 'The dry-run did not verify this exact trophy selection. Nothing was changed.')), { code: 'PS5_TROPHY_HISTORY_REVIEW_CHANGED' });
    const context = JSON.stringify(selection.consoleProfileContext);
    if (typeof pork?.trophyPs5CopyHistory !== 'function' || !selection.consoleProfileContext
      || context !== JSON.stringify(reviewed.consoleProfileContext) || !reviewed.snapshotId) throw failure();
    const source = { ...selection, snapshotId: reviewed.snapshotId };
    const plan = await pork.trophyPs5CopyHistory({ ...source, dryRun: true });
    const trophies = items => items?.map(item => [item.trophyId, item.earnedDateTime]);
    if (plan?.status !== 'dry-run' || plan.titleId !== selection.titleId || plan.requiredConfirmation !== reviewed.phrase
      || plan.snapshotId !== reviewed.snapshotId || plan.count !== reviewed.count
      || JSON.stringify(trophies(plan.trophies)) !== JSON.stringify(trophies(reviewed.trophies))
      || context !== JSON.stringify(plan.consoleProfileContext)
      || !/^[a-f0-9]{48}$/.test(String(plan.reviewToken)) || !Number.isFinite(plan.expiresAt) || plan.expiresAt <= Date.now()) throw failure();
    return pork.trophyPs5CopyHistory({ ...source, confirmation: reviewed.phrase, reviewToken: plan.reviewToken });
  }
  const formatDate = value => value ? (globalThis.chimeraDateTime ? globalThis.chimeraDateTime(value) : String(value)) : '-';
  const trophyLibraryApi = typeof module === 'object' && module.exports
    ? require('./trophy-library')
    : globalThis.ChimeraTrophyLibrary;
  const trophyAdvancedApi = typeof module === 'object' && module.exports
    ? require('./trophy-advanced')
    : globalThis.ChimeraTrophyAdvanced;
  if (!trophyLibraryApi || !trophyAdvancedApi) throw new Error('Chimera trophy renderer dependencies are unavailable.');
  const {
    normalizeActiveCatalog,
    normalizeInstalledCatalog,
    normalizeInstalledTitles,
    normalizePs5NativeCatalog,
    normalizeHistorySnapshot,
    normalizeTrophyLibrary,
    trophyLibraryMarkup,
  } = trophyLibraryApi;
  const {
    normalizeProgressionCatalogs,
    normalizeOverview,
    canExecute,
    diffMarkup,
    expertMarkup,
    hiddenDetailsToggleMarkup,
    activeCatalogMarkup,
    installedCatalogMarkup,
    importedCatalogMarkup,
    historyImportMarkup,
    progressionMarkup,
    communityTrophyCapabilityMarkup,
    nativeCatalogMarkup,
  } = trophyAdvancedApi;

  function workspaceLibrary(library, titleId) {
    if (!titleId) return library;
    const games = library.games.filter(game => game.titleId === titleId);
    return { ...library, games, defaultGameKey: games[0]?.key, activeGameKey: games.find(game => game.active)?.key };
  }

  function buildTrophyMarkup(value, { expert = false, focus = 'library', t, nativeCatalogs, nativeDetail, installedTitles, activeCatalog, installedCatalog, ps5Catalogs, ps5Unavailable, ps4Presence, importedCatalog, historyStatus, historyPreview, historySelected, historyMessage, historySnapshots, historyDetail, historyLibrary, historyBrowserAuthAvailable = false, historyForm, libraryState, unlockCapabilities, communityReferences, revealHidden = false } = {}) {
    const model = normalizeOverview(value);
    const library = workspaceLibrary(normalizeTrophyLibrary({ installedTitles, activeCatalog, installedCatalog, ps5Catalogs, ps5Unavailable, ps4Presence, historySnapshot: historyLibrary || historyDetail, unlockCapabilities }), libraryState?.workspaceTitleId);
    const history = historyImportMarkup(historyStatus, historyPreview, historySelected, historyMessage, t, historySnapshots, historyDetail, revealHidden, historyBrowserAuthAvailable, { ...historyForm, restoreSnapshotId: libraryState?.restoreSnapshotId });
    if (focus === 'history') return history;
    return `${trophyLibraryMarkup(library, { ...libraryState, revealHidden }, t)}${nativeCatalogMarkup(nativeCatalogs, t, revealHidden, nativeDetail)}<details class="trophy-advanced-workspace"><summary><span>${escapeText(translate(t, 'trophies.advanced.kicker', 'Evidence'))}</span><strong>${escapeText(translate(t, 'trophies.advanced.title', 'Advanced trophy tools'))}</strong><small>${escapeText(translate(t, 'trophies.advanced.help', 'Import history, view evidence and access recovery tools'))}</small></summary><div class="trophy-advanced-content">${communityTrophyCapabilityMarkup(communityReferences, t)}${model.source.fetchedAt ? `<section class="trophy-evidence card" aria-labelledby="trophy-evidence-title"><div class="trophy-section-heading"><div><span>${escapeText(translate(t, 'trophies.readOnly', 'Read-only evidence'))}</span><h2 id="trophy-evidence-title">${escapeText(translate(t, 'trophies.overview', 'Profile trophy comparison'))}</h2></div><strong class="trophy-readonly-badge">${escapeText(translate(t, 'trophies.noWrite', 'No PSN write capability'))}</strong></div>
      <div class="trophy-snapshot-grid"><article><span>${escapeText(translate(t, 'trophies.source', 'PSN snapshot'))}</span><strong>${escapeText(model.source.accountIdentity)}</strong><small>${escapeText(model.source.provider)} / ${escapeText(formatDate(model.source.fetchedAt))}</small></article>
      <article><span>${escapeText(translate(t, 'trophies.localProfile', 'Local profile'))}</span><strong>${escapeText(model.local.profileIdentity)}</strong><small>${escapeText(translate(t, 'trophies.coverage', 'Coverage'))}: ${escapeText(model.local.coverage)}</small></article>
      <article class="${model.local.differs ? 'has-difference' : ''}"><span>${escapeText(translate(t, 'trophies.comparison', 'Comparison'))}</span><strong>${escapeText(model.local.differs ? translate(t, 'trophies.differs', 'Local profile differs') : (model.source.fetchedAt && model.local.profileIdentity !== 'not selected' ? translate(t, 'trophies.matches', 'Evidence matches') : translate(t, 'trophies.nothingToCompare', 'Nothing to compare yet')))}</strong><small>${escapeText(translate(t, 'trophies.differsHelp', 'Differences never trigger an automatic local or PSN action.'))}</small></article></div>
      <h3>${escapeText(translate(t, 'trophies.diff.title', 'Read-only diff'))}</h3>${diffMarkup(model, t)}</section>` : ''}${history}${hiddenDetailsToggleMarkup(revealHidden, t)}${importedCatalogMarkup(importedCatalog, t)}${expert && model.source.fetchedAt ? expertMarkup(model, t) : ''}</div></details>`;
  }

  function renderTrophyOverview(root, value, options = {}) {
    if (!root) throw new TypeError('A trophy overview root is required.');
    const model = normalizeOverview(value); const expert = options.expert === true;
    // Re-rendering replaces the markup; keep open disclosures and keyboard focus where they were.
    const disclosureKey = node => node.id || node.dataset?.nativeCatalog || `${node.className}:${node.querySelector('summary')?.textContent}`;
    const disclosures = new Map([...(root.querySelectorAll?.('details') || [])].map(node => [disclosureKey(node), node.open]));
    const focused = root.ownerDocument?.activeElement;
    const summaryKey = focused?.tagName === 'SUMMARY' ? disclosureKey(focused.parentElement) : null;
    const focusKey = focused && root.contains?.(focused) ? focused.id || null : null;
    const focusData = focused && root.contains?.(focused) ? [...(focused.attributes || [])].find(attr => /^data-(history-key|library-status-filter|library-game)$/.test(attr.name)) : null;
    const focus = root.closest?.('#page-trophies')?.dataset?.trophyFocus;
    root.innerHTML = buildTrophyMarkup(model, { expert, focus, t: options.t, nativeCatalogs: options.nativeCatalogs, nativeDetail: options.nativeDetail, installedTitles: options.installedTitles, activeCatalog: options.activeCatalog, installedCatalog: options.installedCatalog, ps5Catalogs: options.ps5Catalogs, ps5Unavailable: options.ps5Unavailable, ps4Presence: options.ps4Presence, importedCatalog: options.importedCatalog, historyStatus: options.historyStatus, historyPreview: options.historyPreview, historySelected: options.historySelected, historyMessage: options.historyMessage, historySnapshots: options.historySnapshots, historyDetail: options.historyDetail, historyLibrary: options.historyLibrary, historyBrowserAuthAvailable: options.historyBrowserAuthAvailable, historyForm: options.historyForm, libraryState: options.libraryState, unlockCapabilities: options.unlockCapabilities, communityReferences: options.communityReferences, revealHidden: options.revealHidden === true });
    [...(root.querySelectorAll?.('details') || [])].forEach(node => { if (disclosures.has(disclosureKey(node))) node.open = disclosures.get(disclosureKey(node)); });
    const replacement = focusKey ? root.querySelector(`[id="${focusKey.replace(/[^a-zA-Z0-9_-]/g, '')}"]`) : focusData ? [...root.querySelectorAll(`[${focusData.name}]`)].find(node => node.getAttribute(focusData.name) === focusData.value) : null;
    const summary = summaryKey ? [...root.querySelectorAll('details')].find(node => disclosureKey(node) === summaryKey)?.querySelector('summary') : null;
    (replacement || summary)?.focus?.({ preventScroll: true });
    if (focus === 'history' || !expert || !model.plan) return model;
    const form = root.querySelector('#trophy-reconstruct-form'); const submit = root.querySelector('#trophy-reconstruct-submit'); const status = root.querySelector('#trophy-action-status');
    const update = () => { submit.disabled = !canExecute(model, { expert }); };
    form.addEventListener('submit', async event => { event.preventDefault(); update(); if (submit.disabled) return;
      // A plain yes/no; the plan's own phrase goes to the server, which still checks it.
      if (!await confirmYes(options.t, 'trophies.expert.confirm', 'Reconstruct these trophies locally on the PS5? A verified backup is made first.')) return;
      submit.disabled = true;
      status.textContent = translate(options.t, 'trophies.expert.running', 'Creating a verified backup and reconstructing the frozen local plan...');
      try { if (typeof options.onExecute !== 'function') throw new Error(translate(options.t, 'trophies.expert.liveUnavailable', 'The version-pinned live adapter is unavailable.'));
        const result = await options.onExecute({ planId: model.plan.id, confirmation: model.plan.confirmationPhrase }); status.textContent = result?.status === 'completed' ? translate(options.t, 'trophies.expert.completed', 'Local reconstruction and post-scan completed.') : translate(options.t, 'trophies.expert.failed', 'Local reconstruction did not complete. Review recovery status.');
      } catch (error) { status.textContent = plainTransportError(error.message); }
    }); update(); return model;
  }

  function ensurePage(root) {
    if (!root.document?.querySelector('link[data-trophy-styles]')) { for (const href of ['styles/trophies.css', 'styles/trophies-library.css', 'styles/trophies-live.css', 'styles/trophies-installed.css', 'styles/trophies-import.css', 'styles/trophies-unlock.css']) { const link = root.document?.createElement('link'); if (link) { link.rel = 'stylesheet'; link.href = href; link.dataset.trophyStyles = 'true'; root.document.head.appendChild(link); } } }
    let page = root.document?.getElementById('page-trophies');
    if (!page) { page = root.document?.createElement('div'); if (!page) return; page.id = 'page-trophies'; page.className = 'page'; root.document.getElementById('content')?.appendChild(page); }
    if (page.querySelector('#trophy-overview-root')) return;
    page.innerHTML = `<div class="page-header trophy-page-header"><div><h1 data-i18n="trophies.title">Trophies</h1><p class="page-subtitle" data-i18n="trophies.subtitle">Browse installed PS4 and PS5 games, see each trophy's known status with clear evidence per source, and unlock verified locked trophies once a live adapter is ready.</p></div><button id="trophy-refresh" class="btn btn-sm" type="button" data-i18n="common.refresh">Refresh</button></div><div id="trophy-overview-root" class="trophy-workspace" aria-live="polite"><p class="hint" data-i18n="common.loading">Loading...</p></div><section id="ps5-trophy-qualification" class="card trophy-qualification" aria-labelledby="ps5-trophy-qualification-title" hidden></section>`;
  }
  async function mountBrowser(root) {
    const target = root.document?.getElementById('trophy-overview-root'); if (!target || target.dataset.mounted === 'true') return; target.dataset.mounted = 'true';
    let model = normalizeOverview(); let installedTitles = normalizeInstalledTitles(); let activeCatalog = normalizeActiveCatalog(); let installedCatalog = normalizeInstalledCatalog(); let importedCatalog = normalizeInstalledCatalog(); let unlockCapabilities = { active: { available: false }, inactive: { available: false }, ps5: {} }; let historyStatus = {}; let historyPreview = null; let historySelected = new Set(); let historyMessage = ''; let historySnapshots = []; let historyDetail = null; let historyLibrary = null; let communityReferences = null; let revealHidden = false;
    const historyForm = { onlineId: '', busy: false };
    const libraryState = { selectedGameKey: '', statusFilter: 'all', gradeFilter: 'all', query: '', selectedUnlockId: null,
      unlockMessage: '', gameScrollTop: 0, gameScrollLeft: 0, copyPlan: null, copyOpen: false, placePlan: null, placeOpen: false };
    // PS5 games that are in the library as a folder and not installed on the console.
    let setCandidates = { items: [], consoleProfileContext: null };
    let placePlanKey = '';
    let copyPlanKey = '';
    let copyPlanRequest = 0;
    const ps5Catalogs = new Map();
    const ps5CatalogRequests = new Map();
    let profileRevision = 0;
    const ps5CatalogErrors = new Map();
    const ps5Unavailable = ps5CatalogErrors;
    let ps4Presence = { available: false, items: [] };
    let ps5CatalogStatus = { available: false };
    let ps5UnlockStatus = { available: false, exactOne: true };
    let ps5UnlockRequest = 0;
    let nativeCatalogs = { items: [] }; let nativeDetail = null; let nativeFetching = ''; let nativeImportBusy = false; let nativeMessage = '';
    let loading = false; let loadError = ''; let loadInFlight = null;
    let librarySearchTimer = 0;
    let settleTimer = null;
    let foregroundTimer = null;
    const t = (key, fallback) => root.t?.(key, fallback) || fallback;
    const execute = typeof root.pork?.trophyReconstructLocal === 'function' ? payload => root.pork.trophyReconstructLocal(payload) : null;
    const shownTitles = () => {
      if (installedTitles.available !== true || !setCandidates.items.length) return installedTitles;
      const have = new Set(installedTitles.items.map(item => item.titleId));
      return { ...installedTitles, items: [...installedTitles.items, ...setCandidates.items.filter(item => !have.has(item.titleId)).map(item => ({ platform: 'PS5', titleId: item.titleId, title: item.title, coverUrl: item.coverUrl, installCount: 0, libraryOnly: true }))] };
    };
    const currentLibrary = () => workspaceLibrary(normalizeTrophyLibrary({
      installedTitles: shownTitles(), activeCatalog, installedCatalog, ps5Catalogs, ps5Unavailable, ps4Presence,
      historySnapshot: historyLibrary || historyDetail, unlockCapabilities,
    }), libraryState.workspaceTitleId);
    // A title without a trophy binding simply has no trophies; other read failures get a readable line.
    const ps5CatalogMessage = id => {
      const error = String(ps5CatalogErrors.get(id) || '');
      if (!error || /BINDING_UNRESOLVED|CONFIGURATION_MISSING/.test(error)) return '';
      // No PS5 set up and a PS5 that does not answer are different answers (CH-1902).
      if (/host|configure|configureer|not set|niet ingesteld/i.test(error)) return translate(t, 'consolePrerequisite.notConfigured', 'No PS5 is set up yet.');
      if (/UNAVAILABLE|NOT_CONNECTED|not connected|niet verbonden|offline|ECONNREFUSED|ETIMEDOUT/i.test(error)) return translate(t, 'trophies.library.ps5Offline', 'Your PS5 does not answer. Turn it on and connect it to read these trophies.');
      // Seen on a game that crashes at launch: the PS5 only creates a game's trophy data once it has started.
      if (/TROPHY2_INSTALLED_FAILED/.test(error)) return translate(t, 'trophies.library.neverStarted', 'The PS5 has no trophy data for this game yet. It creates that the first time the game starts.');
      const code = (error.match(/[A-Z0-9]+(?:_[A-Z0-9]+)+/) || [])[0];
      return `${translate(t, 'trophies.library.readFailed', 'Could not read trophies from the console.')}${code ? ` (${code})` : ''}`;
    };
    const loadPs5Catalog = async (titleId, { force = false } = {}) => {
      const revision = profileRevision;
      const id = String(titleId || '').toUpperCase();
      if (!/^PPS[AB]\d{5}$/.test(id) || typeof root.pork?.trophyPs5Catalog !== 'function') return null;
      if (!force && ps5Catalogs.has(id)) return ps5Catalogs.get(id);
      const request = (ps5CatalogRequests.get(id) || 0) + 1;
      ps5CatalogRequests.set(id, request);
      // A list the server kept from an earlier read stays in view while it is refreshed, and stays
      // if the PS5 cannot be read right now.
      const keptCopy = ps5Catalogs.get(id)?.keptAt ? ps5Catalogs.get(id) : null;
      if (force && !keptCopy) ps5Catalogs.delete(id);
      ps5CatalogErrors.delete(id);
      try {
        const catalog = normalizePs5NativeCatalog(await root.pork.trophyPs5Catalog({ titleId: id }));
        if (revision !== profileRevision || request !== ps5CatalogRequests.get(id)) return null;
        if (!catalog.available) throw new Error(catalog.reason || 'Native Trophy2 catalog is unavailable.');
        ps5Catalogs.set(id, catalog);
        return catalog;
      } catch (error) {
        if (revision !== profileRevision || request !== ps5CatalogRequests.get(id)) return null;
        if (keptCopy) { ps5Catalogs.set(id, keptCopy); return keptCopy; }
        ps5Catalogs.delete(id);
        ps5CatalogErrors.set(id, `${error.code || ''} ${error.message}`.trim());
        return null;
      }
    };
    // Read every installed PS5 title, one at a time, so the list shows names, progress and which games
    // have no trophies. No game has to be running for this. A kept copy is refreshed; a title read in
    // this visit, or one that just failed, is left alone until the next load. Nothing is asked of a PS5
    // that is not connected.
    let prefetching = false;
    const prefetchPs5Catalogs = async () => {
      if (prefetching || ps5CatalogStatus.available !== true || globalThis.chimeraConsoleConnected === false) return;
      prefetching = true;
      try {
        for (const game of currentLibrary().games) {
          if (game.platform !== 'PS5' || !game.titleId || ps5CatalogErrors.has(game.titleId)) continue;
          const have = ps5Catalogs.get(game.titleId);
          if (have && !have.keptAt) continue;
          await loadPs5Catalog(game.titleId, { force: Boolean(have) });
          paint();
        }
      } finally { prefetching = false; }
    };
    // Reading every PS4 game's trophy binding takes seconds over FTP, so it follows the first paint.
    let ps4Reading = false;
    const loadPs4Presence = async () => {
      if (ps4Reading || typeof root.pork?.trophyPs4Presence !== 'function') return;
      ps4Reading = true;
      try { ps4Presence = (await root.pork.trophyPs4Presence()) || { available: false, items: [] }; paint(); }
      catch (error) { root.console?.warn?.('[Trophies] PS4 trophy presence unavailable:', error?.message || error); }
      finally { ps4Reading = false; }
    };
    const copySettled = new Set();
    let restoreSnapshotId = '';
    const historyMark = () => `${restoreSnapshotId}:${historyLibrary?.titles?.length || 0}:${historyLibrary?.titles?.[0]?.snapshotId || ''}`;
    const ensureCopyPlan = (game, openReview) => {
      // Only for a closed PS5 game, and only when the history holds PS5 games at all.
      const source = restoreSnapshotId ? historyDetail?.id === restoreSnapshotId && historyDetail : historyLibrary;
      const wanted = game?.unlockMode === 'native-closed' && (source?.titles || []).some(title => title.platform === 'PS5') && !copySettled.has(`${game.titleId}:${historyMark()}`);
      const key = wanted ? `${profileRevision}:${game.titleId}:${game.counts?.earned}:${historyMark()}` : '';
      if (key === copyPlanKey && !openReview) return;
      const request = ++copyPlanRequest;
      copyPlanKey = key; libraryState.copyPlan = null; libraryState.copyOpen = false;
      const context = ps5Catalogs.get(game?.titleId)?.consoleProfileContext;
      if (!key || !context || typeof root.pork?.trophyPs5CopyHistory !== 'function') return;
      root.pork.trophyPs5CopyHistory({ titleId: game.titleId, dryRun: true, includeBlocked: true, consoleProfileContext: context, ...(restoreSnapshotId ? { snapshotId: restoreSnapshotId } : {}) }).then(plan => {
        if (request !== copyPlanRequest || key !== copyPlanKey || !((plan?.status === 'dry-run' && plan.count > 0) || (plan?.status === 'blocked' && plan.heldBack?.length))) return;
        libraryState.copyPlan = { titleId: game.titleId, count: plan.count, trophies: plan.trophies || [], heldBack: plan.heldBack || [],
          phrase: plan.requiredConfirmation, snapshotId: plan.snapshotId, consoleProfileContext: context };
        libraryState.copyOpen = openReview && plan.count > 0 && !Number.isInteger(libraryState.selectedUnlockId);
        paint();
        if (libraryState.copyOpen) target.querySelector('#trophy-library-unlock-execute')?.focus();
      }).catch(error => {
        // "Nothing to copy" and "not this game" are answers; anything else may pass, so ask again later.
        if (request === copyPlanRequest && key === copyPlanKey && !/^PS5_TROPHY_(HISTORY_|CLOSED_UNLOCK_UNSUPPORTED)/.test(String(error?.code || ''))) copyPlanKey = '';
      });
    };
    // Asks the server, without writing, whether the trophy list of a library-only game can be placed.
    const ensurePlacePlan = game => {
      const wanted = game?.libraryOnly === true && game.coverage !== 'native-local' && globalThis.chimeraConsoleConnected !== false;
      const key = wanted ? game.titleId : '';
      if (key === placePlanKey) return;
      placePlanKey = key; libraryState.placePlan = null; libraryState.placeOpen = false;
      if (!key || !setCandidates.consoleProfileContext || typeof root.pork?.trophyPs5SetPlace !== 'function') return;
      root.pork.trophyPs5SetPlace({ titleId: game.titleId, dryRun: true, consoleProfileContext: setCandidates.consoleProfileContext }).then(plan => {
        if (key !== placePlanKey || plan?.status !== 'dry-run') return;
        libraryState.placePlan = { titleId: game.titleId, trophyCount: plan.trophyCount, phrase: plan.requiredConfirmation };
        paint();
      }).catch(error => {
        if (key !== placePlanKey) return;
        // The set is there after all: read it like any other game.
        if (error?.code === 'PS5_TROPHY_SET_PRESENT') { void loadPs5Catalog(game.titleId, { force: true }).then(paint); return; }
        libraryState.placePlan = { titleId: game.titleId, blocked: plainTransportError(error?.message || '') };
        paint();
        // The server is reading the game's archive; ask again while this game stays selected.
        if (error?.code === 'PS5_TROPHY_SET_SOURCE_READING') setTimeout(() => { if (placePlanKey === key && !libraryState.placePlan?.phrase) { placePlanKey = ''; paint(); } }, 20000);
      });
    };
    const paint = (reviewPlacedTitleId = '') => {
      const previousGameGrid = target.querySelector('.trophy-library-grid');
      if (previousGameGrid) {
        libraryState.gameScrollTop = previousGameGrid.scrollTop;
        libraryState.gameScrollLeft = previousGameGrid.scrollLeft;
      }
      // The trophy list scrolls in its own frame: keep its place while the same list is shown.
      const listKey = [libraryState.selectedGameKey, libraryState.statusFilter, libraryState.gradeFilter, libraryState.query].join('|');
      const listTop = listKey === libraryState.listKey ? target.querySelector('.trophy-library-list')?.scrollTop || 0 : 0;
      libraryState.listKey = listKey;
      libraryState.loading = loading;
      renderTrophyOverview(target, model, { expert: root.document.body.classList.contains('chimera-expert-mode'), t, onExecute: execute, nativeCatalogs, nativeDetail, installedTitles: shownTitles(), activeCatalog, installedCatalog, ps5Catalogs, ps5Unavailable, ps4Presence, importedCatalog, historyStatus, historyPreview, historySelected, historyMessage, historySnapshots, historyDetail, historyLibrary, historyForm, historyBrowserAuthAvailable: typeof root.pork?.trophyHistoryBrowserAuthenticate === 'function', libraryState, unlockCapabilities, communityReferences, revealHidden });
      const gameGrid = target.querySelector('.trophy-library-grid');
      if (gameGrid) {
        gameGrid.scrollTop = libraryState.gameScrollTop;
        gameGrid.scrollLeft = libraryState.gameScrollLeft;
      }
      const trophyList = target.querySelector('.trophy-library-list');
      if (trophyList) trophyList.scrollTop = listTop;
      target.setAttribute('aria-busy', String(loading));
      if (libraryState.workspaceTitleId && root.document.getElementById('page-trophies')?.dataset.trophyFocus !== 'history') {
        const context = root.document.createElement('p');
        context.className = 'hint';
        context.textContent = `${t('library.workspace.titleContext')}: ${libraryState.workspaceTitleId}`;
        target.prepend(context);
      }
      // The hardware qualification is an expert tool and exists only in the server app.
      const qualificationHost = root.document.getElementById('ps5-trophy-qualification');
      if (qualificationHost) qualificationHost.hidden = (!root.document.body.classList.contains('chimera-expert-mode') && !root.ChimeraRecoveryOperation) || typeof root.pork?.trophyPs5QualificationStatus !== 'function';
      if (loadError) {
        const message = root.document.createElement('div'); message.className = 'trophy-message'; message.setAttribute('role', 'alert');
        message.textContent = `${t('trophies.load.failed', 'Some trophy data could not be refreshed. Previously loaded evidence is retained.')} ${loadError}`;
        const retry = root.document.createElement('button'); retry.type = 'button'; retry.className = 'btn btn-sm'; retry.textContent = t('common.retry', 'Retry'); retry.addEventListener('click', () => load());
        message.append(retry); target.prepend(message);
      }
      for (const panel of target.querySelectorAll('[data-native-catalog]')) panel.addEventListener('toggle', async () => {
        const id = panel.dataset.nativeCatalog;
        if (!panel.open || nativeDetail?.id === id || nativeFetching === id) return;
        for (const other of target.querySelectorAll('[data-native-catalog]')) if (other !== panel) other.open = false;
        nativeFetching = id;
        try { const detail = await root.pork.trophyNativeCatalogGet({ id }); if (nativeFetching === id) nativeDetail = detail; }
        catch (error) { nativeMessage = String(error.message || error); target.querySelector('#native-trophy-message').textContent = nativeMessage; }
        finally { if (nativeFetching === id) { nativeFetching = ''; if (nativeDetail?.id === id) paint(); } }
      });
      target.querySelector('#native-trophy-more')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
        actionTarget.disabled = true;
        try {
          const next = await root.pork.trophyNativeCatalogList({ limit: 25, offset: nativeCatalogs.items.length });
          nativeCatalogs = { ...next, items: [...nativeCatalogs.items, ...next.items] }; paint();
        } catch (error) { actionTarget.disabled = false; target.querySelector('#native-trophy-message').textContent = String(plainTransportError(error.message) || error); }
      });
      const nativeButton = target.querySelector('#native-trophy-import');
      if (nativeButton) {
        nativeButton.disabled = nativeImportBusy || typeof root.pork?.trophyNativeCatalogList !== 'function';
        target.querySelector('#native-trophy-message').textContent = nativeMessage;
        nativeButton.addEventListener('click', async () => {
          if (nativeImportBusy) return;
          const runImport = async file => {
            nativeImportBusy = true; nativeMessage = t('common.loading', 'Loading...'); paint();
            let upload;
            try {
              if (root.pork.trophyNativeCatalogSelectImport) await root.pork.trophyNativeCatalogSelectImport();
              else {
                if (!file || file.size < 1 || file.size > 128 * 1024 * 1024) throw new Error(t('trophies.native.size', 'Select a UCP file up to 128 MiB.'));
                upload = await root.pork.importUploadCreate([{ relativePath: 'TROPHY.UCP', size: file.size }]);
                for (let offset = 0; offset < file.size; offset += 1024 * 1024) {
                  const chunk = file.slice(offset, offset + 1024 * 1024);
                  const digest = await root.crypto.subtle.digest('SHA-256', await chunk.arrayBuffer());
                  const sha = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
                  await root.pork.importUploadChunk(upload.id, upload.files[0].id, offset, chunk, sha);
                }
                await root.pork.trophyNativeCatalogImport({ uploadSessionId: upload.id });
              }
              nativeCatalogs = await root.pork.trophyNativeCatalogList({ limit: 25 }); nativeMessage = '';
            } catch (error) { nativeMessage = String(error.message || error); }
            finally {
              if (upload) try { await root.pork.importUploadCancel(upload.id); } catch { nativeMessage ||= t('trophies.native.cleanup', 'Upload staging will expire automatically.'); }
              nativeImportBusy = false; paint();
            }
          };
          if (root.pork.trophyNativeCatalogSelectImport) await runImport();
          else { const picker = root.document.createElement('input'); picker.type = 'file'; picker.accept = '.ucp'; picker.addEventListener('change', () => { if (picker.files[0]) runImport(picker.files[0]); }); picker.click(); }
        });
      }
      const refresh = root.document.getElementById('trophy-refresh'); if (refresh) refresh.disabled = loading;
      target.querySelector('#trophy-reveal-hidden')?.addEventListener('change', event => { revealHidden = event.currentTarget.checked === true; paint(); });
      for (const game of target.querySelectorAll('[data-library-game]')) game.addEventListener('click', async event => {
        libraryState.selectedGameKey = game.dataset.libraryGame; libraryState.statusFilter = 'all'; libraryState.gradeFilter = 'all'; libraryState.query = ''; libraryState.selectedUnlockId = null; libraryState.unlockMessage = ''; paint();
        const selected = currentLibrary().games.find(item => item.key === libraryState.selectedGameKey);
        if (selected?.platform === 'PS5' && selected.titleId) {
          libraryState.unlockMessage = translate(t, 'trophies.library.ps5ReadingLocal', 'Reading local Trophy2 state from the PS5...');
          paint();
          await loadPs5Catalog(selected.titleId);
          libraryState.unlockMessage = ps5CatalogMessage(selected.titleId);
          paint();
        }
        if (event.detail === 0) target.querySelector('#trophy-library-selected-title')?.focus({ preventScroll: true });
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
      target.querySelector('[data-library-refresh-live]')?.addEventListener('click', async event => {
        event.currentTarget.disabled = true;
        const selected = currentLibrary().games.find(item => item.key === libraryState.selectedGameKey) || currentLibrary().games[0];
        if (selected?.platform === 'PS5' && selected.titleId) {
          libraryState.unlockMessage = translate(t, 'trophies.library.ps5ReadingLocal', 'Reading local Trophy2 state from the PS5...');
          paint();
          await Promise.all([loadPs5Catalog(selected.titleId, { force: true }), refreshPs5UnlockStatus()]);
          libraryState.unlockMessage = ps5CatalogMessage(selected.titleId);
          paint();
          return;
        }
        libraryState.unlockMessage = translate(t, 'trophies.library.refreshingLive', 'Refreshing installed games and current live trophy state...');
        paint();
        await load();
      });
      target.querySelector('[data-library-place-set]')?.addEventListener('click', () => { libraryState.placeOpen = true; libraryState.copyOpen = false; libraryState.selectedUnlockId = null; libraryState.unlockMessage = ''; paint(); target.querySelector('#trophy-library-unlock-execute')?.focus(); });
      target.querySelector('[data-library-copy-history]')?.addEventListener('click', () => { libraryState.copyOpen = true; libraryState.selectedUnlockId = null; libraryState.unlockMessage = ''; paint(); target.querySelector('#trophy-library-unlock-execute')?.focus(); });
      for (const unlock of target.querySelectorAll('[data-library-unlock-id]')) unlock.addEventListener('click', () => {
        libraryState.selectedUnlockId = Number(unlock.dataset.libraryUnlockId); libraryState.copyOpen = false; libraryState.unlockMessage = ''; paint(); target.querySelector('#trophy-library-unlock-execute')?.focus();
      });
      target.querySelector('#trophy-library-unlock-cancel')?.addEventListener('click', () => { libraryState.selectedUnlockId = null; libraryState.copyOpen = false; libraryState.placeOpen = false; libraryState.unlockMessage = ''; paint(); });
      const libraryUnlockExecute = target.querySelector('#trophy-library-unlock-execute');
      const selectedLibrary = currentLibrary();
      const selectedGame = selectedLibrary.games.find(game => game.key === libraryState.selectedGameKey) || selectedLibrary.games.find(game => game.active) || selectedLibrary.games[0];
      ensureCopyPlan(selectedGame, reviewPlacedTitleId === selectedGame?.titleId);
      ensurePlacePlan(selectedGame);
      const placing = libraryState.placeOpen && libraryState.placePlan?.titleId === selectedGame?.titleId && Boolean(libraryState.placePlan.phrase) && !Number.isInteger(libraryState.selectedUnlockId);
      const copying = libraryState.copyOpen && libraryState.copyPlan?.titleId === selectedGame?.titleId && !Number.isInteger(libraryState.selectedUnlockId);
      const expectedLibraryPhrase = placing ? libraryState.placePlan.phrase : copying ? libraryState.copyPlan.phrase : selectedGame && Number.isInteger(libraryState.selectedUnlockId)
        ? selectedGame.platform === 'PS5'
          ? `UNLOCK PS5 ${libraryState.selectedUnlockId} ${selectedGame.titleId}`
          : `UNLOCK ${libraryState.selectedUnlockId} ${selectedGame.title}`
        : '';
      // Owner decision 2026-11-15: the review panel is the yes/no (Confirm or Cancel); nothing is typed.
      // The plan's own phrase still goes to the server, which checks it.
      if (libraryUnlockExecute) libraryUnlockExecute.addEventListener('click', async () => {
        const status = target.querySelector('#trophy-library-unlock-status'); libraryUnlockExecute.disabled = true;
        status.textContent = translate(t, 'trophies.library.unlocking', 'Unlocking and verifying trophy...');
        let aheadMinutes = 0;
        try {
          if (placing) {
            const selection = { titleId: selectedGame.titleId, consoleProfileContext: setCandidates.consoleProfileContext };
            const revision = profileRevision;
            const history = historyMark();
            const selectedKey = libraryState.selectedGameKey;
            const place = typeof root.pork?.trophyPs5SetPlace === 'function' ? input => root.pork.trophyPs5SetPlace(input) : () => { throw new Error(translate(t, 'trophies.library.ps5UnlockUnavailable', 'Trophy unlock is not available here.')); };
            status.textContent = translate(t, 'trophies.library.placing', 'Putting the trophy list on the PS5 and checking it...');
            const plan = await place({ ...selection, dryRun: true });
            if (plan?.status !== 'dry-run' || plan.titleId !== selection.titleId || plan.requiredConfirmation !== expectedLibraryPhrase || !/^[a-f0-9]{48}$/.test(String(plan.reviewToken)) || !(plan.expiresAt > Date.now())) throw new Error(translate(t, 'trophies.library.ps5DryRunMismatch', 'The dry-run did not verify this exact trophy selection. Nothing was changed.'));
            const done = await place({ ...selection, confirmation: expectedLibraryPhrase, reviewToken: plan.reviewToken });
            if (done?.status !== 'completed' || done.titleId !== selection.titleId) throw new Error(t('trophies.library.placeUnverified', 'Placement unverified.'));
            if (revision !== profileRevision) return;
            ps5CatalogErrors.delete(selectedGame.titleId);
            const catalog = await loadPs5Catalog(selectedGame.titleId, { force: true });
            if (revision !== profileRevision || selectedKey !== libraryState.selectedGameKey) return;
            libraryState.unlockMessage = translate(t, 'trophies.library.placeDone', 'The trophy list is on the PS5 and verified ({count} trophies). Open the trophies on your PS5 to see it.').replace('{count}', done.trophyCount);
            libraryState.placeOpen = false; placePlanKey = ''; libraryState.placePlan = null;
            paint(catalog && !catalog.keptAt && history === historyMark() ? selection.titleId : '');
            return;
          }
          if (copying) {
            const selection = { titleId: selectedGame.titleId, consoleProfileContext: ps5Catalogs.get(selectedGame.titleId)?.consoleProfileContext };
            status.textContent = translate(t, 'trophies.library.copying', 'Copying the trophies and checking the result...');
            const done = await runPs5HistoryCopy(root.pork, selection, libraryState.copyPlan, t);
            ps5Catalogs.delete(selectedGame.titleId);
            await loadPs5Catalog(selectedGame.titleId, { force: true });
            libraryState.unlockMessage = translate(t, 'trophies.library.copyDone', '{count} trophies copied from your PSN history and verified.').replace('{count}', done.count);
            // Nothing more to ask for this game until the console or the history changes.
            if (!(done.heldBack || []).length) copySettled.add(`${selectedGame.titleId}:${historyMark()}`);
            libraryState.copyOpen = false; copyPlanKey = ''; libraryState.copyPlan = null; paint();
            return;
          }
          if (selectedGame?.platform === 'PS5') {
            if (typeof root.pork?.trophyPs5UnlockOne !== 'function') throw new Error(translate(t, 'trophies.library.ps5UnlockUnavailable', 'Trophy unlock is not available here.'));
            aheadMinutes = Number((await runPs5ExactOne(root.pork, {
              titleId: selectedGame.titleId,
              trophyId: libraryState.selectedUnlockId,
              confirmation: expectedLibraryPhrase,
              consoleProfileContext: ps5Catalogs.get(selectedGame.titleId)?.consoleProfileContext,
              closed: selectedGame.unlockMode === 'native-closed',
            }, t))?.clockAheadMinutes) || 0;
            ps5Catalogs.delete(selectedGame.titleId);
            await loadPs5Catalog(selectedGame.titleId, { force: true });
          } else {
            if (typeof root.pork?.trophyUnlockOne !== 'function') throw new Error(translate(t, 'trophies.library.ps5UnlockUnavailable', 'Trophy unlock is not available here.'));
            await root.pork.trophyUnlockOne({ trophyId: libraryState.selectedUnlockId, confirmation: expectedLibraryPhrase });
          }
          // A PS4 live unlock is observed in the running game; durable persistence is only proven after it closes.
          libraryState.unlockMessage = selectedGame?.platform === 'PS5'
            // The PS5 stamps the trophy with its own trophy clock; say so when that runs noticeably ahead.
            ? translate(t, 'trophies.unlock.done', 'Trophy unlocked and independently verified.') + (aheadMinutes > 5 ? ' ' + translate(t, 'trophies.unlock.clockAhead', 'The PS5 stamped it {minutes} min ahead of the real time.').replace('{minutes}', aheadMinutes) : '')
            : translate(t, 'trophies.unlock.observed', 'Live unlock observed. Durable persistence still requires verification after the game closes.');
          libraryState.selectedUnlockId = null;
          paint();
        } catch (error) {
          if (copying && ['PS5_TROPHY_HISTORY_REVIEW_CHANGED', 'PS5_UDS_REVIEW_EXPIRED'].includes(error.code)) {
            libraryState.unlockMessage = plainTransportError(error.message);
            copyPlanKey = ''; libraryState.copyPlan = null; libraryState.copyOpen = false; paint();
            return;
          }
          status.textContent = plainTransportError(error.message);
          // The message says what to do next; the owner can then try again.
          libraryUnlockExecute.disabled = !expectedLibraryPhrase;
          settleTimer = setTimeout(settlePs5Rejected, 5000);
        }
      });
      const button = target.querySelector('#trophy-import-submit');
      if (button && typeof root.pork?.trophyImportDefinition === 'function') button.addEventListener('click', async () => {
        const status = target.querySelector('#trophy-import-status'); button.disabled = true;
        try { const result = await root.pork.trophyImportDefinition(target.querySelector('#trophy-definition-json')?.value || ''); importedCatalog = normalizeInstalledCatalog(result.catalog); paint(); target.querySelector('#trophy-import-status').textContent = translate(t, 'trophies.imported.done', 'Definition imported locally.'); }
        catch (error) { status.textContent = plainTransportError(error.message); button.disabled = false; }
      });
      const historyAction = async (message, execute) => {
        if (historyForm.busy) return;
        historyForm.busy = true;
        historyMessage = message;
        paint();
        try { await execute(); }
        catch (error) { historyMessage = plainTransportError(error.message); }
        finally { historyForm.busy = false; paint(); }
      };
      const onlineId = target.querySelector('#trophy-history-online-id');
      onlineId?.addEventListener('input', () => { historyForm.onlineId = onlineId.value; });
      target.querySelector('#trophy-history-search')?.addEventListener('submit', event => {
        event.preventDefault();
        if (historyForm.busy || (!historyStatus.configured && !historyStatus.publicSources?.includes('exophase'))) return;
        const input = { onlineId: onlineId.value.trim() };
        if (event.submitter?.value === 'exophase' || !historyStatus.configured) input.source = 'exophase';
        historyForm.onlineId = input.onlineId;
        historyPreview = null;
        historySelected.clear();
        return historyAction(t('trophies.history.fetching', 'Reading trophy list...'), async () => {
          historyPreview = await root.pork.trophyHistoryPreview(input);
          historyMessage = t('trophies.history.found', '{count} games found. Select your import.').replace('{count}', historyPreview.gameCount);
        });
      });
      target.querySelector('#trophy-history-connect')?.addEventListener('submit', event => {
        event.preventDefault();
        if (historyForm.busy) return;
        const input = target.querySelector('#trophy-history-npsso');
        const npsso = input.value;
        input.value = '';
        return historyAction(t('trophies.auth.connecting', 'Connecting PSN session...'), async () => {
          historyStatus = await root.pork.trophyHistoryAuthenticate({ npsso });
          historyMessage = t('trophies.auth.connected', 'Read-only PSN session connected and encrypted.');
        });
      });
      target.querySelector('#trophy-history-browser-auth')?.addEventListener('click', () =>
        historyAction(t('trophies.auth.signingIn', 'Sign in in the temporary Sony window...'), async () => {
          historyStatus = await root.pork.trophyHistoryBrowserAuthenticate();
          historyMessage = t('trophies.auth.browserConnected', 'Read-only PSN session connected; temporary browser data cleared.');
        }));
      target.querySelector('#trophy-history-revoke')?.addEventListener('click', async () => {
        if (!await confirmYes(t, 'trophies.auth.revokeConfirm', 'Disconnect PSN? Imported trophy snapshots are kept.')) return;
        return historyAction('', async () => {
          historyStatus = await root.pork.trophyHistoryRevoke();
          historyPreview = null;
          historySelected.clear();
          historyMessage = t('trophies.auth.revoked', 'PSN connection revoked; existing snapshots retained.');
        });
      });
      for (const checkbox of target.querySelectorAll('[data-history-key]')) checkbox.addEventListener('change', () => { checkbox.checked ? historySelected.add(checkbox.dataset.historyKey) : historySelected.delete(checkbox.dataset.historyKey); paint(); });
      target.querySelector('#trophy-history-select-all')?.addEventListener('click', () => { historySelected = new Set((historyPreview?.games || []).map(game => game.key)); paint(); });
      const applyHistory = mode => historyAction(t('trophies.history.importing', 'Importing trophy history and original timestamps...'), async () => {
        const selection = mode === 'all' ? { mode } : { mode, keys: [...historySelected] };
        const result = await root.pork.trophyHistoryApply({ previewId: historyPreview.previewId, selection });
        historyPreview = null;
        historySelected.clear();
        const { id } = result.snapshot;
        historySnapshots = [result.snapshot, ...historySnapshots.filter(item => item.id !== id)];
        historyMessage = t('trophies.history.imported', '{count} games imported as an immutable snapshot.').replace('{count}', result.games.length);
        if (result.skipped?.length) historyMessage += ' ' + t('trophies.history.skipped', 'Not readable and left out: {names}.').replace('{names}', result.skipped.join(', '));
        await Promise.allSettled([
          root.pork.trophyHistorySnapshot({ id }).then(value => { historyDetail = value; }),
          root.pork.trophyHistoryLibrary?.({ limit: 100 }).then(value => { historyLibrary = value; }),
        ]);
      });
      target.querySelector('#trophy-history-import-selected')?.addEventListener('click', () => applyHistory('selected'));
      target.querySelector('#trophy-history-import-all')?.addEventListener('click', () => applyHistory('all'));
      target.querySelector('#trophy-history-snapshot')?.addEventListener('change', async event => {
        const id = event.currentTarget.value;
        restoreSnapshotId = id;
        libraryState.restoreSnapshotId = id;
        paint();
        try {
          const detail = await root.pork.trophyHistorySnapshot({ id: id || historySnapshots[0].id });
          if (restoreSnapshotId !== id) return;
          historyDetail = detail; historyMessage = '';
        } catch (error) {
          if (restoreSnapshotId !== id) return;
          historyMessage = error.message;
        }
        paint();
      });
    };
    const refreshQualification = () => {
      const host = root.document.getElementById('ps5-trophy-qualification');
      if (!host || !root.ChimeraTrophyQualification) return;
      root.ChimeraTrophyQualification.render(host, { pork: root.pork, t, recoveryOnly: !root.document.body.classList.contains('chimera-expert-mode') }).catch(error => { host.textContent = String(plainTransportError(error.message) || error); });
    };
    const refreshPs5UnlockStatus = async () => {
      const revision = profileRevision;
      const request = ++ps5UnlockRequest;
      let status = { available: false, exactOne: true, reasonCode: 'UDS_STATUS_UNAVAILABLE' };
      ps5UnlockStatus = status;
      unlockCapabilities = { ...unlockCapabilities, ps5: { ...(unlockCapabilities.ps5 || {}), activeUnlock: status } };
      paint();
      try { if (typeof root.pork?.trophyPs5UnlockStatus === 'function') status = await root.pork.trophyPs5UnlockStatus(); }
      catch { status = { available: false, exactOne: true, reasonCode: 'UDS_STATUS_UNAVAILABLE' }; }
      if (revision !== profileRevision || request !== ps5UnlockRequest) return;
      ps5UnlockStatus = status;
      unlockCapabilities = { ...unlockCapabilities, ps5: { ...(unlockCapabilities.ps5 || {}), activeUnlock: ps5UnlockStatus } };
    };
    // An unlock that Chimera did not accept stays on the PS5 until the game is closed. Chimera then puts
    // the saved trophy data back by itself; this asks every few seconds while the page is in view, so
    // the owner only has to close the game.
    const settlePs5Rejected = async () => {
      clearTimeout(settleTimer); settleTimer = null;
      if (typeof root.pork?.trophyPs5Settle !== 'function' || !target.isConnected || target.offsetParent === null) return;
      let result;
      try { result = await root.pork.trophyPs5Settle(); } catch { return; }
      if (!result || result.status === 'clear') return;
      const key = result.status === 'restored' ? 'restored' : result.reason === 'game-running' ? (Number.isFinite(result.clockAheadMinutes) && result.failureCode === 'PS5_UDS_TIMESTAMP_OUT_OF_BOUNDS' ? 'clockAhead' : 'closeGame')
        : result.reason === 'console-unreachable' ? 'console' : 'blocked';
      libraryState.unlockMessage = translate(t, `trophies.settle.${key}`, 'An unlock that was not accepted is being put back.')
        .replace('{title}', result.titleId || '').replace('{trophy}', result.trophyId ?? '').replace('{minutes}', result.clockAheadMinutes ?? '');
      if (result.status === 'restored') {
        libraryState.selectedUnlockId = null;
        if (result.titleId) { ps5Catalogs.delete(result.titleId); void loadPs5Catalog(result.titleId, { force: true }).then(paint); }
        if (typeof root.Event === 'function') root.dispatchEvent?.(new root.Event('chimera:recovery-changed'));
      } else if (key !== 'blocked') settleTimer = setTimeout(settlePs5Rejected, 5000);
      paint();
    };
    // The owner starts or closes a game on the PS5 while this page stays open. Ask again every few
    // seconds while the page is in view, so "ready to unlock" appears without choosing Refresh. An open
    // confirmation is left alone: the server checks the running game again before it changes anything.
    const armForegroundWatch = () => { clearTimeout(foregroundTimer); foregroundTimer = target.isConnected ? setTimeout(watchPs5Foreground, 8000) : null; };
    const watchPs5Foreground = async () => {
      foregroundTimer = null;
      if (typeof root.pork?.trophyPs5UnlockStatus !== 'function' || !target.isConnected || target.offsetParent === null) return;
      armForegroundWatch();
      if (root.document.hidden || loadInFlight || libraryState.selectedUnlockId !== null || libraryState.copyOpen) return;
      const revision = profileRevision;
      const request = ps5UnlockRequest;
      let status;
      try { status = await root.pork.trophyPs5UnlockStatus(); } catch { return; }
      if (revision !== profileRevision || request !== ps5UnlockRequest || libraryState.selectedUnlockId !== null || libraryState.copyOpen) return;
      const seen = value => [value?.available === true, value?.reasonCode || '', value?.foregroundTitleId || '', value?.foregroundChecked === true, value?.closedUnlock?.available === true].join('|');
      if (seen(status) === seen(ps5UnlockStatus)) return;
      ps5UnlockStatus = status;
      unlockCapabilities = { ...unlockCapabilities, ps5: { ...(unlockCapabilities.ps5 || {}), activeUnlock: status } };
      paint();
    };
    const load = () => {
      if (loadInFlight) return loadInFlight;
      refreshQualification();
      void settlePs5Rejected();
      armForegroundWatch();
      // A read that failed earlier (for example with the PS5 off) gets a new chance on every load.
      ps5CatalogErrors.clear();
      loading = true; loadError = ''; paint();
      // Sources refresh in parallel. A failed source keeps its previously loaded evidence; optional
      // capability probes degrade quietly, every other failure is shown once with a retry.
      const read = async (method, apply, { input, fallback, quiet = false } = {}) => {
        if (typeof root.pork?.[method] !== 'function') return;
        try { apply(await root.pork[method](input)); }
        catch (error) { if (!quiet) loadError ||= String(error.message || error); fallback?.(error); }
      };
      loadInFlight = Promise.all([
        read('trophyNativeCatalogList', value => { nativeCatalogs = value; }, { input: { limit: 25 } }),
        read('trophyOverview', value => { model = normalizeOverview(value); }),
        read('trophyInstalledTitles', value => { installedTitles = normalizeInstalledTitles(value); }, { fallback: error => { installedTitles = normalizeInstalledTitles({ reason: error.message }); } }),
        read('trophyActiveCatalog', value => { activeCatalog = normalizeActiveCatalog(value); }, { fallback: error => { activeCatalog = normalizeActiveCatalog({ reason: error.message, stale: true }); } }),
        read('trophyInstalledCatalog', value => { installedCatalog = normalizeInstalledCatalog(value); }, { fallback: error => { installedCatalog = normalizeInstalledCatalog({ reason: error.message, stale: true }); } }),
        read('trophyUnlockCapabilities', value => { unlockCapabilities = value; }, { quiet: true, fallback: () => { unlockCapabilities = { active: { available: false }, inactive: { available: false }, ps5: {} }; } }),
        read('trophyPs5CatalogStatus', value => { ps5CatalogStatus = value; }, { quiet: true, fallback: () => { ps5CatalogStatus = { available: false }; } }),
        read('trophyPs5SetCandidates', value => { setCandidates = { items: Array.isArray(value?.items) ? value.items : [], consoleProfileContext: value?.consoleProfileContext || null }; }, { quiet: true, fallback: () => { setCandidates = { items: [], consoleProfileContext: null }; } }),

        // The lists the server kept from earlier reads: shown at once, refreshed afterwards.

        read('trophyPs5CatalogKept', value => { for (const item of value?.items || []) { const kept = normalizePs5NativeCatalog(item); if (kept.available && !ps5Catalogs.has(kept.titleId)) ps5Catalogs.set(kept.titleId, kept); } }, { quiet: true }),
        refreshPs5UnlockStatus(),
        read('trophyImportedCatalog', value => { importedCatalog = normalizeInstalledCatalog(value); }, { fallback: error => { importedCatalog = normalizeInstalledCatalog({ reason: error.message }); } }),
        read('trophyHistoryImportStatus', value => { historyStatus = value; }),
        read('trophyHistorySnapshots', value => { historySnapshots = value; }, { input: { limit: 25 } }).then(async () => {
          const id = restoreSnapshotId || historySnapshots[0]?.id;
          if (id) await read('trophyHistorySnapshot', value => { historyDetail = value; }, { input: { id } });
        }),
        read('trophyHistoryLibrary', value => { historyLibrary = value; }, { input: { limit: 100 }, quiet: true, fallback: () => { historyLibrary = null; } }),
        read('ps5CommunityReferences', value => { communityReferences = value; }, { quiet: true, fallback: () => { communityReferences = null; } }),
      ]).then(async () => {
        unlockCapabilities = {
          ...unlockCapabilities,
          ps5: {
            ...(unlockCapabilities.ps5 || {}),
            installedDefinitions: ps5CatalogStatus,
            activeInventory: ps5CatalogStatus,
            activeUnlock: ps5UnlockStatus,
          },
        };
        const initial = currentLibrary().games.find(game => game.key === libraryState.selectedGameKey) || currentLibrary().games[0];
        if (initial?.platform === 'PS5' && initial.titleId && ps5CatalogStatus.available === true)
          await loadPs5Catalog(initial.titleId);
      }).finally(() => { loading = false; loadInFlight = null; paint(); loadPs4Presence(); prefetchPs5Catalogs(); });
      return loadInFlight;
    };
    root.document.getElementById('trophy-refresh')?.addEventListener('click', load);
    root.document.getElementById('chimera-route-refresh')?.addEventListener('click', () => {
      if (root.document.getElementById('page-trophies')?.classList.contains('active')) load();
    });
    root.addEventListener('chimera:expert-mode-changed', () => { paint(); refreshQualification(); });
    root.addEventListener('chimera:trophy-focus-changed', () => paint());
    root.addEventListener('chimera:recovery-selected', () => { paint(); refreshQualification(); });
    root.addEventListener('chimera:language-changed', () => { paint(); refreshQualification(); });
    root.pork.on?.('console-profile:changed', () => {
      profileRevision++; ps5Catalogs.clear(); ps5CatalogRequests.clear(); ps5CatalogErrors.clear(); libraryState.selectedUnlockId = null;
      copySettled.clear(); copyPlanKey = ''; copyPlanRequest++; libraryState.copyPlan = null; libraryState.copyOpen = false;
      placePlanKey = ''; libraryState.placeOpen = false; libraryState.placePlan = null;
      installedTitles = normalizeInstalledTitles(); activeCatalog = normalizeActiveCatalog(); ps4Presence = { available: false, items: [] };
      paint(); Promise.resolve(loadInFlight).then(() => load());
    });
    root.chimeraTrophyWorkspace = titleId => {
      if (libraryState.workspaceTitleId === titleId) return;
      libraryState.workspaceTitleId = titleId;
      Object.assign(libraryState, { selectedGameKey: '', selectedUnlockId: null, statusFilter: 'all', gradeFilter: 'all', query: '' });
      paint();
    };
    root.chimeraTrophyWorkspace(root.consumeGameWorkspaceContext?.('trophies') ?? null);
    await load();
  }

  return Object.freeze({ DIFF_STATES, normalizeOverview, normalizeActiveCatalog, normalizeInstalledCatalog, normalizeInstalledTitles, normalizeProgressionCatalogs,
    normalizeHistorySnapshot, normalizeTrophyLibrary, trophyLibraryMarkup, hiddenDetailsToggleMarkup, activeCatalogMarkup, installedCatalogMarkup, importedCatalogMarkup, historyImportMarkup, progressionMarkup, communityTrophyCapabilityMarkup, canExecute, buildTrophyMarkup, renderTrophyOverview, ensurePage, mountBrowser, runPs5ExactOne, runPs5HistoryCopy });
});
