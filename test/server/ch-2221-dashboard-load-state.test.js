'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('serves generated connection, media and route modules at their existing browser URLs', async () => {
  const { buildClassicRenderer } = require('../../scripts/build-modal');
  for (const name of ['connection', 'media', 'navigation-routes']) {
    assert.equal(fs.readFileSync(`renderer/modules/${name}.js`, 'utf8').replace(/\r\n/g, '\n'), await buildClassicRenderer(name));
  }
});

test('Home distinguishes cold, partial and stale data and coalesces repeated refreshes', async () => {
  const source = fs.readFileSync('src/renderer/connection.js', 'utf8');
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { value: '', textContent: '', dataset: {}, removeAttribute() {} });
    return elements.get(id);
  };
  $('s-total').textContent = '—';
  let statsError = true, settingsError = false, catalogError = false, waiting;
  let reads = 0;
  let clock = 10000;
  const context = vm.createContext({ $, document: { activeElement: null }, Date: { now: () => clock }, state: {},
    chimeraDateTime: (value) => `[${value}]`, renderHomeReadiness() {}, window: { t: (key) => key, tf: (key, _fallback, data) => `${key} ${data.time}`, pork: {
      async getSettings() { if (settingsError) throw new Error('settings unavailable'); return {}; },
      async getStats() {
        reads++;
        if (waiting) await waiting.promise;
        if (statsError) throw new Error('stats unavailable');
        return { totalGames: 24, installed: 1, backedUp: 1, totalBackups: 1 };
      },
      async gameCatalogHealth() { if (catalogError) throw new Error('catalog unavailable'); return { complete: 24 }; },
      async ftpStatus() { return { connected: false }; }, async listLibraryTitles() { return { total: 0 }; },
    } } });
  vm.runInContext(source.slice(source.indexOf('let lastHomeReadiness = null'), source.indexOf('function renderHomeReadiness(')), context);
  const refresh = () => vm.runInContext('loadDashboard({ fresh: true })', context);
  const status = $('home-load-status');
  await refresh();
  assert.equal(status.dataset.state, 'error');
  assert.equal($('s-total').textContent, '—');
  statsError = false; catalogError = true;
  await refresh();
  assert.equal(status.dataset.state, 'partial');
  assert.equal($('s-total').textContent, 24);
  catalogError = false;
  await refresh();
  assert.equal(status.dataset.state, 'ready');
  settingsError = true; clock = 15000;
  await refresh();
  assert.equal(status.dataset.state, 'stale');
  assert.match(status.textContent, /\[10000\]/);
  assert.equal($('s-total').textContent, 24);
  waiting = Promise.withResolvers();
  const interrupted = refresh();
  const followup = refresh();
  refresh();
  assert.equal(interrupted, followup);
  waiting.resolve();
  await interrupted;
  assert.equal(reads, 6);
  assert.equal(status.dataset.state, 'stale');
  settingsError = false;
  await refresh();
  assert.equal(status.dataset.state, 'ready');
});
