'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');

// Owner decision 2026-11-15: a confirmation is a plain yes/no; nothing is typed. The server still
// requires its exact phrase, so the helper hands the code's own phrase back after a yes.
test('showExactConfirmation asks yes/no and returns the server phrase only after yes', async () => {
  const helpers = fs.readFileSync(path.join(root, 'src', 'renderer', 'helpers.js'), 'utf8');
  const source = helpers.match(/async function showExactConfirmation\(message, phrase\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(source, 'the helper exists');
  assert.doesNotMatch(source, /showPrompt|Type |Typ /, 'no typed phrase');
  const asked = []; let answer = true; let prompted = false;
  const showExactConfirmation = new Function('showConfirm', 'showPrompt', `${source}; return showExactConfirmation;`)(
    async message => { asked.push(message); return answer; }, async () => { prompted = true; return null; });
  assert.equal(await showExactConfirmation('Delete it?', 'VERWIJDER'), 'VERWIJDER');
  answer = false;
  assert.equal(await showExactConfirmation('Delete it?', 'VERWIJDER'), null);
  assert.deepEqual(asked, ['Delete it?', 'Delete it?']);
  assert.equal(prompted, false);
});
