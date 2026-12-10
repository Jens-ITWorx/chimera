'use strict';
// CH-1901: the visible defects from the UX audit stay gone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const repo = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(repo, file), 'utf8');
const files = dir => fs.readdirSync(path.join(repo, dir)).filter(name => name.endsWith('.js')).map(name => `${dir}/${name}`);
const generated = new Set(['renderer/modules/modal.js', 'renderer/modules/title-workspace.js', 'renderer/modules/install-destination.js', 'renderer/modules/operations.js', 'renderer/modules/navigation.js', 'renderer/modules/settings.js', 'renderer/modules/i18n.js', 'renderer/modules/state.js']);
const rendererSources = [...files('renderer/modules'), ...files('src/renderer')].filter(file => !generated.has(file));
const en = JSON.parse(read('build/lang/en.json')).strings;
const nl = JSON.parse(read('build/lang/nl.json')).strings;

test('renderer sources contain no broken encoding', () => {
  const broken = new RegExp('[ðÃ][\u0080-¿Ÿœ‘-”‚-„]|â€|ðŸ');
  for (const file of [...rendererSources, 'renderer/index.html']) {
    assert.doesNotMatch(read(file), broken, file);
  }
});

test('all dates go through one formatter that follows language and the 24-hour setting', () => {
  const direct = /new Date\([^;]*?\)\.toLocale(?:Date|Time)?String\(/;
  for (const file of rendererSources) {
    const source = read(file).split('\n').filter(line => !line.includes('chimeraDateFallback')).join('\n');
    assert.doesNotMatch(source, direct, file);
  }
  const state = read('src/renderer/state.js');
  assert.match(state, /function chimeraDateTime\(/);
  assert.match(state, /hourCycle: _timeFormat === '24h'/);
  assert.match(read('renderer/modules/init.js'), /_timeFormat = s\.timeFormat/);
});

test('the Mark as buttons are gone; installed and backed up stay derived', () => {
  assert.doesNotMatch(read('renderer/index.html'), /btn-manage-toggle-/);
  assert.doesNotMatch(read('renderer/modules/manage.js'), /btn-manage-toggle-|Mark as /);
});

test('a comparison without data does not claim that evidence matches', () => {
  const source = read('src/renderer/trophies-page.js');
  assert.match(source, /trophies\.nothingToCompare/);
  assert.ok(en['trophies.nothingToCompare'] && nl['trophies.nothingToCompare']);
});

test('not configured and offline stay apart on App and payload updates', () => {
  const source = read('renderer/modules/ecosystem.js');
  // CH-1902: the shared prerequisite now tells "not set up" and "does not answer" apart here.
  assert.match(source, /consolePrerequisite\([^;]*'payload-library'/);
  assert.match(source, /u\.helperTitle/);
  assert.doesNotMatch(read('src/renderer/state.js'), /'pldmgr-version'\)\.textContent = 'offline'/);
});

test('raw transport errors never reach the screen', () => {
  const state = read('src/renderer/state.js');
  const start = state.indexOf('function plainTransportError');
  const body = state.slice(start, state.indexOf('\n}', start) + 2);
  const context = { window: { t: (_key, fallback) => fallback } };
  const plain = new Function('window', `${body}; return plainTransportError;`)(context.window);
  assert.doesNotMatch(plain('connect ECONNREFUSED 127.0.0.1:8084'), /ECONNREFUSED|127\.0\.0\.1/);
  assert.doesNotMatch(plain('Failed: read ETIMEDOUT'), /ETIMEDOUT/);
  assert.equal(plain('Not enough free space'), 'Not enough free space');
  const setStatus = state.slice(state.indexOf('function setStatus('), state.indexOf('function titleHue('));
  // setStatus goes through friendlyMessage, which starts with plainTransportError (checked below).
  assert.match(setStatus, /friendlyMessage\(rawMessage\)|plainTransportError/);
  // What failed stays readable, and a failure is not always the fault of the PS5.
  assert.match(plain('Delete failed: connect ECONNREFUSED 127.0.0.1:8084'), /^Delete failed: /);
  assert.doesNotMatch(plain('connect ETIMEDOUT'), /on your PS5/);
  assert.match(state.slice(state.indexOf('function friendlyMessage(')), /plainTransportError/);
});

test('an invalid PS5 address gets one message at its field and is not sent', () => {
  const source = read('src/renderer/settings.js');
  assert.match(source, /function validPs5Address\(/);
  assert.match(source, /s-host-error/);
  assert.match(read('renderer/index.html'), /id="s-host-error"/);
  const start = source.indexOf('function validPs5Address(');
  const valid = new Function(`${source.slice(start, source.indexOf('\n}', start) + 2)}; return validPs5Address;`)();
  for (const good of ['', '192.0.2.10', 'ps5.example.test', 'ps5', '2001:db8::10', 'ps5_box', '[::1]', '::1', 'fe80::1%eth0', 'ps5.local.', '::ffff:192.0.2.10']) assert.equal(valid(good), true, good);
  for (const bad of ['192.0.2.999', 'not an address', 'http://ps5', 'a/b', 'x'.repeat(254), '192.0.2.10:2121', 'cafe:beef', '1::2::3']) assert.equal(valid(bad), false, bad);
});

test('the Home next step leads to where a backup can be started', () => {
  const source = read('src/renderer/connection.js');
  const branch = source.slice(source.indexOf("tr('home.next.notProtected'"), source.indexOf("tr('home.next.reviewTitle'"));
  assert.match(branch, /action\.dataset\.route = 'library\/games'/);
  assert.match(branch, /action\.dataset\.gamesFilter = 'not_backed'/);
  // The number on Home has to match the list that the filter opens.
  assert.match(source, /read\('listLibraryTitles', \{ limit: 1, installed: true, backed_up: false \}\)/);
  assert.match(source, /else if \(withoutBackup > 0\)/);
  assert.match(source, /home\.backedUpOf/);
});

test('a connected PS5 is not asked to connect for trophies', () => {
  assert.ok(read('src/renderer/trophy-library.js').includes('emptyHelpConnected'));
  assert.ok(en['trophies.library.emptyHelpConnected'] && nl['trophies.library.emptyHelpConnected']);
});

test('French is not offered and exports use the Chimera name', () => {
  assert.match(read('src/server/create-registry.js'), /HIDDEN_BUNDLED_LANGUAGES/);
  assert.match(read('main.js'), /HIDDEN_BUNDLED_LANGUAGES/);
  assert.doesNotMatch(read('main.js'), /defaultPath: `porkfolio/);
});

test('the orphan cheats page and dead refresh button are gone', () => {
  const html = read('renderer/index.html');
  assert.doesNotMatch(html, /id="page-cheats"|id="btn-sm-refresh"/);
  assert.doesNotMatch(read('renderer/modules/cheats.js'), /page-cheats|cheats-search/);
  assert.match(read('renderer/modules/cheats.js'), /function renderCheatsPanel\(/, 'the game window panel stays');
  assert.match(read('renderer/modules/cheats.js'), /function loadGarlic\(/);
});

test('legacy names are gone from visible text', () => {
  for (const [key, value] of Object.entries(en)) {
    assert.doesNotMatch(value, /Backpork|\bPork\b|porkfolio/i, key);
  }
  const visible = read('renderer/index.html').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(visible, /backpork|\bpork(?:s|ed|ing)?\b/i);
  assert.doesNotMatch(read('renderer/index.html'), /placeholder="[^"]*backpork/i);
  for (const file of ['manage', 'games', 'backporks']) {
    assert.doesNotMatch(read(`renderer/modules/${file}.js`), /Porked|Porking|View Backpork|Backporked for|Applying backporks/, file);
  }
  for (const file of ['renderer/modules/manage.js', 'renderer/modules/backporks.js']) {
    assert.doesNotMatch(read(file), /Pork to PS5|Pork ▶|'Pork failed|`Pork failed/, file);
  }
});

test('scheduler labels, summaries and timeline titles are localized', () => {
  const operations = read('src/services/operations-service.js');
  assert.doesNotMatch(operations, /Gamebibliotheken scannen|label: 'Automatisch herstelpunt'/);
  assert.match(read('src/renderer/operations.js'), /operations\.task\./);
  for (const id of ['library-scan', 'metadata-refresh', 'recovery-snapshot', 'backup-restore-drill']) {
    assert.ok(en[`operations.task.${id}`] && nl[`operations.task.${id}`], id);
  }
  const summary = read('src/renderer/operations.js');
  const start = summary.indexOf('function operationsRunSummary(');
  const body = summary.slice(start, summary.indexOf('\n}', start) + 2);
  const fn = new Function('plainTransportError', 'window', `${body}; return operationsRunSummary;`)(value => value, { t: (_key, fallback) => fallback, tf: (_key, fallback) => fallback });
  const text = fn({ status: 'completed', task_id: 'ecosystem-refresh', summary: JSON.stringify({ components: { checkedAt: null }, checkedAt: 1793817477996, count: 3 }) });
  assert.doesNotMatch(text, /checkedAt|\{|1793817477996/);
  // A completed run keeps its counts, even when an item inside it mentions a socket error.
  const blunt = new Function('plainTransportError', 'window', `${body}; return operationsRunSummary;`)(() => 'PLAIN', { t: (_key, fallback) => fallback, tf: (_key, fallback) => fallback });
  assert.doesNotMatch(blunt({ status: 'completed', task_id: 'ecosystem-refresh', summary: JSON.stringify({ count: 3, note: 'ETIMEDOUT' }) }), /PLAIN/);
  assert.equal(blunt({ status: 'failed', task_id: 'ecosystem-refresh', error: 'connect ETIMEDOUT' }), 'PLAIN');
  assert.doesNotMatch(summary, /title="\$\{escHtml\(run\.error \|\| run\.summary/);
  assert.doesNotMatch(read('src/services/ecosystem-intelligence-service.js'), /recordActivity\('[^']+', '[^']*(?:gesynchroniseerd|bijgewerkt|gecontroleerd)/);
  assert.doesNotMatch(read('src/services/ecosystem-service.js'), /label: 'Stabiel'/);
  const intelligence = read('src/services/ecosystem-intelligence-service.js');
  assert.doesNotMatch(intelligence, /\), '(?:Officiële releases|Automatische uitvoering)/);
  assert.doesNotMatch(intelligence, /, `\$\{(?:report\.stats\.verified|alerts\.length)\}[^`]*(?:geverifieerd|aandachtspunt)[^`]*`, /);
});

test('no screen writes a raw error message directly', () => {
  const dirs = ['renderer/modules', 'src/renderer'];
  const generated = new Set(['renderer/modules/modal.js', 'renderer/modules/title-workspace.js', 'src/renderer/state.js']);
  for (const dir of dirs) {
    for (const name of fs.readdirSync(dir).filter(item => item.endsWith('.js'))) {
      const file = `${dir}/${name}`;
      if (generated.has(file)) continue;
      for (const [index, line] of read(file).split('\n').entries()) {
        if (/(?:textContent|innerHTML)[^;]*\b(?:error|err|e)\.message\b/.test(line)) assert.match(line, /plainTransportError/, `${file}:${index + 1}`);
      }
    }
  }
  const games = read('src/renderer/games.js'); // renderer/modules/games.js is generated from this.
  assert.match(games, /plainTransportError\(String\(scan\.lastError\)\)/);
  assert.match(read('renderer/modules/ecosystem.js'), /Not connected: \$\{escHtml\(plainTransportError\(state\.error\)\)\}/);
});

test('a missing date stays empty instead of showing the current time', () => {
  const state = read('src/renderer/state.js');
  const start = state.indexOf('let _timeFormat');
  const code = state.slice(start, state.indexOf('globalThis.chimeraDateTime', start));
  const { chimeraDateTime, chimeraTime } = new Function('window', `${code}; return { chimeraDateTime, chimeraTime };`)({ i18n: { current: 'en' } });
  assert.equal(chimeraDateTime(null), '');
  assert.equal(chimeraDateTime(''), '');
  assert.equal(chimeraDateTime('not a date'), '');
  assert.notEqual(chimeraTime(), '');
  assert.match(chimeraDateTime('1793817477996'), /2026/);
  assert.doesNotMatch(code, /hour12/);
});

test('a scan from Home can refresh My games before that page was opened', () => {
  const source = read('src/renderer/connection.js');
  const refresh = source.indexOf('await Promise.all([loadDashboard(), loadGames()]);');
  assert.ok(refresh > 0);
  assert.match(source.slice(refresh - 120, refresh), /ensureForPage\('games'\)/);
});

test('an invalid address does not hold back the other settings', async () => {
  const code = read('src/renderer/settings.js');
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, { value: '', checked: false, dataset: {}, hidden: true, addEventListener() {}, setAttribute() {} }); return nodes.get(id); };
  const calls = [];
  const context = vm.createContext({ $, setTimeout, clearTimeout, settingsTimer: null, settingsProfileContext: null, localBackupPaths: [], _passDirty: false, _userDirty: false, settingsT: (_key, fallback) => fallback, window: { pork: { setSettings: async payload => { calls.push(payload); } } } });
  vm.runInContext(code.slice(code.indexOf('function scheduleSettingsSave()'), code.indexOf('async function loadSettings(')), context);
  $('s-host').value = 'not an address';
  $('s-auto-connect').checked = true;
  await vm.runInContext("showPs5AddressState(); saveSettingsPatch({ autoConnect: $('s-auto-connect').checked })", context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal('ftpHost' in calls[0], false);
  assert.equal(calls[0].autoConnect, true);
  assert.equal($('s-host-error').hidden, false);
  assert.equal($('d-host').value, '', 'the address on Home keeps its value');
  const load = code.slice(code.indexOf('async function loadSettings('));
  assert.match(load.slice(0, load.indexOf('localBackupPaths =')), /connectionDraftEdited\(\)/);
  assert.match(code.slice(code.indexOf('function connectionDraftEdited()'), code.indexOf('function bindConnectionDraftFields()')), /showPs5AddressState\(\)/);
  assert.match(en['settings.ps5AddressInvalid'], /not saved/);
});

test('a language that is no longer offered falls back at startup and stays there', () => {
  const init = read('renderer/modules/init.js');
  assert.match(init, /langList/);
  assert.match(init, /i18n\.load\(language\)/);
  const settings = read('src/renderer/settings.js');
  assert.match(settings, /refreshLangDropdown\(window\.i18n\.current\)/);
  const body = settings.slice(settings.indexOf('async function refreshLangDropdown('));
  assert.match(body.slice(0, body.indexOf('\n}\n')), /return selectedCode;/);
  // A failed list only holds English, and must not overwrite a saved language.
  assert.match(init, /offered\.length > 1/);
  assert.match(body.slice(0, 300), /langs\.length > 1/);
});

test('a failed overview replaces the loading text', () => {
  const source = read('renderer/modules/ecosystem.js');
  const start = source.indexOf('async function loadEcosystemOverview(');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  assert.match(body, /catch \(error\)[\s\S]*\$\('ecosystem-overview'\)\.innerHTML/);
});

test('smaller audit items', () => {
  const html = read('renderer/index.html');
  const ecosystem = read('renderer/modules/ecosystem.js');
  assert.doesNotMatch(ecosystem, /tower\.local|Unraid ROMs/);
  assert.match(ecosystem, /ecosystem\.cheats\.showAll|data-cheats-show-all/);
  assert.match(html, /id="btn-media-import-choose"/);
  assert.match(html, /<input id="media-import-file"[^>]* hidden/);
  assert.match(html, /database-danger-zone[\s\S]{0,600}id="btn-clear-db"/);
  assert.doesNotMatch(read('src/renderer/navigation-routes.js'), /stored on this computer/);
  assert.match(html, /id="btn-garlic-start"[^>]* disabled/);
  assert.match(html, /No transfers yet\. Use Install on PS5 in game details/);
});
