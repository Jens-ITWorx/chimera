'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createActivityModel } = require('../../src/services/activity-model');
const { plainError } = require('../../src/core/plain-error');

const now = 1_000_000_000_000;
const titles = { PPSA01234: 'Atlas of Echoes', CUSA00001: 'Signal Lost' };

function model(overrides = {}) {
  return createActivityModel({
    now: () => now,
    titleName: id => titles[id] || null,
    transfer: { state: () => ({ jobs: [
      { id: 't1', type: 'upload', label: 'atlas.pkg', gameId: 'PPSA01234', status: 'active', progress: { percent: 40, transferred: 400, total: 1000, secondsLeft: 90 }, retryable: true, cancellable: true, startedAt: now - 1000 },
      { id: 't2', type: 'upload', label: 'other', status: 'error', error: 'ENOSPC: no space left on device', retryable: true, addedAt: now - 5000 },
      { id: 't3', type: 'download', label: 'x', status: 'interrupted', retryable: false, addedAt: now - 7000 },
      { id: 't4', type: 'upload', label: 'old', status: 'done', completedAt: now - 7 * 3600_000 },
      { id: 't5', type: 'upload', label: 'gone', status: 'cancelled' },
    ] }) },
    ps5Packages: { list: () => [{ id: 'p1', titleId: 'PPSA01234', status: 'building', components: [{ size: 2000 }], componentProgress: [{ bytes: 500 }], createdAt: now - 100 }] },
    ps4Packages: { list: () => [{ id: 'p2', titleId: 'CUSA00001', status: 'interrupted', createdAt: now - 200 }] },
    gameUpdates: { listJobs: () => [{ id: 'u1', status: 'failed', error: 'connect ECONNREFUSED 10.0.0.1:2121', manifest: { titleId: 'PPSA01234', originalFileSize: 10 } }] },
    operations: { status: () => ({ tasks: [{ id: 'library-scan', label: 'Scan game libraries', running: true }, { id: 'metadata-refresh', label: 'Fill in game details', running: false }] }) },
    ...overrides,
  });
}

test('every kind of running work reads from one model in plain words', () => {
  const { items, counts } = model().list();
  const kinds = new Set(items.map(item => item.kind));
  for (const kind of ['transfer', 'ps5-package', 'ps4-package', 'game-update', 'task']) assert.ok(kinds.has(kind), kind);
  const upload = items.find(item => item.id === 'transfer:t1');
  assert.match(upload.title, /Atlas of Echoes/);
  assert.equal(upload.percent, 40); assert.equal(upload.bytesTotal, 1000); assert.equal(upload.secondsLeft, 90);
  assert.deepEqual(upload.actions, ['cancel']);
  assert.equal(items.find(item => item.id === 'ps5-package:p1').percent, 25);
  assert.ok(!items.some(item => item.id === 'transfer:t4' || item.id === 'transfer:t5'), 'old finished and cancelled work is left out');
  assert.equal(items[0].state, 'running', 'running work comes first');
  assert.equal(counts.attention, 4);
  assert.doesNotMatch(JSON.stringify(items.map(item => item.title)), /PORK|FTP|\/data\//, 'no technical words or raw paths in titles');
});

test('failures carry a plain cause and next step, the technical text only for Details', () => {
  const items = model().list().items;
  const full = items.find(item => item.id === 'transfer:t2');
  assert.equal(full.error.code, 'disk-full');
  assert.deepEqual(full.actions, ['retry']);
  assert.match(full.error.technical, /ENOSPC/);
  assert.equal(items.find(item => item.id === 'game-update:u1').error.code, 'console-off');
  const restart = items.find(item => item.id === 'transfer:t3');
  assert.equal(restart.survivesRestart, false);
  assert.match(restart.restartNote, /start/i);
});

test('the four common failures each have a tested plain message', () => {
  assert.equal(plainError(Object.assign(new Error('write failed'), { code: 'ENOSPC' })).code, 'disk-full');
  assert.equal(plainError('CONSOLE_OFFLINE').code, 'console-off');
  assert.equal(plainError('read ECONNRESET').code, 'connection-lost');
  assert.equal(plainError('550 Permission denied').code, 'permission');
  assert.equal(plainError('something odd').code, 'other');
  assert.equal(plainError(''), null);
  for (const code of ['ENOSPC', 'CONSOLE_OFFLINE', 'ECONNRESET', 'EACCES']) assert.ok(plainError(code).next.length > 10);
});

test('conversion jobs say whether they survive a restart', () => {
  const items = model().list().items;
  for (const item of items.filter(entry => entry.kind.endsWith('-package'))) {
    assert.equal(item.survivesRestart, true);
    assert.ok(item.restartNote.length > 20);
  }
  assert.ok(items.find(item => item.kind === 'game-update').restartNote.length > 20);
});

test('a broken job store never hides the others', () => {
  const { items } = model({ ps5Packages: { list: () => { throw new Error('locked'); } } }).list();
  assert.ok(items.some(item => item.kind === 'transfer'));
});

test('clearing history persists across reloads and preserves live work and source records', () => {
  let saved = [];
  const jobs = [
    { id: 'live', status: 'active', startedAt: now },
    { id: 'waiting', status: 'queued', addedAt: now },
    { id: 'stopped', status: 'interrupted', startedAt: now, retryable: true },
    { id: 'done', status: 'done', completedAt: now },
  ];
  const input = { now: () => now, transfer: { state: () => ({ jobs }) },
    loadDismissed: () => saved, saveDismissed: value => { saved = value; } };
  const activity = createActivityModel(input);
  assert.equal(activity.list().clearable, 2);
  assert.equal(activity.clearHistory().cleared, 2);
  assert.equal(jobs.length, 4);
  assert.deepEqual(createActivityModel(input).list().items.map(item => item.sourceId), ['live', 'waiting']);
  jobs[0].status = 'error';
  jobs[0].completedAt = now + 1;
  assert.equal(createActivityModel(input).list().items.find(item => item.sourceId === 'live').state, 'failed');
  jobs[2].status = 'error';
  jobs[2].completedAt = now + 2;
  assert.equal(createActivityModel(input).list().items.find(item => item.sourceId === 'stopped').state, 'failed');
  const [unavailable] = jobs.splice(3, 1);
  activity.clearHistory();
  jobs.push(unavailable);
  assert.equal(createActivityModel(input).list().items.some(item => item.sourceId === 'done'), false);
});

test('stalled registration is shown as interrupted while a live registration still runs', () => {
  const ps5Packages = { list: () => [
    { id: 'live', status: 'registration_pending', registrationRunning: true, createdAt: now },
    { id: 'stopped', status: 'registration_pending', registrationRunning: false, createdAt: now },
    { id: 'archived', status: 'failed', archivedAt: now, createdAt: now },
  ] };
  const activity = createActivityModel({ now: () => now, ps5Packages });
  assert.deepEqual(activity.list().items.map(item => [item.sourceId, item.state]), [['live', 'running'], ['stopped', 'interrupted']]);
  assert.equal(activity.clearHistory().cleared, 1);
  assert.deepEqual(activity.list().items.map(item => item.sourceId), ['live']);
});

test('clearing history keeps long-running installs, launch checks, and resumed archived jobs', () => {
  const old = now - 48 * 60 * 60 * 1000;
  const jobs = [{ id: 'resumed', status: 'building', archivedAt: old, components: [{ size: 100 }], componentProgress: [{ bytes: 40 }] }];
  const operations = [{ id: 'install', status: 'installing', updatedAt: old }, { id: 'launch', status: 'launching', updatedAt: now },
    { id: 'unknown', status: 'interrupted', updatedAt: old, components: [{ submission: { state: 'outcome-unknown' } }] },
    { id: 'settled', status: 'completed', updatedAt: now }];
  const activity = createActivityModel({ now: () => now, ps5Packages: { list: () => jobs }, ps5Installs: { list: () => operations } });
  assert.equal(activity.clearHistory().cleared, 1);
  const items = new Map(activity.list().items.map(item => [item.sourceId, item]));
  assert.equal(items.get('install').state, 'running');
  assert.equal(items.get('launch').state, 'running');
  assert.equal(items.get('resumed').percent, 40);
  assert.equal(items.get('unknown').state, 'interrupted');
  assert.equal(items.has('settled'), false);
});

test('a transient source read failure during clear keeps its last observed active progress', () => {
  let transient = false;
  const model = createActivityModel({ now: () => now, ps5Packages: { list() {
    if (transient) throw Error('busy');
    return [{ id: 'building', status: 'building', components: [{ size: 100 }], componentProgress: [{ bytes: 40 }] }];
  } }, transfer: { state: () => ({ jobs: [{ id: 'done', status: 'done', completedAt: now }] }) } });
  model.list(); transient = true;
  assert.equal(model.clearHistory().cleared, 1);
  assert.deepEqual(model.list().items.map(item => [item.sourceId, item.percent]), [['building', 40]]);
});

test('the Action Center reads the model, with the transfer list as desktop fallback', () => {
  const navigation = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'navigation.js'), 'utf8');
  assert.match(navigation, /typeof window\.pork\?\.activityList !== 'function'/);
  assert.match(navigation, /currentActivity\.items\.slice\(0, 20\)\.map\(item => activityHtml\(item\)\)/);
  assert.match(navigation, /<details><summary>/, 'technical text sits under Details');
  assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'server', 'create-registry.js'), 'utf8'), /name: 'activity:list', classification: 'read-only'/);
});

test('the Transfers page reads the same model: plain lines, no badges or paths, details on request', () => {
  const transfers = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'transfers.js'), 'utf8');
  assert.match(transfers, /if \(typeof window\.pork\.activityList === 'function'\) \{ renderTransferActivity\(list, empty\); return; \}/);
  assert.match(transfers, /window\.chimeraActivityHtml\(item, true\)/);
  const navigation = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'navigation.js'), 'utf8');
  const html = navigation.slice(navigation.indexOf('function activityHtml'), navigation.indexOf('function renderJobs'));
  assert.doesNotMatch(html, /transfer-type-badge|localPath|remotePath|progress\?\.file/);
  assert.match(html, /<details><summary>/);
});

// 2026-11-11 owner: an install keeps running in the background and stays findable in the Action Center,
// with its step, bytes and time left; the item reopens the Install window of that exact package.
test('a PS5 install appears with its step, bytes, time left and a way back to its window', () => {
  let clock = now, transferred = 1_000;
  const operation = () => ({ id: 'op-9', titleId: 'PPSA01234', packageSetId: 21, status: 'staging', currentIndex: 0, createdAt: now - 60_000, updatedAt: clock,
    components: [{ stagingProgress: { phase: 'uploading', transferred, total: 101_000, percent: 1 } }] });
  const activity = createActivityModel({ now: () => clock, titleName: id => titles[id] || null, ps5Installs: { list: () => [operation()] } });
  let [item] = activity.list().items;
  assert.equal(item.kind, 'ps5-install'); assert.match(item.title, /^Atlas of Echoes (is copied to your PS5|wordt naar je PS5 gekopieerd)$/);
  assert.deepEqual(item.step, { key: 'copy', index: 1, count: 5 }); assert.equal(item.packageSetId, 21);
  assert.equal(item.secondsLeft, null, 'no time left is guessed from a single read');
  clock += 10_000; transferred = 51_000;
  [item] = activity.list().items;
  assert.equal(item.percent, 50); assert.equal(item.secondsLeft, 10, '5000 bytes/s and 50000 bytes to go');
  assert.deepEqual(item.actions, ['open']);
  const states = { awaiting_post_scan: ['running', 'consoleCheck'], installing: ['running', 'install'], installed_observed: ['done', null], interrupted: ['interrupted', null], reconciled_absent: ['failed', null], reconciled_observed: ['failed', null] };
  for (const [status, [state, step]] of Object.entries(states)) {
    const [entry] = createActivityModel({ now: () => now, titleName: () => 'Atlas', ps5Installs: { list: () => [{ id: 'x', titleId: 'PPSA01234', status, components: [{}], currentIndex: 0, updatedAt: now }] } }).list().items;
    assert.equal(entry.state, state, status); assert.equal(entry.step?.key ?? null, step, status);
  }
  const navigation = fs.readFileSync(path.join(__dirname, '../../src/renderer/navigation.js'), 'utf8');
  assert.match(navigation, /data-activity-open="\$\{escapeText\(item\.id\)\}"/);
  assert.match(navigation, /window\.openInstallModal\(item\.gameId, item\.kind === 'ps5-install' \? 'pfs' : 'build', item\.packageSetId \?\? undefined, undefined, false, item\.sourceId\)/);
  assert.match(navigation, /cycle\.timer = setInterval\(\(\) => refreshActivity\(cycle\), 3000\)/, 'the open drawer follows running work');
});

test('an install that reached the console check finishes without an open window', () => {
  const registry = fs.readFileSync(path.join(__dirname, '../../src/server/create-registry.js'), 'utf8');
  assert.match(registry, /ps5Installs: ps5NativePackageInstalls/);
  assert.match(registry, /if \(operation\.status !== 'awaiting_post_scan'\)/);
  assert.match(registry, /if \(!ftp\.isConnected\(\)\) return;/, 'disconnects do not consume background attempts');
  assert.match(registry, /attempts\.count >= 40 \|\| Date\.now\(\) - attempts\.at < retryDelayMs/);
  assert.match(registry, /const age = Date\.now\(\) - Number\(operation\.updatedAt \|\| 0\);/);
  assert.match(registry, /return verifyInstalledOperation\(input\.operationId\);/, 'the window and the background run the same scan');
});

// 2026-11-11 live: week-old install records (status completed, blocked, awaiting_post_scan) showed as
// "Busy" in the Action Center. Only installs touched in the last day appear; completed counts as done.
test('old install records stay out of the Action Center and completed is done', () => {
  const day = 24 * 60 * 60 * 1000;
  const list = [
    { id: 'old', titleId: 'PPSA01234', status: 'completed', components: [{}], currentIndex: 0, updatedAt: now - 3 * day },
    { id: 'stuck', titleId: 'PPSA01234', status: 'awaiting_post_scan', components: [{}], currentIndex: 0, updatedAt: now - 2 * day },
    { id: 'fresh', titleId: 'PPSA01234', status: 'completed', components: [{}], currentIndex: 0, updatedAt: now - 1000 },
  ];
  const items = createActivityModel({ now: () => now, titleName: () => 'Atlas', ps5Installs: { list: () => list } }).list().items;
  assert.deepEqual(items.map(item => [item.sourceId, item.state]), [['fresh', 'done']]);
  const registry = fs.readFileSync(path.join(__dirname, '../../src/server/create-registry.js'), 'utf8');
  assert.match(registry, /age > 24 \* 60 \* 60 \* 1000\) continue;/, 'old installs are not rescanned by themselves');
});

test('clearing history keeps queued installs and the older operation holding them visible', () => {
  const old = now - 2 * 24 * 60 * 60 * 1000;
  const operations = [
    { id: 'unresolved', titleId: 'PPSA01234', status: 'interrupted', updatedAt: old },
    { id: 'waiting', titleId: 'PPSA01235', status: 'queued', queueBlockedBy: 'unresolved', updatedAt: old },
    { id: 'failure', titleId: 'PPSA01236', status: 'blocked', updatedAt: now },
  ];
  const model = createActivityModel({ now: () => now, ps5Installs: { list: () => operations } });
  model.clearHistory();
  assert.deepEqual(model.list().items.map(item => [item.sourceId, item.state]), [['waiting', 'queued'], ['unresolved', 'interrupted']]);
});

// 2026-11-11 owner: the Action Center put attention notes first and cut titles off. Running work comes
// first, each card carries the game's art, and the trophy recovery note uses the same card shape.
test('the Action Center shows running work first with game art and no raw operation ids', () => {
  const [item] = createActivityModel({ now: () => now, titleName: () => 'Atlas', titleIcon: id => `/pork-cache/game-metadata/${id}/console-icon.png`,
    ps5Installs: { list: () => [{ id: 'op', titleId: 'PPSA01234', status: 'installing', components: [{}], currentIndex: 0, updatedAt: now }] } }).list().items;
  assert.equal(item.iconUrl, '/pork-cache/game-metadata/PPSA01234/console-icon.png');
  const navigation = fs.readFileSync(path.join(__dirname, '../../src/renderer/navigation.js'), 'utf8');
  assert.ok(navigation.indexOf('chimera-work-section') < navigation.indexOf('chimera-action-section'), 'running work is listed before attention notes');
  assert.match(navigation, /class="chimera-job-icon"/);
  assert.doesNotMatch(navigation, /<code>\$\{escapeText\(item\.operationId\)\}<\/code>/);
  assert.match(navigation, /chimera-action chimera-action-warning"><span class="chimera-action-dot"/);
});

// 2026-11-12 owner: clean up the Action Center and make progress real.
test('games only ready to become a .pkg are one line, old stopped checks are history, checks show bytes read', () => {
  const day = 24 * 60 * 60 * 1000;
  const jobs = [
    { id: 'r1', titleId: 'PPSA01234', status: 'package_ready', createdAt: now - 1000 },
    { id: 'r2', titleId: 'CUSA00001', status: 'package_ready', createdAt: now - 2000 },
    { id: 'old', titleId: 'PPSA01234', status: 'package_blocked', createdAt: now - 3 * day },
    { id: 'check', titleId: 'PPSA01234', status: 'analyzing', analysisProgress: { bytes: 8_000_000_000 }, createdAt: now - 10 },
  ];
  const { items } = createActivityModel({ now: () => now, titleName: id => titles[id] || null, ps5Packages: { list: () => jobs } }).list();
  assert.deepEqual(items.map(item => item.sourceId), ['check', 'ready-packages']);
  assert.match(items[1].title, /^2 games (are ready to become a \.pkg|zijn klaar om een \.pkg te worden)$/);
  assert.equal(items[1].filter, 'convertible');
  assert.equal(items[0].bytesDone, 8_000_000_000); assert.equal(items[0].bytesTotal, null);
});
