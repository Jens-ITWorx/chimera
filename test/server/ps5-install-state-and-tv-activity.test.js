'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createCompanionActionsService, ps5InstallTvJobs, ps5PackageTvJobs } = require('../../src/services/companion-actions-service');

const device = { id: 'dev-tv', name: 'PS5' };
const ip = '192.0.2.20';
const START = Date.UTC(2026, 10, 27, 0, 0);

test('ps5InstallTvJobs projects active, queued, completed and failed installs and hides cancelled ones', () => {
  const names = { PPSA01234: 'Astro Bot', PPSA05678: 'Returnal' };
  const rows = ps5InstallTvJobs([
    { id: 'op-queue', titleId: 'PPSA01234', status: 'queued', createdAt: START - 5000 },
    { id: 'op-stage', titleId: 'PPSA01234', status: 'staging', currentIndex: 0, components: [{ stagingProgress: { percent: 42 } }], createdAt: START - 4000 },
    { id: 'op-inst', titleId: 'PPSA05678', status: 'installing', currentIndex: 0, components: [{ installedBytes: 250, total: 1000 }], createdAt: START - 3000 },
    { id: 'op-done', titleId: 'PPSA01234', status: 'installed_observed', installed: true, createdAt: START - 2000, installedObservedAt: START - 1000 },
    { id: 'op-fail', titleId: 'PPSA05678', status: 'blocked', createdAt: START - 2000, updatedAt: START - 500, error: { message: 'Disk full' } },
    { id: 'op-cancel', titleId: 'PPSA01234', status: 'cancelled', createdAt: START - 1000 },
  ], id => names[id] || '');

  assert.deepEqual(rows.map(item => [item.id, item.status, item.progress.percent]), [
    ['op-queue', 'queued', 0],
    ['op-stage', 'active', 42],
    ['op-inst', 'active', 25],
    ['op-done', 'done', 100],
    ['op-fail', 'error', 0],
  ]);
  assert.equal(rows[1].label, 'Install Astro Bot');
  assert.equal(rows[1].labelNl, 'Installeer Astro Bot');
  assert.equal(rows[3].notice, 'Installed on your PS5');
  assert.equal(rows[3].noticeNl, 'Staat op je PS5');
  assert.equal(typeof rows[4].error, 'string');
  assert.ok(rows[4].error.length > 0 && !rows[4].error.includes('[object Object]'));
});

test('TV Activity distinguishes an observed title from verified installation', () => {
  const [row] = ps5InstallTvJobs([{
    id: 'op-reconciled', titleId: 'PPSA01234', status: 'reconciled_observed', installed: false, titleObserved: true, updatedAt: START,
  }]);

  assert.equal(row.status, 'error');
  assert.equal(row.notice, '');
  assert.match(row.error, /could not be verified/);
});

test('ps5PackageTvJobs projects active/done/failed builds and omits passive package_ready, cancelled and archived history', () => {
  const rows = ps5PackageTvJobs([
    { id: 'pkg-q', titleId: 'PPSA01234', status: 'queued', createdAt: START - 5000 },
    { id: 'pkg-run', titleId: 'PPSA01234', status: 'building', components: [{ size: 1000 }], componentProgress: [{ writtenBytes: 600 }], createdAt: START - 4000 },
    { id: 'pkg-done', titleId: 'PPSA01234', status: 'artifact_registered', createdAt: START - 3000, completedAt: START - 1000 },
    { id: 'pkg-archived', titleId: 'PPSA01234', status: 'artifact_registered', createdAt: START - 3000, completedAt: START - 1000, archivedAt: START - 500 },
    { id: 'pkg-ready', titleId: 'PPSA01234', status: 'package_ready', createdAt: START - 2000 },
    { id: 'pkg-cancel', titleId: 'PPSA01234', status: 'cancelled', createdAt: START - 2000 },
  ], () => 'Astro Bot');

  assert.deepEqual(rows.map(item => [item.id, item.status, item.progress.percent]), [
    ['pkg-q', 'queued', 0],
    ['pkg-run', 'active', 60],
    ['pkg-done', 'done', 100],
  ]);
  assert.equal(rows[1].label, 'Make .pkg of Astro Bot');
  assert.equal(rows[1].labelNl, 'Maak .pkg van Astro Bot');
});

test('a PS5 game install started from the TV companion appears in Activity, Since and PS Notify', async () => {
  const operations = [];
  const told = [];
  const clock = { at: START };
  let bytes = 0;
  const invoke = async name => {
    if (name === 'install:route') return { route: 'ps5-package', state: 'ready', proof: 'partial', relation: 'new' };
    if (name === 'ps5-native-packages:restore-plan') return { planToken: 'tok-1', confirmation: 'INSTALL PPSA01234' };
    if (name === 'ps5-native-packages:restore') {
      const op = { id: 'op-tv-1', titleId: 'PPSA01234', status: 'staging', currentIndex: 0, components: [{ stagingProgress: { percent: 35 } }], createdAt: clock.at, updatedAt: clock.at };
      operations.push(op);
      return { operationId: op.id, status: op.status };
    }
    return {};
  };
  const actions = createCompanionActionsService({
    invoke,
    listTitles: () => [{ game_id: 'PPSA01234', prospero_name: 'Astro Bot', localCopies: [{ copyType: 'package-set', availabilityState: 'available' }] }],
    packageSetFor: () => 42,
    titleKey: () => 7,
    titleName: () => 'Astro Bot',
    installOperations: () => operations,
    // Registry supplies both projections; Activity must not count the same operation twice.
    transferJobs: () => ps5InstallTvJobs(operations, () => 'Astro Bot'),
    now: () => clock.at,
    random: size => Buffer.alloc(size, ++bytes),
    notify: async input => { told.push(input); },
  });

  const planned = await actions.plan(device, ip, { titleId: 'PPSA01234' });
  const confirmed = await actions.confirm(device, ip, { planId: planned.planId, planToken: planned.planToken, confirmCode: planned.confirmCode, lang: 'nl' });
  assert.equal(confirmed.accepted, true);
  assert.equal(confirmed.kind, 'install');
  assert.equal(confirmed.jobId, 'op-tv-1');

  const active = await actions.activity(device, ip, { lang: 'nl' });
  assert.equal(active.running, 1);
  assert.equal(active.items.length, 1);
  assert.deepEqual([active.items[0].id, active.items[0].kind, active.items[0].percent, active.items[0].work], ['op-tv-1', 'running', 35, 'Installeer Astro Bot']);

  const markBeforeDone = String(clock.at);
  clock.at += 60_000;
  operations[0].status = 'installed_observed';
  operations[0].installed = true;
  operations[0].installedObservedAt = clock.at;
  operations[0].updatedAt = clock.at;

  const doneActivity = await actions.activity(device, ip, { lang: 'nl' });
  assert.equal(doneActivity.running, 0);
  assert.equal(doneActivity.items[0].kind, 'done');
  assert.equal(doneActivity.items[0].note, 'Staat op je PS5');

  const since = await actions.since(device, ip, { after: markBeforeDone, lang: 'nl' });
  assert.equal(since.done, 1);
  assert.equal(since.items[0].work, 'Installeer Astro Bot');

  assert.equal(await actions.checkFinished(), 1);
  assert.deepEqual(told, [{ message: 'Klaar: Installeer Astro Bot', subMessage: 'Gestart vanaf de tv, in Chimera' }]);
});

test('a slow PS5 restore-plan responds immediately to the TV app, shows in Activity, and hands off without NO_ANSWER', async () => {
  const operations = [];
  let releasePlan;
  const invoke = async name => {
    if (name === 'install:route') return { route: 'ps5-package', state: 'ready', proof: 'partial', relation: 'new' };
    if (name === 'ps5-native-packages:restore-plan') return new Promise(resolve => { releasePlan = resolve; });
    if (name === 'ps5-native-packages:restore') {
      const op = { id: 'op-real-1', titleId: 'PPSA03016', status: 'staging', currentIndex: 0, components: [{ stagingProgress: { percent: 12 } }], createdAt: START, updatedAt: START };
      operations.push(op);
      return { operationId: op.id, status: op.status };
    }
    return {};
  };
  let bytes = 0;
  const actions = createCompanionActionsService({
    invoke,
    listTitles: () => [{ game_id: 'PPSA03016', prospero_name: 'Returnal', localCopies: [{ copyType: 'package-set', availabilityState: 'available' }] }],
    packageSetFor: () => 11,
    titleKey: () => 3,
    titleName: () => 'Returnal',
    installOperations: () => operations,
    transferJobs: () => ps5InstallTvJobs(operations, () => 'Returnal'),
    now: () => START,
    random: size => Buffer.alloc(size, ++bytes),
    installConfirmWaitMs: 10,
  });

  const planned = await actions.plan(device, ip, { titleId: 'PPSA03016' });
  const confirmed = await actions.confirm(device, ip, { planId: planned.planId, planToken: planned.planToken, confirmCode: planned.confirmCode, lang: 'nl' });
  assert.equal(confirmed.accepted, true);
  assert.equal(confirmed.kind, 'install');

  // Immediately visible in Activity while restore-plan is still hashing/scanning.
  const preparing = await actions.activity(device, ip, { lang: 'nl' });
  assert.equal(preparing.running, 1);
  assert.equal(preparing.items.length, 1);
  assert.equal(preparing.items[0].work, 'Installeer Returnal');
  assert.equal(preparing.items[0].kind, 'running');

  // After handoff, the native operation takes over the same acknowledged Activity ID.
  releasePlan({ planToken: 'tok-slow', confirmation: 'INSTALL PS5 DEBUG PACKAGE' });
  await new Promise(resolve => setTimeout(resolve, 20));
  const staging = await actions.activity(device, ip, { lang: 'nl' });
  assert.equal(staging.running, 1);
  assert.equal(staging.items.length, 1);
  assert.deepEqual([staging.items[0].id, staging.items[0].percent], [confirmed.jobId, 12]);
  assert.match(staging.items[0].note, /Kopiëren naar PS5/);

  // ETA is included in Activity note when transfer bytes and elapsed time allow a rate estimate.
  const etaRows = ps5InstallTvJobs([{
    id: 'op-eta',
    titleId: 'PPSA03016',
    status: 'staging',
    currentIndex: 0,
    createdAt: START - 60_000,
    components: [{ stagingProgress: { transferred: 1000, total: 4000, percent: 25 } }],
  }], () => 'Returnal', START);
  assert.match(etaRows[0].notice, /Copying to PS5 · ~3 min left/);
  assert.match(etaRows[0].noticeNl, /Kopiëren naar PS5 · ~3 min over/);
});


test('slow TV preparation refuses a changed profile and never submits a restore', async () => {
  let profile = 'profile-a', releasePlan, restores = 0, bytes = 0;
  const actions = createCompanionActionsService({
    listTitles: () => ({ items: [], total: 0 }),
    packageSetFor: () => 11, titleKey: () => 3,
    consoleRevision: () => profile,
    random: size => Buffer.alloc(size, ++bytes),
    now: () => START,
    installConfirmWaitMs: 1,
    invoke: async name => {
      if (name === 'install:route') return { route: 'ps5-package', state: 'ready', proof: 'partial', relation: 'new' };
      if (name === 'ps5-native-packages:restore-plan') return new Promise(resolve => { releasePlan = resolve; });
      if (name === 'ps5-native-packages:restore') { restores++; return { operationId: 'unexpected' }; }
      return {};
    },
  });
  const planned = await actions.plan(device, ip, { titleId: 'PPSA03016' });
  const accepted = await actions.confirm(device, ip, planned);
  assert.match(accepted.jobId, /^tv-/);
  profile = 'profile-b';
  releasePlan({ planToken: 'fixture', confirmation: 'approved' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restores, 0);
  const activity = await actions.activity(device, ip, { lang: 'en' });
  assert.equal(activity.running, 0);
  assert.equal(activity.items.find(item => item.id === accepted.jobId)?.kind, 'failed');
});

test('two confirmed plans for one pending package reuse the same preparation and native operation', async () => {
  let releasePlan, plans = 0, restores = 0, bytes = 0;
  const operations = [];
  const actions = createCompanionActionsService({
    listTitles: () => ({ items: [], total: 0 }), packageSetFor: () => 11, titleKey: () => 3,
    random: size => Buffer.alloc(size, ++bytes), now: () => START,
    installOperations: () => operations, installConfirmWaitMs: 1,
    invoke: async name => {
      if (name === 'install:route') return { route: 'ps5-package', state: 'ready', proof: 'partial', relation: 'new' };
      if (name === 'ps5-native-packages:restore-plan') { plans++; return new Promise(resolve => { releasePlan = resolve; }); }
      if (name === 'ps5-native-packages:restore') { restores++; operations.push({ id: 'real-op', titleId: 'PPSA03016', status: 'queued', createdAt: START }); return { operationId: 'real-op' }; }
      return {};
    },
  });
  const first = await actions.plan(device, ip, { titleId: 'PPSA03016' });
  const a = await actions.confirm(device, ip, first);
  // Only one unconfirmed plan is valid per device; ask for a new plan while work is pending.
  const second = await actions.plan(device, ip, { titleId: 'PPSA03016' });
  const b = await actions.confirm(device, ip, second);
  assert.equal(a.jobId, b.jobId);
  assert.equal(plans, 1);
  releasePlan({ planToken: 'fixture', confirmation: 'approved' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restores, 1);
  const activity = await actions.activity(device, ip, {});
  assert.equal(activity.running, 1);
  assert.equal(activity.items[0].id, a.jobId);
});

test('create-registry wires PS5 native installs and package builds into companion Activity and statusProvider', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/server/create-registry.js'), 'utf8');
  assert.match(source, /ps5InstallTvJobs\(ps5NativePackageInstalls\.list\(\), companionTitleName\)/);
  assert.match(source, /ps5PackageTvJobs\(ps5NativePackages\.list\(\), companionTitleName\)/);
  assert.match(source, /transferJobs:\s*companionActivityJobs/);
  assert.match(source, /statusProvider:\s*\(\)\s*=>\s*\{\s*const jobs = companionActivityJobs\(\);/);
  assert.match(source, /checkCompanionApp\(true\)/);
  assert.match(source, /SELECT id FROM titles WHERE UPPER\(title_id\) =/);
});

test('app-server exposes GET /api/android/latest with the highest published Android APK version', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/server/app-server.js'), 'utf8');
  assert.match(source, /pathname === '\/api\/android\/latest'/);
  assert.match(source, /downloadPath: `\/pork-cache\/android\/\$\{encodeURIComponent\(apk\)\}`/);
  const androidMain = fs.readFileSync(path.join(__dirname, '../../companion/android/src/com/itworx/chimera/companion/MainActivity.java'), 'utf8');
  assert.match(androidMain, /checkForAppUpdate\(false\)/);
  assert.match(androidMain, /ServerOrigin\.androidLatest\(targetServer\)/);
  assert.match(androidMain, /ServerOrigin\.isNewerVersion\(current, latest\)/);
  assert.match(androidMain, /startApkDownload\(downloadUri, latest\)/);
});

test('the Android app picks files for uploads, hands Chimera downloads to the download manager and retries on return', () => {
  const androidMain = fs.readFileSync(path.join(__dirname, '../../companion/android/src/com/itworx/chimera/companion/MainActivity.java'), 'utf8');
  assert.match(androidMain, /public boolean onShowFileChooser\(WebView view, ValueCallback<Uri\[\]> callback, FileChooserParams params\)/);
  assert.match(androidMain, /protected void onActivityResult\(int requestCode, int resultCode, Intent data\)/);
  assert.match(androidMain, /web\.setDownloadListener\(/);
  assert.match(androidMain, /if \(!ServerOrigin\.contains\(server, address\)\)/, 'only Chimera downloads carry the session cookie');
  assert.match(androidMain, /protected void onResume\(\)[\s\S]*?retryConnection\(\)/);
  for (const dir of ['values', 'values-nl']) {
    const strings = fs.readFileSync(path.join(__dirname, `../../companion/android/res/${dir}/strings.xml`), 'utf8');
    for (const name of ['files_unavailable', 'download_in_browser', 'download_started']) assert.match(strings, new RegExp(`name="${name}"`));
  }
});

test('TV failure lines name a known cause or say where to look, in English and Dutch', () => {
  const at = Date.now();
  const rows = ps5InstallTvJobs([
    { id: 'op-full', titleId: 'PPSA01111', status: 'blocked', createdAt: at, updatedAt: at, error: { message: 'ENOSPC: no space left on device' } },
    { id: 'op-odd', titleId: 'PPSA02222', status: 'blocked', createdAt: at, updatedAt: at, error: { message: 'sceAppInstUtil 0x80990085' } },
  ], () => 'Game', at);
  const full = rows.find(row => row.id === 'op-full');
  const odd = rows.find(row => row.id === 'op-odd');
  assert.equal(full.error, 'There is not enough free space.');
  assert.equal(full.errorNl, 'Er is niet genoeg vrije ruimte.');
  assert.match(odd.error, /did not finish\. Open Chimera to see why/);
  assert.match(odd.errorNl, /niet afgerond/);
  assert.doesNotMatch(odd.error, /This did not work/);
  const [pkg] = ps5PackageTvJobs([{ id: 'pkg-1', titleId: 'PPSA03333', status: 'failed', error: 'weird internal state' }], () => 'Game');
  assert.equal(pkg.status, 'error');
  assert.match(pkg.error, /package could not be made/i);
  assert.match(pkg.errorNl, /pakket/i);
});
