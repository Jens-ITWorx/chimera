'use strict';

const fs = require('fs');
const path = require('path');

const TYPES = Object.freeze(['ps4', 'ps5', 'payloads', 'media', 'import', 'export', 'replication']);

function scoreRoot(root, entries = []) {
  const haystack = `${root} ${entries.join(' ')}`.toLowerCase();
  const scores = Object.fromEntries(TYPES.map(type => [type, 0]));
  const add = (type, pattern, points) => { if (pattern.test(haystack)) scores[type] += points; };
  add('ps4', /(?:^|[\\/\s_-])ps4(?:$|[\\/\s_-])/, 4); add('ps4', /\bcusa\d{5}\b/i, 4);
  add('ps5', /(?:^|[\\/\s_-])ps5(?:$|[\\/\s_-])/, 4); add('ps5', /\bppsa\d{5}\b/i, 4);
  add('payloads', /payload|homebrew|\.elf\b|\.bin\b/, 3);
  add('media', /media|screenshot|capture|\.webm\b|\.mp4\b|\.png\b|\.jpg\b/, 3);
  add('import', /(?:^|[\\/\s_-])import(?:s)?(?:$|[\\/\s_-])/, 4);
  add('export', /(?:^|[\\/\s_-])export(?:s)?(?:$|[\\/\s_-])/, 4);
  add('replication', /replication|secondary|offsite|mirror/, 4);
  return scores;
}

function classifyRoot(root) {
  const resolved = path.resolve(String(root || ''));
  let entries = [];
  let writable = false;
  let error = null;
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) throw new Error('Not a directory.');
    entries = fs.readdirSync(resolved).slice(0, 128);
    try { fs.accessSync(resolved, fs.constants.R_OK | fs.constants.W_OK); writable = true; } catch (_) {}
  } catch (failure) { error = failure.message; }
  const scores = scoreRoot(resolved, entries);
  const ranking = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [best, next] = ranking;
  const confidence = best[1] >= 4 && best[1] - next[1] >= 2 ? 'high' : best[1] >= 3 ? 'medium' : 'low';
  return {
    root: resolved, exists: !error, writable, sampledEntries: entries.length,
    classification: best[1] ? best[0] : 'unknown', confidence, scores, error,
    evidence: entries.filter(name => /(?:CUSA|PPSA)\d{5}|payload|media|import|export|replication|\.elf$|\.webm$/i.test(name)).slice(0, 12),
  };
}

function createSourceClassificationService({ roots = () => [], settings = null, paths = {} } = {}) {
  function analyze() {
    const candidates = [...new Set([
      ...(roots() || []),
      ...(Array.isArray(settings?.get?.('backupPaths', [])) ? settings.get('backupPaths', []) : []),
      paths.root, paths.backups, '/replication', '/import', '/export',
    ].filter(Boolean).map(value => path.resolve(String(value))))];
    const results = candidates.map(classifyRoot);
    const recommendations = [];
    for (const item of results) {
      if (item.confidence !== 'high' || !item.exists) continue;
      if (item.classification === 'ps4' || item.classification === 'ps5') recommendations.push({
        setting: 'backupPaths', action: 'add', value: item.root, classification: item.classification,
        confidence: item.confidence, automaticWrite: false,
      });
      if (item.classification === 'replication' && item.writable) recommendations.push({
        setting: 'replicationTarget', action: 'select', value: item.root,
        confidence: item.confidence, automaticWrite: false,
      });
    }
    return {
      checkedAt: Date.now(), roots: results, recommendations,
      automaticChangesApplied: 0,
      contract: 'read-only classification; every configuration change requires review',
    };
  }
  return { analyze };
}

module.exports = { TYPES, scoreRoot, classifyRoot, createSourceClassificationService };
