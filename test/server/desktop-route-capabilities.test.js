'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const contract = require('../../renderer/modules/navigation-routes');

test('the real Desktop preload identifies routes requiring Chimera Server', () => {
  let desktop;
  const electron = { ipcRenderer: {}, contextBridge: { exposeInMainWorld(name, api) { if (name === 'pork') desktop = api; } } };
  const read = file => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
  vm.runInNewContext(read('preload.js'), { require: name => { assert.equal(name, 'electron'); return electron; } });
  const route = id => contract.routes.find(item => item.id === id);
  for (const id of ['console/remote-play', 'library/updates', 'payloads/roms', 'protection/saves']) {
    assert.equal(contract.requiresServer(route(id), desktop), true, id);
    assert.equal(contract.requiresServer(route(id), { isWebMode: true }), false, id);
  }
  for (const id of ['home', 'library/games', 'console/status', 'payloads/homebrew', 'settings/general', 'settings/catalog']) {
    assert.equal(contract.requiresServer(route(id), desktop), false, id);
  }
  assert.match(read('src/renderer/navigation.js'), /if \(serverRequired\)[\s\S]+return;[\s\S]+await hydrateRoute\(/);
});
