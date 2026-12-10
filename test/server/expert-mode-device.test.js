'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setSessionExpertMode, EXPERT_MODE_CONFIRMATION } = require('../../src/core/command-registry');
const { createRememberedSessionStore } = require('../../src/server/remembered-sessions');

const DAY = 24 * 60 * 60 * 1000;

test('expert mode kept for this device lasts 30 days, and turning it off ends it', () => {
  const now = 1_800_000_000_000;
  const session = { id: 'device', role: 'admin', authenticatedAt: now };
  const kept = setSessionExpertMode({ enabled: true, confirmation: EXPERT_MODE_CONFIRMATION, remember: true }, { session }, now);
  assert.deepEqual(kept, { enabled: true, expiresAt: now + 30 * DAY, remembered: true, sessionId: 'device' });
  assert.equal(session.expertModeRemembered, true);
  assert.throws(() => setSessionExpertMode({ enabled: true, remember: true }, { session }, now), error => error.code === 'EXPERT_CONFIRMATION_REQUIRED', 'keeping it still needs the confirmation');
  const off = setSessionExpertMode({ enabled: false }, { session }, now);
  assert.equal(off.remembered, false);
  assert.equal(session.expertModeRemembered, false);
  assert.equal(session.expertModeExpiresAt, null);
});

test('the kept grant survives a restart only for this device, and is dropped exactly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-expert-'));
  const file = path.join(dir, 'remembered-sessions.json');
  let clock = 1_800_000_000_000;
  try {
    const store = createRememberedSessionStore({ file, now: () => clock });
    const base = { id: 'a', username: 'owner', createdAt: clock, authenticatedAt: clock, lastSeenAt: clock, expiresAt: clock + 60 * DAY, ip: 'x', userAgent: 'y' };
    store.remember('token-a', base);
    store.remember('token-b', { ...base, id: 'b' });
    store.setExpert('token-a', clock + 30 * DAY);
    const reopened = createRememberedSessionStore({ file, now: () => clock });
    assert.equal(reopened.restore('token-a').expertUntil, clock + 30 * DAY, 'this device keeps it after a restart');
    assert.equal(reopened.restore('token-b').expertUntil ?? null, null, 'another device does not get it');
    reopened.setExpert('token-a', null);
    assert.equal(createRememberedSessionStore({ file, now: () => clock }).restore('token-a').expertUntil ?? null, null, 'turning it off is written at once');
    const raw = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(raw, /token-a|token-b/, 'only token hashes are stored');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the server restores a kept grant only while it is valid, and the switch asks to keep it', () => {
  const server = fs.readFileSync(path.join(__dirname, '../../src/server/app-server.js'), 'utf8');
  assert.match(server, /const expertUntil = Number\.isSafeInteger\(stored\.expertUntil\) && stored\.expertUntil > Date\.now\(\) \? stored\.expertUntil : null;/);
  assert.match(server, /const until = session\.expertMode === true && session\.expertModeRemembered === true \? session\.expertModeExpiresAt : null;\s*remembered\.setExpert\(token, until, retryPending\)/);
  assert.match(server, /command === 'session:expert-mode'[^\n]*persistRememberedExpert\(sessionToken\(req\), session, true\)/);
  const shim = fs.readFileSync(path.join(__dirname, '../../src/web-shim/pork-web-shim.js'), 'utf8');
  assert.match(shim, /remember: r === true/);
});
