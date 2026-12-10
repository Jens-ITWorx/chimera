'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

async function fixture(t) {
  const { runValidation } = await import('../../scripts/ci/run-validation-profile.mjs');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-validation-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { verify: 'node --test test/server/*.test.js' } }));
  fs.writeFileSync(path.join(cwd, 'package-lock.json'), '{}');
  const calls = [];
  const execute = (profile, options = {}) => runValidation({ profile, cwd, version: '24.18.1', sourceSha: 'a'.repeat(40), log() {}, npm(args) {
    calls.push(args);
    return args[0] === '--version' ? { status: 0, stdout: '11.16.0\n' } : { status: 0 };
  }, ...options });
  return { calls, cwd, execute };
}

test('full executes verify and propagates failure from a server test outside the old selection', async t => {
  const f = await fixture(t);
  const server = path.join(f.cwd, 'test', 'server');
  fs.mkdirSync(server, { recursive: true });
  fs.writeFileSync(path.join(server, 'new-regression.test.js'), 'throw Error("unique managed fixture failure");\n');
  let result;
  const code = f.execute('full', { npm(args) {
    if (args[0] === '--version') return { status: 0, stdout: '11.16.0\n' };
    assert.deepEqual(args, ['run', 'verify']);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    result = spawnSync(process.execPath, ['--test', 'test/server/*.test.js'], { cwd: f.cwd, encoding: 'utf8', env });
    return result;
  } });
  assert.equal(code, 1);
  assert.match(result.stdout, /unique managed fixture failure/);
});

test('security invokes the real npm audit command and unavailable profiles fail closed', async t => {
  const f = await fixture(t);
  assert.equal(f.execute('security'), 0);
  assert.deepEqual(f.calls, [['--version'], ['audit', '--omit=dev', '--audit-level=high']]);
  for (const profile of ['lint', 'typecheck']) assert.throws(() => f.execute(profile), /npm script .* is not configured/i);
  assert.throws(() => f.execute('bogus'), /Unknown validation profile/);
  assert.throws(() => f.execute('full', { version: '23.0.0' }), /requires Node 24/);
  assert.throws(() => f.execute('full', { npm: () => ({ status: 0, stdout: '10.0.0' }) }), /requires npm 11/);
  assert.equal(f.calls.length, 2, 'unsupported inputs never launch a validation step');
});
