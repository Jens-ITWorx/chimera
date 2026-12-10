'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const acorn = require('acorn');
const { createConsoleProfileService } = require('../../src/services/console-profile-service');
const { stagedSettingsMaps } = require('../fixtures/staged-settings-maps');
const source = fs.readFileSync('src/server/create-registry.js', 'utf8');
const definitions = new Map();
const { consolePorts, sameFtpTarget } = require('../../src/services/console-connection-service');
function visit(node, moduleSource) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'CallExpression' && node.callee.name === 'register') {
    const name = node.arguments[0]?.properties?.find(property => property.key.name === 'name')?.value.value;
    if (name) definitions.set(name, moduleSource.slice(node.start, node.end));
  }
  for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(child => visit(child, moduleSource)); else if (value && typeof value === 'object') visit(value, moduleSource);
}
for (const moduleSource of [source, fs.readFileSync('src/server/register-settings-commands.js', 'utf8')]) {
  visit(acorn.parse(moduleSource, { ecmaVersion: 'latest' }), moduleSource);
}
function fixture() {
  const values = new Map([['ftp.host', 'console-a.example.test']]);
  const settings = { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, set: (key, value) => values.set(key, value) };
  const secretValues = new Map(); const secrets = { has: key => secretValues.has(key), get: key => secretValues.get(key) || '', set: (key, value) => value ? secretValues.set(key, value) : secretValues.delete(key) };
  let serial = 0; const profiles = createConsoleProfileService({ settings, secrets, uuid: () => `profile-${++serial}` });
  const original = profiles.context(); const other = profiles.save({ label: 'B', host: 'console-b.example.test' }).profiles[1];
  let complete; let connected = false; let disconnects = 0;
  const ftp = { connect: () => new Promise(resolve => { complete = () => { connected = true; resolve(); }; }), isConnected: () => connected, disconnect: async () => { connected = false; disconnects++; } };
  const commands = new Map();
  const ps5StorageObserver = {capture:async()=>({context:profiles.context(),available:false}),enrichScan:async scan=>scan};
  const context = vm.createContext({ consolePorts, transfer: { cancelActive() {}, activeConsoleJobLabels: () => [] }, consoleConnection: { pause() {}, resume() {}, status: () => ({ state: 'idle' }) }, consoleProfiles: profiles, settings, secrets, ftp, register: command => commands.set(command.name, command), asObject: value => value, L: en => en, broadcast() {}, notifyConsoleStorage() {}, readFormatStamps: require('../../src/services/ps5-extended-storage-identity').readFormatStamps, applyFormatStamps: require('../../src/services/ps5-extended-storage-identity').applyFormatStamps, defaults: () => ({}), PATH_SETTING_KEYS: [], validateSettingsPaths: input => input, allowedRoots: () => [], mountedRoots: () => [], defaultGameRoots: [], paths: { root: 'fixture' }, fs });
  Object.assign(context, { ps5StorageObserver, createConsoleProfileService, sameFtpTarget,
    prepareSettingsPatch: () => stagedSettingsMaps(values, secretValues) });
  vm.runInContext(source.slice(source.indexOf('  let consoleTransportQueue'), source.indexOf('  const etahenLinkInventory')), context);
  for (const name of ['settings:set', 'ftp:connect', 'ftp:disconnect', 'console-profiles:activate', 'console-profiles:save']) vm.runInContext(definitions.get(name), context);
  return { profiles, original, other, settings, commands, context, ftp, finish: () => complete(), connected: () => connected, disconnects: () => disconnects };
}

test('stale console settings cannot update replacement profile host or secret, including A-to-B-to-A', async () => {
  const f = fixture(); f.profiles.activate(f.other.id);
  await assert.rejects(f.commands.get('settings:set').handler({ consoleProfileContext: f.original, ftpHost: 'console-a.example.test', ftpPass: 'fixture-A' }), error => error.code === 'CONSOLE_PROFILE_CONTEXT_STALE');
  assert.equal(f.settings.get('ftp.host'), 'console-b.example.test'); assert.equal(f.profiles.getSecret('ftpPassword'), '');
  f.profiles.activate(f.original.id);
  await assert.rejects(f.commands.get('settings:set').handler({ consoleProfileContext: f.original, ftpHost: 'stale.example.test' }), error => error.code === 'CONSOLE_PROFILE_CONTEXT_STALE');
  await f.commands.get('settings:set').handler({ consoleProfileContext: f.profiles.context(), ftpHost: 'fresh.example.test', ftpPass: 'fixture-current' });
  assert.equal(f.settings.get('ftp.host'), 'fresh.example.test'); assert.equal(f.profiles.getSecret('ftpPassword'), 'fixture-current');
});

test('late FTP completion is disconnected and cannot commit credentials to a changed profile', async () => {
  const f = fixture(); const pending = f.commands.get('ftp:connect').handler({ host: 'console-a.example.test', ports: ['21'], password: 'fixture-A' });
  await Promise.resolve(); f.profiles.activate(f.other.id); f.finish();
  await assert.rejects(pending, error => error.code === 'CONSOLE_PROFILE_CONTEXT_STALE');
  assert.equal(f.settings.get('ftp.host'), 'console-b.example.test'); assert.equal(f.profiles.getSecret('ftpPassword'), '');
  assert.equal(f.connected(), false); assert.equal(f.disconnects(), 1);
});

test('normal profile activation waits for transport work and leaves the selected console disconnected', async () => {
  const f = fixture(); const pending = f.commands.get('ftp:connect').handler({ host: 'console-a.example.test', ports: ['21'], password: 'fixture-A' });
  await Promise.resolve(); const activation = f.commands.get('console-profiles:activate').handler({ id: f.other.id });
  assert.equal(f.profiles.activeId(), f.original.id); f.finish(); await pending; await activation;
  assert.equal(f.profiles.activeId(), f.other.id); assert.equal(f.settings.get('ftp.host'), 'console-b.example.test');
  assert.equal(f.profiles.getSecret('ftpPassword'), ''); assert.equal(f.connected(), false);
});

test('settings saved during a connection finish after it and retain the newer endpoint and credentials', async () => {
  const f = fixture();
  const connection = f.commands.get('ftp:connect').handler({ host: 'console-a.example.test', ports: ['21'], password: 'old-secret' });
  await Promise.resolve();
  const save = f.commands.get('settings:set').handler({ consoleProfileContext: f.original, ftpHost: 'new.example.test', ftpPass: 'new-secret' });
  f.finish(); await connection; await save;
  assert.equal(f.settings.get('ftp.host'), 'new.example.test');
  assert.equal(f.profiles.getSecret('ftpPassword'), 'new-secret');
  assert.equal(f.connected(), false);
  await f.commands.get('settings:set').handler({ consoleProfileContext: f.original, ftpHost: 'newest.example.test' });
  assert.equal(f.settings.get('ftp.host'), 'newest.example.test');
});

test('legacy settings calls retain their received profile while waiting behind an activation', async () => {
  const f = fixture();
  const activation = f.commands.get('console-profiles:activate').handler({ id: f.other.id });
  const stale = f.commands.get('settings:set').handler({ ftpHost: 'console-a.example.test', ftpPass: 'wrong-target' });
  await activation;
  await assert.rejects(stale, error => error.code === 'CONSOLE_PROFILE_CONTEXT_STALE');
  assert.equal(f.settings.get('ftp.host'), 'console-b.example.test');
  assert.equal(f.profiles.getSecret('ftpPassword'), '');
});

test('queued autosave keeps its source profile after another profile is activated', async () => {
  const f = fixture(); const calls = []; let release;
  const nodes = new Map(); const $ = id => { if (!nodes.has(id)) nodes.set(id, { value: '', checked: false, dataset: {}, addEventListener() {}, setAttribute() {} }); return nodes.get(id); };
  const code = fs.readFileSync('src/renderer/settings.js', 'utf8');
  const context = vm.createContext({ $, setTimeout, clearTimeout, settingsTimer: null, settingsProfileContext: f.original, localBackupPaths: [], _passDirty: true, _userDirty: false, settingsT: (_, fallback) => fallback, window: { pork: { setSettings: async payload => { calls.push(payload); await f.commands.get('settings:set').handler(payload); if (calls.length === 1) await new Promise(resolve => { release = resolve; }); } } } });
  vm.runInContext(code.slice(code.indexOf('function scheduleSettingsSave()'), code.indexOf('async function loadSettings(')), context);
  $('s-host').value = 'console-a.example.test'; $('s-pass').value = 'fixture-A';
  const first = vm.runInContext('commitSettingsSave({ connection: true })', context);
  // A save that fails early never sets release, so stop waiting and report that failure.
  let failed = null; first.catch(error => { failed = error; });
  while (!release && !failed) await new Promise(resolve => setImmediate(resolve));
  if (failed) throw failed;
  const second = vm.runInContext('commitSettingsSave({ connection: true })', context); f.profiles.activate(f.other.id); release(); await first; await second;
  assert.equal(f.settings.get('ftp.host'), 'console-b.example.test'); assert.equal(f.profiles.getSecret('ftpPassword'), '');
  assert.match($('settings-save-status').textContent, /selected console changed/);
});

test('a delayed Settings load cannot replace a newer profile or erase newer edits', async () => {
  const code = fs.readFileSync('src/renderer/settings.js', 'utf8'); const waiting = []; const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, { value: '' }); return nodes.get(id); };
  const context = vm.createContext({ $, settingsLoadSequence: 0, settingsSaveRevision: 0, settingsProfileContext: null, settingsPending: 0, settingsFailures: new Set(), settingsDraft: {}, connectionDraftChanged: () => false, rememberSavedConnection() {}, _userDirty: false, _passDirty: false, settingsSaveFeedback() {}, refreshLangDropdown: async () => {}, toastError() {}, window: { i18n: { current: 'en' }, pork: { getSettings: () => new Promise(resolve => waiting.push(resolve)) } } });
  const start = code.indexOf('async function loadSettings('), end = code.indexOf("  $('s-ports').value", start);
  vm.runInContext(code.slice(start, end) + '\n}\n}', context);
  const older = vm.runInContext('loadSettings()', context); const latest = vm.runInContext('loadSettings()', context);
  waiting[1]({ consoleProfileContext: { id: 'B', revision: 1 }, ftpHost: 'console-b.example.test' }); await latest;
  waiting[0]({ consoleProfileContext: { id: 'A', revision: 0 }, ftpHost: 'console-a.example.test' }); await older;
  assert.equal($('s-host').value, 'console-b.example.test');
  const pending = vm.runInContext('loadSettings()', context); $('s-host').value = 'edited.example.test'; vm.runInContext('settingsSaveRevision++', context);
  waiting[2]({ ftpHost: 'old.example.test' }); await pending; assert.equal($('s-host').value, 'edited.example.test');
});

test('a delayed console scan cannot reconcile evidence under a replacement profile', async () => {
  const f = fixture(); let finish; let reconciled = false;
  f.ftp.scanGames = () => new Promise(resolve => { finish = resolve; });
  Object.assign(f.context, { db: {}, consoleIcons: null, reconcileConsoleScan() { reconciled = true; }, functional: { metadata: { queue() {} } } });
  vm.runInContext(source.slice(source.indexOf('  const scanConsoleOwned ='), source.indexOf('  const runConsoleScan =')) + '\nglobalThis.scan = performConsoleScan;', f.context);
  const pending = f.context.scan([]); await new Promise(setImmediate);
  f.profiles.activate(f.other.id); finish({ games: [] });
  await assert.rejects(pending, error => error.code === 'CONSOLE_PROFILE_CONTEXT_STALE');
  assert.equal(reconciled, false);
});

test('desktop scan retains its legacy identity and refuses a changed transport', async () => {
  const desktop = fs.readFileSync('main.js', 'utf8'); let endpoint = 'console-a.example.test', finish, profile;
  const context = vm.createContext({ ftp: { connectionIdentity: () => ({ host: endpoint, port: 21 }), scanGames: () => new Promise(resolve => { finish = resolve; }) }, store: { get: (_, fallback) => fallback }, win: null, db: {}, L: en => en, log: { warn() {} }, ps5Notify() {}, queueProsperoFetch() {}, reconcileConsoleScan: (_, __, options) => { profile = options.consoleProfileId; return { applied: true }; } });
  Object.assign(context,{desktopStorageObserver:{capture:async()=>({available:false}),enrichScan:async scan=>scan}});
  vm.runInContext(desktop.slice(desktop.indexOf('async function runDesktopFtpScan()'), desktop.indexOf("ipcMain.handle('ftp:scan'")), context);
  const first = context.runDesktopFtpScan(); await new Promise(setImmediate); finish({ games: [], count: 0 }); await first;
  assert.equal(profile, 'legacy-console'); profile = null;
  const second = context.runDesktopFtpScan(); await new Promise(setImmediate); endpoint = 'console-b.example.test'; finish({ games: [], count: 0 });
  await assert.rejects(second, /connection changed/); assert.equal(profile, null);
});

test('profile activation releases its button after native DOM currentTarget is cleared', async () => {
  const code = fs.readFileSync('src/renderer/settings.js', 'utf8'); let handler; const button = { disabled: false };
  const context = { $: id => ({ value: 'B', addEventListener: (_, callback) => { handler = callback; } }), commitSettingsSave: async () => true, settingsLoadSequence: 0, renderConsoleProfiles() {}, loadSettings: async () => {}, showToast() {}, toastError(error) { throw error; }, CustomEvent: class { constructor(type) { this.type = type; } }, window: { dispatchEvent() {}, pork: { consoleProfileActivate: async () => ({ activeId: 'B' }) } } };
  vm.runInNewContext(code.slice(code.indexOf("$('console-profile-activate')"), code.indexOf("$('console-profile-new')")), context);
  const event = { currentTarget: button }; const promise = handler(event); event.currentTarget = null;
  await promise; assert.equal(button.disabled, false);
});


test('install target scan reuses its owned transport lease without nested acquisition or enrichment', async () => {
  const f = fixture(); let scans = 0, reconciles = 0;
  f.ftp.scanGames = async (_, roots) => { scans++; return { games: [], roots }; };
  Object.assign(f.context, { db: {}, consoleIcons: { cacheTitles() { throw new Error('must not enrich'); } },
    reconcileConsoleScan() { reconciles++; return { applied: true }; },
    functional: { metadata: { queue() { throw new Error('must not enrich'); } } },
  });
  vm.runInContext(source.slice(source.indexOf('  const scanConsoleOwned ='), source.indexOf('  const runConsoleScan ='))
    + '\nglobalThis.ownedScan = roots => runConsoleTransport(() => scanConsoleOwned(roots, consoleProfiles.context(), false));', f.context);
  const roots = ['/user/app/', '/mnt/data/app/', '/mnt/ext0/user/app/'];
  const result = await f.context.ownedScan(roots);
  assert.deepEqual(result.roots, roots);
  assert.equal(scans, 1); assert.equal(reconciles, 1);
});
