'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '../..');
const PATCH = path.join(ROOT, 'tools', 'ps5-kstuff-diagnostics', 'route-selection-observability.patch');
const READER = path.join(ROOT, 'tools', 'ps5-kstuff-diagnostics', 'route-selection-reader.c');
const MAKEFILE = path.join(ROOT, 'tools', 'ps5-kstuff-diagnostics', 'route-selection-reader.mk');

function sha256Text(file) {
  const canonical = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

test('A7 runtime patch changes observability plumbing only', () => {
  const patch = fs.readFileSync(PATCH, 'utf8');
  for (const file of ['uelf/shared_area.h', 'uelf/log.h', 'uelf/log.c', 'uelf/utils.c']) {
    assert.match(patch, new RegExp(`diff --git a/ps5-kstuff/${file.replaceAll('/', '\\/')}`));
  }
  for (const forbiddenFile of ['fpkg.c', 'pfs_crypto.c', 'fakekeys.c', 'mailbox.c', 'fself.c', 'npdrm.c']) {
    assert.doesNotMatch(patch, new RegExp(`diff --git a/ps5-kstuff/uelf/${forbiddenFile.replace('.', '\\.')}`));
  }
  const additions = patch.split(/\r?\n/).filter(line => /^\+(?!\+\+)/.test(line)).join('\n');
  for (const forbidden of ['DMEM', 'copy_to_kernel', 'key_data', 'eekpfs', 'crypt_seed', 'mailboxBuffer', 'log_word', 'log_msg']) {
    assert.doesNotMatch(additions, new RegExp(forbidden, 'i'));
  }
  assert.match(additions, /debug_register_arm_successes/);
  assert.match(additions, /debug_register_finish_restore_failures/);
});

test('A7 reader exports only bounded counters and scrubs the source snapshot', () => {
  const source = fs.readFileSync(READER, 'utf8');
  assert.match(source, /schema=chimera\.p15-a7-route-selection-metrics\.v1/);
  assert.match(source, /volatile_scrub\(&snapshot, sizeof\(snapshot\)\)/);
  assert.match(source, /route nmount_dispatch=/);
  assert.match(source, /dbgarm attempt=/);
  assert.match(source, /mailbox total=/);
  assert.match(source, /fpkg verify=/);
  for (const forbidden of ['word_log', 'msg_log', 'ioctl_com_table', 'key_data', 'mailbox-capture', 'decrypt_regs']) {
    assert.doesNotMatch(source, new RegExp(forbidden, 'i'));
  }
});

