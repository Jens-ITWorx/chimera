'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TITLE_ID_PATTERN = /(?:CUSA|PPSA)[0-9]{5}/i;
const ARCHIVE_PATTERN = /\.(?:zaf|zarchive|zar)$/i;

function createShadps4LibraryService({ settings, allowedRoots, cacheFile, now = () => Date.now(), maxEntries = 5_000, maxDepth = 3 } = {}) {
  function rootCandidates() {
    const roots = typeof allowedRoots === 'function' ? allowedRoots() : allowedRoots;
    return [...new Set((Array.isArray(roots) ? roots : []).map((root) => path.resolve(String(root))))]
      .filter((root) => {
        try { return fs.statSync(root).isDirectory(); } catch (_) { return false; }
      })
      .map((root) => ({
        id: crypto.createHash('sha256').update(root).digest('hex').slice(0, 16),
        label: path.basename(root) || root,
        path: root,
      }));
  }

  function publicRoots() {
    const selectedId = settings?.get?.('shadps4.rootId', null);
    return rootCandidates().map(({ id, label }) => ({ id, label, selected: id === selectedId }));
  }

  function selectedRoot() {
    const selectedId = settings?.get?.('shadps4.rootId', null);
    return rootCandidates().find((root) => root.id === selectedId) || null;
  }

  function emptyIndex() {
    return { status: 'not-configured', scannedAt: null, copies: [], archives: [], readOnly: true };
  }

  function readIndex() {
    if (!cacheFile || !fs.existsSync(cacheFile)) return emptyIndex();
    try {
      const value = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      return value && typeof value === 'object' ? value : emptyIndex();
    } catch (_) { return emptyIndex(); }
  }

  function writeIndex(index) {
    if (!cacheFile) return;
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const temporary = `${cacheFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
    fs.renameSync(temporary, cacheFile);
  }

  function walk(rootPath) {
    const rows = [];
    const queue = [{ absolutePath: rootPath, relativePath: '', depth: 0 }];
    let capped = false;
    while (queue.length && rows.length < maxEntries) {
      const current = queue.shift();
      let entries;
      try { entries = fs.readdirSync(current.absolutePath, { withFileTypes: true }); } catch (_) { continue; }
      for (const entry of entries) {
        if (rows.length >= maxEntries) { capped = true; break; }
        const relativePath = path.join(current.relativePath, entry.name);
        const absolutePath = path.join(current.absolutePath, entry.name);
        let stat;
        try { stat = fs.lstatSync(absolutePath); } catch (_) { continue; }
        if (stat.isSymbolicLink()) continue;
        rows.push({ entry, stat, relativePath, absolutePath, depth: current.depth });
        if (entry.isDirectory() && current.depth < maxDepth) queue.push({ absolutePath, relativePath, depth: current.depth + 1 });
      }
    }
    return { rows, capped };
  }

  return {
    roots() {
      return { roots: publicRoots(), selectedRootId: settings?.get?.('shadps4.rootId', null), semanticSelectionOnly: true };
    },

    select(input = {}) {
      const root = rootCandidates().find((candidate) => candidate.id === String(input.rootId || ''));
      if (!root) throw new Error('Select an available semantic library root');
      settings?.set?.('shadps4.rootId', root.id);
      return { selectedRootId: root.id, label: root.label };
    },

    scan() {
      const root = selectedRoot();
      if (!root) {
        return { ...emptyIndex(), scannedAt: new Date(now()).toISOString() };
      }
      const discovered = walk(root.path);
      const copies = [];
      const archives = [];
      discovered.rows.forEach(({ entry, stat, relativePath, depth }) => {
        const titleId = relativePath.match(TITLE_ID_PATTERN)?.[0]?.toUpperCase() || null;
        const isArchiveCandidate = entry.isFile() && ARCHIVE_PATTERN.test(entry.name);
        if (!titleId && !isArchiveCandidate) return;
        const item = {
          id: crypto.createHash('sha256').update(`${root.id}:${relativePath}`).digest('hex').slice(0, 20),
          titleId,
          name: entry.name,
          relativePath,
          depth,
          kind: 'emulator-copy',
          format: entry.isDirectory() ? 'directory' : isArchiveCandidate ? 'zarchive-candidate' : 'file',
          size: entry.isFile() ? stat.size : null,
          consoleInstalled: false,
        };
        if (isArchiveCandidate) archives.push(item);
        else copies.push(item);
      });
      const index = {
        status: 'ready',
        rootId: root.id,
        rootLabel: root.label,
        scannedAt: new Date(now()).toISOString(),
        coverage: { complete: !discovered.capped, recursive: true, maxDepth, entriesExamined: discovered.rows.length, capped: discovered.capped },
        copies,
        archives,
        readOnly: true,
      };
      writeIndex(index);
      return index;
    },

    cached() {
      return readIndex();
    },

    resolveItem(id) {
      const root = selectedRoot();
      if (!root) return null;
      const item = [...(readIndex().copies || []), ...(readIndex().archives || [])].find(candidate => candidate.id === id);
      if (!item) return null;
      const absolutePath = path.resolve(root.path, item.relativePath);
      const relation = path.relative(root.path, absolutePath);
      if (!relation || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) return null;
      try {
        const stat = fs.lstatSync(absolutePath);
        if (stat.isSymbolicLink()) return null;
        return { ...item, absolutePath };
      } catch (_) { return null; }
    },
  };
}

module.exports = { createShadps4LibraryService };
