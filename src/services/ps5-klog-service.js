'use strict';

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const SEVERITIES = new Set(['debug', 'info', 'warn', 'error']);
const PS5_KLOG_RUNTIME = Object.freeze({
  provider: 'ps5-payload-dev/klogsrv',
  protocol: 'tcp-readonly',
  port: 9081,
  firmware: '9.60',
});
const PS5_SYSTEM_SOFTWARE_BY_BUILD = Object.freeze({
  J03308751: '9.600.004',
});

function boundedInteger(value, fallback, minimum, maximum) {
  const number = Number(value);
  return Number.isInteger(number) ? Math.min(maximum, Math.max(minimum, number)) : fallback;
}

function cleanLine(value) {
  return String(value == null ? '' : value)
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\b(authorization|password|passwd|token|secret|api[_-]?key|cookie)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .trim()
    .slice(0, 8_192);
}

function parseFirmwareIdentity(value) {
  const text = String(value || '');
  const observedSystemSoftwareVersion = text.match(/\b9\.600\.004\b/)?.[0] || null;
  const buildIdentity = text.match(/\bJ03308751\b/i)?.[0]?.toUpperCase() || null;
  const mappedSystemSoftwareVersion = buildIdentity ? PS5_SYSTEM_SOFTWARE_BY_BUILD[buildIdentity] || null : null;
  const systemSoftwareVersion = observedSystemSoftwareVersion || mappedSystemSoftwareVersion;
  const versionConsistent = Boolean(
    mappedSystemSoftwareVersion
    && (!observedSystemSoftwareVersion || observedSystemSoftwareVersion === mappedSystemSoftwareVersion),
  );
  return {
    systemSoftwareVersion,
    systemSoftwareEvidence: observedSystemSoftwareVersion ? 'direct-version-line' : mappedSystemSoftwareVersion ? 'pinned-build-map' : null,
    normalizedFirmware: systemSoftwareVersion ? '9.60' : null,
    buildIdentity,
    exact: versionConsistent && systemSoftwareVersion === '9.600.004' && buildIdentity === 'J03308751',
  };
}

function severityFor(line) {
  if (/\b(panic|fatal|assert|error|failed|fault|crash)\b/i.test(line)) return 'error';
  if (/\b(warn(?:ing)?|timeout|retry|denied|corrupt)\b/i.test(line)) return 'warn';
  if (/\b(debug|trace)\b/i.test(line)) return 'debug';
  return 'info';
}

function createPs5KlogService({ settings, paths, logger, broadcast = () => {}, socketFactory = options => net.createConnection(options) } = {}) {
  if (!settings || !paths?.logs) throw new Error('PS5 klog-service vereist settings en een logmap.');
  fs.mkdirSync(paths.logs, { recursive: true, mode: 0o750 });
  const file = path.join(paths.logs, 'ps5-klog.jsonl');
  const maxFileBytes = 5 * 1024 * 1024;
  const maxFiles = 3;
  let active = null;
  let latest = { startedAt: null, stoppedAt: null, reason: 'not-started', error: null, bytes: 0, lines: 0, sessionId: null };

  function configuredTarget() {
    const host = String(settings.get('ftp.host', '') || '').trim();
    if (!host || host.length > 253 || /[\s\0/:]/.test(host)) throw new Error('Stel eerst een geldig PS5-hostadres in.');
    return { host, port: PS5_KLOG_RUNTIME.port };
  }

  function rotate(incomingBytes) {
    let size = 0;
    try { size = fs.statSync(file).size; } catch (_) {}
    if (size + incomingBytes <= maxFileBytes) return;
    for (let index = maxFiles; index >= 1; index -= 1) {
      const source = index === 1 ? file : `${file}.${index - 1}`;
      const destination = `${file}.${index}`;
      if (!fs.existsSync(source)) continue;
      if (index === maxFiles) fs.rmSync(destination, { force: true });
      fs.renameSync(source, destination);
    }
  }

  function append(entry) {
    const line = JSON.stringify(entry) + '\n';
    rotate(Buffer.byteLength(line, 'utf8'));
    fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o640 });
  }

  function publicStatus() {
    let target;
    try { target = configuredTarget(); } catch (_) { target = { host: '', port: PS5_KLOG_RUNTIME.port }; }
    const configuredPort = boundedInteger(settings.get('klog.port', PS5_KLOG_RUNTIME.port), PS5_KLOG_RUNTIME.port, 1, 65535);
    return {
      available: Boolean(target.host),
      hostConfigured: Boolean(target.host),
      port: target.port,
      protocol: PS5_KLOG_RUNTIME.protocol,
      runtime: PS5_KLOG_RUNTIME,
      configuredPort,
      configurationDrift: configuredPort !== PS5_KLOG_RUNTIME.port,
      running: Boolean(active),
      connected: Boolean(active?.connected),
      startedAt: active?.startedAt || latest.startedAt,
      stoppedAt: active ? null : latest.stoppedAt,
      reason: active ? 'capturing' : latest.reason,
      error: active?.error || latest.error,
      bytes: active?.bytes ?? latest.bytes,
      lines: active?.lines ?? latest.lines,
      durationSeconds: active?.durationSeconds || null,
      byteLimit: active?.byteLimit || null,
      lineLimit: active?.lineLimit || null,
      sessionId: active?.sessionId || latest.sessionId,
      zeroWriteContract: true,
      payloadLaunchAttempted: false,
      autoloadChanged: false,
      source: 'ps5-payload-dev/klogsrv socket redirect',
    };
  }

  function emitStatus() { broadcast('klog:status', publicStatus()); }

  function flushTail(session) {
    const line = cleanLine(session.tail);
    session.tail = '';
    if (line) recordLine(session, line);
  }

  function recordLine(session, input) {
    if (active !== session || session.lines >= session.lineLimit) return false;
    const line = cleanLine(input);
    if (!line) return true;
    const entry = { schema: 1, time: Date.now(), timeIso: new Date().toISOString(), sessionId: session.sessionId, severity: severityFor(line), line };
    try { append(entry); }
    catch (error) { session.error = `log-write: ${String(error?.message || error).slice(0, 160)}`; return false; }
    session.lines += 1;
    broadcast('klog:line', entry);
    return true;
  }

  function stop(reason = 'manual') {
    if (!active) return publicStatus();
    const session = active;
    flushTail(session);
    active = null;
    if (session.timer) clearTimeout(session.timer);
    if (session.connectTimer) clearTimeout(session.connectTimer);
    try { session.socket.destroy(); } catch (_) {}
    latest = {
      startedAt: session.startedAt,
      stoppedAt: Date.now(),
      reason: String(reason || 'manual').slice(0, 40),
      error: session.error || null,
      bytes: session.bytes,
      lines: session.lines,
      sessionId: session.sessionId,
    };
    logger?.audit?.('ps5-klog-capture-stopped', { reason: latest.reason, bytes: latest.bytes, lines: latest.lines, zeroWriteContract: true });
    emitStatus();
    return publicStatus();
  }

  function start(input = {}) {
    if (active) throw new Error('Er loopt al een PS5-kernellogcapture.');
    const target = configuredTarget();
    const durationSeconds = boundedInteger(input.durationSeconds, 60, 5, 900);
    const byteLimit = boundedInteger(input.byteLimit, 2 * 1024 * 1024, 64 * 1024, 4 * 1024 * 1024);
    const lineLimit = boundedInteger(input.lineLimit, 20_000, 100, 50_000);
    const socket = socketFactory(target);
    const session = {
      socket,
      sessionId: crypto.randomUUID(),
      startedAt: Date.now(),
      durationSeconds,
      byteLimit,
      lineLimit,
      bytes: 0,
      lines: 0,
      tail: '',
      connected: false,
      error: null,
      timer: null,
      connectTimer: null,
    };
    active = session;
    session.timer = setTimeout(() => stop('duration-limit'), durationSeconds * 1_000);
    session.timer.unref?.();
    session.connectTimer = setTimeout(() => {
      if (active !== session || session.connected) return;
      session.error = 'klogsrv-verbindingstime-out';
      stop('connect-timeout');
    }, 5_000);
    session.connectTimer.unref?.();
    socket.unref?.();
    socket.once('connect', () => {
      if (active !== session) return;
      session.connected = true;
      clearTimeout(session.connectTimer);
      session.connectTimer = null;
      logger?.audit?.('ps5-klog-capture-started', { port: target.port, durationSeconds, byteLimit, zeroWriteContract: true });
      emitStatus();
    });
    socket.on('data', chunk => {
      if (active !== session) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = session.byteLimit - session.bytes;
      if (remaining <= 0) { stop('byte-limit'); return; }
      const accepted = buffer.subarray(0, remaining);
      session.bytes += accepted.length;
      const parts = (session.tail + accepted.toString('utf8')).split(/\r?\n/);
      session.tail = parts.pop().slice(-8_192);
      for (const line of parts) {
        if (!recordLine(session, line) && session.error) { stop('log-write-error'); return; }
      }
      if (session.lines >= session.lineLimit) { session.tail = ''; stop('line-limit'); return; }
      if (accepted.length < buffer.length || session.bytes >= session.byteLimit) stop('byte-limit');
    });
    socket.once('error', error => {
      if (active !== session) return;
      session.error = String(error?.code || error?.message || 'socket-error').slice(0, 200);
      stop('socket-error');
    });
    socket.once('end', () => { if (active === session) stop('remote-ended'); });
    socket.once('close', () => { if (active === session) stop('remote-closed'); });
    emitStatus();
    return publicStatus();
  }

  function logFiles() {
    return [file, ...Array.from({ length: maxFiles }, (_, index) => `${file}.${index + 1}`)].filter(candidate => fs.existsSync(candidate));
  }

  function entries() {
    const parsed = [];
    for (const candidate of logFiles()) {
      let text = '';
      try {
        const stat = fs.statSync(candidate);
        const bytes = Math.min(stat.size, 6 * 1024 * 1024);
        const descriptor = fs.openSync(candidate, 'r');
        try {
          const buffer = Buffer.allocUnsafe(bytes);
          fs.readSync(descriptor, buffer, 0, bytes, stat.size - bytes);
          text = buffer.toString('utf8');
          if (stat.size > bytes) text = text.slice(text.indexOf('\n') + 1);
        } finally { fs.closeSync(descriptor); }
      } catch (_) { continue; }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line);
          if (entry?.schema === 1 && Number.isFinite(Number(entry.time)) && SEVERITIES.has(entry.severity)) parsed.push({ ...entry, line: cleanLine(entry.line) });
        } catch (_) {}
      }
    }
    return parsed.sort((left, right) => Number(right.time) - Number(left.time));
  }

  function query(input = {}) {
    const severity = String(input.severity || '').trim().toLowerCase();
    const search = String(input.search || '').replace(/[\0\r\n]/g, ' ').trim().toLowerCase().slice(0, 160);
    if (severity && !SEVERITIES.has(severity)) throw new Error('Ongeldige kernellogseverity.');
    const limit = boundedInteger(input.limit, 200, 1, 500);
    const filtered = entries().filter(entry => (!severity || entry.severity === severity) && (!search || entry.line.toLowerCase().includes(search)));
    return { entries: filtered.slice(0, limit), totalMatched: filtered.length, truncated: filtered.length > limit, filters: { severity: severity || null, search: search || null } };
  }

  function exportLogs(input = {}) {
    return Buffer.from(JSON.stringify({ schema: 1, exportedAt: new Date().toISOString(), status: publicStatus(), ...query({ ...input, limit: 500 }) }, null, 2) + '\n', 'utf8');
  }

  async function captureIdentity(input = {}) {
    const started = start({
      durationSeconds: boundedInteger(input.durationSeconds, 8, 5, 15),
      byteLimit: 256 * 1024,
      lineLimit: 2_000,
    });
    const sessionId = started.sessionId;
    let connected = false;
    await new Promise(resolve => {
      const deadline = Date.now() + (Number(started.durationSeconds) * 1_000) + 1_000;
      const poll = setInterval(() => {
        const status = publicStatus();
        connected = connected || (status.sessionId === sessionId && status.connected === true);
        const current = entries().filter(entry => entry.sessionId === sessionId);
        const text = current.map(entry => entry.line).join('\n');
        if (parseFirmwareIdentity(text).exact && active?.sessionId === sessionId) stop('identity-observed');
        if (active?.sessionId !== sessionId || Date.now() >= deadline) {
          clearInterval(poll);
          if (active?.sessionId === sessionId) stop('identity-timeout');
          resolve();
        }
      }, 25);
      poll.unref?.();
    });
    const current = entries().filter(entry => entry.sessionId === sessionId);
    const text = current.map(entry => entry.line).join('\n');
    const identity = parseFirmwareIdentity(text);
    return Object.freeze({
      schema: 'chimera.ps5-klog-identity.v1',
      sessionId,
      observedAt: current.length ? current[0].timeIso : new Date().toISOString(),
      endpoint: Object.freeze({ port: 9081, protocol: PS5_KLOG_RUNTIME.protocol }),
      source: 'ps5-payload-dev/klogsrv socket redirect',
      readOnly: true,
      zeroWriteContract: true,
      connected,
      currentEvidence: current.length > 0,
      systemSoftwareVersion: identity.systemSoftwareVersion,
      systemSoftwareEvidence: identity.systemSoftwareEvidence,
      normalizedFirmware: identity.normalizedFirmware,
      buildIdentity: identity.buildIdentity,
      exact: connected && current.length > 0 && identity.exact,
      linesObserved: current.length,
    });
  }

  return { status: publicStatus, start, stop, query, exportLogs, captureIdentity, file };
}

module.exports = { createPs5KlogService, cleanLine, severityFor, parseFirmwareIdentity, SEVERITIES, PS5_KLOG_RUNTIME, PS5_SYSTEM_SOFTWARE_BY_BUILD };
