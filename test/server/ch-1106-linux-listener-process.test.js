'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  LINUX_LISTENER_PROCESS_EVIDENCE,
  LINUX_PROCESS_EVIDENCE,
  createPidfdProcessTerminator,
  createLinuxListenerProcessInspector,
  createLinuxProcessInspector,
  parseProcNetListeners,
  sameLinuxListenerProcess,
  sameLinuxProcessIdentity,
  verifyLinuxProcessGuard,
} = require('../../src/services/linux-listener-process');

const ENGINE_BYTES = Buffer.from('exact-engine');
const ENGINE_SHA256 = crypto.createHash('sha256').update(ENGINE_BYTES).digest('hex');
const BOOT_ID = '11111111-2222-4333-8444-555555555555';
const SELF_NAMESPACES = Object.freeze({
  net: 'net:[4026533001]',
  pid: 'pid:[4026533002]',
  mnt: 'mnt:[4026533003]',
});

function procStat(pid = 4242, startTimeTicks = '123456') {
  const afterCommand = ['S', ...Array(18).fill('0'), String(startTimeTicks), ...Array(20).fill('0')];
  return `${pid} (engine worker) ${afterCommand.join(' ')}`;
}

function tcpLine({ address = '00000000', port = '4AA9', state = '0A', inode = '555', uid = '10001' } = {}) {
  return `  0: ${address}:${port} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000 ${uid} 0 ${inode} 1 0000000000000000 100 0 0 10 0`;
}

function fakeProcfs(overrides = {}) {
  const enginePath = path.resolve('fixtures/ps5upload-engine-static');
  const pid = String(overrides.pid || 4242);
  const listenerInode = String(overrides.listenerInode || '555');
  const pids = overrides.pids || [pid];
  const ownerPids = overrides.ownerPids || [pid];
  const selfNamespaces = { ...SELF_NAMESPACES, ...(overrides.selfNamespaces || {}) };
  const targetNamespaces = { ...SELF_NAMESPACES, ...(overrides.targetNamespaces || {}) };
  const selfCgroup = overrides.selfCgroup || '0::/docker/chimera\n';
  const targetCgroup = overrides.targetCgroup || selfCgroup;
  const tcp = overrides.tcp ?? `sl local_address rem_address st tx_queue tr tm->when retrnsmt uid timeout inode\n${tcpLine({
    address: overrides.address,
    state: overrides.state,
    inode: listenerInode,
  })}\n`;
  const tcp6 = overrides.tcp6 ?? 'sl local_address rem_address st tx_queue tr tm->when retrnsmt uid timeout inode\n';
  const fdTargets = overrides.fdTargets || Object.fromEntries(ownerPids.map(owner => [`/proc/${owner}/fd/7`, `socket:[${listenerInode}]`]));
  const reads = new Map([
    ['/proc/net/tcp', tcp],
    ['/proc/net/tcp6', tcp6],
    ['/proc/sys/kernel/random/boot_id', `${overrides.bootId || BOOT_ID}\n`],
    ['/proc/self/cgroup', selfCgroup],
    [`/proc/${pid}/cgroup`, targetCgroup],
    [`/proc/${pid}/stat`, overrides.stat ?? procStat(Number(pid), overrides.startTimeTicks || '123456')],
    [`/proc/${pid}/cmdline`, overrides.cmdline ?? `${enginePath}\0`],
  ]);
  const links = new Map([
    ['/proc/self/ns/net', selfNamespaces.net],
    ['/proc/self/ns/pid', selfNamespaces.pid],
    ['/proc/self/ns/mnt', selfNamespaces.mnt],
    [`/proc/${pid}/ns/net`, targetNamespaces.net],
    [`/proc/${pid}/ns/pid`, targetNamespaces.pid],
    [`/proc/${pid}/ns/mnt`, targetNamespaces.mnt],
    [`/proc/${pid}/exe`, overrides.exeLink || enginePath],
    ...Object.entries(fdTargets),
  ]);
  const fsImpl = {
    readFileSync(filePath) {
      const key = String(filePath);
      if (!reads.has(key)) throw Object.assign(new Error(`missing ${key}`), { code: 'ENOENT' });
      return reads.get(key);
    },
    readlinkSync(filePath) {
      const key = String(filePath);
      if (!links.has(key)) throw Object.assign(new Error(`missing ${key}`), { code: 'ENOENT' });
      return links.get(key);
    },
    readdirSync(filePath, options) {
      const key = String(filePath);
      if (key === '/proc' && options?.withFileTypes) return pids.map(name => ({ name, isDirectory: () => true }));
      const owner = /^\/proc\/([0-9]+)\/fd$/.exec(key)?.[1];
      if (owner) return ownerPids.includes(owner) ? ['7'] : [];
      throw Object.assign(new Error(`missing ${key}`), { code: 'ENOENT' });
    },
    realpathSync(filePath) {
      const key = String(filePath);
      if (key === enginePath || key === `/proc/${pid}/exe`) return overrides.exeRealPath || enginePath;
      throw Object.assign(new Error(`missing ${key}`), { code: 'ENOENT' });
    },
    statSync(filePath, options) {
      const key = String(filePath);
      if (key === `/proc/${pid}`) return { uid: overrides.uid ?? 10001 };
      if (key === enginePath || key === `/proc/${pid}/exe`) {
        return options?.bigint
          ? { dev: BigInt(overrides.exeDev || 11), ino: BigInt(overrides.exeIno || 22) }
          : { dev: Number(overrides.exeDev || 11), ino: Number(overrides.exeIno || 22) };
      }
      throw Object.assign(new Error(`missing ${key}`), { code: 'ENOENT' });
    },
  };
  const processInspectorOptions = {
    fsImpl,
    platform: 'linux',
    currentUid: () => 10001,
    hashFile: () => overrides.sha256 || ENGINE_SHA256,
    procRoot: '/proc',
  };
  return {
    enginePath,
    inspect: createLinuxListenerProcessInspector(processInspectorOptions),
    inspectProcess: createLinuxProcessInspector(processInspectorOptions),
  };
}

test('proc-net parser keeps exact listener address, port and inode evidence', () => {
  const parsed = parseProcNetListeners(`header\n${tcpLine()}\n${tcpLine({ port: '4AAA', inode: '556' })}\n${tcpLine({ state: '01', inode: '557' })}\n`, 19113, 'ipv4');
  assert.deepEqual(parsed, [{ family: 'ipv4', addressHex: '00000000', port: 19113, inode: '555' }]);
});

test('exact upstream wildcard listener is bound to one same-namespace immutable process', async () => {
  const { inspect, enginePath } = fakeProcfs();
  const result = await inspect({ host: '127.0.0.1', port: 19113, enginePath, expectedSha256: ENGINE_SHA256 });
  assert.deepEqual(result, {
    verified: true,
    bootId: BOOT_ID,
    pid: 4242,
    startTimeTicks: '123456',
    socketInode: '555',
    exePath: enginePath,
    exeDev: '11',
    exeIno: '22',
    sha256: ENGINE_SHA256,
    uid: 10001,
    namespaces: SELF_NAMESPACES,
    cgroup: '0::/docker/chimera',
    evidence: LINUX_LISTENER_PROCESS_EVIDENCE,
  });
});

test('exact spawned PID identity is provable before the engine opens a listener', async () => {
  const { inspectProcess, enginePath } = fakeProcfs({ tcp: 'header\n' });
  const result = await inspectProcess({ pid: 4242, enginePath, expectedSha256: ENGINE_SHA256 });
  assert.deepEqual(result, {
    verified: true,
    bootId: BOOT_ID,
    pid: 4242,
    startTimeTicks: '123456',
    exePath: enginePath,
    exeDev: '11',
    exeIno: '22',
    sha256: ENGINE_SHA256,
    uid: 10001,
    namespaces: SELF_NAMESPACES,
    cgroup: '0::/docker/chimera',
    evidence: LINUX_PROCESS_EVIDENCE,
  });
});

test('listener inspection rejects address, ownership and namespace ambiguity', async t => {
  const cases = [
    ['loopback bind differs from the pinned upstream contract', { address: '0100007F' }, 'listener-bind-mismatch'],
    ['IPv6 wildcard differs from the pinned upstream contract', { tcp: 'header\n', tcp6: `header\n${tcpLine({ address: '00000000000000000000000000000000' })}\n` }, 'listener-bind-mismatch'],
    ['multiple listener inodes are ambiguous', { tcp6: `header\n${tcpLine({ address: '00000000000000000000000000000000', inode: '556' })}\n` }, 'listener-count-ambiguous'],
    ['multiple owning processes are ambiguous', { pids: ['4242', '5252'], ownerPids: ['4242', '5252'] }, 'listener-owner-ambiguous'],
    ['different network namespace is rejected', { targetNamespaces: { net: 'net:[999]' } }, 'listener-owner-namespace-mismatch'],
    ['different cgroup is rejected', { targetCgroup: '0::/docker/other\n' }, 'listener-owner-cgroup-mismatch'],
  ];
  for (const [name, options, reason] of cases) await t.test(name, async () => {
    const { inspect, enginePath } = fakeProcfs(options);
    const result = await inspect({ host: '127.0.0.1', port: 19113, enginePath, expectedSha256: ENGINE_SHA256 });
    assert.equal(result.verified, false);
    assert.equal(result.reason, reason);
  });
});

test('listener inspection rejects mutable or mismatched process identity', async t => {
  const cases = [
    ['uid mismatch', { uid: 10002 }, 'listener-owner-uid-mismatch'],
    ['deleted executable', { exeLink: `${path.resolve('fixtures/ps5upload-engine-static')} (deleted)` }, 'listener-executable-deleted'],
    ['command line mismatch', { cmdline: `${path.resolve('fixtures/other-engine')}\0` }, 'listener-command-line-mismatch'],
    ['malformed start time', { stat: '4242 (engine worker) S 0 0' }, 'listener-start-time-unavailable'],
    ['executable hash mismatch', { sha256: 'f'.repeat(64) }, 'listener-executable-hash-mismatch'],
  ];
  for (const [name, options, reason] of cases) await t.test(name, async () => {
    const { inspect, enginePath } = fakeProcfs(options);
    const result = await inspect({ host: '127.0.0.1', port: 19113, enginePath, expectedSha256: ENGINE_SHA256 });
    assert.equal(result.verified, false);
    assert.equal(result.reason, reason);
  });
});

test('full process identity comparison detects every termination-relevant field drift', () => {
  const base = {
    bootId: BOOT_ID, pid: 4242, startTimeTicks: '123456', socketInode: '555', exePath: '/engine',
    exeDev: '11', exeIno: '22', sha256: ENGINE_SHA256, uid: 10001, namespaces: SELF_NAMESPACES,
    cgroup: '0::/docker/chimera', evidence: LINUX_LISTENER_PROCESS_EVIDENCE,
  };
  assert.equal(sameLinuxListenerProcess(base, { ...base }), true);
  assert.equal(sameLinuxProcessIdentity(base, { ...base, socketInode: '999', evidence: LINUX_PROCESS_EVIDENCE }), true);
  for (const [field, value] of [['bootId', 'other'], ['pid', 5252], ['startTimeTicks', '9'], ['socketInode', '8'], ['exePath', '/other'], ['exeDev', '9'], ['exeIno', '9'], ['sha256', 'a'.repeat(64)], ['uid', 10002], ['cgroup', 'other'], ['evidence', 'other']]) {
    assert.equal(sameLinuxListenerProcess(base, { ...base, [field]: value }), false, field);
  }
  assert.equal(sameLinuxListenerProcess(base, { ...base, namespaces: { ...SELF_NAMESPACES, net: 'net:[9]' } }), false);
});

test('pidfd terminator passes the exact sampled generation and accepts only exit proof', async () => {
  const calls = [];
  const terminate = createPidfdProcessTerminator({
    platform: 'linux',
    guardPath: '/usr/local/bin/chimera-process-guard',
    verifyGuard: () => ({ verified: true }),
    execFileImpl(command, args, options, callback) {
      calls.push({ command, args, options });
      callback(null, JSON.stringify({ terminated: true, identityGone: true, forced: false }), '');
    },
  });
  const result = await terminate({
    bootId: BOOT_ID, pid: 4242, startTimeTicks: '123456', socketInode: '555', exePath: '/engine',
    exeDev: '11', exeIno: '22', sha256: ENGINE_SHA256, uid: 10001, namespaces: SELF_NAMESPACES,
    cgroup: '0::/docker/chimera', evidence: LINUX_LISTENER_PROCESS_EVIDENCE,
  });
  assert.deepEqual(result, { terminated: true, identityGone: true, forced: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, '/usr/local/bin/chimera-process-guard');
  assert.deepEqual(calls[0].args, [
    '--terminate', '4242', '123456', '11', '22', '10001',
    '4026533001', '4026533002', '4026533003', '1500',
  ]);
  assert.equal(calls[0].options.shell, false);
  assert.deepEqual(await terminate({
    bootId: BOOT_ID, pid: 4242, startTimeTicks: '123456', exePath: '/engine',
    exeDev: '11', exeIno: '22', sha256: ENGINE_SHA256, uid: 10001, namespaces: SELF_NAMESPACES,
    cgroup: '0::/docker/chimera', evidence: LINUX_PROCESS_EVIDENCE,
  }), { terminated: true, identityGone: true, forced: false });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args, calls[0].args);
});

test('pidfd terminator fails closed on helper error or incomplete exit proof', async t => {
  const identity = {
    pid: 4242, startTimeTicks: '123456', exeDev: '11', exeIno: '22', uid: 10001,
    namespaces: SELF_NAMESPACES, evidence: LINUX_LISTENER_PROCESS_EVIDENCE,
  };
  await t.test('helper error', async () => {
    const terminate = createPidfdProcessTerminator({
      platform: 'linux', verifyGuard: () => ({ verified: true }),
      execFileImpl(_command, _args, _options, callback) { callback(new Error('blocked'), '', ''); },
    });
    assert.deepEqual(await terminate(identity), { terminated: false, identityGone: false, reason: 'pidfd-helper-failed' });
  });
  await t.test('incomplete proof', async () => {
    const terminate = createPidfdProcessTerminator({
      platform: 'linux', verifyGuard: () => ({ verified: true }),
      execFileImpl(_command, _args, _options, callback) {
        callback(null, JSON.stringify({ terminated: true, identityGone: false }), '');
      },
    });
    assert.deepEqual(await terminate(identity), { terminated: false, identityGone: false, reason: 'pidfd-exit-unproven' });
  });
});

test('pidfd terminator rejects an unbounded timeout before any helper execution', () => {
  for (const gracefulTimeoutMs of [-1, 0, 99, 10_001, 1.5, Number.NaN]) {
    assert.throws(
      () => createPidfdProcessTerminator({ gracefulTimeoutMs }),
      /graceful timeout/i,
    );
  }
});

test('process guard verifier rejects links, non-root ownership and writable binaries', () => {
  function verify({ symbolic = false, uid = 0, mode = 0o100555 } = {}) {
    return verifyLinuxProcessGuard({
      platform: 'linux',
      guardPath: '/usr/local/bin/chimera-process-guard',
      fsImpl: {
        lstatSync: () => ({ isFile: () => !symbolic, isSymbolicLink: () => symbolic }),
        statSync: () => ({ isFile: () => true, uid, mode }),
        accessSync() {},
      },
    });
  }
  assert.equal(verify({ symbolic: true }).reason, 'process-guard-symlink-unsafe');
  assert.equal(verify({ uid: 10001 }).reason, 'process-guard-permissions-unsafe');
  assert.equal(verify({ mode: 0o100575 }).reason, 'process-guard-permissions-unsafe');
  assert.equal(verify().verified, true);
});

test('container process guard uses one pidfd for validated graceful termination only', () => {
  const source = fs.readFileSync('tools/chimera-process-guard.c', 'utf8');
  const dockerfile = fs.readFileSync('Dockerfile', 'utf8');
  assert.match(source, /SYS_pidfd_open/);
  assert.match(source, /SYS_pidfd_send_signal/);
  assert.match(source, /PR_SET_PDEATHSIG/);
  assert.match(source, /pidfd_send\(pid_fd, SIGTERM\)[\s\S]*wait_for_exit/);
  assert.doesNotMatch(source, /pidfd_send\(pid_fd, SIGKILL\)/);
  assert.match(source, /start_time_ticks/);
  assert.match(source, /st_dev[\s\S]*st_ino/);
  assert.match(source, /ns\/net[\s\S]*ns\/pid[\s\S]*ns\/mnt/);
  assert.match(source, /reopened_process_fd/);
  assert.match(source, /CLOCK_MONOTONIC/);
  assert.match(dockerfile, /chimera-process-guard\.c/);
  assert.match(dockerfile, /chmod 0555 \/usr\/local\/bin\/chimera-process-guard/);
});
