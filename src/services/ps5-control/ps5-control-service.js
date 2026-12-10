'use strict';
// PS5 control for a Claude session (owner decisions B1–B6, 2026-11-15). Claude sees the PS5 screen
// and presses controller buttons through Chimera, so it can test the PS5 app and other console flows
// itself. The owner turns it on and off; there is no time limit (B1). Every screenshot and press is
// audited. Before each press the screen guard refuses PSN and system-update screens (B5).
//
// The live connection is the injected `transport` (bridge-hub.js in production). Automated tests
// construct this service only with the simulator; see test/server/ps5-control-boundary.test.js.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { L } = require('../../core/localized-message');
const { decodePng, encodePng, scaleRgb } = require('./png');
const { fingerprint, distance, colourDistance } = require('./screen-guard');
const { findOnHomeRow, findInLibrary, focusPrint, samePlace, rowEdges } = require('./tile-finder');

const BUTTONS = Object.freeze(['cross', 'circle', 'square', 'triangle', 'up', 'down', 'left', 'right', 'l1', 'r1', 'l2', 'r2', 'l3', 'r3', 'options', 'create', 'touchpad', 'ps']);
const MODES = Object.freeze(['off', 'view', 'control']);
const MAX_STEPS = 12;
const HOLD_MS = Object.freeze({ min: 40, max: 2_000, fallback: 100 });
const GAP_MS = Object.freeze({ min: 50, max: 3_000, fallback: 300 });
const FRAME_REUSE_MS = 250;
const APP_CACHE_MS = 1_000;
const AUDIT_KEEP_MS = 7 * 24 * 60 * 60_000;
const AUDIT_RING = 200;
const TOKEN_PREFIX = 'chps5_';
// Right after (re)connecting, the PS5 needs a moment before the first picture decodes.
const FIRST_FRAME_WAIT_MS = 8_000;
const FRAME_RETRY_MS = 200;
// While control is on and Claude used it recently, the session is kept running between calls.
const KEEP_WARM_MS = 15 * 60_000;
const WAIT = Object.freeze({ min: 500, max: 10_000, fallback: 3_000, poll: 400 });
// A session nobody used for this long is ended, so the PS5 is not streamed to the server for nothing.
const IDLE_RELEASE_MS = 15 * 60_000;
const INPUT_HOLD_MS = Object.freeze({ min: 40, max: 10_000, fallback: 300 });
const GAME_TITLE_ID = /^(PPSA|CUSA)\d{5}$/;
const MAX_TEXT = 500;
const RESOLUTIONS = Object.freeze(['720p', '1080p']);
// A brake on runaway sessions: at most this many inputs (buttons, sticks, touches, text, starts) a minute.
const RATE = Object.freeze({ windowMs: 60_000, max: 120 });
const MAX_TEXT_BYTES = 1_000;
const STICK_TAP_MS = 120;
const WATCH = Object.freeze({ frames: { min: 2, max: 6, fallback: 4 }, gap: { min: 150, max: 1_000, fallback: 300 } });
// Holding the PS button goes to the home screen from anywhere; a short press opens the control centre.
const HOME_HOLD_MS = 1_000;
// Opening a game from its tile: how long the PS5 may take before the game is reported in front.
const OPEN_CONFIRM_MS = 30_000;
// A boot check watches the game this long after it is in front (10 to 60 seconds).
const BOOT_OBSERVE = Object.freeze({ min: 10_000, max: 60_000, fallback: 20_000 });
const BOOT_CHECKS_KEPT = 300;
// Buttons that only lead away: back and the PS button. Also allowed while the keyboard is open.
const ESCAPE = Object.freeze(['circle', 'ps', 'up', 'down', 'left', 'right']);
// Games and apps Claude may start: a PS5 (PPSA) or PS4 (CUSA) title, or homebrew with the same form.
// System apps (NPXS…), including the Store and Settings, are never started this way.
const LAUNCHABLE_TITLE = /^[A-Z]{4}\d{5}$/;

function fail(message, code, statusCode = 409) { return Object.assign(new Error(message), { code, statusCode }); }
function hashToken(token) { return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex'); }
function clamp(value, { min, max, fallback }) { const number = Number(value); return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback; }

function normalizeSteps(input) {
  const steps = Array.isArray(input) ? input : [];
  if (!steps.length) throw fail(L('Give at least one button.', 'Geef minstens één knop.'), 'PS5_CONTROL_NO_STEPS', 400);
  if (steps.length > MAX_STEPS) throw fail(L(`At most ${MAX_STEPS} buttons per call.`, `Maximaal ${MAX_STEPS} knoppen per aanroep.`), 'PS5_CONTROL_TOO_MANY_STEPS', 400);
  return steps.map(step => {
    const item = typeof step === 'string' ? { button: step } : step || {};
    // One button, or up to four held together: "l1+r1".
    const parts = [...new Set(String(item.button || '').toLowerCase().split('+').map(part => part.trim()))];
    if (!parts.length || parts.length > 4 || parts.some(part => !BUTTONS.includes(part))) throw fail(L(`Unknown button: ${String(item.button).slice(0, 30)}.`, `Onbekende knop: ${String(item.button).slice(0, 30)}.`), 'PS5_CONTROL_UNKNOWN_BUTTON', 400);
    const button = parts.join('+');
    return { button, holdMs: clamp(item.hold_ms ?? item.holdMs, HOLD_MS), gapMs: clamp(item.gap_ms ?? item.gapMs, GAP_MS) };
  });
}

function createPs5ControlService({
  settings, secrets, transport, guard, discoverApp, consoleHost = () => '', auditRoot = null,
  audit = () => {}, now = () => Date.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), randomBytes = crypto.randomBytes,
  notify = async () => {}, launchTitle = null, listGames = null, iconPrints = null,
} = {}) {
  if (!transport || !guard || typeof discoverApp !== 'function') throw new Error('PS5 control needs a transport, a guard and app discovery.');
  // The recent actions survive a Chimera restart, so the owner's card still shows what happened.
  const historyFile = auditRoot ? path.join(path.dirname(auditRoot), 'recent.json') : null;
  const ring = (() => {
    if (!historyFile) return [];
    try {
      const saved = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
      return Array.isArray(saved) ? saved.filter(item => item && typeof item.id === 'string' && Number.isFinite(item.at) && typeof item.event === 'string').slice(0, AUDIT_RING) : [];
    } catch (_) { return []; }
  })();
  let historyTimer = null;
  function saveHistory() {
    if (!historyFile || historyTimer) return;
    historyTimer = setTimeout(() => {
      historyTimer = null;
      try {
        fs.mkdirSync(path.dirname(historyFile), { recursive: true, mode: 0o700 });
        const temporary = `${historyFile}.${process.pid}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify(ring), { mode: 0o600 });
        fs.renameSync(temporary, historyFile);
      } catch (error) { audit('ps5-control-history-failed', { error: error.message }); }
    }, 1_000);
    historyTimer.unref?.();
  }
  // What the guard said about the last screen seen without the PS5 keyboard. The keyboard covers part
  // of the screen, so a marked PSN account screen is no longer recognised once it opens; while it is
  // open every input is judged by the screen it opened on (review 2026-11-17).
  let beforeKeyboard = null;
  const keyboardIsOpen = () => (transport.state ? transport.state().keyboard === true : false);
  // True from a PS button press until the game is seen in front again: a cross on a readable screen
  // (it starts or resumes the game on its tile) or a launch. Until then a dark picture is not taken
  // for the game's own (review 2026-11-18). A Chimera restart starts with the game in front.
  let systemUi = false;
  function noteInput(button, frameReadable) {
    const parts = String(button || '').split('+');
    if (parts.includes('ps')) systemUi = true;
    else if (systemUi && frameReadable && parts.includes('cross')) systemUi = false;
  }
  function judge({ frame, app, button }) {
    const decision = guard.evaluate({ frame, frameAt: frame.at, app: app.app, appKnown: app.known, button, systemUi });
    if (!keyboardIsOpen()) {
      beforeKeyboard = { at: now(), forbidden: decision.reason === 'forbidden-screen' || decision.reason === 'escape-from-forbidden', category: decision.category || null, judged: decision.reason !== 'stale-frame' && decision.reason !== 'no-frame' };
      return decision;
    }
    if (ESCAPE.includes(button)) return { ...decision, allowed: true, reason: 'escape-from-keyboard' };
    if (!decision.allowed) return decision;
    if (!beforeKeyboard || !beforeKeyboard.judged) return { allowed: false, reason: 'keyboard-unknown-screen' };
    if (beforeKeyboard.forbidden) return { allowed: false, reason: 'forbidden-screen', category: beforeKeyboard.category, signal: 'keyboard-opened-on-forbidden-screen' };
    return decision;
  }
  const inputTimes = [];
  // Counts inputs in the last minute and refuses above the brake. Each step of a sequence counts.
  function spend(count = 1) {
    const cutoff = now() - RATE.windowMs;
    while (inputTimes.length && inputTimes[0] <= cutoff) inputTimes.shift();
    if (inputTimes.length + count > RATE.max) {
      record('ps5-control-refused', { reason: 'rate-limit', count });
      throw fail(L(`Slow down: at most ${RATE.max} inputs a minute. Wait a moment and look at the screen first.`, `Rustiger aan: maximaal ${RATE.max} invoeren per minuut. Wacht even en kijk eerst naar het scherm.`), 'PS5_CONTROL_RATE', 429);
    }
    for (let index = 0; index < count; index += 1) inputTimes.push(now());
  }
  let lastFrame = null;
  let appCache = null;
  let busy = false;
  let lastUseAt = 0;
  // True after keep-warm reconnected and before Claude used the session again.
  let warmedSinceUse = false;
  const touch = () => { lastUseAt = now(); warmedSinceUse = false; };
  // A message on the TV, so the owner always sees when Claude looks or presses. Never blocks the work.
  function tell(message, subMessage = '') { Promise.resolve().then(() => notify({ message, subMessage })).catch(() => {}); }

  const resolution = () => (RESOLUTIONS.includes(settings.get('ps5Control.resolution', '1080p')) ? settings.get('ps5Control.resolution', '1080p') : '1080p');
  const mode = () => { const stored = settings.get('ps5Control.mode', 'off'); return MODES.includes(stored) ? stored : 'off'; };
  const hasKeys = () => /^[a-f0-9]{32}$/.test(String(secrets.get('ps5Control.registKey') || '')) && /^[a-f0-9]{32}$/.test(String(secrets.get('ps5Control.morning') || ''));

  function record(event, details = {}, thumbnails = {}) {
    const images = Object.keys(thumbnails).filter(name => thumbnails[name]);
    const entry = { id: crypto.randomUUID(), at: now(), event, ...details, ...(auditRoot && images.length ? { images } : {}) };
    ring.unshift(entry); ring.length = Math.min(ring.length, AUDIT_RING);
    saveHistory();
    audit(event, entry);
    if (auditRoot && (thumbnails.before || thumbnails.after)) {
      try {
        fs.mkdirSync(auditRoot, { recursive: true, mode: 0o700 });
        for (const [name, frame] of Object.entries(thumbnails)) if (frame) fs.writeFileSync(path.join(auditRoot, `${entry.at}-${entry.id}-${name}.png`), encodePng(scaleRgb(frame, 320)), { mode: 0o600 });
        for (const file of fs.readdirSync(auditRoot)) {
          const at = Number(file.split('-')[0]);
          if (Number.isFinite(at) && now() - at > AUDIT_KEEP_MS) fs.rmSync(path.join(auditRoot, file), { force: true });
        }
      } catch (error) { audit('ps5-control-thumbnail-failed', { error: error.message }); }
    }
    return entry;
  }

  function status() {
    return {
      mode: mode(), enabledAt: settings.get('ps5Control.enabledAt', null), buttons: BUTTONS,
      token: { configured: Boolean(settings.get('ps5Control.tokenHash', '')), createdAt: settings.get('ps5Control.tokenCreatedAt', null), lastUsedAt: settings.get('ps5Control.tokenLastUsedAt', null) },
      registered: hasKeys(), bridge: transport.state ? transport.state() : null,
      guard: { coverage: guard.coverage(), marked: guard.list(), learned: guard.learnedTitles ? guard.learnedTitles() : [] },
      app: appCache?.known ? appCache.app : null,
      console: appCache?.state || null,
      lastFrameAt: lastFrame?.at || null,
      resolution: resolution(),
    };
  }

  function setMode(next, actor = 'owner') {
    if (!MODES.includes(next)) throw fail(L('Unknown mode.', 'Onbekende modus.'), 'PS5_CONTROL_MODE', 400);
    const before = mode();
    settings.set('ps5Control.mode', next);
    settings.set('ps5Control.enabledAt', next === 'off' ? null : (before === 'off' ? now() : settings.get('ps5Control.enabledAt', now())));
    record('ps5-control-mode', { from: before, to: next, actor });
    if (before !== next) {
      if (next === 'off') tell(L('Claude control is off', 'Claude-bediening staat uit'), L('Claude can no longer see or use this PS5.', 'Claude kan deze PS5 niet meer zien of bedienen.'));
      else if (next === 'view') tell(L('Claude may watch this PS5', 'Claude mag meekijken'), L('Claude sees the screen but presses no buttons.', 'Claude ziet het scherm maar drukt geen knoppen in.'));
      else tell(L('Claude may control this PS5', 'Claude mag deze PS5 bedienen'), L('PSN and system updates stay off limits.', 'PSN en systeemupdates blijven verboden.'));
    }
    if (next === 'off') Promise.resolve().then(() => transport.stop()).catch(() => {});
    return status();
  }

  function createToken() {
    const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    settings.set('ps5Control.tokenHash', hashToken(token));
    settings.set('ps5Control.tokenCreatedAt', now());
    settings.set('ps5Control.tokenLastUsedAt', null);
    record('ps5-control-token', { action: 'created' });
    return { token };
  }
  function revokeToken() {
    settings.set('ps5Control.tokenHash', '');
    record('ps5-control-token', { action: 'revoked' });
    return { revoked: true };
  }
  function verifyToken(bearer) {
    const stored = String(settings.get('ps5Control.tokenHash', '') || '');
    const supplied = String(bearer || '').replace(/^Bearer\s+/i, '').trim();
    if (!stored || !supplied.startsWith(TOKEN_PREFIX)) return false;
    const ok = crypto.timingSafeEqual(Buffer.from(hashToken(supplied), 'hex'), Buffer.from(stored, 'hex'));
    // Written at most once a minute, not on every screenshot.
    if (ok && now() - Number(settings.get('ps5Control.tokenLastUsedAt', 0) || 0) > 60_000) settings.set('ps5Control.tokenLastUsedAt', now());
    return ok;
  }

  function requireMode(needed) {
    const current = mode();
    if (current === 'off') throw fail(L('The owner has turned PS5 control off.', 'De eigenaar heeft PS5-bediening uitgezet.'), 'PS5_CONTROL_OFF', 403);
    if (needed === 'control' && current !== 'control') throw fail(L('The owner allows viewing only.', 'De eigenaar staat alleen kijken toe.'), 'PS5_CONTROL_VIEW_ONLY', 403);
  }

  async function ensureSession() {
    const state = transport.state ? transport.state() : { session: 'streaming' };
    if (state.session === 'streaming') return;
    if (!hasKeys()) throw fail(L('Register Remote Play for this PS5 first.', 'Registreer eerst Remote Play voor deze PS5.'), 'PS5_CONTROL_NOT_REGISTERED');
    const host = String(consoleHost() || '').trim();
    if (!host) throw fail(L('Set the PS5 address first.', 'Stel eerst het PS5-adres in.'), 'PS5_CONTROL_NO_HOST');
    const consoleNow = await foregroundApp({ allowCache: false });
    if (consoleNow.state === 'standby') throw fail(L('The PS5 is in rest mode. Wake it first (ps5_wake).', 'De PS5 staat in rustmodus. Wek hem eerst (ps5_wake).'), 'PS5_CONTROL_STANDBY');
    await transport.start({ host, registKey: secrets.get('ps5Control.registKey'), morning: secrets.get('ps5Control.morning'), resolution: resolution() });
    tell(L('Claude is connected to this PS5', 'Claude is verbonden met deze PS5'), mode() === 'control' ? L('It may press buttons.', 'Claude mag knoppen indrukken.') : L('It only watches.', 'Claude kijkt alleen mee.'));
  }

  const isNoFrame = error => /NO_FRAME/.test(String(error?.code || '')) || /no-frame|no frame/i.test(String(error?.message || ''));
  // Right after a (re)connect the first picture is not decoded yet; wait for it instead of failing.
  // maxWidth: the bridge scales the picture down before it sends it. The guard and change checks only
  // need 640 wide, which is far quicker to encode, send and decode than the 1080p stream (live test
  // 2026-11-18: 2-3 s per press). 0 means the full picture.
  async function freshFrame({ allowReuse = true, maxWidth = 1280 } = {}) {
    const enough = frame => frame.capWidth === 0 || (maxWidth > 0 && frame.capWidth >= maxWidth);
    if (allowReuse && lastFrame && now() - lastFrame.at <= FRAME_REUSE_MS && enough(lastFrame)) return lastFrame;
    const deadline = now() + FIRST_FRAME_WAIT_MS;
    for (;;) {
      try {
        const { png, at } = await transport.snap(maxWidth > 0 ? { maxWidth } : {});
        const decoded = decodePng(png);
        lastFrame = { png, at: Number(at) || now(), capWidth: maxWidth > 0 ? maxWidth : 0, ...decoded };
        return lastFrame;
      } catch (error) {
        if (!isNoFrame(error) || now() >= deadline) throw error;
        await sleep(FRAME_RETRY_MS);
      }
    }
  }

  // Called on a timer: while control is on and Claude used it in the last 15 minutes, a session that
  // dropped is started again, so the next call does not wait for a reconnect.
  async function keepWarm() {
    const state = transport.state ? transport.state() : { session: 'streaming', online: true };
    // A running session nobody used for 15 minutes is ended. After a Chimera restart the clock starts now.
    if (state.session === 'streaming' && !busy) {
      if (!lastUseAt) lastUseAt = now();
      else if (now() - lastUseAt > IDLE_RELEASE_MS) {
        try { await transport.stop(); } catch (_) {}
        lastFrame = null; lastUseAt = 0;
        record('ps5-control-idle-release', {});
        tell(L('Claude let go of this PS5', 'Claude heeft deze PS5 losgelaten'), L('Nobody used it for 15 minutes.', 'Er werd 15 minuten niets mee gedaan.'));
        return { warm: false, released: true };
      }
    }
    if (mode() === 'off' || !hasKeys() || !lastUseAt || now() - lastUseAt > KEEP_WARM_MS) return { warm: false };
    // A PS5 takes one Remote Play session at a time. If ours dropped right after a reconnect, someone
    // else (the owner's own Remote Play) probably took it: then wait until Claude uses it again.
    if (state.session !== 'streaming' && warmedSinceUse) return { warm: false, yielded: true };
    if (state.online === false || state.session === 'streaming' || state.session === 'connecting') return { warm: state.session === 'streaming' };
    try { warmedSinceUse = true; await ensureSession(); record('ps5-control-reconnected', {}); return { warm: true }; } catch (error) { return { warm: false, error: error.code || error.message }; }
  }

  async function foregroundApp({ allowCache = true } = {}) {
    if (allowCache && appCache && now() - appCache.at <= APP_CACHE_MS) return appCache;
    try {
      const found = await discoverApp();
      appCache = { at: now(), known: found?.known === true, state: String(found?.state || (found?.known ? 'ready' : 'unknown')), app: { titleId: found?.titleId || '', name: found?.name || '' } };
    } catch (_) { appCache = { at: now(), known: false, state: 'unknown', app: { titleId: '', name: '' } }; }
    return appCache;
  }

  // Cuts a part out of the frame at full resolution, to read small text. x, y, w, h from 0 to 1.
  function crop(frame, region) {
    const x = Math.max(0, Math.min(0.98, Number(region.x) || 0)); const y = Math.max(0, Math.min(0.98, Number(region.y) || 0));
    const w = Math.max(0.02, Math.min(1 - x, Number(region.w) || 1)); const h = Math.max(0.02, Math.min(1 - y, Number(region.h) || 1));
    const x0 = Math.floor(x * frame.width); const y0 = Math.floor(y * frame.height);
    const width = Math.max(1, Math.min(frame.width - x0, Math.round(w * frame.width))); const height = Math.max(1, Math.min(frame.height - y0, Math.round(h * frame.height)));
    const rgb = Buffer.alloc(width * height * 3);
    for (let row = 0; row < height; row += 1) frame.rgb.copy(rgb, row * width * 3, ((y0 + row) * frame.width + x0) * 3, ((y0 + row) * frame.width + x0 + width) * 3);
    return { width, height, rgb };
  }
  function shotOf(frame, scale = '720p', region = null) {
    if (region) { const part = crop(frame, region); return { png: encodePng(part), width: part.width, height: part.height, at: frame.at, raw: part }; }
    let png = frame.png; let width = frame.width; let height = frame.height; let raw = frame;
    const target = scale === '360p' ? 640 : scale === '1080p' ? 1920 : 1280;
    if (frame.width > target) { const scaled = scaleRgb(frame, target); png = encodePng(scaled); width = scaled.width; height = scaled.height; raw = scaled; }
    // raw: the pixels, so an MCP answer can send a small JPEG instead of the PNG.
    return { png, width, height, at: frame.at, raw: { width: raw.width, height: raw.height, rgb: raw.rgb } };
  }
  // What the guard thinks of this screen, so Claude and the owner can see why a press would be refused.
  function guardView(frame, app) {
    if (!app.known) return { forbidden: 'unknown', signal: 'app-unknown' };
    if (keyboardIsOpen() && beforeKeyboard?.forbidden) return { forbidden: beforeKeyboard.category, signal: 'keyboard-opened-on-forbidden-screen' };
    try {
      const result = guard.classify({ frame, app: app.app });
      if (!keyboardIsOpen()) beforeKeyboard = { at: now(), forbidden: Boolean(result.category), category: result.category || null, judged: result.signal !== 'unreadable' };
      return { forbidden: result.category || null, signal: result.signal, ...(result.distance ? { distance: result.distance } : {}), ...(result.nearest ? { nearest: result.nearest } : {}), ...(systemUi ? { systemUi: true } : {}) };
    } catch (_) { return { forbidden: null, signal: 'unreadable' }; }
  }

  async function screenshot({ scale = '720p', region = null } = {}) {
    requireMode('view');
    touch();
    await ensureSession();
    const frame = await freshFrame({ maxWidth: region || scale === '1080p' ? 0 : scale === '360p' ? 640 : 1280 });
    const app = await foregroundApp();
    const { png, width, height, raw } = shotOf(frame, scale, region);
    record('ps5-control-screenshot', { width, height, app: app.app, appKnown: app.known, zoomed: Boolean(region) });
    const state = transport.state ? transport.state() : {};
    return { png, raw, width, height, at: frame.at, ageMs: Math.max(0, now() - frame.at), app: app.known ? app.app : null, guard: guardView(frame, app), keyboardOpen: state.keyboard === true };
  }

  // Presses the buttons one by one; stops at the first refusal. Never runs two sequences at once.
  async function press({ steps: rawSteps, internal = false } = {}) {
    requireMode('control');
    touch();
    if (opening && !internal) throw fail(L('Chimera is opening a game; wait until it is done.', 'Chimera opent een game; wacht tot dat klaar is.'), 'PS5_CONTROL_BUSY', 429);
    const steps = normalizeSteps(rawSteps);
    const coverage = guard.coverage();
    if (!coverage.complete) throw fail(L('Mark the PSN and system update screens first (Settings, Security, Claude control).', 'Markeer eerst de PSN- en systeemupdateschermen (Instellingen, Beveiliging, Claude-bediening).'), 'PS5_CONTROL_GUARD_INCOMPLETE');
    if (busy) throw fail(L('A button sequence is still running.', 'Er loopt nog een knoppenreeks.'), 'PS5_CONTROL_BUSY', 429);
    spend(steps.length);
    busy = true;
    const results = [];
    let before = null;
    // Where the time of a sequence goes, kept with the audit entry (a 2.5 s press, live test 2026-11-18).
    const startedAt = now();
    const timing = { session: 0, app: 0, frame: 0, press: 0 };
    try {
      await ensureSession();
      timing.session = now() - startedAt;
      for (const step of steps) {
        // Stop in the web app takes effect between two buttons, not only after the sequence.
        requireMode('control');
        // A press is judged on a frame taken right before it, never on an older one.
        // Ask for the app first: that answer can take a moment, and the frame must be fresh when judged.
        // The app is asked fresh for the first button and may come from the last second after that;
        // the picture is always new. The guard judges a small 640-wide picture.
        const askedAt = now();
        const app = await foregroundApp({ allowCache: Boolean(before) });
        timing.app += now() - askedAt;
        const lookedAt = now();
        const frame = await freshFrame({ allowReuse: false, maxWidth: 640 });
        timing.frame += now() - lookedAt;
        if (!before) before = frame;
        const decision = judge({ frame, app, button: step.button });
        if (!decision.allowed) {
          results.push({ ...step, ok: false, reason: decision.reason, category: decision.category || null });
          record('ps5-control-refused', { button: step.button, reason: decision.reason, category: decision.category || null, signal: decision.signal || null, app: app.app }, { before: frame });
          break;
        }
        const pressedAt = now();
        await transport.press({ button: step.button, holdMs: step.holdMs });
        timing.press += now() - pressedAt;
        noteInput(step.button, decision.signal !== 'unreadable');
        results.push({ ...step, ok: true, reason: decision.reason });
        record('ps5-control-press', { button: step.button, holdMs: step.holdMs, app: app.app, reason: decision.reason });
        await sleep(step.gapMs);
      }
      const lastAt = now();
      const after = await freshFrame({ allowReuse: false });
      timing.frame += now() - lastAt;
      record('ps5-control-sequence', { pressed: results.filter(item => item.ok).length, refused: results.some(item => !item.ok), ms: now() - startedAt, timing }, { before, after });
      // The buttons may have changed the app in front, so ask again rather than use the cache.
      const app = await foregroundApp({ allowCache: false });
      // Whether the screen visibly changed, so Claude knows a press landed without comparing pictures.
      const changed = before ? framesDiffer(before, after) : false;
      // 720p is plenty to see what happened and much lighter than the 1080p stream; zoom for detail.
      return { steps: results, changed, screenshot: { ...shotOf(after), app: app.known ? app.app : null } };
    } finally { busy = false; }
  }

  async function release() {
    record('ps5-control-release', {});
    try { await transport.stop(); } catch (_) {}
    lastFrame = null; lastUseAt = 0;
    tell(L('Claude let go of this PS5', 'Claude heeft deze PS5 losgelaten'));
    return { released: true };
  }

  // Sticks, the touchpad and text go through the same checks as buttons: control on, the guard
  // complete, one action at a time, and a fresh look at the screen right before.
  async function guarded(kind, label, details, run) {
    requireMode('control');
    touch();
    if (opening) throw fail(L('Chimera is opening a game; wait until it is done.', 'Chimera opent een game; wacht tot dat klaar is.'), 'PS5_CONTROL_BUSY', 429);
    if (!guard.coverage().complete) throw fail(L('Mark the PSN and system update screens first (Settings, Security, Claude control).', 'Markeer eerst de PSN- en systeemupdateschermen (Instellingen, Beveiliging, Claude-bediening).'), 'PS5_CONTROL_GUARD_INCOMPLETE');
    if (busy) throw fail(L('A button sequence is still running.', 'Er loopt nog een knoppenreeks.'), 'PS5_CONTROL_BUSY', 429);
    spend();
    busy = true;
    try {
      await ensureSession();
      const app = await foregroundApp({ allowCache: false });
      const before = await freshFrame({ allowReuse: false, maxWidth: 640 });
      const decision = judge({ frame: before, app, button: label });
      if (!decision.allowed) {
        record('ps5-control-refused', { action: kind, reason: decision.reason, category: decision.category || null, signal: decision.signal || null, app: app.app }, { before });
        return { ok: false, reason: decision.reason, category: decision.category || null, screenshot: { ...shotOf(before), app: app.known ? app.app : null } };
      }
      await run();
      noteInput(label, decision.signal !== 'unreadable');
      await sleep(300);
      const after = await freshFrame({ allowReuse: false });
      record(`ps5-control-${kind}`, details, { before, after });
      const appAfter = await foregroundApp({ allowCache: false });
      return { ok: true, changed: framesDiffer(before, after), screenshot: { ...shotOf(after), app: appAfter.known ? appAfter.app : null } };
    } finally { busy = false; }
  }

  async function stick({ stick: which, x, y, holdMs } = {}) {
    if (!['left', 'right'].includes(which)) throw fail(L('Choose the left or the right stick.', 'Kies de linker- of de rechterstick.'), 'PS5_CONTROL_STICK', 400);
    const tilt = value => Math.max(-1, Math.min(1, Number(value) || 0));
    // A short tap moves a menu one step; 300 ms made some menus move two (live test 2026-11-18).
    const input = { stick: which, x: tilt(x), y: tilt(y), holdMs: clamp(holdMs, { ...INPUT_HOLD_MS, fallback: STICK_TAP_MS }) };
    return guarded('stick', `stick-${which}`, { stick: which, x: input.x, y: input.y, holdMs: input.holdMs }, () => transport.input(input));
  }

  async function touchpad({ x, y, click = false, holdMs } = {}) {
    const spot = value => Math.max(0, Math.min(1, Number(value)));
    if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) throw fail(L('Give where to touch, x and y from 0 to 1.', 'Geef aan waar je aanraakt, x en y van 0 tot 1.'), 'PS5_CONTROL_TOUCH', 400);
    const input = { touch: true, x: spot(x), y: spot(y), click: Boolean(click), holdMs: clamp(holdMs, { ...INPUT_HOLD_MS, fallback: 120 }) };
    return guarded('touch', click ? 'touchpad' : 'touch', { x: input.x, y: input.y, click: input.click }, () => transport.input(input));
  }

  // For games: buttons, both sticks and the analog triggers held together, like walking while
  // holding R2. Up to 10 seconds; the guard checks the screen first, as for every input.
  async function hold({ buttons = '', left = null, right = null, l2, r2, holdMs } = {}) {
    const parts = String(buttons || '').trim() ? normalizeSteps([String(buttons)])[0].button : '';
    const tilt = value => Math.max(-1, Math.min(1, Number(value) || 0));
    const stickOf = value => (value && typeof value === 'object' ? { x: tilt(value.x), y: tilt(value.y) } : null);
    const pull = value => (value === undefined || value === null ? undefined : Math.max(0, Math.min(1, Number(value) || 0)));
    const input = { combined: true, buttons: parts, left: stickOf(left), right: stickOf(right), l2: pull(l2), r2: pull(r2), holdMs: clamp(holdMs, INPUT_HOLD_MS) };
    if (!input.buttons && !input.left && !input.right && input.l2 === undefined && input.r2 === undefined) throw fail(L('Give at least one button, stick or trigger.', 'Geef minstens één knop, stick of trigger.'), 'PS5_CONTROL_NO_INPUT', 400);
    // The escape exception never applies here: a held combination is judged like any other button.
    return guarded('hold', parts && !ESCAPE.includes(parts) ? parts : 'hold', { buttons: parts, left: input.left, right: input.right, l2: input.l2 ?? null, r2: input.r2 ?? null, holdMs: input.holdMs }, () => transport.input(input));
  }

  // Puts text into the PS5's on-screen keyboard, when the PS5 has it open.
  async function type({ text, accept = true } = {}) {
    const value = String(text ?? '');
    if (!value || value.length > MAX_TEXT || Buffer.byteLength(value, 'utf8') > MAX_TEXT_BYTES || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw fail(L(`Give 1 to ${MAX_TEXT} characters of text.`, `Geef 1 tot ${MAX_TEXT} tekens tekst.`), 'PS5_CONTROL_TEXT', 400);
    // The bridge knows best whether the keyboard is open; its "not open" answer becomes a plain message.
    try {
      return await guarded('type', 'type', { characters: value.length, accept: Boolean(accept) }, () => transport.text({ text: value, accept: Boolean(accept) }));
    } catch (error) {
      if (/keyboard-not-open/.test(String(error.message || ''))) throw fail(L('The PS5 keyboard is not open. Select a text field first.', 'Het PS5-toetsenbord staat niet open. Kies eerst een tekstveld.'), 'PS5_CONTROL_KEYBOARD_CLOSED', 409);
      throw error;
    }
  }

  // Wakes the PS5 from rest mode with the Remote Play key. It cannot switch the PS5 off.
  async function wake() {
    requireMode('control');
    touch();
    if (!hasKeys()) throw fail(L('Register Remote Play for this PS5 first.', 'Registreer eerst Remote Play voor deze PS5.'), 'PS5_CONTROL_NOT_REGISTERED');
    const host = String(consoleHost() || '').trim();
    if (!host) throw fail(L('Set the PS5 address first.', 'Stel eerst het PS5-adres in.'), 'PS5_CONTROL_NO_HOST');
    if (typeof transport.wake !== 'function') throw fail(L('This bridge cannot wake the PS5; update it.', 'Deze bridge kan de PS5 niet wekken; werk ze bij.'), 'PS5_CONTROL_NO_WAKE', 501);
    await transport.wake({ host, registKey: secrets.get('ps5Control.registKey') });
    record('ps5-control-wake', {});
    // Look for up to 30 seconds whether the PS5 woke up.
    for (let waited = 0; waited < 30_000; waited += 2_000) {
      const seen = await foregroundApp({ allowCache: false });
      if (seen.state === 'ready') return { sent: true, ready: true };
      await sleep(2_000);
    }
    return { sent: true, ready: false, hint: L('The PS5 needs about 20 seconds; then take a screenshot.', 'De PS5 heeft zo\'n 20 seconden nodig; maak daarna een schermafbeelding.') };
  }

  // Installed games and apps Chimera knows on this PS5, with the title IDs ps5_launch takes.
  async function games({ search = '' } = {}) {
    requireMode('view');
    if (typeof listGames !== 'function') return { games: [] };
    const needle = String(search || '').trim().toLowerCase();
    const list = (await listGames()).filter(item => LAUNCHABLE_TITLE.test(item.titleId) && !item.titleId.startsWith('NPXS') && (!needle || item.name.toLowerCase().includes(needle) || item.titleId.toLowerCase().includes(needle)));
    return { games: list.slice(0, 200), total: list.length };
  }

  // A before or after picture of an audited action, for the owner's card.
  function auditImage({ id, which } = {}) {
    if (!auditRoot || !/^[0-9a-f-]{36}$/.test(String(id || '')) || !['before', 'after'].includes(which)) throw fail(L('Unknown picture.', 'Onbekende afbeelding.'), 'PS5_CONTROL_IMAGE', 404);
    const entry = ring.find(item => item.id === id);
    if (!entry) throw fail(L('Unknown picture.', 'Onbekende afbeelding.'), 'PS5_CONTROL_IMAGE', 404);
    const file = path.join(auditRoot, `${entry.at}-${entry.id}-${which}.png`);
    try { return { png: fs.readFileSync(file) }; } catch (_) { throw fail(L('Unknown picture.', 'Onbekende afbeelding.'), 'PS5_CONTROL_IMAGE', 404); }
  }

  // A few pictures in a row, to see movement in a game or an animation. 640 wide each.
  async function watch({ frames, gapMs } = {}) {
    requireMode('view');
    touch();
    const count = clamp(frames, WATCH.frames); const gap = clamp(gapMs, WATCH.gap);
    await ensureSession();
    const shots = [];
    for (let index = 0; index < count; index += 1) {
      if (index) await sleep(gap);
      const frame = await freshFrame({ allowReuse: false, maxWidth: 640 });
      shots.push({ ...shotOf(frame, '360p'), offsetMs: index * gap });
    }
    const app = await foregroundApp();
    record('ps5-control-watch', { frames: count, gapMs: gap });
    return { frames: shots, app: app.known ? app.app : null };
  }

  // To the home screen from wherever the PS5 is: hold the PS button, then wait for it to settle.
  async function home({ internal = false } = {}) {
    const result = await press({ steps: [{ button: 'ps', hold_ms: HOME_HOLD_MS, gap_ms: 1_200 }], internal });
    const settled = await wait({ until: 'stable', timeoutMs: 4_000 }).catch(() => null);
    return { steps: result.steps, screenshot: settled?.screenshot || result.screenshot };
  }

  // Presses through the guard like ps5_press and stops with the reason when a button is refused.
  async function pressAll(steps) {
    const result = await press({ steps, internal: true });
    const refused = result.steps.find(step => !step.ok);
    if (refused) throw fail(L(`The PS5 refused ${refused.button} on this screen (${refused.reason}).`, `De PS5 weigerde ${refused.button} op dit scherm (${refused.reason}).`), 'PS5_CONTROL_OPEN_REFUSED', 409);
    return result;
  }
  const rights = count => Array.from({ length: Math.abs(count) }, () => ({ button: count > 0 ? 'right' : 'left', gap_ms: 150 }));
  const downs = count => Array.from({ length: Math.abs(count) }, () => ({ button: count > 0 ? 'down' : 'up', gap_ms: 200 }));
  // Waits instead of stopping halfway when a long search would go over the brake of inputs a minute.
  async function pace(count) {
    const cutoff = now() - RATE.windowMs;
    const recentInputs = inputTimes.filter(at => at > cutoff);
    if (recentInputs.length + count <= RATE.max) return;
    const freeAt = recentInputs[recentInputs.length + count - RATE.max - 1] + RATE.windowMs;
    await sleep(Math.max(0, Math.min(RATE.windowMs, freeAt - now() + 50)));
  }
  async function pressMoves(steps) {
    for (let index = 0; index < steps.length; index += MAX_STEPS) {
      const chunk = steps.slice(index, index + MAX_STEPS).map((step, at, list) => (at === list.length - 1 ? { ...step, gap_ms: 900 } : step));
      await pace(chunk.length);
      await pressAll(chunk);
    }
  }
  async function lookFull() { return freshFrame({ allowReuse: false, maxWidth: 1280 }); }

  // Opens an installed game from its tile, the way a player does: home screen, the tile in the row, or
  // the Game Library when it is not in the row. The tile is recognised by the console's own icon and
  // only pressed after it is seen focused; the game counts as opened once the PS5 reports it in front.
  let opening = false;
  async function openGame({ titleId } = {}) {
    requireMode('control');
    touch();
    const id = String(titleId || '').trim().toUpperCase();
    if (!LAUNCHABLE_TITLE.test(id) || id.startsWith('NPXS')) throw fail(L('Give the title ID of a game or app, like PPSA01234 or CUSA01234.', 'Geef de title-ID van een game of app, zoals PPSA01234 of CUSA01234.'), 'PS5_CONTROL_TITLE_ID', 400);
    if (guard.isDeniedTitle?.(id)) {
      record('ps5-control-refused', { action: 'open-game', titleId: id, reason: 'forbidden-app' });
      throw fail(L('Chimera does not start this app: it belongs to PSN or system updates.', 'Chimera start deze app niet: ze hoort bij PSN of systeemupdates.'), 'PS5_CONTROL_FORBIDDEN_APP', 403);
    }
    if (typeof iconPrints !== 'function') throw fail(L('Opening games from their tile is not available here.', 'Games openen via hun tegel kan hier niet.'), 'PS5_CONTROL_NO_ICONS', 501);
    if (opening) throw fail(L('A game is already being opened.', 'Er wordt al een game geopend.'), 'PS5_CONTROL_BUSY', 429);
    opening = true;
    const startedAt = now();
    try {
      const prints = await iconPrints(id);
      if (!prints?.get(id)) throw fail(L(`Chimera has no picture of the tile of ${id} yet. A console scan fetches it.`, `Chimera heeft nog geen afbeelding van de tegel van ${id}. Een consolescan haalt die op.`), 'PS5_CONTROL_NO_ICON', 404);
      const running = await foregroundApp({ allowCache: false });
      if (running.state === 'standby') throw fail(L('The PS5 is in rest mode. Wake it first (ps5_wake).', 'De PS5 staat in rustmodus. Wek hem eerst (ps5_wake).'), 'PS5_CONTROL_STANDBY');
      // Without a clear answer about the game that runs, a tile press might close it unsaved.
      if (!running.known || running.state !== 'ready') throw fail(L('The PS5 did not say which game runs. Try again in a moment.', 'De PS5 zei niet welke game draait. Probeer het zo opnieuw.'), 'PS5_CONTROL_APP_UNKNOWN', 409);
      const current = String(running.app?.titleId || '').toUpperCase();
      if (current === id) {
        const frame = await lookFull();
        record('ps5-control-open-game', { titleId: id, alreadyRunning: true });
        return { opened: false, alreadyRunning: true, titleId: id, screenshot: { ...shotOf(frame), app: running.app } };
      }
      // Starting a game from a tile while another runs makes the PS5 close that one: only with the owner.
      if (GAME_TITLE_ID.test(current)) {
        throw fail(L(`${running.app.name || current} is running. Starting another game closes it without saving. Save and close it first.`,
          `${running.app.name || current} draait. Een andere game starten sluit die zonder te bewaren. Bewaar en sluit hem eerst.`), 'PS5_CONTROL_GAME_RUNNING', 409);
      }
      await home({ internal: true });
      try { return await navigateAndOpen(id, prints, startedAt); }
      catch (error) {
        // Whatever went wrong on the way, leave the PS5 on its home screen, not halfway in a menu.
        if (error.code !== 'PS5_CONTROL_OPEN_WRONG_TITLE') await home({ internal: true }).catch(() => null);
        throw error;
      }
    } finally { opening = false; }
  }

  async function navigateAndOpen(id, prints, startedAt) {
    {
      let where = 'home';
      // The home screen remembers its focus, which may be on any tile. Look right of the focus first;
      // then from the start of the row; on the Media tab (no installed game in sight) switch to Games.
      let frame = await lookFull();
      let seen = findOnHomeRow(frame, id, prints);
      const look = async () => { frame = await lookFull(); seen = findOnHomeRow(frame, id, prints); };
      const toRowStart = async () => {
        for (let round = 0; round < 3; round += 1) {
          if (rowEdges(frame).start) return;
          const before = focusPrint(frame, 'home');
          await pressMoves(rights(-MAX_STEPS));
          await look();
          if (samePlace(before, focusPrint(frame, 'home'))) return;
        }
      };
      if (!seen.focused && !seen.steps) {
        await toRowStart();
        if (!seen.focused && !seen.steps && !seen.knownTiles) {
          await pressMoves([{ button: 'up', gap_ms: 400 }, { button: 'left', gap_ms: 600 }, { button: 'down', gap_ms: 600 }]);
          await look();
          await toRowStart();
        }
      }
      for (let round = 0; round < 6 && !seen.focused; round += 1) {
        if (seen.steps) { await pressMoves(rights(seen.steps)); await look(); continue; }
        // Not in sight: move past what is visible; at the end of the row (nothing right of the focus,
        // or the row no longer moves) the Game Library tile, always last, is focused.
        if (rowEdges(frame).end) { where = 'library'; break; }
        const before = focusPrint(frame, 'home');
        await pressMoves(rights(Math.max(1, Math.min(MAX_STEPS, seen.visibleTiles || 1))));
        await look();
        if (samePlace(before, focusPrint(frame, 'home'))) { where = 'library'; break; }
      }
      if (where === 'library') {
        // The Game Library tile is no installed game; if the focused tile looks like one, a press got lost.
        if (seen.focus.known) throw fail(L('Chimera lost track of the home row.', 'Chimera raakte het overzicht over de startrij kwijt.'), 'PS5_CONTROL_OPEN_LOST', 409);
        await pressAll([{ button: 'cross', gap_ms: 2_500 }]);
        const opened = await foregroundApp({ allowCache: false });
        const started = String(opened.app?.titleId || '').toUpperCase();
        if (GAME_TITLE_ID.test(started)) {
          record('ps5-control-open-game', { titleId: id, opened: false, wrongTitle: started, from: 'library-tile' });
          throw fail(L(`The PS5 started ${started} instead of opening the Game Library.`, `De PS5 startte ${started} in plaats van de gamebibliotheek te openen.`), 'PS5_CONTROL_OPEN_WRONG_TITLE', 409);
        }
        frame = await lookFull();
        let cell = findInLibrary(frame, id, prints);
        // The library slides in; give it a moment more when its focus is not visible yet.
        for (let wait = 0; wait < 3 && !cell.focusFound; wait += 1) { await sleep(1_000); frame = await lookFull(); cell = findInLibrary(frame, id, prints); }
        // The library may remember a focus further down: start from its top.
        for (let round = 0; round < 3 && cell.focusFound && !cell.focused && cell.down === null; round += 1) {
          const before = focusPrint(frame, 'library');
          await pressMoves(downs(-MAX_STEPS));
          frame = await lookFull(); cell = findInLibrary(frame, id, prints);
          if (samePlace(before, focusPrint(frame, 'library'))) break;
        }
        for (let round = 0; round < 30 && !cell.focused; round += 1) {
          if (!cell.focusFound) throw fail(L('Chimera could not find the focus in the Game Library.', 'Chimera vond de focus in de gamebibliotheek niet.'), 'PS5_CONTROL_OPEN_LOST', 409);
          if (cell.down !== null) { await pressMoves([...downs(cell.down), ...rights(cell.right)]); frame = await lookFull(); cell = findInLibrary(frame, id, prints); continue; }
          const before = focusPrint(frame, 'library');
          await pressMoves(downs(Math.max(1, cell.rowsBelow || 1)));
          frame = await lookFull();
          if (samePlace(before, focusPrint(frame, 'library'))) break;
          cell = findInLibrary(frame, id, prints);
        }
        if (!cell.focused) throw fail(L(`${id} is not in the Game Library on this PS5.`, `${id} staat niet in de gamebibliotheek van deze PS5.`), 'PS5_CONTROL_OPEN_NOT_FOUND', 404);
      } else if (!seen.focused) {
        throw fail(L(`Chimera could not find the tile of ${id}.`, `Chimera vond de tegel van ${id} niet.`), 'PS5_CONTROL_OPEN_NOT_FOUND', 404);
      }
      const homeFrame = frame;
      await pressAll([{ button: 'cross', gap_ms: 1_000 }]);
      // Opened once the PS5 reports this game in front; another title means the wrong tile was pressed.
      const deadline = now() + OPEN_CONFIRM_MS;
      let app = null;
      while (now() < deadline) {
        app = await foregroundApp({ allowCache: false });
        const inFront = String(app.app?.titleId || '').toUpperCase();
        if (inFront === id) break;
        if (GAME_TITLE_ID.test(inFront) && inFront !== id) {
          record('ps5-control-open-game', { titleId: id, opened: false, wrongTitle: inFront, from: where });
          throw fail(L(`The PS5 started ${inFront} instead of ${id}.`, `De PS5 startte ${inFront} in plaats van ${id}.`), 'PS5_CONTROL_OPEN_WRONG_TITLE', 409);
        }
        await sleep(1_000);
      }
      const confirmed = String(app?.app?.titleId || '').toUpperCase() === id;
      systemUi = false;
      const after = await lookFull();
      record('ps5-control-open-game', { titleId: id, opened: confirmed, from: where, ms: now() - startedAt }, { before: homeFrame, after });
      if (!confirmed) throw fail(L(`The tile of ${id} was pressed, but the PS5 did not report the game in front within 30 seconds.`, `De tegel van ${id} werd ingedrukt, maar de PS5 meldde de game niet binnen 30 seconden.`), 'PS5_CONTROL_OPEN_UNCONFIRMED', 409);
      return { opened: true, titleId: id, from: where, ms: now() - startedAt, screenshot: { ...shotOf(after), app: app.app } };
    }
  }

  // Boot check: opens the game and watches whether it keeps running. Evidence for the owner, who still
  // confirms that the game works before Chimera removes its archive and folder (storage policy
  // 2026-11-11). The game is left running behind the home screen afterwards.
  const bootFile = auditRoot ? path.join(path.dirname(auditRoot), 'boot-checks.json') : null;
  const bootImages = auditRoot ? path.join(path.dirname(auditRoot), 'boot-checks') : null;
  function readBootChecks() {
    if (!bootFile) return {};
    try { const saved = JSON.parse(fs.readFileSync(bootFile, 'utf8')); return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}; } catch (_) { return {}; }
  }
  function writeBootChecks(all) {
    if (!bootFile) return;
    const sorted = Object.values(all).sort((a, b) => b.checkedAt - a.checkedAt);
    const kept = sorted.slice(0, BOOT_CHECKS_KEPT);
    for (const dropped of sorted.slice(BOOT_CHECKS_KEPT)) for (const name of dropped.images || []) if (bootImages && /^[A-Z]{4}\d{5}-\d+-\d\.png$/.test(name)) fs.rmSync(path.join(bootImages, name), { force: true });
    const next = Object.fromEntries(kept.map(item => [item.titleId, item]));
    fs.mkdirSync(path.dirname(bootFile), { recursive: true, mode: 0o700 });
    const temporary = `${bootFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(temporary, bootFile);
  }
  function saveBootImages(titleId, at, frames) {
    if (!bootImages) return [];
    fs.mkdirSync(bootImages, { recursive: true, mode: 0o700 });
    for (const file of fs.readdirSync(bootImages)) if (file.startsWith(`${titleId}-`)) fs.rmSync(path.join(bootImages, file), { force: true });
    return frames.map((frame, index) => {
      const name = `${titleId}-${at}-${index}.png`;
      fs.writeFileSync(path.join(bootImages, name), encodePng(scaleRgb(frame, 640)), { mode: 0o600 });
      return name;
    });
  }
  async function bootCheck({ titleId, observeMs } = {}) {
    const watchFor = clamp(observeMs, BOOT_OBSERVE);
    const opened = await openGame({ titleId });
    opening = true;
    try { return await watchBoot(opened, watchFor); } finally { opening = false; }
  }
  async function watchBoot(opened, watchFor) {
    const id = opened.titleId;
    const startedAt = now();
    const frames = [];
    let readable = 0; let moved = false; let left = null; let previous = null; let checks = 0; let misses = 0;
    while (now() - startedAt < watchFor) {
      await sleep(2_000);
      const app = await foregroundApp({ allowCache: false });
      const inFront = String(app.app?.titleId || '').toUpperCase();
      checks += 1;
      // An unanswered question is no stop. Another game in front is; no game twice in a row as well.
      if (!app.known || app.state !== 'ready') continue;
      if (inFront !== id) {
        misses += 1;
        if (GAME_TITLE_ID.test(inFront) || misses >= 2) { left = { afterMs: now() - startedAt, inFront: inFront || null, state: app.state }; break; }
        continue;
      }
      misses = 0;
      const frame = await freshFrame({ allowReuse: false, maxWidth: 640 });
      if (fingerprint(frame).readable) readable += 1;
      if (previous && framesDiffer(previous, frame)) moved = true;
      previous = frame;
      if (!frames.length || frames.length < 3 && now() - startedAt >= watchFor * frames.length / 2) frames.push(frame);
    }
    if (previous && frames.at(-1) !== previous) frames.push(previous);
    // booted: still in front after the whole watch, with a picture that is not only dark or still.
    const outcome = left ? 'stopped' : readable > 0 && moved ? 'booted' : 'uncertain';
    const at = now();
    let images = [];
    try { images = saveBootImages(id, at, frames.slice(0, 4)); } catch (error) { audit('ps5-control-boot-image-failed', { error: error.message }); }
    const entry = {
      titleId: id, name: String(opened.screenshot?.app?.name || '').slice(0, 120) || null, outcome, checkedAt: at, observedMs: now() - startedAt, checks, readableFrames: readable, moved,
      ...(left ? { left } : {}), alreadyRunning: opened.alreadyRunning === true, openedFrom: opened.from || null,
      provenance: 'remote-play-boot-check', confidence: outcome === 'booted' ? 'observed' : 'low', images, ownerConfirmed: null,
    };
    try { const all = readBootChecks(); all[id] = entry; writeBootChecks(all); } catch (error) { audit('ps5-control-boot-store-failed', { error: error.message }); }
    record('ps5-control-boot-check', { titleId: id, outcome, observedMs: entry.observedMs, moved, readableFrames: readable });
    const settled = outcome === 'stopped' ? null : await home({ internal: true }).catch(() => null);
    const last = settled?.screenshot || { ...shotOf(await lookFull()), app: null };
    return { ...entry, screenshot: last };
  }
  function bootChecks() { return Object.values(readBootChecks()).sort((a, b) => b.checkedAt - a.checkedAt); }
  // The owner's word on a boot check: works or does not. Only this counts for the storage policy.
  // checkedAt names the check the owner saw; a newer check in the meantime is not answered blindly.
  function confirmBootCheck({ titleId, works, checkedAt } = {}) {
    const id = String(titleId || '').trim().toUpperCase();
    const all = readBootChecks();
    if (!all[id]) throw fail(L('There is no boot check for this game.', 'Er is geen opstartcontrole voor deze game.'), 'PS5_CONTROL_BOOT_CHECK_UNKNOWN', 404);
    if (checkedAt !== undefined && Number(checkedAt) !== all[id].checkedAt) throw fail(L('This game was checked again in the meantime. Look at the new result first.', 'Deze game werd intussen opnieuw gecontroleerd. Bekijk eerst de nieuwe uitkomst.'), 'PS5_CONTROL_BOOT_CHECK_CHANGED', 409);
    all[id] = { ...all[id], ownerConfirmed: works === true ? 'works' : 'broken', ownerConfirmedAt: now() };
    writeBootChecks(all);
    record('ps5-control-boot-confirmed', { titleId: id, works: works === true });
    return all[id];
  }
  function bootCheckImage({ name } = {}) {
    const file = String(name || '');
    if (!bootImages || !/^[A-Z]{4}\d{5}-\d+-\d\.png$/.test(file)) throw fail(L('Unknown picture.', 'Onbekende afbeelding.'), 'PS5_CONTROL_IMAGE', 404);
    try { return { png: fs.readFileSync(path.join(bootImages, file)) }; } catch (_) { throw fail(L('Unknown picture.', 'Onbekende afbeelding.'), 'PS5_CONTROL_IMAGE', 404); }
  }

  const differs = (a, b) => distance(a.layout, b.layout) > 12 || colourDistance(a.colours, b.colours) > 6;
  // A finer look than the guard's fingerprint: a moved menu highlight on a busy picture changes only a
  // small part of the screen (live test 2026-11-17). Compares a 64x36 brightness grid.
  function brightnessGrid(frame, cols = 64, rows = 36) {
    const out = new Float32Array(cols * rows);
    for (let gy = 0; gy < rows; gy += 1) for (let gx = 0; gx < cols; gx += 1) {
      const x0 = Math.floor(gx * frame.width / cols); const x1 = Math.max(x0 + 1, Math.floor((gx + 1) * frame.width / cols));
      const y0 = Math.floor(gy * frame.height / rows); const y1 = Math.max(y0 + 1, Math.floor((gy + 1) * frame.height / rows));
      let sum = 0; let count = 0;
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const i = (y * frame.width + x) * 3; sum += 0.299 * frame.rgb[i] + 0.587 * frame.rgb[i + 1] + 0.114 * frame.rgb[i + 2]; count += 1; }
      out[gy * cols + gx] = count ? sum / count : 0;
    }
    return out;
  }
  function framesDiffer(a, b) {
    if (!a?.rgb || !b?.rgb) return false;
    const left = brightnessGrid(a); const right = brightnessGrid(b);
    let cells = 0;
    for (let i = 0; i < left.length; i += 1) if (Math.abs(left[i] - right[i]) > 20) cells += 1;
    return cells >= 3;
  }
  // Waits until the screen changes, or until it stops changing, at most 10 seconds; returns the picture.
  async function wait({ until = 'change', timeoutMs, scale = '720p' } = {}) {
    requireMode('view');
    touch();
    if (!['change', 'stable'].includes(until)) throw fail(L('Wait for "change" or "stable".', 'Wacht op "change" of "stable".'), 'PS5_CONTROL_WAIT', 400);
    const limit = clamp(timeoutMs, WAIT);
    await ensureSession();
    const deadline = now() + limit;
    let previous = await freshFrame({ allowReuse: false, maxWidth: 640 });
    const firstFrame = previous;
    const first = fingerprint(previous);
    let last = first; let met = false;
    while (now() < deadline) {
      await sleep(WAIT.poll);
      const frame = await freshFrame({ allowReuse: false, maxWidth: 640 });
      const print = fingerprint(frame);
      if (until === 'change' ? (framesDiffer(firstFrame, frame) || differs(print, first)) : !differs(print, last)) { previous = frame; met = true; break; }
      previous = frame; last = print;
    }
    const app = await foregroundApp({ allowCache: false });
    record('ps5-control-wait', { until, met, waitedMs: Math.max(0, limit - Math.max(0, deadline - now())) });
    // The answer carries a sharper picture than the small ones used to watch.
    if (scale !== '360p') previous = await freshFrame({ allowReuse: false, maxWidth: 1280 });
    return { met, until, screenshot: { ...shotOf(previous, scale), app: app.known ? app.app : null } };
  }

  // Starts an installed game or app by its title ID, the way the PS5 home screen does. The Store,
  // Settings and other system apps are never started this way.
  // websrv's /launch closes a running game without saving before it starts another (websrv src/ps5/
  // sys.c, sceSystemServiceKillApp). So a running game is only closed when the caller asks for that.
  async function launch({ titleId, closeRunning = false } = {}) {
    requireMode('control');
    touch();
    const id = String(titleId || '').trim().toUpperCase();
    if (!LAUNCHABLE_TITLE.test(id) || id.startsWith('NPXS')) throw fail(L('Give the title ID of a game or app, like PPSA01234 or CUSA01234.', 'Geef de title-ID van een game of app, zoals PPSA01234 of CUSA01234.'), 'PS5_CONTROL_TITLE_ID', 400);
    if (guard.isDeniedTitle?.(id)) {
      record('ps5-control-refused', { action: 'launch', titleId: id, reason: 'forbidden-app' });
      throw fail(L('Chimera does not start this app: it belongs to PSN or system updates.', 'Chimera start deze app niet: ze hoort bij PSN of systeemupdates.'), 'PS5_CONTROL_FORBIDDEN_APP', 403);
    }
    if (typeof launchTitle !== 'function') throw fail(L('Starting games is not available here.', 'Games starten kan hier niet.'), 'PS5_CONTROL_NO_LAUNCHER', 501);
    if (!guard.coverage().complete) throw fail(L('Mark the PSN and system update screens first (Settings, Security, Claude control).', 'Markeer eerst de PSN- en systeemupdateschermen (Instellingen, Beveiliging, Claude-bediening).'), 'PS5_CONTROL_GUARD_INCOMPLETE');
    if (busy || opening) throw fail(L('A button sequence is still running.', 'Er loopt nog een knoppenreeks.'), 'PS5_CONTROL_BUSY', 429);
    const running = await foregroundApp({ allowCache: false });
    if (running.state === 'standby') throw fail(L('The PS5 is in rest mode. Wake it first (ps5_wake).', 'De PS5 staat in rustmodus. Wek hem eerst (ps5_wake).'), 'PS5_CONTROL_STANDBY');
    const current = String(running.app?.titleId || '').toUpperCase();
    if (current === id) {
      await ensureSession();
      const frame = await freshFrame({ allowReuse: false });
      return { launched: false, alreadyRunning: true, titleId: id, screenshot: { ...shotOf(frame), app: running.app } };
    }
    if (GAME_TITLE_ID.test(current) && closeRunning !== true) {
      throw fail(L(`${running.app.name || current} is running. Starting another game closes it without saving. Save and close it first, or pass close_running when the owner agreed.`,
        `${running.app.name || current} draait. Een andere game starten sluit die zonder te bewaren. Bewaar en sluit hem eerst, of geef close_running mee als de eigenaar akkoord is.`), 'PS5_CONTROL_GAME_RUNNING', 409);
    }
    spend();
    busy = true;
    let refused = null;
    try { await launchTitle({ titleId: id }); }
    catch (error) {
      // websrv's /launch is refused on the owner's PS5 (503 for every title): open it from its tile.
      if (error.code !== 'PS5_CONTROL_LAUNCH_REFUSED' || typeof iconPrints !== 'function' || GAME_TITLE_ID.test(current)) throw error;
      refused = error;
    } finally { busy = false; }
    if (refused) {
      const opened = await openGame({ titleId: id });
      return { launched: opened.opened, alreadyRunning: opened.alreadyRunning === true, titleId: id, via: 'tile', screenshot: opened.screenshot };
    }
    systemUi = false;
    record('ps5-control-launch', { titleId: id, closed: GAME_TITLE_ID.test(current) ? current : null });
    const waited = await wait({ until: 'change', timeoutMs: 8_000 }).catch(() => null);
    return { launched: true, titleId: id, screenshot: waited?.screenshot || null };
  }

  // Remote Play registration: the owner types the PSN account ID and the code the PS5 shows; the
  // bridge registers and the keys go straight into the encrypted secrets (owner decision B3).
  async function register({ accountId, pin } = {}) {
    const account = String(accountId || '').trim();
    const code = String(pin || '').replace(/\s+/g, '');
    let accountBytes;
    try { accountBytes = Buffer.from(account, 'base64'); } catch (_) { accountBytes = Buffer.alloc(0); }
    if (accountBytes.length !== 8) throw fail(L('The PSN account ID is 8 bytes written as base64, for example from chiaki-ng.', 'Het PSN-account-ID is 8 bytes in base64, bijvoorbeeld uit chiaki-ng.'), 'PS5_CONTROL_ACCOUNT_ID', 400);
    if (!/^\d{8}$/.test(code)) throw fail(L('The code from the PS5 has 8 digits.', 'De code van de PS5 heeft 8 cijfers.'), 'PS5_CONTROL_PIN', 400);
    const host = String(consoleHost() || '').trim();
    if (!host) throw fail(L('Set the PS5 address first.', 'Stel eerst het PS5-adres in.'), 'PS5_CONTROL_NO_HOST');
    let result;
    try { result = await transport.register({ host, accountId: accountBytes.toString('base64'), pin: code }); }
    catch (error) {
      record('ps5-control-register-failed', { error: String(error.message || '').slice(0, 80) });
      // chiaki reports a refused account ID and a closed LinkDev screen both as regist-failed.
      if (/regist-failed/i.test(String(error.message || ''))) {
        throw fail(L('The PS5 refused the registration. Usually one character of the account ID was copied wrong: look closely at l, I and 1, and at O and 0. The PS5 closes the code screen after a failed try.',
          'De PS5 weigerde de registratie. Meestal is één teken van het account-ID verkeerd overgenomen: let op l, I en 1, en op O en 0. Na een mislukte poging sluit de PS5 het codescherm.'), 'PS5_CONTROL_REGIST_REFUSED', 409);
      }
      throw error;
    }
    const registKey = String(result?.registKey || '').toLowerCase();
    const morning = String(result?.morning || '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(registKey) || !/^[a-f0-9]{32}$/.test(morning)) throw fail(L('The bridge returned no usable Remote Play keys.', 'De bridge gaf geen bruikbare Remote Play-sleutels terug.'), 'PS5_CONTROL_REGIST_FAILED', 502);
    secrets.set('ps5Control.registKey', registKey);
    secrets.set('ps5Control.morning', morning);
    settings.set('ps5Control.registeredAt', now());
    settings.set('ps5Control.consoleNickname', String(result?.nickname || '').slice(0, 32));
    record('ps5-control-registered', { nickname: String(result?.nickname || '').slice(0, 32) });
    return { registered: true, nickname: String(result?.nickname || '').slice(0, 32) };
  }
  function forgetRegistration() {
    secrets.set('ps5Control.registKey', '');
    secrets.set('ps5Control.morning', '');
    settings.set('ps5Control.registeredAt', null);
    record('ps5-control-registration-removed', {});
    return { registered: false };
  }

  // The owner marks the current screen as forbidden (B5).
  async function markScreen({ category, label } = {}) {
    if (mode() === 'off') throw fail(L('Turn on viewing first, then open the screen on the PS5.', 'Zet eerst kijken aan en open dan het scherm op de PS5.'), 'PS5_CONTROL_OFF', 403);
    await ensureSession();
    touch();
    const frame = await freshFrame({ allowReuse: false });
    const app = await foregroundApp({ allowCache: false });
    const marked = guard.addReference({ category, label, frame, app: app.known ? app.app : null });
    record('ps5-control-screen-marked', { category: marked.category, label: marked.label, referenceId: marked.id }, { before: frame });
    return marked;
  }
  function unmarkScreen({ id } = {}) {
    const result = guard.removeReference(String(id || ''));
    record('ps5-control-screen-unmarked', { referenceId: String(id || '') });
    return result;
  }

  // The latest frame for the owner's own preview in the web app; it starts nothing.
  function lastFramePng() { return lastFrame ? { png: lastFrame.png, at: lastFrame.at } : null; }
  function recent(limit = 50) { return ring.slice(0, Math.max(1, Math.min(AUDIT_RING, Number(limit) || 50))); }

  return { status, setMode, createToken, revokeToken, verifyToken, screenshot, press, release, register, forgetRegistration, markScreen, unmarkScreen, lastFramePng, recent, keepWarm, wait, launch, stick, touchpad, hold, type, wake, games, auditImage, watch, home, openGame, bootCheck, bootChecks, confirmBootCheck, bootCheckImage };
}

module.exports = { createPs5ControlService, normalizeSteps, BUTTONS, MODES, MAX_STEPS, HOLD_MS, GAP_MS, WAIT, WATCH, STICK_TAP_MS, RATE, TOKEN_PREFIX, FIRST_FRAME_WAIT_MS, KEEP_WARM_MS, IDLE_RELEASE_MS, INPUT_HOLD_MS, MAX_TEXT, LAUNCHABLE_TITLE, BOOT_OBSERVE };
