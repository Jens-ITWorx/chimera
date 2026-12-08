'use strict';

const crypto = require('node:crypto');

function clean(value, fallback, pattern, maxLength = 128) {
  const normalized = String(value || '').trim().slice(0, maxLength);
  return normalized && pattern.test(normalized) ? normalized : fallback;
}

function readBuildInfo(env = process.env) {
  const id = clean(env.CHIMERA_BUILD_ID, 'development', /^[A-Za-z0-9._-]+$/);
  const revision = clean(env.CHIMERA_SOURCE_REVISION, 'development', /^(?:[a-f0-9]{7,64}|development)$/i);
  const explicitTree = clean(env.CHIMERA_SOURCE_TREE, '', /^[a-f0-9]{40}$/i) || null;
  const buildIdTree = id.match(/-tree-([a-f0-9]{40})$/i)?.[1]?.toLowerCase() || null;
  const tree = explicitTree || buildIdTree;
  const treeDigest = tree ? crypto.createHash('sha256').update(`git-tree:${tree}`).digest('hex') : null;
  const rawBuiltAt = String(env.CHIMERA_BUILD_DATE || '').trim();
  const builtAt = rawBuiltAt && Number.isFinite(Date.parse(rawBuiltAt))
    ? new Date(rawBuiltAt).toISOString()
    : null;
  return Object.freeze({ id, revision, tree, treeDigest, builtAt });
}

module.exports = { readBuildInfo };
