'use strict';
// The Y2JB template's manifest matches its files, so a generated update states what it contains.
const test = require('node:test');
const { skipWithoutPayload } = require('../payload-availability');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { templateManifest } = require('../../scripts/build-template-manifest');

test('the Y2JB template manifest matches the files (run scripts/build-template-manifest.js after a change)', {
  skip: skipWithoutPayload('build/y2jb-template/elfldr-ps5-v0.23.1-148b71c.elf', 'build/y2jb-template/kexp-v0.5.1-2cc1a71.bin', 'build/y2jb-template/ps5_autoloader/pldmgr-v0.1.1.elf'),
}, () => {
  const root = path.join(__dirname, '../../build/y2jb-template');
  const stored = JSON.parse(fs.readFileSync(path.join(root, 'template-manifest.json'), 'utf8'));
  assert.deepEqual(stored, templateManifest(root));
  assert.ok(stored.components.y2jb && stored.components.autoloader && stored.components.elfLoader, 'the declared versions are found');
});
