'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { SettingsStore } = require('../../src/persistence/settings-store');
const { SecretsStore } = require('../../src/security/secrets-store');
const { CommandRegistry } = require('../../src/core/command-registry');
const { createAppServer } = require('../../src/server/app-server');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-http-files-'));
  const cache = path.join(root, 'cache');
  fs.mkdirSync(cache);
  const data = Buffer.from(Array.from({ length: 10000 }, (_, index) => index % 251));
  fs.writeFileSync(path.join(cache, 'fixture.bin'), data);
  fs.writeFileSync(path.join(cache, 'empty.bin'), '');
  fs.writeFileSync(path.join(cache, 'abort.bin'), Buffer.alloc(2 * 1024 * 1024, 17));
  const app = createAppServer({
    appRoot: path.resolve(__dirname, '../..'), paths: { root, cache },
    settings: new SettingsStore(path.join(root, 'settings.json')),
    secrets: new SecretsStore({ filePath: path.join(root, 'secrets.json'), keyFile: path.join(root, 'key') }),
    registry: new CommandRegistry({ platform: 'server' }), logger: { info() {}, warn() {}, error() {}, audit() {} },
    ftp: { disconnect: async () => {} }, capabilities: { features: {} }, version: 'test',
  });
  t.after(async () => {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const signup = await fetch(base + '/api/setup', {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'fixture', password: 'local-http-fixture-123', allowedRoots: [root], safetyConfirmed: true }),
  });
  assert.equal(signup.status, 201);
  const cookie = signup.headers.get('set-cookie').split(';')[0];
  await signup.arrayBuffer();
  const request = (filename, { method = 'GET', headers } = {}) => fetch(base + filename, {
    method, headers: { Cookie: cookie, 'Accept-Encoding': 'identity', ...headers }, signal: AbortSignal.timeout(5_000),
  });
  return { data, base, cookie, request };
}

test('single ranges return exactly the requested representation with consistent headers', async (t) => {
  const f = await fixture(t);
  for (const [range, start, end] of [['bytes=100-199', 100, 199], ['bytes=9500-', 9500, 9999],
    ['bytes=-500', 9500, 9999], ['bytes=-12000', 0, 9999], ['bytes=9998-12000', 9998, 9999]]) {
    const response = await f.request('/pork-cache/fixture.bin', { headers: { Range: range } });
    assert.equal(response.status, 206, range);
    assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/10000`);
    assert.equal(response.headers.get('content-length'), String(end - start + 1));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), f.data.subarray(start, end + 1));
  }
  const head = await f.request('/pork-cache/fixture.bin', { method: 'HEAD', headers: { Range: 'bytes=-500' } });
  assert.equal(head.status, 206);
  assert.equal(head.headers.get('content-length'), '500');
  assert.equal((await head.arrayBuffer()).byteLength, 0);
});

test('empty, malformed and unsupported byte ranges fail consistently', async (t) => {
  const f = await fixture(t);
  for (const range of ['bytes=-0', 'bytes=-', 'bytes=10000-', 'bytes=4-3', 'bytes=0-1,4-5', 'bytes=-9007199254740992']) {
    const response = await f.request('/pork-cache/fixture.bin', { headers: { Range: range } });
    assert.equal(response.status, 416, range);
    assert.equal(response.headers.get('content-range'), 'bytes */10000');
    assert.equal((await response.arrayBuffer()).byteLength, 0);
  }
  const empty = await f.request('/pork-cache/empty.bin');
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('content-length'), '0');
  assert.equal((await empty.arrayBuffer()).byteLength, 0);
  const impossible = await f.request('/pork-cache/empty.bin', { headers: { Range: 'bytes=0-0' } });
  assert.equal(impossible.status, 416);
  assert.equal(impossible.headers.get('content-range'), 'bytes */0');
});

test('missing HTML closes with 404 and a disconnected download leaves the server available', async (t) => {
  const f = await fixture(t);
  const missing = await f.request('/absent-fixture.html');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).ok, false);
  const missingHead = await f.request('/absent-fixture.html', { method: 'HEAD' });
  assert.equal(missingHead.status, 404);
  assert.equal((await missingHead.arrayBuffer()).byteLength, 0);
  const home = await f.request('/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<title>.*Chimera/i);
  await new Promise((resolve, reject) => {
    const request = http.get(f.base + '/pork-cache/abort.bin', { headers: { Cookie: f.cookie } }, (response) => {
      response.once('data', () => { request.destroy(); resolve(); });
      response.once('error', reject);
    });
    request.once('error', reject);
  });
  const file = await f.request('/pork-cache/fixture.bin');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), f.data);
  const cached = await f.request('/pork-cache/fixture.bin', { headers: { 'If-None-Match': file.headers.get('etag') } });
  assert.equal(cached.status, 304);
  assert.equal((await cached.arrayBuffer()).byteLength, 0);
  const guest = await fetch(f.base + '/pork-cache/fixture.bin', { redirect: 'manual' });
  assert.notEqual(guest.status, 200);
  await guest.arrayBuffer();
});
