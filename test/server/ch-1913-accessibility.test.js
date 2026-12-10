'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('a skip link is the first tab stop and leaves the hash router alone', () => {
  const html = read('renderer/index.html');
  const body = html.slice(html.indexOf('<body>'));
  const firstFocusable = body.match(/<(a|button|input|select|textarea)\b[^>]*>/)[0];
  assert.match(firstFocusable, /id="chimera-skip-link"/);
  assert.match(firstFocusable, /href="#content"/);
  const navigation = read('src/renderer/navigation.js');
  assert.match(navigation, /chimera-skip-link'\)\?\.addEventListener\('click', event => \{ event\.preventDefault\(\); document\.getElementById\('content'\)\?\.focus\(\)/);
  assert.match(read('src/styles/components.css'), /\.chimera-skip-link:focus\{top:12px/);
});

test('each page has one main landmark and a route change focuses the new title', () => {
  const html = read('renderer/index.html');
  assert.equal((html.match(/<main\b/g) || []).length, 1);
  assert.match(html, /<main id="content" tabindex="-1">/);
  const navigation = read('src/renderer/navigation.js');
  assert.match(navigation, /<h1 id="chimera-route-title" tabindex="-1">/);
  assert.match(navigation, /historyMode === 'push' && \(options\.workspaceOrigin \|\| !route\.focus && !route\.section && !route\.panel\)\) document\.getElementById\('chimera-route-title'\)\?\.focus\(\{ preventScroll: true \}\)/);
});

test('dialogs do not add a second main landmark', () => {
  assert.doesNotMatch(read('renderer/modules/import-wizard.js'), /<main\b/);
});
