'use strict';

const fs = require('fs');
const path = require('path');

const DATA_SUBDIRS = ['config', 'database', 'secrets', 'logs', 'cache', 'tmp', 'backups'];
const OPTIONAL_ROOTS = ['/downloads', '/game-backups', '/replication', '/media', '/games/ps4', '/games/ps5', '/payloads', '/import', '/export', '/tools'];

function configuredDataRoot() {
  return process.env.CHIMERA_DATA_DIR || process.env.PORKFOLIO_DATA_DIR || '/data';
}

function initializeDataPaths(root = configuredDataRoot()) {
  const dataRoot = path.resolve(root);
  fs.mkdirSync(dataRoot, { recursive: true, mode: 0o750 });
  const directories = { root: dataRoot };
  for (const name of DATA_SUBDIRS) {
    const value = path.join(dataRoot, name);
    fs.mkdirSync(value, { recursive: true, mode: name === 'secrets' ? 0o700 : 0o750 });
    directories[name] = value;
  }
  return directories;
}

function mountedRoots(dataRoot) {
  return [dataRoot, ...OPTIONAL_ROOTS.filter(root => fs.existsSync(root))].map(root => path.resolve(root));
}

function normalizeAllowedRoots(roots, fallbackRoot) {
  const source = Array.isArray(roots) && roots.length ? roots : mountedRoots(fallbackRoot);
  return [...new Set(source.map(item => path.resolve(String(item))))];
}

function isInsideRoot(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

function resolveAllowedPath(inputPath, roots, options = {}) {
  if (typeof inputPath !== 'string' || !inputPath.trim()) throw new Error('Een geldig serverpad is vereist.');
  const resolved = path.resolve(inputPath);
  const allowed = normalizeAllowedRoots(roots, options.fallbackRoot || configuredDataRoot());
  const root = allowed.find(item => isInsideRoot(resolved, item));
  if (!root) throw new Error('Pad valt buiten de toegestane servervolumes.');

  if (fs.existsSync(resolved)) {
    const real = fs.realpathSync.native(resolved);
    const realRoot = fs.realpathSync.native(root);
    if (!isInsideRoot(real, realRoot)) throw new Error('Symlink verlaat een toegestaan servervolume.');
    return real;
  }

  let parent = path.dirname(resolved);
  while (!fs.existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent);
  const realParent = fs.realpathSync.native(parent);
  const realRoot = fs.realpathSync.native(root);
  if (!isInsideRoot(realParent, realRoot)) throw new Error('Bovenliggende map verlaat een toegestaan servervolume.');
  return resolved;
}

module.exports = {
  DATA_SUBDIRS,
  OPTIONAL_ROOTS,
  configuredDataRoot,
  initializeDataPaths,
  mountedRoots,
  normalizeAllowedRoots,
  resolveAllowedPath,
};
