'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const acorn = require('acorn');
const database = require('../../src/database');
const prospero = require('../../src/prospero');
const { createGameMetadataService } = require('../../src/services/game-metadata-service');
const { scanLocalLibraries } = require('../../src/services/local-library-scanner');
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-metadata-library-'));
  database.configure({ dataDir: path.join(root, 'db'), logger: { info() {}, warn() {}, error() {} } }); await database.initialize();
  const original = prospero.fetchGameMetadata;
  t.after(() => { prospero.fetchGameMetadata = original; database.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return root;
}

test('internal package controls leave the normal library and counts while diagnostic evidence stays intact',async t=>{
 await fixture(t);
 for(const id of ['CHIM00001','CHIM00002','CHIM00003','PPSA99099','PPSA54321'])database.upsertGame({game_id:id,title:id==='PPSA54321'?'Chimera Adventures':id,content_id:'',size:1});
 const normal=database.listLibraryTitles({includeCounts:true});assert.deepEqual(normal.items.map(item=>item.game_id),['PPSA54321']);assert.equal(normal.total,1);assert.equal(normal.platformCounts.all,1);
 assert.equal(database.listLibraryTitles({includeDiagnostics:true}).total,5);assert.equal(database.runQuery('SELECT COUNT(*) AS n FROM titles')[0].n,5);assert.equal(database.getGameCatalogHealth().total,1);
});
test('metadata for a genuinely scanned v3-only title survives fresh library reads without creating a console install', async t => {
  const root = await fixture(t), games = path.join(root, 'games'), folder = path.join(games, 'PPSA54321-app0');
  fs.mkdirSync(path.join(folder, 'sce_sys'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'sce_sys', 'param.json'), JSON.stringify({ titleId: 'PPSA54321', localizedParameters: { enUS: { titleName: 'Local title' } } }));
  fs.writeFileSync(path.join(folder, 'eboot.bin'), 'fixture');
  await scanLocalLibraries({ roots: [games], db: database });
  assert.equal(database.runQuery('SELECT count(*) AS n FROM games')[0].n, 0);
  prospero.fetchGameMetadata = async () => ({ name: 'Catalog title', publisher: 'Publisher', iconUrl: 'https://cdn.prosperopatches.com/fixture-icon.png', patches: [], fetchedAt: Date.now() });
  const service = createGameMetadataService({ db: database, fetchImpl: async () => ({ ok: true, text: async () => '', json: async () => ({ query: { pages: [] } }) }) });
  await service.fetchOne('PPSA54321');
  const title = database.listLibraryTitles({ search: 'PPSA54321' }).items[0];
  assert.equal(title.prospero_name, 'Catalog title'); assert.equal(title.prospero_icon_url, 'https://cdn.prosperopatches.com/fixture-icon.png');
  assert.equal(title.localCopies.length, 1); assert.equal(title.availability.confirmedInstallCount, 0);
  assert.equal(database.runQuery('SELECT count(*) AS n FROM console_installs')[0].n, 0);
  assert.equal(service.queue(['PPSA54321']), 0, 'a completed no-cover match is fresh rather than an endless queue');
});
test('local game artwork is projected as a durable fallback before any successful online lookup', async t => {
  const root = await fixture(t), games = path.join(root, 'games'), sys = path.join(games, 'PPSA54322-app0', 'sce_sys');
  fs.mkdirSync(sys, { recursive: true });
  fs.writeFileSync(path.join(sys, 'param.json'), JSON.stringify({ titleId: 'PPSA54322', localizedParameters: { enUS: { titleName: 'Offline title' } } }));
  const png = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
  fs.writeFileSync(path.join(sys, 'icon0.png'), png); fs.writeFileSync(path.join(sys, 'cover.png'), png);
  await scanLocalLibraries({ roots: [games], db: database, cacheDir: path.join(root, 'cache') });
  const title = database.listLibraryTitles({ search: 'PPSA54322' }).items[0];
  assert.match(title.prospero_icon_url, /PPSA54322\/local-icon\.png/);
  assert.match(title.prospero_cover_url, /PPSA54322\/local-cover\.png/);
  assert.equal(title.metadata.localArtworkSource, 'local-game-files');
});
function metadataEvent(context) {
  context.metadataUpdateRequests = new Map();
  const source = fs.readFileSync('src/renderer/library-events.js', 'utf8');
  const node = acorn.parse(source, { ecmaVersion: 'latest' }).body.find(item => item.type === 'ExpressionStatement' && item.expression.type === 'CallExpression'
    && item.expression.arguments[0]?.value === 'prospero:updated');
  let handler; context.window.pork.on = (_event, fn) => { handler = fn; };
  vm.runInNewContext(source.slice(node.start, node.end), context); return handler;
}
test('metadata events preserve the current v3 page, package evidence and object identity', async () => {
  const copies = [{ copyType: 'package-set' }], game = { game_id: 'PPSA54321', localCopies: copies }, page = [game];
  const calls = [], context = { state: { games: page, currentGame: null }, gamesRequestSequence: 4, _cheatIconMap: new Map(), renderGames() { calls.push('render'); },
    document: { querySelectorAll: () => [] }, window: { pork: { listGames() { throw new Error('legacy unpaged reload is forbidden'); }, listLibraryTitles: async input => {
      calls.push(input); return { items: [{ game_id: game.game_id, prospero_name: 'Catalog title', prospero_icon_url: '/cached/icon.png', localCopies: [] }] };
    } } } };
  await metadataEvent(context)({ game_id: game.game_id, data: { iconUrl: '/cached/icon.png' } });
  assert.equal(context.state.games, page); assert.equal(context.state.games[0], game); assert.equal(game.localCopies, copies);
  assert.equal(game.prospero_name, 'Catalog title'); assert.equal(calls[0].search, game.game_id); assert.ok(calls[0].limit <= 10);
});
test('metadata responses arriving after a new library request never repaint the old page', async () => {
  let release, rendered = 0;
  const game = { game_id: 'PPSA54321' }, context = { state: { games: [game], currentGame: null }, gamesRequestSequence: 1, _cheatIconMap: new Map(),
    renderGames() { rendered++; }, document: { querySelectorAll: () => [] }, window: { pork: {
      listGames: () => new Promise(resolve => { release = resolve; }), listLibraryTitles: () => new Promise(resolve => { release = resolve; }) } } };
  const pending = metadataEvent(context)({ game_id: game.game_id, data: {} }); context.gamesRequestSequence++;
  release({ items: [{ game_id: game.game_id, prospero_name: 'Late title' }] }); await pending;
  assert.equal(rendered, 0); assert.equal(game.prospero_name, undefined);
});
test('cards do not display a speculative metadata-enriching overlay', () => {
  assert.doesNotMatch(fs.readFileSync('renderer/modules/games.js', 'utf8'), /game-card-sync pending|Metadata: enriching/);
});

test('newer metadata refresh wins when requests finish out of order', async () => {
  const releases = [], game = { game_id: 'PPSA54321' };
  const context = { state: { games: [game], currentGame: null }, gamesRequestSequence: 1,
    renderGames() {}, document: { querySelectorAll: () => [] }, window: { pork: {
      listLibraryTitles: () => new Promise(resolve => releases.push(resolve)) } } };
  const handler = metadataEvent(context);
  const older = handler({ game_id: game.game_id, data: {} }), newer = handler({ game_id: game.game_id, data: {} });
  releases[1]({ items: [{ game_id: game.game_id, prospero_name: 'New' }] }); await newer;
  releases[0]({ items: [{ game_id: game.game_id, prospero_name: 'Old' }] }); await older;
  assert.equal(game.prospero_name, 'New');
});

test('metadata lookup failures persist backoff for a v3-only title without inventing artwork', async t => {
  await fixture(t);
  database.runMutatingSql("INSERT INTO titles (title_id, platform, name, sort_name, metadata_source) VALUES ('PPSA54323', 'ps5', 'Local', 'Local', 'local')");
  prospero.fetchGameMetadata = async () => ({ name: 'Online', fetchedAt: Date.now() });
  const service = createGameMetadataService({ db: database, logger: { warn() {} }, fetchImpl: async () => { throw new Error('offline'); } });
  await service.fetchOne('PPSA54323');
  assert.ok(database.getGame('PPSA54323').metadata_retry_at > Date.now());
  assert.equal(service.queue(['PPSA54323']), 0);
  assert.equal(database.listLibraryTitles({ search: 'PPSA54323' }).items[0].prospero_cover_url, '');
});

test('boxcover retrieval remains independent of unavailable patch metadata and preserves manual overrides', async t => {
  await fixture(t);
  database.runMutatingSql("INSERT INTO titles (title_id, platform, name, sort_name, metadata_source, metadata_json) VALUES ('PPSA54324', 'ps5', 'Fixture Game', 'Fixture Game', 'manual', '{\"consoleIconUrl\":\"/console/icon.png\"}')");
  database.ensureMetadataGame('PPSA54324');
  database.updateGame('PPSA54324', { metadata_override: JSON.stringify({ coverUrl: 'https://manual.example/front.jpg' }) });
  prospero.fetchGameMetadata = async () => { throw new Error('patch catalog unavailable'); };
  const { searchPage, imagesPage } = require('../fixtures/launchbox-cover-pages');
  const service = createGameMetadataService({ db: database, logger: { warn() {} }, fetchImpl: async url => ({ ok: true, text: async () => String(url).includes('/results?') ? searchPage() : imagesPage() }) });
  await assert.rejects(service.fetchOne('PPSA54324'), /patch catalog unavailable/);
  const row = database.getGame('PPSA54324');
  assert.equal(row.cover_source, 'launchbox-box-front-v1'); assert.equal(row.prospero_fetched_at, null);
  const view = database.listLibraryTitles({ search: 'PPSA54324' }).items[0];
  assert.equal(view.metadata.source, 'manual'); assert.equal(view.metadata.coverEvidence.platform, 'PS5'); assert.equal(view.metadata.consoleIconUrl, '/console/icon.png');
  const { applyMetadataOverride } = require('../../src/services/game-metadata-view');
  assert.equal(applyMetadataOverride(view).prospero_cover_url, 'https://manual.example/front.jpg');
});

test('unverified old covers are hidden and requeued despite otherwise fresh metadata', async t => {
  await fixture(t);
  database.upsertGame({ game_id: 'PPSA54325', title: 'Fixture Game' });
  database.updateProsperoData('PPSA54325', { name: 'Fixture Game', coverUrl: 'https://upload.wikimedia.org/wikipedia/en/a/aa/generic.jpg', coverSource: 'wikipedia-portrait-v3', coverFetchedAt: Date.now(), fetchedAt: Date.now() });
  assert.equal(database.listLibraryTitles({ search: 'PPSA54325' }).items[0].prospero_cover_url, '');
  assert.ok(database.getGamesDueMetadata().some(row => row.game_id === 'PPSA54325'));
  database.updateGameCover('PPSA54325', { coverSource: 'box-front-no-match-v3', coverFetchedAt: Date.now() });
  assert.equal(database.getGamesDueMetadata().some(row => row.game_id === 'PPSA54325'), true, 'old no-match results retry when community box fronts become supported');
  database.updateGameCover('PPSA54325', { coverSource: 'box-front-no-match-v4', coverFetchedAt: Date.now() });
  assert.equal(database.getGamesDueMetadata().some(row => row.game_id === 'PPSA54325'), false);
});

test('failed front asset caching cannot relabel an old generic image as a verified boxcover', async t => {
  const root = await fixture(t);
  database.upsertGame({ game_id: 'PPSA54326', title: 'Fixture Game' });
  database.updateProsperoData('PPSA54326', { name: 'Fixture Game', coverUrl: 'https://upload.wikimedia.org/wikipedia/en/a/aa/poster.jpg', coverSource: 'wikipedia-portrait-v3', coverFetchedAt: Date.now() });
  prospero.fetchGameMetadata = async () => ({ name: 'Fixture Game', fetchedAt: Date.now() });
  const { searchPage, imagesPage } = require('../fixtures/launchbox-cover-pages');
  const service = createGameMetadataService({ db: database, cacheDir: path.join(root, 'cache'), logger: { warn() {} }, fetchImpl: async url => {
    if (String(url).startsWith('https://images.launchbox-app.com/')) return { ok: false, status: 503 };
    return { ok: true, text: async () => String(url).includes('/results?') ? searchPage() : imagesPage() };
  } });
  const result = await service.fetchOne('PPSA54326');
  assert.equal(result.coverSource, undefined); assert.equal(result.coverEvidence, undefined);
  const row = database.getGame('PPSA54326'); assert.equal(row.cover_source, 'wikipedia-portrait-v3');
  assert.ok(row.metadata_retry_at > Date.now());
  const view = database.listLibraryTitles({ search: 'PPSA54326' }).items[0];
  assert.equal(view.prospero_cover_url, ''); assert.notEqual(view.metadata.coverEvidence?.policy, 'launchbox-box-front-v1');
});
test('home counts leave out a game whose every copy is gone, like My games does', async t => {
  const root = await fixture(t), games = path.join(root, 'games');
  for (const id of ['PPSA54401', 'PPSA54402']) {
    const folder = path.join(games, `${id}-app0`);
    fs.mkdirSync(path.join(folder, 'sce_sys'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'sce_sys', 'param.json'), JSON.stringify({ titleId: id, localizedParameters: { enUS: { titleName: `Game ${id}` } } }));
    fs.writeFileSync(path.join(folder, 'eboot.bin'), 'fixture');
    database.upsertGame({ game_id: id, title: `Game ${id}`, content_id: '', size: 1 });
  }
  await scanLocalLibraries({ roots: [games], db: database });
  assert.equal(database.getStats().totalGames, 2);
  fs.rmSync(path.join(games, 'PPSA54402-app0'), { recursive: true, force: true });
  await scanLocalLibraries({ roots: [games], db: database });
  assert.equal(database.listLibraryTitles({}).total, 1);
  assert.equal(database.getStats().totalGames, 1);
  assert.equal(database.getGameCatalogHealth().total, 1);
});

test('a game named "Patch Installer" by the PS5 or the provider keeps its package name and stays a game', async t => {
  await fixture(t);
  database.upsertGame({ game_id: 'CUSA04696', title: 'South Park™: The Stick of Truth™', content_id: '', size: 1 });
  database.upsertGame({ game_id: 'CUSA55555', title: 'Patch Installer', content_id: '', size: 1 });
  // The provider answers with the placeholder; the package name wins.
  database.updateProsperoData('CUSA04696', { name: 'Patch Installer' });
  assert.equal(database.runQuery("SELECT prospero_name FROM games WHERE game_id='CUSA04696'")[0].prospero_name, 'South Park™: The Stick of Truth™');
  // The console scan reported the placeholder as the title name.
  database.runMutatingSqlWithParams("UPDATE titles SET name='Patch Installer' WHERE title_id='CUSA04696'", {});
  const ids = database.listLibraryTitles({}).items.map(item => item.game_id);
  assert.ok(ids.includes('CUSA04696'), 'a real game is not hidden as a utility app');
  assert.ok(!ids.includes('CUSA55555'), 'a title known only as Patch Installer stays a utility app');
});

test('migration 33 gives placeholder-named titles their package name', async t => {
  await fixture(t);
  database.upsertGame({ game_id: 'CUSA07904', title: 'Call of Duty®: Modern Warfare® 2 Campaign Remastered', content_id: '', size: 1 });
  database.runMutatingSqlWithParams("UPDATE titles SET name='Patch Installer', sort_name='Patch Installer' WHERE title_id='CUSA07904'", {});
  database.runMutatingSqlWithParams("UPDATE games SET prospero_name='Patch Installer' WHERE game_id='CUSA07904'", {});
  const migration = require('../../src/database/migrations/0033-repair-placeholder-title-names');
  migration.up({ run: sql => database.runMutatingSqlWithParams(sql, {}) });
  assert.equal(database.runQuery("SELECT name FROM titles WHERE title_id='CUSA07904'")[0].name, 'Call of Duty®: Modern Warfare® 2 Campaign Remastered');
  assert.equal(database.runQuery("SELECT prospero_name FROM games WHERE game_id='CUSA07904'")[0].prospero_name, 'Call of Duty®: Modern Warfare® 2 Campaign Remastered');
});
