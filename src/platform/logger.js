'use strict';

const fs = require('fs');
const path = require('path');

const SENSITIVE_KEYS = /pass(word)?|secret|token|key|webhook|authorization|cookie/i;

function redactString(value) {
  return String(value)
    .replace(/\b(authorization|password|passwd|token|secret|api[_-]?key|cookie)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]');
}

function redact(value, seen = new WeakSet()) {
  if (typeof value === 'string') return redactString(value);
  if (value == null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map(item => redact(item, seen));
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = SENSITIVE_KEYS.test(key) ? '[REDACTED]' : redact(item, seen);
  return out;
}

function createLogger(logDir, { maxBytes = 10 * 1024 * 1024, maxFiles = 5, consoleOutput = true } = {}) {
  fs.mkdirSync(logDir, { recursive: true, mode: 0o750 });
  const file = path.join(logDir, 'chimera-server.log');
  const boundedMaxBytes = Math.min(100 * 1024 * 1024, Math.max(64 * 1024, Number(maxBytes) || 10 * 1024 * 1024));
  const boundedMaxFiles = Math.min(20, Math.max(1, Number(maxFiles) || 5));
  const maxRecordBytes = Math.min(256 * 1024, Math.floor(boundedMaxBytes / 2));
  function rotateIfNeeded(incomingBytes) {
    let current = 0;
    try { current = fs.statSync(file).size; } catch (_) {}
    if (current + incomingBytes <= boundedMaxBytes) return;
    for (let index = boundedMaxFiles; index >= 1; index -= 1) {
      const source = index === 1 ? file : `${file}.${index - 1}`;
      const destination = `${file}.${index}`;
      if (!fs.existsSync(source)) continue;
      if (index === boundedMaxFiles) fs.rmSync(destination, { force: true });
      fs.renameSync(source, destination);
    }
  }
  function write(level, args) {
    const values = args.map(value => redact(value instanceof Error ? { name: value.name, message: value.message } : value));
    const time = new Date().toISOString();
    let storedValues = values;
    let line = JSON.stringify({ time, level, values: storedValues }) + '\n';
    const originalBytes = Buffer.byteLength(line, 'utf8');
    if (originalBytes > maxRecordBytes) {
      const preview = redactString(JSON.stringify(values).slice(0, Math.floor(maxRecordBytes / 4)));
      storedValues = [{ truncated: true, originalBytes, preview }];
      line = JSON.stringify({ time, level, values: storedValues }) + '\n';
    }
    rotateIfNeeded(Buffer.byteLength(line, 'utf8'));
    fs.appendFileSync(file, line, { encoding: 'utf8', mode: 0o640 });
    if (consoleOutput) {
      const consoleMethod = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
      consoleMethod(`[${level.toUpperCase()}]`, ...storedValues);
    }
  }
  return {
    file,
    info: (...args) => write('info', args),
    warn: (...args) => write('warn', args),
    error: (...args) => write('error', args),
    audit: (event, details = {}) => write('audit', [{ event, ...details }]),
    retention: { maxBytes: boundedMaxBytes, maxFiles: boundedMaxFiles, maxRecordBytes },
  };
}

module.exports = { createLogger, redact, redactString };
