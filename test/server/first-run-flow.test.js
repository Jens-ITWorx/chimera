'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const test = require('node:test');

const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const connection = read('src/renderer/connection.js');
const html = read('renderer/index.html');

test('the home next step really connects and scans instead of focusing a hidden field', () => {
  assert.doesNotMatch(connection, /focusTarget = 'd-host'/);
  assert.match(connection, /home\.next\.connectAction[^]*?homeAction = 'connect'/);
  assert.match(connection, /home\.next\.scanAction[^]*?homeAction = 'scan'/);
  assert.match(connection, /closest\('\[data-home-action\]'\)[^]*?btn-\$\{action\.dataset\.homeAction\}/);
  assert.match(connection, /\$\('btn-connect'\)[^]*?setConnected\(true\);[^]*?loadDashboard\(\);/, 'the next step refreshes after connecting');
});

test('Settings opens on the PS5 connection with its own Connect button', () => {
  const page = html.slice(html.indexOf('<div id="page-settings"'));
  const firstCard = page.slice(page.indexOf('<div class="card"'), page.indexOf('<div class="card"', page.indexOf('<div class="card"') + 1));
  assert.match(firstCard, /id="settings-ps5-connection-card"/);
  assert.match(firstCard, /id="s-host"/);
  assert.match(firstCard, /data-home-action="connect"/);
  assert.match(read('src/renderer/navigation.js'), /appearance\|language\|ps5-connection\/\.test\(value\)\) return 'setup'/);
});

test('an empty library scans the PS5 when it is connected', () => {
  assert.match(read('src/renderer/games.js'), /\$\(state\.connected \? 'btn-scan' : 'btn-rescan-game-sources'\)/);
});

test('updates show a retry instead of loading forever', () => {
  const ecosystem = read('renderer/modules/ecosystem.js');
  assert.match(ecosystem, /async function loadEcosystemUpdates\(\) \{\n  let packets;\n  try \{[^]*?catch \(error\) \{[^]*?data-ecosystem-retry/);
  assert.match(ecosystem, /closest\('\[data-ecosystem-retry\]'\)\) loadEcosystemUpdates\(\)/);
  assert.doesNotMatch(ecosystem, /Upstreamcomponenten bijgewerkt|Update voorbereid/);
});

test('developer notification experiments are gone from the notifications page', () => {
  assert.doesNotMatch(html, /Color &amp; Encoding Experiments|btn-psn-exp-/);
  assert.doesNotMatch(read('renderer/modules/psnotify.js'), /_sendExp|btn-psn-exp-/);
});

// Owner decision 2026-11-06: the setup map is always visible, never behind a collapsible; on phones it becomes a list.
test('the start page shows the next step before the always-visible setup map, which becomes a list on phones', () => {
  const template = html.slice(html.indexOf('<template id="chimera-home-command-center-template">'), html.indexOf('</template>', html.indexOf('chimera-home-command-center-template')));
  assert.ok(template.indexOf('chimera-home-recommendation') < template.indexOf('chimera-home-map'), 'next step comes first');
  assert.doesNotMatch(template, /<details|chimera-home-readiness/, 'no collapsible and no tiles that repeat the map');
  const css = read('src/styles/chimera-system.css');
  assert.doesNotMatch(css, /\.chimera-home-map\{display:none\}/);
  assert.match(css, /@media \(max-width:700px\)\{[^@]*\.chimera-home-map\{display:grid/);
});

test('My games leads with Scan PS5 and keeps technical tools in the background', () => {
  const operations = html.slice(html.indexOf('class="game-library-operation-buttons"'), html.indexOf('id="bulk-hash-progress"'));
  assert.match(operations, /class="btn btn-accent" type="button" data-home-action="scan"/);
  assert.doesNotMatch(operations, /id="btn-hash-all-games" class="btn btn-accent"/);
  assert.match(read('src/renderer/modal.js'), /panel\.hidden = !\(Array\.isArray\(jobs\) && jobs\.length\);/, 'an empty conversion queue stays hidden');
  assert.match(connection, /homeAction === 'scan' && !state\.connected\) return setStatus/);
});

test('the trophy catalog import lives under PSN import, not on My trophies', () => {
  const css = read('renderer/styles/trophies.css');
  assert.match(css, /\[data-trophy-focus=library\] \.trophy-native-catalog/);
  assert.doesNotMatch(css, /\[data-trophy-focus=history\] \.trophy-native-catalog/);
});

test('search finds the PS5 address and password settings', () => {
  const routes = require('../../renderer/modules/navigation-routes');
  const general = routes.routes.find(route => route.id === 'settings/general');
  for (const word of ['ip', 'address', 'password', 'port', 'connect']) assert.ok(general.keywords.includes(word), word);
});
