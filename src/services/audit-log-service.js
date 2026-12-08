'use strict';

const fs = require('fs');
const path = require('path');
const { redact } = require('../platform/logger');

const LEVELS = new Set(['audit', 'info', 'warn', 'error']);
const CLASSIFICATIONS = new Set(['read-only', 'mutating', 'sensitive', 'destructive']);

function boundedInteger(value, fallback, minimum, maximum) {
  const number = Number(value);
  return Number.isInteger(number) ? Math.min(maximum, Math.max(minimum, number)) : fallback;
}

function safeText(value, limit = 200) {
  return String(value == null ? '' : value).replace(/[\0\r\n]+/g, ' ').trim().slice(0, limit);
}

function normalizeEntry(raw, sequence = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const time = Date.parse(raw.time);
  if (!Number.isFinite(time)) return null;
  const level = LEVELS.has(raw.level) ? raw.level : 'info';
  const values = Array.isArray(raw.values) ? redact(raw.values).slice(0, 8) : [];
  const detail = values[0] && typeof values[0] === 'object' && !Array.isArray(values[0]) ? values[0] : {};
  return {
    id: `${time}-${sequence}`,
    time,
    timeIso: new Date(time).toISOString(),
    level,
    event: safeText(detail.event || (typeof values[0] === 'string' ? values[0] : level), 120),
    command: safeText(detail.command, 160) || null,
    classification: CLASSIFICATIONS.has(detail.classification) ? detail.classification : null,
    ok: typeof detail.ok === 'boolean' ? detail.ok : null,
    durationMs: Number.isFinite(Number(detail.durationMs)) ? Math.max(0, Number(detail.durationMs)) : null,
    requestIp: safeText(detail.requestIp, 80) || null,
    consoleProfileId: safeText(detail.consoleProfileId, 80) || null,
    error: safeText(detail.error, 500) || null,
    values,
  };
}

function createAuditLogService({ logger, maxReadBytes = 12 * 1024 * 1024 } = {}) {
  if (!logger?.file) throw new Error('Audit Log Service vereist een loggerbestand.');
  const readLimit = Math.min(64 * 1024 * 1024, Math.max(256 * 1024, Number(maxReadBytes) || 12 * 1024 * 1024));

  function files() {
    const result = [logger.file];
    const maxFiles = boundedInteger(logger.retention?.maxFiles, 5, 1, 20);
    for (let index = 1; index <= maxFiles; index += 1) result.push(`${logger.file}.${index}`);
    return result.filter(file => fs.existsSync(file));
  }

  function readFileTail(file, budget) {
    const stat = fs.statSync(file);
    const bytes = Math.min(stat.size, budget);
    if (!bytes) return '';
    const descriptor = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.allocUnsafe(bytes);
      fs.readSync(descriptor, buffer, 0, bytes, stat.size - bytes);
      let text = buffer.toString('utf8');
      if (stat.size > bytes) text = text.slice(text.indexOf('\n') + 1);
      return text;
    } finally { fs.closeSync(descriptor); }
  }

  function entries() {
    let remaining = readLimit;
    let sequence = 0;
    const parsed = [];
    for (const file of files()) {
      if (remaining <= 0) break;
      const text = readFileTail(file, remaining);
      remaining -= Buffer.byteLength(text, 'utf8');
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const normalized = normalizeEntry(JSON.parse(line), sequence++);
          if (normalized) parsed.push(normalized);
        } catch (_) {}
      }
    }
    return parsed.sort((left, right) => right.time - left.time || right.id.localeCompare(left.id));
  }

  function query(input = {}) {
    const level = safeText(input.level, 20);
    const classification = safeText(input.classification, 20);
    const result = safeText(input.result, 20);
    const search = safeText(input.search, 160).toLowerCase();
    const since = input.since == null || input.since === '' ? null : Number(input.since);
    const until = input.until == null || input.until === '' ? null : Number(input.until);
    if (level && !LEVELS.has(level)) throw new Error('Ongeldig auditniveau.');
    if (classification && !CLASSIFICATIONS.has(classification)) throw new Error('Ongeldige auditclassificatie.');
    if (result && !['success', 'failed', 'unknown'].includes(result)) throw new Error('Ongeldig auditresultaat.');
    if (since != null && !Number.isFinite(since)) throw new Error('Ongeldige audit-starttijd.');
    if (until != null && !Number.isFinite(until)) throw new Error('Ongeldige audit-eindtijd.');
    const filtered = entries().filter(entry => {
      if (level && entry.level !== level) return false;
      if (classification && entry.classification !== classification) return false;
      if (result === 'success' && entry.ok !== true) return false;
      if (result === 'failed' && entry.ok !== false) return false;
      if (result === 'unknown' && entry.ok !== null) return false;
      if (since != null && entry.time < since) return false;
      if (until != null && entry.time > until) return false;
      if (search && !JSON.stringify(entry).toLowerCase().includes(search)) return false;
      return true;
    });
    const limit = boundedInteger(input.limit, 100, 1, 500);
    return {
      entries: filtered.slice(0, limit),
      totalMatched: filtered.length,
      truncated: filtered.length > limit,
      summary: {
        success: filtered.filter(entry => entry.ok === true).length,
        failed: filtered.filter(entry => entry.ok === false).length,
        destructive: filtered.filter(entry => entry.classification === 'destructive').length,
        sensitive: filtered.filter(entry => entry.classification === 'sensitive').length,
        errors: filtered.filter(entry => entry.level === 'error').length,
      },
      filters: { level: level || null, classification: classification || null, result: result || null, search: search || null, since, until },
    };
  }

  function health() {
    const sourceFiles = files().map(file => ({ name: path.basename(file), bytes: fs.statSync(file).size }));
    return {
      files: sourceFiles,
      totalBytes: sourceFiles.reduce((sum, item) => sum + item.bytes, 0),
      maxReadBytes: readLimit,
      retention: logger.retention || null,
      secretsRedactedAtWrite: true,
      exportAuthenticated: true,
    };
  }

  function exportAudit(input = {}) {
    const result = query({ ...input, limit: 500 });
    return Buffer.from(JSON.stringify({ schema: 1, exportedAt: new Date().toISOString(), health: health(), ...result }, null, 2) + '\n', 'utf8');
  }

  return { query, health, exportAudit };
}

module.exports = { createAuditLogService, normalizeEntry, LEVELS, CLASSIFICATIONS };
