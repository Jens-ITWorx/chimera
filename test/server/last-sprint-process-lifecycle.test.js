'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');

test('a secondary Electron instance exits before opening settings or the library', () => {
  const events = [];
  const stopped = new Error('process exited');
  const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.throws(() => vm.runInNewContext(source, {
    require(name) {
      if (name === 'electron') return { app: { requestSingleInstanceLock() { events.push('lock'); return false; } } };
      if (name === 'node:module' || name.startsWith('./src/core/')) return {};
      // The isolated test profile must be chosen first: the lock is held per profile directory.
      if (name === './src/platform/desktop-smoke') return { configureDesktopSmoke: () => null };
      throw new Error('Unexpected import before singleton guard: ' + name);
    },
    process: { exit(code) { assert.equal(code, 0); events.push('exit'); throw stopped; } },
  }), error => error === stopped);
  assert.deepEqual(events, ['lock', 'exit']);
});

function runShutdown(t, failFlush) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-shutdown-fixture-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return spawnSync(process.execPath, ['-e', [
    "const db = require('./src/database');",
    "const ftp = require('./src/ftp');",
    "const Module = require('node:module');",
    "const load = Module._load;",
    "Module._load = function (name, ...args) { return name === './src/server/create-registry' || name === './src/server/app-server' ? {} : load.call(this, name, ...args); };",
    "require('./server');",
    "ftp.disconnect = () => new Promise(resolve => setTimeout(resolve, 40));",
    "db.close = () => { console.log('FINAL-FLUSH'); " + (failFlush ? "throw new Error('fixture flush failure');" : '') + " };",
    "process.emit('SIGTERM');",
    failFlush ? '' : "process.emit('SIGINT');",
  ].join('\n')], {
    cwd: root, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, NODE_ENV: 'test', CHIMERA_DATA_DIR: directory },
  });
}

test('repeated termination signals wait for exactly one final database flush', t => {
  const result = runShutdown(t, false);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/FINAL-FLUSH/g)?.length, 1, result.stdout);
});

test('a failed final database flush causes an unsuccessful server exit', t => {
  const result = runShutdown(t, true);
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr + result.stdout, /fixture flush failure/);
  assert.doesNotMatch(result.stdout, /Graceful shutdown voltooid/);
});
