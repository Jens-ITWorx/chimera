'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const english = require('../../build/lang/en.json').strings;

test('global recovery remains visible without a health scan or after a failed refresh', () => {
  const source = fs.readFileSync('src/renderer/navigation.js', 'utf8');
  const nodes = new Map(); const get = id => { if (!nodes.has(id)) nodes.set(id, {}); return nodes.get(id); };
  const context = vm.createContext({ document: { getElementById: get }, currentTransferState: {}, currentActivity: { counts: { running: 2, queued: 1 } }, currentActionCount: 0, lastRecovery: null, lastActionPacket: null, tr: (_, fallback) => fallback, escapeText: String, window: {} });
  vm.runInContext(source.slice(source.indexOf('  function activeJobCount('), source.indexOf('  function renderJobs(')), context);
  vm.runInContext(source.slice(source.indexOf('  function renderActions('), source.indexOf('  function openJobsDrawer(')), context);
  context.packet = { report: null, recovery: { pendingCount: 1, unknownCount: 0, items: [{ titleId: 'PPSA00001', trophyId: 33, operationId: 'ps5-trophy-1-aaaaaaaaaaaa' }] } };
  vm.runInContext('renderActions(packet)', context);
  assert.equal(get('chimera-recovery-attention').hidden, false);
  assert.equal(get('chimera-job-count').textContent, '4');
  assert.match(get('chimera-action-list').innerHTML, /data-recovery-operation="ps5-trophy-1-aaaaaaaaaaaa"/);
  vm.runInContext('renderActions(null)', context); assert.equal(get('chimera-recovery-attention').hidden, false);
  context.tr = (key, fallback) => require('../../build/lang/nl.json').strings[key] ?? fallback;
  vm.runInContext('renderActions(lastActionPacket)', context);
  assert.match(get('chimera-recovery-attention').innerHTML, /Trophyherstel vraagt aandacht/);
  context.tr = (key, fallback) => english[key] ?? fallback;
  context.packet = { recovery: { pendingCount: 0, unknownCount: 1, items: [] } }; vm.runInContext('renderActions(packet)', context);
  assert.match(get('chimera-recovery-attention').innerHTML, /unreadable/);
  context.packet = { recovery: { pendingCount: 0, unknownCount: 0, items: [] } }; vm.runInContext('renderActions(packet)', context);
  assert.equal(get('chimera-recovery-attention').hidden, true);
  assert.equal(get('chimera-job-count').textContent, '3', 'clearing an alert preserves the count of ongoing work');
});

test('legacy title install delegates to the guarded planner without choosing a copy or uploading', async () => {
  const source = fs.readFileSync('src/renderer/modal.js', 'utf8'); let handler; const calls = [];
  const context = { $: () => ({ addEventListener(_, callback) { handler = callback; } }), state: { currentGame: { game_id: 'PPSA00001', id: 41 } }, closeModal: () => calls.push('close'), openInstallModal: async (...args) => calls.push(args), window: { pork: new Proxy({}, { get() { throw new Error('Direct console I/O is forbidden'); } }) } };
  vm.runInNewContext(source.slice(source.indexOf("$('btn-modal-install').addEventListener"), source.indexOf("$('btn-modal-refresh').addEventListener")), context);
  await handler(); assert.deepEqual(calls, ['close', ['PPSA00001', 'pfs', null, 41]]);
});

test('staged native placement displays the inspected mapping and preserves separate auxiliary data', () => {
  const source = fs.readFileSync('src/renderer/native-homebrew.js', 'utf8'); const children = [];
  const staged = { titleId: 'FAKE00001', appRoot: 'release/app', files: [{ path: 'release/app/eboot.bin', relativePath: 'eboot.bin', size: 2, suggestedDestination: '/data/homebrew/FAKE00001/eboot.bin', preserveExisting: true }], auxiliaryFiles: [{ path: 'extras/data.bin' }], extraDataMappings: [{ source: 'extras', destination: '/data/emulator', mode: 'merge-preserve-existing' }] };
  const context = { staged, bundlePlan: null, $: () => ({ appendChild: node => children.push(node) }), document: { createElement: () => ({}) }, t: key => JSON.parse(fs.readFileSync('build/lang/en.json', 'utf8')).strings['ecosystem.native.' + key], esc: String, ecosystemBytes: String };
  vm.runInNewContext(source.slice(source.indexOf('  function renderBundle()'), source.indexOf('  function renderStatus()')) + '\nrenderBundle();', context);
  assert.match(children[0].innerHTML, /release\/app\/eboot.bin → \/data\/homebrew\/FAKE00001\/eboot.bin \[preserve-existing\]/);
  assert.match(children[0].innerHTML, /merge-preserve-existing/); assert.match(children[0].innerHTML, /placement is unverified/);
  assert.match(children[0].innerHTML, /1 supplementary files/);
});

test('ordinary recovery view retrieves the exact old operation without enabling expert setup', async () => {
  const { render } = require('../../src/renderer/trophy-qualification'); const nodes = []; const calls = [];
  const operation = { operationId: 'ps5-trophy-1-aaaaaaaaaaaa', titleId: 'PPSA00001', trophyId: 33, verified: true };
  const doc = { defaultView: { ChimeraRecoveryOperation: operation.operationId }, createElement(tag) { const node = { tag, events: {}, setAttribute() {}, append() {}, addEventListener(name, fn) { this.events[name] = fn; } }; nodes.push(node); return node; } };
  const pork = { trophyPs5QualificationStatus: async () => ({ mode: 'armed', armConfirmation: 'ARM', recordConfirmation: 'RECORD' }), trophyPs5Operations: async filter => { calls.push(filter); return filter.operationId ? [operation] : []; }, trophyPs5SetupInspect: async () => { throw Error('No automatic probe'); }, trophyPs5SetupPin() {} };
  await render({ ownerDocument: doc, replaceChildren() {} }, { pork, recoveryOnly: true, t: (key, fallback) => require('../../build/lang/en.json').strings[key] ?? fallback });
  assert.equal(calls[1].operationId, operation.operationId);
  assert.ok(nodes.some(node => node.textContent === 'Plan restore'));
  assert.ok(!nodes.some(node => /Check console payload|Open qualification window|Close window/.test(node.textContent || '')));
});

test('an older expert render cannot replace a newer recovery-only view after permission changes', async () => {
  const { render } = require('../../src/renderer/trophy-qualification'); const nodes = []; let expert = true; let resolveOlder;
  const doc = { body: { classList: { contains: () => expert } }, createElement(tag) { const node = { tag, setAttribute() {}, append() {}, addEventListener() {} }; nodes.push(node); return node; } };
  const host = { ownerDocument: doc, children: [], replaceChildren(...children) { this.children = children; } };
  let requests = 0;
  const pork = { trophyPs5QualificationStatus: () => ++requests === 1 ? new Promise(resolve => { resolveOlder = resolve; }) : Promise.resolve({ mode: 'armed', armConfirmation: 'ARM' }), trophyPs5Operations: async () => [], trophyPs5SetupInspect() {}, trophyPs5SetupPin() {} };
  const older = render(host, { pork, t: (key, fallback) => require('../../build/lang/en.json').strings[key] ?? fallback }); expert = false; await render(host, { pork, recoveryOnly: true, t: (key, fallback) => require('../../build/lang/en.json').strings[key] ?? fallback });
  const current = host.children; resolveOlder({ mode: 'armed', armConfirmation: 'ARM' }); await older;
  assert.equal(host.children, current); assert.equal(host.children[0].textContent, 'Trophy backup recovery');
  assert.ok(!nodes.some(node => node.textContent === 'Check console payload'));
  await render(host, { pork, t: (key, fallback) => require('../../build/lang/en.json').strings[key] ?? fallback }); assert.equal(host.children[0].textContent, 'Trophy backup recovery');
});

test('legacy provenance review requires explicit inputs and keeps the separately confirmed restore available', async t => {
  globalThis.plainTransportError = String;
  t.after(() => { delete globalThis.plainTransportError; });
  const { render } = require('../../src/renderer/trophy-qualification'), nodes = [], calls = [];
  let failDryRun = true;
  const operation = { operationId: 'ps5-trophy-1-aaaaaaaaaaaa', titleId: 'PPSA00001', trophyId: 33, verified: true, legacyBackup: true };
  const doc = { createElement(tag) { const node = { tag, events: {}, children: [], checked: false, value: '', setAttribute() {}, remove() { this.removed = true; }, append(...items) { this.children.push(...items); }, addEventListener(name, fn) { this.events[name] = fn; } }; nodes.push(node); return node; } };
  const pork = { trophyPs5QualificationStatus: async () => ({}), trophyPs5Operations: async () => [operation], trophyPs5Restore: async input => {
    calls.push(input);
    if (input.legacyRecovery === 'plan') return { planId: 'plan', target: { host: 'console.example.test', port: 21, profileId: 'A' }, requiredConfirmation: 'ATTEST', backupManifestSha256: 'a'.repeat(64), currentStateSha256: 'b'.repeat(64) };
    if (input.legacyRecovery === 'attest') { assert.equal(input.originalConsoleConfirmed, true); assert.equal(input.noCrossConsoleCopy, true); return {}; }
    if (failDryRun) { failDryRun = false; throw new Error('Transient read failure'); }
    return { requiredConfirmation: 'RESTORE' };
  } };
  let renders = 0;
  await render({ ownerDocument: doc, replaceChildren() { renders++; } }, { pork, recoveryOnly: true, t: (key, fallback) => require('../../build/lang/en.json').strings[key] ?? fallback });
  await nodes.find(n => n.textContent === 'Review original console').events.click();
  const checkboxes = nodes.filter(n => n.tag === 'input' && n.type === 'checkbox'); assert.equal(checkboxes.length, 2); assert.ok(checkboxes.every(n => !n.checked));
  checkboxes.forEach(n => { n.checked = true; });
  nodes.find(n => n.maxLength === 500).value = 'Owner source declaration and retained original evidence';
  // Owner decision 2026-11-15: no typed phrase; the plain yes sends the plan's own phrase.
  assert.ok(!nodes.some(n => n.tag === 'input' && n.autocomplete === 'off'));
  await nodes.find(n => n.textContent === 'Record original-console declaration').events.click();
  assert.equal(nodes.find(n => n.textContent === 'Record original-console declaration').disabled, false);
  await nodes.find(n => n.textContent === 'Record original-console declaration').events.click();
  assert.equal(renders, 1, 'attestation must not erase the newly appended restore confirmation');
  assert.ok(nodes.some(n => n.textContent === 'Restore backup'));
  assert.equal(calls.length, 4); assert.equal(calls.filter(call => call.legacyRecovery === 'attest').length, 1);
  assert.equal(calls.find(call => call.legacyRecovery === 'attest').confirmation, 'ATTEST');
  assert.equal(calls[3].dryRun, true); assert.equal(calls[3].recoveryPlanId, 'plan');
});
