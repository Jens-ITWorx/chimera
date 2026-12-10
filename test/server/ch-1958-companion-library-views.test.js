'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCompanionActionsService } = require('../../src/services/companion-actions-service');

const device = { id: 'dev-1' };
const ip = '10.0.0.5';

// Nothing here reaches a PS5: routes, lists and trophy reads are plain values.
function harness({ routes = {}, titles = [], sets = {}, keys = {}, history = [], kept = [], profile = 'console-a' } = {}) {
  const asked = []; const invoked = [];
  const invoke = async (name, input) => {
    invoked.push([name, input]);
    if (name === 'install:route') return routes[input.titleId] || { route: null, state: 'unavailable' };
    if (name === 'trophy:history-import:library') return { titles: history };
    if (name === 'trophy:ps5-catalog:kept') return { items: kept };
    if (name === 'ecosystem:saves:list') return [];
    if (name === 'ps5-native-packages:restore-plan') return { planToken: 'token', confirmation: 'INSTALL PS5 DEBUG PACKAGE' };
    if (name === 'ps5-native-packages:restore') return { operationId: 'op-1' };
    return null;
  };
  const service = createCompanionActionsService({
    invoke, packageSetFor: key => sets[key] || null, titleKey: id => keys[id] || null, activeProfile: () => profile, random: size => Buffer.alloc(size, 1),
    listTitles: async filter => { asked.push(filter); return { total: titles.length, items: titles.slice(filter.offset, filter.offset + filter.limit) }; },
    titleName: id => `Game ${id}`,
  });
  return { service, asked, invoked };
}
const route = extra => ({ route: 'ps5-package', state: 'ready', proof: 'partial', relation: 'not-installed', ...extra });
const pkg = { copyType: 'package-set', availabilityState: 'available', relativePath: 'PPSA/pkg', sizeBytes: 5e9 };

test('the PS5 list asks only for games Chimera still has, and shows only those with a checked package', async () => {
  const titles = [
    { id: 11, game_id: 'PPSA00001', name: 'Packaged' },
    { id: 12, game_id: 'PPSA00002', name: 'Folder only' },
    { id: 13, game_id: 'PPSA00003', name: 'Package gone' },
    { id: 14, game_id: 'CUSA00004', name: 'A PS4 game' },
  ];
  const routes = { PPSA00001: route(), PPSA00002: route({ route: 'build-then-install' }), PPSA00003: route() };
  const { service, asked } = harness({ titles, routes, sets: { 11: 501 } });
  const list = await service.library(device, ip, {});
  assert.deepEqual(list.items.map(item => [item.titleId, item.plan]), [['PPSA00001', true]]);
  assert.equal(asked[0].platform, 'ps5');
  assert.equal(asked[0].backed_up, true);
});

test('TV library detail gets a longer UTF-8 bounded name and keeps the title ID', async () => {
  const titleId = 'PPSA91001';
  const titles = [{ id: 11, game_id: titleId, name: 'Étoiles du Nord — '.repeat(8) }];
  const { service } = harness({ titles, routes: { [titleId]: route() }, sets: { 11: 501 } });
  const { items: [item] } = await service.library(device, ip);
  assert.equal(item.titleId, titleId);
  assert.ok(item.name.length > 48);
  assert.ok(Buffer.byteLength(item.name, 'utf8') <= 96);
  assert.ok(titles[0].name.startsWith(item.name));
});

test('a package install names the game by the number Chimera gave it, also after a restart', async () => {
  const titles = [{ id: 11, game_id: 'PPSA00001', name: 'Packaged' }];
  const listed = harness({ titles, routes: { PPSA00001: route() }, sets: { 11: 501 } });
  await listed.service.library(device, ip, {});
  const plan = await listed.service.plan(device, ip, { titleId: 'PPSA00001' });
  await listed.service.confirm(device, ip, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode });
  const restore = listed.invoked.filter(call => call[0].startsWith('ps5-native-packages:restore'));
  assert.deepEqual(restore.map(call => [call[1].titleId, call[1].packageSetId]), [[11, 501], [11, 501]]);
  // Never listed in this run: the number is looked up.
  const fresh = harness({ routes: { PPSA00001: route() }, sets: { 11: 501 }, keys: { PPSA00001: 11 } });
  assert.ok((await fresh.service.plan(device, ip, { titleId: 'PPSA00001' })).planId);
  await assert.rejects(harness({ routes: { PPSA00001: route() }, sets: { 11: 501 } }).service.plan(device, ip, { titleId: 'PPSA00001' }), { code: 'COMPANION_ROUTE_UNAVAILABLE' });
});

test('the PS4 list shows PS4 games with a .pkg, and nothing can be planned from it', async () => {
  const titles = [
    { id: 21, game_id: 'CUSA00001', name: 'Set', localCopies: [pkg] },
    { id: 22, game_id: 'CUSA00002', name: 'Loose file', localCopies: [{ copyType: 'archive', availabilityState: 'available', relativePath: 'PS4/Loose.PKG', sizeBytes: 2e9 }] },
    { id: 23, game_id: 'CUSA00003', name: 'Folder', localCopies: [{ copyType: 'folder', availabilityState: 'available', relativePath: 'PS4/Folder' }] },
    { id: 24, game_id: 'CUSA00004', name: 'Gone', localCopies: [{ ...pkg, availabilityState: 'missing' }] },
    { id: 25, game_id: 'CUSA00005', name: 'On the PS5', localCopies: [pkg] },
  ];
  const routes = { CUSA00005: { route: 'ps4-package', state: 'waiting', relation: 'reinstall', installedVersion: '01.02' } };
  const { service, asked } = harness({ titles, routes });
  const list = await service.library(device, ip, { platform: 'ps4' });
  assert.deepEqual(list.items.map(item => [item.titleId, item.state, item.plan, item.sizeText]), [
    ['CUSA00001', 'new', false, '5.0 GB'], ['CUSA00002', 'new', false, '2.0 GB'], ['CUSA00005', 'installed', false, '5.0 GB']]);
  assert.equal(asked[0].platform, 'ps4');
  await assert.rejects(service.plan(device, ip, { titleId: 'CUSA00001' }), { code: 'COMPANION_TITLE' });
});

test('"on this PS5" lists what the scan saw on the chosen console, PS4 and PS5 together', async () => {
  const seen = (profile, version, state = 'observed') => ({ consoleProfileId: profile, installedVersion: version, installState: state });
  const titles = [
    { id: 31, game_id: 'PPSA00001', name: 'Here', consoleInstalls: [seen('console-a', '01.004.000')], localCopies: [pkg] },
    { id: 32, game_id: 'CUSA00002', name: 'Old one', consoleInstalls: [seen('console-a', '01.00')] },
    { id: 33, game_id: 'PPSA00003', name: 'Other console', consoleInstalls: [seen('console-b', '01.00')] },
    { id: 34, game_id: 'PPSA00004', name: 'Removed', consoleInstalls: [seen('console-a', '01.00', 'absent')] },
  ];
  const { service, asked, invoked } = harness({ titles });
  const list = await service.library(device, ip, { view: 'installed' });
  assert.deepEqual(list.items.map(item => [item.titleId, item.state, item.installed, item.packaged, item.plan]), [
    ['PPSA00001', 'installed', '01.004.000', true, false], ['CUSA00002', 'installed', '01.00', false, false]]);
  assert.equal(asked[0].installed, true);
  assert.equal(invoked.some(call => call[0] === 'install:route'), false);
});

test('one game opens with every trophy, hides secrets until earned, and can show only the missing ones', async () => {
  const kept = [{ titleId: 'PPSA00001', game: { title: 'Astro Bot' }, trophies: [
    { name: 'All done', description: 'Earn every trophy', grade: 'platinum', hidden: false, earned: true, earnedDateTime: new Date(Date.now() - 60_000).toISOString() },
    { name: 'The secret ending', description: 'Beat the last boss', grade: 'gold', hidden: true, earned: false },
    { name: 'Found it', description: 'A hidden room', grade: 'silver', hidden: true, earned: true, earnedDateTime: null },
    { name: 'Odd', grade: 'wood', hidden: false, earned: null },
  ] }];
  const { service } = harness({ kept });
  const page = await service.trophyGame(device, ip, { titleId: 'ppsa00001' });
  assert.deepEqual([page.game, page.titleId, page.earned, page.total, page.missing, page.fromConsole, page.next], ['Astro Bot', 'PPSA00001', 2, 4, 1, true, null]);
  assert.deepEqual(page.items.map(item => [item.trophy, item.grade, item.state, item.when !== '']), [
    ['All done', 'platinum', 'earned', true], ['Hidden trophy', 'gold', 'missing', false], ['Found it', 'silver', 'earned', false], ['Odd', 'bronze', 'unknown', false]]);
  assert.doesNotMatch(JSON.stringify(page), /secret ending|last boss/, 'a hidden trophy stays hidden until it is earned');
  const missing = await service.trophyGame(device, ip, { titleId: 'PPSA00001', filter: 'missing', lang: 'nl' });
  assert.deepEqual(missing.items.map(item => item.trophy), ['Verborgen trophy', 'Odd']);
});

test('the trophy page gives the cover, the count per grade and the trophy icons, but never the icon of a hidden trophy', async () => {
  const kept = [{ titleId: 'PPSA00001', game: { title: 'Astro Bot' }, trophies: [
    { id: 0, name: 'All done', grade: 'platinum', hidden: false, earned: false, iconUrl: '/pork-cache/trophy-icons/a/trop000.png' },
    { id: 1, name: 'Secret', grade: 'gold', hidden: true, earned: false, iconUrl: '/pork-cache/trophy-icons/a/trop001.png' },
    { id: 2, name: 'Got it', grade: 'gold', hidden: false, earned: true, iconUrl: '/pork-cache/trophy-icons/a/trop002.png' },
    { id: 3, name: 'No icon', grade: 'bronze', hidden: false, earned: true },
  ] }];
  const drawn = [];
  const invoke = async name => (name === 'trophy:ps5-catalog:kept' ? { items: kept } : name === 'trophy:history-import:library' ? { titles: [] } : null);
  const service = createCompanionActionsService({ invoke, listTitles: async () => ({ total: 0, items: [] }), packageSetFor: () => null, random: size => Buffer.alloc(size, 1),
    coverFile: url => (String(url).startsWith('/pork-cache/') ? `file:${url}` : null), titleArt: () => '/pork-cache/covers/astro.png',
    renderCover: async () => Buffer.alloc(3), renderIcon: async file => { drawn.push(file); return Buffer.alloc(96 * 96 * 3, 7); } });
  const page = await service.trophyGame(device, ip, { titleId: 'PPSA00001' });
  assert.equal(page.cover, true);
  assert.equal(page.art, 'PPSA00001');
  assert.deepEqual([page.platinumEarned, page.platinumTotal, page.goldEarned, page.goldTotal, page.bronzeEarned, page.bronzeTotal, page.silverTotal], [0, 1, 1, 2, 1, 1, 0]);
  assert.deepEqual(page.items.map(item => [item.id, item.icon]), [[0, true], [1, false], [2, true], [3, false]]);
  assert.equal((await service.trophyIcon(device, ip, { titleId: 'ppsa00001', trophy: '2' })).binary.length, 96 * 96 * 3);
  await assert.rejects(service.trophyIcon(device, ip, { titleId: 'PPSA00001', trophy: '1' }), { code: 'COMPANION_NO_ICON' }, 'a hidden trophy gives no icon');
  await assert.rejects(service.trophyIcon(device, ip, { titleId: 'PPSA00009', trophy: '0' }), { code: 'COMPANION_NO_ICON' }, 'only icons of a page that was given');
  assert.deepEqual(drawn, ['file:/pork-cache/trophy-icons/a/trop002.png']);
});

test('without a list from the PS5 the imported history is used, and an unknown game is refused', async () => {
  const history = [{ titleId: 'CUSA00002', name: 'A PS4 game', trophies: Array.from({ length: 25 }, (_, index) => ({ name: `T${index}`, grade: 'bronze', hidden: false, earned: index < 5 })) }];
  const { service } = harness({ history });
  const first = await service.trophyGame(device, ip, { titleId: 'CUSA00002' });
  assert.deepEqual([first.game, first.fromConsole, first.items.length, first.next], ['A PS4 game', false, 20, 20]);
  assert.equal((await service.trophyGame(device, ip, { titleId: 'CUSA00002', offset: 20 })).items.length, 5);
  await assert.rejects(service.trophyGame(device, ip, { titleId: 'PPSA09999' }), { code: 'COMPANION_NO_TROPHIES', statusCode: 404 });
  await assert.rejects(service.trophyGame(device, ip, { titleId: '../etc' }), { code: 'COMPANION_TITLE' });
  const list = await service.trophies(device, ip, {});
  assert.equal(list.items[0].titleId, 'CUSA00002', 'the list of games says which game each row is');
});

test('a letter starts the list there, and anything else is ignored', async () => {
  const titles = [{ id: 11, game_id: 'PPSA00001', name: 'Packaged' }];
  const { service, asked } = harness({ titles, routes: { PPSA00001: route() }, sets: { 11: 501 } });
  await service.library(device, ip, { from: 'm' });
  await service.library(device, ip, { from: 'MM' });
  await service.library(device, ip, { from: "'; DROP" , view: 'installed' });
  assert.deepEqual(asked.map(filter => filter.from), ['M', undefined, undefined]);
  assert.equal(asked[2].installed, true);
});

test('the library starts at a letter in the database query itself', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync('src/services/v3-library-service.js', 'utf8');
  assert.match(source, /\/\^\[A-Z\]\$\/\.test\(from\)/, 'only one plain letter reaches the query');
});

test('trophies read from the PS5 itself come first and replace the imported history of the same game', async () => {
  const history = [
    { titleId: 'PPSA00001', name: 'Astro (history)', trophies: [{ earned: true, grade: 'bronze' }, { earned: false, grade: 'gold' }] },
    { titleId: 'CUSA00002', name: 'A PS4 game', trophies: [{ earned: true, grade: 'platinum' }] },
  ];
  const kept = [
    { titleId: 'PPSA00001', game: { title: 'Astro Bot' }, trophies: [{ earned: true, grade: 'platinum' }, { earned: true, grade: 'gold' }, { earned: null, grade: 'bronze' }] },
    { titleId: 'PPSA00009', game: {}, trophies: [{ earned: false, grade: 'bronze' }] },
    { titleId: 'PPSA00008', game: { title: 'Empty read' }, trophies: [] },
  ];
  const { service } = harness({ history, kept });
  assert.deepEqual((await service.trophies(device, ip, {})).items, [
    { game: 'Astro Bot', titleId: 'PPSA00001', earned: 2, total: 3, platinum: true },
    { game: 'Game PPSA00009', titleId: 'PPSA00009', earned: 0, total: 1, platinum: false },
    { game: 'A PS4 game', titleId: 'CUSA00002', earned: 1, total: 1, platinum: true },
  ]);
});
