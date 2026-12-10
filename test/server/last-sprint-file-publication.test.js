'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { copyOutputFile, withOutputFile } = require('../../src/core/output-file');

async function workspace(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'chimera-output-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test('copying two equally named images preserves the initially published bytes', async t => {
  const root = await workspace(t);
  const target = path.join(root, 'export', 'game.img');
  await fs.mkdir(path.dirname(target));
  const sources = await Promise.all(['one', 'two'].map(async name => {
    await fs.mkdir(path.join(root, name));
    const source = path.join(root, name, 'game.img');
    await fs.writeFile(source, name);
    return source;
  }));
  const output = await Promise.allSettled(sources.map(source => copyOutputFile(source, target)));
  const winner = output.findIndex(result => result.status === 'fulfilled');
  assert.notEqual(winner, -1);
  assert.equal(output[1 - winner].reason.code, 'EEXIST');
  assert.deepEqual(await fs.readFile(target), await fs.readFile(sources[winner]));
  assert.deepEqual(await fs.readdir(path.dirname(target)), ['game.img']);
});

test('failed and cancelled producers cannot replace good output or leave partial files', async t => {
  const root = await workspace(t);
  const target = path.join(root, 'game.ffpkg');
  await fs.writeFile(target, 'previous');
  await assert.rejects(withOutputFile(target, async staged => {
    await fs.writeFile(staged, 'partial');
    throw new Error('cancelled');
  }), { message: 'cancelled' });
  assert.equal(await fs.readFile(target, 'utf8'), 'previous');
  assert.deepEqual(await fs.readdir(root), ['game.ffpkg']);
});

test('publication refuses an empty producer result', async t => {
  const root = await workspace(t);
  const target = path.join(root, 'empty.ffpkg');
  await assert.rejects(withOutputFile(target, staged => fs.writeFile(staged, '')), /regular, non-empty/);
  assert.deepEqual(await fs.readdir(root), []);
});

test('a volume without hard links is refused before a producer allocates output', async t => {
  const root = await workspace(t);
  const target = path.join(root, 'game.img');
  t.mock.method(fs, 'link', async () => {
    throw Object.assign(new Error('unsupported link'), { code: 'ENOTSUP' });
  });
  await assert.rejects(withOutputFile(target, () => assert.fail('producer should not run')), { code: 'OUTPUT_ATOMIC_UNSUPPORTED' });
  assert.deepEqual(await fs.readdir(root), []);
});
