'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'renderer', 'modules', 'autoloader.js'), 'utf8');

test('Save on PS5 stays off until the loaded start list really changes', () => {
  assert.match(source, /function _alSyncSave\(\)/);
  assert.match(source, /_alSerialize\(_alHeader, _alSequence\) === _alBaseline/);
  assert.doesNotMatch(source, /\$\('btn-autoloader-save'\)\.disabled = false;/, 'no edit path turns Save on without comparing');
  assert.match(source, /_alBaseline = _alSerialize\(header, entries\);/, 'the baseline is the loaded list');
  assert.match(source, /_alBaseline = content;/, 'after a save the saved list is the new baseline');
});

test('replace-all persistence buttons are not offered beside a working list of several payloads', () => {
  assert.doesNotMatch(source, /\$\('pldmgr-persistence-panel'\)\.hidden = false;/);
  assert.match(source, /entries\.filter\(entry => entry\.type === 'payload'\)\.length > 1/);
});
