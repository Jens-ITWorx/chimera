'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCompanionActionsService } = require('../../src/services/companion-actions-service');

// Nothing here reaches a PS5: the notification is a recorded call.
const device = { id: 'dev1', name: 'PS5' };
const ip = '192.0.2.10';
const START = Date.UTC(2026, 10, 14, 20, 0);

function tv({ jobs = [], notify = 'record', running = true } = {}) {
  const told = [];
  const audits = [];
  const clock = { at: START };
  let bytes = 0;
  const invoke = async name => {
    if (name === 'cheats:stats') return { files: 3, games: 1 };
    if (name === 'cheats:ftp-install') return { success: true, count: 3 };
    if (name === 'ps5-console-package:preview') return { titleId: 'PPSA00001', name: 'Astro Bot', running, parts: [{ type: 'base' }] };
    if (name === 'ps5-console-package:start') return { id: 'c1' };
    if (name === 'transfer:retry') return { success: true };
    return { success: true };
  };
  const send = notify === 'record' ? async input => { told.push(input); } : notify === 'fail' ? async () => { throw new Error('no answer on the notify port'); } : null;
  const actions = createCompanionActionsService({ invoke, listTitles: () => [], packageSetFor: () => null, transferJobs: () => jobs, audit: event => audits.push(event),
    now: () => clock.at, random: size => Buffer.alloc(size, ++bytes), titleName: () => 'Astro Bot', notify: send });
  const confirm = (plan, lang) => actions.confirm(device, ip, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode, lang });
  return { actions, told, audits, clock, confirm };
}

test('work the TV started is told on the PS5 once when it is done, and older work is not', async () => {
  const jobs = [{ id: 'old', label: 'Something from before', status: 'done', addedAt: START - 60_000, completedAt: START - 1000 }];
  const { actions, told, confirm } = tv({ jobs });
  const plan = await actions.planAction(device, ip, { action: 'cheats', lang: 'en' });
  const answer = await confirm(plan, 'en');
  assert.equal(answer.kind, 'started');
  assert.equal(answer.titleId, undefined, 'the watch keeps its own notes; the TV gets the same answer as before');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await actions.checkFinished(), 1);
  assert.deepEqual(told, [{ message: 'Done: Put the cheat files on this PS5', subMessage: 'Started from the TV, in Chimera' }]);
  assert.equal(await actions.checkFinished(), 0, 'told once');
});

test('overlapping work started elsewhere is not attributed to the TV', async () => {
  const jobs = [];
  const { actions, told, clock, confirm } = tv({ jobs });
  const plan = await actions.planAction(device, ip, { action: 'cheats', lang: 'nl' });
  await confirm(plan, 'nl');
  // Unrelated work with overlapping timestamps must not inherit the TV source.
  jobs.push({ id: 'mine', label: 'Upload', labelNl: 'Uploaden', status: 'error', error: 'The PS5 went away', addedAt: START + 5000, completedAt: START + 9000 });
  jobs.push({ id: 'theirs', label: 'Other', status: 'done', addedAt: START + 10 * 60_000, completedAt: START + 11 * 60_000, gameId: 'PPSA00009' });
  clock.at = START + 12 * 60_000;
  await new Promise(resolve => setImmediate(resolve));
  await actions.checkFinished();
  assert.deepEqual(told.map(item => item.message), ['Klaar: Zet de cheatbestanden op deze PS5']);
});

test('a .pkg made from the TV is told when its work for that game ends, also after an hour', async () => {
  const jobs = [];
  const { actions, told, clock, confirm } = tv({ jobs });
  const plan = await actions.planAction(device, ip, { action: 'package', titleId: 'PPSA00001', lang: 'en' });
  await confirm(plan, 'en');
  jobs.push({ id: 'pkg-c1', type: 'console-package', gameId: 'PPSA00001', label: 'Make a .pkg of Astro Bot', status: 'active', addedAt: START + 1000 });
  clock.at = START + 30 * 60_000;
  assert.equal(await actions.checkFinished(), 0, 'nothing while it runs');
  jobs.push({ id: 'later', gameId: 'PPSA00001', label: 'Upload Astro Bot', status: 'done', addedAt: START + 50 * 60_000, completedAt: START + 60 * 60_000 });
  Object.assign(jobs[0], { status: 'done', completedAt: START + 59 * 60_000 });
  clock.at = START + 61 * 60_000;
  assert.equal(await actions.checkFinished(), 1);
  assert.deepEqual(told.map(item => item.message), ['Done: Make a .pkg of Astro Bot']);
  clock.at = START + 7 * 60 * 60_000;
  jobs.push({ id: 'much-later', gameId: 'PPSA00001', label: 'x', status: 'done', addedAt: clock.at - 1000, completedAt: clock.at });
  assert.equal(await actions.checkFinished(), 0, 'the watch ends after six hours');
});

test('without notifications nothing is watched, and a notification that fails is written down, not thrown', async () => {
  const quiet = tv({ notify: null });
  await quiet.confirm(await quiet.actions.planAction(device, ip, { action: 'cheats', lang: 'en' }), 'en');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await quiet.actions.checkFinished(), 0);

  const broken = tv({ notify: 'fail' });
  await broken.confirm(await broken.actions.planAction(device, ip, { action: 'cheats', lang: 'en' }), 'en');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await broken.actions.checkFinished(), 0);
  assert.ok(broken.audits.some(event => event.event === 'companion-work-tell-failed' && /notify port/.test(event.reason)));
  assert.equal(await broken.actions.checkFinished(), 0, 'not tried again and again');
});

test('Chimera checks every fifteen seconds, through PS Notify, unless that is turned off', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../src/server/create-registry.js'), 'utf8');
  assert.match(source, /notify: input => \(settings\.get\('psnotify\.enabled', true\) === false \? Promise\.resolve\(\) : sendNotification\(input\)\)/);
  assert.match(source, /companionActions\.checkFinished\(\)[\s\S]{0,160}15_000\);\s*companionWorkWatch\.unref\?\.\(\);/);
});

test('a save copy from the TV keeps every older copy, shows under Activity and is told when done', async () => {
  const calls = [];
  const told = [];
  let bytes = 0;
  let finish;
  const invoke = async (name, input) => { calls.push([name, input]); if (name === 'ecosystem:saves:snapshot') return new Promise(resolve => { finish = resolve; }); return {}; };
  const actions = createCompanionActionsService({ invoke, listTitles: () => [], packageSetFor: () => null, transferJobs: () => [], now: () => START, random: size => Buffer.alloc(size, ++bytes),
    titleName: () => 'Astro Bot', notify: async input => { told.push(input); } });
  await assert.rejects(actions.planAction(device, ip, { action: 'saves', target: '../etc' }), { code: 'COMPANION_TITLE' });
  const plan = await actions.planAction(device, ip, { action: 'saves', target: 'ppsa00001', lang: 'en' });
  assert.equal(plan.show.headline, 'Copy the saves of Astro Bot');
  assert.match(plan.show.detail, /All older copies are kept/);
  const answer = await actions.confirm(device, ip, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode, lang: 'en' });
  assert.equal(answer.kind, 'started');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), ['ecosystem:saves:snapshot', { titleId: 'PPSA00001', enforceRetention: false, purpose: 'tv' }]);
  const running = await actions.activity(device, ip, { lang: 'nl' });
  assert.equal(running.items[0].work, 'Kopieer de saves van Astro Bot');
  assert.equal(running.items[0].kind, 'running');
  finish({ id: 's1' });
  await new Promise(resolve => setImmediate(resolve));
  await actions.checkFinished();
  assert.deepEqual(told.map(item => item.message), ['Done: Copy the saves of Astro Bot']);
});

test('TV Activity surfaces recent failures and pages beyond twenty records', async () => {
  const jobs = Array.from({ length: 20 }, (_, i) => ({ id: 'ongoing-' + i, status: 'active', label: 'work-' + i }));
  jobs.push({ id: 'failed-1', status: 'error', completedAt: START - 10, label: 'failed', error: 'Offline' });
  const { actions } = tv({ jobs });
  const first = await actions.activity(device, ip);
  assert.equal(first.failed, 1);
  assert.equal(first.items.some(item => item.id === 'failed-1'), true);
  assert.equal(first.next, 20);
  assert.equal(first.items.length, 20);
  const last = await actions.activity(device, ip, { offset: first.next });
  assert.equal(last.items.length, 1);
  assert.equal(last.next, null);
  assert.equal(last.items[0].id, 'ongoing-19');
});

test('TV saves can reach the last copy beyond the first page', async () => {
  const copies = Array.from({ length: 21 }, (_, i) => ({ titleId: 'PPSA' + String(10000 + i), createdAt: START - i }));
  const actions = createCompanionActionsService({
    invoke: async (name) => name === 'ecosystem:saves:list' ? copies : {},
    listTitles: () => [], packageSetFor: () => null, now: () => START,
  });
  const first = await actions.saves(device, ip);
  assert.equal(first.games, 21);
  assert.equal(first.items.length, 20);
  assert.equal(first.next, 20);
  const last = await actions.saves(device, ip, { offset: first.next });
  assert.deepEqual(last.items.map(item => item.titleId), ['PPSA10020']);
  assert.equal(last.next, null);
});
