'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '../..');
const PATCH = path.join(ROOT, 'tools', 'ps5-kstuff-diagnostics', 'completion-observability.patch');
const READER = path.join(ROOT, 'tools', 'ps5-kstuff-diagnostics', 'completion-reader.c');

function sha256Text(file) {
  const canonical = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

test('A8 carries explicit nmount attribution from arm into the utils trap', () => {
  const source = fs.readFileSync(PATCH, 'utf8');
  assert.match(source, /start_syscall_with_dbgregs_tagged/);
  assert.match(source, /KSTUFF_SYSCALL_NMOUNT/);
  assert.match(source, /KSTUFF_DBGREGS_TAGGED_TRAP/);
  assert.match(source, /observe_tagged_syscall_debug_register/);
  assert.match(source, /debug_register_tagged_finish_entries/);
  assert.match(source, /debug_register_tagged_finish_peek_failures/);

  const additions = source.split(/\r?\n/).filter(line => /^\+(?!\+\+)/.test(line)).join('\n');
  for (const forbidden of ['key_data', 'crypt_seed', 'eekpfs', 'mailboxBuffer', 'requestPointer', 'registerValues']) {
    assert.doesNotMatch(additions, new RegExp(forbidden, 'i'));
  }
});

test('A8 leaves authentication and package semantics untouched', () => {
  const source = fs.readFileSync(PATCH, 'utf8');
  for (const forbiddenFile of ['pfs_crypto.c', 'fakekeys.c', 'mailbox.c', 'fself.c', 'npdrm.c']) {
    assert.doesNotMatch(source, new RegExp(`diff --git a/ps5-kstuff/uelf/${forbiddenFile.replace('.', '\\.')}`));
  }
  assert.match(source, /diff --git a\/ps5-kstuff\/uelf\/fpkg\.c/);
  assert.match(source, /handle_fpkg_syscall\(uint64_t\* regs, enum kstuff_syscall_tag tag\)/);
});

test('A8 reader emits only bounded semantic completion counters', () => {
  const source = fs.readFileSync(READER, 'utf8');
  assert.match(source, /schema=chimera\.p15-a8-completion-metrics\.v1/);
  assert.match(source, /completion tag=nmount/);
  assert.match(source, /finish_entry=/);
  assert.match(source, /finish_peek_fail=/);
  assert.match(source, /volatile_scrub\(&snapshot, sizeof\(snapshot\)\)/);
  for (const forbidden of ['word_log', 'msg_log', 'ioctl_com_table', 'key_data', 'dr0', 'mailbox-capture']) {
    assert.doesNotMatch(source, new RegExp(forbidden, 'i'));
  }
});

test('A8 cached control discovery is a read-only command and never starts a scan', () => {
  const registry = fs.readFileSync(path.join(ROOT, 'src/server/create-registry.js'), 'utf8');
  const service = fs.readFileSync(path.join(ROOT, 'src/services/ps5-fpkg-control-candidate-service.js'), 'utf8');
  assert.match(registry, /name: 'ps5-native-packages:a8-control-candidates', classification: 'read-only'/);
  assert.match(service, /source: 'cached-only-no-console-scan'/);
  assert.match(service, /consoleContacted: false, scanStarted: false, grantsLiveAction: false/);
  assert.doesNotMatch(service, /runConsoleScan|preflightLaunch\(|\.launch\(|\.install\(|fetch\(/);
});
