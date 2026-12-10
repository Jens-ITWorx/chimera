'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCompanionPairingService, CODE_TTL_MS } = require('../../src/services/companion-pairing-service');

function fixture(statusProvider) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ch1958-'));
  let clock = 1_000_000;
  const service = createCompanionPairingService({ stateRoot: root, now: () => clock, statusProvider: statusProvider || (() => ({ console: { connected: true } })) });
  return { service, root, advance: ms => { clock += ms; }, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const call = (service, method, route, extra = {}) => service.handleRequest({ method, pathname: service.prefix + route, ...extra });

test('a code on the TV, typed by the owner, gives the app one token that opens the status', async t => {
  const f = fixture(); t.after(f.cleanup);
  const started = await call(f.service, 'POST', '/pair/start', { body: { deviceName: 'Living room PS5' } });
  assert.match(started.code, /^\d{6}$/);
  assert.deepEqual(await call(f.service, 'POST', '/pair/poll', { body: { pairingId: started.pairingId, pollSecret: started.pollSecret } }), { state: 'waiting', expiresAt: started.expiresAt });
  const device = f.service.approve({ code: started.code });
  assert.equal(device.name, 'Living room PS5');
  const approved = await call(f.service, 'POST', '/pair/poll', { body: { pairingId: started.pairingId, pollSecret: started.pollSecret } });
  assert.equal(approved.state, 'approved');
  const status = await call(f.service, 'GET', '/status', { headers: { authorization: 'Bearer ' + approved.token } });
  assert.equal(status.console.connected, true);
  assert.equal(status.device.name, 'Living room PS5');
  await assert.rejects(call(f.service, 'POST', '/pair/poll', { body: { pairingId: started.pairingId, pollSecret: started.pollSecret } }), error => error.statusCode === 404, 'the token is handed out once');
});

test('the token is never stored, and a revoked app is locked out at once', async t => {
  const f = fixture(); t.after(f.cleanup);
  const started = f.service.start({});
  f.service.approve({ code: started.code });
  const { token } = f.service.poll({ pairingId: started.pairingId, pollSecret: started.pollSecret });
  const stored = fs.readFileSync(path.join(f.root, 'companion-devices.json'), 'utf8');
  assert.equal(stored.includes(token), false);
  const [device] = f.service.list().devices;
  f.service.revoke({ id: device.id });
  await assert.rejects(call(f.service, 'GET', '/status', { headers: { authorization: 'Bearer ' + token } }), error => error.statusCode === 401);
  assert.deepEqual(f.service.list().devices, []);
});

test('nothing works without the owner: wrong codes, wrong secrets, missing or false tokens', async t => {
  const f = fixture(); t.after(f.cleanup);
  const started = f.service.start({});
  const wrong = started.code === '000000' ? '000001' : '000000';
  assert.throws(() => f.service.approve({ code: wrong }), error => error.code === 'COMPANION_CODE_UNKNOWN');
  assert.throws(() => f.service.approve({ code: 'abc' }), error => error.code === 'COMPANION_CODE_UNKNOWN');
  assert.throws(() => f.service.poll({ pairingId: started.pairingId, pollSecret: 'guess' }), error => error.statusCode === 404);
  await assert.rejects(call(f.service, 'GET', '/status', {}), error => error.statusCode === 401);
  await assert.rejects(call(f.service, 'GET', '/status', { headers: { authorization: 'Bearer ' + 'x'.repeat(43) } }), error => error.statusCode === 401);
  await assert.rejects(call(f.service, 'POST', '/status', {}), error => error.statusCode === 404, 'only the three routes exist');
  await assert.rejects(call(f.service, 'GET', '/devices', {}), error => error.statusCode === 404);
});

test('codes expire after five minutes and only a few can be open at once', async t => {
  const f = fixture(); t.after(f.cleanup);
  const first = f.service.start({});
  f.service.start({}); f.service.start({});
  assert.throws(() => f.service.start({}), error => error.statusCode === 429);
  f.advance(CODE_TTL_MS + 1);
  assert.throws(() => f.service.approve({ code: first.code }), error => error.code === 'COMPANION_CODE_UNKNOWN');
  assert.doesNotThrow(() => f.service.start({}));
});

test('the owner sees open requests without their codes or secrets', t => {
  const f = fixture(); t.after(f.cleanup);
  const started = f.service.start({ deviceName: 'PS5\nwith\u0000control' });
  const listed = JSON.stringify(f.service.list());
  assert.equal(listed.includes(started.code), false);
  assert.equal(listed.includes(started.pollSecret), false);
  assert.match(listed, /PS5withcontrol/);
});

test('the HTTP layer exposes only the companion prefix and the owner commands stay signed-in only', () => {
  const server = fs.readFileSync('src/server/app-server.js', 'utf8');
  assert.match(server, /pathname\.startsWith\(`\$\{registry\.companion\.prefix\}\/`\)/);
  assert.match(server, /companionLimiter\.consume/);
  const registry = fs.readFileSync('src/server/create-registry.js', 'utf8');
  assert.match(registry, /name: 'companion:list', classification: 'read-only'/);
  assert.match(registry, /name: 'companion:approve', classification: 'sensitive'/);
  assert.match(registry, /name: 'companion:revoke', classification: 'sensitive'/);
});

test('the security page pairs and removes PS5 apps through signed-in commands', () => {
  const ui = fs.readFileSync('src/renderer/operations.js', 'utf8');
  assert.match(ui, /nativeCmd\('companion:approve'/);
  assert.match(ui, /nativeCmd\('companion:revoke'/);
  const en = JSON.parse(fs.readFileSync('build/lang/en.json', 'utf8')).strings;
  const nl = JSON.parse(fs.readFileSync('build/lang/nl.json', 'utf8')).strings;
  for (const key of ['title', 'hint', 'code', 'pair', 'remove', 'paired']) { assert.ok(en['operations.companion.' + key], key); assert.ok(nl['operations.companion.' + key], key); }
});

test('on the LAN only the console\'s own address gets the status, without a code', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ch1958-lan-'));
  try {
    let address = '192.0.2.10';
    const service = createCompanionPairingService({ stateRoot: root, consoleAddress: () => address, statusProvider: () => ({ console: { connected: true } }) });
    assert.equal(service.fromConsole('192.0.2.10'), true);
    assert.equal(service.fromConsole('::ffff:192.0.2.10'), true);
    assert.equal(service.fromConsole('192.0.2.11'), false);
    assert.equal(service.fromConsole(''), false);
    address = 'ps5.example.test';
    assert.equal(service.fromConsole('ps5.example.test'), false, 'a host name is never compared as an address');
    address = '';
    assert.equal(service.fromConsole('192.0.2.10'), false, 'no console set up means no LAN access');
    assert.equal((await service.consoleStatus()).console.connected, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the LAN route is direct only, read-only and placed before the host check', () => {
  const server = fs.readFileSync('src/server/app-server.js', 'utf8');
  const at = server.indexOf("/lan-status`");
  assert.ok(at > 0 && at < server.indexOf("if (!hostAllowed(req)) return json(res, 421"));
  const block = server.slice(at - 200, at + 400);
  assert.match(block, /req\.method === 'GET'/);
  assert.match(block, /!req\.headers\['x-forwarded-for'\]/);
  assert.match(block, /fromConsole\(req\.socket\.remoteAddress\)/);
  assert.doesNotMatch(block, /requestIp\(req\)/, 'never the forwarded address');
});

test('install actions need the paired token and a direct connection from the console address', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ch1958-actions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const seen = [];
  const actions = { library: async (device, ip, query) => { seen.push(['library', ip, query]); return { items: [] }; }, plan: async (device, ip, body) => { seen.push(['plan', ip, body]); return { planId: 'p' }; }, confirm: async () => ({ accepted: true }) };
  const service = createCompanionPairingService({ stateRoot: root, consoleAddress: () => '10.1.2.3', actions });
  const started = service.start({});
  service.approve({ code: started.code });
  const { token } = service.poll({ pairingId: started.pairingId, pollSecret: started.pollSecret });
  const auth = { authorization: 'Bearer ' + token };
  await assert.rejects(call(service, 'GET', '/library', { remoteAddress: '10.1.2.3', direct: true }), { code: 'COMPANION_UNAUTHORIZED' });
  await assert.rejects(call(service, 'GET', '/library', { headers: auth, remoteAddress: '10.1.2.9', direct: true }), { code: 'COMPANION_NOT_CONSOLE' });
  await assert.rejects(call(service, 'POST', '/installs/plan', { headers: auth, remoteAddress: '10.1.2.3', direct: false }), { code: 'COMPANION_NOT_CONSOLE' }, 'never through a proxy');
  await assert.rejects(call(service, 'POST', '/library', { headers: auth, remoteAddress: '10.1.2.3', direct: true }), error => error.statusCode === 404, 'fixed method per route');
  await call(service, 'GET', '/library', { headers: auth, remoteAddress: '::ffff:10.1.2.3', direct: true, query: { offset: '20' } });
  await call(service, 'POST', '/installs/plan', { headers: auth, remoteAddress: '10.1.2.3', direct: true, body: { titleId: 'PPSA00001' } });
  assert.deepEqual(seen, [['library', '10.1.2.3', { offset: '20', lang: 'en' }], ['plan', '10.1.2.3', { titleId: 'PPSA00001', lang: 'en' }]]);
  // The homebrew app routes sit behind the same token and console-address checks.
  Object.assign(actions, { apps: async (device, ip) => { seen.push(['apps', ip]); return { items: [] }; }, planApp: async (device, ip, body) => { seen.push(['planApp', ip, body]); return { planId: 'a' }; } });
  await assert.rejects(call(service, 'GET', '/apps', { remoteAddress: '10.1.2.3', direct: true }), { code: 'COMPANION_UNAUTHORIZED' });
  await assert.rejects(call(service, 'POST', '/apps/plan', { headers: auth, remoteAddress: '10.1.2.9', direct: true }), { code: 'COMPANION_NOT_CONSOLE' });
  await assert.rejects(call(service, 'GET', '/apps', { headers: auth, remoteAddress: '10.1.2.3', direct: false }), { code: 'COMPANION_NOT_CONSOLE' });
  await call(service, 'GET', '/apps', { headers: auth, remoteAddress: '10.1.2.3', direct: true });
  await call(service, 'POST', '/apps/plan', { headers: auth, remoteAddress: '10.1.2.3', direct: true, body: { appId: 'ps5-retroarch' } });
  assert.deepEqual(seen.slice(2), [['apps', '10.1.2.3'], ['planApp', '10.1.2.3', { appId: 'ps5-retroarch', lang: 'en' }]]);
  actions.confirmationStatus = async (device, ip, query) => { seen.push(['receipt', ip, query]); return { accepted: false }; };
  await assert.rejects(call(service, 'GET', '/plans/status', { remoteAddress: '10.1.2.3', direct: true }), { code: 'COMPANION_UNAUTHORIZED' });
  await assert.rejects(call(service, 'GET', '/plans/status', { headers: auth, remoteAddress: '10.1.2.3', direct: false }), { code: 'COMPANION_NOT_CONSOLE' });
  await assert.rejects(call(service, 'POST', '/plans/status', { headers: auth, remoteAddress: '10.1.2.3', direct: true }), { statusCode: 404 });
  await call(service, 'GET', '/plans/status', { headers: auth, remoteAddress: '10.1.2.3', direct: true, query: { planId: '0102030405060708' } });
  assert.deepEqual(seen.at(-1), ['receipt', '10.1.2.3', { planId: '0102030405060708', lang: 'en' }]);
});

test('a request from another known PS5 is told to switch consoles, and still nothing runs there', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ch1958-other-console-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let ran = false;
  const actions = { library: async () => { ran = true; return { items: [] }; }, plan: async () => ({}), confirm: async () => ({}) };
  const service = createCompanionPairingService({ stateRoot: root, consoleAddress: () => '10.1.2.3', otherConsoleAddresses: () => ['10.1.2.4'], actions });
  const started = service.start({});
  service.approve({ code: started.code });
  const { token } = service.poll({ pairingId: started.pairingId, pollSecret: started.pollSecret });
  const auth = { authorization: 'Bearer ' + token };
  await assert.rejects(call(service, 'GET', '/library', { headers: auth, remoteAddress: '10.1.2.4', direct: true }), { code: 'COMPANION_OTHER_CONSOLE' });
  await assert.rejects(call(service, 'GET', '/library', { headers: auth, remoteAddress: '10.1.2.4', direct: false }), { code: 'COMPANION_NOT_CONSOLE' }, 'never through a proxy');
  await assert.rejects(call(service, 'GET', '/library', { headers: auth, remoteAddress: '10.1.2.9', direct: true }), { code: 'COMPANION_NOT_CONSOLE' });
  assert.equal(ran, false);
});

test('every companion answer carries the protocol version the PS5 app checks', () => {
  const server = fs.readFileSync('src/server/app-server.js', 'utf8');
  const app = fs.readFileSync('companion/ps5/src/companion_core.hpp', 'utf8');
  const serverVersion = Number(server.match(/const COMPANION_PROTOCOL = (\d+);/)[1]);
  const appVersion = Number(app.match(/constexpr int protocol_version = (\d+);/)[1]);
  assert.equal(serverVersion, appVersion, 'raise both together');
  assert.equal(server.split('protocol: COMPANION_PROTOCOL').length - 1, 2, 'status and actions');
});
