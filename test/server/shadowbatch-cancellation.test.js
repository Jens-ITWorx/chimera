'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { setTimeout: wait } = require('node:timers/promises');
const { test } = require('node:test');
const { runConverter } = require('../../src/ufs2ElectronApp/converter-process');

async function eventually(read, expected) {
  for (let attempt = 0; attempt < 160; attempt++) {
    if (await read() === expected) return;
    await wait(25);
  }
  assert.equal(await read(), expected);
}

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shadowbatch-test-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const game = path.join(root, 'game');
  const output = path.join(root, 'output');
  const workers = path.join(root, 'workers');
  const fakeTool = path.join(root, 'fake-tool');
  await Promise.all([game, output].map(directory => fs.mkdir(directory)));
  await fs.writeFile(path.join(game, 'eboot.bin'), 'synthetic input');
  await fs.writeFile(fakeTool, '');
  for (const name of ['make_image.bat', 'New-OsfExfatImage.ps1']) await fs.writeFile(path.join(root, name), '');
  const handlers = new Map();
  const entry = path.resolve(__dirname, '../../src/ufs2ElectronApp/main.js');
  const load = createRequire(entry);
  const injected = name => {
    if (name === 'electron') return {
      app: { getPath: () => root, whenReady: () => new Promise(() => {}), on() {} },
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    };
    if (name === './converter-process') return { runConverter: options.run };
    if (name === '../core/output-file' && options.publish) return { withOutputFile: options.publish };
    return load(name);
  };
  vm.runInNewContext(await fs.readFile(entry, 'utf8'), { require: injected, __dirname: path.dirname(entry), process, AbortController, setTimeout, Buffer }, { filename: entry });
  const call = (channel, data) => handlers.get(channel)(null, data);
  call('settings:set', { tempWorkerDir: workers, toolPath: fakeTool, outputDir: output, exfatToolPath: root, psNotifyEnabled: false, gameMode: options.mode });
  return { root, output, workers, game, call };
}

test('cancelling the running UFS2 child preserves old output and advances after cleanup', { timeout: 10000 }, async t => {
  let started;
  const running = new Promise(resolve => { started = resolve; });
  let launches = 0;
  let f;
  f = await fixture(t, { run: async (_command, args, options) => {
    const staged = args.at(-2);
    if (++launches === 1) {
      return runConverter(process.execPath, ['-e',
        "require('node:fs').writeFileSync(process.argv[1], 'partial'); console.log('ready'); setInterval(() => {}, 1000)", staged],
      { ...options, onData: text => { if (text.includes('ready')) started(); } });
    }
    assert.equal((await fs.readdir(f.workers)).length, 1, 'only the next worker exists');
    await fs.writeFile(staged, 'second result');
  } });
  const first = f.call('queue:add', { game_id: 'PPSA91001', game_path: f.game });
  const next = f.call('queue:add', { game_id: 'PPSA91002', game_path: f.game });
  await fs.writeFile(first.output_file, 'original');
  f.call('queue:start');
  await running;
  assert.equal(f.call('queue:cancel', first).success, true);
  assert.equal(f.call('queue:cancel', first).success, true);
  assert.equal(f.call('queue:list')[0].progress.phase, 'Cancelling…');
  await eventually(() => f.call('queue:list')[1].status, 'done');
  assert.equal(f.call('queue:list')[0].status, 'cancelled');
  assert.equal(await fs.readFile(first.output_file, 'utf8'), 'original');
  assert.equal(await fs.readFile(next.output_file, 'utf8'), 'second result');
  assert.equal((await fs.readdir(f.workers)).length, 0);
});

test('publication refuses new cancellation once the converter has produced its output', { timeout: 10000 }, async t => {
  const { withOutputFile } = require('../../src/core/output-file');
  let release, started;
  const waitForPublish = new Promise(resolve => { release = resolve; });
  const publishing = new Promise(resolve => { started = resolve; });
  const f = await fixture(t, {
    run: (_command, args) => fs.writeFile(args.at(-2), 'final result'),
    publish: (destination, produce) => withOutputFile(destination, async stage => {
      await produce(stage);
      started();
      await waitForPublish;
    }),
  });
  const job = f.call('queue:add', { game_id: 'PPSA91001', game_path: f.game });
  f.call('queue:start');
  await publishing;
  try {
    assert.equal(f.call('queue:list')[0].canCancel, false);
    assert.equal(f.call('queue:cancel', job).success, false);
  } finally { release(); }
  await eventually(() => f.call('queue:list')[0].status, 'done');
  assert.equal(await fs.readFile(job.output_file, 'utf8'), 'final result');
});

for (const released of [true, false]) {
  test(`ExFAT cancellation ${released ? 'cleans up after release' : 'retains staging when release is unverified'}`, { timeout: 10000 }, async t => {
    let active;
    const entered = new Promise(resolve => { active = resolve; });
    let staged;
    const f = await fixture(t, { mode: 'exfat', run: async (_command, args, options) => {
      staged = args[args.indexOf('-ImagePath') + 1];
      await fs.writeFile(staged, 'partial image');
      options.signal.addEventListener('abort', options.onCancel, { once: true });
      active();
      await eventually(() => fs.access(options.env.SHADOWBATCH_CANCEL_FILE).then(() => true, () => false), true);
      if (released) await fs.writeFile(options.env.SHADOWBATCH_DISMOUNT_RECEIPT, 'released');
      throw new Error('Cancelled');
    } });
    const job = f.call('queue:add', { game_id: 'PPSA91001', game_path: f.game });
    f.call('queue:start');
    await entered;
    assert.equal(f.call('queue:cancel', job).success, true);
    await eventually(() => f.call('queue:list')[0].status, released ? 'cancelled' : 'error');
    await assert.rejects(fs.access(job.output_file), { code: 'ENOENT' });
    if (released) await assert.rejects(fs.access(staged), { code: 'ENOENT' });
    else assert.equal(await fs.readFile(staged, 'utf8'), 'partial image');
  });
}
