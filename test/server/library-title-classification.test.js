'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyLibraryTitle } = require('../../src/services/library-title-classification');

test('homebrew installed under /user/app with a PlayStation-style ID is not counted as a game', () => {
  assert.equal(classifyLibraryTitle({ title_id: 'PPSA99429', name: 'ApricotGS' }).kind, 'homebrew');
  assert.equal(classifyLibraryTitle({ title_id: 'PPSA11453', name: 'BlackBox' }).kind, 'homebrew');
  assert.equal(classifyLibraryTitle({ title_id: 'PPSA01234', name: 'A Real Game' }).kind, 'game');
});
