'use strict';
// 2026-11-11 owner: every deploy restarts Chimera and signed him out, several times a day. A
// "Keep me signed in" choice now survives a restart; an ordinary sign-in still does not.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SettingsStore } = require('../../src/persistence/settings-store');
const { SecretsStore } = require('../../src/security/secrets-store');
const { CommandRegistry } = require('../../src/core/command-registry');
const { createAppServer } = require('../../src/server/app-server');
const { createRememberedSessionStore } = require('../../src/server/remembered-sessions');

const password = ['veilig', 'wachtwoord', '123'].join('-');

async function harness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-remember-'));
  const previousHosts = process.env.CHIMERA_ALLOWED_HOSTS;
  process.env.CHIMERA_ALLOWED_HOSTS = '127.0.0.1';
  const apps = [];
  t.after(async () => {
    for (const app of apps) await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    if (previousHosts === undefined) delete process.env.CHIMERA_ALLOWED_HOSTS; else process.env.CHIMERA_ALLOWED_HOSTS = previousHosts;
  });
  // Each start reads the same data folder, like a restarted container.
  async function start() {
    const settings = new SettingsStore(path.join(root, 'config', 'settings.json'));
    const secrets = new SecretsStore({ filePath: path.join(root, 'secrets', 'secrets.json'), keyFile: path.join(root, 'secrets', 'key') });
    const registry = new CommandRegistry({ platform: 'server' });
    registry.maintenance = { startOperations() {} };
    const create = () => createAppServer({ appRoot: path.resolve(__dirname, '../..'), paths: { root, cache: path.join(root, 'cache') }, settings, secrets, registry,
      logger: { info() {}, warn() {}, error() {}, audit() {} }, ftp: { disconnect: async () => {} }, capabilities: { features: {} }, version: '1.0.9' });
    // fetch refuses a few "bad" ports (6000-6063, 6566, 6665-6669, 6697, 10080); never test on one.
    const blocked = port => (port >= 6000 && port <= 6063) || port === 6566 || (port >= 6665 && port <= 6669) || port === 6697 || port === 10080;
    let app = create(), address = await app.listen(0, '127.0.0.1');
    while (blocked(address.port)) { await app.close(); app = create(); address = await app.listen(0, '127.0.0.1'); }
    apps.push(app);
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { Host: `127.0.0.1:${address.port}`, Origin: base, 'Content-Type': 'application/json' };
    const call = (pathname, { method = 'GET', cookie, body, csrf } = {}) => fetch(`${base}${pathname}`, { method, headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const status = async cookie => (await call('/api/auth/status', { cookie })).json();
    const login = async remember => {
      const response = await call('/api/auth/login', { method: 'POST', body: { username: 'beheerder', password, ...(remember === undefined ? {} : { remember }) } });
      assert.equal(response.status, 200);
      const setCookie = response.headers.get('set-cookie');
      return { cookie: setCookie.split(';')[0], maxAge: Number(/Max-Age=(\d+)/.exec(setCookie)[1]) };
    };
    return { app, call, status, login, stop: () => app.close() };
  }
  const first = await start();
  assert.equal((await first.call('/api/setup', { method: 'POST', body: { username: 'beheerder', password, allowedRoots: [root], safetyConfirmed: true, language: 'nl' } })).status, 201);
  return { root, start, first, file: path.join(root, 'config', 'remembered-sessions.json') };
}

test('a remembered sign-in survives a restart and an ordinary sign-in does not', async t => {
  const h = await harness(t);
  const remembered = await h.first.login(true), ordinary = await h.first.login(false);
  assert.ok(remembered.maxAge >= 29 * 24 * 60 * 60, 'the remembered cookie outlives the browser session');
  assert.ok(ordinary.maxAge <= 12 * 60 * 60);
  const stored = fs.readFileSync(h.file, 'utf8');
  assert.equal(stored.includes(decodeURIComponent(remembered.cookie.split('=')[1])), false, 'the raw cookie token is never written to disk');
  assert.doesNotMatch(stored, /csrf/i);
  await h.first.stop();
  const second = await h.start();
  const restored = await second.status(remembered.cookie);
  assert.equal(restored.authenticated, true); assert.equal(restored.username, 'beheerder');
  assert.match(restored.csrfToken, /^[A-Za-z0-9_-]{20,}$/, 'a restored session gets a fresh CSRF token');
  assert.equal((await second.status(ordinary.cookie)).authenticated, false);
});

test('HTTP shutdown flushes an extension ahead of its next periodic checkpoint', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
  const h = await harness(t);
  const loggedIn = await h.first.login(true);
  const readExpiry = () => JSON.parse(fs.readFileSync(h.file, 'utf8')).sessions[0].expiresAt;
  const originalExpiry = readExpiry();
  t.mock.timers.tick(10 * 60 * 1000);
  assert.equal((await h.first.status(loggedIn.cookie)).authenticated, true);
  assert.equal(readExpiry(), originalExpiry);
  await h.first.stop();
  assert.equal(readExpiry(), originalExpiry + 10 * 60 * 1000);
  const reopened = await h.start();
  assert.equal((await reopened.status(loggedIn.cookie)).authenticated, true);
});

test('signing out, revoking or changing the password forgets a remembered device', async t => {
  const h = await harness(t);
  const a = await h.first.login(true), b = await h.first.login(true), c = await h.first.login('on');
  await h.first.stop();
  let server = await h.start();
  const statusA = await server.status(a.cookie);
  // Sign out: that device is gone after the next restart as well.
  assert.equal((await server.call('/api/auth/logout', { method: 'POST', cookie: a.cookie, csrf: statusA.csrfToken })).status, 200);
  // A remembered device that has not come back since the restart is listed and can be revoked.
  const statusB = await server.status(b.cookie);
  const listed = await (await server.call('/api/auth/sessions', { cookie: b.cookie })).json();
  const other = listed.sessions.find(item => item.remembered && !item.current);
  assert.ok(other, 'the unrestored remembered device is listed');
  assert.equal((await (await server.call('/api/auth/sessions/revoke', { method: 'POST', cookie: b.cookie, csrf: statusB.csrfToken, body: { id: other.id } })).json()).removed, true);
  await server.stop(); server = await h.start();
  assert.equal((await server.status(a.cookie)).authenticated, false, 'signed out');
  assert.equal((await server.status(c.cookie)).authenticated, false, 'revoked');
  const kept = await server.status(b.cookie);
  assert.equal(kept.authenticated, true);
  // A password change keeps only the current device.
  const d = await server.login(true);
  assert.equal((await server.call('/api/auth/password', { method: 'POST', cookie: b.cookie, csrf: kept.csrfToken, body: { currentPassword: password, newPassword: `${password}-nieuw` } })).status, 200);
  await server.stop(); server = await h.start();
  assert.equal((await server.status(d.cookie)).authenticated, false);
  assert.equal((await server.status(b.cookie)).authenticated, true);
});

test('a remembered session expires, and a damaged store signs nobody in', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-remember-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'remembered.json'); let clock = 1_000_000;
  const store = createRememberedSessionStore({ file, now: () => clock });
  store.remember('token-a', { id: 'id-a', username: 'beheerder', createdAt: clock, authenticatedAt: clock, lastSeenAt: clock, expiresAt: clock + 1000, ip: '127.0.0.1', userAgent: 'test' });
  assert.equal(createRememberedSessionStore({ file, now: () => clock }).restore('token-a').id, 'id-a');
  assert.equal(createRememberedSessionStore({ file, now: () => clock }).restore('token-b'), null);
  clock += 1001;
  assert.equal(createRememberedSessionStore({ file, now: () => clock }).restore('token-a'), null);
  fs.writeFileSync(file, '{not json');
  assert.equal(createRememberedSessionStore({ file, now: () => clock }).restore('token-a'), null);
});
