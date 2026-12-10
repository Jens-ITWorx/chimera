'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const workspace = require('../../renderer/modules/title-workspace');

const root = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('renderer/index.html');
const modalHtml = html.slice(html.indexOf('<div id="modal" '), html.indexOf('<div id="modal-footer">'));

test('game detail shows at most five tabs to normal users, and the merged parts stay reachable', () => {
  const tabs = [...modalHtml.matchAll(/<button id="modal-tab-([a-z]+)" class="([^"]+)"[^>]*>/g)];
  const standard = tabs.filter(([, , classes]) => !classes.includes('chimera-expert-only')).map(([, name]) => name);
  assert.deepEqual(standard, ['info', 'copies', 'patches', 'saves', 'trophies']);
  assert.match(modalHtml, /id="modal-tab-info"[^>]+data-mwith="media"/);
  assert.match(modalHtml, /id="modal-tab-copies"[^>]+data-mwith="manage"/);
  assert.match(modalHtml, /id="modal-tab-patches"[^>]+data-mwith="cheats"/);
  for (const part of ['media', 'manage', 'cheats']) {
    assert.match(modalHtml, new RegExp(`id="mpanel-${part}" class="modal-panel modal-subpanel" role="region" aria-labelledby="modal-heading-${part}" hidden`));
    assert.match(modalHtml, new RegExp(`<h3 id="modal-heading-${part}" class="modal-subpanel-title">`));
    assert.match(modalHtml, new RegExp(`id="mtab-${part}-count"`), 'the count badge moves to the section heading');
  }
  const modal = read('src/renderer/modal.js');
  assert.match(modal, /function showModalTab\(tab\)/);
  assert.match(modal, /tab\.dataset\.mwith/);
});

test('game detail repeats no action and keeps its safety gates', () => {
  for (const removed of ['btn-manage-backup-ps5', 'btn-manage-refresh-meta', 'modal-backup-section', 'modal-backup-list']) {
    assert.doesNotMatch(html, new RegExp(removed), removed);
  }
  assert.equal((html.match(/Refresh metadata/g) || []).length, 1);
  assert.equal((modalHtml.match(/Back up/g) || []).length, 0, 'backing up lives only in the footer');
  const manage = read('renderer/modules/manage.js');
  assert.match(manage, /showExactConfirmation\([\s\S]*'VERWIJDER VAN PS5'/, 'removing from the PS5 keeps its exact confirmation');
  assert.doesNotMatch(manage + read('src/renderer/connection.js'), /btn-manage-backup-ps5|btn-manage-refresh-meta|modal-backup-list/);
  // 2026-11-11 owner: a PS5 game showed "Create PS5 .pkg" next to "Create .pkg". Only the main
  // install button offers the pkg action; the dedicated workspace button never shows on game detail.
  const modal = read('src/renderer/modal.js');
  assert.deepEqual(modal.match(/btn-modal-ps5-native-packages'\)\.hidden = [^;]+;/g), ["btn-modal-ps5-native-packages').hidden = true;", "btn-modal-ps5-native-packages').hidden = true;"]);
});

test('the main action follows the state of the game', () => {
  assert.equal(workspace.mainAction({ installed: true, localCopy: false, canInstall: false }), 'backup');
  assert.equal(workspace.mainAction({ installed: false, localCopy: true, canInstall: true }), 'install');
  assert.equal(workspace.mainAction({ installed: false, localCopy: true, canInstall: false }), 'install', 'a copy waits for the PS5, still the next step');
  assert.equal(workspace.mainAction({ installed: false, localCopy: false, canInstall: true }), 'install', 'a package can be installed');
  assert.equal(workspace.mainAction({ installed: true, localCopy: true, canInstall: true }), 'updates');
  assert.equal(workspace.mainAction({ installed: false, localCopy: false, canInstall: false }), null);
  const modal = read('src/renderer/modal.js');
  assert.match(modal, /function applyMainAction\(/);
  assert.match(modal, /classList\.toggle\('btn-accent', name === action\)/);
  const footer = html.slice(html.indexOf('<div id="modal-footer">'), html.indexOf('<div id="modal-footer">') + 2400);
  for (const id of ['btn-modal-backup', 'btn-modal-install', 'btn-modal-ps4-packages', 'btn-modal-ps5-native-packages']) {
    assert.match(footer, new RegExp(`id="${id}" class="btn"`), `${id} is plain until it is the main action`);
  }
});

test('raw PS5 paths on game detail are expert-only', () => {
  assert.match(modalHtml, /<div class="manage-section chimera-expert-only" id="manage-transfer-section">/);
  assert.match(modalHtml, /<span class="manage-loc-path-wrap chimera-expert-only">/);
  assert.match(modalHtml, /data-i18n="gameDetail\.locationKnown"/);
  const modal = read('src/renderer/modal.js');
  assert.match(modal, /const expert = document\.body\.classList\.contains\('chimera-expert-mode'\)/);
  assert.match(modal, /REPEATED_INFO_ROWS = new Set\(\['Size', 'Version', 'Installed', 'Local Copy'\]\), EXPERT_INFO_ROWS = new Set\(\['FTP Path', 'Content ID', 'Publisher ID'\]\)/);
});

const cheat = (version, processName, extra = {}) => ({ filename: `PPSA01234_${version}.json`, cusa_id: 'PPSA01234', version, data: JSON.stringify({ name: 'Game', version, process: processName, mods: [{ name: 'Infinite health', type: 'checkbox' }], ...extra }) });

test('cheats match exactly on title, version and process, and name the nearest version', () => {
  const files = [cheat('01.000', 'eboot.bin'), cheat('01.020', 'eboot.bin'), cheat('02.000', 'eboot.bin')];
  const exact = workspace.cheatMatch(files, '1.02');
  assert.equal(exact.state, 'exact');
  assert.equal(exact.exact.length, 1);
  assert.equal(exact.exact[0].process, 'eboot.bin');
  assert.equal(exact.exact[0].file.version, '01.020');

  const other = workspace.cheatMatch(files, '01.050');
  assert.equal(other.state, 'other-version');
  assert.equal(other.exact.length, 0);
  assert.equal(other.nearest, '1.02');
  assert.equal(other.nearestLabel, '01.020', 'shown as the file writes it');

  const noProcess = workspace.cheatMatch([cheat('01.020', '')], '1.02');
  assert.equal(noProcess.state, 'no-process', 'a file without a process is never an exact match');
  assert.equal(noProcess.exact.length, 0);

  assert.equal(workspace.cheatMatch(files, '').state, 'unknown-version');
  assert.deepEqual(workspace.cheatMatch(files, '').versions, ['1', '1.02', '2']);
  assert.equal(workspace.cheatMatch([], '1.00').state, 'none');
  assert.equal(workspace.cheatMatch([{ version: '1.00', data: '{broken' }], '1.00').state, 'no-process');

  const cheats = read('renderer/modules/cheats.js');
  assert.match(cheats, /chimeraTitleWorkspace\.cheatMatch\(files, game\.version\)/);
  assert.match(cheats, /cheats\.match\.nearest/);
});

test('every new game detail string has English and Dutch text', () => {
  const en = JSON.parse(read('build/lang/en.json')).strings;
  const nl = JSON.parse(read('build/lang/nl.json')).strings;
  for (const key of ['gameDetail.media', 'gameDetail.files', 'gameDetail.cheats', 'gameDetail.locationKnown', 'cheats.match.exact', 'cheats.match.nearest', 'cheats.match.noProcess', 'cheats.match.unknownVersion', 'cheats.match.otherVersions']) {
    assert.ok(en[key], `en ${key}`);
    assert.ok(nl[key], `nl ${key}`);
  }
});

test('the raw-path upload on a backup row is expert-only too', () => {
  assert.match(read('renderer/modules/manage.js'), /manage-btn-upload chimera-expert-only/);
});

// ---- CH-1904 part 2: the other action-first screens ---------------------------------------------
const crypto = require('node:crypto');
const pageHtml = id => { const start = html.indexOf(`<div id="page-${id}" class="page">`); return html.slice(start, html.indexOf('<div id="page-', start + 20)); };
const strings = code => JSON.parse(read(`build/lang/${code}.json`)).strings;

test('Send payloads puts your own payloads and the send action before the catalog', () => {
  const page = pageHtml('jailbreak');
  assert.ok(page.indexOf('id="payload-manager-card"') < page.indexOf('id="payload-update-card"'), 'My payloads comes first');
  assert.ok(page.indexOf('id="payload-sender-section"') < page.indexOf('id="payload-update-card"'), 'sending is above the fold');
  assert.match(strings('en')['payload.library.empty'], /catalog below/);
});

test('Start automatically is about the autoloader; Y2JB and BDJB are separate named tools', () => {
  const page = pageHtml('jailbreak');
  assert.match(page, /<div class="jb-section-title"><span data-i18n="startup\.autoloader\.title">Start automatically<\/span>/);
  assert.match(page, /<span class="autoloader-path-hint chimera-expert-only">\/data\/ps5_autoloader<\/span>/);
  assert.match(page, /<h3 data-i18n="startup\.y2jb\.title">/);
  assert.match(page, /<h3 data-i18n="startup\.bdjb\.title">/);
  assert.ok(page.indexOf('id="payload-autoloader-section"') < page.indexOf('id="y2jb-generator-card"'));
  assert.match(read('src/styles/chimera-system.css'), /#page-jailbreak\[data-route-focus="boot"\] #payload-manager-card > \.card-header\{display:none\}/);
  for (const key of ['startup.autoloader.title', 'startup.autoloader.hint', 'startup.autoloader.save', 'startup.autoloader.files', 'startup.autoloader.sequence', 'startup.autoloader.emptyFiles', 'startup.autoloader.emptySequence', 'startup.autoloader.addDelay', 'startup.y2jb.title', 'startup.bdjb.title']) {
    assert.ok(strings('en')[key], `en ${key}`);
    assert.ok(strings('nl')[key], `nl ${key}`);
  }
});

test('Avatar is one flow with one primary step', () => {
  const page = pageHtml('xavatar');
  assert.equal((page.match(/btn-accent/g) || []).length, 1, 'only the apply step is primary');
  assert.match(page, /id="btn-ps5-profile-apply-avatar" class="btn btn-accent"/);
  assert.match(page, /id="btn-ps5-profile-start-payload" class="btn"/);
  assert.ok(page.indexOf('id="xavatar-drop-zone"') < page.indexOf('class="ps5-profile-recovery"'), 'choosing an image is part of the flow, before recovery');
  assert.match(page, /chimera-expert-only">\/data\/AVATARS/);
  assert.equal(strings('en')['page.xavatar'], 'Avatar');
  assert.equal(strings('nl')['page.xavatar'], 'Avatar');
});

test('Screenshots & video shows the gallery first, upkeep after it', () => {
  const page = pageHtml('media');
  const gallery = page.indexOf('id="media-grid"');
  const upkeep = page.indexOf('<details class="media-maintenance"');
  assert.ok(gallery > 0 && upkeep > gallery, 'the gallery comes before the upkeep');
  for (const id of ['media-save-path', 'media-cache-title', 'media-import-title']) assert.ok(page.indexOf(`id="${id}"`) > upkeep, `${id} sits under upkeep`);
  assert.match(page, /id="btn-media-scan" class="btn btn-accent" data-i18n="media\.scanNew"/);
});

test('Remote Play compares the found chiaki-ng with the newest release and has steps per system', () => {
  const { RECORDS } = require('../../src/services/upstream-register');
  const { DEFAULT_BINDINGS } = require('../../src/services/upstream-binding-registry-service');
  const remote = require('../../src/services/remote-play-service');
  assert.equal(RECORDS.chiakiNg.upstream.version, 'v1.10.1');
  assert.equal(RECORDS.chiakiNg.upstream.revision, 'f30da0aaeb96');
  assert.equal(DEFAULT_BINDINGS.find(item => item.id === 'chiaki-ng').pinnedTag, RECORDS.chiakiNg.runtime.version);
  assert.equal(remote.compareClientVersion('1.10.0', 'v1.10.1'), 'outdated');
  assert.equal(remote.compareClientVersion('v1.10.1', 'v1.10.1'), 'current');
  assert.equal(remote.compareClientVersion('1.11.0', 'v1.10.1'), 'newer');
  assert.equal(remote.compareClientVersion('', 'v1.10.1'), 'unknown');
  assert.equal(remote.compareClientVersion('custom build', 'v1.10.1'), 'unknown');
  const renderer = read('renderer/modules/ecosystem.js');
  assert.match(renderer, /remotePlay\.client\.\$\{comparison\.state\}/);
  assert.match(renderer, /remote-play-setup-steps/);
});

function remoteFixture() {
  const remote = require('../../src/services/remote-play-service');
  let clock = 10_000;
  const values = new Map([['remotePlay.clientNickname', 'Fixture PS5']]), secretValues = new Map();
  const settings = { get: (key, fallback) => values.has(key) ? values.get(key) : fallback, set: (key, value) => values.set(key, value) };
  const secrets = { has: key => secretValues.has(key), get: key => secretValues.get(key) || '', set: (key, value) => value ? secretValues.set(key, value) : secretValues.delete(key) };
  const service = remote.createRemotePlayService({ settings, secrets, now: () => clock, publicOrigin: 'https://chimera.example.test' });
  const pairing = service.pairWorker({ label: 'Fixture PC' });
  const enrollment = service.handleWorkerRequest(`${remote.WORKER_API_PREFIX}/enroll`, { workerId: pairing.worker.id, enrollmentToken: pairing.config.enrollmentToken });
  const poll = version => service.handleWorkerRequest(`${remote.WORKER_API_PREFIX}/poll`, remote.createWorkerRequestEnvelope({
    workerId: pairing.worker.id, key: enrollment.pairingKey, path: `${remote.WORKER_API_PREFIX}/poll`, timestamp: clock, nonce: crypto.randomBytes(16).toString('hex'),
    payload: { status: { version: '1.1.0', platform: 'win32/x64', hostname: 'fixture-pc', client: { installed: true, version, executable: 'chiaki.exe', managed: true }, registeredHosts: ['Fixture PS5'], session: { active: false } } },
  }));
  return { service, workerId: pairing.worker.id, poll, advance: ms => { clock += ms; } };
}

test('Remote Play simulator: the comparison follows the helper online and offline', () => {
  const sim = remoteFixture();
  let companion = sim.service.companion();
  assert.equal(companion.client.latest.version, 'v1.10.1');
  assert.deepEqual(companion.client.setup.map(item => item.id), ['windows', 'macos', 'linux']);
  for (const item of companion.client.setup) assert.ok(item.steps.length >= 3, item.id);
  assert.equal(companion.client.comparison[sim.workerId].state, 'offline', 'a helper that never reported is not compared');
  sim.poll('1.10.0');
  companion = sim.service.companion();
  assert.equal(companion.client.comparison[sim.workerId].state, 'outdated');
  assert.equal(companion.client.comparison[sim.workerId].found, '1.10.0');
  sim.poll('1.10.1');
  assert.equal(sim.service.companion().client.comparison[sim.workerId].state, 'current');
  sim.advance(10 * 60_000);
  assert.equal(sim.service.status().workers[0].online, false);
  assert.equal(sim.service.companion().client.comparison[sim.workerId].state, 'offline', 'an offline helper says so instead of an old answer');
});

test('every new action-first string has English and Dutch text', () => {
  for (const key of ['media.scanNew', 'media.maintenance', 'remotePlay.client.current', 'remotePlay.client.outdated', 'remotePlay.client.newer', 'remotePlay.client.unknown', 'remotePlay.client.offline', 'remotePlay.setup.title', 'avatar.chooseImage']) {
    assert.ok(strings('en')[key], `en ${key}`);
    assert.ok(strings('nl')[key], `nl ${key}`);
  }
});

test('trophy simulator: a PS5 that goes offline makes the exact-one unlock unavailable and writes nothing', async () => {
  const { createPs5UdsTrophyUnlockService } = require('../../src/services/ps5-uds-trophy-unlock-service');
  const calls = { backups: 0, requests: 0 };
  const build = online => createPs5UdsTrophyUnlockService({
    requireReview: false,
    ftp: { isConnected: () => online },
    settings: { get: (key, fallback) => ({ 'trophy.ps5.udsContract': 'sonic-allfw-text-v1', 'trophy.ps5.kstuffTrophyCompatibility': 'external-daemon-safe' })[key] ?? fallback, set() {} },
    paths: { root: '/fixture', cache: '/fixture' },
    qualifiedAdapter: { contractId: 'sonic-allfw-text-v1', payloadSha256: 'a'.repeat(64), verifyPayload: async () => ({ sha256: 'a'.repeat(64) }), backupState: async () => { calls.backups += 1; return { manifestSha256: 'b'.repeat(64) }; }, restoreState: async () => ({ restored: true }) },
    foregroundProvider: { query: async () => online ? { online: true, foregroundVerified: true, foreground: { pid: 4321, titleId: 'PPSA12345' } } : { online: false, foregroundVerified: false, foreground: null } },
    catalogProvider: { catalog: async () => ({ available: online, titleId: 'PPSA12345', counts: { total: 1, earned: 0, locked: 1, unknown: 0 }, trophies: [{ id: 0, groupId: 0, grade: 'bronze', earned: false, earnedDateTime: null }] }) },
    payloadManager: {
      probe: async () => { if (!online) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); return { inventory: { payloads: [{ filename: 'trophy_unlocker_allfw.elf', path: '/data/trophy_unlocker_allfw.elf' }] } }; },
      request: async () => { calls.requests += 1; return {}; },
      launchPreflight: async () => ({ conflict: false, supported: true }),
    },
  });
  assert.equal((await build(true).status()).available, true, 'online: the simulator is ready');
  const offline = await build(false).status();
  assert.equal(offline.available, false, 'offline: not available');
  assert.ok(offline.reasonCode, 'offline: says why');
  assert.equal(calls.backups, 0);
  assert.equal(calls.requests, 0);
});
