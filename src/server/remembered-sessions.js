'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeDurableJson } = require('../services/durable-operation-json');

// "Keep me signed in" sessions survive a server restart or deploy. Only a SHA-256 of the
// cookie token is written to disk, so the file alone cannot be replayed as a cookie. The CSRF
// token is never stored; a restored session gets a fresh one through /api/auth/status.
const SCHEMA = 'chimera.remembered-sessions.v1';
// expertUntil: when expert mode that this device chose to keep ends (null: not kept).
const FIELDS = ['id', 'username', 'createdAt', 'authenticatedAt', 'lastSeenAt', 'expiresAt', 'ip', 'userAgent', 'expertUntil'];
const tokenHash = token => crypto.createHash('sha256').update(String(token)).digest('hex');
const FLUSH_MS = 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;

function createRememberedSessionStore({ file, maxEntries = 32, now = () => Date.now(), warn = () => {}, write = writeDurableJson } = {}) {
  if (!file) throw new TypeError('A remembered-session file is required.');
  let entries = new Map();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.schema === SCHEMA && Array.isArray(parsed.sessions)) {
      for (const item of parsed.sessions) {
        if (!/^[a-f0-9]{64}$/.test(item?.tokenHash || '') || !Number.isSafeInteger(item.expiresAt) || item.expiresAt <= now()) continue;
        entries.set(item.tokenHash, Object.fromEntries(FIELDS.map(key => [key, item[key]])));
      }
    }
  } catch (error) { if (error.code !== 'ENOENT') entries = new Map(); }
  let lastFlushedAt = now();
  let retryAt = 0;
  let dirty = false;
  let timer = null;
  let closed = false;

  function persist() {
    const current = now();
    const sessions = [...entries].filter(([, item]) => item.expiresAt > current)
      .sort((a, b) => b[1].lastSeenAt - a[1].lastSeenAt).slice(0, maxEntries)
      .map(([hash, item]) => ({ tokenHash: hash, ...item }));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    write(file, { schema: SCHEMA, sessions });
    entries = new Map(sessions.map(({ tokenHash: hash, ...item }) => [hash, item]));
    dirty = false;
    lastFlushedAt = current;
    retryAt = 0;
  }

  function dueAt() {
    return Math.max(lastFlushedAt + FLUSH_MS, retryAt);
  }

  function schedule() {
    if (closed || !dirty || timer) return;
    timer = setTimeout(() => { timer = null; flush(); }, Math.max(1, dueAt() - now()));
    timer.unref?.();
  }

  function flush(immediate = false) {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!dirty) return;
    try {
      persist();
    } catch (error) {
      retryAt = now() + RETRY_MS;
      warn(/^[A-Z0-9_]{1,40}$/.test(error.code || '') ? error.code : 'WRITE_FAILED');
      schedule();
      if (immediate) throw error;
    }
  }

  function changed(immediate = false) {
    dirty = true;
    if (immediate || dueAt() <= now()) flush(immediate);
    else schedule();
  }

  return Object.freeze({
    remember(token, session) { entries.set(tokenHash(token), Object.fromEntries(FIELDS.map(key => [key, session[key]]))); changed(true); },
    // The stored record for this cookie token, if it is still valid.
    restore(token) {
      const item = entries.get(tokenHash(token));
      if (!item) return null;
      if (item.expiresAt <= now()) { entries.delete(tokenHash(token)); changed(); return null; }
      return { ...item };
    },
    // Sliding expiry: written at most once an hour so normal use does not rewrite the file per request.
    touch(token, session) {
      const item = entries.get(tokenHash(token));
      if (!item || (item.lastSeenAt === session.lastSeenAt && item.expiresAt === session.expiresAt)) return;
      item.lastSeenAt = session.lastSeenAt; item.expiresAt = session.expiresAt;
      changed();
    },
    // Expert mode kept on this device, written at once so a restart keeps or drops it exactly.
    setExpert(token, until, retryPending = false) {
      const item = entries.get(tokenHash(token));
      const value = Number.isSafeInteger(until) ? until : null;
      if (!item) return;
      if ((item.expertUntil ?? null) === value) {
        if (retryPending && retryAt) flush(true);
        return;
      }
      item.expertUntil = value;
      changed(true);
    },
    forget(token) { if (entries.delete(tokenHash(token)) || retryAt) changed(true); },
    forgetId(id) { let removed = false; for (const [hash, item] of entries) if (item.id === id) { entries.delete(hash); removed = true; } if (removed || retryAt) changed(true); return removed; },
    forgetAllExcept(token) { const keep = token ? tokenHash(token) : null; let removed = 0; for (const hash of [...entries.keys()]) if (hash !== keep) { entries.delete(hash); removed += 1; } if (removed || retryAt) changed(true); return removed; },
    list() { return [...entries.values()].filter(item => item.expiresAt > now()).map(item => ({ ...item })); },
    close() { closed = true; flush(); },
  });
}

module.exports = { createRememberedSessionStore, tokenHash };
