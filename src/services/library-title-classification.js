'use strict';
const { NATIVE_RECIPES } = require('./homebrew-release-policy');
const { PLACEHOLDER_TITLE_NAMES: placeholderNames, cleanTitleName, isPlaceholderTitleName } = require('../core/title-name');
const { COMPANION_RECIPE } = require('./companion-app-install-service');
const { CONTROL_CLASSES, CONTROL_REGISTRY } = require('./ps5-fpkg-control-taxonomy');
const { ROUTES } = require('./rom-library-service');
const homebrew = new Map([...NATIVE_RECIPES, ...ROUTES].flatMap(recipe => [recipe.titleId, ...(recipe.alsoTitleIds || [])].filter(Boolean).map(id => [id.toUpperCase(), recipe])));
const recompIds = new Set(ROUTES.filter(route => Object.values(route.systems || {}).some(spec => spec && spec.only)).flatMap(route => [route.titleId, ...(route.alsoTitleIds || [])].filter(Boolean).map(id => id.toUpperCase())));
const recompNames = new Set([
  ...ROUTES.filter(route => Object.values(route.systems || {}).some(spec => spec && spec.only)).map(route => normalizedName(route.name)),
  '2 ship 2 harkinian', 'breath of the wild', 'recompstore', 'reundr 2',
]);
const mediaNames = ['netflix', 'youtube', 'youtube tv'];
const utilityNames = ['patch installer'];
const homebrewNames = [...new Set([
  ...NATIVE_RECIPES.map(recipe => normalizedName(recipe.name)), ...ROUTES.map(route => normalizedName(route.name)),
  '2 ship 2 harkinian', 'afterglow', 'apricotgs', 'blackbox', 'breath of the wild', 'prosperoeden switch ui', 'recompstore', 'reundr 2',
])];
const officialPrefixes = ['CUSA', 'PPSA', 'PPSB'];
const referenceIds = new Set(Object.values(CONTROL_REGISTRY).filter(item => item.controlClass === CONTROL_CLASSES.STRUCTURAL_REFERENCE).map(item => item.titleId));
function normalizedName(name) { return String(name || '').replace(/[™®©]/g, '').trim().toLowerCase(); }
const isHomebrewPath = value => /(?:^|\/)data\/homebrew(?:\/|$)/i.test(String(value || '').replace(/\\/g, '/'));
const companionName = normalizedName(COMPANION_RECIPE.name);
function classifyLibraryTitle(title = {}) {
  const id = String(title.game_id || title.title_id || '').toUpperCase(), recipe = homebrew.get(id);
  const names = [title.name, title.title, title.prospero_name].map(normalizedName);
  const isRecomp = recompIds.has(id) || names.some(name => recompNames.has(name));
  if (recipe) return { kind: 'homebrew', ...(isRecomp ? { subcategory: 'recompilation' } : {}), source: 'reviewed-native-homebrew-catalog', catalogId: recipe.id };
  // The companion shares an ID with a retail game. Keep the observed app name ahead of online metadata.
  if (id === COMPANION_RECIPE.titleId && names.includes(companionName)) return { kind: 'homebrew', source: 'companion-app-identity', catalogId: COMPANION_RECIPE.id };
  if (referenceIds.has(id)) return { kind: 'utility-app', source: 'reviewed-structural-reference-catalog' };
  // A utility name only counts when the title has no real name next to it.
  const realNames = names.filter(name => !isPlaceholderTitleName(name, id));
  if (names.some(name => utilityNames.includes(name)) && !realNames.length) return { kind: 'utility-app', source: 'exact-known-utility-name' };
  if (names.some(name => mediaNames.includes(name))) return { kind: 'media-app', source: 'exact-known-application-name' };
  if (names.some(name => homebrewNames.includes(name))) return { kind: 'homebrew', ...(isRecomp ? { subcategory: 'recompilation' } : {}), source: 'exact-known-homebrew-name' };
  if ([title.ftp_path, title.install_path, title.mount_path].some(isHomebrewPath)) return { kind: 'homebrew', ...(isRecomp ? { subcategory: 'recompilation' } : {}), source: 'homebrew-install-path' };
  if (!officialPrefixes.some(prefix => id.startsWith(prefix)) || !/^[A-Z]{4}\d{5}$/.test(id)) return { kind: 'unclassified', source: 'no-official-title-id' };
  return { kind: 'game', source: 'playstation-title-id' };
}
// Aliases are fixed developer-owned SQL expressions, never request parameters.
function gameOnlySql({ id, names }) {
  const ids = [...homebrew.keys(), ...referenceIds].map(value => `'${value}'`).join(',');
  const knownNames = [...mediaNames, ...utilityNames, ...homebrewNames].map(value => `'${value.replaceAll("'", "''")}'`).join(',');
  const columns = { 't.name': ['titles', 'title_id', 'name'], 'g.title': ['games', 'game_id', 'title'], 'g.prospero_name': ['games', 'game_id', 'prospero_name'], title: ['games', 'game_id', 'title'], prospero_name: ['games', 'game_id', 'prospero_name'] };
  const byTable = new Map();
  for (const name of names) {
    const column = columns[name]; if (!column) throw new Error('Unsupported application classification column');
    const [table, key, value] = column;
    if (!byTable.has(table)) byTable.set(table, { key, matches: [] });
    const normalized = `LOWER(TRIM(COALESCE(${value},''),' ™®©'))`;
    byTable.get(table).matches.push(`${normalized} IN (${knownNames})`, `(UPPER(${key}) = '${COMPANION_RECIPE.titleId}' AND ${normalized} = '${companionName}')`);
  }
  // A placeholder such as "Patch Installer" does not hide a game whose package carries its real name.
  const placeholders = placeholderNames.map(value => `'${value.replaceAll("'", "''")}'`).join(',');
  const realGameTitle = `SELECT UPPER(rg.game_id) FROM games rg WHERE TRIM(COALESCE(rg.title,''),' ™®©') <> '' AND UPPER(TRIM(rg.title)) <> UPPER(rg.game_id) AND LOWER(TRIM(COALESCE(rg.title,''),' ™®©')) NOT IN (${placeholders})`;
  const excluded = [...byTable].map(([table, { key, matches }]) =>
    `UPPER(${id}) NOT IN (SELECT UPPER(${key}) FROM ${table} WHERE (${matches.join(' OR ')}) AND (LOWER(TRIM(COALESCE(${columns[[...names].find(name => columns[name][0] === table)][2]},''),' ™®©')) NOT IN (${placeholders}) OR UPPER(${key}) NOT IN (${realGameTitle})))`);
  // Anything installed under /data/homebrew/ is homebrew or a recompilation, never a retail game.
  excluded.push(`UPPER(${id}) NOT IN (SELECT UPPER(game_id) FROM games WHERE LOWER(COALESCE(ftp_path,'')) LIKE '%/data/homebrew/%' OR LOWER(COALESCE(ftp_path,'')) LIKE '%\\data\\homebrew\\%')`);
  const official = officialPrefixes.map(prefix => `UPPER(${id}) GLOB '${prefix}${'[0-9]'.repeat(5)}'`).join(' OR ');
  return `(${official}) AND UPPER(${id}) NOT IN (${ids}) AND ${excluded.join(' AND ')}`;
}
module.exports = { classifyLibraryTitle, gameOnlySql, cleanTitleName, isPlaceholderTitleName };
