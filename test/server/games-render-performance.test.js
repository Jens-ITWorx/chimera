'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const libraryModel = require('../../renderer/modules/library-model');

test('Games builds only the visible mode, retains unchanged cards on append and refreshes changed evidence', () => {
  const created = [];
  function node(tag) {
    const element = { tag, dataset: {}, children: [], style: { setProperty() {} }, classList: { add() {}, toggle() {} }, querySelector() { return null; }, setAttribute() {}, appendChild(child) { this.children.push(child); child.parent = this; }, replaceWith(next) { const index = this.parent.children.indexOf(this); this.parent.children[index] = next; next.parent = this.parent; }, remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); } };
    Object.defineProperty(element, 'innerHTML', { set(value) { this.html = value; this.children = []; } }); return element;
  }
  const elements = new Map();
  const $ = id => { if (!elements.has(id)) elements.set(id, node(id)); return elements.get(id); };
  const state = { games: [{ game_id: 'PPSA00001' }, { game_id: 'PPSA00002' }], gameRenderLimit: 20, filter: 'all', platformFilter: 'all', firmwareFilter: 'all', gameView: 'grid' };
  const window = { pork: { on() {} }, t: (_, fallback) => fallback, tf: (_, fallback) => fallback, chimeraLibraryModel: require('../../renderer/modules/library-model'), i18n: { current: 'en', apply() {} } };
  const context = vm.createContext({ state, window, $, document: { querySelectorAll: () => [], createElement(tag) { created.push(tag); return node(tag); } }, _gameHashSummary: new Map(), escHtml: String, titleHue: () => 0, renderFwPills: () => '', fmt: String });
  const source = fs.readFileSync('renderer/modules/games.js', 'utf8').split('async function editGameMetadata')[0];
  vm.runInContext(source, context); vm.runInContext('renderGames()', context);
  assert.equal(created.filter(tag => tag === 'tr').length, 0);
  const original = $('games-grid').children[0];
  state.games.push({ game_id: 'PPSA00003' }); vm.runInContext('renderGames()', context);
  assert.equal($('games-grid').children.length, 3); assert.equal($('games-grid').children[0], original);
  assert.equal(created.filter(tag => tag === 'article').length, 3);
  state.games[0] = { ...state.games[0], shadow_mount: { state: 'installed', formats: [] } }; vm.runInContext('renderGames()', context);
  assert.notEqual($('games-grid').children[0], original);
  state.gameView = 'table'; vm.runInContext('renderGames()', context);
  assert.equal($('games-grid').children.length, 0); assert.equal($('games-tbody').children.length, 3);
});
