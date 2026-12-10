'use strict';
// Simulators only: nothing is sent to a real console.
const test = require('node:test');
const { skipWithoutPayload } = require('../payload-availability');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createElfLoaderClient } = require('../../src/core/elf-loader-client');

function artifact(t, content = 'ELF payload bytes') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-elf-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'payload.elf');
  fs.writeFileSync(filePath, content);
  return { filePath, pin: { sha256: crypto.createHash('sha256').update(content).digest('hex'), size: Buffer.byteLength(content) } };
}

test('only a pinned ELF is sent, and ready means the payload port answers', async t => {
  const { filePath, pin } = artifact(t);
  const sent = []; let probes = 0;
  const client = createElfLoaderClient({ send: async (host, port, buffer) => sent.push({ host, port, bytes: buffer.length }), probePort: async () => ++probes >= 2, sleep: async () => {} });
  assert.deepEqual(await client.load({ host: 'console.test', filePath, pin, readiness: { port: 9112 } }), { sent: true, ready: true, bytes: pin.size });
  assert.deepEqual(sent, [{ host: 'console.test', port: 9021, bytes: pin.size }]);
  await assert.rejects(client.load({ host: 'console.test', filePath, pin: null }), error => error.code === 'LOADER_PIN_REQUIRED');
  await assert.rejects(client.load({ host: 'console.test', filePath, pin: { ...pin, sha256: '0'.repeat(64) } }), error => error.code === 'LOADER_PIN_MISMATCH');
  assert.equal(sent.length, 1, 'a refused ELF is never sent');
});

test('one send per console at a time, and failures get their own codes', async t => {
  const { filePath, pin } = artifact(t);
  let release;
  const client = createElfLoaderClient({ send: () => new Promise(resolve => { release = resolve; }), sleep: async () => {} });
  const first = client.load({ host: 'console.test', filePath, pin });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(client.load({ host: 'console.test', filePath, pin }), error => error.code === 'LOADER_BUSY');
  release(); await first;
  const closed = createElfLoaderClient({ send: async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); } });
  await assert.rejects(closed.load({ host: 'console.test', filePath, pin }), error => error.code === 'LOADER_CLOSED');
  const silent = createElfLoaderClient({ send: async () => {}, probePort: async () => false, sleep: async ms => new Promise(resolve => setTimeout(resolve, 0)) });
  await assert.rejects(silent.load({ host: 'console.test', filePath, pin, readiness: { port: 9112, timeoutMs: 1000 } }), error => error.code === 'TARGET_NOT_LISTENING' && error.details.sent === true);
});

test('System State Manager is sent through the pinned loader and the pin matches the shipped file', { skip: skipWithoutPayload('build/garlic/SystemStateManager.elf') }, () => {
  const source = fs.readFileSync('src/server/register-functional-modules.js', 'utf8');
  const command = source.slice(source.indexOf("name: 'system-state:deploy'"), source.indexOf("name: 'system-state:command'"));
  assert.match(command, /systemStateLoader\.load\(/);
  assert.doesNotMatch(command, /net\.createConnection/, 'no own sender any more');
  const pin = source.match(/SYSTEM_STATE_MANAGER_PIN = Object\.freeze\(\{ sha256: '([0-9a-f]{64})', size: (\d+) \}\)/);
  const shipped = fs.readFileSync('build/garlic/SystemStateManager.elf');
  assert.equal(crypto.createHash('sha256').update(shipped).digest('hex'), pin[1]);
  assert.equal(shipped.length, Number(pin[2]));
});
