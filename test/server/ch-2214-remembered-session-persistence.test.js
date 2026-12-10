'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createRememberedSessionStore, tokenHash } = require('../../src/server/remembered-sessions');

const minute = 60_000;
const ttl = 120 * minute;

function fixture(t, extra = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-remembered-flush-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const file = path.join(directory, 'sessions.json');
  const options = { file, ...extra };
  const store = createRememberedSessionStore(options);
  const session = (id) => ({
    id, username: 'fixture-user', createdAt: 1000, authenticatedAt: 1000,
    expiresAt: Date.now() + ttl, lastSeenAt: Date.now(), csrf: 'never-persist-fixture',
  });
  const reopen = () => createRememberedSessionStore(options);
  return { store, file, session, reopen, advance: minutes => t.mock.timers.tick(minutes * minute) };
}

test('continuously touched sessions checkpoint at the original hourly boundaries', (t) => {
  const writes = [];
  const f = fixture(t, { write: (_file, value) => {
    writes.push(Date.now());
    fs.writeFileSync(_file, JSON.stringify(value));
  } });
  const token = 'fixture-sliding-cookie';
  f.store.remember(token, f.session('first'));
  for (let tick = 1; tick <= 24; tick++) {
    f.advance(10);
    f.store.touch(token, f.session('first'));
  }
  assert.ok(f.reopen().restore(token)?.expiresAt > Date.now());
  assert.deepEqual(writes, [1000, 1000 + 60 * minute, 1000 + 120 * minute, 1000 + 180 * minute, 1000 + 240 * minute]);
  const raw = fs.readFileSync(f.file, 'utf8');
  assert.ok(raw.includes(tokenHash(token)));
  assert.doesNotMatch(raw, /fixture-sliding-cookie|never-persist-fixture|csrf/i);
});

test('close flushes a pending extension and a logout is durable immediately', (t) => {
  const f = fixture(t, { maxEntries: 2 });
  f.store.remember('first', f.session('first'));
  f.advance(1);
  f.store.remember('second', f.session('second'));
  f.advance(1);
  f.store.remember('third', f.session('third'));
  assert.equal(f.reopen().restore('first'), null);
  f.advance(5);
  const touched = f.session('third');
  f.store.touch('third', touched);
  assert.notEqual(f.reopen().restore('third').expiresAt, touched.expiresAt);
  f.store.close();
  assert.equal(f.reopen().restore('third').expiresAt, touched.expiresAt);

  const reopened = f.reopen();
  assert.equal(reopened.forgetId('second'), true);
  assert.equal(f.reopen().restore('second'), null);
  reopened.setExpert('third', Date.now() + minute);
  assert.equal(f.reopen().restore('third').expertUntil, Date.now() + minute);
  f.advance(121);
  assert.equal(f.reopen().restore('third'), null);
});

test('a failed periodic write is retried without spilling tokens or applying backoff per request', (t) => {
  const warnings = [];
  let fail = false;
  const f = fixture(t, { warn: (code) => warnings.push(code), write: (file, value) => {
    if (fail) throw Object.assign(new Error('fixture-private-error'), { code: 'EIO' });
    fs.writeFileSync(file, JSON.stringify(value));
  } });
  f.store.remember('token', f.session('fixture'));
  f.advance(59);
  const touched = f.session('fixture');
  f.store.touch('token', touched);
  fail = true;
  f.advance(1);
  assert.notEqual(f.reopen().restore('token').expiresAt, touched.expiresAt);
  assert.deepEqual(warnings, ['EIO']);
  fail = false;
  f.advance(5);
  assert.equal(f.reopen().restore('token').expiresAt, touched.expiresAt);
  f.store.close();
});
