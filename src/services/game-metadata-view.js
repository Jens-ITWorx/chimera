'use strict';

const OVERRIDE_FIELDS = Object.freeze({
  title: 'prospero_name',
  publisher: 'prospero_publisher',
  region: 'prospero_region',
  iconUrl: 'prospero_icon_url',
  bannerUrl: 'prospero_banner_url',
  coverUrl: 'prospero_cover_url',
  description: 'prospero_description',
});

function parseJson(value, fallback) {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(String(value || '')); } catch (_) { return fallback; }
}

function safeArtworkUrl(value) {
  if (/^\/api\/(?:local-artwork|imported-media)\/[A-Za-z0-9._/%-]+$/.test(value) && !value.split('/').includes('..')) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch (_) { return false; }
}

function sanitizeOverride(input, { strict = false } = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const result = {};
  for (const key of Object.keys(OVERRIDE_FIELDS)) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = String(source[key] == null ? '' : source[key]).trim();
    if (!value) continue;
    if (key.endsWith('Url') && !safeArtworkUrl(value)) {
      if (strict) throw new Error(`${key} moet een HTTPS-URL zonder credentials of een lokale Chimera-afbeelding zijn.`);
      continue;
    }
    const max = key === 'description' ? 8000 : (key.endsWith('Url') ? 2048 : 300);
    result[key] = value.slice(0, max);
  }
  return result;
}

function applyMetadataOverride(game) {
  const output = { ...game };
  const manual = sanitizeOverride(parseJson(game?.metadata_override, {}));
  for (const [key, column] of Object.entries(OVERRIDE_FIELDS)) {
    if (manual[key]) output[column] = manual[key];
  }
  output.metadata = {
    source: Object.keys(manual).length ? 'manual' : (game?.metadata_source || 'unknown'),
    confidence: Object.keys(manual).length ? 'manual-verified' : (game?.metadata_confidence || 'unknown'),
    overriddenFields: Object.keys(manual),
  };
  return output;
}

function normalizedTitle(game) {
  return String(game?.prospero_name || game?.title || '')
    .toLocaleLowerCase('en')
    .normalize('NFKD')
    .replace(/[™®©]/g, '')
    .replace(/\b(ps4|ps5|playstation\s*[45])\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function sanitizeProviderVariants(raw, ownId) {
  const parsed = parseJson(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, 50).map(item => ({
    titleId: String(item?.titleid || item?.titleId || '').toUpperCase(),
    region: String(item?.region || '').slice(0, 80),
    installed: false,
    source: 'provider',
  })).filter(item => /^(CUSA|PPSA)\d{5}$/.test(item.titleId) && item.titleId !== ownId);
}

function platformForGame(game) {
  const explicit = String(game?.platform || '').toLowerCase();
  if (explicit === 'ps4' || explicit === 'ps5') return explicit;
  const identity = [
    game?.game_id,
    game?.content_id,
    game?.prospero_content_id,
  ].filter(Boolean).join(' ').toUpperCase();
  if (/CUSA\d{5}/.test(identity)) return 'ps4';
  if (/PPSA\d{5}/.test(identity)) return 'ps5';
  return 'unknown';
}

function annotateRegionalVariants(games) {
  const rows = Array.isArray(games) ? games.map(applyMetadataOverride) : [];
  const byTitle = new Map();
  for (const game of rows) {
    const key = normalizedTitle(game);
    if (!key) continue;
    const group = byTitle.get(key) || [];
    group.push(game);
    byTitle.set(key, group);
  }
  return rows.map(game => {
    const variants = new Map();
    for (const item of sanitizeProviderVariants(game.prospero_other_regions, game.game_id)) {
      variants.set(item.titleId, item);
    }
    const key = normalizedTitle(game);
    for (const sibling of (key ? byTitle.get(key) : []) || []) {
      if (sibling.game_id === game.game_id) continue;
      variants.set(sibling.game_id, {
        titleId: sibling.game_id,
        region: sibling.prospero_region || '',
        installed: Number(sibling.availability?.confirmedInstallCount || 0) > 0,
        source: 'library',
      });
    }
    return {
      ...game,
      platform: platformForGame(game),
      regional_variants: [...variants.values()],
    };
  });
}

module.exports = {
  OVERRIDE_FIELDS,
  sanitizeOverride,
  safeArtworkUrl,
  applyMetadataOverride,
  platformForGame,
  annotateRegionalVariants,
};
