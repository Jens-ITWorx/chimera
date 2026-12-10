'use strict';

// Preference persistence is optional; unavailable browser storage must not stop the app.
const chimeraPreferences = (() => {
  const memory = new Map(); let storage = null, failure = null;
  const unavailable = error => ['SecurityError','QuotaExceededError','NS_ERROR_DOM_QUOTA_REACHED'].includes(error?.name) || [22,1014].includes(error?.code);
  try { storage = globalThis.localStorage || null; } catch (error) { if (!unavailable(error)) throw error; failure = error.name; }
  const remember = (key,value) => { if (String(value).length > 32768) return; memory.delete(key); memory.set(key,value === null ? null : String(value)); if (memory.size > 128) memory.delete(memory.keys().next().value); };
  if (typeof window.addEventListener === 'function') window.addEventListener('storage', event => { if (event.storageArea === storage) { if (event.key === null) memory.clear(); else memory.delete(event.key); } });
  return Object.freeze({
    getItem(key) { if (memory.has(key)) return memory.get(key); try { const value = storage?.getItem(key) ?? null; if (value !== null) remember(key,value); return value; } catch (error) { if (!unavailable(error)) throw error; failure = error.name; return null; } },
    setItem(key,value) { remember(key,value); try { storage?.setItem(key,String(value)); } catch (error) { if (!unavailable(error)) throw error; failure = error.name; } },
    removeItem(key) { remember(key,null); try { storage?.removeItem(key); } catch (error) { if (!unavailable(error)) throw error; failure = error.name; } },
    get persistenceAvailable() { return Boolean(storage) && !failure; }, get persistenceFailure() { return failure; },
  });
})();
window.chimeraPreferences = chimeraPreferences;


const state = {
  connected: false,
  games:     [],
  backups:   [],
  sortCol:   chimeraPreferences.getItem('chimera.games.sortCol') || 'title',
  sortDir:   chimeraPreferences.getItem('chimera.games.sortDir') || 'asc',
  filter:    chimeraPreferences.getItem('chimera.games.filter') || 'all',
  platformFilter: ['all', 'ps4', 'ps5', 'unknown'].includes(chimeraPreferences.getItem('chimera.games.platform'))
    ? chimeraPreferences.getItem('chimera.games.platform')
    : 'all',
  search:    '',
  firmwareFilter: 'all',
  gameView:  chimeraPreferences.getItem('chimera.games.view') || 'grid',
  gameRenderLimit: 160,
  currentGame: null,
};

const _gameHashSummary     = new Map();
const _backporkHashSummary = new Map();
const _pageLoadTimestamps  = new Map();
const _pageLoadModes       = new Map();
const _pageLoadInFlight    = new Map();
let _pageWarmTimer         = null;
let _pageWarmRunning       = false;

const _PAGE_WARM_ORDER = [];

const _PAGE_STALE_MS = {
  dashboard: 15_000,
  transfers: 5_000,
  media: 30_000,
  default: 45_000,
};

function _populateHashMaps(summaries) {
  _gameHashSummary.clear();
  _backporkHashSummary.clear();
  for (const s of summaries) {
    if (s.hash_type === 'backpork') {
      _backporkHashSummary.set(s.game_id + '|' + (s.firmware_label || ''), s);
    } else {
      _gameHashSummary.set(s.game_id, s);
    }
  }
}

const $ = id => document.getElementById(id);
const _dialogReturnFocus = new WeakMap();
const _dialogStack = [];
const _dialogInert = new Set();

function dialogInside(overlay) {
  return overlay?.matches('[role="dialog"]') ? overlay : overlay?.querySelector('[role="dialog"]');
}

function activeDialog() {
  while (_dialogStack.length && (_dialogStack.at(-1).hidden || !_dialogStack.at(-1).isConnected)) _dialogStack.pop();
  return dialogInside(_dialogStack.at(-1)) || [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')]
    .filter(dialog => !dialog.closest('[hidden]') && dialog.getClientRects().length).at(-1);
}

function dialogFocusable(container) {
  if (!container) return [];
  return [...container.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')]
    .filter(element => !element.disabled && element.tabIndex >= 0 && !element.closest('[inert]') && element.getAttribute('aria-hidden') !== 'true' && element.getClientRects().length);
}

const ESCAPE_CLOSE_CONTROLS = Object.freeze({
  'prompt-overlay': '#prompt-cancel', 'confirm-overlay': '#confirm-cancel',
  'garlic-confirm-overlay': '#btn-garlic-confirm-cancel', 'clear-select-overlay': '#clear-select-cancel',
  'admin-warn-overlay': '#admin-warn-close', 'ps4-packages-overlay': '#ps4-packages-close',
  'ps5-native-packages-overlay': '#ps5-native-packages-close', 'ftp-browser-overlay': '#ftp-browser-cancel',
  'modal-overlay': '#modal-close', 'chimera-command-overlay': '[data-command-close]',
  'chimera-jobs-overlay': '[data-jobs-close]', 'chimera-about-overlay': '[data-about-close]', sidebar: '#mobile-nav-close',
});

function syncDialogIsolation() {
  const top = activeDialog();
  for (const element of _dialogInert) element.inert = element.id === 'sidebar' && _isNarrowLayout() && !document.body.classList.contains('mobile-nav-open');
  _dialogInert.clear();
  const overlay = _dialogStack.at(-1) || top;
  for (let node = overlay; node && node !== document.body; node = node.parentElement) {
    for (const sibling of node.parentElement?.children || []) {
      if (sibling === node || sibling.inert || (overlay.id === 'sidebar' && sibling.id === 'sidebar-scrim')) continue;
      sibling.inert = true;
      _dialogInert.add(sibling);
    }
  }
  document.body.classList.toggle('chimera-dialog-open', Boolean(top));
}

function openAccessibleDialog(overlay, initialFocus = null) {
  if (!overlay) return;
  if (!_dialogStack.includes(overlay)) _dialogReturnFocus.set(overlay, document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const index = _dialogStack.indexOf(overlay); if (index !== -1) _dialogStack.splice(index, 1);
  _dialogStack.push(overlay);
  overlay.hidden = false;
  overlay.setAttribute('aria-hidden', 'false');
  syncDialogIsolation();
  requestAnimationFrame(() => { if (!overlay.hidden && activeDialog() === dialogInside(overlay)) (initialFocus || dialogFocusable(overlay)[0] || activeDialog())?.focus?.(); });
}

function closeAccessibleDialog(overlay) {
  if (!overlay || overlay.hidden) return;
  overlay.querySelector('.chimera-dialog-status')?.remove();
  overlay.hidden = true;
  overlay.setAttribute('aria-hidden', 'true');
  const returnFocus = _dialogReturnFocus.get(overlay);
  _dialogReturnFocus.delete(overlay);
  const index = _dialogStack.indexOf(overlay); if (index !== -1) _dialogStack.splice(index, 1);
  syncDialogIsolation();
  const next = activeDialog();
  const focusAfterClose = document.activeElement;
  requestAnimationFrame(() => {
    if (activeDialog() !== next) return;
    const focused = document.activeElement;
    if (focused !== focusAfterClose && focused !== document.body && focused?.getClientRects().length) return;
    if (returnFocus?.isConnected && !returnFocus.closest('[hidden],[inert]') && returnFocus.getClientRects().length && (!next || next.contains(returnFocus))) returnFocus.focus();
    else if (next) dialogFocusable(next)[0]?.focus();
    else if (returnFocus && (document.activeElement === document.body || !document.activeElement?.getClientRects().length)) $('content')?.focus();
  });
}

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const top = activeDialog();
  if (!top) return;
  for (const [id, selector] of Object.entries(ESCAPE_CLOSE_CONTROLS)) {
    const overlay = $(id);
    if (!overlay?.contains(top)) continue;
    const close = overlay.querySelector(selector);
    if (!close || close.disabled) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close.click();
    return;
  }
}, true);

document.addEventListener('keydown', event => {
  const tab = event.target.closest?.('[role="tab"]');
  if (tab && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    const tabs = [...tab.closest('[role="tablist"]')?.querySelectorAll('[role="tab"]') || []].filter(item => !item.disabled && item.getClientRects().length);
    if (tabs.length) {
      event.preventDefault();
      const current = Math.max(0, tabs.indexOf(tab));
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      tabs[next].focus();
      tabs[next].click();
      return;
    }
  }
  if (event.key !== 'Tab') return;
  const dialog = activeDialog();
  if (!dialog) return;
  const focusable = dialogFocusable(dialog);
  if (!focusable.length) { event.preventDefault(); dialog.focus(); return; }
  const first = focusable[0];
  const last = focusable.at(-1);
  if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
});

document.addEventListener('error', event => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.dataset.imageError) return;
  const fallbackSrc = image.dataset.fallbackSrc;
  if (fallbackSrc && image.dataset.fallbackAttempted !== 'true' && image.currentSrc !== fallbackSrc) {
    image.dataset.fallbackAttempted = 'true';
    image.classList.add('is-fallback-artwork');
    image.src = fallbackSrc;
    return;
  }
  image.hidden = true;
  if (image.dataset.imageError === 'fallback' && image.nextElementSibling) image.nextElementSibling.hidden = false;
}, true);

function setGameWorkspaceContext(gameId, target, titlePk) {
  const normalized = String(gameId || '').trim().toUpperCase();
  if (!/^(?:CUSA|PPS[AB])\d{5}$/.test(normalized)) return false;
  sessionStorage.setItem('chimera.gameWorkspace', JSON.stringify({ gameId: normalized, titlePk, target, at: Date.now() }));
  return true;
}

function consumeGameWorkspaceContext(target, { detail = false } = {}) {
  try {
    const raw = sessionStorage.getItem('chimera.gameWorkspace');
    const context = raw ? JSON.parse(raw) : null;
    if (!context || context.target !== target || Date.now() - Number(context.at || 0) > 5 * 60 * 1000) return null;
    sessionStorage.removeItem('chimera.gameWorkspace');
    if (!/^(?:CUSA|PPS[AB])\d{5}$/.test(String(context.gameId || ''))) return null;
    return detail ? context : context.gameId;
  } catch (_) {
    sessionStorage.removeItem('chimera.gameWorkspace');
    return null;
  }
}

function _isNarrowLayout() {
  return window.matchMedia('(max-width: 900px)').matches;
}

function setMobileNavOpen(open) {
  const sidebar = $('sidebar');
  if (!sidebar) return;
  const narrow = _isNarrowLayout();
  const wasOpen = document.body.classList.contains('mobile-nav-open');
  const isOpen = !!open && narrow;
  document.body.classList.toggle('mobile-nav-open', isOpen);
  const toggle = $('mobile-nav-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(isOpen));
    toggle.dataset.i18nAriaLabel = toggle.dataset.i18nTitle = isOpen ? 'navigation.mobile.close' : 'navigation.mobile.open';
    toggle.title = window.t(toggle.dataset.i18nTitle, toggle.title);
    toggle.setAttribute('aria-label', toggle.title);
    toggle.textContent = isOpen ? '×' : '☰';
  }
  const companionMore = $('chimera-companion-more');
  if (companionMore) companionMore.setAttribute('aria-expanded', String(isOpen));
  const scrim = $('sidebar-scrim');
  if (scrim) scrim.hidden = !isOpen;
  const close = $('mobile-nav-close');
  if (close) close.hidden = !isOpen;
  if (isOpen) {
    sidebar.inert = false;
    sidebar.setAttribute('role', 'dialog');
    sidebar.setAttribute('aria-modal', 'true');
    if (!wasOpen) openAccessibleDialog(sidebar, close);
  } else {
    if (wasOpen) closeAccessibleDialog(sidebar);
    sidebar.hidden = false;
    sidebar.inert = narrow;
    sidebar.setAttribute('role', 'navigation');
    sidebar.removeAttribute('aria-modal');
    if (!narrow) sidebar.removeAttribute('aria-hidden');
    if (activeDialog()) syncDialogIsolation();
  }
}

function closeMobileNav() {
  setMobileNavOpen(false);
}

function applyDensity(value) {
  const density = value === 'compact' ? 'compact' : 'comfortable';
  document.body.dataset.density = density;
  return density;
}

function _pageLoader(page, background = false) {
  const loaders = {
    dashboard:   () => loadDashboard(),
    games:       () => loadGames(),
    packages:    () => loadPackages(),
    backporks:   () => loadBackporks(),
    backups:     () => loadBackups(),
    database:    () => loadDatabase(),
    settings:    () => loadSettings(),
    jailbreak:   () => loadJailbreak(),
    psnotify:    () => loadPsNotify(),
    xavatar:     () => loadXavatar(),
    transfers:   () => loadTransfers(),
    media:       () => loadMedia(),
    garlic:      () => loadGarlic(),
    'elf-arsenal': () => (typeof loadElfArsenal === 'function' ? loadElfArsenal({ background }) : null),
    'pfs-ripper': () => (typeof loadPfsRipper === 'function' ? loadPfsRipper({ background }) : null),
    savemgr:     () => loadSaveMgr({ background }),
    ecosystem:   () => (typeof loadEcosystem === 'function' ? loadEcosystem({ background }) : null),
    operations:  () => (typeof loadOperations === 'function' ? loadOperations({ background }) : null),
  };
  return loaders[page] || null;
}

function _pageStaleMs(page) {
  return _PAGE_STALE_MS[page] || _PAGE_STALE_MS.default;
}

function pageIsStale(page) {
  const last = _pageLoadTimestamps.get(page) || 0;
  return (Date.now() - last) > _pageStaleMs(page);
}

function ensurePageReady(page, { background = false, force = false } = {}) {
  const needsActiveHydrate = !background && _pageLoadModes.get(page) === 'background';
  if (!force && !needsActiveHydrate && !pageIsStale(page)) return _pageLoadInFlight.get(page) || Promise.resolve();
  if (_pageLoadInFlight.has(page)) return _pageLoadInFlight.get(page);
  const run = Promise.resolve()
    .then(() => window.ChimeraModuleLoader?.ensureForPage(page))
    .then(() => {
      const loader = _pageLoader(page, background);
      return loader ? loader() : null;
    })
    .then(() => {
      _pageLoadTimestamps.set(page, Date.now());
      const priorMode = _pageLoadModes.get(page);
      _pageLoadModes.set(page, background && priorMode === 'active' ? 'active' : (background ? 'background' : 'active'));
    })
    .catch(err => {
      if (background) {
        const method = isExpectedUnavailable(err) ? 'info' : 'warn';
        console[method](`[page-load] ${page} was not preloaded: ${err.message}`);
        return;
      }
      throw err;
    })
    .finally(() => {
      if (_pageLoadInFlight.get(page) === run) _pageLoadInFlight.delete(page);
    });
  _pageLoadInFlight.set(page, run);
  return run;
}

function scheduleBackgroundWarm(delay = 600) {
  if (_pageWarmTimer || _pageWarmRunning) return;
  _pageWarmTimer = setTimeout(() => {
    _pageWarmTimer = null;
    startBackgroundWarm().catch(() => {});
  }, delay);
}

async function startBackgroundWarm() {
  if (_pageWarmRunning) return;
  _pageWarmRunning = true;
  try {
    for (const page of _PAGE_WARM_ORDER) {
      const active = document.querySelector('.page.active')?.id?.replace('page-', '');
      if (page === active) continue;
      await ensurePageReady(page, { background: true });
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  } finally {
    _pageWarmRunning = false;
    scheduleBackgroundWarm(_PAGE_STALE_MS.default);
  }
}

function fmt(bytes) {
  const n = Number(bytes);
  if (!n || isNaN(n)) return '—';
  const gb = n / 1073741824;
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${(n / 1048576).toFixed(1)} MB`;
}

function escHtml(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// One format for every date on screen.
let _timeFormat = '12h';
function _formatMoment(value, options) {
  if (value === null || value === '') return '';
  const moment = value === undefined ? Date.now() : (typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : value);
  const date = moment instanceof Date ? moment : new Date(moment);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(window.i18n?.current || 'en', options).format(date);
}
function chimeraDateTime(value) {
  return _formatMoment(value, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: _timeFormat === '24h' ? 'h23' : 'h12' });
}
function chimeraDate(value) {
  return _formatMoment(value, { year: 'numeric', month: 'short', day: 'numeric' });
}
function chimeraTime(value) {
  return _formatMoment(value, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: _timeFormat === '24h' ? 'h23' : 'h12' });
}
globalThis.chimeraDateTime = chimeraDateTime;

// Keep what failed; the technical text goes to the console log.
function plainTransportError(message) {
  const text = String(message ?? '');
  const match = /(?:(?:connect|read|write) )?(?:ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNRESET|EPIPE)/.exec(text);
  if (!match) return text;
  console.warn('[chimera] transport error:', text);
  const plain = window.t('errors.consoleNotAnswering', 'The service did not answer. Check that your PS5 or network device is on.');
  // "request to http://…/api/saves failed, reason:" is the fetch library talking: drop it with the address.
  const prefix = text.slice(0, match.index).replace(/request to \S+ failed,? reason:?/gi, '').replace(/\bhttps?:\/\/\S+/gi, '').trim().replace(/[\s:,;-]+$/, '');
  return prefix ? `${prefix}: ${plain}` : plain;
}

function setStatus(rawMessage, type = '') {
  const msg = friendlyMessage(rawMessage);
  const el = $('sb-msg');
  if (!el.hasAttribute('role')) { el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); }
  el.textContent = msg;
  el.style.color = type === 'error' ? 'var(--red)' : type === 'ok' ? 'var(--green)' : 'var(--yellow)';
  if (msg) setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, 5000);
  const dialog = activeDialog();
  if (!dialog) return;
  let region = dialog.querySelector(':scope > .chimera-dialog-status');
  if (!msg) { region?.remove(); return; }
  if (!region) { region = document.createElement('p'); region.className = 'chimera-dialog-status'; dialog.append(region); }
  region.setAttribute('role', type === 'error' ? 'alert' : 'status');
  region.dataset.kind = type || 'progress';
  region.textContent = msg;
  if (type !== 'error') setTimeout(() => { if (region.textContent === msg) region.remove(); }, 5000);
}

function titleHue(id){let h=0;for(const c of String(id||''))h=(h*31+c.charCodeAt(0))%360;return h;}
// Server messages are Dutch; translated at display time via serverError.* keys.
function friendlyMessage(text) {
  const message = plainTransportError(String(text ?? '')).trim();
  if (!/^en(?:-|$)/i.test(document.documentElement.lang || 'en')) return message;
  const mapped = window.i18n?.strings?.['serverError.' + message];
  if (mapped) return mapped;
  // "Delete failed: <server reason>": the reason is translated too.
  const split = message.indexOf(': ');
  const tail = split > 0 && window.i18n?.strings?.['serverError.' + message.slice(split + 2)];
  if (tail) return message.slice(0, split + 2) + tail;
  return message
    .replace(/niet bereikbaar/gi, 'unreachable')
    .replace(/niet beschikbaar/gi, 'unavailable')
    .replace(/niet geconfigureerd/gi, 'not configured')
    .replace(/ontbreekt/gi, 'is missing');
}

function toastError(error, duration) {
  return showToast(error.message, 'error', duration);
}

function showToast(msg, type = 'info', duration = 5000) {
  const icons = { ok: '✓', error: '✕', info: '●' };
  const safeType = Object.hasOwn(icons, type) ? type : 'info';
  const message = friendlyMessage(msg);
  if (!message) return null;
  const container = $('toast-container');
  const key = `${safeType}:${message.replace(/\s+/g, ' ').toLocaleLowerCase()}`;
  const existing = [...container.querySelectorAll('.toast')].find(item => item.dataset.toastKey === key);
  if (existing) {
    const count = Number(existing.dataset.toastCount || 1) + 1;
    existing.dataset.toastCount = String(count);
    let badge = existing.querySelector('.toast-count');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'toast-count';
      existing.querySelector('.toast-body')?.after(badge);
    }
    badge.textContent = `×${count}`;
    clearTimeout(existing._dismissTimer);
    existing._dismissTimer = setTimeout(() => existing._dismiss?.(), duration);
    return existing;
  }
  const toast = document.createElement('div');
  toast.className = `toast toast-${safeType}`;
  toast.dataset.toastKey = key;
  toast.dataset.toastCount = '1';
  toast.setAttribute('role', safeType === 'error' ? 'alert' : 'status');
  const closeLabel = window.t?.('notifications.close', 'Close notification') || 'Close notification';
  const icon = document.createElement('span');
  icon.className = 'toast-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = icons[safeType];
  const body = document.createElement('span');
  body.className = 'toast-body';
  body.textContent = message;
  const close = document.createElement('button');
  close.className = 'toast-close';
  close.type = 'button';
  close.setAttribute('aria-label', closeLabel);
  close.textContent = '×';
  toast.append(icon, body, close);
  while (container.children.length >= 4) container.firstElementChild?.remove();
  container.appendChild(toast);
  const dismiss = () => {
    if (!toast.isConnected || toast.classList.contains('toast-out')) return;
    toast.classList.add('toast-out');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
    setTimeout(() => toast.remove(), 350);
  };
  toast._dismiss = dismiss;
  close.addEventListener('click', dismiss);
  toast._dismissTimer = setTimeout(dismiss, duration);
  toast.addEventListener('mouseenter', () => clearTimeout(toast._dismissTimer));
  toast.addEventListener('mouseleave', () => { toast._dismissTimer = setTimeout(dismiss, 2000); });
  return toast;
}

// ── Navigation
function navigate(page) {
  document.querySelectorAll('.nav-link').forEach(a => a.classList.toggle('active', a.dataset.page === page));
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === `page-${page}`));

  // Embed pages need #content to be overflow:hidden so the iframe can fill available height
  const isEmbed = page === 'savemgr';
  document.getElementById('content').classList.toggle('embed-page-active', isEmbed);
  ensurePageReady(page, { force: pageIsStale(page) });
  scheduleBackgroundWarm(800);
  closeMobileNav();
}

$('mobile-nav-toggle')?.addEventListener('click', () => {
  setMobileNavOpen(!document.body.classList.contains('mobile-nav-open'));
});

$('sidebar-scrim')?.addEventListener('click', closeMobileNav);
$('mobile-nav-close')?.addEventListener('click', closeMobileNav);
closeMobileNav();

window.matchMedia('(max-width: 900px)').addEventListener('change', closeMobileNav);

async function loadJailbreak() {
  $('payload-check-status').textContent = '';
  $('payload-sources-check-list').innerHTML = '';
  if ($('payload-show-expert')) {
    $('payload-show-expert').checked = chimeraPreferences.getItem('chimera.payload.showExpert') === '1';
  }
  try { await loadPayloadCatalog(); } catch (error) {
    $('payload-sources-check-list').innerHTML = `<p class="hint">${escHtml(window.t('payload.catalogLoadFailed', 'Catalog could not be loaded'))}: ${escHtml(error.message)}</p>`;
  }
  await renderLocalPayloads();
  await renderPayloadSender();
  await renderAutoloaderSnapshots();
  try {
    const settings = await window.pork.getSettings();
    if ($('pldmgr-port')) $('pldmgr-port').value = settings.payloadManagerPort || 8084;
    if (!settings.ftpHost) {
      if ($('service-matrix-summary')) $('service-matrix-summary').textContent = window.t('services.ps5NotConfigured', 'PS5 not configured');
      if ($('service-matrix-grid')) $('service-matrix-grid').innerHTML = `<p class="hint">${escHtml(window.t('services.configureProfile', 'Configure a console profile before checking services.'))}</p>`;
      if ($('pldmgr-version')) $('pldmgr-version').textContent = window.t('services.notSetUp', 'not set up');
      if ($('pldmgr-status')) $('pldmgr-status').textContent = window.t('services.ps5NotConfigured', 'PS5 not configured');
      return;
    }
    await loadPs5ServiceMatrix();
    await connectPs5PayloadManager({ quiet: true });
  } catch (_) {}
}

// Server-only UI: explain it on desktop instead of a TypeError.
const SERVER_ONLY_SURFACES = Object.freeze({
  '#settings-console-profiles-card': 'consoleProfiles',
  '#settings-two-factor-card': 'totpStatus', '#settings-generic-notifications-card': 'genericNotificationStatus',
  '#settings-automation-advisor-card': 'automationSourcesAnalyze', '.media-import-panel': 'importUploadCreate',
});
function applyServerOnlyGates(scope = document) {
  for (const [selector, method] of Object.entries(SERVER_ONLY_SURFACES)) {
    if (typeof window.pork?.[method] !== 'function') scope.querySelectorAll(selector).forEach(element => { element.hidden = true; });
  }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => applyServerOnlyGates(), { once: true });
else applyServerOnlyGates();

function requireServerCommand(name) {
  if (typeof window.pork?.[name] === 'function') return window.pork[name].bind(window.pork);
  throw Object.assign(new Error(window.t('ecosystem.native.serverOnly', 'Console operations are available in the Chimera server app.')), { code: 'UNAVAILABLE', expected: true });
}

function isExpectedUnavailable(error) {
  if (error?.expected || ['NOT_CONFIGURED', 'UNAVAILABLE', 'UPSTREAM_UNAVAILABLE'].includes(error?.code)) return true;
  return /niet (?:bereikbaar|verbonden|beschikbaar|actief|geconfigureerd|gevonden)|maak eerst verbinding|not (?:reachable|connected|available|active|configured|found|mounted)|connect (?:to )?(?:the )?PS5|offline|ECONNREFUSED|timed? out|reageerde niet op tijd|did not respond in time|is missing|HTTP (?:403|429|5\d\d)|rate.?limit|ontbreekt/i.test(String(error?.message || ''));
}
