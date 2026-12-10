'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SettingsStore } = require('../../src/persistence/settings-store');
const { SecretsStore } = require('../../src/security/secrets-store');
const { CommandRegistry } = require('../../src/core/command-registry');
const { createAppServer } = require('../../src/server/app-server');

const repository = path.resolve(__dirname, '../..');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-public-security-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const settings = new SettingsStore(path.join(root, 'config', 'settings.json'));
  const secrets = new SecretsStore({ filePath: path.join(root, 'secrets', 'secrets.json'), keyFile: path.join(root, 'secrets', 'key') });
  const registry = new CommandRegistry({ platform: 'server' });
  registry.maintenance = { startOperations() {} };
  const logger = { info() {}, warn() {}, error() {}, audit() {} };
  return { root, settings, secrets, registry, logger };
}

test('non-loopback HTTP binding fails closed without an HTTPS proxy boundary', async t => {
  const f = fixture(t);
  const previous = Object.fromEntries(['CHIMERA_PUBLIC_ORIGIN', 'CHIMERA_TRUST_PROXY', 'CHIMERA_COOKIE_SECURE'].map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value; });
  delete process.env.CHIMERA_PUBLIC_ORIGIN;
  process.env.CHIMERA_TRUST_PROXY = '0';
  process.env.CHIMERA_COOKIE_SECURE = '0';
  const app = createAppServer({ appRoot: repository, paths: { root: f.root, cache: path.join(f.root, 'cache') }, settings: f.settings, secrets: f.secrets, registry: f.registry, logger: f.logger, ftp: { disconnect: async () => {} }, capabilities: { features: {} }, version: 'test' });
  await assert.rejects(app.listen(0, '0.0.0.0'), /Niet-loopback serverbinding vereist/);
});

test('proxied first-run setup requires the root-owned bootstrap token', { concurrency: false }, async t => {
  const f = fixture(t);
  const tokenFile = path.join(f.root, 'bootstrap.token');
  const token = 'bootstrap-' + 'a'.repeat(48);
  fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  const keys = ['CHIMERA_ALLOWED_HOSTS', 'CHIMERA_PUBLIC_ORIGIN', 'CHIMERA_TRUST_PROXY', 'CHIMERA_COOKIE_SECURE', 'CHIMERA_BOOTSTRAP_TOKEN_FILE'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value; });
  process.env.CHIMERA_ALLOWED_HOSTS = 'chimera.test,127.0.0.1';
  process.env.CHIMERA_PUBLIC_ORIGIN = 'https://chimera.test';
  process.env.CHIMERA_TRUST_PROXY = '1';
  process.env.CHIMERA_COOKIE_SECURE = '1';
  process.env.CHIMERA_BOOTSTRAP_TOKEN_FILE = tokenFile;
  const app = createAppServer({ appRoot: repository, paths: { root: f.root, cache: path.join(f.root, 'cache') }, settings: f.settings, secrets: f.secrets, registry: f.registry, logger: f.logger, ftp: { disconnect: async () => {} }, capabilities: { features: {} }, version: 'test' });
  const address = await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { Host: `127.0.0.1:${address.port}`, Origin: base, 'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json' };
  const body = JSON.stringify({ username: 'beheerder', password: ['veilig', 'wachtwoord', '123'].join('-'), allowedRoots: [f.root], safetyConfirmed: true });
  const denied = await fetch(`${base}/api/setup`, { method: 'POST', headers, body });
  assert.equal(denied.status, 403);
  const allowed = await fetch(`${base}/api/setup`, { method: 'POST', headers: { ...headers, 'X-Chimera-Bootstrap-Token': token }, body });
  assert.equal(allowed.status, 201);
});

test('shared Garlic credential is absent and both launch paths fail closed', () => {
  assert.equal(fs.existsSync(path.join(repository, 'build', 'garlic', 'config.ini')), false);
  for (const relative of ['src/ipc/garlic-saves.js', 'src/server/register-functional-modules.js']) {
    const source = fs.readFileSync(path.join(repository, relative), 'utf8');
    assert.match(source, /GARLIC_SECURE_ENROLLMENT_REQUIRED/);
    assert.doesNotMatch(source, /uploadFile\([^\n]*garlic\/config\.ini/);
  }
});

test('desktop settings never return plaintext FTP or webhook secrets', () => {
  const source = fs.readFileSync(path.join(repository, 'main.js'), 'utf8');
  assert.match(source, /safeStorage\.encryptString/);
  assert.match(source, /getSelectedStorageBackend\(\) !== 'basic_text'/);
  assert.match(source, /ftpPass:\s*''/);
  assert.match(source, /discordWebhookUrl:\s*''/);
  assert.match(source, /ftpPassConfigured:hasDesktopSecret\('ftpPassword'\)/);
  assert.match(source, /discordWebhookConfigured:hasDesktopSecret\('discordWebhook'\)/);
  assert.doesNotMatch(source, /store\.get\('ftp\.pass'/);
  assert.doesNotMatch(source, /store\.get\('discord\.webhookUrl'/);
});

async function proxiedAppWithAdmin(t, extraEnv = {}) {
  const f = fixture(t);
  const tokenFile = path.join(f.root, 'bootstrap.token');
  const token = 'bootstrap-' + 'b'.repeat(48);
  fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  const env = { CHIMERA_ALLOWED_HOSTS: 'chimera.test,127.0.0.1', CHIMERA_PUBLIC_ORIGIN: 'https://chimera.test', CHIMERA_TRUST_PROXY: '1', CHIMERA_COOKIE_SECURE: '1', CHIMERA_BOOTSTRAP_TOKEN_FILE: tokenFile, CHIMERA_TRUSTED_PROXIES: undefined, ...extraEnv };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value; });
  for (const [key, value] of Object.entries(env)) value === undefined ? delete process.env[key] : process.env[key] = value;
  const app = createAppServer({ appRoot: repository, paths: { root: f.root, cache: path.join(f.root, 'cache') }, settings: f.settings, secrets: f.secrets, registry: f.registry, logger: f.logger, ftp: { disconnect: async () => {} }, capabilities: { features: {} }, version: 'test' });
  const address = await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { Host: `127.0.0.1:${address.port}`, Origin: base, 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json' };
  const password = ['veilig', 'wachtwoord', '456'].join('-');
  const setup = await fetch(`${base}/api/setup`, { method: 'POST', headers: { ...headers, 'X-Forwarded-For': '203.0.113.9', 'X-Chimera-Bootstrap-Token': token }, body: JSON.stringify({ username: 'beheerder', password, allowedRoots: [f.root], safetyConfirmed: true }) });
  assert.equal(setup.status, 201);
  const login = (forwardedFor, guess = 'wrong-password-guess') => fetch(`${base}/api/auth/login`, { method: 'POST', headers: { ...headers, 'X-Forwarded-For': forwardedFor }, body: JSON.stringify({ username: 'beheerder', password: guess }) });
  return { login, password, base, headers, cache: path.join(f.root, 'cache') };
}

test('login throttling cannot be reset by rotating client-supplied forwarding hops', { concurrency: false }, async t => {
  const { login } = await proxiedAppWithAdmin(t);
  // The proxy appends the address it saw as the last hop; earlier hops are client-controlled.
  const statuses = [];
  for (let attempt = 0; attempt < 6; attempt++) statuses.push((await login(`198.51.100.${attempt}, 192.0.2.50`)).status);
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429]);
});

test('per-account login backoff holds even when every request comes from a new address', { concurrency: false }, async t => {
  const { login } = await proxiedAppWithAdmin(t);
  const statuses = [];
  for (let attempt = 0; attempt < 12; attempt++) statuses.push((await login(`192.0.2.${attempt + 1}`)).status);
  assert.equal(statuses.filter(status => status === 401).length, 10);
  assert.deepEqual(statuses.slice(-2), [429, 429]);
});

test('forwarding headers from peers outside CHIMERA_TRUSTED_PROXIES cannot spread the limiter key', { concurrency: false }, async t => {
  const { login } = await proxiedAppWithAdmin(t, { CHIMERA_TRUSTED_PROXIES: '127.0.0.1' });
  // Trusted peer: the appended hop is the key, so five different clients each get their own budget.
  for (let attempt = 0; attempt < 5; attempt++) assert.equal((await login('192.0.2.' + (attempt + 10))).status, 401);
});

test('unauthenticated readiness reports status and counts without storage paths or identities', { concurrency: false }, async t => {
  const f = fixture(t);
  const app = createAppServer({ appRoot: repository, paths: { root: f.root, cache: path.join(f.root, 'cache') }, settings: f.settings, secrets: f.secrets, registry: f.registry, logger: f.logger, ftp: { disconnect: async () => {} }, capabilities: { features: {} }, version: 'test' });
  const address = await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const response = await fetch(`http://127.0.0.1:${address.port}/health/ready`, { headers: { Host: `127.0.0.1:${address.port}` } });
  const body = await response.json();
  assert.equal(body.status, 'setup-required');
  assert.equal(typeof body.readiness.ready, 'boolean');
  assert.equal(typeof body.readiness.counts.total, 'number');
  assert.equal(body.readiness.roots, undefined);
  assert.equal(typeof body.stuckMs, 'number', 'how long the server was stuck recently, without any detail about storage');
  assert.doesNotMatch(JSON.stringify(body), new RegExp(f.root.replace(/[\^$.*+?()[\]{}|]/g, '\$&').replace(/\\/g, '\\\\')));
});

test('cached console files are served as inert downloads, never as same-origin pages or scripts', { concurrency: false }, async t => {
  const { login, password, base, headers, cache } = await proxiedAppWithAdmin(t);
  const signedIn = await login('192.0.2.77', password);
  assert.equal(signedIn.status, 200);
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  fs.mkdirSync(path.join(cache, 'downloads'), { recursive: true });
  fs.writeFileSync(path.join(cache, 'downloads', 'evil.html'), '<script>alert(1)</script>');
  fs.writeFileSync(path.join(cache, 'downloads', 'evil.js'), 'alert(1)');
  fs.writeFileSync(path.join(cache, 'clip.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const get = name => fetch(`${base}/pork-cache/${name}`, { headers: { ...headers, Cookie: cookie } });
  for (const name of ['downloads/evil.html', 'downloads/evil.js']) {
    const response = await get(name);
    assert.equal(response.status, 200, name);
    assert.equal(response.headers.get('content-type'), 'application/octet-stream', name);
    assert.match(response.headers.get('content-disposition'), /^attachment/, name);
    assert.match(response.headers.get('content-security-policy'), /sandbox/, name);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', name);
    assert.match(response.headers.get('cache-control'), /private/, name);
  }
  const image = await get('clip.png');
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('content-disposition'), null);
  assert.match(image.headers.get('content-security-policy'), /sandbox/);
});

test('a failed first-run setup attempt does not lock setup until restart', { concurrency: false }, async t => {
  const f = fixture(t);
  const app = createAppServer({ appRoot: repository, paths: { root: f.root, cache: path.join(f.root, 'cache') }, settings: f.settings, secrets: f.secrets, registry: f.registry, logger: f.logger, ftp: { disconnect: async () => {} }, capabilities: { features: {} }, version: 'test' });
  const address = await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${address.port}`;
  const post = body => fetch(`${base}/api/setup`, { method: 'POST', headers: { Host: `127.0.0.1:${address.port}`, Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ username: 'x', password: 'irrelevant' })).status, 400);
  const second = await post({ username: 'x', password: 'irrelevant' });
  assert.notEqual(second.status, 409, 'setup is not reported as already running');
});

test('websockets close when their session is logged out', { concurrency: false }, async t => {
  const WebSocket = require('ws');
  const { login, password, base, headers } = await proxiedAppWithAdmin(t);
  const signedIn = await login('192.0.2.88', password);
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  const { csrfToken } = await signedIn.json();
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Host: headers.Host, Origin: base, Cookie: cookie } });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const closed = new Promise(resolve => ws.once('close', code => resolve(code)));
  const logout = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { ...headers, Cookie: cookie, 'X-CSRF-Token': csrfToken } });
  assert.ok(logout.status < 400, `logout ${logout.status}`);
  const code = await Promise.race([closed, new Promise(resolve => setTimeout(() => resolve('still-open'), 2000))]);
  assert.equal(code, 4401);
});

test('a configured server reports unavailable readiness when required storage cannot be written', async t => {
  const f = fixture(t);
  f.settings.set('admin.passwordHash', 'synthetic-configured-marker');
  f.settings.set('allowedRoots', [f.root]);
  const database = path.join(f.root, 'database');
  fs.mkdirSync(database);
  const app = createAppServer({ appRoot: repository, paths: { root: f.root, database, cache: path.join(f.root, 'cache') }, settings: f.settings, secrets: f.secrets, registry: f.registry, logger: f.logger, ftp: {}, capabilities: { features: {} }, version: 'test' });
  const { port } = await app.listen(0, '127.0.0.1');
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + port;
  assert.equal((await fetch(base + '/health/ready')).status, 200);
  const access = fs.accessSync;
  let denied = f.root;
  t.mock.method(fs, 'accessSync', function (filename, mode) {
    if (filename === denied && (mode & fs.constants.W_OK)) throw Object.assign(new Error('Denied'), { code: 'EACCES' });
    return access.call(this, filename, mode);
  });
  const unavailable = await fetch(base + '/health/ready');
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).dataWritable, false);
  assert.equal((await fetch(base + '/health/live')).status, 200);
  denied = database;
  const databaseUnavailable = await fetch(base + '/health/ready');
  assert.equal(databaseUnavailable.status, 503);
  assert.equal((await databaseUnavailable.json()).database, false);
});
