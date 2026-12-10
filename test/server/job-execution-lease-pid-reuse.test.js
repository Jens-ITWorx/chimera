'use strict';
// A container restart starts Node with the same small PID (often 7). A lock left by the previous
// container then looks "alive" and blocked every start on the server on 2026-11-09. These tests keep the
// lease safe against a live second worker, but let a lock from an earlier process be reclaimed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJobExecutionLease } = require('../../src/services/job-execution-lease');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-lease-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'jobs.json');
  return { file, lock: `${file}.execution.lock` };
}
const writeLock = (lock, value) => fs.writeFileSync(lock, JSON.stringify({ schema: 1, owner: 'previous-owner', acquiredAt: 1, ...value }));

test('a lock from an earlier process with our own PID is reclaimed after a container restart', t => {
  const f = fixture(t);
  writeLock(f.lock, { pid: 7, processIdentity: 'previous-container-process' });
  const lease = createJobExecutionLease(f.file, { pid: 7, isProcessAlive: () => true, readStartTime: () => null });
  lease.acquire();
  assert.equal(lease.status().ownedHere, true);
  lease.release();
  assert.equal(fs.existsSync(f.lock), false);
});

test('a lock whose process start time no longer matches belongs to a dead owner', t => {
  const f = fixture(t);
  writeLock(f.lock, { pid: 42, processIdentity: 'other', startTime: '1000' });
  const lease = createJobExecutionLease(f.file, { pid: 7, isProcessAlive: () => true, readStartTime: pid => (pid === 42 ? '2000' : '3000') });
  lease.acquire();
  lease.release();
});

test('a live second worker still owns the store', t => {
  const f = fixture(t);
  writeLock(f.lock, { pid: 42, processIdentity: 'other', startTime: '1000' });
  const sameStart = createJobExecutionLease(f.file, { pid: 7, isProcessAlive: () => true, readStartTime: () => '1000' });
  assert.throws(() => sameStart.acquire(), { code: 'PS5_PACKAGE_STATE_OWNED' });
  const unknownStart = createJobExecutionLease(f.file, { pid: 7, isProcessAlive: () => true, readStartTime: () => null });
  assert.throws(() => unknownStart.acquire(), { code: 'PS5_PACKAGE_STATE_OWNED' }, 'an unknown start time fails closed');
  assert.ok(fs.existsSync(f.lock), 'the live owner keeps its lock');
});

test('a new lock records the start time of its process', t => {
  const f = fixture(t);
  const lease = createJobExecutionLease(f.file, { pid: 7, readStartTime: pid => (pid === 7 ? '4242' : null) });
  lease.acquire();
  try { assert.equal(JSON.parse(fs.readFileSync(f.lock, 'utf8')).startTime, '4242'); }
  finally { lease.release(); }
});

test('the default start time reader works on Linux and is null elsewhere', () => {
  const { processStartTime } = require('../../src/services/job-execution-lease');
  const value = processStartTime(process.pid);
  if (process.platform === 'linux') assert.match(value, /^\d+$/);
  else assert.equal(value, null);
  assert.equal(processStartTime(2 ** 31 - 2), null);
});
