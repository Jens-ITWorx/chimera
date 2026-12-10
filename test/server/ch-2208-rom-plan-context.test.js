'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../../src/renderer/rom-library.js'), 'utf8');
const settle = () => new Promise((resolve) => setImmediate(resolve));
const places = [{ id: 'internal', settable: true }, { id: 'external', settable: true }];
const emulators = [
  { id: 'editable', name: 'Editable', settable: true, installed: true, places },
  { id: 'second', name: 'Second', settable: true, installed: true, places },
  { id: 'fixed', name: 'Fixed', settable: false, installed: true, places },
  { id: 'folder', name: '', settable: false, places },
  { id: 'missing', name: 'Missing', settable: true, installed: false, places },
];

function fixture() {
  const handlers = new Map();
  const subscriptions = new Map();
  const plans = [];
  const applies = [];
  const confirm = Promise.withResolvers();
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      id, dataset: {}, value: '', options: [], html: '',
      get innerHTML() { return this.html; },
      set innerHTML(value) {
        this.html = value;
        if (['rom-system', 'rom-emulator', 'rom-place'].includes(id)) {
          this.options = [...value.matchAll(/<option value="([^"]+)"/g)].map(match => ({ value: match[1] }));
          this.value = this.options[0]?.value || '';
        }
      },
      addEventListener(event, handler) { handlers.set(event, handler); },
      contains() { return false; },
    });
    return elements.get(id);
  }
  const nativeCmd = (name, input) => {
    if (name === 'roms:library') return { available: true, systems: [{ id: 'nes' }, { id: 'snes' }] };
    if (name === 'roms:games') return { items: [] };
    if (name === 'roms:targets') return { emulators };
    if (name === 'roms:present') return { names: [] };
    if (name === 'roms:config-apply') { applies.push(input.planId); return {}; }
    if (name === 'roms:config-plan') {
      const promise = Promise.withResolvers();
      plans.push({ input, ...promise });
      return promise.promise;
    }
    throw new Error('Unexpected fixture call ' + name);
  };
  const window = {
    addEventListener() {},
    pork: { nativeCmd, on: (event, handler) => subscriptions.set(event, handler) },
    t: (key) => key,
    tf: (key, fallback, values) => `${key} ${JSON.stringify(values)}`,
  };
  vm.runInNewContext(source, {
    window, $: element, escHtml: String, plainTransportError: String,
    document: { querySelectorAll: () => [], querySelector: () => null },
    ecosystemBusy: (_button, callback) => callback(),
    showConfirm: () => confirm.promise, showExactConfirmation: () => confirm.promise,
    showToast() {},
  });
  window.ChimeraRomLibrary.bind();
  return {
    plans, applies, confirm,
    load: () => window.ChimeraRomLibrary.load(),
    state: () => element('rom-config').innerHTML,
    select(id, value) { element(id).value = value; handlers.get('change')({ target: element(id) }); },
    profile: () => subscriptions.get('console-profile:changed')(),
    point: () => handlers.get('click')({ target: { closest: () => ({ dataset: { romAction: 'point' } }) } }),
  };
}

const proposed = (planId) => ({ needed: true, planId, current: '/old', next: '/new' });

test('late responses and failures cannot escape their ROM selection', async () => {
  const f = fixture();
  await f.load();
  assert.equal(f.plans.length, 1);
  f.select('rom-emulator', 'fixed');
  f.plans[0].resolve(proposed('old'));
  await settle();
  assert.match(f.state(), /configFixed/);
  assert.doesNotMatch(f.state(), /data-rom-action="point"/);
  f.select('rom-emulator', 'editable');
  f.select('rom-emulator', 'second');
  f.select('rom-place', 'external');
  assert.equal(f.plans.at(-1).input.place, 'external');
  f.plans.at(-1).resolve(proposed('latest'));
  f.plans.at(-2).reject(new Error('late synthetic error'));
  await settle();
  assert.match(f.state(), /configNeeded.*Second/);
  assert.doesNotMatch(f.state(), /late synthetic error/);
  f.select('rom-system', 'snes');
  await settle();
  assert.equal(f.plans.at(-1).input.system, 'snes');
  f.select('rom-emulator', 'folder');
  assert.match(f.state(), /folderHint/);
  f.select('rom-emulator', 'missing');
  assert.match(f.state(), /notInstalled/);
});

test('profile changes during confirmation prevent stale apply', async () => {
  const f = fixture();
  await f.load();
  f.plans[0].resolve(proposed('first'));
  await settle();
  const pending = f.point();
  f.profile();
  await settle();
  assert.equal(f.plans.length, 2);
  f.plans[1].resolve(proposed('second'));
  await settle();
  f.confirm.resolve(true);
  await settle();
  for (const request of f.plans.slice(2)) request.resolve({ needed: false, reason: 'already-set' });
  await pending;
  assert.deepEqual(f.applies, []);
});

test('the current plan dispatches once after confirmation', async () => {
  const f = fixture();
  await f.load();
  f.plans[0].resolve(proposed('reviewed'));
  await settle();
  const pending = f.point();
  f.confirm.resolve(true);
  await settle();
  assert.deepEqual(f.applies, ['reviewed']);
  f.plans.at(-1).resolve({ needed: false, reason: 'already-set' });
  await pending;
  assert.match(f.state(), /configSet/);
});
