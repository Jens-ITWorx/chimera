'use strict';
// Chimera's side of the chimera-rp-bridge protocol. The bridge container calls Chimera (never the
// other way round): it long-polls for one command at a time, posts results as signed JSON, and
// posts frames as a signed raw PNG body. This object is the live transport behind the PS5 control
// service; tests use the simulator instead and never construct it with a real bridge.

const crypto = require('node:crypto');
const { sealJson, openJson, verifyFrame } = require('./envelope');

const PREFIX = '/api/ps5-control-bridge/v1';
const ONLINE_MS = 45_000;
const LONG_POLL_MS = 20_000;
const MAX_FRAME_BYTES = 6 * 1024 * 1024;
const TIMEOUTS = Object.freeze({ start: 30_000, stop: 10_000, snap: 6_000, press: 8_000, input: 20_000, text: 8_000, wake: 20_000, register: 90_000 });

function createBridgeHub({ settings, secrets, now = () => Date.now(), randomBytes = crypto.randomBytes } = {}) {
  const queue = [];
  const pending = new Map();
  const seen = new Map();
  let waiter = null;
  let lastSeenAt = 0;
  let reported = { session: 'offline', error: null, registered: false, version: '', keyboard: false };

  const identity = () => {
    const stored = settings.get('ps5Control.bridge', null);
    const keyHex = secrets.get('ps5Control.bridgeKey');
    return stored && /^[a-z0-9-]{8,64}$/.test(String(stored.id || '')) && /^[a-f0-9]{64}$/.test(String(keyHex || '')) ? { id: stored.id, keyHex, label: stored.label || '', createdAt: stored.createdAt || null } : null;
  };

  function pair({ label = 'Server' } = {}) {
    const id = `rp-bridge-${randomBytes(6).toString('hex')}`;
    const keyHex = randomBytes(32).toString('hex');
    settings.set('ps5Control.bridge', { id, label: String(label).replace(/[\0\r\n]+/g, ' ').trim().slice(0, 40) || 'Server', createdAt: now() });
    secrets.set('ps5Control.bridgeKey', keyHex);
    for (const [, item] of pending) item.reject(new Error('The bridge was paired again.'));
    pending.clear(); queue.length = 0;
    return { bridgeId: id, bridgeKey: keyHex };
  }
  function unpair() {
    settings.set('ps5Control.bridge', null);
    secrets.set('ps5Control.bridgeKey', '');
    for (const [, item] of pending) item.reject(new Error('The bridge was removed.'));
    pending.clear(); queue.length = 0;
    return { removed: true };
  }

  function prune() {
    const current = now();
    for (const [key, at] of seen) if (current - at > 5 * 60_000) seen.delete(key);
    for (const [id, item] of pending) if (item.deadline <= current) { pending.delete(id); item.reject(Object.assign(new Error('The bridge did not answer in time.'), { code: 'BRIDGE_TIMEOUT' })); }
  }

  function send(type, input = {}) {
    prune();
    if (!identity()) return Promise.reject(Object.assign(new Error('No Remote Play bridge is paired.'), { code: 'BRIDGE_NOT_PAIRED' }));
    if (!online()) return Promise.reject(Object.assign(new Error('The Remote Play bridge is offline.'), { code: 'BRIDGE_OFFLINE' }));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      // A bridge that stops polling must not leave a caller waiting forever.
      const timer = setTimeout(() => { if (pending.delete(id)) reject(Object.assign(new Error('The bridge did not answer in time.'), { code: 'BRIDGE_TIMEOUT' })); }, TIMEOUTS[type] || 10_000);
      timer.unref?.();
      const settle = fn => value => { clearTimeout(timer); fn(value); };
      pending.set(id, { type, resolve: settle(resolve), reject: settle(reject), deadline: now() + (TIMEOUTS[type] || 10_000) });
      queue.push({ id, type, input });
      if (waiter) { const wake = waiter; waiter = null; wake(); }
    });
  }

  function online() { return Boolean(identity()) && now() - lastSeenAt <= ONLINE_MS; }
  function state() {
    const bridge = identity();
    return { paired: Boolean(bridge), label: bridge?.label || null, online: online(), lastSeenAt: lastSeenAt || null, session: online() ? reported.session : 'offline', error: online() ? reported.error : null, registered: reported.registered === true, version: reported.version || '', keyboard: online() && reported.keyboard === true };
  }

  async function handlePoll(envelope) {
    const bridge = identity();
    if (!bridge) throw Object.assign(new Error('No bridge is paired.'), { statusCode: 401 });
    const { payload, nonce } = openJson(envelope, { kind: 'request', path: `${PREFIX}/poll`, id: bridge.id, keyHex: bridge.keyHex, now: now(), seen });
    lastSeenAt = now();
    const session = ['idle', 'connecting', 'streaming', 'error'].includes(payload?.session) ? payload.session : 'idle';
    reported = { session, error: payload?.error ? String(payload.error).slice(0, 300) : null, registered: payload?.registered === true, version: String(payload?.version || '').slice(0, 40), keyboard: payload?.keyboard === true };
    prune();
    if (!queue.length && envelope.wait !== false) await new Promise(resolve => { waiter = resolve; setTimeout(() => { if (waiter === resolve) waiter = null; resolve(); }, LONG_POLL_MS).unref?.(); });
    const command = queue.shift() || null;
    return sealJson({ kind: 'response', id: bridge.id, keyHex: bridge.keyHex, replyTo: nonce, payload: { command, pollAfterMs: 250 } });
  }

  function handleResult(envelope) {
    const bridge = identity();
    if (!bridge) throw Object.assign(new Error('No bridge is paired.'), { statusCode: 401 });
    const { payload, nonce } = openJson(envelope, { kind: 'request', path: `${PREFIX}/result`, id: bridge.id, keyHex: bridge.keyHex, now: now(), seen });
    lastSeenAt = now();
    const item = pending.get(String(payload?.commandId || ''));
    if (item && item.type !== 'snap') {
      pending.delete(payload.commandId);
      if (payload.ok === true) item.resolve(payload.data || {});
      else item.reject(Object.assign(new Error(String(payload.error || 'The bridge reported an error.').slice(0, 300)), { code: String(payload.code || 'BRIDGE_ERROR').slice(0, 40) }));
    } else if (item && payload.ok !== true) {
      pending.delete(payload.commandId);
      item.reject(Object.assign(new Error(String(payload.error || 'No frame.').slice(0, 300)), { code: 'BRIDGE_NO_FRAME' }));
    }
    return sealJson({ kind: 'response', id: bridge.id, keyHex: bridge.keyHex, replyTo: nonce, payload: { accepted: Boolean(item) } });
  }

  function handleFrame(headers, body) {
    const bridge = identity();
    if (!bridge) throw Object.assign(new Error('No bridge is paired.'), { statusCode: 401 });
    if (!Buffer.isBuffer(body) || body.length < 33 || body.length > MAX_FRAME_BYTES) throw Object.assign(new Error('Frame size is not allowed.'), { statusCode: 413 });
    const { commandId } = verifyFrame(headers, body, { id: bridge.id, keyHex: bridge.keyHex, now: now(), seen });
    lastSeenAt = now();
    const item = pending.get(commandId);
    if (!item || item.type !== 'snap') return { accepted: false };
    pending.delete(commandId);
    item.resolve({ png: body, at: now() });
    return { accepted: true };
  }

  return {
    prefix: PREFIX, maxFrameBytes: MAX_FRAME_BYTES, pair, unpair, state, identity: () => { const bridge = identity(); return bridge ? { id: bridge.id, label: bridge.label, createdAt: bridge.createdAt } : null; },
    handlePoll, handleResult, handleFrame,
    // Transport interface used by the PS5 control service.
    start: input => send('start', input),
    stop: () => send('stop'),
    snap: (input = {}) => send('snap', input),
    press: input => send('press', input),
    register: input => send('register', input),
    input: input => send('input', input),
    text: input => send('text', input),
    wake: input => send('wake', input),
  };
}

module.exports = { createBridgeHub, BRIDGE_PREFIX: PREFIX, TIMEOUTS };
