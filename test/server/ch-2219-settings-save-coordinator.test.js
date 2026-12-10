'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('failed settings can be retried without replaying newer fields or masking failures', async () => {
  const fields = new Map();
  const pending = [];
  const calls = [];
  const $ = id => {
    if (!fields.has(id)) fields.set(id, { dataset: {}, addEventListener() {} });
    return fields.get(id);
  };
  const context = vm.createContext({ $, settingsT: key => key, settingsProfileContext: { id: 'first', revision: 1 },
    window: { pork: { setSettings(payload) {
      calls.push(JSON.parse(JSON.stringify(payload)));
      const item = Promise.withResolvers(); pending.push(item); return item.promise;
    } } } });
  const source = fs.readFileSync('src/renderer/settings.js', 'utf8');
  vm.runInContext(source.slice(source.indexOf('function scheduleSettingsSave('), source.indexOf('async function loadSettings(')), context);
  const write = patch => vm.runInContext(`saveSettingsPatch(${JSON.stringify(patch)})`, context);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const first = write({ backupPaths: [], backupPath: '', interfaceDensity: 'compact' });
  const second = write({ interfaceDensity: 'comfortable' });
  await tick(); pending[0].reject(new Error('fixture failure'));
  assert.equal(await first, false);
  await tick(); pending[1].resolve(true);
  assert.equal(await second, true);
  assert.equal($('settings-save-status').dataset.state, 'error');
  const retry = vm.runInContext('retrySettingsPatches()', context);
  await tick(); pending[2].resolve(true);
  await retry;
  assert.deepEqual(calls.map(({ consoleProfileContext, ...patch }) => patch), [
    { backupPaths: [], backupPath: '', interfaceDensity: 'compact' }, { interfaceDensity: 'comfortable' }, { backupPaths: [], backupPath: '' },
  ]);
  assert.equal($('settings-save-status').dataset.state, 'saved');

  const displaced = write({ cheatsRemotePath: '/fixture/first-profile' });
  await tick(); pending[3].reject(new Error('fixture unavailable'));
  assert.equal(await displaced, false);
  vm.runInContext("settingsProfileContext = { id: 'second', revision: 2 }", context);
  await vm.runInContext('retrySettingsPatches()', context);
  assert.equal(calls.length, 4, 'retry never applies a source profile\'s draft to a replacement console');
  assert.equal($('settings-save-status').dataset.i18n, 'settings.save.profileChanged');
});
