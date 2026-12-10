'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  DIFF_STATES,
  buildTrophyMarkup,
  canExecute,
  normalizeOverview,
  renderTrophyOverview,
} = require('../../src/renderer/trophies-page');
const {
  normalizeTrophyLibrary,
  trophyLibraryMarkup,
} = require('../../src/renderer/trophy-library');

const root = path.resolve(__dirname, '../..');
const english = require('../../build/lang/en.json').strings;
const translateEnglish = (key, fallback) => english[key] || fallback;

test('the trophy workspace renders the selected title from a larger installed library', () => {
  const installedTitles = {
    available: true,
    items: [
      { titleId: 'PPSA00001', platform: 'PS5', title: 'Selected workspace title', installCount: 1 },
      { titleId: 'PPSA00002', platform: 'PS5', title: 'Other library title', installCount: 1 },
    ],
  };
  const markup = buildTrophyMarkup({}, { installedTitles, libraryState: { workspaceTitleId: 'PPSA00001' } });

  assert.match(markup, /Selected workspace title/);
  assert.doesNotMatch(markup, /Other library title/);
});

const frozenPlan = {
  id: 'plan-0906', status: 'ready', confirmationPhrase: 'RECONSTRUCT LOCAL TROPHIES 2',
  backup: { status: 'verified', verified: true },
  adapter: { id: 'simulated-local-adapter', version: '1.0.0', available: true },
  timestampPolicy: 'preserve_exact',
  items: [
    { title: 'Example', identity: 'NPWR12345_00/default/2', eligible: true, reasons: [] },
    { title: 'Blocked', identity: 'NPWR12345_00/default/3', eligible: false, reasons: ['Local scan coverage is partial.'] },
  ],
};
const overview = {
  source: { provider: 'json-import', fetchedAt: '2026-07-22T00:00:00.000Z', accountIdentity: 'je***@example' },
  local: { profileIdentity: 'local-***-7', coverage: 'complete', differs: true },
  diffs: DIFF_STATES.map((state, index) => ({ state, title: `Title ${index}`, identity: `NPWR${index}` })),
  plan: frozenPlan,
};

const installedLibraryFixture = {
  available: true,
  readOnly: true,
  games: [{
    game: { title: 'Installed Fixture', trophyCount: 3 },
    trophies: [
      { id: 0, name: 'First step', description: 'Earn the first trophy', grade: 'bronze', hidden: false },
      { id: 1, name: 'Second step', description: 'Earn the second trophy', grade: 'silver', hidden: false },
      { id: 2, name: 'All done', description: 'Earn everything', grade: 'platinum', hidden: false },
    ],
  }],
};

const historyLibraryFixture = {
  id: `psn-${'b'.repeat(64)}`,
  titles: [{
    name: 'Installed Fixture',
    platform: 'PS4',
    trophies: [
      { trophyId: 0, name: 'First step', grade: 'bronze', hidden: false, earned: true, earnedDateTime: '2025-01-01T12:00:00.000Z' },
      { trophyId: 1, name: 'Second step', grade: 'silver', hidden: false, earned: false, earnedDateTime: null },
      { trophyId: 2, name: 'All done', grade: 'platinum', hidden: false, earned: false, earnedDateTime: null },
    ],
  }],
};

const activeLibraryFixture = {
  available: true,
  readOnly: true,
  platform: { family: 'legacy', runsOn: 'ps5', nativePs5: false },
  capabilities: { liveInventory: true, exactOneUnlock: true },
  game: { title: 'Installed Fixture', trophyCount: 3 },
  counts: { total: 3, unlocked: 1, locked: 2 },
  trophies: [
    { id: 0, name: 'First step', description: 'Earn the first trophy', grade: 'bronze', hidden: false, unlocked: true },
    { id: 1, name: 'Second step', description: 'Earn the second trophy', grade: 'silver', hidden: false, unlocked: false },
    { id: 2, name: 'All done', description: 'Earn everything', grade: 'platinum', hidden: false, unlocked: false },
  ],
};

test('installed games are the primary trophy UX and unknown state is explicit', () => {
  const library = normalizeTrophyLibrary({ installedCatalog: installedLibraryFixture });
  assert.equal(library.available, true);
  assert.equal(library.games.length, 1);
  assert.equal(library.games[0].installed, true);
  assert.equal(library.games[0].coverage, 'definitions');
  assert.equal(library.games[0].counts.earned, null);
  assert.ok(library.games[0].trophies.every(item => item.earned === null && item.stateKnown === false));

  const markup = trophyLibraryMarkup(library);
  assert.match(markup, /Installed games &amp; trophies/);
  assert.match(markup, /Installed Fixture/);
  assert.match(markup, /trophy-library-browser/);
  assert.match(markup, /trophy-library-games-pane/);
  assert.match(markup, /id="trophy-library-selected-title" tabindex="-1"/);
  assert.match(markup, /Choose a game/);
  assert.match(markup, /Status needed/);
  assert.match(markup, /PS4/);
  assert.match(markup, /Current status not read yet/);
  assert.match(markup, /trophy-library-cover-progress is-unknown">—<\/span>/);
  assert.doesNotMatch(markup, /trophy-library-cover-progress is-unknown">0%/);
  assert.match(markup, /data-library-status-filter="unknown"/);
  assert.match(markup, /Live status required/);
  assert.match(markup, /Start this game on the PS5 to unlock trophies/);
  assert.match(markup, /data-library-refresh-live/);
  assert.doesNotMatch(markup, /data-library-unlock-id=/);
});

test('immutable PSN history supplies status but never turns into direct unlock authority', () => {
  const history = structuredClone(historyLibraryFixture);
  history.titles[0].titleId = 'CUSA12345';
  const library = normalizeTrophyLibrary({
    installedTitles: { available: true, items: [{ platform: 'PS4', titleId: 'CUSA12345', title: 'Installed Fixture' }] },
    historySnapshot: history,
    unlockCapabilities: { ps4: { activeUnlock: { available: true }, inactiveUnlock: { available: false } } },
  });
  const game = library.games.find(item => item.titleId === 'CUSA12345');
  assert.equal(game.coverage, 'history');
  assert.equal(game.statusSource, 'psn-history');
  assert.equal(game.counts.earned, 1);
  assert.equal(game.counts.locked, 2);
  assert.equal(game.trophies[0].earned, true);
  assert.equal(game.trophies[1].earned, false);
  assert.ok(game.trophies.every(item => item.unlockEligible === false));

  const markup = trophyLibraryMarkup(library);
  assert.match(markup, /History/);
  assert.match(markup, /history snapshot/);
  assert.match(markup, /Earned/);
  assert.match(markup, /Locked/);
  // 2026-11-11: the readiness line above the list explains unlocking once; rows no longer repeat it.
  assert.match(markup, /Start this game on the PS5 to unlock trophies/);
  assert.doesNotMatch(markup, /Start game to unlock/);
  assert.doesNotMatch(markup, /data-library-unlock-id=/);
});

test('active installed game exposes exact-one unlock only for an eligible locked non-platinum trophy', () => {
  const library = normalizeTrophyLibrary({
    installedCatalog: installedLibraryFixture,
    activeCatalog: activeLibraryFixture,
    unlockCapabilities: { ps4: { activeUnlock: { available: true }, inactiveUnlock: { available: false } } },
  });
  const game = library.games[0];
  assert.equal(game.coverage, 'live');
  assert.equal(game.statusSource, 'live-console');
  assert.equal(game.active, true);
  assert.equal(game.counts.earned, 1);
  assert.equal(game.counts.locked, 2);
  assert.equal(game.trophies[1].unlockEligible, true);
  assert.equal(game.trophies[2].unlockEligible, false);

  const markup = trophyLibraryMarkup(library);
  assert.match(markup, /Live unlock ready/);
  assert.match(markup, /data-library-unlock-id="1"/);
  assert.doesNotMatch(markup, /data-library-unlock-id="2"/);
  assert.match(markup, /Unlock trophy/);
});

test('native PS5 installed game uses local Trophy2 state and exact-one UDS capability', () => {
  const installedTitles = {
    available: true,
    readOnly: true,
    source: 'console_installs',
    items: [
      { platform: 'PS4', titleId: 'CUSA12345', title: 'PS4 Fixture', coverUrl: '', installCount: 1 },
      { platform: 'PS5', titleId: 'PPSA12345', title: 'PS5 Fixture', coverUrl: '', installCount: 1 },
    ],
  };
  const ps5Catalogs = new Map([['PPSA12345', {
    available: true,
    readOnly: true,
    platform: 'PS5',
    titleId: 'PPSA12345',
    provider: { id: 'chimera-native-trophy2-storage', revision: '2026-09-27-v1' },
    game: { title: 'PS5 Fixture', trophyCount: 3 },
    counts: { total: 3, earned: 1, locked: 2, unknown: 0 },
    trophies: [
      { id: 0, groupId: 0, name: 'Native first', description: 'Earned', grade: 'bronze', hidden: false, earned: true, earnedDateTime: '2026-01-01T00:00:00.000Z' },
      { id: 1, groupId: 0, name: 'Native second', description: 'Locked', grade: 'gold', hidden: false, earned: false, earnedDateTime: null },
      { id: 2, groupId: 0, name: 'Native platinum', description: 'Automatic', grade: 'platinum', hidden: false, earned: false, earnedDateTime: null },
    ],
  }]]);
  const library = normalizeTrophyLibrary({
    installedTitles,
    ps5Catalogs,
    unlockCapabilities: {
      ps5: {
        activeUnlock: { available: true, exactOne: true, foregroundTitleId: 'PPSA12345' },
        inactiveUnlock: { available: false },
      },
    },
  });
  assert.equal(library.counts.ps4Games, 1);
  assert.equal(library.counts.ps5Games, 1);
  const game = library.games.find(item => item.titleId === 'PPSA12345');
  assert.ok(game);
  assert.equal(game.coverage, 'native-local');
  assert.equal(game.statusSource, 'local-trophy2');
  assert.equal(game.counts.earned, 1);
  assert.equal(game.counts.locked, 2);
  assert.equal(game.unlockMode, 'native-ready');
  assert.equal(game.trophies[1].unlockEligible, true);
  assert.equal(game.trophies[2].unlockEligible, false);

  const markup = trophyLibraryMarkup(library, { selectedGameKey: game.key, selectedUnlockId: 1 });
  assert.match(markup, /Local Trophy2/);
  assert.match(markup, /Native PS5 unlock ready/);
  assert.match(markup, /data-library-unlock-id="1"/);
  assert.doesNotMatch(markup, /data-library-unlock-id="2"/);
  // Owner decision 2026-11-15: the review panel is Confirm or Cancel; the phrase is sent, not shown or typed.
  assert.doesNotMatch(markup, /UNLOCK PS5 1 PPSA12345|trophy-library-unlock-confirmation/);
  assert.match(markup, /<button id="trophy-library-unlock-execute" class="btn btn-danger" type="button">Confirm single unlock<\/button>/);
});

test('native PS5 unlock stays blocked when another PS5 title is the verified foreground app', () => {
  const installedTitles = {
    available: true,
    readOnly: true,
    source: 'console_installs',
    items: [{ platform: 'PS5', titleId: 'PPSA12345', title: 'PS5 Fixture', coverUrl: '', installCount: 1 }],
  };
  const ps5Catalogs = new Map([['PPSA12345', {
    available: true,
    readOnly: true,
    platform: 'PS5',
    titleId: 'PPSA12345',
    game: { title: 'PS5 Fixture', trophyCount: 1 },
    counts: { total: 1, earned: 0, locked: 1, unknown: 0 },
    trophies: [
      { id: 0, groupId: 0, name: 'Native locked', description: 'Locked', grade: 'gold', hidden: false, earned: false, earnedDateTime: null },
    ],
  }]]);
  const library = normalizeTrophyLibrary({
    installedTitles,
    ps5Catalogs,
    unlockCapabilities: {
      ps5: {
        activeUnlock: { available: true, exactOne: true, foregroundTitleId: 'PPSA54321' },
        inactiveUnlock: { available: false },
      },
    },
  });
  const game = library.games[0];
  assert.equal(game.coverage, 'native-local');
  assert.equal(game.unlockMode, 'native-foreground-required');
  assert.equal(game.trophies[0].unlockEligible, false);
  const markup = trophyLibraryMarkup(library, { selectedGameKey: game.key });
  assert.match(markup, /Start this PS5 game to unlock trophies/);
  assert.doesNotMatch(markup, /data-library-unlock-id=/);
});

test('native PS5 readiness explains each failed gate without advising an early payload launch', () => {
  const installedTitles = { available: true, items: [{ platform: 'PS5', titleId: 'PPSA12345', title: 'Fixture' }] };
  const ps5Catalogs = new Map([['PPSA12345', {
    available: true, platform: 'PS5', titleId: 'PPSA12345',
    game: { title: 'Fixture', trophyCount: 1 },
    trophies: [{ id: 1, name: 'Locked', grade: 'bronze', earned: false }],
  }]]);
  for (const [reasonCode, expected] of [
    // 2026-11-12: plain words in the default view; setup blockers name the way in (Expert tools).
    ['PAYLOAD_MANAGER_UNAVAILABLE', /cannot reach Payload Manager.*Start it on the PS5, then choose Refresh/],
    ['NATIVE_PS5_UNLOCK_UNPROVEN', /not set up on this PS5 yet\. Turn on Expert tools and finish the trophy setup/],
    ['UDS_PAYLOAD_UNPINNED', /has not been checked yet\. Turn on Expert tools and finish the trophy setup/],
    ['KSTUFF_TROPHY_CONFLICT_UNRESOLVED', /way this PS5 was started\. Turn on Expert tools/],
    ['UDS_PAYLOAD_ALREADY_ACTIVE', /still busy on the PS5/],
    ['UDS_STATUS_UNAVAILABLE', /readiness check failed/],
    ['UNRECOGNIZED_<script>', /Choose Refresh to check the game and the unlock tool again/],
  ]) {
    const library = normalizeTrophyLibrary({ installedTitles, ps5Catalogs,
      unlockCapabilities: { ps5: { activeUnlock: { available: false, reasonCode } } } });
    const game = library.games[0];
    const markup = trophyLibraryMarkup(library, { selectedGameKey: game.key }, translateEnglish);
    assert.match(markup, expected, reasonCode);
    assert.doesNotMatch(markup, /Start or install|data-library-unlock-id=|UNRECOGNIZED_|<script>/);
    assert.equal(game.trophies[0].unlockEligible, false);
  }
});

test('a server-only game opens a dated history review after verified placement and waits for confirmation', async () => {
  const { mountBrowser } = require('../../src/renderer/trophies-page');
  const clicks = new Map();
  const target = { dataset: {}, innerHTML: '', setAttribute() {}, querySelectorAll: () => [],
    querySelector(selector) {
      if (selector === '#trophy-library-unlock-status') return { textContent: '' };
      const marker = { '[data-library-place-set]': 'data-library-place-set', '#trophy-library-unlock-execute': 'id="trophy-library-unlock-execute"' }[selector];
      return marker && this.innerHTML.includes(marker)
        ? { addEventListener: (_event, callback) => clicks.set(selector, callback), focus() {} } : null;
    },
  };
  const titleId = 'PPSA12345';
  const context = { id: 'fixture' };
  const snapshotId = `psn-${'a'.repeat(64)}`;
  const earnedDateTime = '2021-03-04T05:06:07.000Z';
  const calls = [];
  const copies = [];
  const root = {
    t: translateEnglish,
    document: { body: { classList: { contains: () => false } }, getElementById: id => id === 'trophy-overview-root' ? target : null },
    addEventListener() {},
    pork: {
      trophyInstalledTitles: async () => ({ available: true, items: [] }),
      trophyPs5SetCandidates: async () => ({ consoleProfileContext: context, items: [{ titleId, title: 'Server-only Fixture' }] }),
      trophyPs5SetPlace: async input => {
        calls.push(input);
        return input.dryRun ? { status: 'dry-run', titleId, trophyCount: 2, requiredConfirmation: 'Fixture confirmation',
          reviewToken: 'b'.repeat(48), expiresAt: Date.now() + 60_000 } : { status: 'completed', titleId, trophyCount: 2 };
      },
      trophyPs5UnlockStatus: async () => ({ closedUnlock: { available: true }, foregroundChecked: true }),
      trophyPs5Catalog: async () => ({ available: true, platform: 'PS5', titleId, consoleProfileContext: context,
        game: { title: 'Server-only Fixture', trophyCount: 2 }, counts: { earned: 0 },
        trophies: [{ id: 1, name: 'History trophy', grade: 'gold', earned: false }, { id: 2, name: 'Other trophy', grade: 'bronze', earned: false }] }),
      trophyHistoryLibrary: async () => ({ titles: [{ platform: 'PS5', snapshotId }] }),
      trophyPs5CopyHistory: async input => {
        copies.push(input);
        return { status: 'dry-run', titleId, count: 1, requiredConfirmation: 'Fixture history confirmation', snapshotId,
          trophies: [{ trophyId: 1, earnedDateTime }] };
      },
    },
  };
  await mountBrowser(root);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(target.innerHTML, /Server-only Fixture/);
  assert.match(target.innerHTML, /data-library-place-set/);
  assert.deepEqual(calls, [{ titleId, dryRun: true, consoleProfileContext: context }]);
  clicks.get('[data-library-place-set]')();
  await clicks.get('#trophy-library-unlock-execute')();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(call => !call.dryRun).length, 1);
  assert.deepEqual(copies, [{ titleId, dryRun: true, includeBlocked: true, consoleProfileContext: context }]);
  assert.match(target.innerHTML, /Copy trophies from your PSN history/);
  assert.ok(target.innerHTML.includes(`History trophy · <time>${earnedDateTime}</time>`));
  assert.match(target.innerHTML, /id="trophy-library-unlock-execute"/);
});

test('history copy binds confirmation to the snapshot and the shown trophy IDs and timestamps', async () => {
  const { runPs5HistoryCopy } = require('../../src/renderer/trophies-page');
  const selection = { titleId: 'PPSA12345', consoleProfileContext: { id: 'fixture' } };
  const reviewed = { count: 1, phrase: 'reviewed', snapshotId: 'snapshot-1', consoleProfileContext: selection.consoleProfileContext,
    trophies: [{ trophyId: 7, earnedDateTime: '2021-03-04T05:06:07.000Z' }] };
  const base = { ...reviewed, ...selection, status: 'dry-run', requiredConfirmation: reviewed.phrase,
    reviewToken: 'a'.repeat(48), expiresAt: Date.now() + 60_000 };
  let plan = base;
  const writes = [];
  const pork = { async trophyPs5CopyHistory(input) {
    if (input.dryRun) return plan;
    writes.push(input);
    return { status: 'completed' };
  } };
  for (const changes of [
    { snapshotId: 'snapshot-2' }, { consoleProfileContext: { id: 'other-console' } },
    { trophies: [{ ...reviewed.trophies[0], trophyId: 8 }] },
    { trophies: [{ ...reviewed.trophies[0], earnedDateTime: '2022-03-04T05:06:07.000Z' }] },
  ]) {
    plan = { ...base, ...changes };
    await assert.rejects(runPs5HistoryCopy(pork, selection, reviewed, translateEnglish), /exact trophy selection/);
  }
  assert.deepEqual(writes, []);
  plan = base;
  assert.equal((await runPs5HistoryCopy(pork, selection, reviewed, translateEnglish)).status, 'completed');
  assert.deepEqual(writes, [{ ...selection, snapshotId: reviewed.snapshotId, confirmation: reviewed.phrase, reviewToken: base.reviewToken }]);
});

test('refreshing native trophy state also refreshes foreground unlock readiness and fails closed', async () => {
  const { mountBrowser } = require('../../src/renderer/trophies-page');
  let refresh;
  const target = { dataset: {}, innerHTML: '', setAttribute() {},
    querySelectorAll: () => [],
    querySelector: selector => selector === '[data-library-refresh-live]'
      ? { addEventListener: (_event, handler) => { refresh = handler; } } : null };
  let probes = 0;
  const root = {
    t: translateEnglish,
    document: { body: { classList: { contains: () => false } },
      getElementById: id => id === 'trophy-overview-root' ? target : null },
    addEventListener() {},
    pork: {
      trophyInstalledTitles: async () => ({ available: true, items: [{ platform: 'PS5', titleId: 'PPSA12345', title: 'Fixture' }] }),
      trophyPs5CatalogStatus: async () => ({ available: true }),
      trophyPs5Catalog: async () => ({ available: true, platform: 'PS5', titleId: 'PPSA12345',
        game: { title: 'Fixture', trophyCount: 1 }, trophies: [{ id: 1, name: 'Locked', earned: false, grade: 'bronze' }] }),
      trophyPs5UnlockStatus: async () => {
        probes++;
        if (probes === 3) throw new Error('private transport detail');
        return probes === 1 ? { available: false, reasonCode: 'PS5_FOREGROUND_UNVERIFIED' }
          : { available: true, foregroundTitleId: 'PPSA12345' };
      },
    },
  };
  await mountBrowser(root);
  assert.doesNotMatch(target.innerHTML, /data-library-unlock-id=/);
  await refresh({ currentTarget: {} });
  assert.equal(probes, 2);
  assert.match(target.innerHTML, /data-library-unlock-id="1"/);
  await refresh({ currentTarget: {} });
  assert.equal(probes, 3);
  assert.match(target.innerHTML, /readiness check failed/);
  assert.doesNotMatch(target.innerHTML, /data-library-unlock-id=|private transport detail/);
  const pending = [];
  root.pork.trophyPs5UnlockStatus = () => new Promise((resolve, reject) => pending.push({ resolve, reject }));
  const older = refresh({ currentTarget: {} });
  const newer = refresh({ currentTarget: {} });
  assert.doesNotMatch(target.innerHTML, /data-library-unlock-id=/, 'pending checks cannot retain old unlock authority');
  pending[1].reject(new Error('newer check failed'));
  await newer;
  pending[0].resolve({ available: true, foregroundTitleId: 'PPSA12345' });
  await older;
  assert.match(target.innerHTML, /readiness check failed/);
  assert.doesNotMatch(target.innerHTML, /data-library-unlock-id=/, 'older success must not override the latest failure');
  const catalog = await root.pork.trophyPs5Catalog();
  const catalogs = [];
  root.pork.trophyPs5UnlockStatus = async () => ({ available: true, foregroundTitleId: 'PPSA12345' });
  root.pork.trophyPs5Catalog = () => new Promise((resolve, reject) => catalogs.push({ resolve, reject }));
  const oldCatalog = refresh({ currentTarget: {} });
  const newCatalog = refresh({ currentTarget: {} });
  assert.doesNotMatch(target.innerHTML, /data-library-unlock-id=/);
  catalogs[1].reject(new Error('Latest catalog unavailable'));
  await newCatalog;
  catalogs[0].resolve(catalog);
  await oldCatalog;
  assert.doesNotMatch(target.innerHTML, /data-library-unlock-id=/, 'older catalog cannot replace the latest failed read');
});

test('the unlock screen notices a started PS5 game by itself, without Refresh', async t => {
  const { mountBrowser } = require('../../src/renderer/trophies-page');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const target = { dataset: {}, innerHTML: '', setAttribute() {}, isConnected: true, offsetParent: {},
    querySelectorAll: () => [], querySelector: () => null };
  let foreground = '';
  let probes = 0;
  const root = {
    t: translateEnglish,
    document: { hidden: false, body: { classList: { contains: () => false } },
      getElementById: id => id === 'trophy-overview-root' ? target : null },
    addEventListener() {},
    pork: {
      trophyInstalledTitles: async () => ({ available: true, items: [{ platform: 'PS5', titleId: 'PPSA12345', title: 'Fixture' }] }),
      trophyPs5CatalogStatus: async () => ({ available: true }),
      trophyPs5Catalog: async () => ({ available: true, platform: 'PS5', titleId: 'PPSA12345',
        game: { title: 'Fixture', trophyCount: 1 }, trophies: [{ id: 1, name: 'Locked', earned: false, grade: 'bronze' }] }),
      trophyPs5UnlockStatus: async () => {
        probes++;
        return foreground ? { available: true, foregroundTitleId: foreground }
          : { available: false, reasonCode: 'PS5_FOREGROUND_UNVERIFIED' };
      },
    },
  };
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
  await mountBrowser(root);
  await settle();
  assert.doesNotMatch(target.innerHTML, /data-library-unlock-id=/);
  const before = probes;
  t.mock.timers.tick(8000);
  await settle();
  assert.equal(probes, before + 1, 'asks again while the page is in view');
  assert.doesNotMatch(target.innerHTML, /data-library-unlock-id=/);
  foreground = 'PPSA12345';
  t.mock.timers.tick(8000);
  await settle();
  assert.match(target.innerHTML, /data-library-unlock-id="1"/, 'ready to unlock appears by itself');
  foreground = '';
  t.mock.timers.tick(8000);
  await settle();
  assert.doesNotMatch(target.innerHTML, /data-library-unlock-id=/, 'a closed game takes the unlock away again');
  root.document.hidden = true;
  const hiddenProbes = probes;
  t.mock.timers.tick(8000);
  await settle();
  assert.equal(probes, hiddenProbes, 'a hidden tab does not ask the PS5');
  target.offsetParent = null;
  t.mock.timers.tick(8000);
  t.mock.timers.tick(8000);
  await settle();
  assert.equal(probes, hiddenProbes, 'leaving the page stops the watch');
});

test('PS5 PSN history is a fallback and local Trophy2 state takes precedence', () => {
  const installedTitles = {
    available: true, readOnly: true, source: 'console_installs',
    items: [{ platform: 'PS5', titleId: 'PPSA12345', title: 'PS5 Fixture', coverUrl: '', installCount: 1 }],
  };
  const history = {
    titles: [{
      titleId: 'PPSA12345', name: 'PS5 Fixture', platform: 'PS5',
      trophies: [
        { trophyId: 0, name: 'Native first', grade: 'bronze', hidden: false, earned: false, earnedDateTime: null },
        { trophyId: 1, name: 'Native second', grade: 'gold', hidden: false, earned: false, earnedDateTime: null },
      ],
    }],
  };
  const ps5Catalogs = new Map([['PPSA12345', {
    available: true, readOnly: true, platform: 'PS5', titleId: 'PPSA12345',
    game: { title: 'PS5 Fixture', trophyCount: 2 },
    trophies: [
      { id: 0, groupId: 0, name: 'Native first', description: '', grade: 'bronze', hidden: false, earned: true, earnedDateTime: '2026-01-01T00:00:00.000Z' },
      { id: 1, groupId: 0, name: 'Native second', description: '', grade: 'gold', hidden: false, earned: false, earnedDateTime: null },
    ],
  }]]);
  const library = normalizeTrophyLibrary({ installedTitles, historySnapshot: history, ps5Catalogs, unlockCapabilities: { ps5: { activeUnlock: { available: false } } } });
  const game = library.games[0];
  assert.equal(game.coverage, 'native-local');
  assert.equal(game.trophies[0].earned, true);
  assert.equal(game.statusSource, 'local-trophy2');
});

test('history entries without an explicit earned boolean remain unknown instead of becoming locked', () => {
  const history = structuredClone(historyLibraryFixture);
  delete history.titles[0].trophies[1].earned;
  const library = normalizeTrophyLibrary({ installedCatalog: installedLibraryFixture, historySnapshot: history });
  const game = library.games[0];
  assert.equal(game.trophies[1].earned, null);
  assert.equal(game.trophies[1].stateKnown, false);
  assert.equal(game.counts.earned, null);
  assert.equal(game.counts.locked, null);
});

test('trophy sources link only by exact title ID, never by display name', () => {
  const installed = structuredClone(installedLibraryFixture);
  installed.games.push(structuredClone(installed.games[0]));
  const history = structuredClone(historyLibraryFixture);
  history.titles[0].titleId = 'CUSA12345';
  const library = normalizeTrophyLibrary({
    installedTitles: { available: true, items: [{ platform: 'PS4', titleId: 'CUSA54321', title: 'Installed Fixture' }] },
    installedCatalog: installed,
    historySnapshot: history,
  });
  // Identifier-free definitions stay separate entries even when their title equals an installed game.
  const definitions = library.games.filter(game => game.coverage === 'definitions');
  assert.equal(definitions.length, 2);
  assert.notEqual(definitions[0].key, definitions[1].key);
  assert.ok(definitions.every(game => game.identityUnknown === true && game.ambiguousIdentity === false));
  assert.ok(definitions.every(game => game.counts.earned === null));
  // The history title ID differs from the installed title ID, so no status is attached anywhere.
  assert.ok(library.games.every(game => game.coverage !== 'history'));
  const markup = trophyLibraryMarkup(library, { selectedGameKey: definitions[0].key });
  assert.match(markup, /carry no title ID/);
});

test('installed titles without a title ID that share a name are flagged ambiguous', () => {
  const library = normalizeTrophyLibrary({ installedTitles: { available: true, items: [
    { platform: 'PS4', title: 'Same Name' }, { platform: 'PS4', title: 'Same Name', titleId: '' },
  ] } });
  assert.ok(library.games.every(game => game.ambiguousIdentity === true));
  assert.match(trophyLibraryMarkup(library), /Ambiguous title/);
});

test('locked platinum and hidden trophy rows explain why direct unlock is not shown', () => {
  const active = structuredClone(activeLibraryFixture);
  active.trophies[1].hidden = true;
  const library = normalizeTrophyLibrary({
    installedCatalog: installedLibraryFixture,
    activeCatalog: active,
    unlockCapabilities: { ps4: { activeUnlock: { available: true }, inactiveUnlock: { available: false } } },
  });
  const concealed = trophyLibraryMarkup(library);
  assert.match(concealed, /Reveal hidden trophy to unlock/);
  assert.match(concealed, /Platinum is awarded automatically/);
  assert.match(concealed, /trophy-library-detail-counts/);
  const revealed = trophyLibraryMarkup(library, { revealHidden: true });
  assert.match(revealed, /data-library-unlock-id="1"/);
});

test('normal mode renders source and all read-only diff states without Expert controls', () => {
  const markup = buildTrophyMarkup(overview, { expert: false });
  assert.match(markup, /Read-only evidence/);
  assert.match(markup, /Local profile differs/);
  for (const state of DIFF_STATES) assert.match(markup, new RegExp(`data-diff-state="${state}"`));
  assert.doesNotMatch(markup, /trophy-confirmation|trophy-reconstruct-submit|Frozen plan items/);
});

test('Expert mode shows exact eligible and ineligible reasons plus safety state', () => {
  const markup = buildTrophyMarkup(overview, { expert: true });
  assert.match(markup, /data-expert-only="true"/);
  assert.match(markup, /NPWR12345_00\/default\/2/);
  assert.match(markup, /Local scan coverage is partial/);
  assert.match(markup, /Verified backup/);
  assert.match(markup, /simulated-local-adapter 1\.0\.0/);
  assert.match(markup, /preserve_exact/);
  assert.match(markup, /Local PS5 only - never written to PSN/);
});

test('every safety gate is required; nothing is typed (owner decision 2026-11-15)', () => {
  const safe = { ...overview, plan: { ...frozenPlan, items: [frozenPlan.items[0]] } };
  assert.equal(canExecute(safe, { expert: false }), false);
  assert.equal(canExecute(safe, { expert: true }), true);
  assert.equal(canExecute({ ...safe, plan: { ...safe.plan, backup: { status: 'required', verified: false } } }, { expert: true }), false);
  assert.equal(canExecute({ ...safe, plan: { ...safe.plan, timestampPolicy: 'current_time_only' } }, { expert: true }), false);
  assert.equal(canExecute(overview, { expert: true }), false);
});

test('reconstruct asks a plain yes/no and sends the plan phrase only after yes', async () => {
  const safe = { ...overview, plan: { ...frozenPlan, items: [frozenPlan.items[0]] } };
  const listeners = {}; const submit = { disabled: true }; const status = { textContent: '' };
  const form = { addEventListener: (name, fn) => { listeners[name] = fn; } };
  const root = { innerHTML: '', querySelectorAll: () => [], querySelector: selector => ({ '#trophy-reconstruct-form': form, '#trophy-reconstruct-submit': submit, '#trophy-action-status': status })[selector] || null };
  const calls = []; let answer = false; const asked = [];
  globalThis.showConfirm = async message => { asked.push(message); return answer; };
  try {
    renderTrophyOverview(root, safe, { expert: true, onExecute: async input => { calls.push(input); return { status: 'completed' }; } });
    assert.doesNotMatch(root.innerHTML, /id="trophy-confirmation"|<label for="trophy-confirmation">/);
    assert.equal(submit.disabled, false, 'ready as soon as the safety preconditions hold');
    await listeners.submit({ preventDefault() {} });
    assert.deepEqual(calls, [], 'Cancel sends nothing');
    answer = true;
    await listeners.submit({ preventDefault() {} });
    assert.deepEqual(calls, [{ planId: frozenPlan.id, confirmation: frozenPlan.confirmationPhrase }]);
    assert.equal(asked.length, 2);
  } finally { delete globalThis.showConfirm; }
});

test('UI has no arbitrary trophy ID or unlock-all input and uses local reconstruction language', () => {
  const markup = buildTrophyMarkup(overview, { expert: true, historyStatus: { configured: false } });
  assert.doesNotMatch(markup, /name="(?:trophyId|groupId|npCommunicationId)"/i);
  assert.doesNotMatch(markup, /unlock[- ]?all|sync trophies/i);
  assert.match(markup, /Reconstruct locally from PSN snapshot/);
  assert.equal((markup.match(/<input/g) || []).length, 3);
  assert.match(markup, /id="trophy-reveal-hidden" type="checkbox"/);
  assert.doesNotMatch(markup, /name="confirmation"/, "no typed confirmation (owner decision 2026-11-15)");
});

test('historical import UI supports PSN-ID preview, selective import and exact-date messaging', () => {
  const markup = buildTrophyMarkup(overview, { historyStatus: { configured: true }, historyPreview: { onlineId: 'Nuklear_Rabbit', games: [{ key: 'NPWR1|trophy2', name: 'Native PS5 Game', platform: 'PS5', earned: 4, progress: 50, lastUpdatedDateTime: '2024-01-02T03:04:05Z' }] }, historySelected: new Set(['NPWR1|trophy2']) });
  assert.match(markup, /id="trophy-history-online-id"/);
  assert.match(markup, /Native PS5 Game/);
  assert.match(markup, /Import selection \(1\)/);
  assert.match(markup, /Import all games/);
  assert.match(markup, /preserves earned dates exactly/);
});

test('a public import opens with one search action and an optional PSN connection', () => {
  const markup = buildTrophyMarkup(overview, { focus: 'history', historyStatus: { publicSources: ['exophase'] } });
  assert.match(markup, /<form[^>]+id="trophy-history-search"/);
  assert.match(markup, /id="trophy-history-preview"[^>]+type="submit"(?![^>]*disabled)/);
  assert.doesNotMatch(markup, /id="trophy-history-preview-exophase"/);
  assert.doesNotMatch(markup, /<details[^>]*class="trophy-history-auth"[^>]* open/);
  assert.match(markup, /https:\/\/ca\.account\.sony\.com\/api\/v1\/ssocookie/);
});

test('a history lookup keeps the entered PSN ID during repaint and blocks a duplicate submit', async () => {
  const { mountBrowser } = require('../../src/renderer/trophies-page');
  const events = new Map();
  const inputs = new Map();
  const target = {
    dataset: {}, setAttribute() {}, querySelectorAll: () => [],
    closest: () => ({ dataset: { trophyFocus: 'history' } }),
    get innerHTML() { return this.markup; },
    set innerHTML(markup) { this.markup = markup; inputs.clear(); events.clear(); },
    querySelector(selector) {
      const id = selector.slice(1);
      if (!['trophy-history-search', 'trophy-history-online-id'].includes(id) || !this.markup.includes('id="' + id + '"')) return null;
      if (!inputs.has(id)) inputs.set(id, {
        value: id === 'trophy-history-online-id' ? this.markup.match(/id="trophy-history-online-id"[^>]* value="([^"]*)"/)?.[1] || '' : '',
        addEventListener: (event, callback) => events.set(id + ':' + event, callback),
      });
      return inputs.get(id);
    },
  };
  const pending = Promise.withResolvers();
  const calls = [];
  const root = {
    t: translateEnglish, addEventListener() {},
    document: { body: { classList: { contains: () => false } }, getElementById: id => id === 'trophy-overview-root' ? target : null },
    pork: {
      trophyHistoryImportStatus: async () => ({ publicSources: ['exophase'] }),
      async trophyHistoryPreview(input) { calls.push(input); return pending.promise; },
    },
  };
  await mountBrowser(root);
  target.querySelector('#trophy-history-online-id').value = 'Test_Player';
  events.get('trophy-history-online-id:input')();
  const submit = { preventDefault() {} };
  const request = events.get('trophy-history-search:submit')(submit);
  assert.deepEqual(calls, [{ onlineId: 'Test_Player', source: 'exophase' }]);
  assert.match(target.innerHTML, /id="trophy-history-preview"[^>]* disabled/);
  await events.get('trophy-history-search:submit')(submit);
  assert.equal(calls.length, 1);
  pending.resolve({ gameCount: 1, games: [{ key: 'fixture', name: 'Verified game' }] });
  await request;
  assert.equal(target.querySelector('#trophy-history-online-id').value, 'Test_Player');
  assert.match(target.innerHTML, /Verified game/);
});

test('the browser serves the generated trophy tools from the readable source', async () => {
  const { buildTrophyAdvanced } = require('../../scripts/build-modal');
  const generated = fs.readFileSync(path.join(root, 'src/renderer/generated/trophy-advanced.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(generated, await buildTrophyAdvanced());
  assert.match(fs.readFileSync(path.join(root, 'renderer/bootstrap.js'), 'utf8'), /generated\/trophy-advanced\.js/);
});

test('desktop UI offers automated Sony login while retaining manual fallback', () => {
  const markup = buildTrophyMarkup(overview, { historyStatus: { configured: false }, historyBrowserAuthAvailable: true });
  assert.match(markup, /Sign in securely with Sony/); assert.match(markup, /temporary isolated sign-in window/);
  assert.match(markup, /NPSSO token/);
});

test('historical snapshot UI displays PS5 earned state while concealing hidden names by default', () => {
  const snapshot = { id: `psn-${'a'.repeat(64)}`, account: { onlineId: 'Player_One' }, titleCount: 1, fetchedAt: '2026-08-11T12:00:00Z', titles: [{ name: 'Native PS5 Game', platform: 'PS5', trophies: [{ trophyId: 7, name: 'Secret ending', grade: 'gold', hidden: true, earned: true, earnedDateTime: '2024-02-03T04:05:06.789Z' }] }] };
  const concealed = buildTrophyMarkup(overview, { historySnapshots: [snapshot], historyDetail: snapshot });
  assert.match(concealed, /Native PS5 Game/); assert.match(concealed, /Hidden trophy/); assert.doesNotMatch(concealed, /Secret ending/);
  const revealed = buildTrophyMarkup(overview, { historySnapshots: [snapshot], historyDetail: snapshot, revealHidden: true });
  assert.match(revealed, /Secret ending/); assert.match(revealed, /2024/);
  const importView = buildTrophyMarkup(overview, { focus: 'history', historySnapshots: [snapshot], historyDetail: snapshot });
  assert.match(importView, /Import historical trophies/);
  assert.doesNotMatch(importView, /trophy-library-shell|trophy-advanced-workspace/);
});

test('the trophy page omits the retired planner while standalone preview markup stays read-only', () => {
  const { progressionMarkup } = require('../../src/renderer/trophy-advanced');
  const catalogs = { available: true, games: [{ catalogKey: 'np:11111111111111111111111111111111', catalogSha256: 'a'.repeat(64), revision: 'one', game: { title: 'Local Definition', trophyCount: 2 }, trophies: [
    { id: 0, groupId: 0, grade: 'bronze', hidden: false, name: 'First', description: 'Begin', earned: false },
    { id: 1, groupId: 0, grade: 'platinum', hidden: false, name: 'Platinum', description: 'All', earned: false },
  ] }] };
  const plan = { confirmationPhrase: 'APPLY LOCAL PROGRESSION 2 Local Definition', items: [
    { trophyId: 0, grade: 'bronze', name: 'First', proposedEarnedDateTime: '2021-01-01T01:00:00.000Z', timestampKind: 'synthetic-estimate', confidence: { level: 'estimated' } },
    { trophyId: 1, grade: 'platinum', name: 'Platinum', proposedEarnedDateTime: '2021-01-03T01:00:00.000Z', timestampKind: 'synthetic-estimate', confidence: { level: 'estimated' } },
  ] };
  const state = { catalogs, catalogKey: catalogs.games[0].catalogKey, selected: new Set([0, 1]), mode: 'synthetic_unlock', strategy: 'balanced', startDateTime: '2021-01-01T00:00', endDateTime: '2021-01-04T00:00', minimumIntervalMinutes: 30, plan };
  assert.doesNotMatch(buildTrophyMarkup(overview, { progressionState: state }), /id="trophy-progression-create"/);
  const markup = progressionMarkup(state);
  assert.match(markup, /Progression timeline planner/);
  assert.match(markup, /without a PSN import/);
  assert.match(markup, /Synthetic estimate — not original PSN history/);
  assert.match(markup, /Live PS5 apply remains unavailable/);
  assert.match(markup, /id="trophy-progression-create"/);
  assert.doesNotMatch(markup, /id="trophy-progression-apply"/);
  const timeline = markup.match(/<div class="trophy-progression-preview">[\s\S]*?<ol>([\s\S]*?)<\/ol>/);
  assert.ok(timeline);
  assert.match(timeline[1], /<strong>First<\/strong>[\s\S]*<strong>Platinum<\/strong>/);
});

test('community PHU reference is visible but keeps historical and live mutation blocked', () => {
  const markup = buildTrophyMarkup(overview, {
    communityReferences: {
      trophies: {
        supportedFirmwares: ['9.60', '11.60'],
        exactHistoricalTimestampsVerified: false,
        detachedUnlockVerified: false,
        trustedForAutomaticMutation: false,
      },
    },
  });
  assert.match(markup, /PS5 trophy capability status/);
  assert.match(markup, /Firmware 9\.60 covered/);
  assert.match(markup, /Historical timestamps/);
  assert.match(markup, /Not proven/);
  assert.match(markup, /Plan apply/, 'the blocked part is applying a plan, not the exact-one unlock');
  assert.match(markup, /Blocked/);
  assert.match(markup, /No automatic ShellCore mutation or PSN trophy synchronization is enabled/);
  assert.doesNotMatch(markup, /data-phu-apply|trophy-community-apply/);
});

test('trophy UI preserves accessibility and English/Dutch i18n contracts', () => {
  const markup = buildTrophyMarkup(normalizeOverview(overview), { expert: true });
  assert.match(markup, /aria-labelledby="trophy-evidence-title"/);
  assert.match(markup, /aria-live="assertive"/);
  assert.match(markup, /aria-describedby="trophy-confirm-help"/);
  assert.match(markup, /id="trophy-reconstruct-submit"[^>]*aria-describedby="trophy-confirm-help"/);
  const en = JSON.parse(fs.readFileSync(path.join(root, 'build/lang/en.json'), 'utf8')).strings;
  const nl = JSON.parse(fs.readFileSync(path.join(root, 'build/lang/nl.json'), 'utf8')).strings;
  const keys = Object.keys(en).filter(key => key.startsWith('trophies.') || key.startsWith('navigation.routes.protection.trophies'));
  assert.ok(keys.length >= 40);
  for (const key of keys) assert.equal(typeof nl[key], 'string', `Dutch translation missing: ${key}`);
});

test('route and bootstrap expose the normal trophy overview page', () => {
  const routes = require('../../renderer/modules/navigation-routes');
  const route = routes.routes.find(item => item.id === 'trophies/library');
  assert.equal(route.page, 'trophies');
  assert.equal(route.label, 'My trophies');
  assert.equal(routes.legacyAliases['trophies/unlock'], route.id);
  assert.match(route.description, /your games/i);
  assert.notEqual(route.expert, true);
  const bootstrap = fs.readFileSync(path.join(root, 'renderer/bootstrap.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'renderer/index.html'), 'utf8');
  assert.match(bootstrap, /trophy-library\.js/);
  assert.match(bootstrap, /trophy-advanced\.js/);
  assert.match(bootstrap, /trophies-page\.js/);
  assert.doesNotMatch(bootstrap, /trophies: \['\.\.\/src\/renderer\/trophies\.js'\]/);
  assert.match(html, /id="page-trophies"/);
  assert.match(fs.readFileSync(path.join(root, 'src/renderer/trophies-page.js'), 'utf8'), /page\.id = 'page-trophies'/);
  assert.doesNotMatch(html, /styles\/trophies\.css/);
  const trophySource = fs.readFileSync(path.join(root, 'src/renderer/trophies-page.js'), 'utf8');
  assert.match(trophySource, /styles\/trophies\.css/);
  assert.match(trophySource, /gameScrollTop/);
  assert.match(trophySource, /gameScrollLeft/);
  assert.match(trophySource, /event\.detail === 0/);
  const registry = fs.readFileSync(path.join(root, 'src/server/register-functional-modules.js'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
  const webShim = fs.readFileSync(path.join(root, 'renderer/pork-web-shim.js'), 'utf8');
  assert.match(registry, /name: 'trophy:unlock-capabilities', classification: 'read-only'/);
  const ps5Registry = fs.readFileSync(path.join(root, 'src/server/register-ps5-trophies.js'), 'utf8');
  assert.match(ps5Registry, /name: 'trophy:ps5-catalog'/);
  assert.match(ps5Registry, /name: 'trophy:ps5-unlock-one'/);
  // Server-only: the desktop has no handlers for these, so the preload must not pretend to offer them.
  assert.doesNotMatch(preload, /trophyUnlockCapabilities/);
  assert.doesNotMatch(preload, /trophyPs5Catalog/);
  assert.doesNotMatch(preload, /trophyPs5UnlockOne/);
  assert.match(webShim, /trophyUnlockCapabilities/);
  assert.match(webShim, /trophyPs5Catalog/);
  assert.match(webShim, /trophyPs5UnlockOne/);
});

test('trophy library opens on a game with trophies and leaves out titles without trophy data and control packages', () => {
  const installedTitles = { available: true, readOnly: true, items: [
    { platform: 'PS5', titleId: 'CHIM00001', title: 'Chimera A8 Control' },
    { platform: 'PS5', titleId: 'FAKE00000', title: 'websrv Homebrew Launcher reference' },
    { platform: 'PS5', titleId: 'PPSA01615', title: 'PPSA01615' },
    { platform: 'PS5', titleId: 'PPSA02774', title: 'PPSA02774' },
  ] };
  const ps5Catalogs = new Map([['PPSA02774', {
    available: true, readOnly: true, platform: 'PS5', titleId: 'PPSA02774', game: { title: 'XIII', trophyCount: 2 }, counts: {},
    trophies: [
      { id: 0, groupId: 0, name: 'Ultimate XIII', description: 'All', grade: 'platinum', hidden: false, earned: false },
      { id: 1, groupId: 0, name: 'That was easy!', description: 'Start', grade: 'bronze', hidden: false, earned: true, earnedDateTime: '2026-09-09T19:39:11.000Z' },
    ],
  }]]);
  const library = normalizeTrophyLibrary({ installedTitles, ps5Catalogs, ps5Unavailable: new Map([['PPSA01615', 'TROPHY2_INSTALLED_BINDING_UNRESOLVED']]) });
  assert.deepEqual(library.games.map(game => game.titleId), ['PPSA02774']);
  assert.equal(library.games[0].title, 'XIII');
  assert.equal(library.counts.hiddenWithoutTrophies, 1);
  assert.equal(library.defaultGameKey, library.games[0].key);
  const markup = trophyLibraryMarkup(library, {});
  assert.match(markup, /aria-pressed="true"[^>]*>[\s\S]*?XIII|data-library-game="ps5:ppsa02774" aria-pressed="true"/);
  assert.match(markup, /Titles without trophies on the console are not listed: 1/);
});

test('trophy cards show the console or online cover when one is known', () => {
  const library = normalizeTrophyLibrary({ installedTitles: { available: true, readOnly: true, items: [
    { platform: 'PS4', titleId: 'CUSA00021', title: 'Pinball Arcade', coverUrl: '/pork-cache/game-metadata/CUSA00021/console-icon.png' },
    { platform: 'PS5', titleId: 'PPSA01650', title: 'No art' },
  ] } });
  const markup = trophyLibraryMarkup(library, {});
  assert.match(markup, /class="trophy-library-cover-art" src="\/pork-cache\/game-metadata\/CUSA00021\/console-icon\.png\?w=240"/);
  assert.equal((markup.match(/trophy-library-cover-art/g) || []).length, 1);
});

test('a PS5 game whose trophy list is not installed yet asks for one launch', () => {
  const library = normalizeTrophyLibrary({
    installedTitles: { available: true, readOnly: true, items: [{ platform: 'PS5', titleId: 'PPSA04170', title: 'Evil Genius 2' }] },
    ps5Unavailable: new Map([['PPSA04170', 'Native Trophy2 provider failed: TROPHY2_INSTALLED_CONFIGURATION_MISSING']]),
  });
  assert.equal(library.games[0].trophyListPending, true);
  assert.equal(library.games[0].noTrophyData, false);
  const markup = trophyLibraryMarkup(library, {});
  assert.match(markup, /Start once on the PS5 to load trophies/);
  assert.match(markup, /installs the trophy list of this game the first time it starts/);
});

test('PS4 games on the PS5 show their trophy list and count but never a guessed status', () => {
  const library = normalizeTrophyLibrary({
    installedTitles: { available: true, readOnly: true, items: [
      { platform: 'PS4', titleId: 'CUSA00021', title: 'Started Game' },
      { platform: 'PS4', titleId: 'CUSA00552', title: 'Never Launched' },
      { platform: 'PS4', titleId: 'CUSA00004', title: 'PS4 Media App' },
      { platform: 'PS4', titleId: 'CUSA77777', title: 'Unreadable Game' },
    ] },
    ps4Presence: { available: true, readOnly: true, items: [
      { titleId: 'CUSA00021', communicationId: 'NPWR10785_00', binding: 'found', listInstalled: true, progressStarted: true, trophyCount: 54 },
      { titleId: 'CUSA00552', communicationId: 'NPWR08997_00', binding: 'found', listInstalled: false, progressStarted: false, trophyCount: null },
      { titleId: 'CUSA00004', communicationId: '', binding: 'none', listInstalled: null, progressStarted: null, trophyCount: null },
      { titleId: 'CUSA77777', communicationId: '', binding: 'unreadable', listInstalled: null, progressStarted: null, trophyCount: null },
    ] },
  });
  assert.deepEqual(library.games.map(game => game.titleId), ['CUSA00552', 'CUSA00021', 'CUSA77777']);
  const started = library.games.find(game => game.titleId === 'CUSA00021');
  assert.equal(started.ps4ProgressEncrypted, true);
  assert.deepEqual(started.counts, { total: 54, earned: null, locked: null, unknown: 54 });
  assert.equal(library.games.find(game => game.titleId === 'CUSA00552').trophyListPending, true);
  assert.equal(library.counts.hiddenWithoutTrophies, 1);
  const markup = trophyLibraryMarkup(library, { selectedGameKey: started.key });
  assert.match(markup, /54 trophies · progress not readable yet/);
  assert.match(markup, /Trophy list on PS5/);
  assert.match(markup, /stores PS4 trophy progress encrypted/);
  assert.doesNotMatch(markup, /data-library-unlock|trophy-library-readiness/);
});

// 2026-11-12 review of the running app: the page said "No games with trophies yet" while it was
// still loading, showed "0 trophies earned" before anything was read, and told the owner to choose
// Refresh while the PS5 was not connected (the flag it read was never set anywhere).
test('the trophy library is honest while loading, before anything is read, and while the PS5 is not connected', () => {
  const empty = normalizeTrophyLibrary({});
  assert.equal(empty.available, false);
  const loading = trophyLibraryMarkup(empty, { loading: true });
  assert.match(loading, /Reading your games/);
  assert.doesNotMatch(loading, /No installed trophy games found/);
  assert.match(trophyLibraryMarkup(empty, { loading: false }), /No installed trophy games found/);

  const library = normalizeTrophyLibrary({ installedCatalog: installedLibraryFixture });
  assert.equal(library.games[0].counts.earned, null);
  const unread = trophyLibraryMarkup(library);
  assert.match(unread, /<div class="trophy-profile-earned"><strong>—<\/strong>/, 'no total is shown before any status is known');
  assert.doesNotMatch(unread, /<div class="trophy-profile-earned"><strong>0<\/strong>/);

  const history = normalizeTrophyLibrary({ installedCatalog: installedLibraryFixture, historySnapshot: { titles: [] } });
  assert.match(trophyLibraryMarkup(history, { connected: false }), /Connect your PS5/);
  assert.doesNotMatch(trophyLibraryMarkup(history, { connected: true }), /Connect your PS5 to read/);
});

// 2026-11-12 review: "Open trophy history tools" opened a panel that the My trophies and Unlock views
// hide, so it did nothing. It now goes to the Import view, where those tools are shown.
test('the history tools button leads to the Import view instead of a hidden panel', () => {
  const fs = require('node:fs'), path = require('node:path');
  const library = fs.readFileSync(path.join(__dirname, '../../src/renderer/trophy-library.js'), 'utf8');
  const buttons = [...library.matchAll(/<button[^>]*data-library-open-history[^>]*>/g)].map(match => match[0]);
  assert.ok(buttons.length > 0);
  for (const button of buttons) assert.match(button, /data-route="trophies\/history"/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../../src/renderer/trophies-page.js'), 'utf8'), /data-library-open-history/, 'no local handler competes with the route');
  const routes = fs.readFileSync(path.join(__dirname, '../../src/renderer/navigation-routes.js'), 'utf8');
  assert.match(routes, /id: 'trophies\/history'/);
});

// 2026-11-12 owner request: trophy lists are read without a running game, so the page always has
// them. A list kept from an earlier read is shown at once and says when it was read.
test('a kept PS5 trophy list is shown as a copy with the time it was read', () => {
  const installedTitles = { available: true, items: [{ platform: 'PS5', titleId: 'PPSA12345', title: 'Fixture' }] };
  const read = { available: true, platform: 'PS5', titleId: 'PPSA12345', game: { title: 'Fixture', trophyCount: 1 }, trophies: [{ id: 1, name: 'First', grade: 'bronze', earned: true, earnedDateTime: '2026-11-01T10:00:00.000Z' }] };
  const kept = normalizeTrophyLibrary({ installedTitles, ps5Catalogs: new Map([['PPSA12345', { ...read, cached: true, readAt: Date.parse('2026-11-11T20:00:00.000Z') }]]) });
  assert.equal(kept.games[0].keptAt, Date.parse('2026-11-11T20:00:00.000Z'));
  assert.equal(kept.games[0].counts.earned, 1, 'the kept list still fills the game');
  const markup = trophyLibraryMarkup(kept, { selectedGameKey: kept.games[0].key, connected: false });
  assert.match(markup, /Shown as last read on /);
  assert.match(markup, /Connect your PS5/);
  const live = normalizeTrophyLibrary({ installedTitles, ps5Catalogs: new Map([['PPSA12345', read]]) });
  assert.equal(live.games[0].keptAt, null);
  assert.doesNotMatch(trophyLibraryMarkup(live, { selectedGameKey: live.games[0].key }), /Shown as last read on /);
});
