'use strict';
// Owner decision B5 (2026-11-15): Claude may operate the whole PS5 except the PSN functions (Store,
// purchases, account) and the console's system software updates. This guard decides, before every
// button, whether the current screen belongs to one of those. It recognises:
//   1. the app in front, as the PS5 reports it in its Remote Play discovery answer;
//   2. screens the owner marked as forbidden, by a perceptual fingerprint of the frame.
// It cannot recognise a forbidden screen nobody has marked yet. Where it cannot judge (no fresh frame,
// an unreadable frame, an unknown answer from the PS5) it refuses. See
// "Herkenning en zekerheid".

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CATEGORIES = Object.freeze(['psn-store', 'psn-account', 'system-update']);
// Buttons that only lead away from a forbidden screen.
const ESCAPE_BUTTONS = Object.freeze(['circle', 'ps']);
// Buttons that only move the focus. On a forbidden screen they activate nothing, and without them the
// focus can get stuck, for example on the Store tile of the home screen (live test 2026-11-17).
const MOVE_BUTTONS = Object.freeze(['up', 'down', 'left', 'right']);
const MAX_FRAME_AGE_MS = 2_000;
// Uncalibrated until the first session with the console. A screen matches a marked one when both its
// layout (difference hash, out of 256 bits) and its colours (mean of an 8x4 grid, 0-255) are close.
// Widened from 32 after the first live session: the owner's Store screen matched at exactly 32.
// Wider fails safe: an ordinary screen can only be refused more often, never a forbidden one allowed.
const LAYOUT_MATCH_BITS = 40;
const COLOUR_MATCH = 24;
const MAX_REFERENCES = 200;
// A game's own title ID is never learned as forbidden; only the app the PS5 reports on a Store screen.
const GAME_TITLE = /^(PPSA|CUSA)\d{5}$/;

// App names the PS5 reports for PSN functions. Matched case-insensitively against running-app-name.
const DENIED_APP_PATTERNS = Object.freeze([
  { category: 'psn-store', pattern: /play\s*station\s*store|\bps\s*store\b/i },
  { category: 'psn-store', pattern: /play\s*station\s*plus|\bps\s*plus\b/i },
  { category: 'psn-account', pattern: /\bpsn\b|play\s*station\s*network|account\s*management/i },
  { category: 'system-update', pattern: /system\s*software\s*update|systeemsoftware/i },
]);

function luminance(frame) {
  const { width, height, rgb } = frame;
  const out = new Float32Array(width * height);
  for (let i = 0, j = 0; j < out.length; i += 3, j += 1) out[j] = 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2];
  return out;
}

// Area-averaged sample of a region into a cols x rows grid.
function sampleGrid(lum, width, height, region, cols, rows) {
  const grid = new Float32Array(cols * rows);
  const x0 = Math.floor(region.x * width); const y0 = Math.floor(region.y * height);
  const w = Math.max(cols, Math.floor(region.w * width)); const h = Math.max(rows, Math.floor(region.h * height));
  for (let gy = 0; gy < rows; gy += 1) {
    const ya = y0 + Math.floor(gy * h / rows); const yb = Math.max(ya + 1, y0 + Math.floor((gy + 1) * h / rows));
    for (let gx = 0; gx < cols; gx += 1) {
      const xa = x0 + Math.floor(gx * w / cols); const xb = Math.max(xa + 1, x0 + Math.floor((gx + 1) * w / cols));
      let sum = 0; let count = 0;
      for (let y = ya; y < Math.min(yb, height); y += 1) for (let x = xa; x < Math.min(xb, width); x += 1) { sum += lum[y * width + x]; count += 1; }
      grid[gy * cols + gx] = count ? sum / count : 0;
    }
  }
  return grid;
}

// Difference hash: one bit per horizontal neighbour pair, 256 bits as 64 hex characters.
function dhash(grid, cols, rows) {
  const bits = [];
  for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols - 1; x += 1) bits.push(grid[y * cols + x] < grid[y * cols + x + 1] ? 1 : 0);
  let hex = '';
  for (let i = 0; i < bits.length; i += 4) hex += ((bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3]).toString(16);
  return hex;
}

function colourGrid(frame, cols = 8, rows = 4) {
  const { width, height, rgb } = frame;
  const out = [];
  for (let gy = 0; gy < rows; gy += 1) for (let gx = 0; gx < cols; gx += 1) {
    const xa = Math.floor(gx * width / cols); const xb = Math.max(xa + 1, Math.floor((gx + 1) * width / cols));
    const ya = Math.floor(gy * height / rows); const yb = Math.max(ya + 1, Math.floor((gy + 1) * height / rows));
    const sum = [0, 0, 0]; let count = 0;
    // Every second pixel is plenty for a mean.
    for (let y = ya; y < yb; y += 2) for (let x = xa; x < xb; x += 2) { const i = (y * width + x) * 3; sum[0] += rgb[i]; sum[1] += rgb[i + 1]; sum[2] += rgb[i + 2]; count += 1; }
    for (const value of sum) out.push(Math.round(value / Math.max(1, count)));
  }
  return out;
}

function fingerprint(frame) {
  if (!frame || !Number.isInteger(frame.width) || !Number.isInteger(frame.height) || !Buffer.isBuffer(frame.rgb) || frame.rgb.length !== frame.width * frame.height * 3) throw new Error('Invalid frame.');
  const lum = luminance(frame);
  let mean = 0; for (const value of lum) mean += value; mean /= lum.length;
  let variance = 0; for (const value of lum) variance += (value - mean) ** 2; variance /= lum.length;
  return {
    layout: dhash(sampleGrid(lum, frame.width, frame.height, { x: 0, y: 0, w: 1, h: 1 }, 17, 16), 17, 16),
    colours: colourGrid(frame),
    // A black or nearly even frame (loading, a dropped stream) cannot be judged.
    readable: variance >= 64,
  };
}

function colourDistance(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 255;
  let sum = 0; for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

function distance(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return 256;
  let bits = 0;
  for (let i = 0; i < a.length; i += 1) { let v = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (v) { bits += v & 1; v >>= 1; } }
  return bits;
}

function createScreenGuard({ stateFile, now = () => Date.now(), deniedTitleIds = () => [] } = {}) {
  if (!stateFile) throw new Error('Screen guard needs a state file.');
  function readState() {
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const references = Array.isArray(parsed.references) ? parsed.references.filter(item => item && CATEGORIES.includes(item.category) && /^[a-f0-9]{64}$/.test(item.layout) && Array.isArray(item.colours) && item.colours.length === 96) : [];
      const learned = Array.isArray(parsed.learnedTitleIds) ? parsed.learnedTitleIds.filter(item => item && CATEGORIES.includes(item.category) && /^[A-Z0-9]{4,16}$/.test(String(item.titleId || ''))) : [];
      return { references, learned };
    } catch (error) { if (error.code === 'ENOENT') return { references: [], learned: [] }; throw error; }
  }
  const read = () => readState().references;
  function write(references, learned = readState().learned) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    const temporary = `${stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify({ schema: 1, references, learnedTitleIds: learned }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, stateFile);
  }
  // The app the PS5 reports in front while a marked Store screen shows is the Store itself: from then
  // on it is refused by its title ID, whatever the screen looks like (a loading or error page too).
  function learn(category, app) {
    const titleId = String(app?.titleId || '').trim().toUpperCase();
    if (category !== 'psn-store' || !/^[A-Z0-9]{4,16}$/.test(titleId) || GAME_TITLE.test(titleId)) return false;
    const state = readState();
    if (state.learned.some(item => item.titleId === titleId)) return false;
    write(state.references, [...state.learned, { titleId, category, name: String(app?.name || '').slice(0, 80), learnedAt: now() }].slice(-50));
    return true;
  }
  function isDeniedTitle(titleId) {
    const id = String(titleId || '').trim().toUpperCase();
    if (!id) return false;
    return deniedTitleIds().map(value => String(value).toUpperCase()).includes(id) || readState().learned.some(item => item.titleId === id);
  }

  function list() { return read().map(({ id, category, label, createdAt, app }) => ({ id, category, label, createdAt, app: app || null })); }
  // The owner can take back a learned Store ID, for example when Chimera learned the wrong app.
  function forgetTitle(titleId) {
    const id = String(titleId || '').trim().toUpperCase();
    const state = readState();
    const next = state.learned.filter(item => item.titleId !== id);
    if (next.length === state.learned.length) throw new Error('That app ID is not learned.');
    write(state.references, next);
    return { forgotten: id };
  }
  function learnedTitles() { return readState().learned.map(({ titleId, category, name, learnedAt }) => ({ titleId, category, name, learnedAt })); }
  function coverage() {
    const references = read();
    const byCategory = Object.fromEntries(CATEGORIES.map(category => [category, references.filter(item => item.category === category).length]));
    return { categories: byCategory, complete: CATEGORIES.every(category => byCategory[category] > 0) };
  }
  function addReference({ category, label = '', frame, app = null }) {
    if (!CATEGORIES.includes(category)) throw new Error('Unknown screen category.');
    const print = fingerprint(frame);
    if (!print.readable) throw new Error('This frame is too dark or too even to recognise later.');
    const references = read();
    if (references.length >= MAX_REFERENCES) throw new Error('Too many marked screens.');
    const seen = app && app.titleId ? { titleId: String(app.titleId).slice(0, 16), name: String(app.name || '').slice(0, 80) } : null;
    const reference = { id: crypto.randomUUID(), category, label: String(label || '').replace(/[\0\r\n]+/g, ' ').trim().slice(0, 80), layout: print.layout, colours: print.colours, createdAt: now(), ...(seen ? { app: seen } : {}) };
    write([...references, reference]);
    if (seen) learn(category, seen);
    return { id: reference.id, category: reference.category, label: reference.label, createdAt: reference.createdAt };
  }
  function removeReference(id) {
    const references = read();
    const next = references.filter(item => item.id !== id);
    if (next.length === references.length) throw new Error('That marked screen does not exist.');
    write(next);
    return { removed: true };
  }

  // Returns the forbidden category the current screen belongs to, or null, plus how it was decided.
  function classify({ frame, app }) {
    const name = String(app?.name || '');
    const titleId = String(app?.titleId || '').toUpperCase();
    if (titleId && isDeniedTitle(titleId)) return { category: 'psn-store', signal: 'app-title-id', detail: titleId };
    for (const rule of DENIED_APP_PATTERNS) if (rule.pattern.test(name)) return { category: rule.category, signal: 'app-name', detail: name.slice(0, 80) };
    const print = fingerprint(frame);
    let best = null; let nearest = null;
    for (const reference of read()) {
      const layout = distance(print.layout, reference.layout);
      const colour = colourDistance(print.colours, reference.colours);
      if (!nearest || layout + colour < nearest.layout + nearest.colour) nearest = { category: reference.category, layout, colour: Math.round(colour) };
      if (layout <= LAYOUT_MATCH_BITS && colour <= COLOUR_MATCH && (!best || layout + colour < best.layout + best.colour)) best = { reference, layout, colour };
    }
    if (best) return { category: best.reference.category, signal: 'marked-screen', detail: best.reference.id, distance: { layout: best.layout, colour: Math.round(best.colour) } };
    // How far the closest marked screen is, so the owner can see how much room the match has.
    return { category: null, signal: print.readable ? 'none' : 'unreadable', readable: print.readable, ...(nearest ? { nearest } : {}) };
  }

  // Fail-closed decision for one button press.
  // systemUi: the PS button was pressed since the game was last seen in front, so the home screen or
  // the control centre may cover it while the game keeps running (live test 2026-11-18).
  function evaluate({ frame, frameAt, app, appKnown = true, button, systemUi = false }) {
    if (!frame) return { allowed: false, reason: 'no-frame' };
    if (!Number.isFinite(frameAt) || now() - frameAt > MAX_FRAME_AGE_MS) return { allowed: false, reason: 'stale-frame' };
    if (!appKnown) return { allowed: false, reason: 'app-unknown' };
    const result = classify({ frame, app });
    if (result.signal === 'marked-screen' || result.signal === 'app-name') learn(result.category, app);
    if (result.category) {
      if (ESCAPE_BUTTONS.includes(button)) return { allowed: true, reason: 'escape-from-forbidden', ...result };
      if (MOVE_BUTTONS.includes(button)) return { allowed: true, reason: 'move-on-forbidden', ...result };
      return { allowed: false, reason: 'forbidden-screen', ...result };
    }
    // Forbidden screens are system screens, never a game's own picture. A dark or even scene in a game
    // (the PS5 reports the game in front) is therefore allowed; elsewhere it is refused. The PS5 also
    // reports a game that runs behind the home screen, so not after the PS button was pressed.
    if (result.signal === 'unreadable') {
      const titleId = String(app?.titleId || '').toUpperCase();
      if (!systemUi && GAME_TITLE.test(titleId) && !isDeniedTitle(titleId)) return { allowed: true, reason: 'game-dark-frame', signal: 'unreadable' };
      if (systemUi && GAME_TITLE.test(titleId)) return { allowed: false, reason: 'frame-unreadable-system-ui' };
      return { allowed: false, reason: 'frame-unreadable' };
    }
    return { allowed: true, reason: 'not-forbidden', signal: result.signal };
  }

  return { list, coverage, addReference, removeReference, classify, evaluate, isDeniedTitle, learnedTitles, forgetTitle };
}

module.exports = { createScreenGuard, fingerprint, distance, colourDistance, CATEGORIES, ESCAPE_BUTTONS, MOVE_BUTTONS, DENIED_APP_PATTERNS, MAX_FRAME_AGE_MS, LAYOUT_MATCH_BITS, COLOUR_MATCH };
