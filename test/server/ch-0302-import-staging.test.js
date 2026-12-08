'use strict';

const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const test = require('node:test');
const { createImportUploadService } = require('../../src/services/import-upload-service');
const { createImportStagingService } = require('../../src/services/import-staging-service');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');

async function uploadedSession(root, content = 'payload') {
  const uploads = createImportUploadService({ root: path.join(root, 'uploads'), limits: { maxChunkBytes: 1024 } });
  const created = uploads.create({ owner: 'alice', files: [{ relativePath: 'base/game.pkg', size: Buffer.byteLength(content), sha256: hash(content) }] });
  await uploads.writeChunk({ id: created.id, fileId: created.files[0].id, owner: 'alice', offset: 0, length: Buffer.byteLength(content), chunkSha256: hash(content), stream: Readable.from(content) });
  return { uploads, created };
}

test('staging leaves the managed library unchanged until validated atomic finalization', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-staging-'));
  const managed = path.join(root, 'managed');
  fs.mkdirSync(managed);
  try {
    const { uploads, created } = await uploadedSession(root);
    const service = createImportStagingService({ root: path.join(root, 'staging'), uploadStore: uploads, managedRoots: () => [{ id: 'primary', path: managed }] });
    const job = await service.createFromUpload({ uploadSessionId: created.id, owner: 'alice' });
    assert.equal(job.state, 'quarantined');
    assert.equal(job.quarantine.code, 'awaiting-validation');
    assert.deepEqual(fs.readdirSync(managed), []);
    assert.throws(() => service.markReady(job.id, 'alice', { inspectionPassed: true, userValidated: false }), error => error.code === 'IMPORT_VALIDATION');
    assert.equal(service.markReady(job.id, 'alice', { inspectionPassed: true, userValidated: true }).state, 'ready');
    const finalized = await service.finalize(job.id, 'alice', { managedRootId: 'primary', relativePath: 'PS5-Games/Test [PPSA12345]' });
    assert.equal(finalized.state, 'finalized');
    assert.equal(fs.readFileSync(path.join(managed, 'PS5-Games', 'Test [PPSA12345]', 'base', 'game.pkg'), 'utf8'), 'payload');
    assert.equal((await service.finalize(job.id, 'alice', { managedRootId: 'primary', relativePath: 'PS5-Games/Test [PPSA12345]' })).state, 'finalized');
    assert.equal(JSON.stringify(finalized).includes(managed), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('interrupted temporary rename resumes and collision never overwrites an existing target', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-staging-resume-'));
  const managed = path.join(root, 'managed');
  fs.mkdirSync(managed);
  let interrupt = true;
  try {
    const firstUpload = await uploadedSession(path.join(root, 'first'));
    const service = createImportStagingService({
      root: path.join(root, 'staging'), uploadStore: firstUpload.uploads, managedRoots: () => [{ id: 'primary', path: managed }],
      hooks: { afterTemporaryRename() { if (interrupt) { interrupt = false; throw new Error('simulated crash'); } } },
    });
    const first = await service.createFromUpload({ uploadSessionId: firstUpload.created.id, owner: 'alice' });
    service.markReady(first.id, 'alice', { inspectionPassed: true, userValidated: true });
    await assert.rejects(service.finalize(first.id, 'alice', { managedRootId: 'primary', relativePath: 'Games/Resume' }), error => error.code === 'IMPORT_INTERRUPTED');
    assert.equal(service.get(first.id, 'alice').state, 'finalizing');
    await assert.rejects(service.finalize(first.id, 'alice', { managedRootId: 'primary', relativePath: 'Games/Changed' }), error => error.code === 'IMPORT_DESTINATION_FROZEN');
    assert.equal((await service.finalize(first.id, 'alice', { managedRootId: 'primary', relativePath: 'Games/Resume' })).state, 'finalized');

    const secondUpload = await uploadedSession(path.join(root, 'second'), 'other');
    const collisionService = createImportStagingService({ root: path.join(root, 'staging-two'), uploadStore: secondUpload.uploads, managedRoots: () => [{ id: 'primary', path: managed }] });
    const second = await collisionService.createFromUpload({ uploadSessionId: secondUpload.created.id, owner: 'alice' });
    collisionService.markReady(second.id, 'alice', { inspectionPassed: true, userValidated: true });
    fs.mkdirSync(path.join(managed, 'Games', 'Existing'), { recursive: true });
    fs.writeFileSync(path.join(managed, 'Games', 'Existing', 'keep.txt'), 'keep');
    await assert.rejects(collisionService.finalize(second.id, 'alice', { managedRootId: 'primary', relativePath: 'Games/Existing' }), error => error.code === 'IMPORT_COLLISION');
    assert.equal(collisionService.get(second.id, 'alice').quarantine.code, 'collision');
    assert.equal(fs.readFileSync(path.join(managed, 'Games', 'Existing', 'keep.txt'), 'utf8'), 'keep');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('disk-full staging and cancel preserve diagnostic journals while removing payload bytes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-staging-cleanup-'));
  const managed = path.join(root, 'managed');
  fs.mkdirSync(managed);
  try {
    const { uploads, created } = await uploadedSession(root);
    const diskFull = createImportStagingService({
      root: path.join(root, 'staging'), uploadStore: uploads, managedRoots: () => [{ id: 'primary', path: managed }],
      hooks: { beforeCopy() { const error = new Error('no space'); error.code = 'ENOSPC'; throw error; } },
    });
    const job = await diskFull.createFromUpload({ uploadSessionId: created.id, owner: 'alice' });
    assert.equal(job.state, 'quarantined');
    assert.equal(job.quarantine.code, 'disk-full');
    const cancelled = diskFull.cancel(job.id, 'alice');
    assert.equal(cancelled.state, 'cancelled');
    assert.equal(cancelled.diagnostics.some(item => item.code === 'disk-full'), true);
    assert.equal(cancelled.diagnostics.some(item => item.code === 'cancelled'), true);
    assert.equal(fs.existsSync(path.join(root, 'staging', job.id, 'payload')), false);
    assert.equal(fs.existsSync(path.join(root, 'staging', job.id, 'job.json')), true);
    assert.deepEqual(fs.readdirSync(managed), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
