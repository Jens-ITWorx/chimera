'use strict';
// Actions the PS5 companion app may start (owner decisions 2026-11-05 and 2026-11-06):
// - only "add and update", through this fixed list; nothing else is reachable from the TV;
// - the app is paired once (bearer token) and the LAN address must match the active console;
// - every action is a plan the TV shows first; the owner confirms it there with a short code, and the
//   server then runs the existing command with its own fixed confirmation, audit and post-scan;
// - only routes that are at least partly proven on a real PS5 are offered (no PS4 DPI yet).
const crypto = require('node:crypto');
const { L } = require('../core/localized-message');
const { createCompanionConfirmationReceipts } = require('./companion-confirmation-receipts');
const { NATIVE_RECIPES } = require('./homebrew-release-policy');
const { knownCause } = require('../core/plain-error');

const TV_ROUTES = new Set(['ps5-package', 'build-then-install']);
const PLAN_TTL_MS = 120_000;
// "Since your last visit" never looks further back than this.
const SINCE_MOST_MS = 14 * 24 * 60 * 60 * 1000;
const CONFIRMS_PER_MINUTE = 3;
const TITLE_ID = /^PPS[AB]\d{5}$/;
const TITLE_PS4 = /^CUSA\d{5}$/;
// A game Chimera can read from the PS5 to make a package of.
const TITLE_READABLE = /^PPSA\d{5}$/;
// A game Chimera may show a cover for on the TV: PS5 and PS4 title IDs.
const ART_ID = /^(?:PPS[AB]|CUSA)\d{5}$/;
// Work the TV started that is not in the transfer queue; kept in memory only.
const OWN_WORK_MOST = 20;
// After a TV confirmation Chimera watches the work it started for six hours, and tells the PS5 once
// per piece of work when it is done or failed.
const WATCH_MS = 6 * 60 * 60 * 1000;
const APP_ID = /^[a-z0-9-]{1,40}$/;
const PAYLOAD_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:elf|bin|js)$/i;
// Only apps Chimera itself can place on the PS5; the others install through their own tools.
const tvApp = id => NATIVE_RECIPES.find(recipe => recipe.id === id && recipe.consoleInstall === true);

// A text for a fixed field of the TV app: one line, no longer than `bytes` as the app counts it
// (UTF-8, with the backslashes JSON adds). Cut on whole characters.
const fit = (text, bytes) => {
  const characters = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
  while (characters.length && Buffer.byteLength(JSON.stringify(characters.join(''))) - 2 > bytes) characters.pop();
  return characters.join('');
};
const coded = (code, message, statusCode = 400) => Object.assign(new Error(message), { code, statusCode });
const sha256 = value => crypto.createHash('sha256').update(String(value)).digest('hex');
// "48.2 GB" for the TV, which has no number formatting of its own; empty when the size is unknown.
const sizeText = bytes => { const value = Number(bytes) || 0; return value <= 0 ? '' : value >= 1e9 ? `${(value / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(value / 1e6))} MB`; };
const sameHash = (left, right) => {
  const a = Buffer.from(String(left), 'hex'); const b = Buffer.from(String(right), 'hex');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
};

// invoke(name, input, context): the command registry. listTitles(filter): library page.
// packageSetFor(titleId): id of the verified PS5 package set to install, or null.
// coverFile(url): the cached image file behind a title's artwork URL, or null. renderCover(file): its
// pixels in the fixed size the TV draws (companion-cover-renderer.js).
// titleArt(titleId): the artwork URL Chimera keeps for a game outside the install list, or ''.
// appIconFile(titleId): the app's own icon as a local image file, or null; renderIcon(file): its pixels.
function createCompanionActionsService({ invoke, listTitles, packageSetFor, scannedPackageFor = () => null, importScannedPackage, installOperations = () => [], consoleRevision = () => '', titleKey = () => null, activeProfile = () => '', coverFile = () => null, renderCover = null, titleArt = () => '', appIconFile = async () => null, renderIcon = null, titleName = () => '', transferJobs = () => [], audit = () => {}, now = () => Date.now(), random = size => crypto.randomBytes(size), notify = null, claudeMode = () => 'off', installConfirmWaitMs = 250, confirmationReceiptsFile = null }) {
  let plans = [];
  const receipts = confirmationReceiptsFile ? createCompanionConfirmationReceipts(confirmationReceiptsFile, now) : null;
  // Artwork of the titles that were listed for the TV; only those can be asked for.
  const artwork = new Map();
  const confirms = new Map();
  // The title ID when Chimera has a cover the TV may ask for, else ''. Used by the reading lists.
  const artFor = value => {
    const id = String(value || '').toUpperCase();
    if (!renderCover || !ART_ID.test(id)) return '';
    let art = artwork.get(id) || '';
    if (!art) { try { art = String(titleArt(id) || ''); } catch { art = ''; } }
    if (!art || !coverFile(art)) return '';
    if (artwork.size >= 500 && !artwork.has(id)) artwork.delete(artwork.keys().next().value);
    artwork.set(id, art);
    return id;
  };
  // art: only named when there is a cover, so the TV never asks in vain.
  const artOf = value => { const art = artFor(value); return art ? { art } : {}; };
  // Work the TV started outside the transfer queue (the cheat copy), in the shape of a queue job so
  // Activity and "since your last visit" show it. Lost when Chimera restarts.
  let ownWork = [];
  // A preparation can be acknowledged before the actual installer returns its ID.
  // Keep the acknowledged ID stable and project each native operation only once.
  function allJobs(nl) {
    const operations = installOperations() || [];
    const nativeIds = new Set(operations.map(operation => String(operation?.id || '')));
    const jobs = [
      ...(transferJobs() || []).filter(job => job?.type !== 'ps5-install' || !nativeIds.has(String(job.operationId || job.id || ''))),
      ...ps5InstallTvJobs(operations, titleName, now()),
      ...ownWork.filter(work => work.status !== 'handed-off'),
    ];
    const seen = new Set();
    return jobs.filter(Boolean).flatMap(job => {
      const operationId = String(job.operationId || job.id || '');
      const preparation = ownWork.find(work => work.trackPreparation && String(work.operationId || '') === operationId);
      const id = preparation ? preparation.id : job.id;
      const key = String(id || '');
      if (key && seen.has(key)) return [];
      if (key) seen.add(key);
      const row = { ...job, id };
      if (job.labelNl !== undefined) { row.label = nl ? job.labelNl : job.label; row.notice = nl ? job.noticeNl : job.notice; }
      if (nl && job.errorNl !== undefined) row.error = job.errorNl;
      return [row];
    });
  }
  function startOwnWork(label, labelNl, gameId = null) {
    const work = { id: `tv-${random(6).toString('hex')}`, type: 'companion', label, labelNl, gameId, status: 'active', progress: { percent: 0 }, addedAt: now(), completedAt: null, error: null, notice: '', noticeNl: '', retryable: false };
    ownWork = [...ownWork.filter(item => item.status === 'active' || Number(item.completedAt) > now() - SINCE_MOST_MS), work].slice(-OWN_WORK_MOST);
    return work;
  }
  const context = (device, ip) => ({ session: { id: `companion:${device.id}`, expertMode: false }, requestIp: ip || null });
  const prune = () => { plans = plans.filter(plan => plan.expiresAt > now()); };

  async function routeFor(device, ip, titleId) {
    return invoke('install:route', { titleId }, context(device, ip));
  }
  // The package commands know a game by Chimera's own number for it, not by its title ID. Remembered
  // from the list; asked again after a restart. The title ID itself is the last resort.
  const keys = new Map();
  const remember = (titleId, key) => { if (Number(key) > 0) { if (keys.size >= 2000) keys.clear(); keys.set(titleId, Number(key)); } };
  const keyOf = titleId => {
    if (!keys.has(titleId)) { let key = null; try { key = titleKey(titleId); } catch { key = null; } remember(titleId, key); }
    return keys.get(titleId) || titleId;
  };
  // A copy Chimera still has, and one that is a package: a registered set or a .pkg file.
  const kept = copy => !['stale', 'missing', 'absent'].includes(String(copy?.availabilityState || ''));
  const isPackage = copy => kept(copy) && (copy.copyType === 'package-set' || /\.pkg$/i.test(String(copy.relativePath || '')));
  const hasPackage = title => (title.localCopies || []).some(isPackage);
  const artUrl = title => String(title.prospero_cover_url || title.prospero_icon_url || title.cover_url || title.icon_url || '');

  // Installable titles only: a route the TV may offer, and ready on the PS5 right now.
  // What Chimera already knows about a game besides its copy: trophies from the imported history and
  // the newest save copy. Read once per list page; a part that cannot be read is simply left out.
  async function gameFacts(device, ip, nl) {
    const ctx = context(device, ip);
    const trophiesOf = new Map(); const saveOf = new Map();
    try {
      for (const title of (await invoke('trophy:history-import:library', { limit: 100 }, ctx))?.titles || []) {
        const id = String(title.titleId || '').toUpperCase(); const list = title.trophies || [];
        if (id && list.length && !trophiesOf.has(id)) trophiesOf.set(id, `${list.filter(trophy => trophy.earned).length} ${nl ? 'van' : 'of'} ${list.length}`);
      }
    } catch { /* no trophy history */ }
    try {
      for (const copy of (await invoke('ecosystem:saves:list', {}, ctx)) || []) {
        const id = String(copy.titleId || '').toUpperCase();
        if (id && (!saveOf.has(id) || Number(copy.createdAt) > saveOf.get(id))) saveOf.set(id, Number(copy.createdAt));
      }
    } catch { /* no save vault */ }
    return { trophies: id => trophiesOf.get(id) || '', saveCopy: id => (saveOf.has(id) ? whenText(saveOf.get(id), nl) : '') };
  }

  // What the console scan saw against the package Chimera has. The TV only adds and updates, so an
  // older package over a newer install is not offered there.
  const versionText = value => (/^[0-9][0-9.]{0,11}$/.test(String(value || '')) ? String(value) : '');
  const versions = route => ({ state: route.relation === 'upgrade' ? 'update' : route.relation === 'installed-unknown-version' ? 'installed' : 'new',
    installed: route.relation === 'upgrade' || route.relation === 'installed-unknown-version' ? versionText(route.installedVersion) : '', version: versionText(route.packageVersion) });
  const offered = route => TV_ROUTES.has(route.route) && route.state === 'ready' && route.relation !== 'downgrade';

  // The most free space on one drive of this PS5, as Chimera last read it; null when it has no
  // usable reading. Advice only: the install keeps its own checks.
  async function consoleFree(device, ip) {
    let topology = null;
    try { topology = await invoke('storage:topology', {}, context(device, ip)); } catch { return null; }
    let most = null;
    for (const item of topology?.items || []) {
      if (item?.scope !== 'console') continue;
      const total = Number(item.capacityBytes ?? item.lastKnownCapacity?.capacityBytes) || 0;
      const free = Number(item.freeBytes ?? item.lastKnownCapacity?.freeBytes);
      if (total <= 0 || !Number.isFinite(free) || free < 0 || free > total) continue;
      if (most === null || free > most) most = free;
    }
    return most;
  }

  // Three lists for the TV. The default: PS5 games Chimera holds a checked package for and can put on
  // this PS5 now. platform 'ps4': PS4 games Chimera holds a .pkg for; shown, not installed from the TV
  // yet. view 'installed': what the last scan saw on this PS5, PS4 and PS5 together.
  // filter 'update': only games that are on this PS5 in an older version.
  // from: a letter; the list then starts at the first game whose name begins with it or later.
  async function library(device, ip, { offset = 0, limit = 20, filter, platform, view, from, lang } = {}) {
    const updatesOnly = String(filter || '') === 'update';
    const ps4 = String(platform || '').toLowerCase() === 'ps4';
    const onConsole = String(view || '') === 'installed';
    const facts = await gameFacts(device, ip, lang === 'nl');
    const freeBytes = await consoleFree(device, ip);
    const page = Math.max(1, Math.min(20, Number(limit) || 20));
    const start = Math.max(0, Number(offset) || 0);
    let profile = ''; try { profile = String(activeProfile() || ''); } catch { profile = ''; }
    // Keep reading the library until the page is full, so the TV never shows an almost empty page
    // while "next" keeps going. At most 100 titles are looked at per request; "next" continues after
    // the last one looked at.
    const items = [];
    let cursor = start; let total = Infinity; let looked = 0;
    // Only games Chimera still has a copy of: a game taken out of the library is not listed.
    const letter = /^[A-Z]$/.test(String(from || '').toUpperCase()) ? String(from).toUpperCase() : '';
    const query = { ...(onConsole ? { installed: true } : { platform: ps4 ? 'ps4' : 'ps5', backed_up: true }), ...(letter ? { from: letter } : {}) };
    while (items.length < page && cursor < total && looked < 100) {
      const packet = await listTitles({ offset: cursor, limit: 20, ...query });
      total = Number(packet.total) || 0;
      const batch = packet.items || [];
      if (!batch.length) break;
      for (const title of batch) {
        cursor += 1; looked += 1;
        const titleId = String(title.game_id || '').toUpperCase();
        if (!ART_ID.test(titleId)) continue;
        remember(titleId, title.id);
        const name = fit(title.name || title.prospero_name || title.title, 96) || titleId;
        const art = artUrl(title);
        const shown = () => { if (artwork.size >= 500 && !artwork.has(titleId)) artwork.delete(artwork.keys().next().value); artwork.set(titleId, art); return Boolean(renderCover && art && coverFile(art)); };
        const base = { titleId, name, trophies: facts.trophies(titleId), saveCopy: facts.saveCopy(titleId) };
        if (onConsole) {
          const seen = (title.consoleInstalls || []).filter(install => install.installState === 'observed' && (!profile || !install.consoleProfileId || install.consoleProfileId === profile));
          if (!seen.length) continue;
          items.push({ ...base, sizeBytes: null, sizeText: '', cover: shown(), state: 'installed', installed: versionText(seen[0].installedVersion), version: '',
            // Whether Chimera already holds a package of it; the TV says so. make: Chimera can make
            // one from the PS5 (a PS5 game it has no package of yet).
            packaged: hasPackage(title), make: TITLE_READABLE.test(titleId) && !hasPackage(title), tight: false, plan: false });
        } else if (ps4) {
          if (!TITLE_PS4.test(titleId) || !hasPackage(title)) continue;
          const route = await routeFor(device, ip, titleId);
          const state = versions(route);
          if (updatesOnly && state.state !== 'update') continue;
          const size = Number(title.backup_size) || Number((title.localCopies || []).find(isPackage)?.sizeBytes) || 0;
          items.push({ ...base, sizeBytes: size || null, sizeText: sizeText(size), cover: shown(), ...state, state: route.relation === 'reinstall' ? 'installed' : state.state,
            packaged: true, tight: freeBytes !== null && size > freeBytes, plan: false });
        } else {
          if (!TITLE_ID.test(titleId)) continue;
          const route = await routeFor(device, ip, titleId);
          // Only a checked package counts: a folder that still has to become one is not listed.
          if (!offered(route) || route.route !== 'ps5-package' || route.relation === 'reinstall') continue;
          if (updatesOnly && route.relation !== 'upgrade') continue;
          if (!packageSetFor(keyOf(titleId)) && !(route.requiresPackageCheck && scannedPackageFor(title))) continue;
          items.push({ ...base, sizeBytes: Number(title.backup_size) || null, sizeText: sizeText(title.backup_size), cover: shown(), ...versions(route),
            // Larger than the free space on every drive of this PS5; false when either is unknown.
            tight: freeBytes !== null && Number(title.backup_size) > freeBytes, route: route.route, proof: route.proof, firmwareWarning: Boolean(route.firmwareWarning), plan: true });
        }
        if (items.length >= page) break;
      }
    }
    return { items, next: cursor < total ? cursor : null, free: freeBytes === null ? '' : gigabytes(freeBytes) };
  }

  // The cover of a listed game as raw pixels. The TV shows a plain tile when there is none.
  async function cover(device, ip, { titleId } = {}) {
    const id = String(titleId || '').toUpperCase();
    const file = ART_ID.test(id) && renderCover && artwork.get(id) ? coverFile(artwork.get(id)) : null;
    if (!file) throw coded('COMPANION_NO_COVER', L('This game has no cover.', 'Deze game heeft geen cover.'), 404);
    try { return { binary: await renderCover(file) }; }
    catch (error) { audit({ event: 'companion-cover-failed', titleId: id, reason: error.message }); throw coded('COMPANION_NO_COVER', L('This cover could not be read.', 'Deze cover kon niet gelezen worden.'), 404); }
  }

  async function plan(device, ip, { titleId } = {}) {
    prune();
    const id = String(titleId || '').toUpperCase();
    if (!TITLE_ID.test(id)) throw coded('COMPANION_TITLE', L('Choose a PS5 game.', 'Kies een PS5-game.'));
    const route = await routeFor(device, ip, id);
    if (!offered(route)) throw coded('COMPANION_ROUTE_UNAVAILABLE', L('This game cannot be installed from the TV right now.', 'Deze game kan nu niet vanaf de TV geïnstalleerd worden.'), 409);
    const packageSetId = route.route === 'ps5-package' ? packageSetFor(keyOf(id)) : null;
    let scanned = null;
    if (route.requiresPackageCheck && !packageSetId && importScannedPackage) {
      const packet = await listTitles({ search: id, titlePk: keyOf(id), limit: 2 });
      const title = packet.items?.find(item => item.game_id === id && item.id === keyOf(id));
      scanned = title && scannedPackageFor(title);
    }
    if (route.route === 'ps5-package' && !packageSetId && !scanned) throw coded('COMPANION_ROUTE_UNAVAILABLE', L('This game has no verified package to install.', 'Deze game heeft geen gecontroleerd pakket om te installeren.'), 409);
    // One open plan per device: a new plan replaces the previous one.
    plans = plans.filter(item => item.deviceId !== device.id);
    const token = random(16).toString('hex');
    const code = String(random(4).readUInt32BE(0) % 10_000).padStart(4, '0');
    const record = { id: random(8).toString('hex'), tokenHash: sha256(token), codeHash: sha256(code), deviceId: device.id, ip: String(ip || ''), titleId: id, route: route.route, packageSetId, scanned, consoleRevision: consoleRevision(), expiresAt: now() + PLAN_TTL_MS };
    plans.push(record);
    audit({ event: 'companion-plan', deviceId: device.id, titleId: id, route: route.route });
    return { planId: record.id, planToken: token, confirmCode: code, expiresAt: record.expiresAt, show: { titleId: id, route: route.route, proof: route.proof, firmwareWarning: Boolean(route.firmwareWarning), ...versions(route) } };
  }

  // Homebrew apps (function list agreed 2026-11-05): what is on the PS5 and what Chimera can do about
  // it. "in-app" means the app updates itself; "none" covers everything Chimera leaves alone.
  async function apps(device, ip) {
    const status = await invoke('ecosystem:native-bundles:app-status', {}, context(device, ip));
    const items = [];
    for (const item of status.items || []) {
      const recipe = tvApp(String(item.componentId || ''));
      if (!recipe) continue;
      const latest = String(item.latestRelease || '');
      const action = item.state === 'absent' ? (latest ? 'install' : 'none')
        : item.state === 'current' ? 'current'
        : item.state !== 'update-available' ? 'none'
        : item.updateRoute === 'chimera' ? 'update' : item.updateRoute === 'in-app' ? 'in-app' : 'none';
      // An app that is on the PS5 has its own icon there; the TV asks for it separately.
      const onConsole = !['absent', 'not-connected', 'unrecognized'].includes(String(item.state));
      items.push({ appId: recipe.id, name: String(recipe.name).slice(0, 48), systems: (recipe.systems || []).join(', ').slice(0, 40), action, installed: String(item.installedRelease || '').slice(0, 24), latest: latest.slice(0, 24), icon: Boolean(renderIcon && onConsole) });
    }
    return { items: items.slice(0, 20) };
  }

  // The icon of an installable app, read from the app folder on the PS5. Reading only.
  async function appIcon(device, ip, { appId } = {}) {
    const recipe = APP_ID.test(String(appId || '')) ? tvApp(String(appId)) : null;
    const none = () => coded('COMPANION_NO_ICON', L('This app has no icon to show.', 'Deze app heeft geen icoon om te tonen.'), 404);
    if (!recipe || !renderIcon) throw none();
    try {
      const file = await appIconFile(recipe.titleId);
      if (!file) throw none();
      return { binary: await renderIcon(file) };
    } catch (error) {
      if (error.code !== 'COMPANION_NO_ICON') audit({ event: 'companion-icon-failed', appId: recipe.id, reason: error.message });
      throw none();
    }
  }

  // Payloads Chimera keeps, and what starts with the PS5. Reading only: updating a payload on the PS5
  // and changing the Startup list stay in the web app, because a wrong Startup list can lock Chimera
  // out of the PS5 after a restart.
  async function payloads(device, ip, { lang } = {}) {
    const nl = lang === 'nl';
    const ctx = context(device, ip);
    const catalog = await invoke('payload:catalog', {}, ctx);
    let text = null; let startupState = 'read';
    try { text = await invoke('autoloader:read', {}, ctx); if (text == null) startupState = 'none'; }
    catch { startupState = 'unknown'; }
    const steps = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      if (/^!\d{1,5}$/.test(line)) steps.push({ step: nl ? `Wacht ${(Number(line.slice(1)) / 1000).toFixed(1).replace('.', ',')} s` : `Wait ${(Number(line.slice(1)) / 1000).toFixed(1)} s`, kind: 'wait' });
      else if (line === '@sync') steps.push({ step: nl ? 'Wacht tot de PS5 klaar is' : 'Wait until the PS5 is ready', kind: 'wait' });
      else if (PAYLOAD_FILE.test(line)) steps.push({ step: line, kind: 'payload' });
      else steps.push({ step: nl ? 'Een regel die Chimera niet kent' : 'A line Chimera does not know', kind: 'other' });
    }
    const starting = new Set(steps.filter(item => item.kind === 'payload').map(item => item.step.toLowerCase()));
    const items = (catalog.files || []).filter(file => file.local_path && PAYLOAD_FILE.test(String(file.asset_name))).map(file => {
      const update = Boolean((file.remote_hash && file.local_hash && file.local_hash !== file.remote_hash) || (file.local_version && file.version && file.local_version !== file.version));
      return { file: String(file.asset_name).slice(0, 48), source: String(file.source_name || '').slice(0, 40), version: String(file.local_version || '').slice(0, 24), latest: String(file.version || '').slice(0, 24),
        state: update ? 'update' : 'current', startup: startupState !== 'read' ? (startupState === 'none' ? 'no' : 'unknown') : starting.has(String(file.asset_name).toLowerCase()) ? 'yes' : 'no' };
    });
    return { items: items.slice(0, 20), autoload: { listed: startupState, steps: steps.slice(0, 20) } };
  }

  function tvPage(items, requestedOffset) {
    const size = 20;
    if (items.length <= size) return { items };
    const value = Number(requestedOffset);
    const requested = Number.isSafeInteger(value) && value >= 0 ? Math.floor(value / size) * size : 0;
    const offset = Math.min(requested, Math.floor(Math.max(0, items.length - 1) / size) * size);
    return { offset, next: offset + size < items.length ? offset + size : null, items: items.slice(offset, offset + size) };
  }

  // What Chimera is doing, what needs attention and what finished in the last day, from its own
  // work queue. Reading only: pausing, retrying and cancelling stay in the web app.
  async function activity(device, ip, { lang, offset } = {}) {
    const nl = lang === 'nl';
    const since = now() - 24 * 60 * 60 * 1000;
    const jobs = allJobs(nl).filter(job => job && typeof job === 'object');
    // again: the TV may offer to try this failed work again (the queue decides whether it can).
    const row = (job, kind, note = '') => ({ work: String(job.label || job.type || '').slice(0, 63), kind, id: /^[A-Za-z0-9-]{1,40}$/.test(String(job.id || '')) ? String(job.id) : '', again: kind === 'failed' && job.retryable === true, percent: Math.max(0, Math.min(100, Math.round(Number(job.progress?.percent) || 0))),
      when: job.completedAt ? whenText(job.completedAt, nl) : '', note: String(note).replace(/\s+/g, ' ').slice(0, 95), ...artOf(job.gameId) });
    const running = jobs.filter(job => ['queued', 'active', 'retrying'].includes(job.status));
    const recent = jobs.filter(job => Number(job.completedAt) >= since).sort((a, b) => Number(b.completedAt) - Number(a.completedAt));
    const failed = recent.filter(job => job.status === 'error');
    const active = running.map(job => job.status === 'active'
      ? row(job, 'running', job.notice || (Number.isFinite(job.progress?.secondsLeft) && job.progress.secondsLeft > 0 ? etaText(job.progress.secondsLeft, nl) : ''))
      : row(job, 'waiting', job.waitingForConsole ? (nl ? 'Wacht tot de PS5 terug aan staat' : 'Waiting for the PS5 to come back') : job.status === 'retrying' ? (nl ? 'Probeert het zo opnieuw' : 'Will try again shortly') : (nl ? 'Wacht op zijn beurt' : 'Waiting for its turn')));
    const failures = failed.map(job => row(job, 'failed', job.error || ''));
    // Keep active jobs first unless that would push the most recent failure off the first page.
    const shown = active.length >= 20 && failures.length ? [...failures, ...active] : [...active, ...failures];
    const items = [...shown, ...recent.filter(job => job.status === 'done').map(job => row(job, 'done', job.notice || ''))];
    // Whether a Claude session may watch or control this PS5 right now (owner decision B1), so the TV
    // says so on the Activity page too.
    const claude = ['view', 'control'].includes(claudeMode()) ? claudeMode() : 'off';
    return { running: running.length, failed: failed.length, claude, ...tvPage(items, offset) };
  }

  // What finished or failed since this TV last asked. The TV keeps the mark Chimera gave it and sends
  // it back, so nothing is remembered here and nothing is told twice. A first visit has no "before".
  async function since(device, ip, { after, lang } = {}) {
    const nl = lang === 'nl';
    const at = now();
    const mark = String(at);
    const typed = String(after ?? '');
    if (!/^\d{1,15}$/.test(typed)) return { since: '', done: 0, failed: 0, running: 0, items: [], mark };
    const from = Math.max(Math.min(Number(typed), at), at - SINCE_MOST_MS);
    const finished = allJobs(nl).filter(job => job && typeof job === 'object' && ['done', 'error'].includes(job.status) && Number(job.completedAt) > from && Number(job.completedAt) <= at)
      .sort((a, b) => Number(b.completedAt) - Number(a.completedAt));
    const items = finished.slice(0, 4).map(job => ({ work: String(job.label || job.type || '').slice(0, 63), kind: job.status === 'error' ? 'failed' : 'done', when: whenText(job.completedAt, nl),
      note: String((job.status === 'error' ? job.error : job.notice) || '').replace(/\s+/g, ' ').slice(0, 95) }));
    return { since: finished.length ? whenText(from, nl) : '', done: finished.filter(job => job.status === 'done').length, failed: finished.filter(job => job.status === 'error').length, running: 0, items, mark };
  }

  // ---- Reading parts: trophies, save copies and the PS5 itself. Nothing here changes anything. ----
  // Trophies from the history the owner imported; counted here because the TV cannot.
  async function trophies(device, ip, { offset = 0 } = {}) {
    const ctx = context(device, ip);
    let history = []; let read = [];
    try { history = (await invoke('trophy:history-import:library', { limit: 100 }, ctx))?.titles || []; } catch { history = []; }
    // What Chimera last read from this PS5 itself is newer than an imported history, so it wins.
    try { read = (await invoke('trophy:ps5-catalog:kept', {}, ctx))?.items || []; } catch { read = []; }
    const earnedIn = list => list.filter(trophy => trophy.earned === true).length;
    const platinumIn = list => list.some(trophy => trophy.earned === true && String(trophy.grade).toLowerCase() === 'platinum');
    const fromConsole = new Map();
    for (const catalog of read) {
      const id = String(catalog?.titleId || '').toUpperCase(); const list = catalog?.trophies || [];
      if (!ART_ID.test(id) || !list.length || fromConsole.has(id)) continue;
      let name = ''; try { name = String(catalog.game?.title || titleName(id) || ''); } catch { name = String(catalog.game?.title || ''); }
      fromConsole.set(id, { game: (name || id).slice(0, 48), titleId: id, earned: earnedIn(list), total: list.length, platinum: platinumIn(list), ...artOf(id) });
    }
    const rows = [...fromConsole.values()];
    for (const title of history) {
      const list = title.trophies || [];
      if (fromConsole.has(String(title.titleId || '').toUpperCase())) continue;
      const id = String(title.titleId || '').toUpperCase();
      rows.push({ game: String(title.name || title.titleId || title.npCommunicationId || '').slice(0, 48), ...(ART_ID.test(id) && list.length ? { titleId: id } : {}), earned: earnedIn(list), total: list.length, platinum: platinumIn(list), ...artOf(title.titleId) });
    }
    const start = Math.max(0, Number(offset) || 0);
    return { items: rows.slice(start, start + 20), next: start + 20 < rows.length ? start + 20 : null };
  }

  // The trophies of one game, in the order of the game: what Chimera last read from this PS5, else the
  // imported history. A hidden trophy keeps its secret until it is earned. filter 'missing': only the
  // ones still to earn. Reading only.
  async function trophyGame(device, ip, { titleId, offset = 0, filter, lang } = {}) {
    const nl = lang === 'nl';
    const id = String(titleId || '').toUpperCase();
    if (!ART_ID.test(id)) throw coded('COMPANION_TITLE', L('Choose a game from the list.', 'Kies een game uit de lijst.'));
    const ctx = context(device, ip);
    let source = null; let name = ''; let fromConsole = false;
    try { source = ((await invoke('trophy:ps5-catalog:kept', {}, ctx))?.items || []).find(item => String(item?.titleId || '').toUpperCase() === id && (item.trophies || []).length) || null; } catch { source = null; }
    if (source) { name = String(source.game?.title || ''); fromConsole = true; }
    else {
      try { source = ((await invoke('trophy:history-import:library', { limit: 100 }, ctx))?.titles || []).find(item => String(item?.titleId || '').toUpperCase() === id && (item.trophies || []).length) || null; } catch { source = null; }
      if (source) name = String(source.name || '');
    }
    if (!source) throw coded('COMPANION_NO_TROPHIES', L('Chimera has no trophy list of this game.', 'Chimera heeft geen trophylijst van deze game.'), 404);
    if (!name) { try { name = String(titleName(id) || ''); } catch { name = ''; } }
    const all = source.trophies;
    const grades = ['platinum', 'gold', 'silver', 'bronze'];
    const gradeOf = trophy => (grades.includes(String(trophy.grade).toLowerCase()) ? String(trophy.grade).toLowerCase() : 'bronze');
    const counts = {};
    for (const grade of grades) {
      const of = all.filter(trophy => gradeOf(trophy) === grade);
      counts[`${grade}Earned`] = of.filter(trophy => trophy.earned === true).length;
      counts[`${grade}Total`] = of.length;
    }
    const shown = all.filter(trophy => String(filter || '') !== 'missing' || trophy.earned !== true);
    const start = Math.max(0, Number(offset) || 0);
    const cut = (text, most) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, most);
    const items = shown.slice(start, start + 20).map(trophy => {
      const secret = trophy.hidden === true && trophy.earned !== true;
      const at = Date.parse(String(trophy.earnedDateTime || ''));
      const number = Number(trophy.id ?? trophy.trophyId);
      // The trophy's own icon, as Chimera keeps it; never for a hidden one that is not earned yet.
      const icon = !secret && Number.isSafeInteger(number) && number >= 0 && rememberIcon(id, number, trophy.iconUrl);
      // The name comes first: the TV reads each trophy from its name on.
      return { trophy: secret ? (nl ? 'Verborgen trophy' : 'Hidden trophy') : cut(trophy.name, 48) || (nl ? 'Trophy zonder naam' : 'Unnamed trophy'),
        about: secret ? (nl ? 'Je ziet hem zodra je hem hebt.' : 'You see it once you have it.') : cut(trophy.description, 96),
        grade: gradeOf(trophy),
        state: trophy.earned === true ? 'earned' : trophy.earned === false ? 'missing' : 'unknown',
        when: trophy.earned === true && Number.isFinite(at) ? whenText(at, nl) : '', id: Number.isSafeInteger(number) ? number : -1, icon,
        // Unlocking from the TV: a list read from this PS5 itself, a locked trophy that is not hidden, never the platinum.
        can: fromConsole && /^PPS[AB]\d{5}$/.test(id) && trophy.earned === false && !secret && gradeOf(trophy) !== 'platinum' && Number.isSafeInteger(number) };
    });
    const art = artFor(id);
    return { game: (name || id).slice(0, 48), titleId: id, earned: all.filter(trophy => trophy.earned === true).length, total: all.length, missing: all.filter(trophy => trophy.earned === false).length,
      ...counts, fromConsole, cover: Boolean(art), items, next: start + 20 < shown.length ? start + 20 : null, ...(art ? { art } : {}) };
  }

  // Trophy icons the TV may ask for: only those of a page it was given, by game and trophy number.
  const trophyIcons = new Map();
  function rememberIcon(titleId, number, url) {
    if (!renderIcon || !url || !coverFile(String(url))) return false;
    if (trophyIcons.size >= 2000) trophyIcons.clear();
    trophyIcons.set(`${titleId}:${number}`, String(url));
    return true;
  }
  async function trophyIcon(device, ip, { titleId, trophy } = {}) {
    const url = trophyIcons.get(`${String(titleId || '').toUpperCase()}:${Number(trophy)}`);
    const file = url ? coverFile(url) : null;
    if (!file) throw coded('COMPANION_NO_ICON', L('This trophy has no icon to show.', 'Deze trophy heeft geen icoon om te tonen.'), 404);
    try { return { binary: await renderIcon(file) }; }
    catch (error) { audit({ event: 'companion-trophy-icon-failed', titleId: String(titleId), reason: error.message }); throw coded('COMPANION_NO_ICON', L('This icon could not be read.', 'Dit icoon kon niet gelezen worden.'), 404); }
  }

  // "Today, 07:10" in the server's own time zone: the TV has no clock text of its own.
  function whenText(at, nl = false) {
    const time = new Date(Number(at)); if (!Number.isFinite(time.getTime())) return '';
    const day = value => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
    const days = Math.round((day(new Date(now())) - day(time)) / 86_400_000);
    const clock = `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`;
    if (nl && days < 30) return days <= 0 ? `Vandaag, ${clock}` : days === 1 ? `Gisteren, ${clock}` : `${days} dagen geleden`;
    return days <= 0 ? `Today, ${clock}` : days === 1 ? `Yesterday, ${clock}` : days < 30 ? `${days} days ago` : `${time.getFullYear()}-${String(time.getMonth() + 1).padStart(2, '0')}-${String(time.getDate()).padStart(2, '0')}`;
  }

  // The newest save copy per game from Chimera's own save vault. A copy is "kept"; Chimera has no
  // record here of a later check, so the TV does not call it checked.
  async function saves(device, ip, { lang, offset } = {}) {
    const nl = lang === 'nl';
    const copies = (await invoke('ecosystem:saves:list', {}, context(device, ip))) || [];
    const newest = new Map();
    for (const copy of copies) {
      const id = String(copy.titleId || '').toUpperCase();
      if (!/^(?:CUSA|PPSA)\d{5}$/.test(id)) continue;
      if (!newest.has(id) || Number(copy.createdAt) > Number(newest.get(id).createdAt)) newest.set(id, copy);
    }
    const ordered = [...newest.entries()].sort((a, b) => Number(b[1].createdAt) - Number(a[1].createdAt));
    const page = tvPage(ordered, offset);
    return { games: ordered.length, lastCopy: ordered.length ? whenText(ordered[0][1].createdAt, nl) : '',
      ...page, items: page.items.map(([id, copy]) => ({ save: String(titleName(id) || id).slice(0, 48), when: whenText(copy.createdAt, nl), state: 'kept', titleId: id, ...artOf(id) })) };
  }

  const gigabytes = bytes => (bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)} TB` : `${Math.round(bytes / 1e9)} GB`);
  // One answer about this PS5, from what Chimera can observe right now. The firmware is the one
  // entered in Chimera; "Active" for the jailbreak only when a helper answers, which needs one.
  // Only commands a normal signed-in user may run: the per-port service matrix is an expert tool and
  // is not used here.
  async function consoleInfo(device, ip, { lang } = {}) {
    const nl = lang === 'nl';
    const ctx = context(device, ip);
    const [features, profile, drivesOverview] = await Promise.all([
      invoke('console:readiness', {}, ctx).catch(() => []),
      invoke('compatibility:get', {}, ctx).catch(() => null),
      invoke('storage:drives:overview', {}, ctx).catch(() => null),
    ]);
    const list = Array.isArray(features) ? features : [];
    // A feature is "ready" only when its helpers answered, and helpers only run on a jailbroken PS5.
    const answering = list.some(item => item.state === 'ready');
    const reachable = answering || list.some(item => item.state === 'helper_missing');
    const missing = [...new Set(list.flatMap(item => (item.state === 'helper_missing' ? (item.missing || []).map(helper => String(helper.name || helper.helper || '')) : [])).filter(Boolean))];
    const state = !reachable ? 'offline' : missing.length ? 'partly' : 'ready';
    const firmware = String(profile?.firmware || '');
    const drives = (Array.isArray(drivesOverview?.drives) ? drivesOverview.drives : []).slice(0, 8).map(item => {
      const total = Number(item.capacityBytes) || 0;
      const free = Number(item.freeBytes);
      const hasSpace = item.freeBytes != null && total > 0 && Number.isFinite(free) && free >= 0 && free <= total;
      const baseName = String(item.label || item.deviceType || 'Drive');
      const name = item.availabilityState === 'unavailable' ? `${baseName} (${nl ? 'los' : 'off'})` : baseName;
      const gamesLabel = item.gameCount ? ` · ${item.gameCount}g` : '';
      const space = hasSpace
        ? `${gigabytes(total - free)} ${nl ? 'van' : 'of'} ${gigabytes(total)}${gamesLabel}`
        : (item.gameCount ? `${item.gameCount} games` : (nl ? 'Onbekend' : 'Unknown'));
      return { drive: name.slice(0, 24), space: space.slice(0, 32), percent: hasSpace ? Math.round(((total - free) / total) * 100) : 0, connected: Boolean(item.connected), games: Number(item.gameCount || 0) };
    });
    return { state, firmware: /^\d{1,2}\.\d{2}$/.test(firmware) ? firmware : '', jailbreak: answering ? (nl ? 'Actief' : 'Active') : '', helpers: !reachable ? '' : missing.length ? (nl ? `${missing.length} niet actief` : `${missing.length} not running`) : nl ? 'Alle actief' : 'All running',
      missing: missing.length ? `${nl ? 'Niet actief' : 'Not running'}: ${missing.slice(0, 2).join(', ')}${missing.length > 2 ? (nl ? ` en nog ${missing.length - 2}` : ` and ${missing.length - 2} more`) : ''}`.slice(0, 64) : '', checked: whenText(now(), nl), drives };
  }

  // ROMs from the owner's library on the server (2026-11-20). Without a system: the systems with
  // games. With one: its emulators on this PS5 and a page of its games, marked when they are
  // already in the chosen emulator's folder. Reading only; copying is a plan like any other.
  const ROM_PAGE = 20;
  const ROM_CONSOLE_LOOKUP_MS = 750;
  let romConsoleLookup = null;

  function pickRomDestination(targets, emulator) {
    const emulators = (targets?.emulators || []).slice(0, 8);
    const general = emulators.filter(item => !item.only && !Array.isArray(item.accepted));
    const route = emulators.find(item => item.id === String(emulator || ''))
      || general.find(item => item.installed === true) || general[0]
      || emulators.find(item => item.installed === true) || emulators[0];
    return { emulators, route };
  }

  async function readRomConsole(ctx, system, emulator) {
    // An outstanding read can hold the console lock after the TV has moved on.
    // Keep at most one lookup queued and fall back to the server's destination catalog.
    if (romConsoleLookup) return null;
    let expired = false;
    let observed = null;
    const lookup = (async () => {
      const targets = await invoke('roms:targets', { system }, ctx);
      observed = { targets, names: [] };
      const { route } = pickRomDestination(targets, emulator);
      if (route && !expired) {
        try {
          const presence = await invoke('roms:present', { system, emulator: route.id, place: 'internal' }, ctx);
          return { targets, names: presence?.names || [] };
        }
        catch { /* The server list remains usable without presence information. */ }
      }
      return observed;
    })().catch(() => null).finally(() => { romConsoleLookup = null; });
    romConsoleLookup = lookup;
    let timer;
    try {
      return await Promise.race([lookup, new Promise(resolve => {
        timer = setTimeout(() => { expired = true; resolve(observed); }, ROM_CONSOLE_LOOKUP_MS);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function romSelection(device, ip, { system, emulator } = {}) {
    const ctx = context(device, ip);
    const library = await invoke('roms:library', {}, ctx);
    if (!library?.available) return { available: false, systems: [], emulators: [], all: [] };
    const systems = (library.systems || []).filter(item => item.count > 0).slice(0, 24).map(item => ({ sid: String(item.id).slice(0, 15), slabel: fit(item.label, 30), scount: Number(item.count) || 0 }));
    const chosen = systems.find(item => item.sid === String(system || ''));
    if (!chosen) return { available: true, systems, emulators: [], all: [] };
    const listed = await invoke('roms:games', { system: chosen.sid }, ctx);
    const live = await readRomConsole(ctx, chosen.sid, emulator);
    let targets = live?.targets;
    if (!targets) {
      try { targets = await invoke('roms:targets', { system: chosen.sid, serverOnly: true, emulator }, ctx); }
      catch { targets = null; }
    }
    const { emulators: destinations, route } = pickRomDestination(targets, emulator);
    const emulators = destinations.map(item => ({ eid: String(item.id).slice(0, 23), ename: fit(item.name || 'ROM folder', 32), einstalled: item.installed ?? null }));
    const here = new Set(live?.names || []);
    const fits = item => (route?.accepted ? route.accepted.includes(item.name) : !route?.only || String(item.name).toLowerCase().includes(route.only));
    const all = (listed?.items || []).filter(fits);
    return { available: true, systems, chosen: chosen.sid, chosenLabel: chosen.slabel, emulator: route?.id || '', emulators, all, here };
  }

  async function roms(device, ip, { system, emulator, offset } = {}) {
    const { all, here, ...selection } = await romSelection(device, ip, { system, emulator });
    const start = Math.max(0, Math.min(Number(offset) || 0, Math.max(0, all.length - 1)));
    const games = all.slice(start, start + ROM_PAGE).map(item => ({ gname: fit(item.name, 70), gsize: sizeText(item.size), ghere: here.has(item.name), gkey: sha256(item.name).slice(0, 16) }));
    return { ...selection, games, total: all.length, offset: start };
  }

  // Game updates through PatchDL on this PS5 (2026-11-20): whether it runs and the games it has an
  // update for. Reading only; an update is a plan like any other, and PatchDL does the work on the PS5.
  async function updates(device, ip, { lang } = {}) {
    const ctx = context(device, ip);
    const nl = lang === 'nl';
    let status;
    try { status = await invoke('patchdl:status', {}, ctx); } catch { return { running: false, reviewed: false, autostart: '', note: nl ? 'Chimera kan PatchDL nu niet bereiken.' : 'Chimera cannot reach PatchDL right now.', updates: [] }; }
    const autostart = status?.autostart === true ? 'yes' : status?.autostart === false ? 'no' : '';
    if (!status?.running) return { running: false, reviewed: false, autostart, note: nl ? 'PatchDL draait niet op deze PS5.' : 'PatchDL is not running on this PS5.', updates: [] };
    if (!status.versionReviewed) {
      const note = status.problem?.code === 'PATCHDL_VERSION'
        ? (nl ? 'Deze PatchDL-versie moet eerst worden gecontroleerd.' : 'This PatchDL version needs review before it can be used.')
        : (nl ? 'Chimera kon PatchDL niet verifiëren.' : 'Chimera could not verify PatchDL.');
      return { running: true, reviewed: false, autostart, note, updates: [] };
    }
    const listed = await invoke('patchdl:titles', {}, ctx);
    const stateText = job => !job ? '' : ({ queued: nl ? 'Wacht' : 'Waiting', active: nl ? 'Downloadt' : 'Downloading', downloading: nl ? 'Downloadt' : 'Downloading', paused: nl ? 'Gepauzeerd' : 'Paused', done: nl ? 'Gedownload' : 'Downloaded' }[job.state] || (nl ? 'Gestopt' : 'Stopped'));
    const rows = (listed?.titles || []).filter(item => item.canUpdate || item.download).slice(0, 20).map(item => ({
      uid: String(item.titleId), uname: fit(item.name, 48), ufrom: String(item.installedVersion || '').slice(0, 9), uto: String(item.latestVersion || '').slice(0, 9), usize: sizeText(item.sizeBytes),
      ustate: stateText(item.download), upercent: Math.max(0, Math.min(100, Math.round(Number(item.download?.progress) || 0))), ucan: !status.rescanning && item.canUpdate === true && (!item.download || ['error', 'failed'].includes(item.download.state)), ...artOf(item.titleId) }));
    const note = status.rescanning ? (nl ? 'PatchDL zoekt naar updates…' : 'PatchDL is checking for updates…')
      : rows.length ? '' : (nl ? 'Geen enkele game heeft een update nodig.' : 'No game needs an update.');
    return { running: true, reviewed: true, autostart, note, updates: rows };
  }

  async function planApp(device, ip, { appId } = {}) {
    prune();
    const id = String(appId || '');
    const recipe = APP_ID.test(id) ? tvApp(id) : null;
    if (!recipe) throw coded('COMPANION_APP', L('Choose an app from the list.', 'Kies een app uit de lijst.'));
    let reviewed;
    // The install service refuses with its own reason (updates itself, not connected, no checked download).
    try { reviewed = await invoke('ecosystem:native-bundles:app-plan', { componentId: recipe.id }, context(device, ip)); }
    catch (error) { throw Object.assign(error, { statusCode: error.statusCode || 409 }); }
    // One open plan per device: a new plan replaces the previous one.
    plans = plans.filter(item => item.deviceId !== device.id);
    const token = random(16).toString('hex');
    const code = String(random(4).readUInt32BE(0) % 10_000).padStart(4, '0');
    const record = { id: random(8).toString('hex'), tokenHash: sha256(token), codeHash: sha256(code), deviceId: device.id, ip: String(ip || ''), route: 'native-app', appId: recipe.id, appPlanId: reviewed.planId, appConfirmation: reviewed.requiredConfirmation, expiresAt: now() + PLAN_TTL_MS };
    plans.push(record);
    audit({ event: 'companion-plan', deviceId: device.id, appId: recipe.id, route: record.route, action: reviewed.action });
    return { planId: record.id, planToken: token, confirmCode: code, expiresAt: record.expiresAt, show: { appId: recipe.id, name: String(recipe.name).slice(0, 48), action: reviewed.action === 'update' ? 'update' : 'install', releaseTag: String(reviewed.releaseTag || '').slice(0, 24) } };
  }

  // Small actions from the TV that are not an install: the Startup list, trying failed work again and
  // putting the cheat files on the PS5. Each is planned against the situation as it is, shown on the
  // TV in ready text, and carried out only after the same single-use confirmation as an install.
  async function planAction(device, ip, { action, target, lang } = {}) {
    prune();
    const nl = lang === 'nl';
    const ctx = context(device, ip);
    const kind = String(action || '');
    const record = { route: 'action', action: kind };
    let show;
    try {
      if (kind === 'startup') {
        const planned = await invoke('autoloader:startup-change-plan', { fileName: String(target || '') }, ctx);
        Object.assign(record, { input: planned });
        show = planned.action === 'add'
          ? { headline: nl ? `Start ${planned.fileName} mee met de PS5` : `Start ${planned.fileName} with the PS5`, detail: nl ? 'Chimera zet deze payload onderaan de opstartlijst en bewaart de vorige lijst.' : 'Chimera puts this payload at the end of the Startup list and keeps the previous list.', warning: nl ? 'Dit werkt vanaf de volgende start van de PS5.' : 'This takes effect the next time the PS5 starts.' }
          : { headline: nl ? `Start ${planned.fileName} niet meer mee` : `Stop starting ${planned.fileName}`, detail: nl ? 'Chimera haalt deze payload van de opstartlijst en bewaart de vorige lijst.' : 'Chimera takes this payload off the Startup list and keeps the previous list.', warning: nl ? 'Dit werkt vanaf de volgende start van de PS5.' : 'This takes effect the next time the PS5 starts.' };
      } else if (kind === 'startup-previous') {
        const planned = await invoke('autoloader:startup-restore-plan', {}, ctx);
        Object.assign(record, { input: { backup: planned.backup, base: planned.base } });
        show = { headline: nl ? 'Zet de vorige opstartlijst terug' : 'Put the previous Startup list back', detail: nl ? `De lijst van ${whenText(planned.keptAt, true)}, met ${planned.payloads} payloads. De huidige lijst wordt bewaard.` : `The list from ${whenText(planned.keptAt, false)}, with ${planned.payloads} payloads. The list of now is kept.`, warning: nl ? 'Dit werkt vanaf de volgende start van de PS5.' : 'This takes effect the next time the PS5 starts.' };
      } else if (kind === 'again') {
        const job = (transferJobs() || []).find(item => String(item?.id) === String(target || ''));
        if (!job || job.status !== 'error' || job.retryable !== true) throw coded('COMPANION_ACTION', L('This work cannot be tried again from here.', 'Dit werk kan van hieruit niet opnieuw geprobeerd worden.'));
        Object.assign(record, { input: { id: String(job.id) } });
        show = { headline: nl ? 'Probeer opnieuw' : 'Try again', detail: String(job.label || '').slice(0, 95), warning: '' };
      } else if (kind === 'claude-off') {
        // The stop from the couch (2026-11-17): the TV may turn Claude control off, never on.
        if (!['view', 'control'].includes(claudeMode())) throw coded('COMPANION_ACTION', L('Claude control is already off.', 'Claude-bediening staat al uit.'));
        Object.assign(record, { input: {} });
        show = { headline: nl ? 'Zet Claude-bediening uit' : 'Turn Claude control off', detail: nl ? 'Claude kan deze PS5 dan niet meer zien of bedienen. Weer aanzetten doe je in de Chimera-webapp.' : 'Claude can then no longer see or use this PS5. Turning it on again is done in the Chimera web app.', warning: '' };
      } else if (kind === 'cheats') {
        const stats = await invoke('cheats:stats', {}, ctx);
        const count = Number(stats?.files ?? stats?.total ?? stats?.count ?? 0);
        if (!(count > 0)) throw coded('COMPANION_ACTION', L('Chimera has no cheat files yet. Download them in the web app first.', 'Chimera heeft nog geen cheatbestanden. Download ze eerst in de webapp.'));
        Object.assign(record, { input: {} });
        show = { headline: nl ? 'Zet de cheatbestanden op deze PS5' : 'Put the cheat files on this PS5', detail: nl ? `${count} bestanden, in de map waar je cheatmenu ze zoekt. Aanzetten doe je in het spel, met het cheatmenu van je jailbreak.` : `${count} files, in the folder your cheat menu reads. You turn cheats on in the game, with the cheat menu of your jailbreak.`, warning: nl ? 'Dit duurt enkele minuten.' : 'This takes a few minutes.' };
      } else if (kind === 'package') {
        // A .pkg of a game that is on this PS5. The chain refuses with its own reason (not running, busy).
        const planned = await invoke('ps5-console-package:preview', { titleId: String(target || '').toUpperCase() }, ctx);
        if (planned.busy) throw coded('COMPANION_ACTION', L('Chimera is already making a package of a game. Wait until that is done.', 'Chimera maakt al een pakket van een game. Wacht tot dat klaar is.'));
        Object.assign(record, { input: { titleId: planned.titleId } });
        show = { headline: nl ? `Maak een .pkg van ${planned.name}` : `Make a .pkg of ${planned.name}`,
          detail: nl ? 'Chimera kopieert de game van deze PS5, maakt er een pakket van en zet dat in je library. Op de PS5 verandert niets.' : 'Chimera copies the game from this PS5, makes a package of it and puts it in your library. Nothing on the PS5 changes.',
          warning: planned.updateLeftOut ? (nl ? 'Laat de game open tot dit klaar is; dit kan lang duren. De update van deze game komt niet in het pakket.' : 'Leave the game open until this is done; it can take a long time. The update of this game is not put in the package.')
            : nl ? 'Laat de game open tot dit klaar is; dit kan lang duren.' : 'Leave the game open until this is done; it can take a long time.' };
      } else if (kind === 'trophy') {
        // One exact trophy of one game: "PPSA01234.17". Chimera reads the PS5 again, and its own dry
        // run decides whether this trophy can be written now; the TV shows what that dry run bound.
        const [, titleId, number] = /^(PPS[AB]\d{5})\.(\d{1,3})$/.exec(String(target || '')) || [];
        if (!titleId) throw coded('COMPANION_ACTION', L('Choose a trophy from the list.', 'Kies een trophy uit de lijst.'));
        const trophyId = Number(number);
        const catalog = await invoke('trophy:ps5-catalog', { titleId }, ctx);
        const chosen = (catalog?.trophies || []).find(item => item.id === trophyId);
        if (!chosen || !catalog.consoleProfileContext || chosen.earned !== false || String(chosen.grade).toLowerCase() === 'platinum') {
          throw coded('COMPANION_ACTION', L('This trophy is not a locked trophy in the list Chimera just read from the PS5.', 'Deze trophy staat niet als vergrendeld in de lijst die Chimera net van de PS5 las.'));
        }
        const selection = { titleId, trophyId, closed: true, consoleProfileContext: catalog.consoleProfileContext };
        const reviewed = await invoke('trophy:ps5-unlock-one', { ...selection, dryRun: true }, ctx);
        const trophyName = fit(chosen.name || `#${trophyId}`, 60);
        const gameName = fit(catalog.game?.title || titleId, 40);
        Object.assign(record, { input: { ...selection, confirmation: reviewed.requiredConfirmation, reviewToken: reviewed.reviewToken }, trophyName });
        const gradeText = { bronze: nl ? 'Brons' : 'Bronze', silver: nl ? 'Zilver' : 'Silver', gold: nl ? 'Goud' : 'Gold' }[String(chosen.grade).toLowerCase()] || '';
        show = { headline: nl ? `Ontgrendel: ${trophyName}` : `Unlock: ${trophyName}`,
          detail: nl ? `${gradeText ? `${gradeText}, ` : ''}${gameName}. Chimera bewaart eerst de huidige trophygegevens, schrijft deze ene trophy en leest ze terug van de PS5.` : `${gradeText ? `${gradeText}, ` : ''}${gameName}. Chimera first keeps the trophy data of now, writes this one trophy and reads it back from the PS5.`,
          warning: nl ? 'Sluit de game eerst. Het tijdstip wordt nu; dit blijft lokaal op deze PS5 en is geen PSN-geschiedenis.' : 'Close the game first. The time will be now; this stays local on this PS5 and is not PSN history.' };
      } else if (kind === 'saves') {
        // A new save copy of one game, made from the TV. Older copies are all kept: a copy made here
        // never lets Chimera clear old ones (owner decision 2026-11-15).
        const id = String(target || '').toUpperCase();
        if (!/^(?:CUSA|PPSA)\d{5}$/.test(id)) throw coded('COMPANION_TITLE', L('Choose a game.', 'Kies een game.'));
        let name = ''; try { name = String(titleName(id) || ''); } catch { name = ''; }
        Object.assign(record, { input: { titleId: id, name: (name || id).slice(0, 48) } });
        show = { headline: nl ? `Kopieer de saves van ${name || id}` : `Copy the saves of ${name || id}`,
          detail: nl ? 'Chimera kopieert de saves van deze game van deze PS5 en bewaart de kopie bij de andere. Oudere kopieën blijven allemaal bewaard; op de PS5 verandert niets.' : 'Chimera copies the saves of this game from this PS5 and keeps the copy with the others. All older copies are kept; nothing on the PS5 changes.',
          warning: nl ? 'Sluit de game eerst, zodat de saves volledig zijn.' : 'Close the game first, so the saves are complete.' };
      } else if (kind === 'rom') {
        // One game from the ROM library to the folder an emulator on this PS5 reads. target:
        // "<system>.<emulator>.<key>", the key being the one the ROM list gave for that game (the TV app
        // sends only letters, digits, dot, dash and underscore).
        const [systemId, emulatorId, key] = String(target || '').split('.');
        const listed = await romSelection(device, ip, { system: systemId, emulator: emulatorId });
        const route = listed.emulators.find(item => item.eid === emulatorId);
        if (!listed.chosen || !route) throw coded('COMPANION_ACTION', L('Choose a system and an emulator from the list.', 'Kies een systeem en een emulator uit de lijst.'));
        const game = listed.all.find(item => sha256(item.name).slice(0, 16) === String(key || ''));
        if (!game) throw coded('COMPANION_ACTION', L('This game is unavailable for the selected emulator.', 'Deze game is niet beschikbaar voor de gekozen emulator.'));
        Object.assign(record, { input: { system: listed.chosen, emulator: route.eid, place: 'internal', names: [game.name] }, gameName: fit(game.name, 70), emulatorName: route.ename });
        show = { headline: nl ? `Kopieer ${fit(game.name, 50)} naar de PS5` : `Copy ${fit(game.name, 50)} to the PS5`,
          detail: nl ? `Voor ${route.ename}${sizeText(game.size) ? `, ${sizeText(game.size)}` : ''}. Chimera kopieert de game van je server naar de map die ${route.ename} leest; staat hij er al, dan slaat Chimera hem over.` : `For ${route.ename}${sizeText(game.size) ? `, ${sizeText(game.size)}` : ''}. Chimera copies the game from your server to the folder ${route.ename} reads; when it is already there, Chimera skips it.`,
          warning: route.einstalled === false ? (nl ? `${route.ename} staat nog niet op deze PS5; je kunt hem later installeren.` : `${route.ename} is not on this PS5 yet; you can install it later.`) : '' };
      } else if (kind === 'update') {
        // One official update through PatchDL on this PS5. target: the title ID from the Updates list.
        const titleId = String(target || '').toUpperCase();
        const planned = await invoke('patchdl:update-plan', { titleId }, ctx);
        Object.assign(record, { input: { planId: planned.planId }, gameName: fit(planned.name || titleId, 48), toVersion: planned.toVersion, titleId });
        show = { headline: nl ? `Werk ${fit(planned.name || titleId, 40)} bij naar ${planned.toVersion}` : `Update ${fit(planned.name || titleId, 40)} to ${planned.toVersion}`,
          detail: nl ? `PatchDL downloadt de update${sizeText(planned.sizeBytes) ? ` (${sizeText(planned.sizeBytes)})` : ''} op deze PS5 en installeert hem. Chimera telt de game als bijgewerkt na de volgende PS5-scan.` : `PatchDL downloads the update${sizeText(planned.sizeBytes) ? ` (${sizeText(planned.sizeBytes)})` : ''} on this PS5 and installs it. Chimera counts the game as updated after its next PS5 scan.`,
          warning: nl ? 'Laat de PS5 aan tot de update klaar is. Je volgt hem bij Activiteit.' : 'Keep the PS5 on until the update is done. You can follow it in Activity.' };
      } else if (kind === 'patchdl-start') {
        const status = await invoke('patchdl:status', {}, ctx);
        if (status?.running) throw coded('COMPANION_ACTION', L('PatchDL is already running on this PS5.', 'PatchDL draait al op deze PS5.'));
        Object.assign(record, { input: status?.targetId ? { targetId: status.targetId } : {} });
        show = { headline: nl ? 'Start PatchDL' : 'Start PatchDL', detail: nl ? 'Chimera stuurt de gecontroleerde PatchDL 0.3.13 naar deze PS5. PatchDL zoekt daarna officiële updates voor je games.' : 'Chimera sends the checked PatchDL 0.3.13 to this PS5. PatchDL then looks for official updates for your games.',
          warning: status?.autostart === true ? '' : (nl ? 'Wil je dat PatchDL altijd meestart? Zet het op de opstartlijst in de webapp.' : 'Want PatchDL to start every time? Put it on the Startup list in the web app.') };
      } else if (kind === 'app') {
        // The Chimera app itself, through the same checked install the web app uses. Only when the
        // PS5 has this app as Chimera placed it and Chimera has another build; the rest stays in the web app.
        const status = await invoke('companion:app-status', {}, ctx);
        if (status?.state === 'current') throw coded('COMPANION_APP_CURRENT', L('This PS5 already has the newest Chimera app.', 'Deze PS5 heeft al de nieuwste Chimera-app.'));
        if (status?.state === 'not-connected') throw coded('COMPANION_ACTION', L('Chimera cannot reach the files of this PS5 right now.', 'Chimera kan nu niet bij de bestanden van deze PS5.'));
        if (status?.state !== 'differs') throw coded('COMPANION_ACTION', L('Update this app in the Chimera web app, under Settings.', 'Werk deze app bij in de Chimera-webapp, onder Instellingen.'));
        const planned = await invoke('companion:app-plan', {}, ctx);
        Object.assign(record, { input: { planId: planned.planId, confirmation: planned.requiredConfirmation } });
        show = { headline: nl ? 'Werk de Chimera-app bij' : 'Update the Chimera app', detail: nl ? 'Chimera zet de nieuwe versie op deze PS5 en controleert elk bestand. De vorige versie blijft bewaard; ongedaan maken kan in de webapp.' : 'Chimera places the new version on this PS5 and checks every file. The previous version is kept; undo is in the web app.',
          warning: nl ? 'Dit duurt ongeveer een minuut. Sluit daarna deze app en open hem opnieuw.' : 'This takes about a minute. Then close this app and open it again.' };
      } else throw coded('COMPANION_ACTION', L('Chimera does not know this action.', 'Chimera kent deze actie niet.'));
    } catch (error) { throw Object.assign(error, { statusCode: error.statusCode || 409 }); }
    plans = plans.filter(item => item.deviceId !== device.id);
    const token = random(16).toString('hex');
    const code = String(random(4).readUInt32BE(0) % 10_000).padStart(4, '0');
    Object.assign(record, { id: random(8).toString('hex'), tokenHash: sha256(token), codeHash: sha256(code), deviceId: device.id, ip: String(ip || ''), lang: nl ? 'nl' : 'en', expiresAt: now() + PLAN_TTL_MS });
    plans.push(record);
    audit({ event: 'companion-plan', deviceId: device.id, route: 'action', action: kind });
    const cut = text => String(text || '').replace(/\s+/g, ' ').slice(0, 159);
    return { planId: record.id, planToken: token, confirmCode: code, expiresAt: record.expiresAt, show: { action: kind, headline: cut(show.headline).slice(0, 79), detail: cut(show.detail), warning: cut(show.warning) } };
  }

  async function runAction(device, ip, record) {
    const ctx = context(device, ip);
    const nl = record.lang === 'nl';
    if (record.action === 'startup') {
      await invoke('autoloader:startup-change', record.input, ctx);
      return { kind: 'done', message: nl ? 'De opstartlijst is gewijzigd. De vorige lijst is bewaard.' : 'The Startup list was changed. The previous list was kept.' };
    }
    if (record.action === 'startup-previous') {
      await invoke('autoloader:startup-restore', record.input, ctx);
      return { kind: 'done', message: nl ? 'De vorige opstartlijst staat terug.' : 'The previous Startup list is back.' };
    }
    if (record.action === 'claude-off') {
      await invoke('ps5-control:set-mode', { mode: 'off', actor: 'tv' }, ctx);
      audit({ event: 'companion-claude-off', deviceId: device.id });
      return { kind: 'done', message: nl ? 'Claude-bediening staat uit.' : 'Claude control is off.' };
    }
    if (record.action === 'again') {
      const result = await invoke('transfer:retry', record.input, ctx);
      if (!result?.success) throw coded('COMPANION_ACTION', L('This work could not be started again.', 'Dit werk kon niet opnieuw gestart worden.'));
      return { kind: 'started', message: nl ? 'Chimera probeert het opnieuw. Volg het onder Activiteit.' : 'Chimera is trying again. Follow it under Activity.' };
    }
    if (record.action === 'package') {
      // The chain looks at the PS5 again: the game must still be running.
      const started = await invoke('ps5-console-package:start', record.input, ctx);
      audit({ event: 'companion-console-package', deviceId: device.id, titleId: record.input.titleId, chainId: started?.id });
      return { kind: 'started', watchId: started?.id ? 'pkg-' + started.id : null, titleId: String(record.input.titleId || '').toUpperCase(), message: nl ? 'Chimera kopieert de game en maakt het pakket. Laat de game open en volg het onder Activiteit.' : 'Chimera is copying the game and making the package. Leave the game open and follow it under Activity.' };
    }
    if (record.action === 'app') {
      // The install service checks its own plan again: same console, same build, same address.
      const started = await invoke('companion:app-install', record.input, ctx);
      audit({ event: 'companion-app-self-update', deviceId: device.id, jobId: started?.jobId });
      return { kind: 'started', watchId: started?.jobId, message: nl ? 'Chimera zet de nieuwe versie op deze PS5. Volg het onder Activiteit; sluit daarna deze app en open hem opnieuw.' : 'Chimera is placing the new version on this PS5. Follow it under Activity; then close this app and open it again.' };
    }
    if (record.action === 'trophy') {
      // The unlock service checks again: same console, same trophy list, the game closed, its own
      // review of two minutes. Owner decision 2026-11-14: a TV confirmation of a paired app stands
      // for the typed confirmation, for one exact trophy at a time.
      const result = await invoke('trophy:ps5-unlock-one', record.input, ctx);
      if (result?.status !== 'completed') throw coded('COMPANION_ACTION', L('Chimera could not confirm this trophy on the PS5. Look under Trophies in the web app.', 'Chimera kon deze trophy niet bevestigen op de PS5. Kijk onder Trophies in de webapp.'));
      audit({ event: 'companion-trophy-unlocked', deviceId: device.id, titleId: record.input.titleId, trophyId: record.input.trophyId, operationId: result?.operationId });
      // The kept list is what the TV shows; read it again so the trophy shows as earned.
      try { await invoke('trophy:ps5-catalog', { titleId: record.input.titleId }, ctx); } catch { /* the next read brings it */ }
      return { kind: 'done', message: nl ? `Ontgrendeld: ${record.trophyName}. Chimera heeft het teruggelezen van de PS5.` : `Unlocked: ${record.trophyName}. Chimera read it back from the PS5.` };
    }
    if (record.action === 'update') {
      const result = await invoke('patchdl:update', record.input, ctx);
      audit({ event: 'companion-patchdl-update', deviceId: device.id, titleId: record.titleId, toVersion: result?.toVersion });
      return { kind: 'done', message: nl ? `De update van ${record.gameName} is gestart; je volgt hem bij Activiteit.` : `The update of ${record.gameName} has started; you can follow it in Activity.` };
    }
    if (record.action === 'patchdl-start') {
      const result = await invoke('patchdl:start', record.input, ctx);
      audit({ event: 'companion-patchdl-start', deviceId: device.id, ready: result?.ready === true });
      const ready = result?.ready === true || result?.alreadyRunning === true;
      const message = ready ? (nl ? 'PatchDL draait. Open Updates opnieuw om de lijst te zien.' : 'PatchDL is running. Open Updates again to see the list.')
        : (nl ? 'PatchDL antwoordt nog niet. Vernieuw Updates om de status te controleren.' : 'PatchDL has not responded yet. Refresh Updates to check its status.');
      return { kind: 'done', message };
    }
    if (record.action === 'rom') {
      const result = await invoke('roms:copy', record.input, ctx);
      const queued = (result?.jobs || []).length;
      audit({ event: 'companion-rom-copy', deviceId: device.id, system: record.input.system, emulator: record.input.emulator, files: queued });
      return { kind: 'done', message: queued ? (nl ? `${record.gameName} wordt gekopieerd; je ziet het bij Activiteit.` : `${record.gameName} is being copied; you can follow it in Activity.`)
        : (nl ? `${record.gameName} staat al op deze PS5.` : `${record.gameName} is already on this PS5.`) };
    }
    if (record.action === 'saves') {
      // Runs on after the answer, like the cheat copy; never with clearing of older copies.
      const { titleId, name } = record.input;
      const work = startOwnWork(`Copy the saves of ${name}`, `Kopieer de saves van ${name}`, titleId);
      Promise.resolve().then(() => invoke('ecosystem:saves:snapshot', { titleId, enforceRetention: false, purpose: 'tv' }, ctx)).then(result => {
        Object.assign(work, { status: 'done', completedAt: now(), progress: { percent: 100 } });
        audit({ event: 'companion-saves-copied', deviceId: device.id, titleId, snapshotId: result?.id });
      }, error => {
        Object.assign(work, { status: 'error', completedAt: now(), error: String(error?.message || error).replace(/\s+/g, ' ').slice(0, 160) });
        audit({ event: 'companion-saves-copy-failed', deviceId: device.id, titleId, error: String(error?.message || error).slice(0, 160) });
      });
      return { kind: 'started', watchId: work.id, titleId, message: nl ? 'Chimera kopieert de saves. Volg het onder Activiteit.' : 'Chimera is copying the saves. Follow it under Activity.' };
    }
    // The copy takes minutes; it runs on after the answer. Its outcome is in the audit log and, until
    // Chimera restarts, under Activity on the TV.
    const work = startOwnWork('Put the cheat files on this PS5', 'Zet de cheatbestanden op deze PS5');
    Promise.resolve().then(() => invoke('cheats:ftp-install', {}, ctx)).then(result => {
      const count = Number(result?.count);
      Object.assign(work, { status: 'done', completedAt: now(), progress: { percent: 100 }, notice: Number.isFinite(count) ? `${count} files` : '', noticeNl: Number.isFinite(count) ? `${count} bestanden` : '' });
      audit({ event: 'companion-cheats-placed', deviceId: device.id, count: result?.count });
    }, error => {
      Object.assign(work, { status: 'error', completedAt: now(), error: String(error?.message || error).slice(0, 160) });
      audit({ event: 'companion-cheats-failed', deviceId: device.id, error: String(error?.message || error).slice(0, 160) });
    });
    return { kind: 'started', watchId: work.id, message: nl ? 'Chimera kopieert de cheatbestanden. Dit duurt enkele minuten; volg het onder Activiteit.' : 'Chimera is copying the cheat files. This takes a few minutes; follow it under Activity.' };
  }

  // Attribute completion only to an operation whose ID the confirmed action returned.
  let watches = [];
  const told = new Set();

  const receiptOwner = (device, ip) => sha256(JSON.stringify([device.id, String(ip || ''), activeProfile()]));
  const receiptUnavailable = () => coded('COMPANION_CONFIRMATION_STATUS', L('Check the confirmation status before trying again.', 'Controleer de bevestigingsstatus voordat je opnieuw probeert.'), 503);

  function confirmationStatus(device, ip, { planId } = {}) {
    try {
      const receipt = receipts?.get(String(planId || ''), receiptOwner(device, ip));
      return receipt?.answer || { accepted: false, state: receipt ? 'unknown' : 'unavailable' };
    } catch {
      throw receiptUnavailable();
    }
  }

  async function confirm(device, ip, args = {}) {
    const owner = receiptOwner(device, ip);
    const { watchId, watchWork, titleId, ...answer } = await confirmPlan(device, ip, args, owner);
    const jobId = watchId || answer.jobId;
    if (notify && jobId) {
      const record = { deviceId: device.id, lang: args.lang === 'nl' ? 'nl' : 'en', from: now(), jobId: String(jobId), work: watchWork };
      watches = [...watches.filter(watch => watch.from + WATCH_MS > now()), record].slice(-20);
    }
    if (receipts) {
      // The response proves acceptance only. Installation still requires its usual post-scan.
      const { accepted, kind, installed } = answer;
      try { receipts.finish(args.planId, owner, { accepted, kind, installed, ...(jobId != null ? { jobId: String(jobId).slice(0, 100) } : {}) }); }
      catch (error) { audit({ event: 'companion-confirmation-receipt-failed', deviceId: device.id, reason: error.code || 'write-failed' }); }
    }
    return answer;
  }
  async function checkFinished() {
    watches = watches.filter(watch => watch.from + WATCH_MS > now());
    if (!notify || !watches.length) return 0;
    let sent = 0;
    for (const watch of watches) {
      const nl = watch.lang === 'nl';
      for (const job of allJobs(nl)) {
        if (!job || typeof job !== 'object' || job.id === undefined || job.id === null || !['done', 'error'].includes(job.status)) continue;
        const id = String(job.id);
        const watchedId = String(watch.work?.forwardedJobId || watch.jobId);
        const ours = id === watchedId || String(job.operationId || '') === watchedId;
        if (!ours || told.has(id)) continue;
        if (told.size >= 500) told.clear();
        told.add(id);
        const label = String(job.label || job.type || '').replace(/\s+/g, ' ').slice(0, 80);
        const failed = job.status === 'error';
        const message = failed ? (nl ? `Mislukt: ${label}` : `Failed: ${label}`) : (nl ? `Klaar: ${label}` : `Done: ${label}`);
        const subMessage = failed ? String(job.error || '').replace(/\s+/g, ' ').slice(0, 120) : (nl ? 'Gestart vanaf de tv, in Chimera' : 'Started from the TV, in Chimera');
        try { await notify({ message, subMessage }); sent += 1; audit({ event: 'companion-work-told', deviceId: watch.deviceId, jobId: id, outcome: job.status }); }
        catch (error) { audit({ event: 'companion-work-tell-failed', deviceId: watch.deviceId, jobId: id, reason: String(error?.message || error).slice(0, 160) }); }
      }
    }
    return sent;
  }

  async function confirmPlan(device, ip, { planId, planToken, confirmCode } = {}, owner) {
    prune();
    const recent = (confirms.get(device.id) || []).filter(at => at > now() - 60_000);
    if (recent.length >= CONFIRMS_PER_MINUTE) throw coded('COMPANION_RATE_LIMIT', L('Wait a moment before confirming again.', 'Wacht even voordat je opnieuw bevestigt.'), 429);
    confirms.set(device.id, [...recent, now()]);
    const id = String(planId || '');
    const record = plans.find(item => item.id === id);
    // A plan is used once, whatever the outcome below.
    plans = plans.filter(item => item !== record);
    const refuse = reason => { audit({ event: 'companion-confirm-refused', deviceId: device.id, reason }); return coded('COMPANION_PLAN_INVALID', L('This confirmation is no longer valid. Start again from the game.', 'Deze bevestiging is niet meer geldig. Begin opnieuw bij de game.'), 409); };
    if (!record) {
      if (receipts) {
        let previous;
        try { previous = receipts.get(id, owner); }
        catch { throw receiptUnavailable(); }
        if (previous) throw receiptUnavailable();
      }
      throw refuse('unknown-or-expired');
    }
    if (record.deviceId !== device.id || record.ip !== String(ip || '')) throw refuse('other-device');
    if (!sameHash(sha256(String(planToken || '')), record.tokenHash) || !sameHash(sha256(String(confirmCode || '')), record.codeHash)) throw refuse('token-or-code');
    if (receipts) {
      try { receipts.begin(id, owner); }
      catch { throw receiptUnavailable(); }
    }
    if (record.route === 'action') {
      let outcome;
      try { outcome = await runAction(device, ip, record); }
      catch (error) { audit({ event: 'companion-confirm-refused', deviceId: device.id, reason: String(error.code || 'action-failed') }); throw Object.assign(error, { statusCode: error.statusCode || 409 }); }
      audit({ event: 'companion-confirm', deviceId: device.id, route: 'action', action: record.action });
      return { accepted: true, kind: outcome.kind, message: outcome.message, installed: false, titleId: outcome.titleId || '', watchId: outcome.watchId };
    }
    if (record.route === 'native-app') {
      // The install service checks its own plan again: same console, same release, same download.
      const started = await invoke('ecosystem:native-bundles:app-start', { planId: record.appPlanId, confirmation: record.appConfirmation }, context(device, ip));
      audit({ event: 'companion-confirm', deviceId: device.id, appId: record.appId, route: record.route, jobId: started.jobId });
      return { accepted: true, kind: 'app', jobId: started.jobId, installed: false };
    }
    // The situation must still be the one the TV showed.
    const checkRoute = async () => {
      const route = await routeFor(device, ip, record.titleId);
      if (route.route !== record.route || !offered(route)) throw refuse('route-changed');
    };
    const ctx = context(device, ip);
    let result;
    if (record.route === 'build-then-install') {
      await checkRoute();
      const choice = ((await invoke('ps5-native-packages:folder-sources', { titleId: record.titleId }, ctx)) || []).find(item => item.eligible);
      if (!choice) throw refuse('no-usable-folder');
      const job = await invoke('ps5-native-packages:folder-convert', { titleId: record.titleId, copyId: choice.copyId, sourceKey: choice.sourceKey }, ctx);
      result = { kind: 'build', jobId: job.id };
    } else {
      const key = keyOf(record.titleId);
      const enqueue = async packageSetId => {
        if (consoleRevision() !== record.consoleRevision) throw refuse('console-changed');
        await checkRoute();
        if (consoleRevision() !== record.consoleRevision) throw refuse('console-changed');
        const input = { titleId: key, packageSetId };
        const reviewed = await invoke('ps5-native-packages:restore-plan', { ...input, deferIfBusy: true }, ctx);
        if (consoleRevision() !== record.consoleRevision) throw refuse('console-changed');
        const operation = await invoke('ps5-native-packages:restore', { ...input, planToken: reviewed.planToken, confirmation: reviewed.confirmation }, ctx);
        return operation.operationId || operation.id;
      };
      if (record.scanned) {
        const name = titleName(record.titleId) || record.titleId;
        const previous = ownWork.find(work => work.status === 'active' && work.scannedCopyId === record.scanned.copyId && work.deviceId === device.id && work.consoleRevision === record.consoleRevision);
        if (previous) return { accepted: true, kind: 'install', jobId: previous.id, installed: false, titleId: record.titleId };
        const work = startOwnWork('Prepare ' + name, name + ' voorbereiden', record.titleId);
        Object.assign(work, { trackPreparation: true, scannedCopyId: record.scanned.copyId, deviceId: device.id, consoleRevision: record.consoleRevision });
        Promise.resolve().then(async () => {
          const packet = await listTitles({ search: record.titleId, titlePk: key, limit: 2 });
          const title = packet.items?.find(item => item.game_id === record.titleId && item.id === key);
          const fresh = title && scannedPackageFor(title);
          if (!fresh || JSON.stringify(fresh) !== JSON.stringify(record.scanned)) throw refuse('package-changed');
          if (consoleRevision() !== record.consoleRevision) throw refuse('console-changed');
          const imported = await importScannedPackage(fresh, record.titleId, progress => { work.progress = progress; });
          if (!imported.registration?.packageSetId) throw refuse('package-unavailable');
          work.operationId = await enqueue(imported.registration.packageSetId);
          work.status = 'handed-off';
        }).catch(error => { work.status = 'error'; work.completedAt = now(); work.error = error.message; });
        result = { kind: 'install', jobId: work.id };
      } else {
        // The TV socket waits five seconds. Keep the confirmed preparation running once
        // and return a trackable job even when checking the selected package takes longer.
        const existing = ownWork.find(item => item.status === 'active' && item.packageSetId === record.packageSetId && item.deviceId === device.id && item.consoleRevision === record.consoleRevision);
        if (existing) { existing.trackPreparation = true; return { accepted: true, kind: 'install', jobId: existing.id, installed: false, titleId: record.titleId }; }
        const name = titleName(record.titleId) || record.titleId;
        const work = startOwnWork('Install ' + name, 'Installeer ' + name, record.titleId);
        Object.assign(work, { packageSetId: record.packageSetId, deviceId: device.id, consoleRevision: record.consoleRevision, notice: 'Checking PS5 and package', noticeNl: 'PS5 en pakket controleren' });
        const pending = enqueue(record.packageSetId).then(operationId => {
          work.operationId = operationId;
          work.status = 'handed-off';
          return operationId;
        }).catch(error => {
          work.status = 'error'; work.completedAt = now(); work.error = error.message;
          throw error;
        });
        let timer;
        const waitMs = Math.max(0, Math.min(2000, Number.isFinite(Number(installConfirmWaitMs)) ? Number(installConfirmWaitMs) : 250));
        try {
          const jobId = await Promise.race([pending.then(id => work.trackPreparation ? work.id : id), new Promise(resolve => { timer = setTimeout(() => { work.trackPreparation = true; resolve(work.id); }, waitMs); })]);
          result = { kind: 'install', jobId };
        } finally { clearTimeout(timer); }
      }
    }
    audit({ event: 'companion-confirm', deviceId: device.id, titleId: record.titleId, route: record.route, jobId: result.jobId });
    return { accepted: true, ...result, installed: false, titleId: record.titleId };
  }

  return Object.freeze({ library, cover, plan, apps, appIcon, payloads, roms, updates, activity, since, trophies, trophyGame, trophyIcon, saves, consoleInfo, planApp, planAction, confirm, confirmationStatus, checkFinished, TV_ROUTES, PLAN_TTL_MS });
}

const INSTALL_TV_STATUS = {
  queued: 'queued',
  preparing: 'active', staging: 'active', installing: 'active', awaiting_post_scan: 'active',
  launch_preflight_pending: 'active', launch_test_pending: 'active', launching: 'active',
  installed_observed: 'done', completed: 'done', launch_verified: 'done',
  interrupted: 'error', blocked: 'error', reconciled_absent: 'error', launch_failed: 'error',
};
const PACKAGE_TV_STATUS = {
  analyzing: 'active', queued: 'queued', source_validating: 'active', building: 'active',
  package_validating: 'active', verifying: 'active', registration_pending: 'active',
  artifact_registered: 'done', completed: 'done',
  failed: 'error', interrupted: 'error', built_unregistered: 'error', package_blocked: 'error',
};
const tvPercent = (done, total) => (Number(total) > 0 ? Math.max(0, Math.min(100, Math.round((Number(done) / Number(total)) * 100))) : 0);
function etaText(seconds, nl = false) {
  const s = Math.round(Number(seconds));
  if (!Number.isFinite(s) || s <= 0) return '';
  if (s < 60) return nl ? '< 1 min over' : '< 1 min left';
  const mins = Math.round(s / 60);
  if (mins < 60) return nl ? `~${mins} min over` : `~${mins} min left`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? (nl ? `~${hours} u ${rem} min over` : `~${hours} h ${rem} min left`) : (nl ? `~${hours} u over` : `~${hours} h left`);
}
function estimateEtaSeconds(done, total, startedAt, nowMs = Date.now()) {
  const d = Number(done), t = Number(total), start = Number(startedAt);
  if (!Number.isFinite(d) || !Number.isFinite(t) || d <= 0 || t <= d || !Number.isFinite(start) || start <= 0) return null;
  const elapsedSec = (nowMs - start) / 1000;
  if (elapsedSec < 2) return null;
  const rate = d / elapsedSec;
  if (rate <= 0) return null;
  const remaining = Math.round((t - d) / rate);
  return remaining > 0 && remaining < 48 * 3600 ? remaining : null;
}

// PS5 native package installs and .pkg builds in the shape of the TV's Activity list, so work
// started from the PS5 companion app (or the web app) is visible under Activity, Home and PS Notify.
function ps5InstallTvJobs(operations = [], titleName = () => '', nowMs = Date.now()) {
  const rows = [];
  for (const operation of operations || []) {
    if (!operation || typeof operation !== 'object' || operation.status === 'cancelled') continue;
    const projectedStatus = INSTALL_TV_STATUS[operation.status] || 'active';
    const unverified = operation.status === 'reconciled_observed' || (projectedStatus === 'done' && operation.installed !== true);
    const status = unverified ? 'error' : projectedStatus;
    const gameId = operation.titleId ? String(operation.titleId).toUpperCase() : null;
    const name = String((gameId && titleName(gameId)) || gameId || 'Game').slice(0, 40);
    const component = operation.components?.[operation.currentIndex] || {};
    let percent = status === 'done' ? 100 : 0;
    let phaseEn = '';
    let phaseNl = '';
    let etaSec = null;
    if (status === 'active') {
      if (operation.status === 'staging' || operation.preparationPhase === 'remote_verification') {
        const progress = component.stagingProgress || {};
        percent = Number.isFinite(progress.percent) ? Math.max(0, Math.min(100, Math.round(progress.percent))) : tvPercent(progress.transferred, progress.total);
        const verifying = operation.preparationPhase === 'remote_verification';
        phaseEn = verifying ? 'Checking copy on PS5' : 'Copying to PS5';
        phaseNl = verifying ? 'Kopie op PS5 controleren' : 'Kopiëren naar PS5';
        etaSec = Number.isFinite(progress.secondsLeft) && progress.secondsLeft > 0 ? progress.secondsLeft
          : estimateEtaSeconds(progress.transferred, progress.total, progress.startedAt || operation.stagingStartedAt || operation.createdAt, nowMs);
      } else if (['provider_preflight', 'target_scan', 'submitting'].includes(operation.preparationPhase)) {
        const progress = component.preparationProgress || {};
        percent = tvPercent(progress.transferred, progress.total);
        phaseEn = 'Checking PS5 and package';
        phaseNl = 'PS5 en pakket controleren';
      } else if (operation.status === 'installing') {
        const doneBytes = component.installedBytes || component.downloaded;
        const totalBytes = component.total || component.size;
        percent = tvPercent(doneBytes, totalBytes);
        phaseEn = 'Installing on PS5';
        phaseNl = 'Installeren op PS5';
        etaSec = estimateEtaSeconds(doneBytes, totalBytes, component.installStartedAt || operation.installStartedAt || operation.updatedAt, nowMs);
      } else if (operation.status === 'awaiting_post_scan') {
        phaseEn = 'Checking installation on PS5';
        phaseNl = 'Installatie op PS5 controleren';
      } else {
        phaseEn = 'Preparing install';
        phaseNl = 'Installatie voorbereiden';
      }
    }
    const id = String(operation.id || '');
    const activeNoteEn = [phaseEn, etaText(etaSec, false)].filter(Boolean).join(' · ');
    const activeNoteNl = [phaseNl, etaText(etaSec, true)].filter(Boolean).join(' · ');
    rows.push({
      id, operationId: id, type: 'ps5-install', gameId, status, progress: { percent, ...(etaSec ? { secondsLeft: etaSec } : {}) }, retryable: false,
      label: `Install ${name}`, labelNl: `Installeer ${name}`,
      addedAt: operation.createdAt || null,
      completedAt: status === 'done' || status === 'error' ? (operation.installedObservedAt || operation.updatedAt || operation.createdAt || null) : null,
      notice: status === 'done' ? 'Installed on your PS5' : status === 'active' ? activeNoteEn : '',
      noticeNl: status === 'done' ? 'Staat op je PS5' : status === 'active' ? activeNoteNl : '',
      ...(unverified ? { error: 'Installation could not be verified.', errorNl: 'De installatie kon niet worden bevestigd.' }
        : status === 'error' ? tvFailure(operation.error?.message, operation.status === 'interrupted',
          ['The install did not finish. Open Chimera to see why.', 'De installatie is niet afgerond. Open Chimera om te zien waarom.'])
          : { error: null }),
      waitingForConsole: false,
    });
  }
  return rows;
}

// A TV notification has no Details view: name a known cause, else say where to look, in both languages.
function tvFailure(technical, interrupted, [en, nl]) {
  if (interrupted) return { error: 'Chimera was restarted before it finished.', errorNl: 'Chimera werd herstart voordat het klaar was.' };
  const cause = knownCause(technical);
  return cause ? { error: cause.en, errorNl: cause.nl } : { error: en, errorNl: nl };
}

function ps5PackageTvJobs(jobs = [], titleName = () => '') {
  const rows = [];
  for (const job of jobs || []) {
    if (!job || typeof job !== 'object' || job.status === 'cancelled' || job.status === 'package_ready') continue;
    const status = job.status === 'registration_pending' && job.registrationRunning === false ? 'error'
      : job.analysisQueue?.queued ? 'queued' : (PACKAGE_TV_STATUS[job.status] || 'active');
    if (job.archivedAt && (status === 'done' || status === 'error')) continue;
    const gameId = job.titleId ? String(job.titleId).toUpperCase() : null;
    const name = String((gameId && titleName(gameId)) || job.title || gameId || 'Game').slice(0, 40);
    const total = (job.components || []).reduce((sum, item) => sum + Number(item.size || 0), 0);
    const done = (job.componentProgress || []).reduce((sum, item) => sum + Number(item.bytes || item.writtenBytes || 0), 0);
    const percent = status === 'done' ? 100
      : Number.isFinite(job.analysisProgress?.percent) ? Math.max(0, Math.min(100, Math.round(job.analysisProgress.percent)))
        : tvPercent(done, total);
    rows.push({
      id: String(job.id || ''), type: 'ps5-package', gameId, status, progress: { percent }, retryable: false,
      label: `Make .pkg of ${name}`, labelNl: `Maak .pkg van ${name}`,
      addedAt: job.startedAt || job.createdAt || null,
      completedAt: status === 'done' || status === 'error' ? (job.completedAt || job.updatedAt || job.phaseStartedAt || job.createdAt || null) : null,
      notice: status === 'done' ? 'Package ready to install' : '',
      noticeNl: status === 'done' ? 'Pakket klaar om te installeren' : '',
      ...(status === 'error' ? tvFailure(job.error, job.status === 'interrupted',
        ['The package could not be made. Open Chimera to see why.', 'Het pakket kon niet worden gemaakt. Open Chimera om te zien waarom.'])
        : { error: null }),
      waitingForConsole: false,
    });
  }
  return rows;
}

module.exports = { createCompanionActionsService, ps5InstallTvJobs, ps5PackageTvJobs, TV_ROUTES };
