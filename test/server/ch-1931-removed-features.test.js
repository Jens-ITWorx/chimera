'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { retireSettings } = require('../../src/core/retired-settings');
const { SettingsStore } = require('../../src/persistence/settings-store');

const root = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('Capture video is gone and old links land on PS5 status', () => {
  for (const file of ['renderer/system-view.html', 'renderer/modules/system-view.js', 'renderer/modules/hotkeys.js', 'renderer/gif-encoder.js']) assert.equal(fs.existsSync(path.join(root, file)), false, file);
  const routes = read('src/renderer/navigation-routes.js');
  assert.doesNotMatch(routes, /id: 'console\/system-view'/);
  assert.match(routes, /'system-view': 'console\/status', 'console\/system-view': 'console\/status'/);
  assert.doesNotMatch(read('renderer/index.html'), /page-system-view|sv-mini|hk-mute/);
  assert.doesNotMatch(read('preload.js'), /system-view:/);
  assert.doesNotMatch(read('main.js'), /system-view:|systemViewPopup/);
  assert.doesNotMatch(read('src/web-shim/pork-web-shim.js'), /systemView|system-view/);
});

test('library events still load, now with the shell, and stay quiet on routine runs', () => {
  assert.match(read('renderer/bootstrap.js'), /'modules\/library-events\.js',\s*'modules\/init\.js'/);
  const events = read('src/renderer/library-events.js');
  assert.match(events, /window\.pork\.on\('prospero:updated'/);
  assert.doesNotMatch(events, /already tracked|Metadata fetched for/);
});

test('the Windows worker screen is gone and Windows-only modes are hidden on the server', () => {
  assert.doesNotMatch(read('renderer/index.html'), /settings-companion-workers-card|companion-worker-form/);
  assert.match(read('src/renderer/settings.js'), /card\.hidden = true/);
  assert.match(read('src/renderer/modal.js'), /window\.pork\.isWebMode && \['ffpkg', 'exfat'\]\.includes\(btn\.dataset\.convMode\)\) btn\.hidden = btn\.disabled = true/);
  assert.match(read('src/server/create-registry.js'), /companion-workers:list/, 'the worker backend is kept');
});

test('settings of removed features are retired explicitly, kept for reference and secrets erased', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-retire-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settings = new SettingsStore(path.join(dir, 'settings.json'));
  settings.set('sv', { videoDevice: 'cam', hotkeys: { mute: 'm' } });
  settings.set('companion.workers', [{ id: 'win', label: 'PC', endpoint: 'https://worker.example.test', capabilities: ['ffpkg'] }]);
  settings.set('language', 'nl');
  const erased = new Map([['companionWorker:win:pairingKey', 'abc']]);
  const secrets = { set: (name, value) => erased.set(name, value) };
  assert.deepEqual(retireSettings(settings, { secrets, server: true, now: () => 0 }), ['captureVideo', 'companionWorkers']);
  assert.equal(settings.get('sv'), undefined);
  assert.equal(settings.get('companion.workers'), undefined);
  assert.equal(settings.get('language'), 'nl', 'other settings are untouched');
  assert.deepEqual(settings.get('retired.captureVideo').values, { videoDevice: 'cam', hotkeys: { mute: 'm' } });
  assert.deepEqual(settings.get('retired.companionWorkers').values, [{ id: 'win', label: 'PC', endpoint: 'https://worker.example.test' }]);
  assert.equal(settings.get('retired.companionWorkers').erasedSecrets, 1);
  assert.equal(erased.get('companionWorker:win:pairingKey'), '');
  assert.deepEqual(retireSettings(settings, { secrets, server: true }), [], 'runs once');
  const desktop = new SettingsStore(path.join(dir, 'desktop.json'));
  desktop.set('companion.workers', [{ id: 'x' }]);
  assert.deepEqual(retireSettings(desktop), [], 'the desktop app keeps its own worker settings');
});
