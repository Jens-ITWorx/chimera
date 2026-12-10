'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCompanionActionsService } = require('../../src/services/companion-actions-service');

const device = { id: 'dev-1' };
const ip = '10.0.0.5';

function harness({ routes = {}, sources = [{ eligible: true, copyId: 7, sourceKey: 'k' }] } = {}) {
  const calls = []; const events = []; let clock = 1_000_000; let seed = 0;
  const invoke = async (name, input, context) => {
    calls.push({ name, input, context });
    if (name === 'install:route') return routes[input.titleId] || { route: null, state: 'unavailable' };
    if (name === 'ps5-native-packages:folder-sources') return sources;
    if (name === 'ps5-native-packages:folder-convert') return { id: 'job-build' };
    if (name === 'ps5-native-packages:restore-plan') return { planToken: 'server-plan', confirmation: 'INSTALL PS5 DEBUG PACKAGE' };
    if (name === 'ps5-native-packages:restore') return { operationId: 'op-1' };
    throw new Error(`unexpected ${name}`);
  };
  const service = createCompanionActionsService({
    invoke,
    listTitles: async () => ({ total: 3, items: [{ game_id: 'PPSA00001', prospero_name: 'One' }, { game_id: 'PPSA00002', title: 'Two' }, { game_id: 'CUSA00003' }] }),
    packageSetFor: id => (id === 'PPSA00001' ? 'set-1' : null),
    audit: event => events.push(event),
    now: () => clock,
    random: size => { seed += 1; return Buffer.alloc(size, seed); },
  });
  return { service, calls, events, tick: ms => { clock += ms; } };
}

const ready = { 'PPSA00001': { route: 'ps5-package', state: 'ready', proof: 'partial' }, 'PPSA00002': { route: 'build-then-install', state: 'ready', proof: 'partial' } };

test('the TV library lists only ready, partly proven PS5 routes', async () => {
  const { service } = harness({ routes: { ...ready, 'PPSA00002': { route: 'build-then-install', state: 'waiting' } } });
  const page = await service.library(device, ip);
  assert.deepEqual(page.items.map(item => item.titleId), ['PPSA00001']);
  assert.equal(page.next, null);
});

test('a confirmed package plan runs the existing restore with its own reviewed plan, never marking installed', async () => {
  const { service, calls, events } = harness({ routes: ready });
  const plan = await service.plan(device, ip, { titleId: 'ppsa00001' });
  assert.match(plan.confirmCode, /^\d{4}$/);
  const result = await service.confirm(device, ip, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode });
  assert.deepEqual(result, { accepted: true, kind: 'install', jobId: 'op-1', installed: false });
  const restore = calls.find(call => call.name === 'ps5-native-packages:restore');
  assert.equal(restore.input.planToken, 'server-plan');
  assert.equal(restore.context.session.id, 'companion:dev-1');
  assert.equal(restore.context.session.expertMode, false);
  assert.ok(events.some(event => event.event === 'companion-confirm'));
});

test('a build plan converts the eligible folder copy', async () => {
  const { service, calls } = harness({ routes: ready });
  const plan = await service.plan(device, ip, { titleId: 'PPSA00002' });
  const result = await service.confirm(device, ip, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode });
  assert.equal(result.kind, 'build');
  assert.deepEqual(calls.find(call => call.name === 'ps5-native-packages:folder-convert').input, { titleId: 'PPSA00002', copyId: 7, sourceKey: 'k' });
});

test('PS4, unknown and waiting routes are refused before any plan exists', async () => {
  const { service } = harness({ routes: { ...ready, 'CUSA00003': { route: 'ps4-package', state: 'ready' } } });
  await assert.rejects(service.plan(device, ip, { titleId: 'CUSA00003' }), { code: 'COMPANION_TITLE' });
  await assert.rejects(service.plan(device, ip, { titleId: 'PPSA09999' }), { code: 'COMPANION_ROUTE_UNAVAILABLE' });
  await assert.rejects(service.plan(device, ip, { titleId: '../x' }), { code: 'COMPANION_TITLE' });
});

test('a plan is single use, expires, and is bound to its device, address, token and code', async () => {
  const { service, calls, tick } = harness({ routes: ready });
  const run = async (overrides = {}, who = device, from = ip) => {
    const plan = await service.plan(device, ip, { titleId: 'PPSA00001' });
    return { plan, attempt: service.confirm(who, from, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode, ...overrides }) };
  };
  await assert.rejects((await run({ confirmCode: 'xxxx' })).attempt, { code: 'COMPANION_PLAN_INVALID' });
  await assert.rejects((await run({}, device, '10.0.0.9')).attempt, { code: 'COMPANION_PLAN_INVALID' });
  tick(61_000);
  await assert.rejects((await run({ planToken: 'f'.repeat(32) })).attempt, { code: 'COMPANION_PLAN_INVALID' });
  tick(61_000);
  const { plan } = await run();
  tick(1);
  await assert.rejects(service.confirm(device, ip, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode }), { code: 'COMPANION_PLAN_INVALID' }, 'already used');
  tick(61_000);
  const late = await service.plan(device, ip, { titleId: 'PPSA00001' });
  tick(121_000);
  await assert.rejects(service.confirm(device, ip, { planId: late.planId, planToken: late.planToken, confirmCode: late.confirmCode }), { code: 'COMPANION_PLAN_INVALID' }, 'expired');
  assert.equal(calls.filter(call => call.name === 'ps5-native-packages:restore').length, 1, 'only the one valid confirmation ran');
});

test('confirmations are rate limited per device', async () => {
  const { service } = harness({ routes: ready });
  for (let i = 0; i < 3; i += 1) await assert.rejects(service.confirm(device, ip, { planId: 'nope' }), { code: 'COMPANION_PLAN_INVALID' });
  await assert.rejects(service.confirm(device, ip, { planId: 'nope' }), { code: 'COMPANION_RATE_LIMIT' });
});

test('a route that changed after the TV showed it is refused', async () => {
  const routes = { ...ready };
  const { service, calls } = harness({ routes });
  const plan = await service.plan(device, ip, { titleId: 'PPSA00001' });
  routes.PPSA00001 = { route: 'ps5-package', state: 'waiting' };
  await assert.rejects(service.confirm(device, ip, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode }), { code: 'COMPANION_PLAN_INVALID' });
  assert.equal(calls.some(call => call.name.startsWith('ps5-native-packages:restore')), false);
});

test('a TV page is filled from further titles, and a game already on the PS5 in that version is left out', async () => {
  const titles = Array.from({ length: 60 }, (_, index) => ({ game_id: `PPSA${String(index + 1).padStart(5, '0')}` }));
  const routes = {};
  for (const [index, title] of titles.entries()) routes[title.game_id] = index % 3 === 0 ? { route: 'ps5-package', state: 'ready', proof: 'partial', relation: index === 0 ? 'reinstall' : 'upgrade' } : { route: null, state: 'unavailable' };
  const invoke = async (name, input) => (name === 'install:route' ? routes[input.titleId] : null);
  const service = createCompanionActionsService({
    invoke, packageSetFor: () => 'set', audit() {}, now: () => 1, random: size => Buffer.alloc(size, 1),
    listTitles: async ({ offset, limit }) => ({ total: titles.length, items: titles.slice(offset, offset + limit) }),
  });
  const first = await service.library(device, ip, { limit: 5 });
  assert.deepEqual(first.items.map(item => item.titleId), ['PPSA00004', 'PPSA00007', 'PPSA00010', 'PPSA00013', 'PPSA00016']);
  assert.equal(first.next, 16, 'the next page continues after the last title looked at');
  const second = await service.library(device, ip, { offset: first.next, limit: 5 });
  assert.equal(second.items[0].titleId, 'PPSA00019');
});

// ---- Homebrew apps on the TV: install and update only ----
function appHarness({ items, planError = null } = {}) {
  const calls = []; let clock = 1_000_000; let seed = 0;
  const invoke = async (name, input, context) => {
    calls.push({ name, input, context });
    if (name === 'ecosystem:native-bundles:app-status') return { items };
    if (name === 'ecosystem:native-bundles:app-plan') {
      if (planError) throw planError;
      return { planId: 'server-app-plan', componentId: input.componentId, name: 'PS5 RetroArch', action: 'update', releaseTag: 'v4.0.0-beta-4', requiredConfirmation: 'INSTALL' };
    }
    if (name === 'ecosystem:native-bundles:app-start') return { success: true, jobId: 'job-app' };
    throw new Error(`unexpected ${name}`);
  };
  const service = createCompanionActionsService({ invoke, listTitles: async () => ({ total: 0, items: [] }), packageSetFor: () => null, audit() {}, now: () => clock, random: size => { seed += 1; return Buffer.alloc(size, seed); } });
  return { service, calls, tick: ms => { clock += ms; } };
}

test('the TV app list says per app whether Chimera can install or update it, and nothing about removing', async () => {
  const { service } = appHarness({ items: [
    { componentId: 'ps5-retroarch', state: 'update-available', updateRoute: 'chimera', installedRelease: 'v3.0.0', latestRelease: 'v4.0.0-beta-4', canRollBack: true },
    { componentId: 'prosperoeden', state: 'absent', updateRoute: 'chimera', latestRelease: 'v1.005.000' },
    { componentId: 'porpoise', state: 'update-available', updateRoute: 'in-app', installedRelease: 'v4.4', latestRelease: 'v4.5' },
    { componentId: 'psflycast', state: 'current', updateRoute: 'chimera', installedRelease: 'v1.3.5', latestRelease: 'v1.3.5' },
    { componentId: 'ps5x360', state: 'absent', updateRoute: 'chimera', latestRelease: null },
    { componentId: 'swanstationps5', state: 'unrecognized', updateRoute: 'in-app', latestRelease: '1.6.2' },
    { componentId: 'not-a-recipe', state: 'absent', latestRelease: 'v1' },
  ] });
  const { items } = await service.apps(device, ip);
  assert.deepEqual(items.map(item => [item.appId, item.action]), [['ps5-retroarch', 'update'], ['prosperoeden', 'install'], ['porpoise', 'in-app'], ['psflycast', 'current'], ['ps5x360', 'none'], ['swanstationps5', 'none']]);
  assert.deepEqual(items[0], { appId: 'ps5-retroarch', name: 'PS5 RetroArch', systems: 'RetroArch cores', action: 'update', installed: 'v3.0.0', latest: 'v4.0.0-beta-4', icon: false });
  assert.equal(items[1].installed, '', 'every key is always a string for the small parser on the PS5');
  assert.equal(JSON.stringify(items).includes('canRollBack'), false);
});

test('without a PS5 connection no app action is offered', async () => {
  const { service } = appHarness({ items: [{ componentId: 'prosperoeden', state: 'not-connected', latestRelease: 'v1.005.000' }] });
  assert.equal((await service.apps(device, ip)).items[0].action, 'none');
});

test('a confirmed app plan starts the existing native install with its own plan and confirmation', async () => {
  const { service, calls } = appHarness();
  const plan = await service.planApp(device, ip, { appId: 'ps5-retroarch' });
  assert.match(plan.confirmCode, /^\d{4}$/);
  assert.deepEqual(plan.show, { appId: 'ps5-retroarch', name: 'PS5 RetroArch', action: 'update', releaseTag: 'v4.0.0-beta-4' });
  const result = await service.confirm(device, ip, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode });
  assert.deepEqual(result, { accepted: true, kind: 'app', jobId: 'job-app', installed: false });
  const start = calls.find(call => call.name === 'ecosystem:native-bundles:app-start');
  assert.deepEqual(start.input, { planId: 'server-app-plan', confirmation: 'INSTALL' });
  assert.equal(start.context.session.id, 'companion:dev-1');
  assert.equal(calls.some(call => /undo|rollback|remove|delete/i.test(call.name)), false);
});

test('an app plan is refused for an unknown id, keeps the server refusal, and is single use and device bound', async () => {
  const { service, calls } = appHarness();
  await assert.rejects(service.planApp(device, ip, { appId: '../x' }), { code: 'COMPANION_APP' });
  await assert.rejects(service.planApp(device, ip, { appId: 'ps5sx2' }), { code: 'COMPANION_APP' }, 'not installable by Chimera');
  assert.equal(calls.length, 0, 'nothing reached the registry');
  const refusing = appHarness({ planError: Object.assign(new Error('updates itself'), { code: 'NATIVE_UPDATES_ITSELF' }) });
  await assert.rejects(refusing.service.planApp(device, ip, { appId: 'porpoise' }), { code: 'NATIVE_UPDATES_ITSELF', statusCode: 409 });
  const plan = await service.planApp(device, ip, { appId: 'ps5-retroarch' });
  await assert.rejects(service.confirm({ id: 'dev-2' }, ip, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode }), { code: 'COMPANION_PLAN_INVALID' });
  await assert.rejects(service.confirm(device, ip, { planId: plan.planId, planToken: plan.planToken, confirmCode: plan.confirmCode }), { code: 'COMPANION_PLAN_INVALID' }, 'used up by the refused attempt');
  assert.equal(calls.some(call => call.name === 'ecosystem:native-bundles:app-start'), false);
});

test('TV confirms a scanned server package and follows it from preparation to the install queue', async () => {
  const calls = [], operations = [];
  const title = { id: 84, game_id: 'PPSA00001', title: 'Example' };
  const file = { copyId: 73, path: '/fixture/example.pkg', version: '01.000.000' };
  let finish;
  const service = createCompanionActionsService({
    listTitles: async () => ({ items: [title], total: 1 }), titleKey: () => 84, titleName: () => 'Example',
    packageSetFor: () => null, scannedPackageFor: () => file, installOperations: () => operations,
    importScannedPackage: async candidate => { assert.deepEqual(candidate, file); await new Promise(resolve => { finish = resolve; }); return { registration: { packageSetId: 92 } }; },
    invoke: async (name, input) => {
      calls.push({ name, input });
      if (name === 'install:route') return { route: 'ps5-package', state: 'ready', requiresPackageCheck: true };
      if (name === 'ps5-native-packages:restore-plan') { assert.equal(input.deferIfBusy, true); return { planToken: 'bound', confirmation: 'approved' }; }
      if (name === 'ps5-native-packages:restore') {
        assert.equal(input.titleId, 84); assert.equal(input.packageSetId, 92);
        operations.push({ id: 'install-1', titleId: title.game_id, status: 'queued', createdAt: Date.now(), components: [] });
        return { operationId: 'install-1' };
      }
      return {};
    }
  });
  assert.equal((await service.library(device, ip)).items[0].plan, true);
  const plan = await service.plan(device, ip, { titleId: title.game_id });
  const result = await service.confirm(device, ip, plan);
  assert.equal(result.installed, false);
  await new Promise(setImmediate);
  assert.equal((await service.activity(device, ip)).items[0].id, result.jobId);
  finish(); await new Promise(setImmediate);
  const queued = (await service.activity(device, ip)).items[0];
  assert.equal(queued.id, result.jobId); assert.equal(queued.kind, 'waiting');
  Object.assign(operations[0], { status: 'staging', currentIndex: 0, components: [{ stagingProgress: { percent: 37 } }] });
  assert.equal((await service.activity(device, ip)).items[0].percent, 37);
});

test('a slow registered TV package plan acknowledges the pending task before the install is ready', async () => {
  const operations = []; let releasePlan; let restores = 0;
  const service = createCompanionActionsService({
    listTitles: async () => ({ items: [], total: 0 }), packageSetFor: () => 73, installOperations: () => operations,
    invoke: async (name, input) => {
      if (name === 'install:route') return ready.PPSA00001;
      if (name === 'ps5-native-packages:restore-plan') {
        assert.equal(input.deferIfBusy, true);
        await new Promise(resolve => { releasePlan = resolve; });
        return { planToken: 'ready', confirmation: 'approved' };
      }
      if (name === 'ps5-native-packages:restore') {
        restores++;
        operations.push({ id: 'actual-operation', titleId: 'PPSA00001', status: 'queued', createdAt: Date.now() });
        return { operationId: 'actual-operation' };
      }
      return {};
    }
  });
  const plan = await service.plan(device, ip, { titleId: 'PPSA00001' });
  const accepted = await service.confirm(device, ip, plan);
  assert.equal(restores, 0); assert.match(accepted.jobId, /^tv-/);
  releasePlan(); await new Promise(setImmediate);
  assert.equal(restores, 1);
  const work = await service.activity(device, ip);
  assert.equal(work.items[0].id, accepted.jobId); assert.equal(work.items[0].kind, 'waiting');
});
