'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const { STAGES, LIVE_QUALIFICATION_GATES, resolveFpkgScenePipeline } = require('../../src/services/ps5-fpkg-scene-pipeline');
const { UPSTREAM_OBSERVATIONS } = require('../../src/services/community-capability-registry');
const { createPackageInstallerRouterService } = require('../../src/services/package-installer-router-service');

test('every fPKG pipeline tool carries a primary source, a pinned revision and an integration state', () => {
  const tools = Object.values(STAGES).flat();
  assert.ok(tools.length >= 8);
  for (const item of tools) {
    assert.ok(Object.isFrozen(item), item.id);
    assert.equal(item.liveQualified, false, `${item.id} must not claim live qualification`);
    assert.ok(['integrated', 'import', 'discovery-only', 'blocked_external'].includes(item.integration), item.id);
    assert.ok(item.interface && item.firmware, item.id);
    if (item.repository === 'jens/chimera') continue;
    assert.match(item.source, /^https:\/\/github\.com\//, item.id);
    assert.match(item.revision, /^[0-9a-f]{12}$/, item.id);
    assert.match(item.publishedAt, /^\d{4}-\d{2}-\d{2}$/, item.id);
  }
});

test('Chimera routes each stage through an existing guarded adapter and keeps new APIs unbound', () => {
  const pipeline = resolveFpkgScenePipeline({ firmware: '11.60' });
  const routes = Object.fromEntries(pipeline.stages.map(stage => [stage.stage, stage.chimeraRoute]));
  assert.deepEqual(routes, { dump: 'chimera-console-staging', build: 'libprosperopkg-bridge', install: 'ps5upload' });
  const byId = Object.fromEntries(pipeline.stages.flatMap(stage => stage.tools).map(item => [item.id, item]));
  assert.equal(byId['ps5-app-dumper'].integration, 'discovery-only');
  assert.equal(byId['ps5-pkg-manager'].integration, 'discovery-only');
  assert.equal(byId.shadowmountplus.integration, 'blocked_external');
  assert.equal(byId.shadowmountplus.unauthenticatedApi, true);
  assert.equal(byId.shadowmountplus.route, null);
  for (const id of ['ps5-ultrapack', 'ps5pkgtool']) assert.equal(byId[id].route, 'ps5-native-packages:import-package');
  assert.equal(pipeline.automaticMutationEligible, false);
  assert.ok(LIVE_QUALIFICATION_GATES.includes('launch-chimera-built-fih-pkg'));
});

test('install coverage follows the kstuff-lite fPKG statement and fails closed beyond it', () => {
  assert.equal(resolveFpkgScenePipeline({ firmware: '11.60' }).runtime.coverage, 'fpkg-reported');
  assert.equal(resolveFpkgScenePipeline({ firmware: '11.60' }).installStatus, 'conditional');
  assert.equal(resolveFpkgScenePipeline({ firmware: '12.70' }).runtime.coverage, 'fpkg-not-reported');
  assert.equal(resolveFpkgScenePipeline({ firmware: '12.70' }).installStatus, 'blocked_external');
  const newer = resolveFpkgScenePipeline({ firmware: '14.20' });
  assert.equal(newer.runtime.coverage, 'no-public-runtime');
  assert.equal(newer.backupAvailable, false);
  assert.equal(resolveFpkgScenePipeline({}).runtime.coverage, 'firmware-unknown');
});

test('2026-10-28 observations record the reviewed fPKG tool revisions', () => {
  assert.equal(UPSTREAM_OBSERVATIONS.shadowMountPlus.version, '1.7beta11');
  assert.equal(UPSTREAM_OBSERVATIONS.shadowMountPlus.unauthenticatedApi, true);
  assert.match(UPSTREAM_OBSERVATIONS.shadowMountPlus.note, /0\.0\.0\.0/);
  assert.equal(UPSTREAM_OBSERVATIONS.pkgManager.version, 'v1.5.1');
  assert.equal(UPSTREAM_OBSERVATIONS.ps5Upload.prerelease, false);
  assert.equal(UPSTREAM_OBSERVATIONS.ps5Upload.passiveStatusSafe, false);
  assert.equal(UPSTREAM_OBSERVATIONS.ps5UltraPack.revision, '4bfe475f4039');
});

test('the installer router lists ShadowMountPlus but never selects it', async () => {
  const router = createPackageInstallerRouterService({});
  const plan = await router.plan({ platform: 'PS5', preferredProvider: 'shadowmountplus' });
  const row = plan.providers.find(item => item.id === 'shadowmountplus');
  assert.equal(row.mutationEligible, false);
  assert.equal(row.reason, 'unauthenticated-api-not-reviewed');
  assert.equal(plan.selectedProvider, null);
  await assert.rejects(router.install({ platform: 'PS5', provider: 'shadowmountplus' }), { code: 'PACKAGE_ROUTER_PLAN_REQUIRED' });
});

test('community capability responses expose the pipeline read-only', () => {
  const source = read('src/server/register-community-platform.js');
  assert.match(source, /fpkgPipeline: resolveFpkgScenePipeline\(\{ firmware \}\)/);
});

function guidedSteps() {
  const source = (read('src/renderer/modal.js') + '\n' + read('src/renderer/ps5-package-controls.js')).match(/function ps5FpkgGuidedSteps\([^)]*\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(source, 'ps5FpkgGuidedSteps must be a standalone pure function');
  const steps = vm.runInNewContext(`(${source})`);
  // Copy out of the VM realm so deepStrictEqual compares plain objects.
  return input => JSON.parse(JSON.stringify(steps(input)));
}

test('the guided backup flow walks find, copy, build and done in order', () => {
  const steps = guidedSteps();
  const base = { builderAvailable: true, discovered: false, captured: false, building: false, sets: 0, install: null };
  assert.deepEqual(steps(base).backup, { step: 'find', action: 'ps5-staging-discover' });
  assert.deepEqual(steps({ ...base, discovered: true }).backup, { step: 'copy', action: 'ps5-staging-run' });
  assert.deepEqual(steps({ ...base, discovered: true, capturing: true }).backup, { step: 'copying', action: null });
  assert.deepEqual(steps({ ...base, discovered: true, captureBusy: true }).backup, { step: 'captureBusy', action: null });
  assert.deepEqual(steps({ ...base, captured: true }).backup, { step: 'build', action: 'ps5-native-package-create' });
  assert.deepEqual(steps({ ...base, captured: true, builderAvailable: false }).backup, { step: 'builderMissing', action: null });
  assert.deepEqual(steps({ ...base, captured: true, building: true }).backup, { step: 'building', action: null });
  assert.deepEqual(steps({ ...base, sets: 1 }).backup, { step: 'done', action: null });
});

test('the guided install flow never treats queued or uploaded as installed', () => {
  const steps = guidedSteps();
  const base = { builderAvailable: true, discovered: false, captured: true, building: false, sets: 1, install: null };
  assert.deepEqual(steps({ ...base, sets: 0 }).install, { step: 'needPackage', action: null });
  assert.deepEqual(steps(base).install, { step: 'install', action: 'ps5-native-package-restore' });
  for (const status of ['staging', 'installing', 'launching']) assert.deepEqual(steps({ ...base, install: status }).install, { step: 'busy', action: null });
  assert.deepEqual(steps({ ...base, install: 'awaiting_post_scan' }).install, { step: 'check', action: 'ps5-native-package-verify' });
  assert.deepEqual(steps({ ...base, install: 'installed_observed' }).install, { step: 'launch', action: 'ps5-native-package-launch' });
  assert.deepEqual(steps({ ...base, install: 'launch_verified', contentVerified: true }).install, { step: 'done', action: null });
  assert.deepEqual(steps({ ...base, install: 'launch_failed' }).install, { step: 'launchFailed', action: null });
  assert.deepEqual(steps({ ...base, install: 'queued' }).install, { step: 'busy', action: null });
  // Historical completed installs must not block reinstalling when opening the Install dialog or after uninstalling the game.
  for (const status of ['installed_observed', 'launch_verified', 'launch_failed']) {
    assert.deepEqual(steps({ ...base, installOnly: true, install: status, contentVerified: true }).install, { step: 'install', action: 'ps5-native-package-restore' });
    assert.deepEqual(steps({ ...base, onConsole: false, install: status, contentVerified: true }).install, { step: 'install', action: 'ps5-native-package-restore' });
  }
  // In-flight, interrupted and awaiting-post-scan operations keep their guards even in installOnly mode.
  assert.deepEqual(steps({ ...base, installOnly: true, install: 'queued' }).install, { step: 'busy', action: null });
  assert.deepEqual(steps({ ...base, installOnly: true, install: 'installing' }).install, { step: 'busy', action: null });
  assert.deepEqual(steps({ ...base, installOnly: true, install: 'awaiting_post_scan' }).install, { step: 'check', action: 'ps5-native-package-verify' });
  assert.deepEqual(steps({ ...base, installOnly: true, install: 'interrupted' }).install, { step: 'reconcile', action: 'ps5-native-package-reconcile' });
  assert.deepEqual(steps({ ...base, installOnly: true, install: 'interrupted', launchOutcome: 'outcome_unknown' }).install, { step: 'outcomeUnknown', action: null });
});

test('one next action at a time: backup until a package exists, then install', () => {
  const steps = guidedSteps();
  const base = { builderAvailable: true, discovered: false, captured: false, building: false, sets: 0, install: null };
  assert.deepEqual(steps(base).next, { step: 'find', action: 'ps5-staging-discover' });
  assert.deepEqual(steps({ ...base, captured: true }).next, { step: 'build', action: 'ps5-native-package-create' });
  assert.deepEqual(steps({ ...base, captured: true, sets: 1 }).next, { step: 'install', action: 'ps5-native-package-restore' });
  assert.deepEqual(steps({ ...base, sets: 1, install: 'awaiting_post_scan' }).next, { step: 'check', action: 'ps5-native-package-verify' });
});

test('the progress row never shows installed before the post-scan', () => {
  const steps = guidedSteps();
  const base = { builderAvailable: true, discovered: false, captured: true, building: false, sets: 1, install: null };
  assert.deepEqual(steps({ ...base, captured: false, sets: 0 }).progress, { copy: 'current', package: 'todo', install: 'todo', launch: 'todo' });
  assert.deepEqual(steps({ ...base, sets: 0 }).progress, { copy: 'done', package: 'current', install: 'todo', launch: 'todo' });
  for (const install of [null, 'staging', 'installing', 'awaiting_post_scan']) assert.equal(steps({ ...base, install }).progress.install, 'current', String(install));
  assert.deepEqual(steps({ ...base, install: 'installed_observed' }).progress, { copy: 'done', package: 'done', install: 'done', launch: 'current' });
  assert.equal(steps({ ...base, install: 'launch_verified', contentVerified: true }).progress.launch, 'done');
  assert.equal(steps({ ...base, install: 'launch_failed' }).progress.launch, 'failed');
  assert.equal(steps({ ...base, captured: false }).progress.copy, 'skipped');
  for (const install of ['installed_observed', 'launch_verified', 'launch_failed']) {
    for (const overrides of [{ onConsole: false }, { installOnly: true }]) {
      const state = steps({ ...base, install, contentVerified: true, ...overrides });
      assert.equal(state.progress.install, 'current');
      assert.equal(state.progress.launch, 'todo');
    }
  }
});

test('only read-only and server-side steps continue by themselves', () => {
  const modal = (read('src/renderer/modal.js') + '\n' + read('src/renderer/ps5-package-controls.js'));
  const auto = modal.match(/const PS5_FPKG_GUIDED_AUTO_STEPS = (\[[^\]]*\]);/)?.[1];
  assert.deepEqual(JSON.parse(auto.replace(/'/g, '"')), ['copy', 'build', 'check']);
  // Installation uses an explicit inline review bound to the exact server plan; launch stays separate.
  assert.match(modal, /confirmation: flow\.plan\.confirmation/);
  assert.match(modal, /planToken: flow\.plan\.planToken/);
  assert.match(modal, /flow\.phase !== 'review'/);
  assert.match(modal, /showExactConfirmation\(`\$\{ps5Text\('launch\.confirm'\)\}/);
  // Each automatic step runs once per guided run, so a failed step never loops.
  assert.match(modal, /!ps5FpkgGuidedAuto\.has\(next\.step\)\) \{ ps5FpkgGuidedAuto\.add\(next\.step\); \$\(next\.action\)\.click\(\); \}/);
});

test('the dialog leads with one plain action and keeps expert controls behind Advanced', () => {
  const html = read('renderer/index.html');
  const modal = (read('src/renderer/modal.js') + '\n' + read('src/renderer/ps5-package-controls.js'));
  const dialog = html.slice(html.indexOf('id="ps5-native-packages-overlay"'), html.indexOf('id="ps5-native-packages-done"'));
  const guided = dialog.indexOf('id="ps5-fpkg-guided"');
  const advanced = dialog.indexOf('<details class="ps5-fpkg-advanced"');
  assert.ok(guided > 0 && advanced > guided);
  for (const id of ['ps5-staging-discover', 'ps5-native-package-create', 'ps5-native-package-restore', 'ps5-a8-control-install', 'ps5-a10-control-install']) {
    assert.ok(dialog.indexOf(`id="${id}"`) > advanced, `${id} belongs to Advanced`);
  }
  for (const id of ['ps5-fpkg-guided-next', 'ps5-fpkg-guided-progress']) assert.ok(dialog.indexOf(`id="${id}"`) > guided && dialog.indexOf(`id="${id}"`) < advanced, id);
  for (const id of ['ps5-fpkg-guided-builder', 'ps5-native-restore-evidence']) assert.ok(dialog.indexOf(`id="${id}"`) > advanced, `${id} belongs to Advanced`);
  assert.match(dialog, /id="ps5-fpkg-guided-step"[^>]*aria-live="polite"/);
  // Guided buttons only press the existing guarded controls; exact confirmations stay in those handlers.
  assert.match(modal, /\$\(step\.action\)\.click\(\)/);
  assert.doesNotMatch(dialog, /ps5-fpkg-guided-import/);
  assert.doesNotMatch(modal, /\$\('ps5-fpkg-guided-import'\)/);
});

test('guided strings exist in English and Dutch', () => {
  const en = JSON.parse(read('build/lang/en.json')).strings;
  const nl = JSON.parse(read('build/lang/nl.json')).strings;
  const keys = ['title', 'import', 'advanced', 'boundary', 'imported', 'recheck', 'recommend', 'useRecommended',
    ...['copy', 'package', 'install', 'launch'].map(stage => `progress.${stage}`),
    ...['find', 'copy', 'build', 'install', 'check', 'launch'].map(step => `next.${step}`),
    ...['find', 'copy', 'build', 'builderMissing', 'building', 'done'].map(step => `backup.step.${step}`),
    ...['needPackage', 'install', 'busy', 'check', 'launch', 'done', 'launchFailed'].map(step => `install.step.${step}`)];
  for (const key of keys) {
    assert.equal(typeof en[`ps5Fpkg.guided.${key}`], 'string', key);
    assert.equal(typeof nl[`ps5Fpkg.guided.${key}`], 'string', key);
    assert.notEqual(en[`ps5Fpkg.guided.${key}`], nl[`ps5Fpkg.guided.${key}`], key);
  }
});


const { assessPlaintextFpkgConsole, createPs5FpkgConsoleReadinessService } = require('../../src/services/ps5-fpkg-console-readiness');

test('the plaintext console check reports the current PS5 boot chain as not ready', () => {
  const result = assessPlaintextFpkgConsole({
    firmware: '9.60',
    autoloader: 'pldmgr_v0.4.2.elf\nkstuff-p15-a7-route-selection.elf\n!30000\netaHEN-2.6B.bin\nftpsrv.elf\n',
    pldmgrAutoload: 'elfldr_v0.25.elf\nShadowMountPlus_1.7beta7.elf\nftpsrv_v0.21.1.elf\n',
    availablePayloads: ['kstuff-lite-v1.06.elf', 'kstuff-lite_v1.10.elf', 'ShadowMountPlus_1.7beta7.elf'],
  });
  const byId = Object.fromEntries(result.checks.map(check => [check.id, check]));
  assert.equal(result.ready, false);
  assert.equal(byId.firmware.status, 'ok');
  assert.equal(byId.kstuffLite.status, 'missing');
  assert.equal(byId.kstuffLite.available, '1.10');
  assert.deepEqual([...byId.kstuffLite.conflicts], ['kstuff-p15-a7-route-selection.elf']);
  assert.equal(byId.pprPatch.status, 'missing');
  assert.equal(byId.shadowMount.status, 'ok');
  assert.equal(result.consoleWrites, 0);
});

test('the plaintext console check passes only with every requirement and fails closed above 11.60', () => {
  const input = { firmware: '9.60', autoloader: 'kstuff-lite_v1.11.elf\na53_ppr_install_fast.elf\netaHEN-2.6B.bin', pldmgrAutoload: 'ShadowMountPlus_1.7beta10.elf', availablePayloads: ['kstuff-lite_v1.11.elf', 'a53_ppr_install_fast.elf', 'ShadowMountPlus_1.7beta10.elf'] };
  assert.equal(assessPlaintextFpkgConsole(input).configurationReady, true);
  assert.equal(assessPlaintextFpkgConsole({ ...input, firmware: '12.00' }).checks[0].status, 'blocked');
  assert.equal(assessPlaintextFpkgConsole({ ...input, firmware: '' }).configurationReady, false);
  assert.equal(assessPlaintextFpkgConsole({ ...input, autoloader: 'kstuff-lite_v1.10.elf\na53_ppr_install_fast.elf' }).configurationReady, false);
});

test('the console check only lists and downloads; missing files are reported, not fatal', async () => {
  const os = require('node:os');
  const calls = [];
  const files = { '/data/ps5_autoloader/autoload.txt': 'kstuff-lite_v1.11.elf\na53_ppr_install_fast.elf\n' };
  const ftp = {
    async downloadFile(remote, local) { calls.push(['download', remote]); if (!(remote in files)) throw new Error('550 No such file'); fs.writeFileSync(local, files[remote]); },
    async listDir(remote) { calls.push(['list', remote]); if (remote.endsWith('kstuff-lite')) throw new Error('550 No such directory'); return [{ name: 'kstuff-lite_v1.11.elf' }]; },
    async uploadFile() { throw new Error('must not write'); },
  };
  const service = createPs5FpkgConsoleReadinessService({ ftp, temporaryRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'fpkg-ready-')), firmwareProvider: () => '9.60' });
  const result = await service.check();
  assert.ok(calls.every(([kind]) => kind === 'download' || kind === 'list'));
  assert.equal(result.checks.find(check => check.id === 'kstuffLite').status, 'ok');
  assert.equal(result.checks.find(check => check.id === 'shadowMount').status, 'missing');
});

test('the fPKG dialog recommends the builder and shows the console check', () => {
  const html = read('renderer/index.html');
  const modal = (read('src/renderer/modal.js') + '\n' + read('src/renderer/ps5-package-controls.js'));
  assert.match(html, /<select id="ps5-fpkg-guided-builder"[^>]*>[\s\S]*value="ps5upload-plaintext"/);
  assert.match(html, /id="ps5-fpkg-guided-console"[^>]*aria-live="polite"/);
  assert.match(modal, /window\.pork\.setSettings\(\{ ps5FpkgBuilder: value \}\)/);
  // Switching to plaintext is always the user's own click on the recommendation.
  assert.match(modal, /\$\('ps5-fpkg-guided-use-recommended'\)\.addEventListener\('click', \(\) => setPs5FpkgBuilder\('ps5upload-plaintext'\)\)/);
  assert.equal((modal.match(/setPs5FpkgBuilder\('ps5upload-plaintext'\)/g) || []).length, 1);
  assert.match(modal, /window\.pork\.ps5FpkgConsoleReadiness\(\)/);
  assert.match(read('src/server/create-registry.js'), /name: 'ps5-fpkg:console-readiness', classification: 'read-only'/);
  assert.match(read('src/web-shim/pork-web-shim.js'), /ps5FpkgConsoleReadiness: \(\) => invoke\("ps5-fpkg:console-readiness"\)/);
  const steps = guidedSteps();
  const base = { builderAvailable: true, discovered: false, captured: true, building: false, sets: 1, install: null };
  assert.deepEqual(steps({ ...base, builderKind: 'ps5upload-plaintext', consoleConfigured: false }).install, { step: 'consoleNotReady', action: null });
  assert.deepEqual(steps({ ...base, builderKind: 'ps5upload-plaintext', consoleConfigured: true }).install, { step: 'install', action: 'ps5-native-package-restore' });
  assert.deepEqual(steps({ ...base, builderKind: 'ps5upload-plaintext' }).install, { step: 'consoleNotReady', action: null });
  assert.equal(steps({ ...base, builderKind: 'libprospero' }).install.step, 'install');
  const en = JSON.parse(read('build/lang/en.json')).strings;
  const nl = JSON.parse(read('build/lang/nl.json')).strings;
  for (const key of ['guided.builder', 'guided.builderStandard', 'guided.builderPlaintext', 'guided.install.step.consoleNotReady',
    'console.firmware.ok', 'console.firmware.blocked', 'console.firmware.unknown', 'console.kstuffLite.ok', 'console.kstuffLite.missing',
    'console.pprPatch.ok', 'console.pprPatch.missing', 'console.shadowMount.ok', 'console.shadowMount.missing',
    'console.ready', 'console.summary', 'console.kstuffLite.conflict']) {
    assert.equal(typeof en[`ps5Fpkg.${key}`], 'string', key);
    assert.equal(typeof nl[`ps5Fpkg.${key}`], 'string', key);
  }
});


test('a stable title process cannot qualify unverified installed package contents', () => {
  const steps = guidedSteps();
  const input = { sets: 1, install: 'launch_verified' };
  assert.deepEqual(steps(input).install, { step: 'contentUnverified', action: null });
  assert.equal(steps(input).progress.launch, 'current');
  const source = (read('src/renderer/modal.js') + '\n' + read('src/renderer/ps5-package-controls.js')).match(/function renderPs5RestoreQualification\([^)]*\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(source);
  const button = {}; const messages = [];
  const renderContext = vm.createContext({ renderPs5InstallReconciliation() {},
    $: () => button,
    ps5Text: key => key,
    setPs5FpkgEvidence: (...args) => messages.push(args),
    ps5Qualified: op => op?.productionRestorable === true && op?.installedContentVerified === true,
  });
  vm.runInContext(read('src/renderer/ps5-install-progress.js').match(/function renderPs5InstallDiagnostics\([^)]*\) \{[\s\S]*?\n\}/)[0], renderContext);
  const render = vm.runInContext(`(${source})`, renderContext);
  for (const flags of [{}, { productionRestorable: true }, { installedContentVerified: true }]) {
    render({ id: 'fixture', status: 'launch_verified', ...flags });
    assert.deepEqual(messages.at(-1), ['ps5-native-restore-evidence', 'launch.contentUnverified', 'unproven']);
    assert.equal(button.disabled, true);
  }
  render({ id: 'fixture', status: 'launch_verified', productionRestorable: true, installedContentVerified: true });
  assert.deepEqual(messages.at(-1), ['ps5-native-restore-evidence', 'launch.qualified', 'qualified']);
});

test('guided actions cannot replay an unknown launch or a pending launch preflight', () => {
  const steps = guidedSteps();
  assert.deepEqual(steps({ sets: 1, install: 'interrupted', launchOutcome: 'outcome_unknown' }).install, { step: 'outcomeUnknown', action: null });
  for (const install of ['launch_preflight_pending', 'launch_test_pending']) {
    assert.deepEqual(steps({ sets: 1, install }).install, { step: 'busy', action: null });
  }
});


test('historical control process observations do not display current restore trust', () => {
  const modal = (read('src/renderer/modal.js') + '\n' + read('src/renderer/ps5-package-controls.js'));
  for (const name of ['renderPs5A8Control', 'renderPs5A10Control']) {
    const nodes = new Map();
    const node = id => { if (!nodes.has(id)) nodes.set(id, { dataset: {}, removeAttribute() {} }); return nodes.get(id); };
    const source = modal.match(new RegExp(`function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?\\n\\}`))?.[0];
    assert.ok(source, name);
    const render = vm.runInNewContext(`(${source})`, { $: node, ps5A8Control: node, ps5A10Control: node,
      ps5A10Text: key => key, ps5Text: key => key, ps5Qualified: () => false,
      ps5A8ControlPlan: null, ps5A10ControlPlan: null,
    });
    render({}, { id: 'historic-process', status: 'launch_verified', launchVerified: true });
    assert.equal(node('trust').dataset.trust, 'unproven', name);
    assert.equal(node('trust').textContent, 'launch.contentUnverified', name);
  }
});
