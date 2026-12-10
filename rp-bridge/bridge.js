#!/usr/bin/env node
'use strict';
// chimera-rp-bridge: the container next to Chimera on the server. It calls Chimera (never the other way
// round), takes one command at a time, and drives chimera-rp-core, which speaks Remote Play to the
// PS5. Environment:
//   CHIMERA_ORIGIN   https://... or http://<docker service name>:<port>
//   BRIDGE_ID, BRIDGE_KEY   from Chimera: Settings, Security, Claude control, "Pair bridge"
//   RP_CORE          path of chimera-rp-core (default /usr/local/bin/chimera-rp-core)
//   RP_FRAME_DIR     tmpfs for frames (default /run/rp)
// Licence: AGPL-3.0-only, because the core links libchiaki.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { sealJson, openJson, signFrame } = require('./envelope');
const { encodePng, scaleRgb } = require('./png');

const VERSION = '1.2.0';
const PREFIX = '/api/ps5-control-bridge/v1';
const BUTTON_BITS = Object.freeze({ cross: 1 << 0, circle: 1 << 1, square: 1 << 2, triangle: 1 << 3, left: 1 << 4, right: 1 << 5, up: 1 << 6, down: 1 << 7, l1: 1 << 8, r1: 1 << 9, l3: 1 << 10, r3: 1 << 11, options: 1 << 12, create: 1 << 13, touchpad: 1 << 14, ps: 1 << 15 });

function checkOrigin(value) {
  let url;
  try { url = new URL(String(value || '')); } catch (_) { throw new Error('CHIMERA_ORIGIN is missing or not a URL.'); }
  const internal = url.protocol === 'http:' && (/^[a-z0-9-]+$/i.test(url.hostname) || ['localhost', '127.0.0.1'].includes(url.hostname));
  if ((url.protocol !== 'https:' && !internal) || url.username || url.password || url.search || url.hash) throw new Error('CHIMERA_ORIGIN must be https, or plain http to a Docker service name.');
  return url.origin;
}

// One button, or up to four held together written as "l1+r1".
function pressCommand(button, holdMs) {
  const parts = String(button).split('+');
  if (!parts.length || parts.length > 4) throw new Error('Unknown button.');
  const command = { buttons: 0, l2: 0, r2: 0, hold_ms: holdMs };
  for (const part of parts) {
    if (part === 'l2') command.l2 = 255;
    else if (part === 'r2') command.r2 = 255;
    else if (Object.hasOwn(BUTTON_BITS, part)) command.buttons |= BUTTON_BITS[part];
    else throw new Error('Unknown button.');
  }
  return command;
}

const clampInt = (value, min, max) => Math.max(min, Math.min(max, Math.round(Number(value) || 0)));
// A stick tilt (x and y from -1 to 1), a touchpad touch (x and y from 0 to 1), or for games a whole
// controller state at once: buttons, both sticks and the analog triggers together. Held for a while.
function inputCommand(input) {
  const command = { buttons: 0, l2: 0, r2: 0, hold_ms: clampInt(input.holdMs ?? 200, 40, 10_000), lx: 0, ly: 0, rx: 0, ry: 0, tx: -1, ty: -1 };
  const axis = value => clampInt(Number(value) * 32767, -32768, 32767);
  // Chimera's y goes from -1 (up) to 1 (down), like the PS5 itself: in the PS5's own menus a negative
  // y moves the focus up (live test 2026-11-18). A game menu that moved down for both directions had
  // misled 1.1.1 into turning the axis around; 1.1.2 undoes that.
  const vertical = value => axis(Number(value));
  if (input.combined) {
    if (input.buttons) { const pressed = pressCommand(String(input.buttons), command.hold_ms); command.buttons = pressed.buttons; command.l2 = pressed.l2; command.r2 = pressed.r2; }
    if (input.left) { command.lx = axis(input.left.x); command.ly = vertical(input.left.y); }
    if (input.right) { command.rx = axis(input.right.x); command.ry = vertical(input.right.y); }
    if (input.l2 !== undefined) command.l2 = clampInt(Number(input.l2) * 255, 0, 255);
    if (input.r2 !== undefined) command.r2 = clampInt(Number(input.r2) * 255, 0, 255);
    return command;
  }
  if (input.stick === 'left' || input.stick === 'right') {
    const x = axis(input.x); const y = vertical(input.y);
    if (input.stick === 'left') { command.lx = x; command.ly = y; } else { command.rx = x; command.ry = y; }
  } else if (input.touch) {
    command.tx = clampInt(Number(input.x) * 1919, 0, 1919); command.ty = clampInt(Number(input.y) * 1079, 0, 1079);
    if (input.click) command.buttons = BUTTON_BITS.touchpad;
  } else throw new Error('Give a stick or a touch.');
  return command;
}

function readPpm(file) {
  const data = fs.readFileSync(file);
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(data.subarray(0, 32).toString('latin1'));
  if (!header) throw new Error('Frame file is not a PPM picture.');
  const width = Number(header[1]); const height = Number(header[2]);
  const rgb = data.subarray(header[0].length, header[0].length + width * height * 3);
  if (rgb.length !== width * height * 3) throw new Error('Frame file is cut off.');
  return { width, height, rgb: Buffer.from(rgb) };
}

// One running core process with a line protocol.
function createCore({ corePath, spawnImpl = spawn }) {
  let child = null; let session = 'idle'; let lastError = null; let buffer = ''; let keyboard = false;
  const waiting = new Map();
  const stateWaiters = [];

  function onEvent(event) {
    if (event.event === 'state') {
      session = event.session === 'quit' ? (event.reason && event.reason !== 'stopped' ? 'error' : (session === 'error' ? 'error' : 'idle')) : event.session;
      // A failed session reports its reason once; a later plain "stopped" must not erase it.
      if (event.session === 'quit' && event.reason && event.reason !== 'stopped') lastError = event.reason;
      for (const waiter of stateWaiters.splice(0)) waiter(session);
    } else if (event.event === 'keyboard') {
      keyboard = event.open === true;
    } else if (event.event === 'done' && waiting.has(event.id)) {
      const { resolve } = waiting.get(event.id); waiting.delete(event.id); resolve(event);
    }
  }

  async function startStream({ host, registKey, morning, resolution = '720p' }) {
    if (child && session === 'streaming') return session;
    // A core left over from a failed session is ended before a new one starts.
    if (child) await stop();
    lastError = null; session = 'connecting'; keyboard = false;
    child = spawnImpl(corePath, ['stream'], { stdio: ['pipe', 'pipe', 'inherit'] });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
        try { onEvent(JSON.parse(line)); } catch (_) { /* not a protocol line */ }
      }
    });
    child.on('exit', code => {
      child = null; buffer = '';
      if (session !== 'idle') { session = code === 0 ? 'idle' : 'error'; lastError = lastError || (code === 0 ? null : `core exited with ${code}`); }
      for (const [, item] of waiting) item.resolve({ ok: false, error: 'core-exited' });
      waiting.clear();
      for (const waiter of stateWaiters.splice(0)) waiter(session);
    });
    const connected = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Remote Play did not connect in time.')), 25_000);
      const check = state => {
        if (state === 'streaming') { clearTimeout(timer); resolve(state); } else if (state === 'error' || state === 'idle') { clearTimeout(timer); reject(new Error(lastError || 'Remote Play session ended.')); } else stateWaiters.push(check);
      };
      stateWaiters.push(check);
    });
    // The waiter is in place before the core can answer.
    child.stdin.write(`${JSON.stringify({ host, regist_key: registKey, morning, resolution: resolution === '1080p' ? '1080p' : '720p' })}\n`);
    return connected;
  }

  function request(op, fields = {}, timeoutMs = 5_000) {
    if (!child || session !== 'streaming') return Promise.resolve({ ok: false, error: 'no-session' });
    const id = crypto.randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => { waiting.delete(id); resolve({ ok: false, error: 'core-timeout' }); }, timeoutMs);
      waiting.set(id, { resolve: event => { clearTimeout(timer); resolve(event); } });
      child.stdin.write(`${JSON.stringify({ op, id, ...fields })}\n`);
    });
  }

  function stop() {
    if (!child) { session = 'idle'; return Promise.resolve(); }
    const current = child;
    current.stdin.write('{"op":"stop"}\n');
    return new Promise(resolve => {
      const timer = setTimeout(() => { current.kill('SIGKILL'); resolve(); }, 8_000);
      current.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }

  function regist({ host, accountId, pin }) {
    return new Promise((resolve, reject) => {
      const proc = spawnImpl(corePath, ['regist'], { stdio: ['pipe', 'pipe', 'inherit'] });
      let out = '';
      const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error('Registration timed out.')); }, 80_000);
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', chunk => { out += chunk; });
      proc.on('exit', () => {
        clearTimeout(timer);
        const event = out.split('\n').map(line => { try { return JSON.parse(line); } catch (_) { return null; } }).find(item => item && (item.event === 'registered' || item.event === 'error'));
        if (event?.event === 'registered') resolve({ registKey: event.regist_key, morning: event.morning, nickname: event.nickname });
        else reject(new Error(event?.error || 'Registration failed.'));
      });
      proc.stdin.end(`${JSON.stringify({ host, account_id: accountId, pin })}\n`);
    });
  }

  // Wakes the PS5 from rest mode; needs no running session.
  function wake({ host, registKey }) {
    return new Promise((resolve, reject) => {
      const proc = spawnImpl(corePath, ['wake'], { stdio: ['pipe', 'pipe', 'inherit'] });
      let out = '';
      const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error('Waking the PS5 timed out.')); }, 15_000);
      // A core that cannot start or a closed pipe fails this command, never the whole bridge.
      proc.on('error', error => { clearTimeout(timer); reject(error); });
      proc.stdin.on('error', () => {});
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', chunk => { out += chunk; });
      proc.on('exit', () => {
        clearTimeout(timer);
        const event = out.split('\n').map(line => { try { return JSON.parse(line); } catch (_) { return null; } }).find(item => item && (item.event === 'woken' || item.event === 'error'));
        if (event?.event === 'woken') resolve({ woken: true }); else reject(new Error(event?.error || 'Waking the PS5 failed.'));
      });
      proc.stdin.end(`${JSON.stringify({ host, regist_key: registKey })}\n`);
    });
  }

  return { startStream, request, stop, regist, wake, state: () => ({ session, error: lastError, keyboard: session === 'streaming' && keyboard }) };
}

function createBridge({ origin, id, keyHex, core, frameDir = '/run/rp', fetchImpl = fetch, log = console }) {
  let registered = false;

  async function post(route, payload) {
    const envelope = sealJson({ kind: 'request', path: `${PREFIX}/${route}`, id, keyHex, payload });
    const response = await fetchImpl(`${origin}${PREFIX}/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(envelope) });
    if (!response.ok) throw new Error(`Chimera answered HTTP ${response.status}.`);
    return openJson(await response.json(), { kind: 'response', id, keyHex, replyTo: envelope.nonce }).payload;
  }
  const result = (commandId, ok, data = {}, error = null, code = null) => post('result', { commandId, ok, data, error, code });

  // maxWidth (64-1920) scales the picture down before encoding: a 640-wide PNG is many times quicker
  // to make and to send than a 1920-wide one.
  async function sendFrame(commandId, maxWidth = 0) {
    fs.mkdirSync(frameDir, { recursive: true, mode: 0o700 });
    const file = path.join(frameDir, `${commandId}.ppm`);
    const done = await core.request('snap', { path: file });
    if (!done.ok) return result(commandId, false, {}, done.error || 'no-frame', 'NO_FRAME');
    try {
      let picture = readPpm(file);
      const cap = Math.round(Number(maxWidth) || 0);
      if (cap >= 64 && cap <= 1920 && picture.width > cap) picture = scaleRgb(picture, cap);
      const body = encodePng(picture);
      const response = await fetchImpl(`${origin}${PREFIX}/frame`, { method: 'POST', headers: { 'Content-Type': 'image/png', ...signFrame({ id, keyHex, commandId, body }) }, body });
      if (!response.ok) throw new Error(`Chimera answered HTTP ${response.status} to a frame.`);
    } finally { fs.rmSync(file, { force: true }); }
    return null;
  }

  async function handle(command) {
    const input = command.input || {};
    try {
      if (command.type === 'start') { await core.startStream(input); return result(command.id, true, { session: 'streaming' }); }
      if (command.type === 'stop') { await core.stop(); return result(command.id, true, { session: 'idle' }); }
      if (command.type === 'snap') return sendFrame(command.id, input.maxWidth);
      if (command.type === 'press') {
        const done = await core.request('press', pressCommand(String(input.button), Math.max(40, Math.min(2_000, Number(input.holdMs) || 100))));
        return result(command.id, done.ok === true, {}, done.ok ? null : done.error, done.ok ? null : 'PRESS_FAILED');
      }
      if (command.type === 'input') {
        const fields = inputCommand(input);
        const done = await core.request('press', fields, fields.hold_ms + 5_000);
        return result(command.id, done.ok === true, {}, done.ok ? null : done.error, done.ok ? null : 'INPUT_FAILED');
      }
      if (command.type === 'text') {
        const text = String(input.text || '');
        if (!text || Buffer.byteLength(text, 'utf8') > 1_000 || text.includes('\0')) return result(command.id, false, {}, 'bad-text', 'TEXT_FAILED');
        const textHex = Buffer.from(text, 'utf8').toString('hex');
        // The PS5 drops text that is set and accepted in one go (live test 2026-11-18): set it first,
        // give the PS5 a moment, then set it again and accept.
        let done = await core.request('text', { text_hex: textHex, accept: 0 });
        if (done.ok && input.accept) {
          await new Promise(resolve => setTimeout(resolve, 500));
          done = await core.request('text', { text_hex: textHex, accept: 1 });
        }
        return result(command.id, done.ok === true, {}, done.ok ? null : done.error, done.ok ? null : 'TEXT_FAILED');
      }
      if (command.type === 'wake') { await core.wake(input); return result(command.id, true, { woken: true }); }
      if (command.type === 'register') { const keys = await core.regist(input); registered = true; return result(command.id, true, keys); }
      return result(command.id, false, {}, 'Unknown command.', 'UNKNOWN_COMMAND');
    } catch (error) {
      log.error?.(`[bridge] ${command.type} failed: ${error.message}`);
      return result(command.id, false, {}, error.message, 'BRIDGE_ERROR');
    }
  }

  async function pollOnce() {
    const state = core.state();
    const reply = await post('poll', { session: state.session, error: state.error, keyboard: state.keyboard === true, registered, version: VERSION });
    if (reply.command) await handle(reply.command);
    return reply;
  }

  async function run({ signal } = {}) {
    let backoff = 1_000;
    while (!signal?.aborted) {
      try { await pollOnce(); backoff = 1_000; }
      catch (error) { log.error?.(`[bridge] ${error.message}`); await new Promise(resolve => setTimeout(resolve, backoff)); backoff = Math.min(30_000, backoff * 2); }
    }
  }

  return { pollOnce, run, handle };
}

if (require.main === module) {
  if (process.env.NODE_ENV === 'test') { console.error('chimera-rp-bridge does not run under NODE_ENV=test: tests never reach a PS5.'); process.exit(3); }
  let origin;
  try { origin = checkOrigin(process.env.CHIMERA_ORIGIN); } catch (error) { console.error(error.message); process.exit(2); }
  const id = String(process.env.BRIDGE_ID || ''); const keyHex = String(process.env.BRIDGE_KEY || '');
  if (!/^rp-bridge-[a-f0-9]{12}$/.test(id) || !/^[a-f0-9]{64}$/.test(keyHex)) { console.error('BRIDGE_ID and BRIDGE_KEY are missing or invalid.'); process.exit(2); }
  const core = createCore({ corePath: process.env.RP_CORE || '/usr/local/bin/chimera-rp-core' });
  const controller = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { controller.abort(); core.stop().finally(() => process.exit(0)); });
  console.log(`[bridge] chimera-rp-bridge ${VERSION} polling ${origin}`);
  createBridge({ origin, id, keyHex, core, frameDir: process.env.RP_FRAME_DIR || '/run/rp' }).run({ signal: controller.signal });
}

module.exports = { createBridge, createCore, pressCommand, inputCommand, readPpm, checkOrigin, BUTTON_BITS };
