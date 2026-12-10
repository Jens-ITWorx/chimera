'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough, Readable } = require('node:stream');
const { test } = require('node:test');
const { createImportUploadService } = require('../../src/services/import-upload-service');

const owner = 'fixture';
const hash = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hasCode = (code) => (error) => error.code === code;

function fixture(t, files, limits = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-upload-expiry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let clock = 1000;
  const options = { root, now: () => clock, limits: { ttlMs: 10, maxChunkBytes: 8, ...limits } };
  const service = createImportUploadService(options);
  const upload = service.create({ owner, files });
  const part = (file) => path.join(root, upload.id, file.id + '.part');
  function write(file, offset, data, { stream = Readable.from(data), sha = hash(data), store = service } = {}) {
    return store.writeChunk({ id: upload.id, fileId: file.id, owner, offset, length: data.length, chunkSha256: sha, stream });
  }
  return {
    service, upload, part, write,
    expireClock: () => { clock = upload.expiresAt; },
    reopen: () => createImportUploadService(options),
  };
}

for (const offset of [0, 2, 4]) {
  test(`expiry during the chunk at offset ${offset} waits for the stream and rejects the commit`, async (t) => {
    const content = 'abcdef';
    const f = fixture(t, [{ relativePath: 'game.pkg', size: 6, sha256: hash(content) }]);
    const file = f.upload.files[0];
    if (offset) await f.write(file, 0, content.slice(0, offset));
    const stream = new PassThrough();
    const pending = f.write(file, offset, content.slice(offset, offset + 2), { stream });
    const rejection = assert.rejects(pending, hasCode('UPLOAD_INACTIVE'));
    stream.write(content.slice(offset, offset + 1));
    f.expireClock();
    try {
      assert.equal(f.service.expire(), 0);
      assert.equal(f.service.get(f.upload.id, owner).bytesReceived, offset);
      assert.equal(fs.existsSync(f.part(file)), true);
      assert.throws(() => f.service.cancel(f.upload.id, owner), hasCode('UPLOAD_BUSY'));
    } finally {
      stream.end(content.slice(offset + 1, offset + 2));
      await rejection;
    }
    assert.equal(fs.existsSync(f.part(file)), false);
    assert.equal(f.reopen().get(f.upload.id, owner).state, 'expired');
    assert.throws(() => f.service.openUploaded(f.upload.id, owner), hasCode('UPLOAD_INACTIVE'));
  });
}

test('polling during concurrent writes preserves both files until the final writer stops', async (t) => {
  const f = fixture(t, [{ relativePath: 'a.pkg', size: 2 }, { relativePath: 'b.pkg', size: 2 }]);
  const [first, second] = f.upload.files;
  const firstStream = new PassThrough();
  const secondStream = new PassThrough();
  const firstWrite = assert.rejects(f.write(first, 0, 'ab', { stream: firstStream }), hasCode('UPLOAD_INACTIVE'));
  const secondWrite = assert.rejects(f.write(second, 0, 'cd', { stream: secondStream }), hasCode('UPLOAD_INACTIVE'));
  f.expireClock();
  try {
    assert.equal(f.service.get(f.upload.id, owner).state, 'uploading');
    firstStream.end('ab');
    await firstWrite;
    assert.equal(f.service.expire(), 0);
    assert.ok(f.upload.files.every((file) => fs.existsSync(f.part(file))));
  } finally {
    firstStream.end();
    secondStream.end('cd');
    await Promise.all([firstWrite, secondWrite]);
  }
  assert.equal(f.service.get(f.upload.id, owner).state, 'expired');
  assert.ok(f.upload.files.every((file) => !fs.existsSync(f.part(file))));
});

test('parallel files merge their offsets in the journal', async (t) => {
  const f = fixture(t, [{ relativePath: 'a.pkg', size: 2 }, { relativePath: 'b.pkg', size: 2 }]);
  const [first, second] = f.upload.files;
  await Promise.all([f.write(first, 0, 'ab'), f.write(second, 0, 'cd')]);
  const reopened = f.reopen();
  assert.equal(reopened.get(f.upload.id, owner).bytesReceived, 4);
  assert.deepEqual(reopened.openUploaded(f.upload.id, owner).files.map(({ path: file }) => fs.readFileSync(file, 'utf8')), ['ab', 'cd']);
});

test('a failed part removal leaves the saved terminal state and is retried after restart', async (t) => {
  const f = fixture(t, [{ relativePath: 'a.pkg', size: 2 }], { maxUserBytes: 2 });
  const [file] = f.upload.files;
  const next = { owner, files: [{ relativePath: 'b.pkg', size: 1 }] };
  await f.write(file, 0, 'ab');
  const removal = t.mock.method(fs, 'rmSync', () => { throw Object.assign(new Error('cleanup fixture'), { code: 'EIO' }); });
  try {
    assert.throws(() => f.service.cancel(f.upload.id, owner), hasCode('EIO'));
    assert.equal(f.service.get(f.upload.id, owner).state, 'cancelled');
    assert.equal(fs.existsSync(f.part(file)), true);
    assert.throws(() => f.service.create(next), hasCode('UPLOAD_QUOTA'));
  } finally {
    removal.mock.restore();
  }
  const reopened = f.reopen();
  assert.throws(() => reopened.openUploaded(f.upload.id, owner), hasCode('UPLOAD_INACTIVE'));
  assert.throws(() => reopened.create(next), hasCode('UPLOAD_QUOTA'));
  reopened.expire();
  assert.equal(fs.existsSync(f.part(file)), false);
  assert.equal(reopened.get(f.upload.id, owner).state, 'cancelled');
  assert.equal(reopened.create(next).state, 'uploading');
});

test('chunk and whole-file hash failures preserve the committed offset', async (t) => {
  const f = fixture(t, [{ relativePath: 'game.pkg', size: 4, sha256: hash('abcd') }]);
  const file = f.upload.files[0];
  await f.write(file, 0, 'ab');
  await assert.rejects(f.write(file, 2, 'cd', { sha: hash('wrong') }), hasCode('UPLOAD_HASH'));
  await assert.rejects(f.write(file, 2, 'xy'), hasCode('UPLOAD_FILE_HASH'));
  assert.equal(fs.readFileSync(f.part(file), 'utf8'), 'ab');
  assert.equal(f.service.get(f.upload.id, owner).bytesReceived, 2);
  assert.equal((await f.write(file, 2, 'cd')).state, 'uploaded');
  assert.equal(f.reopen().openUploaded(f.upload.id, owner).files[0].sha256, hash('abcd'));
});

test('open, truncate and journal failures do not retain the lock or publish speculative offsets', async (t) => {
  const f = fixture(t, [{ relativePath: 'game.pkg', size: 4 }]);
  const file = f.upload.files[0];
  const truncate = fs.truncateSync;
  fs.rmSync(f.part(file));
  await assert.rejects(f.write(file, 0, 'ab'), hasCode('ENOENT'));
  fs.writeFileSync(f.part(file), '');
  const open = t.mock.method(fs, 'createWriteStream', () => { throw Object.assign(new Error('open fixture'), { code: 'EIO' }); });
  const rollback = t.mock.method(fs, 'truncateSync', (target, length) => {
    if (truncateFailures++) throw Object.assign(new Error('truncate fixture'), { code: 'ENOSPC' });
    return truncate(target, length);
  });
  let truncateFailures = 0;
  await assert.rejects(f.write(file, 0, 'ab'), hasCode('EIO'));
  open.mock.restore();
  rollback.mock.restore();
  const journalError = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('journal fixture'), { code: 'EIO' }); });
  await assert.rejects(f.write(file, 0, 'ab'), hasCode('EIO'));
  journalError.mock.restore();
  assert.equal(f.service.get(f.upload.id, owner).bytesReceived, 0);
  fs.writeFileSync(f.part(file), 'stale');
  const reopened = f.reopen();
  assert.equal(reopened.get(f.upload.id, owner).bytesReceived, 0);
  assert.equal((await f.write(file, 0, 'abcd', { store: reopened })).state, 'uploaded');
  assert.equal(fs.readFileSync(f.part(file), 'utf8'), 'abcd');
});
