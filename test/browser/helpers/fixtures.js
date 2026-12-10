'use strict';
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { expect, test: base } = require('@playwright/test');
const { boundBrowserNetwork } = require('./network-boundary');

const fixtureServer = path.join(__dirname, '..', 'fixture-server.js');
function waitForMessage(child, predicate, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { cleanup(); reject(new Error('Fixture server response timed out')); }, timeoutMs);
    function cleanup() {
      clearTimeout(timeout);
      child.off('message', message);
      child.off('exit', exit);
      child.off('error', error);
    }
    function error(failure) { cleanup(); reject(failure); }
    function exit(code) { error(new Error(`Fixture server exited with status ${code}`)); }
    function message(value) {
      if (value.type === 'error') return error(new Error(value.message));
      if (predicate(value)) { cleanup(); resolve(value); }
    }
    child.on('message', message);
    child.on('exit', exit);
    child.on('error', error);
  });
}

const test = base.extend({
  titleCount: [1, { option: true }],
  payloadImport: [false, { option: true }],
  fixture: async ({ context, titleCount, payloadImport }, use) => {
    const env = { NODE_ENV: 'test' };
    if (titleCount !== 1) env.CHIMERA_FIXTURE_TITLE_COUNT = String(titleCount);
    if (payloadImport) env.CHIMERA_FIXTURE_PAYLOAD_IMPORT = '1';
    for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'NODE_PATH']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const child = fork(fixtureServer, { env });
    const serverViolations = [];
    child.on('message', (message) => {
      if (message.type === 'server-egress') serverViolations.push('server outbound socket');
    });
    let root;
    try {
      const ready = await waitForMessage(child, (message) => message.type === 'ready', 30_000);
      const { baseURL } = ready;
      root = ready.root;
      const networkViolations = await boundBrowserNetwork(context, baseURL);
      let sequence = 0;
      await use({
        baseURL, root, networkViolations,
        async authenticate() {
          const response = await context.request.post(`${baseURL}/api/setup`, {
            headers: { Origin: baseURL },
            data: { username: 'fixture', password: 'browser-fixture-only-123', allowedRoots: [root], safetyConfirmed: true },
          });
          expect(response.status()).toBe(201);
        },
        async setMode(mode) {
          const id = ++sequence;
          const ack = waitForMessage(child, (message) => message.type === 'mode' && message.id === id);
          child.send({ type: 'mode', id, mode });
          await ack;
        },
        async probeServerEgress() {
          const ack = waitForMessage(child, (message) => message.type === 'probe-egress');
          child.send({ type: 'probe-egress' });
          expect((await ack).denied).toBe(true);
          expect(serverViolations.splice(0)).toEqual(['server outbound socket']);
        },
      });
      expect(networkViolations, 'unexpected browser network requests').toEqual([]);
    } finally {
      if (child.connected) {
        const exited = once(child, 'exit');
        const deadline = setTimeout(() => child.kill(), 5_000);
        try {
          child.send({ type: 'stop' });
          const [status] = await exited;
          expect(status, 'fixture subprocess exit status').toBe(0);
        } finally {
          clearTimeout(deadline);
        }
      }
      if (root) expect(fs.existsSync(root), 'fixture temporary state removed').toBe(false);
      expect(serverViolations, 'unexpected server network requests').toEqual([]);
    }
  },
});

module.exports = { expect, test };
