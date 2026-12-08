'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const LINUX_LISTENER_PROCESS_EVIDENCE = 'linux-procfs-exact-listener-v1';
const LINUX_PROCESS_EVIDENCE = 'linux-procfs-exact-process-v1';
const LINUX_PROCESS_GUARD_PATH = '/usr/local/bin/chimera-process-guard';
const REQUIRED_NAMESPACES = Object.freeze(['net', 'pid', 'mnt']);

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const descriptor = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  try {
    for (;;) {
      const length = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (!length) break;
      hash.update(buffer.subarray(0, length));
    }
  } finally { fs.closeSync(descriptor); }
  return hash.digest('hex');
}

function parseProcNetListeners(contents, port, family) {
  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65_535) return [];
  const expectedPort = numericPort.toString(16).toUpperCase().padStart(4, '0');
  const listeners = [];
  for (const line of String(contents || '').split(/\r?\n/).slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10 || fields[3] !== '0A') continue;
    const local = String(fields[1] || '').split(':');
    if (local.length !== 2 || local[1].toUpperCase() !== expectedPort) continue;
    const addressHex = local[0].toUpperCase();
    const inode = String(fields[9] || '');
    if (!/^[A-F0-9]+$/.test(addressHex) || !/^[0-9]+$/.test(inode)) continue;
    listeners.push({ family, addressHex, port: numericPort, inode });
  }
  return listeners;
}

function parseProcStartTimeTicks(contents) {
  const value = String(contents || '');
  const closingParen = value.lastIndexOf(')');
  if (closingParen < 0) return null;
  const fields = value.slice(closingParen + 1).trim().split(/\s+/);
  const ticks = fields[19];
  return /^[0-9]+$/.test(String(ticks || '')) ? String(ticks) : null;
}

function sameLinuxProcessIdentity(left, right) {
  if (!left || !right) return false;
  const scalarFields = [
    'bootId', 'pid', 'startTimeTicks', 'exePath', 'exeDev', 'exeIno',
    'sha256', 'uid', 'cgroup',
  ];
  if (scalarFields.some(field => String(left[field]) !== String(right[field]))) return false;
  return REQUIRED_NAMESPACES.every(name => String(left.namespaces?.[name] || '') === String(right.namespaces?.[name] || ''));
}

function sameLinuxListenerProcess(left, right) {
  return left?.evidence === LINUX_LISTENER_PROCESS_EVIDENCE
    && right?.evidence === LINUX_LISTENER_PROCESS_EVIDENCE
    && String(left?.socketInode || '') === String(right?.socketInode || '')
    && sameLinuxProcessIdentity(left, right);
}

function verifyLinuxProcessGuard({
  guardPath = LINUX_PROCESS_GUARD_PATH,
  fsImpl = fs,
  platform = process.platform,
} = {}) {
  if (platform !== 'linux') return { verified: false, reason: 'process-guard-unsupported' };
  const resolved = path.resolve(String(guardPath || ''));
  try {
    const linkStat = fsImpl.lstatSync(resolved);
    if (linkStat.isSymbolicLink()) return { verified: false, reason: 'process-guard-symlink-unsafe', path: resolved };
    if (!linkStat.isFile()) return { verified: false, reason: 'process-guard-not-file', path: resolved };
    const stat = fsImpl.statSync(resolved);
    if (!stat.isFile()) return { verified: false, reason: 'process-guard-not-file', path: resolved };
    if (Number(stat.uid) !== 0 || (Number(stat.mode) & 0o022) !== 0) {
      return { verified: false, reason: 'process-guard-permissions-unsafe', path: resolved };
    }
    fsImpl.accessSync(resolved, fs.constants.X_OK);
    return { verified: true, path: resolved };
  } catch (_) { return { verified: false, reason: 'process-guard-unavailable', path: resolved }; }
}

function namespaceInode(value) {
  return /^[a-z]+:\[([0-9]+)\]$/.exec(String(value || ''))?.[1] || null;
}

function createPidfdProcessTerminator({
  guardPath = LINUX_PROCESS_GUARD_PATH,
  platform = process.platform,
  execFileImpl = execFile,
  verifyGuard = () => verifyLinuxProcessGuard({ guardPath, platform }),
  gracefulTimeoutMs = 1_500,
} = {}) {
  if (!Number.isSafeInteger(gracefulTimeoutMs) || gracefulTimeoutMs < 100 || gracefulTimeoutMs > 10_000) {
    throw new TypeError('The pidfd graceful timeout must be an integer between 100 and 10000 milliseconds.');
  }
  return async function terminatePidfdProcess(identity) {
    if (platform !== 'linux') return { terminated: false, identityGone: false, reason: 'pidfd-unsupported' };
    const pid = Number(identity?.pid);
    const startTimeTicks = String(identity?.startTimeTicks || '');
    const exeDev = String(identity?.exeDev || '');
    const exeIno = String(identity?.exeIno || '');
    const uid = Number(identity?.uid);
    const namespaces = REQUIRED_NAMESPACES.map(name => namespaceInode(identity?.namespaces?.[name]));
    if (![LINUX_LISTENER_PROCESS_EVIDENCE, LINUX_PROCESS_EVIDENCE].includes(identity?.evidence)
        || !Number.isSafeInteger(pid) || pid <= 0
        || !/^[0-9]+$/.test(startTimeTicks) || !/^[0-9]+$/.test(exeDev) || !/^[0-9]+$/.test(exeIno)
        || !Number.isSafeInteger(uid) || uid < 0 || namespaces.some(value => !value)) {
      return { terminated: false, identityGone: false, reason: 'pidfd-identity-invalid' };
    }
    const guard = verifyGuard();
    if (!guard?.verified) return { terminated: false, identityGone: false, reason: guard?.reason || 'process-guard-unavailable' };
    const args = [
      '--terminate', String(pid), startTimeTicks, exeDev, exeIno, String(uid),
      ...namespaces,
      String(gracefulTimeoutMs),
    ];
    const execution = await new Promise(resolve => {
      execFileImpl(String(guard.path || guardPath), args, {
        shell: false,
        windowsHide: true,
        timeout: Math.max(5_000, gracefulTimeoutMs + 2_500),
        maxBuffer: 64 * 1024,
      }, (error, stdout) => resolve({ error, stdout: String(stdout || '') }));
    });
    let reported = null;
    try { reported = JSON.parse(execution.stdout); }
    catch (_) { reported = null; }
    if (execution.error) {
      const reason = /^[a-z0-9-]{1,80}$/.test(String(reported?.reason || ''))
        ? String(reported.reason)
        : 'pidfd-helper-failed';
      return { terminated: false, identityGone: false, reason };
    }
    if (reported?.terminated !== true || reported.identityGone !== true) {
      return { terminated: false, identityGone: false, reason: 'pidfd-exit-unproven' };
    }
    return { terminated: true, identityGone: true, forced: reported.forced === true };
  };
}

function createLinuxProcessInspector({
  fsImpl = fs,
  hashFile = sha256File,
  platform = process.platform,
  currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null),
  procRoot = '/proc',
} = {}) {
  const procPath = (...parts) => path.posix.join(procRoot.replace(/\\/g, '/'), ...parts.map(String));
  const readText = filePath => String(fsImpl.readFileSync(filePath, 'utf8'));
  const readOptional = filePath => {
    try { return readText(filePath); }
    catch (_) { return null; }
  };
  const readNamespace = (processName, namespace) => {
    try { return String(fsImpl.readlinkSync(procPath(processName, 'ns', namespace))); }
    catch (_) { return null; }
  };

  return async function inspectLinuxProcess({ pid, enginePath, expectedSha256 } = {}) {
    if (platform !== 'linux') return { verified: false, reason: 'process-provenance-unsupported' };
    const numericPid = Number(pid);
    if (!Number.isSafeInteger(numericPid) || numericPid <= 0) return { verified: false, reason: 'process-pid-invalid' };
    const pidText = String(numericPid);
    const expectedHash = String(expectedSha256 || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) return { verified: false, reason: 'expected-process-hash-invalid' };
    let expectedPath;
    try { expectedPath = fsImpl.realpathSync(path.resolve(String(enginePath || ''))); }
    catch (_) { return { verified: false, reason: 'expected-process-path-unavailable' }; }
    const processRoot = procPath(pidText);

    let ownerStat;
    try { ownerStat = fsImpl.statSync(processRoot); }
    catch (_) { return { verified: false, reason: 'process-owner-unavailable', pid: numericPid }; }
    const expectedUid = Number(currentUid());
    const uid = Number(ownerStat.uid);
    if (!Number.isSafeInteger(expectedUid) || !Number.isSafeInteger(uid) || uid !== expectedUid) {
      return { verified: false, reason: 'process-owner-uid-mismatch', pid: numericPid, uid };
    }

    const namespaces = {};
    for (const name of REQUIRED_NAMESPACES) {
      const own = readNamespace('self', name);
      const target = readNamespace(pidText, name);
      if (!own || !target || own !== target) return { verified: false, reason: 'process-owner-namespace-mismatch', pid: numericPid, namespace: name };
      namespaces[name] = target;
    }
    const ownCgroup = readOptional(procPath('self', 'cgroup'))?.trim();
    const targetCgroup = readOptional(procPath(pidText, 'cgroup'))?.trim();
    if (!ownCgroup || !targetCgroup || ownCgroup !== targetCgroup) {
      return { verified: false, reason: 'process-owner-cgroup-mismatch', pid: numericPid };
    }

    let exeLink;
    try { exeLink = String(fsImpl.readlinkSync(procPath(pidText, 'exe'))); }
    catch (_) { return { verified: false, reason: 'process-executable-unavailable', pid: numericPid }; }
    if (exeLink.endsWith(' (deleted)')) return { verified: false, reason: 'process-executable-deleted', pid: numericPid };
    let exePath;
    try { exePath = fsImpl.realpathSync(procPath(pidText, 'exe')); }
    catch (_) { return { verified: false, reason: 'process-executable-unavailable', pid: numericPid }; }
    if (exePath !== expectedPath) return { verified: false, reason: 'process-executable-path-mismatch', pid: numericPid, exePath };

    const cmdline = readOptional(procPath(pidText, 'cmdline'));
    const argv = String(cmdline || '').split('\0').filter(Boolean);
    let argv0;
    try { argv0 = argv[0] ? fsImpl.realpathSync(path.resolve(argv[0])) : null; }
    catch (_) { argv0 = null; }
    if (argv.length !== 1 || argv0 !== expectedPath) return { verified: false, reason: 'process-command-line-mismatch', pid: numericPid };

    const startTimeTicks = parseProcStartTimeTicks(readOptional(procPath(pidText, 'stat')));
    if (!startTimeTicks) return { verified: false, reason: 'process-start-time-unavailable', pid: numericPid };
    const bootId = String(readOptional(procPath('sys', 'kernel', 'random', 'boot_id')) || '').trim().toLowerCase();
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(bootId)) {
      return { verified: false, reason: 'process-boot-identity-unavailable', pid: numericPid };
    }

    let expectedFileStat;
    let executableStat;
    try {
      expectedFileStat = fsImpl.statSync(expectedPath, { bigint: true });
      executableStat = fsImpl.statSync(procPath(pidText, 'exe'), { bigint: true });
    } catch (_) { return { verified: false, reason: 'process-executable-stat-unavailable', pid: numericPid }; }
    const exeDev = String(executableStat.dev);
    const exeIno = String(executableStat.ino);
    if (String(expectedFileStat.dev) !== exeDev || String(expectedFileStat.ino) !== exeIno) {
      return { verified: false, reason: 'process-executable-inode-mismatch', pid: numericPid };
    }
    let sha256;
    try { sha256 = String(hashFile(procPath(pidText, 'exe'))).toLowerCase(); }
    catch (_) { return { verified: false, reason: 'process-executable-hash-unavailable', pid: numericPid }; }
    if (sha256 !== expectedHash) return { verified: false, reason: 'process-executable-hash-mismatch', pid: numericPid, sha256 };

    return Object.freeze({
      verified: true,
      bootId,
      pid: numericPid,
      startTimeTicks,
      exePath: expectedPath,
      exeDev,
      exeIno,
      sha256,
      uid,
      namespaces: Object.freeze(namespaces),
      cgroup: targetCgroup,
      evidence: LINUX_PROCESS_EVIDENCE,
    });
  };
}

function createLinuxListenerProcessInspector({
  fsImpl = fs,
  hashFile = sha256File,
  platform = process.platform,
  currentUid = () => (typeof process.getuid === 'function' ? process.getuid() : null),
  procRoot = '/proc',
} = {}) {
  const procPath = (...parts) => path.posix.join(procRoot.replace(/\\/g, '/'), ...parts.map(String));
  const readText = filePath => String(fsImpl.readFileSync(filePath, 'utf8'));
  const readOptional = filePath => {
    try { return readText(filePath); }
    catch (_) { return null; }
  };
  const readNamespace = (processName, namespace) => {
    try { return String(fsImpl.readlinkSync(procPath(processName, 'ns', namespace))); }
    catch (_) { return null; }
  };

  return async function inspectLinuxListenerProcess({ host, port, enginePath, expectedSha256 } = {}) {
    if (platform !== 'linux') return { verified: false, reason: 'process-provenance-unsupported' };
    if (host !== '127.0.0.1') return { verified: false, reason: 'listener-origin-mismatch' };
    const expectedHash = String(expectedSha256 || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) return { verified: false, reason: 'expected-process-hash-invalid' };
    let expectedPath;
    try { expectedPath = fsImpl.realpathSync(path.resolve(String(enginePath || ''))); }
    catch (_) { return { verified: false, reason: 'expected-process-path-unavailable' }; }

    const tcp = readOptional(procPath('net', 'tcp'));
    const tcp6 = readOptional(procPath('net', 'tcp6'));
    if (tcp == null && tcp6 == null) return { verified: false, reason: 'listener-table-unavailable' };
    const listeners = [
      ...parseProcNetListeners(tcp, port, 'ipv4'),
      ...parseProcNetListeners(tcp6, port, 'ipv6'),
    ];
    if (listeners.length !== 1) return {
      verified: false,
      reason: listeners.length ? 'listener-count-ambiguous' : 'listener-not-found',
      listenerCount: listeners.length,
    };
    const listener = listeners[0];
    // Exact revision ec0e5c4 binds IPv4 wildcard and applies its route-level
    // loopback guard itself. Any other bind shape is a different runtime contract.
    if (listener.family !== 'ipv4' || listener.addressHex !== '00000000') {
      return { verified: false, reason: 'listener-bind-mismatch', family: listener.family, addressHex: listener.addressHex };
    }

    let entries;
    try { entries = fsImpl.readdirSync(procRoot, { withFileTypes: true }); }
    catch (_) { return { verified: false, reason: 'process-table-unavailable' }; }
    const owners = new Set();
    for (const entry of entries) {
      if (!entry?.isDirectory?.() || !/^[1-9][0-9]*$/.test(String(entry.name))) continue;
      const pid = String(entry.name);
      let descriptors;
      try { descriptors = fsImpl.readdirSync(procPath(pid, 'fd')); }
      catch (_) { continue; }
      for (const descriptor of descriptors) {
        try {
          if (String(fsImpl.readlinkSync(procPath(pid, 'fd', descriptor))) === `socket:[${listener.inode}]`) {
            owners.add(pid);
            break;
          }
        } catch (_) { /* Descriptor closed while the read-only sample was taken. */ }
      }
    }
    if (owners.size !== 1) return {
      verified: false,
      reason: owners.size ? 'listener-owner-ambiguous' : 'listener-owner-not-found',
      ownerCount: owners.size,
    };
    const pidText = [...owners][0];
    const pid = Number(pidText);
    const processRoot = procPath(pidText);

    let ownerStat;
    try { ownerStat = fsImpl.statSync(processRoot); }
    catch (_) { return { verified: false, reason: 'listener-owner-unavailable', pid }; }
    const expectedUid = Number(currentUid());
    const uid = Number(ownerStat.uid);
    if (!Number.isSafeInteger(expectedUid) || !Number.isSafeInteger(uid) || uid !== expectedUid) {
      return { verified: false, reason: 'listener-owner-uid-mismatch', pid, uid };
    }

    const namespaces = {};
    for (const name of REQUIRED_NAMESPACES) {
      const own = readNamespace('self', name);
      const target = readNamespace(pidText, name);
      if (!own || !target || own !== target) return { verified: false, reason: 'listener-owner-namespace-mismatch', pid, namespace: name };
      namespaces[name] = target;
    }
    const ownCgroup = readOptional(procPath('self', 'cgroup'))?.trim();
    const targetCgroup = readOptional(procPath(pidText, 'cgroup'))?.trim();
    if (!ownCgroup || !targetCgroup || ownCgroup !== targetCgroup) {
      return { verified: false, reason: 'listener-owner-cgroup-mismatch', pid };
    }

    let exeLink;
    try { exeLink = String(fsImpl.readlinkSync(procPath(pidText, 'exe'))); }
    catch (_) { return { verified: false, reason: 'listener-executable-unavailable', pid }; }
    if (exeLink.endsWith(' (deleted)')) return { verified: false, reason: 'listener-executable-deleted', pid };
    let exePath;
    try { exePath = fsImpl.realpathSync(procPath(pidText, 'exe')); }
    catch (_) { return { verified: false, reason: 'listener-executable-unavailable', pid }; }
    if (exePath !== expectedPath) return { verified: false, reason: 'listener-executable-path-mismatch', pid, exePath };

    const cmdline = readOptional(procPath(pidText, 'cmdline'));
    const argv = String(cmdline || '').split('\0').filter(Boolean);
    let argv0;
    try { argv0 = argv[0] ? fsImpl.realpathSync(path.resolve(argv[0])) : null; }
    catch (_) { argv0 = null; }
    if (argv.length !== 1 || argv0 !== expectedPath) return { verified: false, reason: 'listener-command-line-mismatch', pid };

    const startTimeTicks = parseProcStartTimeTicks(readOptional(procPath(pidText, 'stat')));
    if (!startTimeTicks) return { verified: false, reason: 'listener-start-time-unavailable', pid };
    const bootId = String(readOptional(procPath('sys', 'kernel', 'random', 'boot_id')) || '').trim().toLowerCase();
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(bootId)) {
      return { verified: false, reason: 'listener-boot-identity-unavailable', pid };
    }

    let expectedFileStat;
    let executableStat;
    try {
      expectedFileStat = fsImpl.statSync(expectedPath, { bigint: true });
      executableStat = fsImpl.statSync(procPath(pidText, 'exe'), { bigint: true });
    } catch (_) { return { verified: false, reason: 'listener-executable-stat-unavailable', pid }; }
    const exeDev = String(executableStat.dev);
    const exeIno = String(executableStat.ino);
    if (String(expectedFileStat.dev) !== exeDev || String(expectedFileStat.ino) !== exeIno) {
      return { verified: false, reason: 'listener-executable-inode-mismatch', pid };
    }
    let sha256;
    try { sha256 = String(hashFile(procPath(pidText, 'exe'))).toLowerCase(); }
    catch (_) { return { verified: false, reason: 'listener-executable-hash-unavailable', pid }; }
    if (sha256 !== expectedHash) return { verified: false, reason: 'listener-executable-hash-mismatch', pid, sha256 };

    return Object.freeze({
      verified: true,
      bootId,
      pid,
      startTimeTicks,
      socketInode: listener.inode,
      exePath: expectedPath,
      exeDev,
      exeIno,
      sha256,
      uid,
      namespaces: Object.freeze(namespaces),
      cgroup: targetCgroup,
      evidence: LINUX_LISTENER_PROCESS_EVIDENCE,
    });
  };
}

module.exports = {
  LINUX_LISTENER_PROCESS_EVIDENCE,
  LINUX_PROCESS_EVIDENCE,
  LINUX_PROCESS_GUARD_PATH,
  createPidfdProcessTerminator,
  createLinuxListenerProcessInspector,
  createLinuxProcessInspector,
  parseProcNetListeners,
  parseProcStartTimeTicks,
  sameLinuxListenerProcess,
  sameLinuxProcessIdentity,
  verifyLinuxProcessGuard,
};
