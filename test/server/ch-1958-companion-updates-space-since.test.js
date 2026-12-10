'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCompanionActionsService } = require('../../src/services/companion-actions-service');
const { planInstallRoute } = require('../../src/services/install-route-planner');

const device = { id: 'dev-1' };
const ip = '10.0.0.5';
const GB = 1e9;

// Nothing here reaches a PS5: the routes, the drives and the work queue are plain values.
function harness({ routes, titles, drives = [], jobs = [], clock = Date.UTC(2026, 10, 13, 12, 0, 0) } = {}) {
  const state = { clock };
  const invoke = async (name, input) => {
    if (name === 'install:route') return routes[input.titleId] || { route: null, state: 'unavailable' };
    if (name === 'storage:topology') { if (drives === null) throw new Error('no inventory'); return { items: drives }; }
    return null;
  };
  const service = createCompanionActionsService({
    invoke, packageSetFor: () => 'set', audit() {}, now: () => state.clock, random: size => Buffer.alloc(size, 1),
    listTitles: async ({ offset, limit }) => ({ total: titles.length, items: titles.slice(offset, offset + limit) }),
    transferJobs: () => jobs,
  });
  return { service, state };
}

const route = extra => ({ route: 'ps5-package', state: 'ready', proof: 'partial', ...extra });

test('the route names the package version, so an update can be shown as one', () => {
  const planned = planInstallRoute({ titleId: 'PPSA00001', hasPs5Package: true, packageVersion: '01.05', installedVersions: ['01.02'] }, { online: ['ftp', 'ps5upload'] });
  assert.equal(planned.relation, 'upgrade');
  assert.equal(planned.packageVersion, '01.05');
  assert.equal(planned.installedVersion, '01.02');
});

test('a newer package for an installed game is listed as an update with both versions; an older one is not offered', async () => {
  const { service } = harness({
    titles: [{ game_id: 'PPSA00001', name: 'New' }, { game_id: 'PPSA00002', name: 'Newer' }, { game_id: 'PPSA00003', name: 'Older' }, { game_id: 'PPSA00004', name: 'Same' }, { game_id: 'PPSA00005', name: 'Unknown' }],
    routes: {
      PPSA00001: route({ relation: 'not-installed', packageVersion: '01.00' }),
      PPSA00002: route({ relation: 'upgrade', installedVersion: '01.02', packageVersion: '01.05' }),
      PPSA00003: route({ relation: 'downgrade', installedVersion: '02.00', packageVersion: '01.05' }),
      PPSA00004: route({ relation: 'reinstall', installedVersion: '01.05', packageVersion: '01.05' }),
      PPSA00005: route({ relation: 'installed-unknown-version', installedVersion: '01.00' }),
    },
  });
  const page = await service.library(device, ip);
  assert.deepEqual(page.items.map(item => [item.titleId, item.state, item.installed, item.version]), [
    ['PPSA00001', 'new', '', '01.00'],
    ['PPSA00002', 'update', '01.02', '01.05'],
    ['PPSA00005', 'installed', '01.00', ''],
  ]);
  await assert.rejects(service.plan(device, ip, { titleId: 'PPSA00003' }), { code: 'COMPANION_ROUTE_UNAVAILABLE' });
  const plan = await service.plan(device, ip, { titleId: 'PPSA00002' });
  assert.deepEqual([plan.show.state, plan.show.installed, plan.show.version], ['update', '01.02', '01.05']);
});

test('the list says how much is free on the PS5 and marks a game that does not fit', async () => {
  const { service } = harness({
    titles: [{ game_id: 'PPSA00001', backup_size: 48 * GB }, { game_id: 'PPSA00002', backup_size: 300 * GB }, { game_id: 'PPSA00003' }],
    routes: { PPSA00001: route(), PPSA00002: route(), PPSA00003: route() },
    drives: [
      { scope: 'console', label: 'Console storage', capacityBytes: 825 * GB, freeBytes: 212 * GB },
      { scope: 'console', label: 'M.2', lastKnownCapacity: { capacityBytes: 1000 * GB, freeBytes: 90 * GB } },
      { scope: 'server', label: 'Server', capacityBytes: 9000 * GB, freeBytes: 5000 * GB },
    ],
  });
  const page = await service.library(device, ip, { lang: 'nl' });
  assert.equal(page.free, '212 GB');
  assert.deepEqual(page.items.map(item => item.tight), [false, true, false], 'unknown size is never called too big');
});

test('without a usable reading of the PS5 drives nothing is said about space', async () => {
  for (const drives of [null, [], [{ scope: 'console', capacityBytes: 100 * GB, freeBytes: 200 * GB }], [{ scope: 'console', capacityBytes: 0 }]]) {
    const { service } = harness({ titles: [{ game_id: 'PPSA00001', backup_size: 900 * GB }], routes: { PPSA00001: route() }, drives });
    const page = await service.library(device, ip);
    assert.equal(page.free, '');
    assert.equal(page.items[0].tight, false);
  }
});

test('since the last visit: what finished or failed after the mark the TV kept, newest first', async () => {
  const at = Date.UTC(2026, 10, 13, 12, 0, 0);
  const hour = 3_600_000;
  const jobs = [
    { id: 'a', label: 'Install Astro', status: 'done', completedAt: at - 2 * hour },
    { id: 'b', label: 'Install Returnal', status: 'error', error: 'PS5 went away', completedAt: at - 1 * hour, retryable: true },
    { id: 'c', label: 'Old work', status: 'done', completedAt: at - 30 * hour },
    { id: 'd', label: 'Still going', status: 'active', progress: { percent: 40 } },
    null,
  ];
  const { service, state } = harness({ titles: [], routes: {}, jobs });
  const first = await service.since(device, ip, {});
  assert.deepEqual([first.done, first.failed, first.items.length, first.mark], [0, 0, 0, String(at)], 'a first visit has no "before"');

  const news = await service.since(device, ip, { after: String(at - 5 * hour), lang: 'nl' });
  assert.deepEqual([news.done, news.failed], [1, 1]);
  assert.deepEqual(news.items.map(item => [item.work, item.kind]), [['Install Returnal', 'failed'], ['Install Astro', 'done']]);
  assert.equal(news.items[0].note, 'PS5 went away');
  assert.match(news.since, /^Vandaag, \d\d:\d\d$/);
  assert.equal(news.mark, String(at));

  state.clock = at + hour;
  const later = await service.since(device, ip, { after: news.mark });
  assert.deepEqual([later.done, later.failed, later.items.length], [0, 0, 0], 'nothing is told twice');
});

test('a mark the TV cannot have got from Chimera is not trusted', async () => {
  const at = Date.UTC(2026, 10, 13, 12, 0, 0);
  const day = 86_400_000;
  const jobs = [{ id: 'a', label: 'Recent', status: 'done', completedAt: at - 2 * day }, { id: 'b', label: 'Long ago', status: 'done', completedAt: at - 20 * day }];
  const { service } = harness({ titles: [], routes: {}, jobs });
  const old = await service.since(device, ip, { after: '1' });
  assert.deepEqual(old.items.map(item => item.work), ['Recent'], 'never further back than two weeks');
  const future = await service.since(device, ip, { after: String(at + day) });
  assert.equal(future.items.length, 0);
  for (const bad of ['abc', '-5', '12.5', '1e99', ' ']) {
    const answer = await service.since(device, ip, { after: bad });
    assert.equal(answer.items.length, 0, bad);
    assert.equal(answer.mark, String(at));
  }
});
