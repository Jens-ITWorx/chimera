'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const navigation = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'navigation.js'), 'utf8');

test('pause, resume and retry have a named place in the Action Center', () => {
  assert.match(navigation, /<button id="chimera-jobs-pause" class="btn btn-sm" type="button" hidden><\/button>/);
  assert.match(navigation, /navigation\.jobs\.resumeAll/);
  assert.match(navigation, /job\.retryable && \['error', 'failed', 'interrupted'\]\.includes\(job\.status\) \? retryButton\(job\.id, 'navigation\.jobs\.retry'\)/);
  assert.match(navigation, /const id = retry\.dataset\.jobRetry;[\s\S]{0,170}await window\.pork\.transferRetry\(id\)/);
  assert.match(navigation, /resume \? window\.pork\?\.transferResume\?\.\(\) : window\.pork\?\.transferPause\?\.\(\)/);
});

test('an expert route without expert access explains why and offers to turn it on', () => {
  assert.match(navigation, /grant\.textContent = tr\('navigation\.expert\.grant', 'Turn on Expert tools'\)/);
  assert.match(navigation, /await syncExpertPermission\(true\);[\s\S]{0,200}if \(expertMode\) navigateRoute\(wanted, \{ history: 'replace', force: true \}\)/);
});

test('Action Center opens immediately and ignores replies after it closes', async () => {
  const transfer = Promise.withResolvers(), health = Promise.withResolvers();
  const overlay = { hidden: true, querySelector: () => ({ focus() {} }) };
  let renders = 0;
  const context = {
    document: { getElementById: () => overlay, body: { classList: { add() {}, remove() {} } } },
    window: { pork: { transferState: () => transfer.promise, ecosystemHealthLatest: () => health.promise } },
    openAccessibleDialog: () => { overlay.hidden = false; },
    closeAccessibleDialog: () => { overlay.hidden = true; },
    drawerStatus() {}, updateWorkStatus() {}, renderJobs: () => { renders++; }, renderActions: () => { renders++; }, refreshActivity() {},
    setInterval: () => 1, clearInterval() {},
  };
  const methods = navigation.slice(navigation.indexOf('  function openJobsDrawer()'), navigation.indexOf('  function openAboutDialog()'));
  vm.runInNewContext('let drawerOpened=false, drawerCycle=null, transferRevision=0, selectedActivityId, lastActionPacket;\n' + methods, context);
  const opened = context.openJobsDrawer();
  assert.equal(overlay.hidden, false);
  context.closeJobsDrawer();
  const before = renders;
  transfer.resolve({}); health.resolve({});
  await opened; await new Promise(setImmediate);
  assert.equal(overlay.hidden, true);
  assert.equal(renders, before);
});
