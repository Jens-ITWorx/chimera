'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const preloadKeys = () => new Set([...read('preload.js').matchAll(/^\s{2,4}([A-Za-z0-9_]+)\s*:/gm)].map(match => match[1]));

// Renderer code reaches these server-only methods solely through UI that is hidden or replaced in
// the desktop app. Each entry names the gate that keeps it unreachable there.
const SERVER_ONLY_GATES = Object.freeze({
  'src/renderer/operations.js': { gate: 'navigation routeAvailable and loadOperationsRoute notice', methods: '*' },
  'renderer/modules/ecosystem.js': { gate: 'loadEcosystemOverview desktop notice and disabled console tabs', methods: '*' },
  'src/renderer/settings.js': { gate: 'SERVER_ONLY_SURFACES cards', methods: ['consoleProfileActivate', 'consoleProfileSave', 'consoleProfilesCompare', 'companionWorkerSave', 'companionWorkerCapabilities', 'companionWorkers', 'companionWorkerPair', 'companionWorkerRemove', 'totpBegin', 'totpConfirm', 'totpDisable', 'genericNotificationSave', 'genericNotificationTest', 'automationSourcesAnalyze', 'automationProtectionStatus'] },
  'src/renderer/media.js': { gate: 'SERVER_ONLY_SURFACES .media-import-panel', methods: ['importUploadCreate', 'importUploadChunk', 'mediaImportFinalize'] },
  'renderer/modules/payload.js': { gate: 'refreshPs5PayloadManager returns early without pldmgrProbe', methods: ['pldmgrEmbedUrl', 'pldmgrLaunchPreflight', 'pldmgrLaunch'] },
  'src/renderer/trophies-page.js': { gate: 'desktop uses trophyNativeCatalogSelectImport instead', methods: ['importUploadCreate', 'importUploadChunk', 'trophyNativeCatalogImport', 'importUploadCancel'] },
  'renderer/modules/autoloader.js': { gate: 'persistence buttons are bound only when payloadManagerAutoloadRepairPlan/RollbackPlan exist', methods: ['payloadManagerAutoloadRepairPlan', 'payloadManagerAutoloadRepairApply', 'payloadManagerAutoloadRollbackPlan', 'payloadManagerAutoloadRollbackApply'] },
  'renderer/modules/xavatar.js': { gate: 'loadXavatarCompanion returns early without xavatarCompanion', methods: ['xavatarInstallCompanion'] },
  'src/renderer/modal.js': { gate: 'install monitors and cancel need an operationId that only a server-side install returns; the desktop install handlers throw', methods: ['ps5NativePackageRestoreStatus', 'ps5NativePackageRestoreCancel'] },
  'src/renderer/claude-control.js': { gate: 'loaded only from the operations security page; render() returns early without pork.nativeCmd', methods: ['nativeCmd'] },
  'src/renderer/claude-control-indicator.js': { gate: 'returns at load without pork.nativeCmd', methods: ['nativeCmd'] },
  'src/renderer/patchdl-updates.js': { gate: 'loaded only with the ecosystem page; render() returns early without pork.patchDlStatus', methods: '*' },
  'src/renderer/trophy-qualification.js': { gate: 'render() returns early without trophyPs5QualificationStatus; trophies-page hides the panel', methods: ['trophyPs5Operations', 'trophyPs5QualificationArm', 'trophyPs5QualificationDisarm', 'trophyPs5Restore', 'trophyPs5QualificationRecord'] },
});

function rendererFiles() {
  const files = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const relative = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(relative);
      else if (entry.name.endsWith('.js') && entry.name !== 'pork-web-shim.js' && relative !== 'renderer/modules/modal.js') files.push(relative);
    }
  };
  walk('renderer'); walk('src/renderer');
  return files;
}

test('renderer calls to methods the desktop preload lacks are guarded or behind a server-only gate', () => {
  const keys = preloadKeys();
  const ungated = [];
  for (const file of rendererFiles()) {
    const source = read(file);
    // Generated browser bundles are covered by their canonical sources and drift tests.
    if (source.startsWith('// Generated')) continue;
    const lines = source.split('\n');
    for (const match of source.matchAll(/pork\.([A-Za-z0-9_]+)\(/g)) {
      const name = match[1];
      if (keys.has(name) || name === 'on' || name === 'off') continue;
      const line = source.slice(0, match.index).split('\n').length;
      const before = lines.slice(Math.max(0, line - 16), line).join('\n');
      const ref = String.raw`(?:window\.|root\.)?pork\??\.` + name;
      const guarded = new RegExp([String.raw`!\s*` + ref + String.raw`\b`, String.raw`typeof\s+` + ref + String.raw`\b`, ref + String.raw`\s*(?:\?|&&|\|\|)`, String.raw`if\s*\(\s*` + ref + String.raw`\b`].join('|')).test(before);
      const gate = SERVER_ONLY_GATES[file];
      if (guarded || (gate && (gate.methods === '*' || gate.methods.includes(name)))) continue;
      ungated.push(`${file}:${line} ${name}`);
    }
  }
  assert.deepEqual(ungated, [], 'add the method to preload/main.js, guard the call, or gate its UI');
});

test('server-only gates exist in the page markup and are applied at startup', () => {
  const html = read('renderer/index.html'); const state = read('src/renderer/state.js');
  const surfaces = Object.fromEntries([...state.match(/const SERVER_ONLY_SURFACES = Object\.freeze\(\{([^}]+)\}\)/)[1].matchAll(/'([#.][^']+)': '([^']+)'/g)].map(match => [match[1], match[2]]));
  for (const method of ['consoleProfiles', 'totpStatus', 'genericNotificationStatus', 'automationSourcesAnalyze', 'importUploadCreate'])
    assert.ok(Object.values(surfaces).includes(method), method);
  for (const selector of Object.keys(surfaces))
    assert.match(html, selector.startsWith('#') ? new RegExp(`id="${selector.slice(1)}"`) : new RegExp(`class="${selector.slice(1)}[" ]`), selector);
  assert.match(state, /function applyServerOnlyGates\(/);
  const operations = read('src/renderer/navigation.js');
  assert.match(operations, /contract\.groups\.filter\(group => group\.routes\.some\(routeAvailable\)\)/);
  assert.match(operations, /&& routeAvailable\(route\)\)/);
  assert.match(operations.slice(operations.indexOf('async function loadOperationsRoute')), /^\s+if \(typeof window\.pork\.operationsStatus !== 'function'\)/m);
});

test('desktop handlers match the server for restore lists, scan cancel, settings and ELF Arsenal delete', () => {
  const main = read('main.js'); const preload = read('preload.js');
  assert.match(main, /ipcMain\.handle\('ps5-native-packages:restore-list'/);
  assert.match(preload, /ps5NativePackageRestoreList:/);
  assert.match(read('src/ipc/media.js'), /ipcMain\.handle\('media:scan:cancel'/);
  assert.match(preload, /mediaScanCancel:/);
  assert.match(main, /interfaceDensity:\s+store\.get\('interface\.density'/);
  assert.match(main, /timeFormat:\s+store\.get\('timeFormat'/);
  assert.match(main, /\['comfortable', 'compact'\]\.includes\(s\.interfaceDensity\)/);
  assert.match(main, /\['12h', '24h'\]\.includes\(s\.timeFormat\)/);
  const eaDelete = read('src/ipc/elf-arsenal.js');
  assert.match(eaDelete.slice(eaDelete.indexOf("'ea:delete'"), eaDelete.indexOf("'ea:delete'") + 300), /confirmation !== 'VERWIJDER'/);
});

test('every channel the desktop preload calls has a desktop main-process handler', () => {
  const sources = ['main.js', ...fs.readdirSync(path.join(root, 'src/ipc')).map(name => `src/ipc/${name}`), 'src/xavatarElectronModule/src/ipcHandlers.js'];
  const handled = new Set();
  for (const file of sources) {
    const source = read(file);
    for (const match of source.matchAll(/ipcMain\.(?:handle|on)\(\s*'([^']+)'/g)) handled.add(match[1]);
    // Command tables registered in a loop (native trophy catalog).
    if (/ipcMain\.handle\(command\.name/.test(source)) for (const match of source.matchAll(/name: '([^']+)'/g)) handled.add(match[1]);
  }
  const missing = [];
  for (const match of read('preload.js').matchAll(/ipcRenderer\.(?:invoke|send)\((['`])([^'`]+)\1/g)) {
    const channel = match[2];
    const prefix = channel.includes('${') ? channel.slice(0, channel.indexOf('${')) : null;
    if (prefix ? [...handled].some(name => name.startsWith(prefix)) : handled.has(channel)) continue;
    missing.push(channel);
  }
  assert.deepEqual(missing, [], 'a preload method without a desktop handler throws "No handler registered"; remove it so renderer guards apply');
});
