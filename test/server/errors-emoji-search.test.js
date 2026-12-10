'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const strings = file => JSON.parse(read(`build/lang/${file}`)).strings;

test('a server reason after "Something failed: " is translated, also in the status bar', () => {
  const state = read('src/renderer/state.js');
  assert.match(state, /const tail = split > 0 && window\.i18n\?\.strings\?\.\['serverError\.' \+ message\.slice\(split \+ 2\)\];/);
  assert.match(state, /function setStatus\(rawMessage, type = ''\) \{\s+const msg = friendlyMessage\(rawMessage\);/);
  for (const [file, pattern] of [
    ['renderer/modules/savemgr.js', /smLog\(window\.t\('common\.errorPrefix', 'Error: '\) \+ friendlyMessage\(e\.message\)/],
    ['renderer/modules/xavatar.js', /state === 'error' \? friendlyMessage\(message\) : message/],
    ['src/renderer/modal.js', /stateName === 'blocked' && typeof friendlyMessage === 'function' \? friendlyMessage\(message\) : message/],
    ['renderer/modules/database.js', /window\.t\('common\.errorPrefix', 'Error: '\) \+ friendlyMessage\(e\.message\)/],
  ]) assert.match(read(file), pattern, file);
  assert.doesNotMatch(read('renderer/modules/savemgr.js'), /\x01/);
});

test('buttons carry words, not emoji', () => {
  const emoji = /[\u{1F300}-\u{1FAFF}]/u;
  const html = read('renderer/index.html');
  for (const [, inner] of html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) {
    assert.doesNotMatch(inner, emoji, inner);
    assert.doesNotMatch(inner, /&#1(?:27[0-9]{3}|28[0-9]{3}|29[0-9]{3});/, inner);
  }
  for (const key of ['psn.send', 'media.clipThumbs.button', 'media.discord']) assert.doesNotMatch(strings('en.json')[key], emoji, key);
  assert.doesNotMatch(read('src/renderer/modal.js'), /\u\{1F9F9\}/);
  assert.doesNotMatch(read('renderer/modules/backporks.js'), /\u\{1F527\} Apply All|&#x1F527; Apply All/);
});

test('Ctrl K also finds the page for an action or a setting, in both languages', () => {
  assert.ok(read('src/renderer/navigation.js').includes("tr(`navigation.searchWords.${route.id}`, '')"));
  const en = strings('en.json'), nl = strings('nl.json');
  assert.match(en['navigation.searchWords.protection/recovery'], /restore point/);
  assert.match(nl['navigation.searchWords.protection/recovery'], /herstelpunt/);
  assert.match(nl['navigation.searchWords.settings/general'], /tijdnotatie/);
  const routes = read('src/renderer/navigation-routes.js');
  for (const key of Object.keys(en).filter(name => name.startsWith('navigation.searchWords.'))) {
    assert.ok(routes.includes(`id: '${key.slice('navigation.searchWords.'.length)}'`), key);
    assert.ok(nl[key], key);
  }
});
