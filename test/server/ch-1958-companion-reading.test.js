'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createCompanionActionsService } = require('../../src/services/companion-actions-service');

const device = { id: 'dev-1' };
const ip = '10.0.0.5';
const NOW = new Date(2026, 10, 11, 21, 30).getTime();

function service(answers, extra = {}) {
  const calls = [];
  const actions = createCompanionActionsService({
    invoke: async (name, input) => { calls.push([name, input]); const answer = answers[name]; if (answer instanceof Error) throw answer; if (answer === undefined) throw new Error(`unexpected ${name}`); return answer; },
    listTitles: async () => ({ total: 0, items: [] }), packageSetFor: () => null, now: () => NOW, ...extra,
  });
  return { actions, calls };
}

const trophy = (earned, grade = 'bronze') => ({ earned, grade });

test('trophies are counted per game from the imported history, twenty to a page', async () => {
  const titles = [
    { name: 'Astro Bot', trophies: [trophy(true, 'platinum'), trophy(true), trophy(true)] },
    { name: 'Returnal', trophies: [trophy(false, 'platinum'), trophy(true), trophy(false)] },
    { titleId: 'PPSA00003', trophies: [] },
    ...Array.from({ length: 20 }, (_, index) => ({ name: `Game ${index}`, trophies: [trophy(false)] })),
  ];
  const { actions, calls } = service({ 'trophy:history-import:library': { titles } });
  const first = await actions.trophies(device, ip, {});
  assert.deepEqual(first.items.slice(0, 3), [
    { game: 'Astro Bot', earned: 3, total: 3, platinum: true },
    { game: 'Returnal', earned: 1, total: 3, platinum: false },
    { game: 'PPSA00003', earned: 0, total: 0, platinum: false },
  ]);
  assert.equal(first.items.length, 20);
  assert.equal(first.next, 20);
  const second = await actions.trophies(device, ip, { offset: '20' });
  assert.equal(second.items.length, 3);
  assert.equal(second.next, null);
  assert.deepEqual(calls.map(call => call[0]), ['trophy:history-import:library', 'trophy:ps5-catalog:kept', 'trophy:history-import:library', 'trophy:ps5-catalog:kept']);
  assert.deepEqual((await service({ 'trophy:history-import:library': { available: false } }).actions.trophies(device, ip)).items, []);
});

test('save copies show the newest copy per game with a plain date, and never claim a check', async () => {
  const at = (day, hour, minute) => new Date(2026, 10, day, hour, minute).getTime();
  const { actions, calls } = service({ 'ecosystem:saves:list': [
    { titleId: 'PPSA00001', createdAt: at(11, 7, 10) }, { titleId: 'PPSA00001', createdAt: at(9, 7, 10) },
    { titleId: 'CUSA00002', createdAt: at(10, 23, 59) }, { titleId: 'PPSA00003', createdAt: at(7, 12, 0) },
    { titleId: '../../x', createdAt: at(11, 8, 0) }, { titleId: 'PPSA00004', createdAt: new Date(2026, 5, 1).getTime() },
  ] }, { titleName: id => (id === 'PPSA00001' ? 'Astro Bot' : '') });
  const answer = await actions.saves(device, ip);
  assert.equal(answer.games, 4);
  assert.equal(answer.lastCopy, 'Today, 07:10');
  assert.deepEqual(answer.items, [
    { save: 'Astro Bot', when: 'Today, 07:10', state: 'kept', titleId: 'PPSA00001' },
    { save: 'CUSA00002', when: 'Yesterday, 23:59', state: 'kept', titleId: 'CUSA00002' },
    { save: 'PPSA00003', when: '4 days ago', state: 'kept', titleId: 'PPSA00003' },
    { save: 'PPSA00004', when: '2026-06-01', state: 'kept', titleId: 'PPSA00004' },
  ]);
  assert.deepEqual(calls.map(call => call[0]), ['ecosystem:saves:list'], 'only the list of kept copies; nothing is copied or read from the PS5');
  const empty = await service({ 'ecosystem:saves:list': [] }).actions.saves(device, ip);
  assert.deepEqual(empty, { games: 0, lastCopy: '', items: [] });
});

const ready = [{ feature: 'saves', state: 'ready' }, { feature: 'install', state: 'ready' }];
const drive = (label, capacityBytes, freeBytes, availabilityState = 'available') => ({
  label, capacityBytes, freeBytes, availabilityState, connected: availabilityState === 'available',
});

test('the PS5 page gives one answer and only says what Chimera can see', async () => {
  const { actions, calls } = service({
    'console:readiness': ready, 'compatibility:get': { firmware: '9.60' },
    'storage:drives:overview': { drives: [drive('Internal', 825e9, 313e9), drive('M.2 drive', 2e12, 1.32e12), drive('USB drive', 1e12, null, 'unknown'), drive('Previous USB', null, null, 'unavailable')] },
  });
  const answer = await actions.consoleInfo(device, ip);
  assert.deepEqual(answer, { state: 'ready', firmware: '9.60', jailbreak: 'Active', helpers: 'All running', missing: '', checked: 'Today, 21:30',
    drives: [
      { drive: 'Internal', space: '512 GB of 825 GB', percent: 62, connected: true, games: 0 },
      { drive: 'M.2 drive', space: '680 GB of 2.0 TB', percent: 34, connected: true, games: 0 },
      { drive: 'USB drive', space: 'Unknown', percent: 0, connected: false, games: 0 },
      { drive: 'Previous USB (off)', space: 'Unknown', percent: 0, connected: false, games: 0 },
    ] });
  assert.deepEqual(calls.map(call => call[0]).sort(), ['compatibility:get', 'console:readiness', 'storage:drives:overview']);
  const empty = await service({
    'storage:drives:overview': { drives: [] },
    'storage:topology': { items: [{ ...drive('Other console', 1e12, 2e11), scope: 'console' }] },
  }).actions.consoleInfo(device, ip);
  assert.deepEqual(empty.drives, []);
});

test('a missing helper is "partly ready" with its name, and an unreachable PS5 is "not connected"', async () => {
  const partly = await service({
    'console:readiness': [{ state: 'ready' }, { state: 'helper_missing', missing: [{ name: 'Local Save Manager' }] }, { state: 'helper_missing', missing: [{ name: 'Local Save Manager' }, { name: 'ps5upload' }, { name: 'klog' }] }],
    'compatibility:get': { firmware: 'unknown' }, 'storage:drives:overview': { drives: [] },
  }).actions.consoleInfo(device, ip);
  assert.equal(partly.state, 'partly');
  assert.equal(partly.missing, 'Not running: Local Save Manager, ps5upload and 1 more');
  assert.equal(partly.firmware, '', 'an unknown firmware is left empty, never guessed');
  assert.deepEqual([partly.helpers, partly.jailbreak], ['3 not running', 'Active']);
  const offline = await service({
    'console:readiness': [{ state: 'offline' }, { state: 'not_configured' }],
    'compatibility:get': new Error('no profile'), 'storage:drives:overview': new Error('no inventory'),
  }).actions.consoleInfo(device, ip);
  assert.deepEqual([offline.state, offline.jailbreak, offline.firmware, offline.drives], ['offline', '', '', []]);
  assert.equal(offline.helpers, '', 'nothing is said about helpers on a PS5 Chimera cannot reach');
  const onlyMissing = await service({ 'console:readiness': [{ state: 'helper_missing', missing: [{ name: 'ps5upload' }] }], 'compatibility:get': {}, 'storage:drives:overview': {} }).actions.consoleInfo(device, ip);
  assert.deepEqual([onlyMissing.state, onlyMissing.jailbreak], ['partly', ''], 'no helper answered, so the jailbreak is not called active');
});

test('the reading routes are GET only and sit behind the same checks', () => {
  const pairing = fs.readFileSync('src/services/companion-pairing-service.js', 'utf8');
  const routes = pairing.match(/const ACTION_ROUTES = \{([^}]+)\}/)[1];
  for (const route of ["'GET /trophies': 'trophies'", "'GET /trophy-game': 'trophyGame'", "'GET /trophy-icon': 'trophyIcon'", "'GET /saves': 'saves'", "'GET /console': 'consoleInfo'"]) assert.ok(routes.includes(route), route);
  assert.doesNotMatch(routes, /POST \/(trophies|trophy-game|trophy-icon|saves|console)/);
  const actions = fs.readFileSync('src/services/companion-actions-service.js', 'utf8');
  assert.doesNotMatch(actions, /saves:(delete|download|restore)|trophy:[a-z-]*:(apply|create|revoke)|trophy:imported-catalog:import/);
  // A save copy from the TV (owner decision 2026-11-15) never lets Chimera clear older copies.
  const copies = [...actions.matchAll(/'ecosystem:saves:snapshot', (\{[^}]*\})/g)].map(match => match[1]);
  assert.equal(copies.length, 1);
  assert.match(copies[0], /enforceRetention: false/);
  // The app's session is a normal user: every command the TV service names must be open to one.
  const { inferredPermission } = require('../../src/core/command-registry');
  const named = [...actions.matchAll(/invoke\('([a-z0-9:-]+)'/g)].map(match => match[1]);
  assert.ok(named.length >= 12, 'the commands are found');
  for (const name of named) assert.equal(inferredPermission(name), 'authenticated', `${name} must not need expert mode`);
});

test('ready texts follow the language the app names, and English stays the default', async () => {
  const at = (day, hour, minute) => new Date(2026, 10, day, hour, minute).getTime();
  const copies = { 'ecosystem:saves:list': [{ titleId: 'PPSA00001', createdAt: at(11, 7, 10) }, { titleId: 'PPSA00002', createdAt: at(10, 7, 10) }, { titleId: 'PPSA00003', createdAt: at(7, 7, 10) }] };
  assert.deepEqual((await service(copies).actions.saves(device, ip, { lang: 'nl' })).items.map(item => item.when), ['Vandaag, 07:10', 'Gisteren, 07:10', '4 dagen geleden']);
  assert.equal((await service(copies).actions.saves(device, ip, { lang: 'fr' })).lastCopy, 'Today, 07:10');
  const info = await service({ 'console:readiness': [{ state: 'ready' }, { state: 'helper_missing', missing: [{ name: 'ps5upload' }, { name: 'klog' }, { name: 'ftp' }] }], 'compatibility:get': {}, 'storage:drives:overview': { drives: [drive('Internal', 825e9, 313e9)] } }).actions.consoleInfo(device, ip, { lang: 'nl' });
  assert.deepEqual([info.jailbreak, info.helpers, info.missing, info.checked, info.drives[0].space], ['Actief', '3 niet actief', 'Niet actief: ps5upload, klog en nog 1', 'Vandaag, 21:30', '512 GB van 825 GB']);
  const calm = await service({ 'console:readiness': ready, 'compatibility:get': {}, 'storage:drives:overview': {} }).actions.consoleInfo(device, ip, { lang: 'nl' });
  assert.equal(calm.helpers, 'Alle actief');
  const steps = await service({ 'payload:catalog': { files: [] }, 'autoloader:read': '!2500\n@sync\n???\n' }).actions.payloads(device, ip, { lang: 'nl' });
  assert.deepEqual(steps.autoload.steps.map(item => item.step), ['Wacht 2,5 s', 'Wacht tot de PS5 klaar is', 'Een regel die Chimera niet kent']);
});

test('the language comes from the Accept-Language header of the paired app only', () => {
  const pairing = fs.readFileSync('src/services/companion-pairing-service.js', 'utf8');
  assert.match(pairing, /const lang = \/\^nl\\b\/i\.test\(String\(headers\['accept-language'\] \|\| ''\)\) \? 'nl' : 'en';/);
  assert.match(fs.readFileSync('src/server/app-server.js', 'utf8'), /'accept-language': req\.headers\['accept-language'\] \|\| ''/);
});

test('Activity lists running work first, then what failed and what finished in the last day', async () => {
  const ago = minutes => NOW - minutes * 60_000;
  const transferJobs = () => [
    { label: 'Old backup', status: 'done', completedAt: ago(60 * 30), progress: { percent: 100 } },
    { label: 'Stray', status: 'done', completedAt: ago(108), progress: { percent: 100 }, notice: 'Waiting for scan' },
    { label: 'Astro Bot', status: 'active', progress: { percent: 56.6 } },
    { id: 'job-7', label: "Demon's Souls", status: 'error', retryable: true, completedAt: ago(20), error: 'Not enough room\n on the server.', progress: { percent: 40 } },
    { label: 'Returnal', status: 'retrying', waitingForConsole: true, progress: { percent: 10 } },
    { label: 'Queued one', status: 'queued', progress: {} },
    { label: 'Cancelled', status: 'cancelled', completedAt: ago(5), progress: {} },
    null,
  ];
  const { actions, calls } = service({}, { transferJobs });
  const answer = await actions.activity(device, ip, {});
  assert.deepEqual([answer.running, answer.failed], [3, 1]);
  assert.deepEqual(answer.items, [
    { work: 'Astro Bot', kind: 'running', id: '', again: false, percent: 57, when: '', note: '' },
    { work: 'Returnal', kind: 'waiting', id: '', again: false, percent: 10, when: '', note: 'Waiting for the PS5 to come back' },
    { work: 'Queued one', kind: 'waiting', id: '', again: false, percent: 0, when: '', note: 'Waiting for its turn' },
    { work: "Demon's Souls", kind: 'failed', id: 'job-7', again: true, percent: 40, when: 'Today, 21:10', note: 'Not enough room on the server.' },
    { work: 'Stray', kind: 'done', id: '', again: false, percent: 100, when: 'Today, 19:42', note: 'Waiting for scan' },
  ]);
  assert.equal(calls.length, 0, 'read from the work queue itself; no command is run');
  const dutch = await actions.activity(device, ip, { lang: 'nl' });
  assert.deepEqual(dutch.items.slice(1, 4).map(item => [item.note, item.when]), [['Wacht tot de PS5 terug aan staat', ''], ['Wacht op zijn beurt', ''], ['Not enough room on the server.', 'Vandaag, 21:10']]);
  assert.match(fs.readFileSync('src/services/companion-pairing-service.js', 'utf8'), /'GET \/activity': 'activity'/);
});

test('a listed game carries its trophy count and newest save copy when Chimera has them', async () => {
  const at = (day, hour, minute) => new Date(2026, 10, day, hour, minute).getTime();
  const answers = {
    'install:route': { route: 'ps5-package', state: 'ready', proof: 'partial' },
    'trophy:history-import:library': { titles: [{ titleId: 'PPSA00001', trophies: [{ earned: true }, { earned: false }, { earned: true }] }, { titleId: 'PPSA00009', trophies: [{ earned: true }] }] },
    'ecosystem:saves:list': [{ titleId: 'PPSA00001', createdAt: at(9, 7, 10) }, { titleId: 'PPSA00001', createdAt: at(11, 7, 10) }],
  };
  const listTitles = async () => ({ total: 2, items: [{ game_id: 'PPSA00001', name: 'One' }, { game_id: 'PPSA00002', name: 'Two' }] });
  const page = await service(answers, { listTitles, packageSetFor: () => 'set' }).actions.library(device, ip, {});
  assert.deepEqual(page.items.map(item => [item.titleId, item.trophies, item.saveCopy]), [['PPSA00001', '2 of 3', 'Today, 07:10'], ['PPSA00002', '', '']]);
  const dutch = await service(answers, { listTitles, packageSetFor: () => 'set' }).actions.library(device, ip, { lang: 'nl' });
  assert.deepEqual([dutch.items[0].trophies, dutch.items[0].saveCopy], ['2 van 3', 'Vandaag, 07:10']);
  const bare = await service({ 'install:route': answers['install:route'], 'trophy:history-import:library': new Error('none'), 'ecosystem:saves:list': new Error('none') }, { listTitles, packageSetFor: () => 'set' }).actions.library(device, ip, {});
  assert.deepEqual(bare.items.map(item => [item.trophies, item.saveCopy]), [['', ''], ['', '']], 'the list still comes without these facts');
});

test('the Activity answer says whether a Claude session may watch or control this PS5', async () => {
  const device = { id: 'tv-1' }; const ip = '127.0.0.1';
  for (const [mode, expected] of [['control', 'control'], ['view', 'view'], ['off', 'off'], ['nonsense', 'off']]) {
    const { actions } = service({}, { transferJobs: () => [], claudeMode: () => mode });
    assert.equal((await actions.activity(device, ip, {})).claude, expected, mode);
  }
  const { actions } = service({}, { transferJobs: () => [] });
  assert.equal((await actions.activity(device, ip, {})).claude, 'off', 'without the setting it is off');
});

test('the TV can turn Claude control off, never on', async () => {
  const device = { id: 'tv-1' }; const ip = '127.0.0.1';
  let mode = 'control';
  const { actions, calls } = service({ 'ps5-control:set-mode': { mode: 'off' } }, { transferJobs: () => [], claudeMode: () => mode, random: size => Buffer.alloc(size, 7) });
  const plan = await actions.planAction(device, ip, { action: 'claude-off' });
  assert.equal(plan.show.action, 'claude-off');
  assert.match(plan.show.headline, /Claude control off/);
  mode = 'off';
  await assert.rejects(() => actions.planAction(device, ip, { action: 'claude-off' }), error => error.code === 'COMPANION_ACTION');
  await assert.rejects(() => actions.planAction(device, ip, { action: 'claude-on' }), error => error.code === 'COMPANION_ACTION');
  assert.equal(calls.some(([name]) => name === 'ps5-control:set-mode'), false, 'planning changes nothing');
});
