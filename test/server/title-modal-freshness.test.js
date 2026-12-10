'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const acorn = require('acorn');
const source = fs.readFileSync('src/renderer/modal.js', 'utf8');
const functions = new Map(acorn.parse(source, { ecmaVersion: 'latest' }).body.filter(node => node.type === 'FunctionDeclaration').map(node => [node.id.name, source.slice(node.start, node.end)]));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function fixture() {
  const nodes = new Map(), requests = new Map(), images = [];
  const $ = id => { if (!nodes.has(id)) nodes.set(id, { textContent: '', hidden: true, dataset: {}, style: { setProperty() {} }, classList: { toggle() {} } }); return nodes.get(id); };
  const context = vm.createContext({ $, state: { connected: false }, document: { body: { classList: { contains: () => false } } }, applyMainAction() {}, Image: function () { images.push(this); }, titleHue: () => 0, escHtml: String, fmt: String, fmtAge: String, formatGameTimestamp: String, tryParseJson: (_, fallback) => fallback, renderModalMetrics() {}, resetModalTabs() {}, renderProsperoData() {}, renderCheatsPanel() {}, renderHashSection: async () => {}, renderManagePanel: async () => {}, isPs5NativeWorkspaceTitle: () => false, setStatus(error) { throw new Error(error); }, window: { chimeraLibraryModel: { items: value => value, isInstalled: () => false, hasLocalCopy: () => false }, pork: { listLibraryTitles: ({ search }) => { const request = deferred(); requests.set(search, request); return request.promise; }, listBackups: async () => [] } } });
  vm.runInContext('let modalRevision = 0;\n' + functions.get('openModal'), context);
  const close = functions.get('closeModal');
  vm.runInContext(close.slice(0, close.indexOf('  uploadLocalPath')) + '\n}', context);
  return { context, $, requests, images, open: id => context.openModal(id) };
}
test('out-of-order title requests and closed dialogs cannot replace the latest title', async () => {
  const f = fixture(); const old = f.open('PPSA10001'), latest = f.open('PPSA10002');
  f.requests.get('PPSA10002').resolve([{ game_id: 'PPSA10002', title: 'Latest' }]); await latest;
  f.requests.get('PPSA10001').resolve([{ game_id: 'PPSA10001', title: 'Old' }]); await old;
  assert.equal(f.$('modal-title').textContent, 'Latest'); assert.equal(f.context.state.currentGame.game_id, 'PPSA10002');
  const pending = f.open('PPSA10003'); f.context.closeModal();
  f.requests.get('PPSA10003').resolve([{ game_id: 'PPSA10003' }]); await pending;
  assert.equal(f.context.state.currentGame, null); assert.equal(f.$('modal-overlay').hidden, true);
});
test('late artwork from an older modal generation cannot repaint the current banner', () => {
  const f = fixture(), render = functions.get('renderProsperoData');
  vm.runInContext(render.slice(0, render.indexOf("  const icon =")) + '\n}', f.context);
  f.context.renderProsperoData({ game_id: 'PPSA10001', prospero_banner_url: 'old.png' });
  vm.runInContext('modalRevision++', f.context);
  f.context.renderProsperoData({ game_id: 'PPSA10002', prospero_banner_url: 'new.png' });
  f.images[1].onload(); f.images[0].onload();
  assert.equal(f.$('modal-banner').style.backgroundImage, "url('new.png')");
  f.context.closeModal(); f.images[1].onload(); assert.equal(f.$('modal-banner').style.backgroundImage, '');
});

test('late cheat results cannot replace the current title cheats', async () => {
  const f = fixture(), waiting = new Map(); let active = 'A';
  f.context.window.pork.cheatsForGame = id => { const request = deferred(); waiting.set(id, request); return request.promise; };
  f.context.renderCheatFileBlock = file => file.name;
  Object.assign(f.context.window, { chimeraTitleWorkspace: require('../../renderer/modules/title-workspace'), t: (_, fallback) => fallback, tf: (_, fallback) => fallback });
  const cheats = fs.readFileSync('renderer/modules/cheats.js', 'utf8');
  const node = acorn.parse(cheats, { ecmaVersion: 'latest' }).body.find(item => item.type === 'FunctionDeclaration' && item.id.name === 'renderCheatsPanel');
  vm.runInContext(cheats.slice(node.start, node.end), f.context);
  const old = f.context.renderCheatsPanel({ game_id: 'A' }, () => active === 'A'); active = 'B';
  const latest = f.context.renderCheatsPanel({ game_id: 'B' }, () => active === 'B');
  waiting.get('B').resolve([{ name: 'B cheats', data: { mods: [] } }]); await latest;
  waiting.get('A').resolve([{ name: 'A cheats', data: { mods: [] } }]); await old;
  assert.match(f.$('modal-cheats-body').innerHTML, /B cheats/);
  assert.doesNotMatch(f.$('modal-cheats-body').innerHTML, /A cheats/);
});

test('game details open while the optional integrity panel is loading', async () => {
  const f = fixture();
  const started = deferred(), finish = deferred();
  f.context.renderHashSection = () => { started.resolve(); return finish.promise; };
  const pending = f.open('PPSA10004');
  f.requests.get('PPSA10004').resolve([{ game_id: 'PPSA10004', title: 'Selected' }]);
  await started.promise;
  assert.equal(f.$('modal-overlay').hidden, false);
  finish.resolve();
  await pending;
});
