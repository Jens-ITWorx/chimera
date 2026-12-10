'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const test = require('node:test');

const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const ecosystem = read('renderer/modules/ecosystem.js');

test('Apps lead with your own homebrew and fold the catalogs away', () => {
  const panel = ecosystem.slice(ecosystem.indexOf('data-ecosystem-panel="homebrew"'), ecosystem.indexOf('data-ecosystem-panel="sources"'));
  assert.ok(panel.indexOf("et('apps.mine'") < panel.indexOf('ChimeraNativeHomebrew'), 'my apps come first');
  assert.match(panel, /<details id="ecosystem-homebrew-store"[^>]*>[^]*ChimeraProsperoStore[^]*<\/details>/);
  assert.match(read('src/renderer/native-homebrew.js'), /<details id="native-add-apps"[^>]*>/);
  assert.match(panel, /class="card chimera-expert-only"><div class="card-header ecosystem-card-header"><div><h3>PacBrew Catalog/);
  assert.match(read('src/styles/components.css'), /body:not\(\.chimera-expert-mode\) \.chimera-expert-only\{display:none!important\}/);
});

test('long lists start collapsed', () => {
  assert.match(ecosystem, /group\.id === 'ready' \|\| \(group\.id === 'version' && group\.items\.length <= 8\) \? 'open' : ''/);
  assert.match(ecosystem, /<details class="ecosystem-raw-config"><summary>\$\{et\('capabilities\.show'/);
  assert.match(read('src/renderer/operations.js'), /rows\.slice\(0, 5\)\.join\(''\) \+ older/);
});

test('trophies explain an offline PS5 instead of a generic read failure', () => {
  const page = read('src/renderer/trophies-page.js');
  assert.match(page, /ps5CatalogErrors\.set\(id, `\$\{error\.code \|\| ''\} \$\{error\.message\}`\.trim\(\)\)/);
  assert.match(page, /UNAVAILABLE\|NOT_CONNECTED[^]*?trophies\.library\.ps5Offline/);
});

test('text, focus and touch targets stay readable and usable', () => {
  const system = read('src/styles/chimera-system.css');
  assert.match(system, /:where\(a,button,input,select,textarea,summary,\[tabindex\]\):focus-visible\{outline:2px solid var\(--accent\)!important/);
  assert.match(system, /@media \(pointer:coarse\)\{\.btn,\.btn-sm,\.btn-xs\{min-height:44px!important\}\}/);
  assert.doesNotMatch(read('src/styles/features.css'), /\.cheats-dl-current\{[^}]*color:#555/);
  assert.doesNotMatch(read('src/styles/pages.css'), /\.sm-lt\{color:rgba\(255,255,255,\.25\)/);
  // Body text is at least 12px; 11px remains only for uppercase labels, badges, keys and similar chrome.
  for (const file of ['src/styles/features.css', 'src/styles/pages.css', 'src/styles/components.css']) {
    for (const [rule, selector, body] of read(file).matchAll(/([^{}]+)\{([^{}]*font-size:\s*11px[^{}]*)\}/g)) {
      assert.ok(/uppercase/.test(body) || /badge|kbd|dot|chevron|count|pill|tag\b|label|kicker|eyebrow|mono/i.test(selector), `${file}: ${rule.trim().slice(0, 80)}`);
    }
  }
});

test('a downloaded update and a game backup say what happens next', () => {
  assert.match(ecosystem, /item\.stagedVersion \? `<em class="hint">\$\{state\.connected \? et\('u\.installAbove'[^]*?et\('u\.connectToInstall'/);
  assert.match(ecosystem, /<div class="ecosystem-plan-safety chimera-expert-only"><strong>Chimera Sentinel/);
  assert.doesNotMatch(ecosystem, /Install selected update|Safe Payload Manager update flow|Attention required/);
  // CH-1904: backing up from the PS5 lives only in the game detail footer.
  assert.match(read('src/renderer/modal.js'), /window\.t\('games\.backup\.queued'/);
});

test('the expert-only service check stays out of the normal Payloads page', () => {
  assert.match(read('renderer/index.html'), /<div class="card jb-card chimera-expert-only" id="console-services-card">/);
  assert.match(read('renderer/modules/payload.js'), /!document\.body\.classList\.contains\('chimera-expert-mode'\)\) return;/);
});

test('the guided fPKG button asks for the PS5 before a step that needs it', () => {
  assert.match(read('src/renderer/modal.js'), /if \(step\.step !== 'build' && !state\.connected\) return setPs5Status\(window\.t\('connection\.connectFirst'/);
});

test('Send payloads shows normal users only what they can use, in plain words', () => {
  const html = read('renderer/index.html');
  for (const id of ['ps5-payload-manager-card', 'pldmgr-persistence-panel', 'autoloader-snapshots-section']) assert.match(html, new RegExp(`class="[^"]*chimera-expert-only[^"]*" id="${id}"|id="${id}" class="[^"]*chimera-expert-only`));
  // CH-1903: the cross-page payload stepper is replaced by section tabs in the route header.
  assert.doesNotMatch(html, /payload-workspace-nav|data-payload-stage/);
  assert.doesNotMatch(html, /raw TCP connection|Chimera Payload Library &amp; Sender|Online Payload Catalog/);
  const payload = read('renderer/modules/payload.js');
  assert.doesNotMatch(payload, /'n\/b'|'n\/a'/);
  assert.match(payload, /ECONNREFUSED[^]*?payload\.managerOffline/);
  const routes = read('src/renderer/navigation-routes.js');
  assert.match(routes, /tab: 'components', keywords: \['projects', 'releases'\], expert: true/);
  assert.match(routes, /page: 'elf-arsenal', keywords: \['payload', 'sender'\], expert: true/);
});

test('a game links to its updates and PS5 status leads with readiness', () => {
  assert.match(read('renderer/index.html'), /data-game-target="updates" data-game-route="library\/updates"/);
  const ecosystem = read('renderer/modules/ecosystem.js');
  assert.match(ecosystem, /consumeGameWorkspaceContext\('updates'\)/);
  assert.match(ecosystem, /<div id="ecosystem-overview">[^\n]*<\/div><div id="etahen-link-root"><\/div>/);
});

test('an offline PS5 service shows Offline, not a socket error code', () => {
  const ecosystem = read('renderer/modules/ecosystem.js');
  assert.match(ecosystem, /service\.error && !\/\^E\[A-Z\]\+\$\/\.test\(service\.error\)/);
  assert.match(ecosystem, /!\/ECONNREFUSED\|ETIMEDOUT\|EHOSTUNREACH\/\.test\(packet\.error \|\| ''\)/);
});
