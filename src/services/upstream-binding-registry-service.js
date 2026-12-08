'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const nodeFetch = require('node-fetch');

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_BINDINGS = Object.freeze([
  { id: 'ps5-payload-sdk', label: 'PS5 Payload SDK', repository: 'ps5-payload-dev/sdk', pinnedTag: 'v0.40' },
  { id: 'unified-autoloader', label: 'Unified Y2JB/BD-JB/Lua Autoloader', repository: 'itsPLK/ps5-y2jb-autoloader', pinnedTag: 'v0.9' },
  { id: 'chiaki-ng', label: 'chiaki-ng', repository: 'streetpea/chiaki-ng', pinnedTag: 'v1.10.0' },
  { id: 'shadps4', label: 'shadPS4', repository: 'shadps4-emu/shadPS4', pinnedTag: 'v.0.12.5' },
  { id: 'websrv', label: 'websrv', repository: 'ps5-payload-dev/websrv', pinnedTag: null },
  { id: 'etahen', label: 'etaHEN', repository: 'etaHEN/etaHEN', pinnedTag: null },
  { id: 'itemzflow', label: 'Itemzflow', repository: 'LightningMods/Itemzflow', pinnedTag: null },
  { id: 'pacbrew', label: 'PacBrew repository', repository: 'ps5-payload-dev/pacbrew-repo', pinnedTag: null },
]);

function normalizeVersion(value) {
  return String(value || '').trim().replace(/^v\.?/i, '');
}

function compareVersions(left, right) {
  const a = normalizeVersion(left).split(/[.-]/).map((part) => /^\d+$/.test(part) ? Number(part) : part);
  const b = normalizeVersion(right).split(/[.-]/).map((part) => /^\d+$/.test(part) ? Number(part) : part);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const av = a[index] ?? 0;
    const bv = b[index] ?? 0;
    if (av === bv) continue;
    if (typeof av === 'number' && typeof bv === 'number') return av > bv ? 1 : -1;
    return String(av).localeCompare(String(bv));
  }
  return 0;
}

function createUpstreamBindingRegistryService({
  settings,
  fetchImpl = nodeFetch,
  cacheFile,
  now = () => Date.now(),
  timeoutMs = 10_000,
} = {}) {
  function readCache() {
    const settingsCache = settings?.get?.('upstreamBindings.cache', null);
    if (settingsCache && typeof settingsCache === 'object') return settingsCache;
    if (!cacheFile || !fs.existsSync(cacheFile)) return {};
    try {
      return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    } catch (_) {
      return {};
    }
  }

  function writeCache(cache) {
    settings?.set?.('upstreamBindings.cache', cache);
    if (!cacheFile) return;
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
  }

  function decorate(binding, cached = {}) {
    const latestTag = cached.latestTag || null;
    let state = latestTag ? 'observed' : 'not-checked';
    if (latestTag && binding.pinnedTag) {
      state = compareVersions(latestTag, binding.pinnedTag) > 0 ? 'update-available' : 'current';
    } else if (latestTag && !binding.pinnedTag) {
      state = 'review-required';
    }
    return {
      ...binding,
      latestTag,
      latestName: cached.latestName || null,
      publishedAt: cached.publishedAt || null,
      checkedAt: cached.checkedAt || null,
      htmlUrl: cached.htmlUrl || `https://github.com/${binding.repository}`,
      state,
      error: cached.error || null,
      prerelease: Boolean(cached.prerelease),
      changelog: cached.changelog || null,
      assets: Array.isArray(cached.assets) ? cached.assets : [],
      evidenceSha256: cached.evidenceSha256 || null,
      review: settings?.get?.(`upstreamBindings.reviews.${binding.id}`, null) || null,
      executableAssetsImported: false,
    };
  }

  async function fetchLatest(binding) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`https://api.github.com/repos/${binding.repository}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Chimera-Upstream-Binding-Registry' },
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
      const contentLength = Number(response.headers?.get?.('content-length') || 0);
      if (contentLength > MAX_RESPONSE_BYTES) throw new Error('Release metadata exceeds the size limit');
      const body = await response.text();
      if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) throw new Error('Release metadata exceeds the size limit');
      const release = JSON.parse(body);
      const evidence = {
        latestTag: String(release.tag_name || '').trim() || null,
        latestName: String(release.name || '').trim() || null,
        publishedAt: release.published_at || null,
        htmlUrl: release.html_url || `https://github.com/${binding.repository}/releases`,
        prerelease: Boolean(release.prerelease),
        changelog: String(release.body || '').slice(0, 20_000) || null,
        assets: (Array.isArray(release.assets) ? release.assets : []).slice(0, 64).map(asset => ({
          id: Number(asset.id),
          name: String(asset.name || '').slice(0, 200),
          size: Number(asset.size || 0),
          contentType: String(asset.content_type || '').slice(0, 120),
          downloadUrl: String(asset.browser_download_url || ''),
          updatedAt: asset.updated_at || null,
        })),
        checkedAt: new Date(now()).toISOString(),
        error: null,
      };
      evidence.evidenceSha256 = crypto.createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
      return evidence;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    list() {
      const cache = readCache();
      return {
        generatedAt: new Date(now()).toISOString(),
        bindings: DEFAULT_BINDINGS.map((binding) => decorate(binding, cache[binding.id])),
        policy: { metadataOnly: true, automaticExecution: false, reviewRequired: true },
      };
    },

    async refresh() {
      const cache = readCache();
      const results = await Promise.allSettled(DEFAULT_BINDINGS.map((binding) => fetchLatest(binding)));
      results.forEach((result, index) => {
        const binding = DEFAULT_BINDINGS[index];
        cache[binding.id] = result.status === 'fulfilled'
          ? result.value
          : {
              ...(cache[binding.id] || {}),
              checkedAt: new Date(now()).toISOString(),
              error: String(result.reason?.message || result.reason || 'Metadata lookup failed'),
            };
      });
      writeCache(cache);
      return this.list();
    },

    review(input = {}) {
      const binding = DEFAULT_BINDINGS.find((item) => item.id === String(input.id || ''));
      if (!binding) throw new Error('Unknown upstream binding');
      const tag = String(input.tag || '').trim();
      const revision = String(input.revision || '').trim();
      if (!/^v?[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/.test(tag)) throw new Error('A valid reviewed tag is required');
      if (revision && !/^[a-f0-9]{7,40}$/i.test(revision)) throw new Error('Revision must be a 7 to 40 character Git commit hash');
      const review = {
        tag,
        revision: revision || null,
        evidenceSha256: readCache()[binding.id]?.evidenceSha256 || null,
        reviewedAt: new Date(now()).toISOString(),
        metadataOnly: true,
      };
      settings?.set?.(`upstreamBindings.reviews.${binding.id}`, review);
      return { binding: decorate(binding, readCache()[binding.id]), review };
    },
  };
}

module.exports = { createUpstreamBindingRegistryService, DEFAULT_BINDINGS, compareVersions };
