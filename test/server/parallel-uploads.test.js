'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('server folder uploads use a few connections, configurable and off at 1', () => {
  const registry = fs.readFileSync('src/server/create-registry.js', 'utf8');
  assert.equal(registry.split('uploadHooks(createWorkerClient));').length - 1, 4, 'every server folder upload passes a scoped worker');
  const helper = registry.slice(registry.indexOf('const uploadHooks = createWorkerClient =>'), registry.indexOf("transfer.registerExecutor('ftp-download-folder'"));
  assert.match(helper, /settings\.get\('transfer\.parallelUploads', 2\)/);
  assert.match(helper, /Math\.min\(4,/, 'never more than four connections');
  assert.match(helper, /_createWorkerClient: createWorkerClient/);
  assert.equal(typeof require('../../src/ftp').createWorkerClient, 'function');
});

test('backups download a few files at once, configurable and off at 1', () => {
  const registry = fs.readFileSync('src/server/create-registry.js', 'utf8');
  const capture = registry.slice(registry.indexOf('const captureBackup = '), registry.indexOf('const localSpaceCheck'));
  assert.match(capture, /settings\.get\('transfer\.parallelDownloads', 2\)/);
  assert.match(capture, /Math\.min\(4,/);
  assert.match(fs.readFileSync('src/services/verified-backup-service.js', 'utf8'), /\{ \.\.\.downloadHooks, files,/);
});
