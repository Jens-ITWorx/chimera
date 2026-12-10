'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('Escape closes every dialog listed for it through a control that exists', () => {
  const markup = read('renderer/index.html') + read('src/renderer/navigation.js');
  const map = read('src/renderer/state.js').match(/const ESCAPE_CLOSE_CONTROLS = Object\.freeze\((\{[^}]+\})\)/)[1];
  const pairs = [...map.matchAll(/(?:'([^']+)'|(sidebar)): '([^']+)'/g)];
  assert.equal(pairs.length, 13);
  for (const [, id, bareId, control] of pairs) {
    const overlay = id || bareId;
    assert.ok(markup.includes(overlay), overlay);
    if (control.startsWith('#')) assert.ok(markup.includes(`id="${control.slice(1)}"`), control);
    else assert.ok(markup.includes(control.slice(1, -1)), control);
  }
});

test('Backpork generator progress is subscribed when the module loads, not only in its unused init', () => {
  const source = read('src/renderer/backpork-gen.js');
  const moduleLevel = source.slice(source.indexOf('window._bpgenInit = initBackporkGen;'));
  assert.match(moduleLevel, /on\?\.\('bpgen:progress', handleProgress\)/);
  assert.match(moduleLevel, /on\?\.\('bpgen:fakelib-progress', handleFlProgress\)/);
  assert.match(moduleLevel, /'bpgen-mode'/);
});

test('closing the PS5 package workspace stops its status monitors', () => {
  const source = read('src/renderer/modal.js');
  const close = source.slice(source.indexOf('function closePs5NativePackageWorkspace()'), source.indexOf('function closePs5NativePackageWorkspace()') + 600);
  for (const id of ['ps5InstallId', 'ps5ControlId', 'ps5ReferenceId', 'ps5A8Id', 'ps5A10Id'])
    assert.match(close, new RegExp(`${id} = null`), id);
});
