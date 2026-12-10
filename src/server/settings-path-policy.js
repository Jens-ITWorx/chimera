'use strict';

const path = require('path');
const { resolveAllowedPath } = require('../platform/data-paths');

// Path settings feed payload, media, backup and conversion commands that read, write, delete or
// send local files. A settings change must therefore never move them outside the server volumes,
// and the allowlist itself may only name mounted volumes (semantic volumes, not raw paths).
const PATH_SETTING_KEYS = Object.freeze([
  'payloadLocalPath', 'mediaLocalPath', 'backupPath', 'backupPaths',
  'convOutputDir', 'convTempDir', 'bpgenOutputDir', 'bpgenFakelibBaseDir', 'bpgenFakelibDir',
]);

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function resolveInside(value, allowedRoots) {
  if (typeof value !== 'string') throw new Error('A path setting must be a server path.');
  try {
    return resolveAllowedPath(value, allowedRoots, { fallbackRoot: allowedRoots[0] });
  } catch (_) {
    throw new Error(`${value} is outside the allowed server volumes.`);
  }
}

function validateSettingsPaths(input, { allowedRoots, permittedRoots, current = {} }) {
  const output = { ...input };
  for (const key of PATH_SETTING_KEYS) {
    if (output[key] === undefined || sameValue(output[key], current[key])) continue;
    if (key === 'backupPaths') {
      if (!Array.isArray(output[key])) throw new Error('backupPaths must be a list of server paths.');
      output[key] = output[key].map(item => resolveInside(item, allowedRoots));
    } else if (output[key] !== '') {
      output[key] = resolveInside(output[key], allowedRoots);
    }
  }
  if (output.allowedRoots !== undefined && !sameValue(output.allowedRoots, current.allowedRoots)) {
    if (!Array.isArray(output.allowedRoots) || output.allowedRoots.some(item => typeof item !== 'string' || !item.trim()))
      throw new Error('allowedRoots must be a list of server volumes.');
    const permitted = new Set(permittedRoots.map(root => path.resolve(root)));
    const requested = [...new Set(output.allowedRoots.map(item => path.resolve(item)))];
    const rejected = requested.find(root => !permitted.has(root));
    if (rejected) throw new Error(`${rejected} is not a mounted server volume.`);
    output.allowedRoots = requested;
  }
  return output;
}

module.exports = { PATH_SETTING_KEYS, validateSettingsPaths };
