'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const { CommandRegistry } = require('../../src/core/command-registry');
const { SettingsStore } = require('../../src/persistence/settings-store');
const { SecretsStore } = require('../../src/security/secrets-store');
const { createAppServer, parseCookies } = require('../../src/server/app-server');

test('cookie parsing isolates decoding failures and preserves valid values', () => {
  const invalid = encodeURIComponent('€').slice(0, -1);
  const value = encodeURIComponent('token+é=');
  assert.equal(parseCookies(`preference=${invalid}; chimera_session=${value}`).chimera_session, 'token+é=');
  assert.equal(parseCookies(`chimera_session=${invalid}; porkfolio_session=${value}`).porkfolio_session, undefined);
});

test('upgrade-handler failures close only the affected connection', { timeout: 15_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-websocket-boundary-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const settings = new SettingsStore(path.join(root, 'settings.json'));
  const secrets = new SecretsStore({ filePath: path.join(root, 'secrets.json'), keyFile: path.join(root, 'key') });
  const registry = new CommandRegistry({ platform: 'server' });
  const job = Promise.withResolvers();
  const started = Promise.withResolvers();
  registry.register({
    name: 'test:waiting', classification: 'read-only',
    handler: () => { started.resolve(); return job.promise; },
  });
  const warnings = [];
  const app = createAppServer({
    appRoot: path.resolve(__dirname, '../..'), paths: { root, cache: path.join(root, 'cache') },
    settings, secrets, registry, logger: { info() {}, error() {}, audit() {}, warn: (...args) => warnings.push(args) },
    ftp: { disconnect: async () => {} }, capabilities: { features: {} }, version: 'test',
  });
  const address = await app.listen(0, '127.0.0.1');
  const host = `127.0.0.1:${address.port}`;
  const base = `http://${host}`;
  const headers = { Origin: base, 'Content-Type': 'application/json' };
  let ws;
  try {
    const setup = await fetch(`${base}/api/setup`, {
      method: 'POST', headers,
      body: JSON.stringify({ username: 'fixture', password: 'isolated-fixture-123', allowedRoots: [root], safetyConfirmed: true }),
    });
    assert.equal(setup.status, 201);
    const cookie = setup.headers.get('set-cookie').split(';')[0];
    await setup.arrayBuffer();
    headers.Cookie = cookie;
    const pendingJob = fetch(`${base}/api/commands/test%3Awaiting`, {
      method: 'POST', headers, body: JSON.stringify({ args: [] }),
    }).then((response) => response.json());
    await started.promise;

    const upgrade = t.mock.method(WebSocket.WebSocketServer.prototype, 'handleUpgrade', () => {
      throw new Error('private-fixture-failure');
    });
    const upgradeHeaders = { host, origin: base, cookie };
    try {
      for (const [url, requestHeaders] of [
        ['/ws', upgradeHeaders], ['/ws', upgradeHeaders],
        ['/other', upgradeHeaders], ['/ws', { ...upgradeHeaders, origin: 'http://other.invalid' }],
        ['/ws', { ...upgradeHeaders, host: 'other.invalid', origin: 'http://other.invalid' }],
      ]) {
        const destroy = t.mock.fn();
        assert.doesNotThrow(() => app.server.emit('upgrade', { url, headers: requestHeaders }, { destroy }, Buffer.alloc(0)));
        assert.equal(destroy.mock.callCount(), 1);
      }
      assert.equal(upgrade.mock.callCount(), 2);
    } finally {
      upgrade.mock.restore();
    }
    assert.equal(warnings.filter(([message]) => message === 'websocket_upgrade_failed').length, 2);
    assert.doesNotMatch(JSON.stringify(warnings), /private-fixture-failure|chimera_session/);
    const health = await fetch(`${base}/health/live`);
    assert.equal(health.status, 200);
    await health.arrayBuffer();
    const auth = await fetch(`${base}/api/auth/status`, { headers }).then((response) => response.json());
    assert.equal(auth.authenticated, true);
    const separator = cookie.indexOf('=');
    const encodedCookie = cookie.slice(0, separator + 1)
      + '%' + cookie.charCodeAt(separator + 1).toString(16) + cookie.slice(separator + 2);
    ws = new WebSocket(`ws://${host}/ws`, { origin: base, headers: { Cookie: encodedCookie } });
    await once(ws, 'open');
    const pong = once(ws, 'pong');
    ws.ping('fixture');
    assert.equal((await pong)[0].toString(), 'fixture');
    const message = once(ws, 'message');
    app.broadcast('test:boundary', 'still connected');
    assert.deepEqual(JSON.parse((await message)[0]), { channel: 'test:boundary', args: ['still connected'] });
    const disconnected = once(ws, 'close');
    ws.close();
    await disconnected;
    for (let attempt = 0; registry.transportMetrics().wsActive && attempt < 50; attempt++) await delay(10);
    assert.equal(registry.transportMetrics().wsActive, 0);
    job.resolve('completed');
    assert.equal((await pendingJob).result, 'completed');
  } finally {
    job.resolve('completed');
    ws?.terminate();
    await app.close();
  }
});
