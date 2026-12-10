'use strict';
// CH-1928: the server finds the PS5 by itself. Loopback simulators only, and nothing is written.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const ftp = require('../../src/ftp');
const { consolePorts, createConsoleConnectionService } = require('../../src/services/console-connection-service');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (condition, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (await condition()) return true; await sleep(10); }
  return false;
};
const logger = { info() {}, warn() {}, error() {} };

// Answers login only and records every command, so a test can prove nothing else was sent.
function ftpLoginSimulator() {
  const commands = [];
  const sockets = new Set();
  let server = null;
  const start = port => new Promise(resolve => {
    server = net.createServer(socket => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('data', chunk => {
        for (const line of chunk.toString('latin1').split('\r\n').filter(Boolean)) {
          const command = line.split(' ')[0].toUpperCase();
          commands.push(command);
          const replies = { USER: '331 ok', PASS: '230 ok', TYPE: '200 ok', OPTS: '200 ok', PWD: '257 "/"', QUIT: '221 bye' };
          socket.write(`${replies[command] || '502 not implemented'}\r\n`);
        }
      });
      socket.write('220 simulator\r\n');
    });
    server.listen(port, '127.0.0.1', () => resolve(server.address().port));
  });
  return {
    commands, start,
    stop: () => new Promise(resolve => { for (const socket of sockets) socket.destroy(); sockets.clear(); if (!server) return resolve(); server.close(() => resolve()); server = null; return undefined; }),
  };
}
const freePort = () => new Promise(resolve => { const probe = net.createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });

function service(t, port, overrides = {}) {
  const events = [];
  const connection = createConsoleConnectionService({
    ftp, logger, broadcast: (channel, payload) => events.push({ channel, ...payload }),
    getTarget: () => ({ enabled: true, host: '127.0.0.1', ports: [port], user: 'u', password: 'p' }),
    healthyIntervalMs: 40, minRetryMs: 20, maxRetryMs: 60, probeTimeoutMs: 200, ...overrides,
  });
  t.after(async () => { connection.stop(); await ftp.disconnect().catch(() => {}); });
  return { connection, events };
}

test('a PS5 that starts after the server is connected to without an open page, and nothing is written', async t => {
  const sim = ftpLoginSimulator();
  const port = await freePort();
  t.after(() => sim.stop());
  const { connection, events } = service(t, port);
  connection.start();
  await until(() => connection.status().state === 'offline');
  assert.equal(ftp.isConnected(), false);
  await sim.start(port);
  assert.equal(await until(() => ftp.isConnected()), true);
  assert.equal(connection.status().state, 'online');
  assert.ok(events.some(event => event.channel === 'ftp:connection' && event.connected === true));
  const forbidden = ['STOR', 'APPE', 'DELE', 'RMD', 'MKD', 'RNFR', 'RNTO', 'SITE'];
  assert.deepEqual(sim.commands.filter(command => forbidden.includes(command)), []);
});

test('a sleeping console shows as offline quickly and is reconnected when it wakes', async t => {
  const sim = ftpLoginSimulator();
  const port = await sim.start(0);
  t.after(() => sim.stop());
  const { connection } = service(t, port);
  connection.start();
  assert.equal(await until(() => ftp.isConnected()), true);
  await sim.stop();
  const started = Date.now();
  assert.equal(await until(() => connection.status().state === 'offline'), true);
  assert.ok(Date.now() - started < 1000, 'offline within two failed checks');
  assert.equal(ftp.isConnected(), false);
  await sim.start(port);
  assert.equal(await until(() => connection.status().state === 'online'), true);
  assert.equal(ftp.isConnected(), true);
});

test('offline reads fail at once instead of stalling one by one', async t => {
  const sim = ftpLoginSimulator();
  const port = await sim.start(0);
  t.after(async () => { await ftp.disconnect().catch(() => {}); await sim.stop(); });
  await ftp.connect({ host: '127.0.0.1', port, user: 'u', password: 'p' });
  ftp.setOffline(true);
  assert.equal(ftp.isConnected(), false);
  assert.equal(ftp.hasCredentials(), true);
  const started = Date.now();
  const results = await Promise.allSettled([1, 2, 3, 4, 5].map(() => ftp.listDir('/data')));
  assert.ok(Date.now() - started < 200);
  assert.ok(results.every(result => result.status === 'rejected' && result.reason.code === 'CONSOLE_OFFLINE'));
  await ftp.connect({ host: '127.0.0.1', port, user: 'u', password: 'p' });
  assert.equal(ftp.isConnected(), true, 'a new connection clears the breaker');
});

function fakeFtp(overrides = {}) {
  const calls = [];
  let live = false;
  return {
    calls,
    isConnected: () => live,
    connectionIdentity: () => null,
    probePort: async () => true,
    setOffline: () => {},
    connect: async target => { calls.push(target); live = true; },
    ...overrides,
  };
}

test('only the configured address is ever used, and a gated action is never interrupted', async () => {
  const fake = fakeFtp();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let queue = gate;
  const connection = createConsoleConnectionService({
    ftp: fake, logger, minRetryMs: 5,
    serialize: action => { queue = queue.then(action); return queue; },
    getTarget: () => ({ enabled: true, host: '192.0.2.10', ports: [2121], user: '', password: '' }),
  });
  const pending = connection.tick();
  await sleep(20);
  assert.deepEqual(fake.calls, [], 'waits for the gated action');
  release();
  await pending;
  connection.stop();
  assert.deepEqual(fake.calls.map(call => call.host), ['192.0.2.10']);
});

test('a live connection is left alone when the configured address changes; the user decides', async () => {
  const fake = fakeFtp({ isConnected: () => true, connectionIdentity: () => ({ host: '192.0.2.10', port: 2121 }) });
  const connection = createConsoleConnectionService({
    ftp: fake, logger,
    getTarget: () => ({ enabled: true, host: '192.0.2.99', ports: [2121], user: '', password: '' }),
  });
  await connection.tick();
  connection.stop();
  assert.deepEqual(fake.calls, []);
  assert.equal(connection.status().host, '192.0.2.10');
});

test('an explicit disconnect stays a disconnect, and the auto-connect setting is respected', async () => {
  const fake = fakeFtp();
  const connection = createConsoleConnectionService({ ftp: fake, logger, getTarget: () => ({ enabled: true, host: '192.0.2.10', ports: [21] }) });
  connection.pause();
  await connection.tick();
  assert.equal(connection.status().state, 'paused');
  assert.deepEqual(fake.calls, []);
  connection.stop();
  const disabled = createConsoleConnectionService({ ftp: fake, logger, getTarget: () => ({ enabled: false, host: '192.0.2.10', ports: [21] }) });
  await disabled.tick();
  disabled.stop();
  assert.equal(disabled.status().state, 'idle');
  assert.deepEqual(fake.calls, []);
});

test('one failed check does not end the loop, and the screen is told the real connection', async () => {
  let throwing = true;
  const events = [];
  const fake = fakeFtp({ isConnected: () => true, connectionIdentity: () => ({ host: '192.0.2.10', port: 21 }) });
  const connection = createConsoleConnectionService({
    ftp: fake, logger, minRetryMs: 5, maxRetryMs: 10, healthyIntervalMs: 5,
    broadcast: (_channel, payload) => events.push(payload),
    getTarget: () => { if (throwing) throw new Error('secret cannot be read'); return { enabled: false, host: '192.0.2.10', ports: [21] }; },
  });
  connection.start();
  await sleep(20);
  throwing = false;
  connection.pause();
  connection.resume();
  assert.equal(await until(() => connection.status().state === 'idle'), true, 'the loop kept running');
  connection.stop();
  assert.equal(events.at(-1).state, 'idle');
  assert.equal(events.at(-1).connected, true, 'auto-connect off does not make a live connection look gone');
});

test('a disconnect survives a restart; a connect ends it', async () => {
  let stored = false;
  const pausedStore = { get: () => stored, set: value => { stored = value; } };
  const fake = fakeFtp();
  const target = () => ({ enabled: true, host: '192.0.2.10', ports: [21] });
  const first = createConsoleConnectionService({ ftp: fake, logger, pausedStore, getTarget: target });
  first.pause();
  first.stop();
  assert.equal(stored, true);
  const restarted = createConsoleConnectionService({ ftp: fake, logger, pausedStore, getTarget: target });
  await restarted.tick();
  restarted.stop();
  assert.deepEqual(fake.calls, []);
  restarted.resume();
  assert.equal(stored, false);
});

test('a false offline never closes a connection the user just made', async () => {
  let revision = 1;
  let offlineCalls = 0;
  const fake = fakeFtp({
    isConnected: () => true, connectionIdentity: () => ({ host: '192.0.2.10', port: 21 }),
    connectionRevision: () => revision,
    probePort: async () => { revision += 1; return false; },
    setOffline: () => { offlineCalls += 1; },
  });
  const connection = createConsoleConnectionService({ ftp: fake, logger, offlineAfterFailures: 1, getTarget: () => ({ enabled: true, host: '192.0.2.10', ports: [21] }) });
  await connection.tick();
  connection.stop();
  assert.equal(offlineCalls, 0);
});

test('switching console or disconnecting also stops the work on dedicated connections', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/server/create-registry.js'), 'utf8');
  assert.match(source, /consoleConnection\.pause\(\); transfer\.cancelActive\(\); await ftp\.disconnect\(\)/);
  assert.match(source, /automaticConnectionStarted: false/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../../renderer/modules/init.js'), 'utf8'), /[(]!connected && s\.autoConnect/);
});

test('all routes use the same port list', () => {
  const values = new Map([['ftp.port', '9000'], ['ftp.ports', ['2121', 'nonsense', '9000']]]);
  const settings = { get: (key, fallback) => (values.has(key) ? values.get(key) : fallback) };
  assert.deepEqual(consolePorts(settings), [9000, 2121, 1337, 21]);
  const registry = fs.readFileSync(path.join(__dirname, '../../src/server/create-registry.js'), 'utf8');
  assert.ok(registry.includes('input.ports : input.port ? [input.port] : target.ports'));
  assert.ok(registry.includes('consoleConnection.start()'));
  assert.ok(registry.includes('consoleConnection.pause()'));
  assert.match(fs.readFileSync(path.join(__dirname, '../../src/renderer/connection.js'), 'utf8'), /ftp:connection/);
});
