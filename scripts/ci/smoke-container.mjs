import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';

const label = 'io.chimera.audit.fixture';
const client = readFileSync(new URL('../../test/container/fixtures/client.mjs', import.meta.url), 'utf8');
const seed = `
const fs = require('node:fs');
const crypto = require('node:crypto');
const phase = process.argv.at(-1);
if (phase === 'seed') {
  for (const folder of ['/fixture-data', '/fixture-secrets', '/fixture-import', '/fixture-payloads', '/fixture-media']) fs.chownSync(folder, 10001, 10001);
  for (const name of ['master', 'bootstrap']) {
    const file = '/fixture-secrets/' + name;
    fs.writeFileSync(file, crypto.randomBytes(32).toString('hex') + '\\n', { mode: 0o640 });
    fs.chownSync(file, 10001, 10001);
  }
} else {
  const file = '/fixture-data/config/transfer-queue.json';
  const id = crypto.randomUUID();
  fs.writeFileSync(file, JSON.stringify({ schema: 2, paused: true, maxConcurrent: 1, jobs: [
    { id, label: 'Synthetic local interruption', type: 'fixture-local', status: 'active', attempts: 1, progress: { percent: 25 } }
  ] }), { mode: 0o640 });
  fs.chownSync(file, 10001, 10001);
}`;

function docker(args, { input, allowFailure = false, includeStderr = false } = {}) {
  const result = spawnSync('docker', args, { input, encoding: 'utf8', timeout: 45_000, windowsHide: true });
  if (result.error) throw result.error;
  if (!allowFailure && result.status !== 0) throw new Error(`Docker ${args[0]} failed (${result.status}): ${result.stderr?.trim()}`);
  return (result.stdout + (includeStderr ? result.stderr : '')).trim();
}

export async function smokeContainer(reference) {
  if (typeof reference !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{0,191}$/.test(reference)) throw new Error('Provide an existing local image with --image.');
  const digest = docker(['image', 'inspect', '--format', '{{.Id}}', reference]);
  assert.match(digest, /^sha256:[a-f0-9]{64}$/);
  const prefix = `chimera-smoke-${randomUUID().slice(0, 12)}`;
  const volumes = [], containers = [];
  const stamp = `${label}=${prefix}`;
  const volume = name => {
    const id = `${prefix}-${name}`;
    docker(['volume', 'create', '--label', stamp, id]);
    volumes.push(id);
    return id;
  };
  const mount = (source, target, ro = false) => ['--mount', `type=volume,source=${source},target=${target}${ro ? ',readonly' : ''}`];
  const constraints = ['--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    '--tmpfs', '/tmp:size=128m,mode=1777', '--pids-limit', '256', '--memory', '12g', '--cpu-shares', '256'];
  const results = [];
  try {
    const data = volume('data'), secrets = volume('secrets'), imports = volume('import');
    const payloads = volume('payloads'), media = volume('media');
    const prepare = phase => docker(['run', '--rm', '--label', stamp, '--network', 'none', '--user', '0:0', '--entrypoint', 'node',
      ...mount(data, '/fixture-data'), ...mount(secrets, '/fixture-secrets'), ...mount(imports, '/fixture-import'),
      ...mount(payloads, '/fixture-payloads'), ...mount(media, '/fixture-media'), digest, '-e', seed, '--', phase]);
    prepare('seed');
    const start = (name, { importMount = true, root = data, readOnly = false, key = 'master' } = {}) => {
      const id = `${prefix}-${name}`;
      const env = {
        APP_SECRET_KEY_FILE: `/run/secrets/${key}`, CHIMERA_BOOTSTRAP_TOKEN_FILE: '/run/secrets/bootstrap',
        CHIMERA_ALLOWED_HOSTS: 'localhost,chimera,chimera-audit.invalid', CHIMERA_PUBLIC_ORIGIN: 'https://chimera-audit.invalid',
        CHIMERA_TRUST_PROXY: '1', CHIMERA_COOKIE_SECURE: '1',
      };
      docker(['create', '--name', id, '--label', stamp, ...constraints, ...mount(root, '/data', readOnly),
        ...mount(secrets, '/run/secrets', true), ...mount(payloads, '/payloads'), ...mount(media, '/media'),
        ...(importMount ? mount(imports, '/import') : []),
        ...Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`]), digest]);
      containers.push(id);
      const actual = JSON.parse(docker(['inspect', '--format', '{{json .HostConfig}}', id]));
      assert.equal(actual.NetworkMode, 'none');
      assert.equal(actual.ReadonlyRootfs, true);
      assert.deepEqual(actual.CapDrop, ['ALL']);
      assert.equal(actual.PidsLimit, 256);
      assert.equal(actual.Memory, 12 * 1024 ** 3);
      assert.equal(actual.CpuShares, 256);
      assert.ok(actual.SecurityOpt.includes('no-new-privileges:true'));
      assert.equal(actual.Tmpfs['/tmp'], 'size=128m,mode=1777');
      assert.equal(Object.keys(actual.PortBindings || {}).length, 0);
      docker(['start', id]);
      return id;
    };
    const probe = async id => {
      const deadline = Date.now() + 45_000;
      while (Date.now() < deadline) {
        const test = spawnSync('docker', ['exec', id, 'node', '/app/docker/healthcheck.js'], { timeout: 8000 });
        if (test.status === 0) return;
        const status = docker(['inspect', '--format', '{{.State.Status}}', id]);
        if (status === 'exited') throw new Error(`Container exited before it became live: ${docker(['logs', '--tail', '8', id], { includeStderr: true })}`);
        await setTimeout(500);
      }
      throw new Error('Chimera did not become live before the fixture deadline.');
    };
    const inspect = async (id, phase) => {
      assert.equal(docker(['inspect', '--format', '{{.Image}}', id]), digest);
      await probe(id);
      results.push(JSON.parse(docker(['exec', '-i', id, 'node', '--input-type=module', '-', phase], { input: client })));
    };
    const main = start('app');
    await inspect(main, 'setup');
    docker(['stop', '--time', '10', main]);
    prepare('interrupted');
    docker(['start', main]);
    await inspect(main, 'restart');
    docker(['stop', '--time', '10', main]);
    await inspect(start('attention', { importMount: false }), 'attention');
    for (const [name, options, message] of [
      ['missing-key', { key: 'missing' }, /APP_SECRET_KEY_FILE is missing or unreadable/],
      ['readonly-data', { root: volume('readonly-data'), readOnly: true }, /read-only file system/i],
    ]) {
      const id = start(name, options);
      assert.notEqual(docker(['wait', id]), '0', name);
      assert.match(docker(['logs', id], { includeStderr: true }), message);
      results.push({ phase: name, refused: true });
    }
    return { image: reference, digest, network: 'none', results };
  } finally {
    for (const id of containers.reverse()) {
      if (docker(['inspect', '--format', `{{index .Config.Labels "${label}"}}`, id], { allowFailure: true }) === prefix) docker(['rm', '-f', id], { allowFailure: true });
    }
    for (const id of volumes.reverse()) {
      if (docker(['volume', 'inspect', '--format', `{{index .Labels "${label}"}}`, id], { allowFailure: true }) === prefix) docker(['volume', 'rm', id], { allowFailure: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const index = process.argv.indexOf('--image');
    console.log(JSON.stringify(await smokeContainer(index >= 0 ? process.argv[index + 1] : ''), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
