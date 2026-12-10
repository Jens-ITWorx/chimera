'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = name => fs.readFileSync(path.resolve(__dirname, '../..', name), 'utf8').replace(/\r\n/g, '\n');

test('only the latest Hub route starts reading after a shared module load', async () => {
  const match = source('src/renderer/navigation.js').match(/  async function loadEcosystemRoute\([^\n]+\) \{[\s\S]*?\n  \}/);
  const started = [];
  let release;
  const moduleReady = new Promise(resolve => { release = resolve; });
  const window = { ChimeraModuleLoader: { ensureForPage: () => moduleReady } };
  const ctx = vm.createContext({
    navigationSequence: 1, window, pageIsStale: () => true,
    ensurePageReady: () => moduleReady, selectEcosystemPanel: () => {},
    loadEcosystem: ({tab}) => { started.push(tab); },
  });
  vm.runInContext(match[0], ctx);
  const older = ctx.loadEcosystemRoute({ tab: 'overview' }, 1);
  ctx.navigationSequence = 2;
  const newer = ctx.loadEcosystemRoute({ tab: 'saves' }, 2);
  release();
  await Promise.all([older, newer]);
  assert.deepEqual(started, ['saves']);
});

test('picking a source for an install or conversion does not register a backup', async () => {
  const actions = new Map(), nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { dataset: { gameId: 'PPSA91001' }, addEventListener(_type, fn) { actions.set(id, fn); } });
    return nodes.get(id);
  };
  let registrations = 0;
  let selected = 'sample-folder';
  const window = { tf: (_key, _fallback, value) => value.path, pork: {
    selectFolder: async () => selected,
    addBackup: async () => { registrations++; },
  } };
  const ctx = vm.createContext({ window, $: element, document: { querySelector: () => null }, updateInstallConfirmState() {} });
  for (const id of ['btn-install-browse-local', 'btn-install-conv-browse-local']) {
    const start = source('src/renderer/modal.js').indexOf("$('" + id + "').addEventListener");
    const content = source('src/renderer/modal.js').slice(start);
    vm.runInContext(content.slice(0, content.indexOf('\n});') + 4), ctx);
    await actions.get(id)();
    assert.equal(element('install-overlay').dataset.backupPath, selected);
    selected += '-next';
  }
  assert.equal(registrations, 0);
});

test('the mobile library grid and list stretch through the flex layout breakpoint', () => {
  assert.match(source('renderer/styles/stitch.css'), /@media\s*\(max-width:\s*980px\)\s*\{\s*#page-dashboard\.active,#page-games\.active\s*\{[^}]*align-items:\s*stretch/);
});

test('a failed media scan keeps the previous catalog and thumbnails visible', async () => {
  const match = source('src/renderer/media.js').match(/async function runMediaScan\([^\n]+\) \{[\s\S]*?\n\}/);
  const items = [{ remotePath: '/fixture/previous.png' }];
  const thumbs = new Map([[items[0].remotePath, 'old-thumbnail']]);
  const nodes = new Map();
  const ctx = vm.createContext({
    $: id => {
      if (!nodes.has(id)) nodes.set(id, { style: {}, hidden: false });
      return nodes.get(id);
    },
    t: key => key, tf: key => key, plainTransportError: String,
    window: { t: key => key, pork: { mediaScan: async () => { throw new Error('test failure'); } } },
    _mediaItems: items, _thumbCache: thumbs, _thumbFetching: new Set(), _thumbQueued: 0, _thumbDone: 0,
    renderMediaGrid() {},
  });
  vm.runInContext(match[0], ctx);
  await ctx.runMediaScan(true);
  assert.equal(ctx._mediaItems, items);
  assert.equal(thumbs.size, 1);
  assert.match(nodes.get('media-scan-status').textContent, /test failure/);
});

test('Remote Play keeps one retry timer through repeated transient failure and recovery', async () => {
  const match = source('renderer/modules/ecosystem.js').match(/async function loadRemotePlay\([^\n]+\) \{[\s\S]*?\n\}/);
  const timers = new Map();
  let calls = 0, errors = 0, renders = 0, key = 0;
  const ctx = vm.createContext({
    window: { pork: {
      remotePlayStatus: async () => { if (++calls < 4) throw new Error('temporary'); return {}; },
      remotePlayCompanion: async () => ({}),
    } },
    _remotePlayPollTimer: null, _remotePlayFailures: 0, _remotePlayRead: 0, _ecosystemActiveTab: 'remote-play',
    ecosystemOptional: async () => null, renderRemotePlay() { renders++; }, toastError() { errors++; },
    setTimeout(fn) { timers.set(++key, fn); return key; },
    clearTimeout(id) { timers.delete(id); },
    document: { hidden: false, querySelector: () => ({}), getElementById: () => null },
  });
  vm.runInContext(match[0], ctx);
  await assert.rejects(ctx.loadRemotePlay(), /temporary/);
  while (calls < 4) {
    assert.equal(timers.size, 1);
    const [id, fn] = timers.entries().next().value;
    timers.delete(id);
    await fn();
  }
  assert.equal(renders, 1);
  assert.equal(timers.size, 1);
  assert.equal(ctx._remotePlayFailures, 0);
  assert.ok(errors <= 1);
});

test('PS5 Status distinguishes unavailable health from a fresh scan with zero issues', () => {
  const match = source('renderer/modules/ecosystem.js').match(/function preserveOverviewControls\([\s\S]*?\n\}\n\nfunction renderEcosystemOverview[\s\S]*?\n\}/);
  const scan = {};
  const verdict = { append(button) { this.scan = button; } };
  const nodes = {
    'ecosystem-overview': { contains: button => verdict.scan === button, querySelector: () => verdict },
    'ecosystem-health': { after() { delete verdict.scan; } },
    'ecosystem-health-run': scan,
  };
  const ctx = vm.createContext({
    $: id => nodes[id], et: key => key, escHtml: String, ecosystemStatus: String,
    ecosystemDate: String, renderCapabilityGraph: () => '', reportedFirmware: () => '',
    _cardWide: '', _cardPlain: '', localizedReadinessStep: value => value,
  });
  vm.runInContext(match[0], ctx);
  const overview = { readiness: { state: 'ready' } };
  ctx.renderEcosystemOverview(overview, null);
  assert.match(nodes['ecosystem-overview'].innerHTML, /data-verdict="unknown"/);
  assert.equal(verdict.scan, scan);
  assert.doesNotMatch(nodes['ecosystem-overview'].innerHTML, /o\.noIssues/);
  ctx.renderEcosystemOverview(overview, { report: { generatedAt: Date.now() - 600000, alerts: [] } });
  assert.match(nodes['ecosystem-overview'].innerHTML, /data-verdict="unknown"/);
  ctx.renderEcosystemOverview(overview, { report: { generatedAt: Date.now(), alerts: [] } });
  assert.match(nodes['ecosystem-overview'].innerHTML, /data-verdict="ready"/);
  assert.equal(verdict.scan, undefined);
  assert.match(nodes['ecosystem-overview'].innerHTML, /o\.noIssues/);
});

test('media previews wait for an offline PS5 and load once it connects', () => {
  const src = source('src/renderer/media.js').replace(/\r\n/g, '\n');
  const start = src.indexOf('// Previews come from the PS5');
  const end = src.indexOf('\n    if (_thumbCache.has(remote)) {', start);
  assert.ok(start > 0 && end > start);
  const code = src.slice(start, end) + '\n  }\n});';
  const fetched = [];
  let observerCallback = null;
  let dotObserverCallback = null;
  const observed = new Set();
  const makeEl = cls => { const el = { className: cls, children: [], classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, contains(c) { return this.set.has(c); } }, prepend(child) { this.children.unshift(child); }, remove() {}, querySelector(sel) { return this.children.find(c => sel.includes(c.className.split(' ').at(-1))) || null; } }; return el; };
  const wrap = makeEl('media-card-thumb');
  const spin = makeEl('thumb-spin');
  spin.remove = () => { wrap.children = wrap.children.filter(c => c !== spin); };
  wrap.children.push(spin);
  wrap.children.forEach(c => { if (c.className === 'thumb-offline-label') c.remove = () => { wrap.children = wrap.children.filter(x => x !== c); }; });
  const img = { dataset: { remote: '/user/av_contents/a.jpg' }, isConnected: true, closest: () => wrap };
  const ctx = vm.createContext({
    globalThis: null, t: key => key, _thumbCache: new Map(),
    document: {
      getElementById: id => (id === 'conn-dot' ? {} : null),
      createElement: () => { const el = makeEl(''); el.remove = () => { wrap.children = wrap.children.filter(x => x !== el); }; return el; },
    },
    MutationObserver: class { constructor(cb) { dotObserverCallback = cb; } observe() {} },
    IntersectionObserver: class { constructor(cb) { observerCallback = cb; } observe(el) { observed.add(el); } unobserve(el) { observed.delete(el); } },
  });
  ctx.globalThis = ctx;
  vm.runInContext(code.replace('const _thumbObserver', 'globalThis._thumbObserver = null; const _thumbObserver').replace(/\n    if \(!_thumbCache\.has\(remote\) && globalThis\.chimeraConsoleConnected === false\) \{ _waitForPs5\(imgEl\); continue; \}/, '$&\n    fetched.push(remote);'), Object.assign(ctx, { fetched }));
  ctx.chimeraConsoleConnected = false;
  observerCallback([{ isIntersecting: true, target: img }]);
  assert.deepEqual(fetched, []);
  assert.ok(wrap.classList.contains('thumb-offline'));
  assert.equal(wrap.children.some(c => c.className === 'thumb-spin'), false);
  assert.equal(wrap.children.find(c => c.className.includes('thumb-offline-label'))?.textContent, 'media.thumbs.offline');
  ctx.chimeraConsoleConnected = true;
  dotObserverCallback();
  assert.equal(wrap.classList.contains('thumb-offline'), false);
  assert.ok(observed.has(img));
  observerCallback([{ isIntersecting: true, target: img }]);
  assert.deepEqual(fetched, ['/user/av_contents/a.jpg']);
});
