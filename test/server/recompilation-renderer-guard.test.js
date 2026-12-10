'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../../src/renderer/rom-library.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const events = {}, calls = [], loads = [], confirms = [];
  const elements = {
    'rom-library': { dataset: { bound: 'true' } },
    'recomp-library': { dataset: {}, addEventListener: (name, fn) => { events[name] = fn; } },
    'recomp-list': { innerHTML: '' },
    'recomp-status': { textContent: '' },
  };
  const button = { dataset: { recompAction: 'copy', recompId: 'fixture', recompSystem: 'n64', recompGame: 'Fixture ROM' }, disabled: false };
  const window = {
    t: key => key, tf: (key, fallback, values) => key + JSON.stringify(values),
    addEventListener: (name, fn) => { events[name] = fn; },
    pork: {
      on: (name, fn) => { events[name] = fn; },
      nativeCmd: async (name, input) => {
        calls.push({ name, input });
        if (name === 'roms:recompilations') return new Promise(resolve => loads.push(resolve));
        if (name === 'roms:library') return { available: false, systems: [] };
        if (name === 'roms:copy') return { jobs: [{ id: 'fixture-job' }], skipped: [] };
        throw Error('Unexpected command ' + name);
      },
    },
  };
  vm.runInNewContext(source, {
    window, $: id => elements[id] || null,
    document: { querySelector: () => null }, escHtml: text => String(text),
    showConfirm: () => new Promise(resolve => confirms.push(resolve)),
    showToast: () => {}, plainTransportError: text => text,
    ecosystemBusy: async (button, action) => action(),
  });
  const api = window.ChimeraRomLibrary;
  api.bind();
  const result = name => ({ items: [{ id: 'fixture', system: 'n64', name, gamePresent: false, serverMatches: ['Fixture ROM'] }] });
  return { api, events, calls, loads, confirms, elements, result, click: () => events.click({ target: { closest: () => button } }) };
}

test('recompilation responses cannot overwrite a newer console profile', async () => {
  const f = fixture();
  await f.api.load();
  f.events['console-profile:changed']();
  f.loads[1](f.result('New profile'));
  await flush();
  f.loads[0](f.result('Old profile'));
  await flush();
  assert.match(f.elements['recomp-list'].innerHTML, /New profile/);
  assert.doesNotMatch(f.elements['recomp-list'].innerHTML, /Old profile/);
});

test('recompilation copy confirmation invalidates on profile change and deduplicates clicks', async () => {
  const f = fixture();
  await f.api.load();
  f.loads[0](f.result('First profile'));
  await flush();
  f.click(); f.click();
  assert.equal(f.confirms.length, 1);
  f.events['console-profile:changed']();
  f.confirms[0](true);
  await flush();
  assert.equal(f.calls.filter(call => call.name === 'roms:copy').length, 0);
  f.loads[1](f.result('Second profile'));
  await flush();
  f.click(); f.click();
  assert.equal(f.confirms.length, 2);
  f.confirms[1](true);
  await flush();
  assert.equal(f.calls.filter(call => call.name === 'roms:copy').length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls.find(call => call.name === 'roms:copy').input)), { system: 'n64', emulator: 'fixture', place: 'internal', names: ['Fixture ROM'] });
  f.loads[2](f.result('Refreshed'));
  await flush();
});
