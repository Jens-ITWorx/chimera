'use strict';

(function initChimeraNavigation() {
  const contract = window.ChimeraNavigationContract;
  if (!contract) {
    console.error('[navigation] ChimeraNavigationContract is missing.');
    return;
  }

  const routeById = new Map(contract.routes.map(route => [route.id, route]));
  const groupById = new Map(contract.groups.map(group => [group.id, group]));
  const expandedGroups = new Set();
  const iconPaths = {
    home: '<path d="M3 9.5 10 3l7 6.5V17a1 1 0 0 1-1 1h-4v-5H8v5H4a1 1 0 0 1-1-1z"/>',
    library: '<path d="M3 4.5h5.5A2.5 2.5 0 0 1 11 7v10H5a2 2 0 0 0-2 1.2zM17 4.5h-3.5A2.5 2.5 0 0 0 11 7v10h4a2 2 0 0 1 2 1.2z"/>',
    console: '<rect x="2.5" y="5" width="15" height="10" rx="4"/><path d="M6 10h4M8 8v4M13.5 9.5h.01M15.5 11.5h.01"/>',
    payload: '<path d="M11 2 5 11h4l-1 7 7-10h-4z"/>',
    trophy: '<path d="M6 3h8v4a4 4 0 0 1-8 0zM6 5H3.5a2.5 2.5 0 0 0 2.5 3M14 5h2.5a2.5 2.5 0 0 1-2.5 3M10 11v3M7 17h6M8 14h4"/>',
    shield: '<path d="M10 2.5 16 5v4.5c0 4.1-2.4 6.8-6 8.5-3.6-1.7-6-4.4-6-8.5V5z"/><path d="m7 10 2 2 4-4"/>',
    tools: '<path d="m12.5 3.5 4 4-9 9H3.5v-4zM10.5 5.5l4 4"/><path d="M13 15h4M15 13v4"/>',
    settings: '<circle cx="10" cy="10" r="3"/><path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.4 1.4M14.3 14.3l1.4 1.4M4.3 15.7l1.4-1.4M14.3 5.7l1.4-1.4"/>',
    action: '<path d="M4 5.5h12M4 10h8M4 14.5h6"/><circle cx="15.5" cy="14.5" r="2"/>',
    more: '<circle cx="4" cy="10" r="1"/><circle cx="10" cy="10" r="1"/><circle cx="16" cy="10" r="1"/>',
  };

  let currentRouteId = null;
  let navigationSequence = 0;
  let commandGameCache = null;
  let commandGameCacheAt = 0, commandCacheEpoch = 0;
  const commandGamePending = new Map();
  function invalidateCommandGames() { commandGameCache = null; commandGamePending.clear(); commandCacheEpoch++; if (document.getElementById('chimera-command-overlay')?.hidden === false) renderCommandResults(document.getElementById('chimera-command-input')?.value); }
  for (const event of ['chimera:library-updated','chimera:console-profile-changed','chimera:reconnected','chimera:language-changed']) window.addEventListener(event,invalidateCommandGames);
  let commandSearchSequence = 0, commandSearchTimer;
  let currentTransferState = { jobs: [], activeCount: 0, queuedCount: 0, paused: false };
  let currentActionCount = 0;
  let lastRecovery = null;
  let lastActionPacket = null;
  let expertMode = false, gatedRoute = null, gatedNoticeAt = 0;
  const ROUTE_PREREQUISITE = 'chimera-route-prerequisite';
  let expertPermissionSequence = 0;

  const tr = (key, fallback) => typeof window.t === 'function' ? window.t(key, fallback) : fallback;
  const routeKey = route => `navigation.routes.${route.id.replace(/\//g, '.')}`;
  const routeLabel = route => tr(`${routeKey(route)}.label`, route.label);
  const routeDescription = route => tr(`${routeKey(route)}.description`, route.description);
  const groupLabel = group => tr(`navigation.groups.${group.id}`, group.label);
  const activeLocale = () => window.i18n?.current === 'nl' ? 'nl-BE' : 'en-GB';

  const escapeText = value => String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function icon(name) {
    return `<svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">${iconPaths[name] || iconPaths.home}</svg>`;
  }

  function normalizeRoute(value) {
    let routeId = String(value || '').trim().replace(/^#\/?/, '').replace(/^\/+|\/+$/g, '');
    try { routeId = decodeURIComponent(routeId); } catch (_) {}
    routeId = contract.legacyAliases[routeId] || routeId;
    if (!routeById.has(routeId)) return contract.defaultRoute;
    const route = routeById.get(routeId);
    if (route.expert && !expertMode) {
      gatedRoute = route;
      const fallback = [route.view, groupById.get(route.group)?.defaultRoute].map(id => routeById.get(id)).find(item => item && !item.expert);
      return fallback?.id || contract.defaultRoute;
    }
    return routeId;
  }

  async function syncExpertPermission(change = false) {
    if (typeof window.pork?.sessionExpertMode !== 'function') return expertMode;
    const sequence = ++expertPermissionSequence;
    try {
      const requested = change && expertMode;
      const result = change
        // Owner's choice: once turned on, expert tools stay on for this device (at most 30 days).
        ? await window.pork.sessionExpertMode(expertMode, expertMode ? 'ENABLE EXPERT MODE' : undefined, expertMode)
        : await window.pork.sessionExpertStatus?.();
      if (sequence !== expertPermissionSequence) return expertMode;
      expertMode = result?.enabled === true;
      if (requested && !expertMode) throw new Error('Expert access was not granted');
    } catch (_) {
      if (sequence !== expertPermissionSequence) return expertMode;
      expertMode = false;
      if (typeof showToast === 'function') showToast(tr('navigation.expert.failed', 'Expert access could not be enabled.'), 'error', 10000);
    }
    document.body.classList.toggle('chimera-expert-mode', expertMode);
    const toggle = document.getElementById('chimera-expert-mode');
    if (toggle) toggle.checked = expertMode;
    return expertMode;
  }

  // Read the session at startup; opening a tab must never change its grant.

  function routeFromLocation() {
    return normalizeRoute(window.location.hash);
  }

  function routeUrl(routeId) {
    return `#/${encodeURI(routeId)}`;
  }

  // Operations Center commands exist only in the server app; the desktop preload lacks them.
  function routeAvailable(route) {
    return route.page !== 'operations' || typeof window.pork?.operationsStatus === 'function';
  }

  function mountSidebar() {
    const navList = document.querySelector('#sidebar .nav-list');
    if (!navList) return;
    navList.className = 'nav-list chimera-nav-root';
    navList.setAttribute('aria-label', window.t?.('navigation.mainLabel', 'Chimera main navigation') || 'Chimera main navigation');
    navList.innerHTML = contract.groups.filter(group => group.routes.some(routeAvailable)).map(group => {
      const isHome = group.routes.length === 1 && group.routes[0].id === 'home';
      const visibleMenuRoutes = group.routes.filter(route => !route.view && routeAvailable(route));
      const allExpert = !isHome && visibleMenuRoutes.length > 0 && visibleMenuRoutes.every(route => route.expert);
      const routeLinks = visibleMenuRoutes.map(route => `
        <li>
          <a href="${routeUrl(route.id)}" class="chimera-route-link${route.expert ? ' chimera-expert-route' : ''}" data-route="${escapeText(route.id)}" title="${escapeText(routeDescription(route))}">
            <span data-i18n="${escapeText(`${routeKey(route)}.label`)}">${escapeText(routeLabel(route))}</span>
            ${route.risk === 'confirm' ? `<span class="chimera-risk-dot" title="${escapeText(tr('navigation.confirmationRequired', 'Action requires explicit confirmation'))}">!</span>` : ''}
          </a>
        </li>`).join('');
      return `
        <li class="chimera-domain${allExpert ? ' chimera-expert-only' : ''}" data-nav-group="${escapeText(group.id)}">
          ${isHome ? `
            <a href="${routeUrl(group.defaultRoute)}" class="chimera-domain-button chimera-domain-home" data-route="${escapeText(group.defaultRoute)}">
              ${icon(group.icon)}<span data-i18n="${escapeText(`navigation.groups.${group.id}`)}">${escapeText(groupLabel(group))}</span>
            </a>` : `
            <button class="chimera-domain-button" type="button" data-group-toggle="${escapeText(group.id)}" aria-expanded="false">
              ${icon(group.icon)}<span data-i18n="${escapeText(`navigation.groups.${group.id}`)}">${escapeText(groupLabel(group))}</span><span class="chimera-domain-chevron">›</span>
            </button>
            <ul class="chimera-domain-routes" data-group-routes="${escapeText(group.id)}" hidden>${routeLinks}</ul>`}
        </li>`;
    }).join('');
    // The switch sits in the fixed footer, so an open group never scrolls it out of sight.
    navList.insertAdjacentHTML('afterend', `<div class="chimera-expert-toggle"><label><input id="chimera-expert-mode" type="checkbox" ${expertMode ? 'checked' : ''}><span><strong data-i18n="navigation.expert.label">Expert tools</strong><small data-i18n="navigation.expert.description">Show more tools under Advanced</small></span></label></div>`);

    document.body.classList.toggle('chimera-expert-mode', expertMode);

    const aboutLabel = document.querySelector('#sidebar-donate .donate-label');
    if (aboutLabel) {
      aboutLabel.removeAttribute('data-i18n');
      aboutLabel.textContent = tr('navigation.about', 'About Chimera');
      aboutLabel.dataset.i18n = 'navigation.about';
    }
  }

  function mountShell() {
    document.body.classList.add('chimera-shell-v2');
    const content = document.getElementById('content');
    if (!content) return;

    const toolbar = document.createElement('div');
    toolbar.id = 'chimera-shell-toolbar';
    toolbar.innerHTML = `
      <div id="chimera-shell-health" class="chimera-shell-health is-offline" role="status" aria-live="polite" aria-label="${escapeText(tr('connection.consoleState', 'PS5 connection status'))}" data-i18n-aria-label="connection.consoleState">
        <span class="chimera-shell-health-dot" aria-hidden="true"></span>
        <span class="chimera-shell-health-copy">
          <small data-i18n="connection.console">Console</small>
          <strong id="chimera-shell-health-label" data-i18n="connection.disconnected">Disconnected</strong>
        </span>
      </div>
      <span class="chimera-toolbar-spacer" aria-hidden="true"></span>
      <button id="chimera-command-open" class="chimera-toolbar-button" type="button" aria-haspopup="dialog" aria-labelledby="chimera-command-open-label chimera-command-open-key" aria-keyshortcuts="Control+K">
        <span id="chimera-command-open-label" data-i18n="navigation.command.open">Search or navigate</span> <kbd id="chimera-command-open-key">Ctrl K</kbd>
      </button>
      <button id="chimera-jobs-open" class="chimera-toolbar-button chimera-jobs-button" type="button" aria-haspopup="dialog" aria-label="${escapeText(tr('navigation.actionCenter.open'))}" data-i18n-aria-label="navigation.actionCenter.open">
        <span class="chimera-jobs-pulse"></span><span data-i18n="navigation.actionCenter.open">Action Center</span><span id="chimera-job-count" class="nav-badge" hidden></span>
      </button>`;
    const mobileToggle = document.getElementById('mobile-nav-toggle');
    if (mobileToggle) toolbar.prepend(mobileToggle);

    const header = document.createElement('header');
    header.id = 'chimera-route-header';
    header.innerHTML = `
      <div class="chimera-route-copy">
        <nav id="chimera-breadcrumbs" aria-label="Breadcrumb"></nav>
        <h1 id="chimera-route-title" tabindex="-1">Chimera</h1>
        <p id="chimera-route-description"></p>
        <nav id="chimera-route-views" class="chimera-route-views" aria-label="In this section" hidden></nav>
      </div>
      <div class="chimera-route-actions">
        <span id="chimera-route-availability" class="chimera-route-availability" role="status" hidden></span>
        <span id="chimera-route-risk" class="chimera-route-risk" hidden data-i18n="navigation.confirmationRequired">Asks before it changes anything</span>
        <button id="chimera-route-refresh" class="btn btn-sm" type="button">↻ <span data-i18n="common.refresh">Refresh</span></button>
      </div>`;
    content.prepend(header);
    content.prepend(toolbar);

    const palette = document.createElement('div');
    palette.id = 'chimera-command-overlay';
    palette.className = 'chimera-overlay';
    palette.hidden = true;
    palette.innerHTML = `
      <section id="chimera-command-dialog" class="chimera-command-dialog" role="dialog" aria-modal="true" aria-labelledby="chimera-command-title">
        <div class="chimera-command-head">
          <div><span class="chimera-command-kicker">Chimera</span><h2 id="chimera-command-title" data-i18n="navigation.search.title">Go to…</h2></div>
          <button class="chimera-icon-button" data-command-close type="button" aria-label="Close">×</button>
        </div>
        <div class="chimera-command-search" role="search">
          <span class="chimera-command-search-icon" aria-hidden="true">⌕</span>
          <input id="chimera-command-input" type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off" spellcheck="false" aria-label="Search Chimera" data-i18n-aria-label="navigation.search.fieldLabel" aria-controls="chimera-command-results" aria-describedby="chimera-command-help" placeholder="Search feature, tool, game or title ID…" data-i18n-placeholder="navigation.search.placeholder"/>
          <button id="chimera-command-clear" class="chimera-command-clear" type="button" aria-label="Clear search" data-i18n-aria-label="navigation.search.clearLabel" hidden>×</button>
        </div>
        <div class="chimera-command-meta">
          <span id="chimera-command-help" data-i18n="navigation.search.help">Type to filter features; game search starts after 2 characters.</span>
          <span id="chimera-command-status" role="status" aria-live="polite"></span>
        </div>
        <div id="chimera-command-recent" hidden></div>
        <div id="chimera-command-results" class="chimera-command-results" role="listbox" aria-label="Search results" data-i18n-aria-label="navigation.search.listLabel" hidden></div>
        <footer><span><kbd>↑</kbd><kbd>↓</kbd> <span data-i18n="navigation.search.select">select</span></span><span><kbd>Enter</kbd> <span data-i18n="navigation.search.openResult">open</span></span><span><kbd>Esc</kbd> <span data-i18n="navigation.search.close">close</span></span></footer>
      </section>`;
    document.body.appendChild(palette);

    const drawer = document.createElement('div');
    drawer.id = 'chimera-jobs-overlay';
    drawer.className = 'chimera-overlay chimera-drawer-overlay';
    drawer.hidden = true;
    drawer.innerHTML = `
      <aside id="chimera-jobs-drawer" class="chimera-jobs-drawer" role="dialog" aria-modal="true" aria-labelledby="chimera-jobs-title">
        <div class="chimera-drawer-head"><div><h2 id="chimera-jobs-title" data-i18n="navigation.actionCenter.title">Action Center</h2></div><button class="chimera-icon-button" data-jobs-close type="button" aria-label="Close" data-i18n-aria-label="common.close">×</button></div>
        <section class="chimera-work-section" aria-labelledby="chimera-work-title">
          <div class="chimera-drawer-section-title"><h3 id="chimera-work-title" data-i18n="navigation.actionCenter.work">Activity</h3><button id="chimera-jobs-pause" class="btn btn-sm" type="button" hidden></button></div>
          <div id="chimera-jobs-summary" class="chimera-jobs-summary" hidden></div>
          <button id="chimera-jobs-clear" class="btn btn-sm" type="button" hidden data-i18n="navigation.activity.clearHistory">Clear task history</button>
          <p id="chimera-work-status" class="hint" role="status" hidden></p>
          <div id="chimera-jobs-list" class="chimera-jobs-list"></div>
        </section>
        <section class="chimera-action-section" aria-labelledby="chimera-action-title">
          <div class="chimera-drawer-section-title"><h3 id="chimera-action-title" data-i18n="navigation.actionCenter.attention">Needs attention</h3><button class="btn btn-sm" data-route="console/status" type="button" data-i18n="navigation.actionCenter.health">Console health</button></div>
          <p id="chimera-health-status" class="hint" role="status" hidden></p>
          <p id="chimera-health-status" class="hint" role="status" hidden></p>
          <div id="chimera-action-list" class="chimera-action-list"></div>
        </section>
        <button class="btn btn-accent" data-route="tools/transfers" type="button" data-i18n="navigation.jobs.open">Open full Transfer Manager</button>
      </aside>`;
    document.body.appendChild(drawer);

  }

  function mountCompanionDock() {
    if (document.getElementById('chimera-companion-dock')) return;
    const dock = document.createElement('nav');
    dock.id = 'chimera-companion-dock';
    dock.className = 'chimera-companion-dock';
    dock.setAttribute('aria-label', tr('navigation.companion.label', 'Companion shortcuts'));
    dock.dataset.i18nAriaLabel = 'navigation.companion.label';
    dock.innerHTML = `
      <a href="${routeUrl('home')}" data-route="home" data-companion-group="home">
        ${icon('home')}<span data-i18n="navigation.groups.home">Home</span>
      </a>
      <a href="${routeUrl('library/games')}" data-route="library/games" data-companion-group="library">
        ${icon('library')}<span data-i18n="nav.games">Games</span>
      </a>
      <a href="${routeUrl('console/status')}" data-route="console/status" data-companion-group="console">
        ${icon('console')}<span data-i18n="navigation.groups.console">Console</span>
      </a>
      <button id="chimera-companion-actions" type="button" aria-haspopup="dialog">
        ${icon('action')}<span data-i18n="navigation.companion.actions">Actions</span>
        <b id="chimera-companion-count" hidden></b>
      </button>
      <button id="chimera-companion-more" type="button" aria-controls="sidebar" aria-expanded="false">
        ${icon('more')}<span data-i18n="navigation.companion.more">More</span>
      </button>`;
    document.body.appendChild(dock);
  }

  function mountHomeCommandCenter() {
    const page = document.getElementById('page-dashboard');
    const template = document.getElementById('chimera-home-command-center-template');
    if (!page || !template || document.getElementById('chimera-home-command-center')) return;
    const launchpad = document.createElement('section');
    launchpad.id = 'chimera-home-command-center';
    launchpad.setAttribute('aria-label', window.t?.('navigation.launchpadLabel', 'Chimera status and next steps') || 'Chimera status and next steps');
    launchpad.append(template.content.cloneNode(true));
    const pageHeader = page.querySelector(':scope > .page-header');
    if (pageHeader) pageHeader.insertAdjacentElement('afterend', launchpad);
    else page.prepend(launchpad);
    document.getElementById('home-load-retry')?.addEventListener('click', () => loadDashboard({ fresh: true }));
  }

  function mountSettingsNavigator() {
    const page = document.getElementById('page-settings');
    if (!page || document.getElementById('chimera-settings-navigator')) return;
    const cards = [...page.querySelectorAll(':scope > .card')];
    if (!cards.length) return;

    const categoryFor = (card, label) => {
      if (card.dataset.settingsCategory) return card.dataset.settingsCategory;
      const id = String(card.id || '');
      const value = `${id} ${label}`.toLowerCase();
      if (/appearance|language|ps5-connection/.test(value)) return 'setup';
      if (/console profile|console identity|ftp connection|payload manager|cheats manager|save manager/.test(value)) return 'console';
      if (/game source|conversion|remote game|metadata|ps4 package|package preservation/.test(value)) return 'storage';
      if (/automation advisor/.test(value)) return 'automation';
      if (/two-factor|passkey|security/.test(value)) return 'security';
      if (/payload remote|integration|notification|companion/.test(value)) return 'integrations';
      return 'advanced';
    };
    const sections = cards.map((card, index) => {
      const heading = card.querySelector('h2, h3, h4');
      const label = heading?.textContent?.trim() || `${tr('settingsNavigator.section', 'Section')} ${index + 1}`;
      if (!card.id) card.id = `settings-section-${index + 1}`;
      card.style.scrollMarginTop = '108px';
      const category = categoryFor(card, label);
      card.dataset.settingsCategory = category;
      const categoryLabel = document.createElement('small');
      categoryLabel.className = 'hint';
      categoryLabel.hidden = true;
      categoryLabel.dataset.i18n = `settingsNavigator.${category}`;
      heading?.after(categoryLabel);
      return { card, id: card.id, label, category, categoryLabel };
    });
    const categories = [
      ['setup', tr('settingsNavigator.setup', 'Setup')],
      ['console', tr('settingsNavigator.console', 'Console')],
      ['storage', tr('settingsNavigator.storage', 'Storage')],
      ['automation', tr('settingsNavigator.automation', 'Automation')],
      ['integrations', tr('settingsNavigator.integrations', 'Integrations')],
      ['security', tr('settingsNavigator.security', 'Security')],
      ['advanced', tr('settingsNavigator.advanced', 'Advanced')],
      ['all', tr('settingsNavigator.all', 'All')],
    ];
    let activeCategory = 'setup';
    // Technical cards carry chimera-expert-only (UX round 1, 2026-11-19): without expert mode they are
    // not counted, not offered in Jump to, and a category with nothing left disappears.
    const expertOn = () => document.body.classList.contains('chimera-expert-mode');
    const isShown = section => expertOn() || !section.card.classList.contains('chimera-expert-only');

    const navigator = document.createElement('section');
    navigator.id = 'chimera-settings-navigator';
    navigator.className = 'chimera-settings-navigator';
    navigator.setAttribute('aria-label', window.t?.('navigation.settingsSearchLabel', 'Search and navigate settings') || 'Search and navigate settings');
    navigator.innerHTML = `
      <div class="chimera-settings-navigator-copy">
        <strong data-i18n="settingsNavigator.title">Find a setting quickly</strong>
        <span id="chimera-settings-filter-status" role="status" aria-live="polite">${sections.length} ${tr('settingsNavigator.sections', 'sections')}</span>
      </div>
      <div class="chimera-settings-controls">
        <div class="chimera-settings-search" role="search">
          <span aria-hidden="true">⌕</span>
          <input id="chimera-settings-search" type="search" autocomplete="off" spellcheck="false" aria-label="Search settings" placeholder="Search FTP, paths, notifications…" data-i18n-placeholder="settingsNavigator.placeholder"/>
          <button id="chimera-settings-clear" type="button" aria-label="Clear settings filter" title="Clear filter" hidden>×</button>
        </div>
        <label class="chimera-settings-jump">
          <span data-i18n="settingsNavigator.jump">Jump to</span>
          <select id="chimera-settings-jump" aria-label="Jump to settings section" data-i18n-aria-label="settingsNavigator.jumpAria">
            <option value="" data-i18n="settingsNavigator.choose">Choose a section…</option>
            ${sections.map(section => `<option value="${escapeText(section.id)}"${section.card.classList.contains('chimera-expert-only') ? ' class="chimera-expert-only"' : ''}>${escapeText(section.label)}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="chimera-settings-categories" role="tablist" aria-label="Settings categories">
        ${categories.map(([id, label]) => `<button type="button" role="tab" data-settings-category="${id}" aria-selected="${id === activeCategory ? 'true' : 'false'}"><b data-i18n="settingsNavigator.${id}">${label}</b><span>${id === 'all' ? sections.length : sections.filter(section => section.category === id).length}</span></button>`).join('')}
      </div>`;

    const pageHeader = page.querySelector(':scope > .page-header');
    if (pageHeader) pageHeader.insertAdjacentElement('afterend', navigator);
    else page.prepend(navigator);

    const input = navigator.querySelector('#chimera-settings-search');
    const clearButton = navigator.querySelector('#chimera-settings-clear');
    const status = navigator.querySelector('#chimera-settings-filter-status');
    const jump = navigator.querySelector('#chimera-settings-jump');
    const syncSections = () => {
      sections.forEach((section, index) => {
        const liveLabel = section.card.querySelector('h2, h3, h4')?.textContent?.trim() || section.label;
        section.label = liveLabel;
        if (jump.options[index + 1]) jump.options[index + 1].textContent = liveLabel;
      });
    };
    const applyFilter = value => {
      const query = String(value || '').trim().toLocaleLowerCase(activeLocale());
      let visible = 0;
      const shown = sections.filter(isShown);
      navigator.querySelectorAll('.chimera-settings-categories [data-settings-category]').forEach(button => {
        const id = button.dataset.settingsCategory;
        const count = id === 'all' ? shown.length : shown.filter(section => section.category === id).length;
        const counter = button.querySelector('span'); if (counter) counter.textContent = String(count);
        button.hidden = id !== 'all' && count === 0;
      });
      if (activeCategory !== 'all' && !shown.some(section => section.category === activeCategory)) activeCategory = 'all';
      const category = query ? 'all' : activeCategory;
      navigator.querySelectorAll('.chimera-settings-categories [data-settings-category]').forEach(candidate => candidate.setAttribute('aria-selected', String(candidate.dataset.settingsCategory === category)));
      sections.forEach(section => {
        if (!isShown(section)) { section.card.toggleAttribute('data-settings-filter-hidden', true); return; }
        const searchText = section.card.textContent.toLocaleLowerCase(activeLocale());
        const matchesCategory = category === 'all' || section.category === category;
        const matches = matchesCategory && (!query || searchText.includes(query));
        section.card.toggleAttribute('data-settings-filter-hidden', !matches);
        section.categoryLabel.hidden = !query || !matches;
        if (matches) visible += 1;
      });
      clearButton.hidden = !query;
      status.textContent = query || activeCategory !== 'all'
        ? `${visible} ${tr('settingsNavigator.of')} ${shown.length} ${tr('settingsNavigator.sections')}${query ? ` · ${tr('settingsNavigator.allCategories')}` : ''}`
        : `${shown.length} ${tr('settingsNavigator.sections')}`;
    };
    applyFilter('');
    window.addEventListener('chimera:expert-mode-changed', () => applyFilter(input.value));

    navigator.querySelector('.chimera-settings-categories').addEventListener('click', event => {
      const button = event.target.closest('[data-settings-category]');
      if (!button) return;
      activeCategory = activeCategory === button.dataset.settingsCategory && activeCategory !== 'all' ? 'all' : button.dataset.settingsCategory;
      input.value = '';
      applyFilter('');
    });
    input.addEventListener('input', event => applyFilter(event.target.value));
    clearButton.addEventListener('click', () => {
      input.value = '';
      applyFilter('');
      input.focus();
    });
    jump.addEventListener('focus', syncSections);
    jump.addEventListener('pointerdown', syncSections);
    jump.addEventListener('change', event => {
      const section = sections.find(item => item.id === event.target.value);
      if (!section) return;
      input.value = '';
      activeCategory = section.category;
      applyFilter('');
      section.card.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        block: 'center',
      });
      event.target.value = '';
    });
    window.addEventListener('chimera:language-changed', () => {
      syncSections();
      applyFilter(input.value);
    });
    window.setTimeout(syncSections, 0);
  }

  function setExpandedGroup(groupId, expanded) {
    if (expanded) {
      for (const openGroup of [...expandedGroups]) {
        if (openGroup !== groupId) setExpandedGroup(openGroup, false);
      }
    }
    if (expanded) expandedGroups.add(groupId); else expandedGroups.delete(groupId);
    const domain = [...document.querySelectorAll('[data-nav-group]')].find(item => item.dataset.navGroup === groupId);
    if (!domain) return;
    const button = domain.querySelector('[data-group-toggle]');
    const routes = domain.querySelector('[data-group-routes]');
    if (button) button.setAttribute('aria-expanded', String(expanded));
    if (routes) routes.hidden = !expanded;
    domain.classList.toggle('expanded', expanded);
  }

  function updateSidebar(route) {
    const group = groupById.get(route.group);
    if (group && group.id !== 'home') setExpandedGroup(group.id, true);
    // Home has no submenu: the group that was open (also after an expert link sent the user here) closes.
    else for (const openGroup of [...expandedGroups]) setExpandedGroup(openGroup, false);
    const menuId = routeById.has(route.view) ? route.view : route.id;
    document.querySelectorAll('[data-route]').forEach(element => {
      const active = element.dataset.route === (element.parentElement?.id === 'chimera-route-views' ? route.id : menuId);
      element.classList.toggle('active', active);
      if (element.matches('a,button')) {
        if (active) element.setAttribute('aria-current', 'page');
        else element.removeAttribute('aria-current');
      }
    });
    document.querySelectorAll('[data-nav-group]').forEach(element => element.classList.toggle('active', element.dataset.navGroup === route.group));
    document.querySelectorAll('#chimera-companion-dock [data-companion-group]').forEach(element => {
      const active = element.dataset.route === 'library/games'
        ? route.id === 'library/games'
        : element.dataset.companionGroup === route.group;
      element.classList.toggle('active', active);
      if (active) element.setAttribute('aria-current', 'page');
      else element.removeAttribute('aria-current');
    });
    document.getElementById('chimera-companion-more')?.classList.toggle(
      'active',
      !['home', 'library', 'console'].includes(route.group),
    );
  }

  function localizeSidebar() {
    contract.routes.forEach(route => {
      document.querySelectorAll(`.chimera-route-link[data-route="${route.id}"]`).forEach(link => {
        const label = link.querySelector(':scope > span:first-child');
        if (label) label.textContent = routeLabel(route);
        link.title = routeDescription(route);
      });
    });
    contract.groups.forEach(group => {
      const label = document.querySelector(`[data-nav-group="${group.id}"] .chimera-domain-button > span:not(.chimera-domain-chevron)`);
      if (label) label.textContent = groupLabel(group);
    });
    const aboutLabel = document.querySelector('#sidebar-donate .donate-label');
    if (aboutLabel) aboutLabel.textContent = tr('navigation.about', 'About Chimera');
  }

  function updateRouteHeader(route) {
    const group = groupById.get(route.group);
    const localizedGroup = groupLabel(group);
    const localizedLabel = routeLabel(route);
    const localizedDescription = routeDescription(route);
    const breadcrumbs = document.getElementById('chimera-breadcrumbs');
    if (breadcrumbs) breadcrumbs.innerHTML = route.id === 'home'
      ? '<span>Home</span>'
      : `<button type="button" data-route="${escapeText(group.defaultRoute)}">${escapeText(localizedGroup)}</button><span aria-hidden="true">/</span><span>${escapeText(localizedLabel)}</span>`;
    const title = document.getElementById('chimera-route-title');
    const description = document.getElementById('chimera-route-description');
    const risk = document.getElementById('chimera-route-risk');
    if (title) title.textContent = localizedLabel;
    if (description) description.textContent = localizedDescription;
    if (risk) risk.hidden = route.risk !== 'confirm';
    const views = document.getElementById('chimera-route-views');
    if (views) {
      const parent = routeById.get(route.view) || route;
      const tabs = contract.routes.filter(item => (item === parent || item.view === parent.id) && (expertMode || !item.expert) && routeAvailable(item));
      views.hidden = tabs.length < 2;
      views.innerHTML = tabs.length < 2 ? '' : tabs.map(item => `<button type="button" data-route="${escapeText(item.id)}"${item.id === route.id ? ' aria-current="page" class="active"' : ''}>${escapeText(tr(`${routeKey(item)}.short`, item.short || item.label))}</button>`).join('');
    }
    document.title = `${localizedLabel} — Chimera`;
  }

  function clearRouteFocus() {
    document.querySelectorAll('[data-route-hidden="true"]').forEach(element => element.removeAttribute('data-route-hidden'));
    document.querySelectorAll('[data-route-focus]').forEach(element => element.removeAttribute('data-route-focus'));
  }

  function hideElement(element) {
    if (element) element.setAttribute('data-route-hidden', 'true');
  }

  function showOnlyPageChildren(pageId, allowedIds) {
    const page = document.getElementById(pageId);
    if (!page) return;
    const allowed = new Set(allowedIds);
    [...page.children].forEach(child => {
      if (child.classList.contains('page-header') || child.hasAttribute('data-route-persistent')) return;
      if (!child.id || !allowed.has(child.id)) hideElement(child);
    });
  }

  function applyJailbreakFocus(focus) {
    if (!focus) return;
    const profiles = {
      payloads: ['ps5-payload-manager-card', 'console-services-card', 'payload-update-card', 'payload-manager-card'],
      boot: ['payload-manager-card', 'y2jb-generator-card', 'bdjb-generator-card'],
      power: ['system-state-card'],
    };
    showOnlyPageChildren('page-jailbreak', profiles[focus] || profiles.payloads);
    const sectionVisibility = {
      payloads: ['payload-local-section', 'payload-sender-section'],
      boot: ['payload-autoloader-section', 'autoloader-snapshots-section'],
    };
    if (sectionVisibility[focus]) {
      const visible = new Set(sectionVisibility[focus]);
      document.querySelectorAll('#payload-manager-card > .jb-section').forEach(section => {
        if (!visible.has(section.id)) hideElement(section);
      });
    }
    document.getElementById('page-jailbreak')?.setAttribute('data-route-focus', focus);
  }

  function applyReliabilityFocus(focus) {
    if (!focus) return;
    const visibleIds = {
      replication: ['operations-reliability-warning', 'operations-replication-card'],
      monitoring: ['operations-monitoring-card'],
      security: ['operations-sessions-card', 'operations-password-card', 'operations-companion-card', 'operations-claude-control-card'],
    }[focus];
    if (!visibleIds) return;
    const visible = new Set(visibleIds);
    document.querySelectorAll('[data-operations-panel="reliability"] .card[id]').forEach(card => {
      if (!visible.has(card.id)) hideElement(card);
    });
    document.querySelectorAll('[data-operations-panel="reliability"] .operations-two-column').forEach(column => {
      const cards = [...column.querySelectorAll(':scope > .card')];
      if (cards.length && cards.every(card => card.hasAttribute('data-route-hidden'))) hideElement(column);
    });
    document.querySelector('[data-operations-panel="reliability"]')?.setAttribute('data-route-focus', focus);
  }

  function applyTrophyFocus(section) {
    const page = document.getElementById('page-trophies');
    if (!page) return;
    const focus = section || 'library';
    if (page.dataset.trophyFocus === focus) return;
    page.dataset.trophyFocus = focus;
    window.dispatchEvent(new Event('chimera:trophy-focus-changed'));
  }

  function applyRouteFocus(route) {
    if (route.page === 'trophies') return applyTrophyFocus(route.section);
    if (route.page === 'jailbreak') return applyJailbreakFocus(route.focus);
    if (route.page === 'operations' && route.panel === 'reliability') return applyReliabilityFocus(route.focus);
  }

  function activatePage(page) {
    document.querySelectorAll('.page').forEach(element => element.classList.toggle('active', element.id === `page-${page}`));
    const isEmbed = page === 'savemgr';
    document.getElementById('content')?.classList.toggle('embed-page-active', isEmbed);
    if (!isEmbed) {
      const content = document.getElementById('content');
      if (content) content.scrollTop = 0;
    }
    closeMobileNav();
    if (typeof scheduleBackgroundWarm === 'function') scheduleBackgroundWarm(800);
  }

  async function loadEcosystemRoute(route, sequence) {
    await window.ChimeraModuleLoader.ensureForPage('ecosystem');
    if (sequence !== navigationSequence) return;
    await loadEcosystem({ tab: route.tab });
  }

  async function loadOperationsRoute(route, force) {
    if (typeof window.pork.operationsStatus !== 'function') {
      // Reached only by typing the route in the desktop app; the nav entry is hidden there.
      const page = document.getElementById('page-operations');
      if (page) {
        const notice = document.createElement('div'); notice.className = 'operations-empty';
        const text = document.createElement('strong');
        text.textContent = window.t('ecosystem.native.serverOnly', 'Console operations are available in the Chimera server app.');
        notice.append(text); page.replaceChildren(notice);
      }
      return;
    }
    await ensurePageReady('operations', { force: !!force });
    document.querySelectorAll('.operations-tab').forEach(button => {
      const active = button.dataset.operationsTab === route.panel;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll('.operations-panel').forEach(panel => {
      const active = panel.dataset.operationsPanel === route.panel;
      panel.classList.toggle('active', active);
      panel.hidden = !active;
    });
    if (route.panel === 'shadowmount' && typeof loadOperationsShadowMount === 'function') await loadOperationsShadowMount();
    if (route.panel === 'packages' && typeof loadOperationsPackages === 'function') await loadOperationsPackages();
    if (route.panel === 'reliability' && typeof loadOperationsReliability === 'function') await loadOperationsReliability({ focus: route.focus });
    if (route.panel === 'audit' && typeof loadOperationsAudit === 'function') await loadOperationsAudit();
    if (route.panel === 'diagnostics' && typeof loadKlog === 'function') await loadKlog();
  }

  async function hydrateRoute(route, force, sequence) {
    if (route.id === 'home' && force) await loadDashboard({ fresh: true });
    else if (route.page === 'ecosystem') await loadEcosystemRoute(route, sequence);
    else if (route.page === 'operations') await loadOperationsRoute(route, force);
    else {
      if (route.page === 'trophies' && window.chimeraTrophyWorkspace) window.chimeraTrophyWorkspace(consumeGameWorkspaceContext('trophies'));
      await ensurePageReady(route.page, { force: !!force });
    }
  }

  function writeHistory(routeId, mode) {
    const url = routeUrl(routeId);
    if (mode === 'push') window.history.pushState({ chimeraRoute: routeId }, '', url);
    if (mode === 'replace') window.history.replaceState({ chimeraRoute: routeId }, '', url);
  }

  async function navigateRoute(value, options = {}) {
    // The toolbar can open the drawer before the initial history sync finishes.
    if (currentRouteId !== null || options.history !== 'replace') closeJobsDrawer();
    gatedRoute = null;
    const routeId = normalizeRoute(value);
    const route = routeById.get(routeId);
    // A redirected expert link also fixes the address.
    const historyMode = gatedRoute && options.history === 'none' ? 'replace' : options.history ?? 'push';
    // An expert deep link explains the redirect.
    // hashchange and popstate both fire for one link; announce it once.
    if (gatedRoute && typeof showToast === 'function' && Date.now() - gatedNoticeAt > 1000 && (gatedNoticeAt = Date.now())) {
      const wanted = gatedRoute.id;
      const toast = showToast(tr('navigation.expert.gated').replace('{route}', routeLabel(gatedRoute)), 'info', 12000);
      // CH-1903: offer the sign-in for expert access right here, then open the page that was asked for.
      if (toast && !toast.querySelector('[data-expert-grant]')) {
        const grant = document.createElement('button');
        grant.type = 'button'; grant.className = 'btn btn-sm'; grant.dataset.expertGrant = '1';
        grant.textContent = tr('navigation.expert.grant', 'Turn on Expert tools');
        grant.addEventListener('click', async () => {
          grant.disabled = true;
          expertMode = true;
          await syncExpertPermission(true);
          window.dispatchEvent(new CustomEvent('chimera:expert-mode-changed', { detail: { enabled: expertMode } }));
          toast._dismiss?.();
          if (expertMode) navigateRoute(wanted, { history: 'replace', force: true });
        });
        toast.querySelector('.toast-body')?.after(grant);
      }
    }
    if (!route) return;
    if (currentRouteId === routeId && !options.force) {
      closeMobileNav();
      if (historyMode === 'replace') writeHistory(routeId, 'replace');
      return;
    }

    const sequence = ++navigationSequence;
    const returnGame = historyMode === 'none' && window.history.state?.chimeraRoute === routeId && window.history.state.workspaceReturn;
    if (historyMode === 'push' && options.workspaceOrigin && currentRouteId === 'library/games') {
      window.history.replaceState({ ...window.history.state, chimeraRoute: currentRouteId, workspaceReturn: options.workspaceOrigin }, '');
    }
    clearRouteFocus();
    currentRouteId = routeId;
    // A game dialog belongs to the page it was opened on; Back or a sidebar link leaves it behind.
    window.dispatchEvent(new CustomEvent('chimera:route-changed', { detail: { route: routeId } }));
    if (historyMode !== 'none') writeHistory(routeId, historyMode);
    updateSidebar(route);
    updateRouteHeader(route);
    // Disclose deep routes while the page is hidden, so unrelated cards never flash.
    applyRouteFocus(route);
    const serverRequired = contract.requiresServer(route, window.pork);
    activatePage(serverRequired ? null : route.page);
    document.body.setAttribute('data-chimera-route', route.id);
    // CH-1913: after a chosen route change, keyboard and screen-reader users land on the new page title.
    if (historyMode === 'push' && (options.workspaceOrigin || !route.focus && !route.section && !route.panel)) document.getElementById('chimera-route-title')?.focus({ preventScroll: true });

    const refresh = document.getElementById('chimera-route-refresh');
    const availability = document.getElementById('chimera-route-availability');
    if (availability) availability.hidden = true;
    document.getElementById(ROUTE_PREREQUISITE)?.remove(); // created on demand; belongs to the previous route only
    if (refresh) { refresh.disabled = true; refresh.textContent = tr('common.loading', 'Loading…'); }
    try {
      await window.chimeraI18nReady;
      if (sequence !== navigationSequence) return;
      if (serverRequired) {
        if (availability) {
          availability.textContent = tr('navigation.desktop.serverRequired', 'Open this page in the Chimera server app.');
          availability.hidden = false;
        }
        return;
      }
      await hydrateRoute(route, options.force, sequence);
      if (sequence !== navigationSequence) return;
      applyRouteFocus(route);
      if (returnGame) (document.querySelector(`:is(.game-card,.game-row)[data-id="${CSS.escape(returnGame)}"] :is([data-game-detail],[data-action="open"])`) || document.getElementById('chimera-route-title'))?.focus();
    } catch (error) {
      if (sequence !== navigationSequence) return;
      if (typeof isExpectedUnavailable === 'function' && isExpectedUnavailable(error)) {
        console.info(`[navigation] ${route.id} temporarily unavailable: ${error.message}`);
        // A missing or silent PS5 gets the one shared answer with its fix (CH-1902), not the server's own wording.
        const consoleIssue = /PS5|FTP|host|console|CONSOLE_OFFLINE|NOT_CONNECTED|ECONNREFUSED|ETIMEDOUT/i.test(String(error?.message || error));
        if (consoleIssue) await window.ChimeraModuleLoader?.ensureForPage('console-prerequisite').catch(() => null);
        const shared = consoleIssue && typeof consolePrerequisite === 'function' && typeof consolePrerequisiteHost === 'function' && availability
          ? await consolePrerequisite(consolePrerequisiteHost(availability, ROUTE_PREREQUISITE), 'console', { purpose: 'read' }) : null;
        if (sequence !== navigationSequence) return;
        if (availability && (!shared || shared.ready)) {
          availability.textContent = `${tr('navigation.unavailable', 'Unavailable')}: ${friendlyMessage(error?.message || error)}`;
          availability.hidden = false;
        }
      } else {
        console.error(`[navigation] ${route.id}`, error);
        const failure = `${tr('navigation.loadFailed', 'Could not fully load')} ${routeLabel(route)}: ${friendlyMessage(error?.message || error)}`;
        if (availability) {
          availability.textContent = `${failure}. ${tr('navigation.retryHint', 'Use Refresh to retry.')}`;
          availability.hidden = false;
        } else if (typeof showToast === 'function') {
          showToast(failure, 'error', 9000);
        }
      }
    } finally {
      if (sequence === navigationSequence && refresh) { refresh.disabled = false; refresh.innerHTML = `↻ <span data-i18n="common.refresh">${escapeText(tr('common.refresh', 'Refresh'))}</span>`; }
    }
  }

  function openCommandPalette() {
    const overlay = document.getElementById('chimera-command-overlay');
    if (!overlay) return;
    document.body.classList.add('chimera-modal-open');
    const input = document.getElementById('chimera-command-input');
    input.value = '';
    document.getElementById('chimera-command-clear')?.setAttribute('hidden', '');
    renderCommandResults('');
    if (typeof openAccessibleDialog === 'function') openAccessibleDialog(overlay, input);
    else { overlay.hidden = false; requestAnimationFrame(() => input.focus()); }
  }

  function closeCommandPalette() {
    const overlay = document.getElementById('chimera-command-overlay');
    if (!overlay || overlay.hidden) return;
    clearTimeout(commandSearchTimer);
    commandSearchSequence++;
    const input = document.getElementById('chimera-command-input');
    input?.removeAttribute('aria-activedescendant');
    input?.setAttribute('aria-expanded', 'false');
    if (typeof closeAccessibleDialog === 'function') closeAccessibleDialog(overlay);
    else if (overlay) overlay.hidden = true;
    if (document.getElementById('chimera-jobs-overlay')?.hidden !== false) document.body.classList.remove('chimera-modal-open');
  }

  function routeMatches(route, query) {
    const group = groupById.get(route.group);
    return [route.label, routeLabel(route), route.description, routeDescription(route), route.id, group?.label, groupLabel(group), ...(route.keywords || []), tr(`navigation.searchWords.${route.id}`, '')].join(' ').toLocaleLowerCase(activeLocale()).includes(query);
  }

  function commandRouteMarkup(routes) {
    if (!routes.length) return '';
    return commandOptionGroup('navigation.search.features', routes.map(route => {
      const group = groupById.get(route.group);
      return `<div class="chimera-command-result" id="command-option-route-${escapeText(route.id)}" role="option" aria-selected="false" data-command-route="${escapeText(route.id)}"><span class="chimera-command-result-icon">${icon(group.icon)}</span><span><strong>${escapeText(routeLabel(route))}</strong><small>${escapeText(groupLabel(group))} · ${escapeText(routeDescription(route))}</small></span><span class="chimera-command-arrow" aria-hidden="true">↵</span></div>`;
    }));
  }

  function commandGameMarkup(games) {
    if (!games.length) return '';
    return commandOptionGroup('navigation.groups.library', games.map(game => {
      const name = game.prospero_name || game.title || game.game_id;
      return `<div class="chimera-command-result" id="command-option-game-${escapeText(game.id ?? game.game_id)}" role="option" aria-selected="false" data-command-game="${escapeText(game.game_id)}" data-command-title="${escapeText(game.id)}"><span class="chimera-command-game-cover">${game.prospero_icon_url ? `<img src="${escapeText(game.prospero_icon_url)}" alt="" loading="lazy"/>` : '◫'}</span><span><strong>${escapeText(name)}</strong><small>${escapeText(game.game_id)}${game.prospero_publisher ? ` · ${escapeText(game.prospero_publisher)}` : ''}</small></span><span class="chimera-command-arrow" aria-hidden="true">↵</span></div>`;
    }));
  }

  function commandOptionGroup(key, options) {
    const label = escapeText(tr(key));
    return `<div role="group" aria-label="${label}"><div class="chimera-command-section-label" aria-hidden="true">${label}</div>${options.join('')}</div>`;
  }

  function recentCommandQueries() {
    try {
      const value = JSON.parse(chimeraPreferences.getItem('chimera.search.recent') || '[]');
      return Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.trim()).slice(0, 6) : [];
    } catch (_) { return []; }
  }

  function rememberCommandQuery(value) {
    const query = String(value || '').trim();
    if (query.length < 2) return;
    const recent = [query, ...recentCommandQueries().filter(item => item.toLocaleLowerCase(activeLocale()) !== query.toLocaleLowerCase(activeLocale()))].slice(0, 6);
    chimeraPreferences.setItem('chimera.search.recent', JSON.stringify(recent));
  }

  function recentCommandMarkup() {
    const recent = recentCommandQueries();
    if (!recent.length) return '';
    return `<div class="chimera-command-section-label">${escapeText(tr('navigation.search.recent'))}</div><div class="chimera-command-recent">${recent.map(query => `<button type="button" data-command-query="${escapeText(query)}">${escapeText(query)}</button>`).join('')}</div>`;
  }

  function selectCommandOption(options, active) {
    const input = document.getElementById('chimera-command-input');
    for (const option of options) {
      option.classList.toggle('selected', option === active);
      option.setAttribute('aria-selected', String(option === active));
    }
    input.setAttribute('aria-expanded', String(Boolean(active)));
    if (active) input.setAttribute('aria-activedescendant', active.id);
    else input.removeAttribute('aria-activedescendant');
  }

  function paintCommandOptions(results, html, previous) {
    results.innerHTML = html;
    const options = [...results.querySelectorAll('.chimera-command-result')];
    results.hidden = !options.length;
    selectCommandOption(options, options.find(option => option.id === previous) || options[0]);
  }

  function updateCommandStatus(message, busy = false) {
    const results = document.getElementById('chimera-command-results');
    const status = document.getElementById('chimera-command-status');
    if (results) results.setAttribute('aria-busy', String(busy));
    if (status) status.textContent = message;
  }

  async function getCommandGames(query = '') {
    const cacheKey = String(query || '').trim().toLocaleLowerCase(activeLocale());
    if (commandGameCache?.key === cacheKey && Date.now() - commandGameCacheAt < 60_000) return commandGameCache.games;
    if (commandGamePending.has(cacheKey)) return commandGamePending.get(cacheKey);
    const epoch = commandCacheEpoch;
    const pending = window.pork.listLibraryTitles({ search: cacheKey, limit: 24 }).then(result => {
      const games = window.chimeraLibraryModel.items(result);
      if (epoch === commandCacheEpoch) {
        commandGameCache = { key: cacheKey, games };
        commandGameCacheAt = Date.now();
      }
      return games;
    }).finally(() => { if (commandGamePending.get(cacheKey) === pending) commandGamePending.delete(cacheKey); });
    commandGamePending.set(cacheKey, pending);
    if (commandGamePending.size > 8) commandGamePending.delete(commandGamePending.keys().next().value);
    return pending;
  }

  function renderCommandResults(value) {
    const results = document.getElementById('chimera-command-results');
    if (!results) return;
    const query = String(value || '').trim().toLocaleLowerCase(activeLocale());
    const sequence = ++commandSearchSequence;
    clearTimeout(commandSearchTimer);
    const previous = document.getElementById('chimera-command-input')?.getAttribute('aria-activedescendant');
    const clearButton = document.getElementById('chimera-command-clear');
    if (clearButton) clearButton.hidden = !query;
    const availableRoutes = contract.routes.filter(route => (expertMode || !route.expert) && routeAvailable(route));
    const routes = (query ? availableRoutes.filter(route => routeMatches(route, query)) : availableRoutes.filter(route => ['home', 'library/games', 'console/status', 'payloads/installed', 'protection/saves', 'settings/general'].includes(route.id))).slice(0, 12);
    const recent = document.getElementById('chimera-command-recent');
    recent.innerHTML = query ? '' : recentCommandMarkup();
    recent.hidden = !recent.innerHTML;
    paintCommandOptions(results, commandRouteMarkup(routes), previous);
    if (query.length < 2) {
      updateCommandStatus(query
        ? `${routes.length} ${tr('navigation.search.featuresLower')} · ${tr('navigation.search.oneMore')}`
        : `${routes.length} ${tr('navigation.search.quickRoutes')}`);
      return;
    }
    updateCommandStatus(`${routes.length} ${tr('navigation.search.featuresLower')} · ${tr('navigation.search.searchingGames')}`, true);
    commandSearchTimer = setTimeout(() => searchCommandGames({ results, routes, query, sequence, previous }), 180);
  }

  async function searchCommandGames({ results, routes, query, sequence, previous }) {
    try {
      const games = (await getCommandGames(query)).filter(game => [game.prospero_name, game.title, game.game_id, game.prospero_publisher].filter(Boolean).join(' ').toLocaleLowerCase(activeLocale()).includes(query)).slice(0, 8);
      if (sequence !== commandSearchSequence) return;
      const active = document.getElementById('chimera-command-input')?.getAttribute('aria-activedescendant');
      paintCommandOptions(results, commandRouteMarkup(routes) + commandGameMarkup(games), active || previous);
      const count = routes.length + games.length;
      updateCommandStatus(count ? `${count} ${tr('navigation.search.results')}` : tr('navigation.search.noMatches'));
    } catch (_) {
      if (sequence === commandSearchSequence) updateCommandStatus(routes.length
        ? `${routes.length} ${tr('navigation.search.featuresLower')} · ${tr('navigation.search.gamesUnavailableShort')}`
        : tr('navigation.search.gamesUnavailable'));
    }
  }

  async function activateCommandResult(button) {
    if (!button) return;
    rememberCommandQuery(document.getElementById('chimera-command-input')?.value);
    closeCommandPalette();
    if (button.dataset.commandRoute) return navigateRoute(button.dataset.commandRoute);
    if (button.dataset.commandGame) {
      await navigateRoute('library/games');
      if (typeof openModal === 'function') await openModal(button.dataset.commandGame, Number(button.dataset.commandTitle));
    }
  }

  function moveCommandSelection(direction) {
    const buttons = [...document.querySelectorAll('#chimera-command-results .chimera-command-result')];
    if (!buttons.length) return;
    const current = buttons.findIndex(button => button.classList.contains('selected'));
    const next = buttons[(current + direction + buttons.length) % buttons.length];
    selectCommandOption(buttons, next);
    next.scrollIntoView({ block: 'nearest' });
  }

  function transferStatusLabel(status) {
    const fallback = {
      queued: 'Queued', active: 'Active', done: 'Completed', error: 'Error',
      cancelled: 'Cancelled', interrupted: 'Interrupted', retrying: 'Retry scheduled',
    }[status] || status || 'Unknown';
    return tr(`navigation.jobs.status.${status || 'unknown'}`, fallback);
  }

  // CH-1934: the drawer lists every kind of work from the server's activity model; the desktop app,
  // which has no such command, keeps the transfer list.
  let currentActivity = null, drawerCycle = null, drawerOpened = false, transferRevision = 0;
  const retries = new Map();
  function drawerStatus(section, key) {
    const status = document.getElementById(`chimera-${section}-status`);
    status.dataset.i18n = key || '';
    status.textContent = key ? tr(key) : '';
    status.hidden = !key;
  }
  function refreshActivity(cycle = drawerCycle) {
    if (!cycle || cycle.activity || typeof window.pork?.activityList !== 'function') return cycle?.activity;
    cycle.activity = Promise.resolve().then(() => window.pork.activityList()).then(value => {
      if (drawerCycle !== cycle) return;
      currentActivity = value;
      cycle.activityFailed = false;
      renderJobs();
    }).catch(() => {
      if (drawerCycle === cycle) cycle.activityFailed = true;
    }).finally(() => {
      cycle.activity = null;
      if (drawerCycle === cycle) updateWorkStatus(cycle);
    });
    return cycle.activity;
  }
  function updateWorkStatus(cycle) {
    drawerStatus('work', cycle.activityFailed || cycle.transferFailed ? 'navigation.actionCenter.workFailed'
      : (cycle.transferPending || cycle.activity) && !currentActivity ? 'common.loading' : null);
  }
  function retryButton(id, label) {
    const state = retries.get(String(id));
    return `${state === 'failed' ? `<small role="status">${escapeText(tr('navigation.actionCenter.retryFailed'))}</small>` : ''}<button class="btn btn-sm" type="button" data-job-retry="${escapeText(id)}"${state === 'pending' ? ' disabled' : ''}>${escapeText(tr(label))}</button>`;
  }
  let selectedActivityId = null, clearingActivity = false, activityDetailHtml = '';
  async function clearActivityHistory() {
    if (clearingActivity || typeof window.pork?.activityClearHistory !== 'function') return false;
    clearingActivity = true;
    renderJobs();
    try {
      if (!await showConfirm(tr('navigation.activity.clearConfirm', 'Clear task history?'))) return false;
      await window.pork.activityClearHistory();
      if (drawerCycle?.activity) await drawerCycle.activity;
      await refreshActivity();
      window.dispatchEvent(new Event('chimera:activity-cleared'));
      return true;
    } catch (error) {
      showToast(friendlyMessage(error.message), 'error');
      return false;
    } finally {
      clearingActivity = false;
      renderJobs();
    }
  }
  function activitySize(item) {
    const parts = [];
    const formatBytes = typeof fmt === 'function' ? fmt : String;
    if (item.bytesDone && !item.bytesTotal) parts.push(tr('navigation.activity.checked', '{size} checked').replace('{size}', formatBytes(item.bytesDone)));
    if (item.bytesTotal) parts.push(`${formatBytes(item.bytesDone || 0)} / ${formatBytes(item.bytesTotal)}`);
    if (item.secondsLeft > 0) parts.push(tr('navigation.activity.left', '{time} left').replace('{time}', item.secondsLeft >= 3600 ? `${Math.floor(item.secondsLeft / 3600)} h ${Math.round((item.secondsLeft % 3600) / 60)} min` : item.secondsLeft >= 60 ? `${Math.round(item.secondsLeft / 60)} min` : `${Math.round(item.secondsLeft)} s`));
    return parts.join(' · ');
  }
  function activityOpenButton(item) {
    const target = item.kind === 'summary' ? `data-route="${escapeText(item.route)}" data-games-filter="${escapeText(item.filter)}"` : `data-activity-open="${escapeText(item.id)}"`;
    return `<button class="btn btn-sm" type="button" ${target}>${escapeText(tr('navigation.activity.open', 'Open'))}</button>`;
  }
  function activityHtml(item, fullPage = false) {
    const state = tr(`navigation.activity.state.${item.state}`, item.state);
    const action = item.actions.find(name => name === 'retry' || name === 'continue');
    const percent = Number.isFinite(item.percent) ? item.percent : null;
    const step = item.kind === 'ps5-install' && item.step ? tr('navigation.activity.step').replace('{index}', String(item.step.index + 1)).replace('{count}', String(item.step.count)) : '';
    const icon = item.iconUrl ? `<img class="chimera-job-icon" src="${escapeText(item.iconUrl)}" alt="" loading="lazy" decoding="async">` : `<span class="chimera-job-icon is-empty" aria-hidden="true">${escapeText(String(item.name || item.title || '?').trim().slice(0, 1).toUpperCase())}</span>`;
    const selected = !fullPage && item.id === selectedActivityId;
    const transfer = item.kind === 'transfer';
    const retry = (fullPage || selected) && transfer && action
      ? retryButton(item.sourceId, action === 'continue' ? 'navigation.activity.continue' : 'navigation.jobs.retry')
      : '';
    const cancel = fullPage && transfer && item.actions.includes('cancel') ? `<button type="button" class="btn btn-sm btn-cancel-transfer" data-job-id="${escapeText(item.sourceId)}">${escapeText(tr('common.cancel', 'Cancel'))}</button>` : '';
    const related = selected && item.actions.includes('open') ? `<button class="btn btn-sm" type="button" data-route="${escapeText(item.route)}">${escapeText(tr('navigation.activity.related', 'Related screen'))}</button>` : '';
    const button = selected ? retry + related : fullPage ? `<div>${activityOpenButton(item)}${retry}${cancel}</div>` : activityOpenButton(item);
    return `<article class="chimera-job chimera-job-${escapeText(item.state)}" data-activity-id="${escapeText(item.id)}">${icon}<div class="chimera-job-copy"><strong>${escapeText(item.title)}</strong><span>${escapeText([state, step, activitySize(item)].filter(Boolean).join(' · '))}</span>${percent !== null && item.state !== 'done' ? `<div class="chimera-job-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}"><span style="width:${percent}%"></span></div>` : ''}${item.error ? `<small>${escapeText(item.error.plain)} ${escapeText(item.error.next)}</small><details><summary>${escapeText(tr('navigation.activity.details', 'Details'))}</summary><code>${escapeText(item.error.technical)}</code></details>` : ''}</div>${percent !== null && item.state !== 'done' ? `<b class="chimera-job-percent">${Math.round(percent)}%</b>` : ''}${button}</article>`;
  }
  function activeJobCount() {
    return Number(currentActivity?.counts?.running ?? currentTransferState.activeCount ?? 0);
  }
  function queuedJobCount() {
    return Number(currentActivity?.counts?.queued ?? currentTransferState.queuedCount ?? 0);
  }
  function renderJobBadges() {
    const total = activeJobCount() + queuedJobCount() + currentActionCount;
    for (const id of ['chimera-job-count', 'chimera-companion-count']) {
      const badge = document.getElementById(id);
      if (badge) {
        badge.hidden = total === 0;
        badge.textContent = String(total);
      }
    }
  }
  function renderJobs(stateValue) {
    currentTransferState = stateValue || currentTransferState;
    const transfers = Number(currentTransferState.activeCount || 0) + Number(currentTransferState.queuedCount || 0);
    const active = activeJobCount();
    const queued = queuedJobCount();
    const homeTransferTruth = document.getElementById('home-truth-transfers');
    if (homeTransferTruth) {
      homeTransferTruth.textContent = active
        ? `${active} ${tr('navigation.jobs.active')}`
        : queued
          ? `${queued} ${tr('navigation.jobs.queued')}`
          : currentTransferState.paused
            ? tr('home.ledger.paused', 'Paused')
            : tr('home.ledger.noWork', 'Nothing running');
    }
    renderJobBadges();
    document.querySelector('.chimera-jobs-pulse')?.classList.toggle('active', active > 0);
    const summary = document.getElementById('chimera-jobs-summary');
    const list = document.getElementById('chimera-jobs-list');
    if (summary) summary.innerHTML = `<div><strong>${active}</strong><span>${escapeText(tr('navigation.jobs.active'))}</span></div><div><strong>${queued}</strong><span>${escapeText(tr('navigation.jobs.queued'))}</span></div><div><strong>${escapeText(currentTransferState.paused ? tr('common.yes', 'Yes') : tr('common.no', 'No'))}</strong><span>${escapeText(tr('navigation.jobs.paused'))}</span></div>`;
    // CH-1903: pause, resume and retry have a named place here; the queue is the summary above.
    const pause = document.getElementById('chimera-jobs-pause');
    if (pause) {
      pause.hidden = !transfers && !currentTransferState.paused;
      pause.dataset.paused = currentTransferState.paused ? '1' : '';
      pause.textContent = currentTransferState.paused ? tr('navigation.jobs.resumeAll') : tr('navigation.jobs.pauseAll');
    }
    if (!list) return;
    const clear = document.getElementById('chimera-jobs-clear');
    if (clear) {
      clear.hidden = typeof window.pork?.activityClearHistory !== 'function' || !currentActivity?.clearable || Boolean(selectedActivityId);
      clear.disabled = clearingActivity;
    }
    if (currentActivity) {
      if (selectedActivityId) {
        const selected = currentActivity.items.find(item => item.id === selectedActivityId);
        const back = `<button class="btn btn-sm" type="button" data-activity-back>${escapeText(tr('navigation.activity.back', 'Back to tasks'))}</button>`;
        const markup = back + (selected ? activityHtml(selected) : `<p role="status">${escapeText(tr('navigation.activity.unavailable', 'Task unavailable'))}</p>`);
        if (markup !== activityDetailHtml) list.innerHTML = activityDetailHtml = markup;
        return;
      }
      activityDetailHtml = '';
      list.innerHTML = currentActivity.items.length ? currentActivity.items.slice(0, 20).map(item => activityHtml(item)).join('') : `<div class="chimera-drawer-empty"><strong>${escapeText(tr('navigation.activity.emptyTitle', 'Nothing is running'))}</strong></div>`;
      return;
    }
    const jobs = (currentTransferState.jobs || []).filter(job => job.status !== 'cancelled').slice(-20).reverse();
    list.innerHTML = jobs.length ? jobs.map(job => {
      const progress = Math.max(0, Math.min(100, Number(job.progress?.percent || (job.status === 'done' ? 100 : 0))));
      return `<article class="chimera-job chimera-job-${escapeText(job.status)}"><div><strong>${escapeText(job.label || job.progress?.file || 'Transfer')}</strong><span>${escapeText(transferStatusLabel(job.status))}${job.progress?.file ? ` · ${escapeText(job.progress.file)}` : ''}</span></div><b>${Math.round(progress)}%</b><div class="chimera-job-progress"><span style="width:${progress}%"></span></div>${job.error ? `<small>${escapeText(job.error)}</small>` : ''}${job.retryable && ['error', 'failed', 'interrupted'].includes(job.status) ? retryButton(job.id, 'navigation.jobs.retry') : ''}</article>`;
    }).join('') : `<div class="chimera-drawer-empty"><strong>${escapeText(tr('navigation.jobs.emptyTitle', 'No transfers'))}</strong></div>`;
  }

  function actionRoute(action = {}) {
    if (action.tab) return contract.routes.find(route => route.page === 'ecosystem' && route.tab === action.tab)?.id || 'console/status';
    if (action.panel) return contract.routes.find(route => route.page === 'operations' && route.panel === action.panel)?.id || 'settings/automation';
    return contract.legacyAliases[action.page] || (routeById.has(action.page) ? action.page : 'console/status');
  }

  function healthActionButton(alert, label) {
    const metadata = alert.id === 'game-metadata', backup = alert.id === 'backup-coverage';
    const route = metadata ? 'settings/general' : backup ? 'library/games' : actionRoute(alert.action);
    const target = metadata ? ' data-focus-target="btn-refresh-all-meta"' : backup ? ' data-games-filter="not_backed"' : '';
    return `<button type="button" class="btn btn-sm" data-route="${escapeText(route)}"${target}>${escapeText(label)}</button>`;
  }

  function renderActions(packet) {
    if (packet) lastActionPacket = packet;
    packet ||= lastActionPacket;
    const list = document.getElementById('chimera-action-list');
    if (!list) return;
    const report = packet?.report || null;
    if (packet?.recovery) lastRecovery = packet.recovery;
    const recovery = lastRecovery;
    const pending = Number(recovery?.pendingCount || 0), unknown = Number(recovery?.unknownCount || 0);
    const recoveryTitle = tr('navigation.recovery.title');
    const recoveryDetail = tr('navigation.recovery.detail');
    const recoveryHtml = (recovery?.items || []).map(item => `<article class="chimera-action chimera-action-warning"><span class="chimera-action-dot" aria-hidden="true"></span><div><strong>${escapeText(recoveryTitle)}</strong><span>${escapeText(item.titleId)} · ${escapeText(tr('navigation.recovery.trophy', 'trophy'))} ${escapeText(item.trophyId)}. ${escapeText(recoveryDetail)}</span></div><button class="btn btn-sm" data-route="trophies/library" data-recovery-operation="${escapeText(item.operationId)}">${escapeText(tr('common.open', 'Open'))}</button></article>`).join('');
    const banner = document.getElementById('chimera-recovery-attention');
    if (banner) {
      banner.hidden = !pending && !unknown;
      banner.innerHTML = `<strong>${escapeText(recoveryTitle)} · ${pending + unknown}</strong><span>${escapeText(unknown ? tr('navigation.recovery.unknown') : recoveryDetail)}</span><button class="btn btn-sm" data-route="trophies/library" ${recovery?.items?.[0] ? `data-recovery-operation="${escapeText(recovery.items[0].operationId)}"` : ''}>${escapeText(tr('common.open', 'Open'))}</button>`;
    }
    const allAlerts = (report?.alerts || []).filter(alert => !alert.acknowledged);
    const alerts = allAlerts.slice(0, 12);
    currentActionCount = allAlerts.length + pending + unknown;
    renderJobBadges();
    if (!report) {
      list.innerHTML = recoveryHtml || `<div class="chimera-drawer-empty"><strong>${escapeText(tr('navigation.actionCenter.notScanned', 'No health scan yet'))}</strong></div>`;
      return;
    }
    list.innerHTML = recoveryHtml + (alerts.length ? alerts.map(alert => {
      const count = String(alert.title || '').match(/\d+(?:\/\d+)?/)?.[0] || '';
      const values = { count };
      const translatedTitle = window.tf?.(`navigation.alerts.${alert.id}.title`, alert.title, values) || alert.title;
      const translatedDetail = window.tf?.(`navigation.alerts.${alert.id}.detail`, alert.detail, values) || alert.detail;
      return `
      <article class="chimera-action chimera-action-${escapeText(alert.severity)}">
        <span class="chimera-action-dot" aria-hidden="true"></span>
        <div><strong>${escapeText(translatedTitle)}</strong><span>${escapeText(translatedDetail)}</span></div>
        <button class="btn btn-sm" type="button" data-route="${escapeText(actionRoute(alert.action || {}))}">${escapeText(tr('common.open', 'Open'))}</button>
      </article>`;
    }).join('') : currentActionCount ? '' : `<div class="chimera-action-clear"><span aria-hidden="true">✓</span><div><strong>${escapeText(tr('navigation.actionCenter.clear'))}</strong><span>${escapeText(tr('navigation.actionCenter.clearDetail'))}</span></div></div>`);
  }

  function openJobsDrawer() {
    const overlay = document.getElementById('chimera-jobs-overlay');
    if (!overlay?.hidden) return;
    drawerOpened = true;
    const cycle = drawerCycle = { transferPending: true };
    const revision = transferRevision;
    document.body.classList.add('chimera-modal-open');
    const closeButton = overlay.querySelector('[data-jobs-close]');
    if (typeof openAccessibleDialog === 'function') openAccessibleDialog(overlay, closeButton);
    else { overlay.hidden = false; requestAnimationFrame(() => closeButton?.focus()); }
    renderJobs();
    updateWorkStatus(cycle);
    drawerStatus('health', lastActionPacket ? null : 'common.loading');
    Promise.resolve().then(() => window.pork.transferState()).then(value => {
      if (drawerCycle === cycle && transferRevision === revision) renderJobs(value);
    }).catch(() => { cycle.transferFailed = true; }).finally(() => {
      cycle.transferPending = false;
      if (drawerCycle === cycle) updateWorkStatus(cycle);
    });
    Promise.resolve().then(() => window.pork.ecosystemHealthLatest?.()).then(value => {
      if (drawerCycle !== cycle) return;
      renderActions(value);
      drawerStatus('health', null);
    }).catch(() => {
      if (drawerCycle === cycle) drawerStatus('health', 'navigation.actionCenter.healthFailed');
    });
    refreshActivity(cycle);
    if (cycle.activity) cycle.timer = setInterval(() => refreshActivity(cycle), 3000);
  }

  // A closed overlay is left alone: closing it again moved focus inside whatever dialog was open (2026-11-20).
  function closeJobsDrawer() {
    const overlay = document.getElementById('chimera-jobs-overlay');
    if (!overlay || overlay.hidden) return;
    clearInterval(drawerCycle?.timer);
    drawerCycle = null;
    selectedActivityId = null;
    if (typeof closeAccessibleDialog === 'function') closeAccessibleDialog(overlay);
    else if (overlay) overlay.hidden = true;
    if (document.getElementById('chimera-command-overlay')?.hidden !== false) document.body.classList.remove('chimera-modal-open');
  }

  function openAboutDialog() {
    const overlay = document.getElementById('chimera-about-overlay');
    if (!overlay) return;
    const closeButton = overlay.querySelector('[data-about-close]');
    if (typeof openAccessibleDialog === 'function') openAccessibleDialog(overlay, closeButton);
    else { overlay.hidden = false; requestAnimationFrame(() => closeButton?.focus()); }
  }

  function closeAboutDialog() {
    const overlay = document.getElementById('chimera-about-overlay');
    if (!overlay || overlay.hidden) return;
    if (typeof closeAccessibleDialog === 'function') closeAccessibleDialog(overlay);
    else if (overlay) overlay.hidden = true;
  }

  function bindEvents() {
    document.addEventListener('click', async event => {
      const activityTarget = event.target.closest('[data-activity-open]');
      if (activityTarget) {
        const id = activityTarget.dataset.activityOpen;
        if (document.getElementById('chimera-jobs-overlay')?.hidden) { await openJobsDrawer(); await refreshActivity(); }
        const item = currentActivity?.items.find(entry => entry.id === id);
        const opensWorkspace = item?.gameId && ['ps5-package', 'ps5-install'].includes(item.kind);
        if (opensWorkspace) {
          closeJobsDrawer();
          try {
            await window.ChimeraModuleLoader.ensureForPage('games');
            const opened = await window.openInstallModal(item.gameId, item.kind === 'ps5-install' ? 'pfs' : 'build', item.packageSetId ?? undefined, undefined, false, item.sourceId);
            if (opened !== false) return;
          } catch (error) { showToast(friendlyMessage(error.message), 'error'); }
          await openJobsDrawer();
        }
        selectedActivityId = id;
        renderJobs();
        document.querySelector('[data-activity-back]')?.focus();
        return;
      }
      if (event.target.closest('[data-activity-back]')) {
        const id = selectedActivityId;
        selectedActivityId = null;
        renderJobs();
        (document.querySelector(`#chimera-jobs-list [data-activity-open="${CSS.escape(id)}"]`) || document.querySelector('[data-jobs-close]'))?.focus();
        return;
      }
      if (event.target.closest('#chimera-jobs-clear')) {
        if (await clearActivityHistory()) document.querySelector('[data-jobs-close]')?.focus();
        return;
      }
      const routeTarget = event.target.closest('[data-route]');
      if (routeTarget) {
        window.ChimeraRecoveryOperation = routeTarget.dataset.recoveryOperation || null;
        event.preventDefault();
        closeCommandPalette();
        closeJobsDrawer();
        closeAboutDialog();
        await navigateRoute(routeTarget.dataset.route, { force: Boolean(routeTarget.dataset.recoveryOperation) });
        if (routeTarget.dataset.gamesFilter) document.querySelector(`.fbtn[data-filter="${routeTarget.dataset.gamesFilter}"]`)?.click();
        if (routeTarget.dataset.recoveryOperation) window.dispatchEvent(new Event('chimera:recovery-selected'));
        const focusTarget = routeTarget.dataset.focusTarget
          ? document.getElementById(routeTarget.dataset.focusTarget)
          : null;
        if (focusTarget) {
          const card = focusTarget.closest('.card[data-settings-filter-hidden]');
          const jump = document.getElementById('chimera-settings-jump');
          if (card?.id && jump) { jump.value = card.id; jump.dispatchEvent(new Event('change')); }
          focusTarget.scrollIntoView({
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
            block: 'center',
          });
          requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
        }
        return;
      }
      const groupToggle = event.target.closest('[data-group-toggle]');
      if (groupToggle) {
        const groupId = groupToggle.dataset.groupToggle;
        setExpandedGroup(groupId, !expandedGroups.has(groupId));
      }
      const commandResult = event.target.closest('[data-command-route], [data-command-game]');
      if (commandResult) activateCommandResult(commandResult);
      const commandQuery = event.target.closest('[data-command-query]');
      if (commandQuery) {
        const input = document.getElementById('chimera-command-input');
        if (input) {
          input.value = commandQuery.dataset.commandQuery;
          renderCommandResults(input.value);
          input.focus();
        }
      }
      if (event.target.closest('[data-command-close]') || event.target.id === 'chimera-command-overlay') closeCommandPalette();
      if (event.target.closest('[data-jobs-close]') || event.target.id === 'chimera-jobs-overlay') closeJobsDrawer();
      const retry = event.target.closest('[data-job-retry]');
      if (retry && typeof window.pork?.transferRetry === 'function') {
        const id = retry.dataset.jobRetry;
        if (retries.get(id) === 'pending') return;
        retries.set(id, 'pending');
        retry.disabled = true;
        try {
          await window.pork.transferRetry(id);
          retries.delete(id);
          refreshActivity();
        } catch {
          retries.set(id, 'failed');
          if (!drawerCycle) {
            retry.disabled = false;
            showToast?.(tr('navigation.actionCenter.retryFailed'), 'error');
          }
        }
        if (drawerCycle) {
          const restoreFocus = document.activeElement === document.body;
          renderJobs();
          if (restoreFocus) document.querySelector(`[data-job-retry="${CSS.escape(id)}"]`)?.focus();
        }
      }
      if (event.target.id === 'chimera-jobs-pause') {
        const resume = event.target.dataset.paused === '1';
        Promise.resolve(resume ? window.pork?.transferResume?.() : window.pork?.transferPause?.()).then(state => state && renderJobs(state)).catch(error => showToast?.(friendlyMessage(error.message), 'error'));
      }
      if (event.target.closest('[data-about-close]') || event.target.id === 'chimera-about-overlay') closeAboutDialog();
    });

    document.getElementById('chimera-command-open')?.addEventListener('click', openCommandPalette);
    document.getElementById('chimera-jobs-open')?.addEventListener('click', openJobsDrawer);
    document.getElementById('chimera-companion-actions')?.addEventListener('click', openJobsDrawer);
    document.getElementById('chimera-companion-more')?.addEventListener('click', () => document.getElementById('mobile-nav-toggle')?.click());
    document.getElementById('chimera-route-refresh')?.addEventListener('click', () => navigateRoute(currentRouteId, { history: 'none', force: true }));
    document.getElementById('chimera-expert-mode')?.addEventListener('change', async event => {
      event.target.disabled = true;
      setStatus(tr('navigation.expert.pending', 'Checking expert access…'));
      expertMode = event.target.checked;
      await syncExpertPermission(true);
      event.target.disabled = false;
      if (expertMode) setStatus(tr('navigation.expert.enabledDevice'), 'ok');
      window.dispatchEvent(new CustomEvent('chimera:expert-mode-changed', {
        detail: { enabled: expertMode },
      }));
      if (!expertMode && routeById.get(currentRouteId)?.expert) navigateRoute(currentRouteId, { history: 'replace', force: true });
    });
    document.getElementById('chimera-command-input')?.addEventListener('input', event => renderCommandResults(event.target.value));
    document.getElementById('chimera-command-clear')?.addEventListener('click', () => {
      const input = document.getElementById('chimera-command-input');
      if (!input) return;
      input.value = '';
      renderCommandResults('');
      input.focus();
    });
    document.getElementById('chimera-command-input')?.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); moveCommandSelection(event.key === 'ArrowDown' ? 1 : -1); }
      if (event.key === 'Enter') { event.preventDefault(); activateCommandResult(document.getElementById(event.target.getAttribute('aria-activedescendant'))); }
    });
    document.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); openCommandPalette(); }
    });
    const syncFromLocation = () => navigateRoute(window.location.hash, { history: 'none' });
    window.addEventListener('popstate', syncFromLocation);
    window.addEventListener('hashchange', syncFromLocation);
    // The skip link must not touch the hash router: it only moves focus to the page content.
    document.getElementById('chimera-skip-link')?.addEventListener('click', event => { event.preventDefault(); document.getElementById('content')?.focus(); });
    window.addEventListener('chimera:language-changed', () => {
      localizeSidebar();
      const route = routeById.get(currentRouteId);
      if (route) updateRouteHeader(route);
      const input = document.getElementById('chimera-command-input');
      if (input && document.getElementById('chimera-command-overlay')?.hidden === false) renderCommandResults(input.value);
      renderJobs(currentTransferState);
      renderActions(lastActionPacket);
    });
    window.pork?.on?.('transfer:update', value => { transferRevision++; renderJobs(value); refreshActivity(); });
    window.pork?.on?.('game-updates:progress', () => refreshActivity());
    window.addEventListener('chimera:recovery-changed', () => window.pork?.ecosystemHealthLatest?.().then(renderActions).catch(() => {}));
  }

  mountSidebar();
  mountShell();
  mountCompanionDock();
  mountHomeCommandCenter();
  mountSettingsNavigator();
  bindEvents();
  window.chimeraOpenAbout = openAboutDialog;

  const compatibleNavigate = page => navigateRoute(contract.legacyAliases[page] || page);
  navigate = compatibleNavigate;
  window.navigate = compatibleNavigate;
  window.chimeraNavigate = navigateRoute;
  window.chimeraHealthAction = healthActionButton;
  window.chimeraClearActivityHistory = clearActivityHistory;
  window.chimeraActivityHtml = activityHtml;
  window.chimeraNavigationContract = contract;

  syncExpertPermission().then(() => {
    const initialRoute = routeFromLocation();
    const initialGroup = routeById.get(initialRoute)?.group;
    if (initialGroup && initialGroup !== 'home') expandedGroups.add(initialGroup);
    localizeSidebar();
    requestAnimationFrame(() => navigateRoute(window.location.hash || initialRoute, { history: 'replace' }));
  });
  window.pork?.transferState?.().then(value => { if (!drawerOpened && !transferRevision) renderJobs(value); }).catch(() => {});
  window.pork?.ecosystemHealthLatest?.().then(value => { if (!drawerOpened) renderActions(value); }).catch(() => {});
})();
