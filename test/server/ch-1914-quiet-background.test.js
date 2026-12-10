'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');

test('polling pauses while hidden and backs off while the PS5 is disconnected', () => {
  assert.match(read('renderer/modules/payload.js'), /if \(!document\.hidden && page\?\.classList\.contains\('active'\)/);
  const ecosystem = read('renderer/modules/ecosystem.js');
  assert.match(ecosystem, /conn-dot'\)\?\.classList\.contains\('red'\) \? 30_000 : 3_000/);
  assert.match(ecosystem, /&& !document\.hidden\) \{/);
  assert.match(ecosystem, /document\.hidden\) return;\s*return loadRemotePlay\(\)/);
  assert.match(ecosystem, /Math\.min\(60_000, interval \* 2 \*\* Math\.min\(_remotePlayFailures, 8\)\)/);
});

test('automation offers presets in hours or days and shows the last and next run', () => {
  const operations = read('src/renderer/operations.js');
  assert.match(operations, /const OPERATIONS_INTERVALS = \[15, 30, 60, 180, 360, 720, 1440, 4320, 10080\]/);
  assert.match(operations, /<select class="operations-task-interval"/);
  assert.match(operations, /operations\.lastRun/);
  assert.match(operations, /window\.t\(`operations\.status\.\$\{key\}`/, 'every run status, skipped included, comes from the language files');
  const service = read('src/services/operations-service.js');
  assert.match(service, /Math\.min\(10_080, Math\.max\(5,/, 'minimum and maximum stay on the server');
});
