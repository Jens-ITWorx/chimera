'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const acorn = require('acorn');
const { createConsoleProfileService } = require('../../src/services/console-profile-service');
const { createTransferService } = require('../../src/services/transfer-service');
const { consolePorts } = require('../../src/services/console-connection-service');
const { stagedSettingsMaps } = require('../fixtures/staged-settings-maps');

const registrySource = fs.readFileSync('src/server/create-registry.js', 'utf8');
const definitions = new Map();
function visit(node, moduleSource) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'CallExpression' && node.callee.name === 'register') {
    const name = node.arguments[0]?.properties?.find(property => property.key.name === 'name')?.value.value;
    if (name) definitions.set(name, moduleSource.slice(node.start, node.end));
  }
  for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(child => visit(child, moduleSource)); else if (value && typeof value === 'object') visit(value, moduleSource);
}
for (const moduleSource of [registrySource, fs.readFileSync('src/server/register-settings-commands.js', 'utf8')]) {
  visit(acorn.parse(moduleSource, { ecmaVersion: 'latest' }), moduleSource);
}

function server(activeJobs = []) {
  const values = new Map([['ftp.host', 'console-a.example.test']]);
  const settings = { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, set: (key, value) => values.set(key, value) };
  const secretValues = new Map();
  const secrets = { has: key => secretValues.has(key), get: key => secretValues.get(key) || '', set: (key, value) => value ? secretValues.set(key, value) : secretValues.delete(key) };
  let serial = 0;
  const profiles = createConsoleProfileService({ settings, secrets, uuid: () => `profile-${++serial}` });
  const log = { cancelled: 0, paused: 0, disconnects: 0 };
  const commands = new Map();
  const prepareSettingsPatch = () => stagedSettingsMaps(values, secretValues);
  const context = vm.createContext({
    consolePorts,
    prepareSettingsPatch, createConsoleProfileService,
    transfer: { cancelActive() { log.cancelled++; }, activeConsoleJobLabels: () => activeJobs },
    consoleConnection: { pause() { log.paused++; }, resume() {}, status: () => ({ state: 'idle' }) },
    consoleProfiles: profiles, settings, secrets,
    ftp: { connect: async () => {}, isConnected: () => true, disconnect: async () => { log.disconnects++; } },
    register: command => commands.set(command.name, command), asObject: value => value, L: en => en, broadcast() {},
    defaults: () => ({ ftpHost: settings.get('ftp.host', ''), ftpPorts: settings.get('ftp.ports', ['21']), ftpUser: settings.get('ftp.user', '') }),
    PATH_SETTING_KEYS: [], validateSettingsPaths: input => input, allowedRoots: () => [], mountedRoots: () => [], defaultGameRoots: [], fs, paths: { root: '/' },
    resolveAllowedPath: value => value, Object, JSON, Promise, Error, String, Array, Number,
  });
  vm.runInContext(registrySource.slice(registrySource.indexOf('  let consoleTransportQueue'), registrySource.indexOf('  const etahenLinkInventory')), context);
  vm.runInContext(definitions.get('settings:set'), context);
  return { save: input => commands.get('settings:set').handler(input), settings, log, profiles };
}

test('the server refuses a connection change while a transfer runs, and names that transfer', async () => {
  const f = server(['Copy Astro Bot', 'Back up Hades']);
  await assert.rejects(f.save({ ftpHost: 'typed.example.test' }), error => {
    assert.equal(error.code, 'CONNECTION_CHANGE_CANCELS_JOBS');
    assert.match(error.message, /Copy Astro Bot/);
    assert.match(error.message, /Back up Hades/);
    return true;
  });
  assert.equal(f.settings.get('ftp.host'), 'console-a.example.test', 'nothing was stored');
  assert.deepEqual(f.log, { cancelled: 0, paused: 0, disconnects: 0 }, 'the transfer and the connection keep running');
});

for (const [field, value] of [['ftpPorts', ['2121']], ['ftpUser', 'someone'], ['ftpPass', 'fixture-secret']]) {
  test(`a changed ${field} is refused the same way`, async () => {
    const f = server(['Copy Astro Bot']);
    await assert.rejects(f.save({ [field]: value }), error => error.code === 'CONNECTION_CHANGE_CANCELS_JOBS');
    assert.equal(f.log.cancelled, 0);
  });
}

test('a confirmed change still cancels the running transfer, and the flag is not stored', async () => {
  const f = server(['Copy Astro Bot']);
  await f.save({ ftpHost: 'confirmed.example.test', confirmCancelRunningJobs: true });
  assert.equal(f.settings.get('ftp.host'), 'confirmed.example.test');
  assert.equal(f.log.cancelled, 1);
  assert.equal(f.log.paused, 1);
  assert.equal(f.log.disconnects, 1);
  assert.equal(f.settings.get('confirmCancelRunningJobs'), undefined);
});

test('without running transfers no confirmation is needed', async () => {
  const f = server([]);
  await f.save({ ftpHost: 'free.example.test' });
  assert.equal(f.settings.get('ftp.host'), 'free.example.test');
  assert.equal(f.log.cancelled, 1, 'the existing cancel-on-change path still runs');
});

test('saving other settings or the same address never touches a running transfer', async () => {
  const f = server(['Copy Astro Bot']);
  await f.save({ autoConnect: true, ftpHost: 'console-a.example.test' });
  assert.deepEqual(f.log, { cancelled: 0, paused: 0, disconnects: 0 });
});

test('the HTTP layer passes the refusal code on, so the browser can show the warning', () => {
  const source = fs.readFileSync('src/server/app-server.js', 'utf8');
  const body = source.slice(source.indexOf('function commandErrorCode('), source.indexOf('function readJson('));
  const commandErrorCode = vm.runInNewContext(`(${body})`);
  assert.equal(commandErrorCode({ code: 'CONNECTION_CHANGE_CANCELS_JOBS', statusCode: 409, message: 'x' }), 'CONNECTION_CHANGE_CANCELS_JOBS');
});

test('the transfer service lists only running console transfers', async t => {
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'ch1937-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = fs.readFileSync('src/services/transfer-service.js', 'utf8');
  assert.match(source, /activeConsoleJobLabels\(\)\s*\{\s*return jobs\.filter\(job => job\.status === 'active' && job\.consoleProfileId\)\.map\(job => job\.label\)/);
  assert.equal(typeof createTransferService, 'function');
});

// Renderer: the same slice of settings.js the other save tests run.
function renderer({ refuseWith = null, confirmAnswer = true } = {}) {
  const source = fs.readFileSync('src/renderer/settings.js', 'utf8');
  const nodes = new Map();
  const listeners = new Map();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, { id, value: '', checked: false, hidden: false, dataset: {}, setAttribute() {}, addEventListener(type, handler) { listeners.set(`${id}:${type}`, handler); } });
    return nodes.get(id);
  };
  const calls = []; const confirms = []; const timers = []; const statuses = [];
  const context = vm.createContext({
    $, clearTimeout() {}, setTimeout: (handler, ms) => { timers.push(ms); return 1; }, settingsTimer: null,
    settingsProfileContext: { id: 'profile-A', revision: 0 }, localBackupPaths: [], _userDirty: false, _passDirty: false, _webhookDirty: false,
    state: { connected: false }, settingsT: (_, fallback) => fallback, setStatus: (text, kind) => statuses.push({ text, kind }),
    showConfirm: async message => { confirms.push(message); return confirmAnswer; },
    window: { t: (_, fallback) => fallback, pork: { setSettings: async payload => {
      calls.push(payload);
      if (refuseWith && !payload.confirmCancelRunningJobs) throw Object.assign(new Error(refuseWith), { code: 'CONNECTION_CHANGE_CANCELS_JOBS' });
      return true;
    } } },
  });
  vm.runInContext(source.slice(source.indexOf('function scheduleSettingsSave()'), source.indexOf('async function loadSettings(')), context);
  vm.runInContext("rememberSavedConnection({ ftpHost: 'saved.example.test', ftpPorts: ['1337', '2121'], ftpUser: '' })", context);
  $('s-host').value = 'saved.example.test'; $('d-host').value = 'saved.example.test';
  $('s-ports').value = '1337, 2121'; $('d-ports').value = '1337, 2121';
  vm.runInContext('bindConnectionDraftFields(); connectionDraftEdited();', context);
  const type = (id, value) => { $(id).value = value; listeners.get(`${id}:input`)({ target: $(id) }); };
  return { $, calls, confirms, timers, statuses, type, run: code => vm.runInContext(code, context), listeners };
}

test('typing in any connection field, on Home or in Settings, schedules no save at all', () => {
  const f = renderer();
  for (const [id, value] of [['s-host', 'typing.example.test'], ['d-host', 'typing2.example.test'], ['s-ports', '21'], ['d-ports', '2121'], ['s-user', 'u'], ['d-user', 'v'], ['s-pass', 'p'], ['d-pass', 'q']]) f.type(id, value);
  assert.deepEqual(f.timers, [], 'no autosave timer');
  assert.deepEqual(f.calls, [], 'nothing reaches the server');
});

test('the two forms stay one draft and the button appears only while it differs from what is saved', () => {
  const f = renderer();
  assert.equal(f.$('s-connection-draft').hidden, true);
  f.type('d-host', 'other.example.test');
  assert.equal(f.$('s-host').value, 'other.example.test');
  assert.equal(f.$('s-connection-draft').hidden, false);
  assert.equal(f.$('s-connect').hidden, true);
  f.type('s-host', 'saved.example.test');
  assert.equal(f.$('d-host').value, 'saved.example.test');
  assert.equal(f.$('s-connection-draft').hidden, true, 'typing the saved value back removes the button');
  assert.equal(f.$('s-connect').hidden, false);
  f.type('s-ports', '1337,2121');
  assert.equal(f.$('s-connection-draft').hidden, true, 'spacing alone is not a change');
});

test('another setting saved while a draft is open leaves the connection fields out', async () => {
  const f = renderer();
  f.type('s-host', 'draft.example.test'); f.type('s-pass', 'draft-secret'); f.type('s-user', 'draft-user');
  f.$('s-auto-connect').checked = true;
  await f.run("saveSettingsPatch({ autoConnect: $('s-auto-connect').checked })");
  assert.equal(f.calls.length, 1);
  for (const key of ['ftpHost', 'ftpPorts', 'ftpUser', 'ftpPass']) assert.equal(key in f.calls[0], false, key);
  assert.equal(f.calls[0].autoConnect, true);
  assert.equal(f.$('s-connection-draft').hidden, false, 'the draft is still there');
});

test('a port preset only changes the draft', () => {
  const source = fs.readFileSync('src/renderer/settings.js', 'utf8');
  const start = source.indexOf("$('settings-ftp-presets').addEventListener");
  const preset = source.slice(start, start + 620);
  assert.doesNotMatch(preset, /commitSettingsSave|scheduleSettingsSave/);
  assert.match(preset, /connectionDraftEdited\(\)/);
});

test('Save sends the whole draft once and clears the password fields afterwards', async () => {
  const f = renderer();
  f.type('s-host', 'new.example.test'); f.type('s-ports', '2121'); f.type('s-user', 'me'); f.type('s-pass', 'fixture-secret');
  assert.equal(await f.run('saveConnectionDetails()'), true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].ftpHost, 'new.example.test');
  assert.deepEqual([...f.calls[0].ftpPorts], ['2121']);
  assert.equal(f.calls[0].ftpUser, 'me');
  assert.equal(f.calls[0].ftpPass, 'fixture-secret');
  assert.equal('confirmCancelRunningJobs' in f.calls[0], false);
  assert.equal(f.$('s-pass').value, '');
  assert.equal(f.$('d-pass').value, '');
  assert.equal(f.$('s-connection-draft').hidden, true);
});

test('an invalid address is not sent and keeps the draft', async () => {
  const f = renderer();
  f.type('s-host', 'not an address');
  assert.equal(await f.run('saveConnectionDetails()'), false);
  assert.deepEqual(f.calls, []);
  assert.equal(f.$('s-host').value, 'not an address');
  assert.equal(f.statuses.at(-1).kind, 'error');
});

test('a refusal shows the server warning first, and only a yes cancels', async () => {
  const warning = 'Saving stops: Copy Astro Bot. Continue?';
  const yes = renderer({ refuseWith: warning });
  yes.type('s-host', 'new.example.test');
  assert.equal(await yes.run('saveConnectionDetails()'), true);
  assert.deepEqual(yes.confirms, [warning]);
  assert.equal(yes.calls.length, 2);
  assert.equal(yes.calls[1].confirmCancelRunningJobs, true);

  const no = renderer({ refuseWith: warning, confirmAnswer: false });
  no.type('s-host', 'new.example.test');
  assert.equal(await no.run('saveConnectionDetails()'), false);
  assert.equal(no.calls.length, 1, 'nothing is sent after a no');
  assert.equal(no.$('s-host').value, 'new.example.test', 'the draft stays');
  assert.equal(no.$('s-connection-draft').hidden, false);
});

test('a Settings load keeps an open draft for the same console and drops it for another one', () => {
  const source = fs.readFileSync('src/renderer/settings.js', 'utf8');
  const loadStart = source.indexOf('async function loadSettings(');
  const load = source.slice(loadStart, source.indexOf('localBackupPaths = s.backupPaths', loadStart));
  assert.match(load, /keepConnectionDraft = settingsProfileContext\?\.id === s\.consoleProfileContext\?\.id && connectionDraftChanged\(\)/);
  assert.match(load, /if \(!keepConnectionDraft\) \{/);
  assert.match(load.slice(load.indexOf('if (!keepConnectionDraft) {')), /\$\('d-host'\)\.value = \$\('s-host'\)\.value/);
});

test('Connect saves an open draft first, and the Settings card offers Save and reconnect', () => {
  const connection = fs.readFileSync('src/renderer/connection.js', 'utf8');
  assert.match(connection.slice(connection.indexOf("$('btn-connect').addEventListener('click', async")).slice(0, 200), /connectionDraftChanged\?\.\(\) && !\(await saveConnectionDetails\(\)\)/);
  assert.match(connection, /window\.connectionDraftChanged\?\.\(\)\) \$\('btn-connect'\)\.disabled = false/, 'Save and reconnect also works while connected');
  const html = fs.readFileSync('renderer/index.html', 'utf8');
  assert.match(html, /id="s-connection-draft"[^>]*hidden/);
  assert.match(html, /data-i18n="settings\.saveAndReconnect">Save and reconnect</);
  const en = JSON.parse(fs.readFileSync('build/lang/en.json', 'utf8')).strings;
  const nl = JSON.parse(fs.readFileSync('build/lang/nl.json', 'utf8')).strings;
  for (const key of ['settings.saveAndReconnect', 'settings.connectionDraft']) { assert.ok(en[key], key); assert.ok(nl[key], key); assert.notEqual(en[key], nl[key]); }
});
