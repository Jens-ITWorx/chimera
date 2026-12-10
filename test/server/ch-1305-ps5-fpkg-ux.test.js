'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const diagnosticsSource = read('src/renderer/ps5-install-progress.js').match(/function renderPs5InstallDiagnostics\([^)]*\) \{[\s\S]*?\n\}/)[0];

test('PS5 product surface is an evidence-first fPKG backup and restore workflow', () => {
  const html = read('renderer/index.html');
  assert.match(html, /PS5 fPKG Backup &amp; Restore/);
  for (const phase of ['Capture', 'Analyze', 'Build fPKG', 'Verify', 'Restore', 'Launch verify']) assert.match(html, new RegExp(`>${phase}<`));
  assert.match(html, /PS5 fPKG means a finalized FIH \.pkg/);
  assert.match(html, /\.ffpkg remains a separate UFS mount image and is never a fallback/);
  assert.doesNotMatch(html, /PS5 Native PKG Lab|Build genuine debug PKG set|Guarded experimental restore/);
});

test('backup safety readiness and restore qualification are separate accessible live evidence', () => {
  const html = read('renderer/index.html');
  for (const id of ['ps5-native-preservation-evidence', 'ps5-native-fpkg-readiness-evidence', 'ps5-native-restore-evidence']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /class="ps5-fpkg-evidence-grid"[^>]*aria-label=/);
  assert.match(html, /id="ps5-native-package-readiness"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(html, /id="ps5-native-package-launch"[^>]*disabled/);
  assert.match(html, /data-i18n-aria-label="ps5NativePackages\.phase\.aria"/);
});

test('renderer presents installed pending failed and process-qualified states without conflation', () => {
  const modal = read('src/renderer/modal.js');
  for (const state of ['installed_observed', 'launching', 'launch_failed', 'launch_verified', 'outcome_unknown']) assert.match(modal, new RegExp(state));
  assert.match(modal, /Installed · launch verification pending/);
  assert.match(modal, /Installed — launch failed\. Not qualified for restore/);
  assert.match(modal, /ps5Qualified\(operation\) \? 'launch\.qualified' : 'launch\.contentUnverified'/);
  assert.match(modal, /productionRestorable === true && op\?\.installedContentVerified === true/);
  assert.match(modal, /ps5NativePackageRestoreLaunchPlan/);
  assert.match(modal, /showExactConfirmation[\s\S]*plan\.confirmation/);
  assert.match(modal, /ps5NativePackageRestoreLaunchStatus/);
  assert.doesNotMatch(modal, /operation\.status === 'completed'[^\n]*ps5NativePackages\.verify\.completed/);
});

test('launch qualification selects durable launch evidence instead of the newest install attempt', () => {
  const modal = read('src/renderer/modal.js');
  assert.match(modal, /function selectPs5RestoreQualificationOperation\(installs, titleId, packageSetId/);
  assert.match(modal, /\['installed_observed', 'launch_test_pending', 'launching', 'launch_verified', 'launch_failed'\]\.includes\(item\.status\)/);
  assert.match(modal, /item\.status === 'interrupted' && item\.launchOutcome === 'outcome_unknown'/);
  assert.match(modal, /Number\(b\.updatedAt \|\| b\.createdAt \|\| 0\) - Number\(a\.updatedAt \|\| a\.createdAt \|\| 0\)/);
  assert.match(modal, /renderPs5RestoreQualification\(qualificationOperation\)/);
  assert.doesNotMatch(modal, /renderPs5RestoreQualification\(titleInstalls\[0\]/);

  const source = modal.match(/function selectPs5RestoreQualificationOperation\([^\n]+\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(source);
  const select = vm.runInNewContext(`(${source})`);
  const selected = select([
    { id: 'newer-install', titleId: 'FAKE00000', status: 'completed', createdAt: 300, updatedAt: 310 },
    { id: 'launch-ready', titleId: 'FAKE00000', status: 'installed_observed', createdAt: 200, updatedAt: 400 },
    { id: 'other-title', titleId: 'PPSA99099', status: 'launch_verified', createdAt: 500, updatedAt: 500 },
  ], 'fake00000');
  assert.equal(selected.id, 'launch-ready');
});

test('the chosen package set binds launch evidence and unknown outcomes cannot be hidden by changing sets', () => {
  const modal = read('src/renderer/modal.js');
  const source = modal.match(/function selectPs5RestoreQualificationOperation\([^\n]+\) \{[\s\S]*?\n\}/)[0];
  const select = vm.runInNewContext(`(${source})`);
  const records = [
    { id: 'older-selected', titleId: 'PPSA01234', packageSetId: 17, status: 'installed_observed', updatedAt: 10 },
    { id: 'newer-other-set', titleId: 'PPSA01234', packageSetId: 16, status: 'installed_observed', updatedAt: 20 },
  ];
  assert.equal(select(records, 'PPSA01234', 17).id, 'older-selected');
  assert.equal(select(records, 'PPSA01234', 16).id, 'newer-other-set');
  assert.equal(select(records, 'PPSA01234', 18), null);
  records[1].status = 'interrupted'; records[1].launchOutcome = 'outcome_unknown';
  assert.equal(select(records, 'PPSA01234', 17).id, 'newer-other-set');
  assert.match(modal, /ps5-native-package-set'\)\.addEventListener\('change'/);
});

test('evidence survives the real i18n apply pass and empty selections clear the previous launch target', () => {
  const modal = read('src/renderer/modal.js');
  const element = { dataset: { i18n: 'ps5NativePackages.evidence.notInstalled' }, textContent: '',
    removeAttribute(name) { if (name === 'data-i18n') delete this.dataset.i18n; },
    matches(selector) { return selector === '[data-i18n]' && Boolean(this.dataset.i18n); }, querySelectorAll() { return []; } };
  const context = vm.createContext({ renderPs5InstallReconciliation() {}, window: {}, document: { documentElement: {} }, $: () => element, ps5InstallId: 'previous-operation' });
  vm.runInContext(read('src/renderer/i18n.js'), context);
  vm.runInContext(modal.match(/function setPs5FpkgEvidence[^\n]+/)[0], context);
  context.window.i18n.strings = { 'ps5NativePackages.evidence.notInstalled': 'Not installed' };
  for (const message of ['Installed · launch pending', 'Backup verified', 'Build ready']) {
    element.dataset.i18n = 'ps5NativePackages.evidence.notInstalled';
    context.setPs5FpkgEvidence('fixture', message, 'pending'); context.window.i18n.apply(element);
    assert.equal(element.textContent, message);
  }
  Object.assign(context, { ps5Text: key => key, ps5Qualified: () => false });
  vm.runInContext(diagnosticsSource, context);
  vm.runInContext(modal.match(/function renderPs5RestoreQualification\([^\n]+\) \{[\s\S]*?\n\}/)[0], context);
  context.renderPs5RestoreQualification(null);
  assert.equal(context.ps5InstallId, null); assert.equal(element.disabled, true);
});

test('workspace refresh preserves the chosen set and binds progress, evidence and launch target together', async () => {
  const modal = read('src/renderer/modal.js'); const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', dataset: {}, querySelector() { return { open: false }; }, closest(selector) { return node(`${id}:${selector}`); }, removeAttribute() {},
      addEventListener(event, handler) { this[event] = handler; },
      set innerHTML(value) { this.html = value; if (id === 'ps5-native-package-set') this.value = value.match(/value="([^"]*)"/)?.[1] || ''; },
    });
    return nodes.get(id);
  };
  const records = [
    { id: 'op-16', titleId: 'PPSA01234', packageSetId: 16, status: 'installed_observed', updatedAt: 20 },
    { id: 'op-17', titleId: 'PPSA01234', packageSetId: 17, status: 'installed_observed', updatedAt: 10 },
  ];
  const jobs = [];
  const sets = [16, 17, 18].map(id => ({ id, platform: 'ps5', manifest: { packageFormat: { container: 'FIH' }, builder: { product: 'ps5upload-fpkg' } }, components: [] }));
  const pork = {
    ps5NativePackageBuilderStatus: async () => ({ available: true, builderKind: 'ps5upload-plaintext' }),
    ps5NativePackageJobs: async () => jobs, ps5ConsoleStagingJobs: async () => [], packageRecipesList: async () => ({ packageSets: sets }),
    ps5NativePackageRestoreList: async () => records, ps5PackageOrganizationLatest: async () => null,
  };
  for (const name of ['ps5UpstreamControl', 'ps5A8DistinctControl', 'ps5A10TransitionControl', 'ps5P15A10', 'ps5LaunchReference', 'ps5P15R2Status']) pork[name] = async () => ({ status: 'ready' });
  const context = vm.createContext({ renderPs5InstallReconciliation() {}, countOf: (count, one) => `${count} ${one}${Number(count) === 1 ? '' : 's'}`, $: node, window: { pork, ChimeraModuleLoader: { ensureForPage: async () => {} }, t: key => key, i18n: { apply() {} } }, state: { currentGame: { id: 1, game_id: 'PPSA01234' } },
    ps5CaptureWorkspaceCurrent: () => () => true, isPs5NativeWorkspaceTitle: () => true,
    ps5CaptureProfile: async () => ({ id: 'console', revision: 1 }), samePs5CaptureProfile: () => true,
    ps5Text: key => key, escHtml: String, syncPs5PackageIntent(){},ps5NativePackageSetOptionLabel: item => String(item.id),
    ps5Qualified: () => false, ps5FpkgGuided: { builderKind: 'ps5upload-plaintext' }, ps5WorkspaceRefreshSequence: 0, ps5PackageJobWorking: job => ['queued','running'].includes(job.status), renderPs5ComponentChoices() {}, ps5InstallFlowCurrent: () => false, resumePs5PackageInstall() {}, ps5InstallId: null, ps5InstallFlow: null,
    ps5A8ControlPlan: null, ps5A10ControlPlan: null, ps5Discovery: null, ps5FolderState: null,
    setPs5Status() {}, syncPs5WorkspaceSource() {}, renderPs5FpkgConsoleReadiness() {}, renderPs5InstallFlow() {}, renderPs5Folder() {},
    ps5FolderStep: () => 'building', monitorPs5NativePackageBuild: id => { context.monitoredJobId = id; },
  });
  for (const name of ['renderPs5UpstreamControl', 'renderPs5P15R2Qualification', 'renderPs5A8Control', 'renderPs5A10Control', 'renderPs5LaunchReference']) context[name] = () => {};
  context.renderPs5FpkgGuided = input => { context.guidedInput = input; };
  vm.runInContext(diagnosticsSource, context);
  for (const name of ['selectPs5RestoreQualificationOperation', 'setPs5FpkgEvidence', 'renderPs5RestoreQualification', 'refreshPs5PackageWorkspace']) {
    const source = modal.match(new RegExp(`(?:async )?function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?\\n\\}`));
    vm.runInContext(name === 'setPs5FpkgEvidence' ? modal.match(/function setPs5FpkgEvidence[^\n]+/)[0] : source[0], context);
  }
  for (const name of ['ps5WorkspaceInstallOperation', 'bindPs5ActivityFolderJob']) {
    vm.runInContext(read('src/renderer/ps5-package-controls.js').match(new RegExp(`function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?\\n\\}`))[0], context);
  }
  node('ps5-native-package-set').value = '17';
  await context.refreshPs5PackageWorkspace();
  assert.equal(node('ps5-native-package-set').value, '17'); assert.equal(context.ps5InstallId, 'op-17');
  assert.equal(node('ps5-native-restore-evidence').textContent, 'launch.pending'); assert.equal(context.guidedInput.install, 'installed_observed');
  assert.equal(node('ps5-native-package-launch').disabled, false);
  records.push({ id: 'exact-live', titleId: 'PPSA01234', packageSetId: 17, status: 'installing', updatedAt: 5, consoleContext: { id: 'console' } });
  node('ps5-native-packages-overlay').dataset.activityInstallId = 'exact-live';
  context.resumePs5PackageInstall = operation => { context.attachedInstallId = operation?.id; };
  await context.refreshPs5PackageWorkspace();
  assert.equal(context.attachedInstallId, 'exact-live');
  node('ps5-native-packages-overlay').dataset.activityInstallId = '';
  records.pop();
  jobs.push(
    { id: 'newer-build', titleId: 'PPSA01234', status: 'building', createdAt: 9, sourceSelection: { sourceKey: 'a', copyId: '4' } },
    { id: 'requested-build', titleId: 'PPSA01234', status: 'building', createdAt: 8, sourceSelection: { sourceKey: 'b', copyId: '5' } },
  );
  context.ps5FolderState = { titleId: 'PPSA01234', sources: [{ sourceKey: 'a', copyId: '4' }, { sourceKey: 'b', copyId: '5' }], activityJobId: 'requested-build' };
  await context.refreshPs5PackageWorkspace();
  assert.equal(context.ps5FolderState.job.id, 'requested-build');
  assert.equal(context.monitoredJobId, 'requested-build');
  assert.equal(node('ps5-folder-source').value, 'b');
  context.ps5FolderState = null;
  for (const set of sets) delete set.manifest.builder;
  await context.refreshPs5PackageWorkspace();
  assert.equal(context.guidedInput.sets, 3, 'imported FIH sets remain available when the selected builder differs');
  assert.equal(context.guidedInput.install, 'installed_observed');
  node('ps5-native-package-set').value = '18';
  await context.refreshPs5PackageWorkspace();
  assert.equal(context.ps5InstallId, null); assert.equal(context.guidedInput.install, null); assert.equal(node('ps5-native-package-launch').disabled, true);
  records[0].status = 'interrupted'; records[0].launchOutcome = 'outcome_unknown'; node('ps5-native-package-set').value = '17';
  await context.refreshPs5PackageWorkspace();
  assert.equal(node('ps5-native-package-set').value, '17'); assert.equal(context.ps5InstallId, 'op-16');
  assert.equal(context.guidedInput.launchOutcome, 'outcome_unknown'); assert.equal(node('ps5-native-package-launch').disabled, true);
  sets.splice(sets.findIndex(set=>set.id===17),1);
  await context.refreshPs5PackageWorkspace(); await context.refreshPs5PackageWorkspace();
  assert.equal(node('ps5-native-package-set').value,''); assert.equal(node('ps5-native-package-set').dataset.missingSet,'17');
  assert.equal(node('ps5-native-package-restore').disabled,true); assert.equal(context.ps5InstallId,null);
});

test('changing the selected installation while confirmation is open cannot launch either operation', async () => {
  const modal = read('src/renderer/modal.js');
  const handler = modal.match(/\$\('ps5-native-package-launch'\)\.addEventListener\('click', async \(\) => \{[\s\S]*?\n\}\);/)[0];
  for (const changed of [false, true]) {
    const requests = []; let click;
    const context = vm.createContext({ renderPs5InstallReconciliation() {}, ps5InstallId: 'op-17', $: () => ({ addEventListener: (_, fn) => { click = fn; } }),
      window: { pork: { ps5NativePackageRestoreLaunchPlan: async id => { assert.equal(id, 'op-17'); return { titleId: 'PPSA01234', confirmation: 'LAUNCH VERIFY PPSA01234' }; },
        ps5NativePackageRestoreLaunch: async input => { requests.push(input.operationId); return { id: input.operationId }; } } },
      ps5Text: key => key, setPs5Status() {}, renderPs5RestoreQualification() {}, monitorPs5NativePackageLaunch() {},
      showExactConfirmation: async () => { if (changed) context.ps5InstallId = 'op-16'; return 'LAUNCH VERIFY PPSA01234'; },
    });
    vm.runInContext(handler, context); await click();
    assert.deepEqual(requests, changed ? [] : ['op-17']);
  }
});

test('the exact pinned FAKE00000 launch reference can reach the guarded native workspace', () => {
  const modal = read('src/renderer/modal.js');
  assert.match(modal, /function isPs5NativeWorkspaceTitle\(gameId\)/);
  assert.match(modal, /=== 'FAKE00000'/);
  // The workspace is reached through the main install button ("Create .pkg"); the second footer
  // button stays hidden so a game never shows two pkg actions (2026-11-11).
  assert.match(modal, /btn-modal-ps5-native-packages'\)\.hidden = true;/);
  assert.doesNotMatch(modal, /btn-modal-ps5-native-packages'\)\.hidden = !/);
  assert.match(modal, /refreshPs5PackageWorkspace\(\)[\s\S]*!isPs5NativeWorkspaceTitle\(game\.game_id\)/);
  assert.match(modal, /openPs5NativePackageWorkspace\(selectedSource = null\)[\s\S]*!isPs5NativeWorkspaceTitle\(game\.game_id\)/);
  assert.doesNotMatch(modal, /\^\(PPSA\|FAKE\)/, 'do not widen arbitrary PS5 title validation');
});

test('Electron and web bridges expose only semantic launch qualification calls', () => {
  const preload = read('preload.js');
  const web = read('renderer/pork-web-shim.js');
  const main = read('main.js');
  for (const source of [preload, web]) {
    assert.match(source, /ps5NativePackageRestoreLaunchPlan/);
    assert.match(source, /ps5NativePackageRestoreLaunchStatus/);
    assert.match(source, /ps5-native-packages:restore-launch/);
  }
  for (const command of ['restore-launch-plan', 'restore-launch', 'restore-launch-status']) assert.match(main, new RegExp(`ps5-native-packages:${command}`));
  assert.doesNotMatch(modalUnsafeSurface(web), /callerHost|remotePath|shellCommand/);
});

function modalUnsafeSurface(source) {
  const start = source.indexOf('ps5NativePackageRestoreLaunchPlan');
  return start < 0 ? '' : source.slice(start, start + 700);
}

test('new visible fPKG copy has English and Dutch catalog parity', () => {
  const en = JSON.parse(read('build/lang/en.json')).strings;
  const nl = JSON.parse(read('build/lang/nl.json')).strings;
  const keys = [
    'ps5NativePackages.title', 'ps5NativePackages.phase.capture', 'ps5NativePackages.phase.analyze',
    'ps5NativePackages.phase.launch', 'ps5NativePackages.evidence.backup', 'ps5NativePackages.evidence.readiness',
    'ps5NativePackages.evidence.restore', 'ps5NativePackages.evidence.backupSafe',
    'ps5NativePackages.evidence.buildBlocked', 'ps5NativePackages.launch.action',
    'ps5NativePackages.launch.pending', 'ps5NativePackages.launch.failed',
    'ps5NativePackages.launch.qualified', 'ps5NativePackages.launch.boundary',
  ];
  for (const key of keys) {
    assert.equal(typeof en[key], 'string', `missing English ${key}`);
    assert.equal(typeof nl[key], 'string', `missing Dutch ${key}`);
    assert.notEqual(en[key], key);
    assert.notEqual(nl[key], key);
  }
});

test('clean upstream UI no longer exposes legacy V16 builder tuning', () => {
  const settings = read('src/renderer/settings.js');
  assert.doesNotMatch(settings, /ps5-native-package-compression-workers|ps5-native-package-fast-store-threshold/);
});
