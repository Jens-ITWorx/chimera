'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { strings } = require('../../build/lang/en.json');

const games = fs.readFileSync(path.join(__dirname, '../../src/renderer/games.js'), 'utf8');
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fixture() {
  const elements = new Map();
  const quickButtons = [];
  const toasts = [];
  const lookedUp = [];
  const converted = [];
  const first = Promise.withResolvers();
  let delayed = true;
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      clickHandlers: [], disabled: false,
      addEventListener(event, handler) { if (event === 'click') this.clickHandlers.push(handler); },
      setAttribute() {},
    });
    return elements.get(id);
  }
  const state = {
    games: [], gameRenderLimit: 160, gameView: 'grid', filter: 'convertible',
    platformFilter: 'all', firmwareFilter: 'all',
  };
  const context = vm.createContext({
    $: element, state, CSS: { escape: (id) => id },
    document: { querySelector: () => null, querySelectorAll: (selector) => selector === '[data-action="quick-convert"]' ? quickButtons : [] },
    showToast: (message) => toasts.push(message), toastError: (error) => toasts.push(error.message),
    window: {
      addEventListener() {}, t: (key, fallback) => fallback ?? key,
      tf: (key, fallback, replacements) => (strings[key] || fallback).replace(/\{(\w+)\}/g, (_, name) => replacements[name]),
      pork: {
        on() {},
        async ps5NativeFolderSources(id) {
          lookedUp.push(id);
          if (id === 'first' && delayed) { delayed = false; await first.promise; }
          return id === 'unusable' ? [] : [{ eligible: true, copyId: 1, sourceKey: 'fixture' }];
        },
        async ps5NativeFolderConvert({ titleId }) {
          converted.push(titleId);
          if (titleId === 'failure') throw new Error('conversion failed');
        },
      },
    },
  });
  vm.runInContext(games, context);
  const trigger = element('btn-games-convert-all');
  return {
    state, quickButtons, trigger, toasts, lookedUp, converted, first,
    render: () => vm.runInContext('renderGames()', context),
    click: () => trigger.clickHandlers.map((handler) => handler({ currentTarget: trigger })),
  };
}

test('one conversion batch survives re-renders, double clicks and individual failures', async () => {
  const f = fixture();
  for (let index = 0; index < 10; index++) f.render();
  assert.equal(f.trigger.clickHandlers.length, 1);
  f.state.games = ['first', 'unusable', 'failure', 'last', 'last'].map(game_id => ({ game_id }));
  const job = f.click();
  await settle();
  assert.equal(f.trigger.disabled, true);
  f.click();
  await settle();
  assert.deepEqual(f.lookedUp, ['first']);
  const replacement = { dataset: { id: 'last' }, setAttribute() {} };
  f.quickButtons.push(replacement);
  f.state.games = [];
  f.state.gameView = 'table';
  f.render();
  assert.equal(replacement.disabled, true);
  assert.equal(f.trigger.disabled, true);
  f.first.resolve();
  await Promise.all(job);
  await settle();
  assert.deepEqual(f.lookedUp, ['first', 'unusable', 'failure', 'last']);
  assert.deepEqual(f.converted, ['first', 'failure', 'last']);
  assert.equal(f.toasts.length, 1);
  assert.match(f.toasts[0], /2 games queued.*1 could not be used.*Failed to queue: 1/);
  f.state.games = [{ game_id: 'failure' }];
  await Promise.all(f.click());
  assert.deepEqual(f.converted, ['first', 'failure', 'last', 'failure']);
});

test('empty candidates do not open a batch or post a summary', async () => {
  const f = fixture();
  f.render();
  assert.equal(f.trigger.disabled, true);
  await Promise.all(f.click());
  assert.deepEqual(f.lookedUp, []);
  assert.deepEqual(f.toasts, []);
});
