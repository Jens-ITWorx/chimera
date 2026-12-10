'use strict';

const { L } = require('../core/localized-message');

// One register per component (CH-1938). Each record keeps four separate answers, each with its own
// source, revision and date, because they are different questions:
//   runtime    what Chimera itself runs, bundles or builds against (a pin);
//   reviewed   the newest version whose contract Chimera has read and accepts;
//   upstream   the newest release seen at the source, which is metadata, never permission;
//   onConsole  what was seen on the owner's console, with how it was seen.
// Other modules read from here; test/server/ch-1938-upstream-register.test.js fails when a module
// keeps its own differing number.

const REGISTER_CHECKED_AT = '2026-11-06';
// After this many days without a fresh upstream check a record shows as out of date.
const STALE_AFTER_DAYS = 30;

// date: for runtime and reviewed, the day the value entered Chimera's code (git log -S); for upstream, the
// release date, with checkedAt as the day it was read; for onConsole, the day it was seen.
const entry = (version, revision, date, source, extra = {}) => Object.freeze({ version, revision, date, source, ...extra });
const gh = repository => `https://github.com/${repository}/releases`;

const RECORDS = Object.freeze({
  ps5Upload: Object.freeze({
    name: 'ps5upload', repository: 'phantomptr/ps5upload', catalogId: null,
    runtime: entry('5.4.19', 'ec0e5c4e95520f2dc26c226a909dc5a95e385f41', '2026-08-24', 'src/services/ps5upload-runtime-service.js'),
    reviewed: entry('v8.8.1', 'd00082d374f5', '2026-10-29', gh('phantomptr/ps5upload'), { scope: 'documentation and API read for the fPKG pipeline; not the runtime pin' }),
    upstream: entry('v11.2.3', '09ef629a24ea', '2026-11-05', gh('phantomptr/ps5upload'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: entry(null, null, '2026-11-05', 'primary autoload lists ps5upload.elf without a version', { file: 'ps5upload.elf' }),
    note: 'The 11.x line speaks a different management protocol (AVA1 on 9120). Moving the pin needs CH-1940 and the owner\'s choice B2.',
  }),
  payloadManager: Object.freeze({
    name: 'Payload Manager (pldmgr)', repository: 'itsPLK/ps5-payload-manager', aliases: ['itsPLK/pldmgr'], catalogId: 'payload-manager',
    runtime: entry('0.5.1', 'eaa2d0a', '2026-11-02', 'src/services/payload-runtime-service.js', { scope: 'update and recovery contract' }),
    reviewed: entry('0.5.1', 'eaa2d0a', '2026-11-02', gh('itsPLK/ps5-payload-manager')),
    upstream: entry('v0.6.3', '3f881e8e569e', '2026-10-19', gh('itsPLK/ps5-payload-manager'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: entry('0.5.1', null, '2026-11-05', 'manager API on the owner console; the primary autoload starts pldmgr_v0.4.2.elf', { file: 'pldmgr_v0.4.2.elf' }),
    note: 'The project now calls itself pldmgr and names its files pldmgr_v*.elf; itsPLK/pldmgr redirects to itsPLK/ps5-payload-manager.',
  }),
  y2jbAutoloader: Object.freeze({
    name: 'Y2JB autoloader', repository: 'itsPLK/ps5-y2jb-autoloader', catalogId: null,
    runtime: entry('v0.9', null, '2026-08-11', 'src/services/upstream-binding-registry-service.js', { scope: 'watch pin' }),
    reviewed: entry('v1.1.0-ba879c8', 'ba879c8609f0', '2026-11-05', 'https://github.com/itsPLK/ps5-y2jb-autoloader', { scope: 'firmware and YouTube ranges in the README' }),
    upstream: entry('v1.1.0-ba879c8', 'ba879c8609f0', '2026-10-28', gh('itsPLK/ps5-y2jb-autoloader'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  y2jb: Object.freeze({
    name: 'Y2JB', repository: 'Gezine/Y2JB', catalogId: null,
    runtime: null,
    reviewed: entry('1.6', '0dbbf4e7e020', '2026-11-05', 'https://github.com/Gezine/Y2JB'),
    upstream: entry('1.6', '0dbbf4e7e020', '2026-06-09', gh('Gezine/Y2JB'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  payloadSdk: Object.freeze({
    name: 'PS5 payload SDK', repository: 'ps5-payload-dev/sdk', catalogId: 'payload-sdk',
    runtime: entry('0.41', null, '2026-09-28', 'Dockerfile build input', { sha256: 'ebfb0acb5260511951a80e17db41650c62d20a8caf8659a230b928dc85005984' }),
    reviewed: entry('0.43', 'd9c9519', '2026-09-28', gh('ps5-payload-dev/sdk')),
    upstream: entry('v0.45', 'a7685ce8e97c', '2026-10-21', gh('ps5-payload-dev/sdk'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  elfldr: Object.freeze({
    name: 'ELF Loader', repository: 'ps5-payload-dev/elfldr', catalogId: 'elfldr',
    runtime: null,
    reviewed: entry('0.26', null, '2026-09-28', gh('ps5-payload-dev/elfldr')),
    upstream: entry('v0.27', '2a8da002e529', '2026-10-21', gh('ps5-payload-dev/elfldr'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: entry('v0.27', null, '2026-11-05', 'Payload Manager store, updated by Chimera with a backup', { file: 'elfldr_v0.27.elf' }),
  }),
  shadowMountPlus: Object.freeze({
    name: 'ShadowMountPlus', repository: 'drakmor/ShadowMountPlus', catalogId: 'shadowmount',
    runtime: null,
    reviewed: entry('1.7beta10', 'a8e400487eff', '2026-10-29', 'https://github.com/drakmor/ShadowMountPlus/blob/main/docs/api.md'),
    upstream: entry('1.7beta11', '30c5a2b791ad', '2026-10-29', gh('drakmor/ShadowMountPlus'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: entry('1.7beta11', null, '2026-11-05', 'ShadowMountPlus API version on the owner console', { file: 'shadowmountplus-v1.7beta11.elf' }),
  }),
  kstuffLite: Object.freeze({
    name: 'kstuff-lite', repository: 'EchoStretch/kstuff-lite', catalogId: 'kstuff-lite',
    runtime: null,
    reviewed: entry('v1.11', '85fb88a526e5', '2026-10-29', gh('EchoStretch/kstuff-lite'), { firmwareThrough: '13.60', fpkgReportedThrough: '11.60' }),
    upstream: entry('v1.11', '85fb88a526e5', '2026-09-20', gh('EchoStretch/kstuff-lite'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: entry('1.13-fpkg-dr-test5', null, '2026-11-05', 'primary autoload on the owner console', { file: 'kstuff_v1.13-fpkg-dr-test5.elf', sourceAttested: false }),
    note: 'The console runs a test build without proven source; the owner decides about it (B3).',
  }),
  etaHen: Object.freeze({
    name: 'etaHEN', repository: 'etaHEN/etaHEN', catalogId: 'etahen',
    runtime: null,
    reviewed: entry('2.5B', '5061a85312eb', '2026-09-28', gh('etaHEN/etaHEN')),
    upstream: entry('2.5B', '5061a85312eb', '2025-12-25', gh('etaHEN/etaHEN'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: entry('2.5B', null, '2026-11-05', 'Payload Manager store file etaHEN_2.5B.bin', { file: 'etaHEN_2.5B.bin', conflict: 'BLOCKERS.md recorded 2.6B on 2026-10-29' }),
  }),
  pkgManager: Object.freeze({
    name: 'PS5 PKG Manager', repository: 'itsPLK/ps5-pkg-manager', catalogId: null,
    runtime: null,
    reviewed: entry('1.3.0', null, '2026-09-27', gh('itsPLK/ps5-pkg-manager'), { scope: 'detection only' }),
    upstream: entry('v1.5.1', '914311f945d1', '2026-10-10', gh('itsPLK/ps5-pkg-manager'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  ftpsrv: Object.freeze({
    name: 'ftpsrv', repository: 'ps5-payload-dev/ftpsrv', catalogId: 'ftpsrv',
    runtime: null,
    reviewed: entry('0.21.1', '70f7b8614d3f', '2026-09-28', gh('ps5-payload-dev/ftpsrv')),
    upstream: entry('v0.21.1', '70f7b8614d3f', '2026-08-20', gh('ps5-payload-dev/ftpsrv'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  websrv: Object.freeze({
    name: 'websrv', repository: 'ps5-payload-dev/websrv', catalogId: 'websrv',
    runtime: null,
    reviewed: entry('0.34', null, '2026-09-28', gh('ps5-payload-dev/websrv')),
    upstream: entry('v0.35', '7748df9d2a43', '2026-10-10', gh('ps5-payload-dev/websrv'), { checkedAt: REGISTER_CHECKED_AT, prerelease: true }),
    onConsole: null,
  }),
  garlic: Object.freeze({
    name: 'garlic-savemgr', repository: 'earthonion/garlic-savemgr', catalogId: 'garlic',
    runtime: null,
    reviewed: entry('1.14', '11a29b38f81fa76f7756ea77ed609942c133d0d1', '2026-10-22', gh('earthonion/garlic-savemgr')),
    // beta9 is not flagged prerelease on GitHub, but its tag name says beta: it stays a preview here.
    upstream: entry('v1.15-beta9', 'd04e974c56e2', '2026-11-05', gh('earthonion/garlic-savemgr'), { checkedAt: REGISTER_CHECKED_AT, prerelease: true }),
    onConsole: entry('v1.14', null, '2026-11-05', 'Payload Manager store', { file: 'garlic-savemgr_v1.14.elf' }),
  }),
  appDumper: Object.freeze({
    name: 'PS5 App Dumper', repository: 'EchoStretch/ps5-app-dumper', catalogId: 'ps5-app-dumper',
    runtime: null,
    reviewed: entry('2.10', 'a86754c41dabc5526383b9d0dd67f03f99e6c654', '2026-11-01', gh('EchoStretch/ps5-app-dumper')),
    upstream: entry('v2.10', 'a86754c41dab', '2026-10-03', gh('EchoStretch/ps5-app-dumper'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (scene review 2026-11-06): Plays PS4 fake packages from USB without installing them.
  ps4mount: Object.freeze({
    name: 'ps4mount', repository: 'gasb07/ps4mount', catalogId: 'ps4mount',
    runtime: null,
    reviewed: null,
    upstream: entry('v0.7.3', '807d9e2c3749', '2026-11-05', gh('gasb07/ps4mount'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (scene review 2026-11-06): Starts the autoloader from the home screen (README: firmware 7.00-13.60).
  webkitAutoloader: Object.freeze({
    name: 'WebKit autoloader', repository: 'itsPLK/ps5-webkit-autoloader', catalogId: 'webkit-autoloader',
    runtime: null,
    reviewed: null,
    upstream: entry('v0.6.2', 'c560e789aeaf', '2026-10-28', gh('itsPLK/ps5-webkit-autoloader'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (scene review 2026-11-06): Autoloader entry for firmware 10.20-13.60.
  luaAutoloader: Object.freeze({
    name: 'Lua autoloader', repository: 'itsPLK/ps5-lua-autoloader', catalogId: 'lua-autoloader',
    runtime: null,
    reviewed: null,
    upstream: entry('v1.2.1-c09336b', 'c09336b9c375', '2026-10-29', gh('itsPLK/ps5-lua-autoloader'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (scene review 2026-11-06): Fast FTP and HTTP server; an alternative to ftpsrv.
  zftpd: Object.freeze({
    name: 'zftpd', repository: 'seregonwar/zftpd', catalogId: 'zftpd',
    runtime: null,
    reviewed: null,
    upstream: entry('v1.7.0', '283e673203d9', '2026-10-28', gh('seregonwar/zftpd'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (scene review 2026-11-06): Dump and image toolkit that feeds the ShadowMountPlus image route.
  dumpForge: Object.freeze({
    name: 'ps5-dump-forge', repository: 'quer3q/ps5-dump-forge', catalogId: 'dump-forge',
    runtime: null,
    reviewed: null,
    upstream: entry('v0.5.3', 'ae4e7ded9f27', '2026-11-05', gh('quer3q/ps5-dump-forge'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (scene review 2026-11-06): Read-only Prometheus metrics from the PS5.
  ps5Exporter: Object.freeze({
    name: 'ps5-exporter', repository: 'Marice/ps5-exporter', catalogId: 'ps5-exporter',
    runtime: null,
    reviewed: null,
    upstream: entry('v0.3.1', '0a66cdf66ae0', '2026-10-19', gh('Marice/ps5-exporter'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): PC scripts that remove a downloaded system update and block the update servers; no releases, read from the default branch.
  ps5FirmwarePin: Object.freeze({
    name: 'ps5-firmware-pin', repository: 'lvndry/ps5-firmware-pin', catalogId: 'ps5-firmware-pin',
    runtime: null,
    reviewed: null,
    upstream: entry('main@e9b812a', 'e9b812a60489', '2026-10-23', 'https://github.com/lvndry/ps5-firmware-pin/commits', { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): Keeps the YouTube app, the Y2JB entry point, from updating.
  youtubeUpdateBlocker: Object.freeze({
    name: 'ps5-youtube-update-blocker', repository: 'Forte500/ps5-youtube-update-blocker', catalogId: 'ps5-youtube-update-blocker',
    runtime: null,
    reviewed: null,
    upstream: entry('v1.0', '38b970302dbf', '2026-11-01', gh('Forte500/ps5-youtube-update-blocker'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): Finds official game updates that match the console firmware.
  patchDl: Object.freeze({
    name: 'PatchDL', repository: 'knutwurst/ps5-patchdl', catalogId: 'ps5-patchdl',
    runtime: null,
    reviewed: null,
    upstream: entry('v0.3.12', '8a281f07dc91', '2026-11-02', gh('knutwurst/ps5-patchdl'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): Custom fan curve with a web panel.
  breeze: Object.freeze({
    name: 'Breeze', repository: 'MiladRTX/Breeze', catalogId: 'breeze',
    runtime: null,
    reviewed: null,
    upstream: entry('v1.9.1', '63be456ffd40', '2026-10-26', gh('MiladRTX/Breeze'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): Syncthing on the PS5.
  syncps5: Object.freeze({
    name: 'syncps5', repository: 'heydemoura/syncps5', catalogId: 'syncps5',
    runtime: null,
    reviewed: null,
    upstream: entry('v0.2.0', 'f1ee21fdc81a', '2026-10-08', gh('heydemoura/syncps5'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): The PS5 as a Home Assistant device; needs ps5-exporter.
  ps5HomeAssistant: Object.freeze({
    name: 'ps5-homeassistant', repository: 'Marice/ps5-homeassistant', catalogId: 'ps5-homeassistant',
    runtime: null,
    reviewed: null,
    upstream: entry('v0.3.0', '5786ef5de427', '2026-10-23', gh('Marice/ps5-homeassistant'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): Play time per game, a possible read-only source.
  playTime: Object.freeze({
    name: 'PlayTime', repository: 'ghost1372/PlayTime', catalogId: 'playtime',
    runtime: null,
    reviewed: null,
    upstream: entry('v1.0.0', '31229561790f', '2026-10-23', gh('ghost1372/PlayTime'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): Turns off continuous gameplay recording.
  hush: Object.freeze({
    name: 'hush', repository: 'disco-trooper/hush', catalogId: 'hush',
    runtime: null,
    reviewed: null,
    upstream: entry('v1.1.1', 'cbff691dcd0b', '2026-11-03', gh('disco-trooper/hush'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): Controller front end for the Payload Manager.
  payloader: Object.freeze({
    name: 'PayLoader', repository: 'Marice/ps5-payloader', catalogId: 'ps5-payloader',
    runtime: null,
    reviewed: null,
    upstream: entry('v00.001.002', 'd9d748471b39', '2026-11-03', gh('Marice/ps5-payloader'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // CH-1904/R10: Remote Play stays an external client; Chimera compares what the helper found with this.
  chiakiNg: Object.freeze({
    name: 'chiaki-ng', repository: 'chiaki-ng/chiaki-ng', aliases: ['streetpea/chiaki-ng'], catalogId: 'chiaki-ng',
    runtime: entry('v1.10.0', '0c4a45df0cae', '2026-08-11', 'src/services/upstream-binding-registry-service.js', { scope: 'release the Chimera helper installs' }),
    reviewed: entry('v1.10.1', 'f30da0aaeb96', '2026-11-05', 'src/services/upstream-register.js', { scope: 'release read for R10; the command line is not checked' }),
    upstream: entry('v1.10.1', 'f30da0aaeb96', '2026-11-03', gh('chiaki-ng/chiaki-ng'), { checkedAt: '2026-11-09' }),
    onConsole: null,
    note: 'Runs on the computer, not on the PS5. The 1.10.1 tag commit was read with git ls-remote on 2026-11-09.',
  }),
  // Watch only (homebrew review 2026-11-06): Remote Play without a PSN sign-in.
  orbitPlay: Object.freeze({
    name: 'Orbit Play', repository: 'saawant12/orbit-play-ps5', catalogId: 'orbit-play',
    runtime: null,
    reviewed: null,
    upstream: entry('v0.7.0', 'd652ccdb60cb', '2026-11-02', gh('saawant12/orbit-play-ps5'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): A web browser as a native title.
  prosperoWeb: Object.freeze({
    name: 'ProsperoWeb', repository: 'kvaps/ProsperoWeb', catalogId: 'prosperoweb',
    runtime: null,
    reviewed: null,
    upstream: entry('v0.2.1', '8cfe29c3cbd7', '2026-11-02', gh('kvaps/ProsperoWeb'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
  // Watch only (homebrew review 2026-11-06): Plays and copies games from a network share.
  nasbridge: Object.freeze({
    name: 'nasbridge-ps5', repository: 'J7mbo/nasbridge-ps5', catalogId: 'nasbridge-ps5',
    runtime: null,
    reviewed: null,
    upstream: entry('v0.6.0', '3bdde17405c8', '2026-10-25', gh('J7mbo/nasbridge-ps5'), { checkedAt: REGISTER_CHECKED_AT }),
    onConsole: null,
  }),
});

const DAY = 24 * 60 * 60 * 1000;
const plain = value => String(value || '').trim().replace(/^v\.?/i, '');

function isStale(record, now = Date.now(), days = STALE_AFTER_DAYS) {
  const checked = Date.parse(record?.upstream?.checkedAt || '');
  return !Number.isFinite(checked) || now - checked > days * DAY;
}

// A short, plain line for the component catalog.
function summary(record, now = Date.now()) {
  if (!record) return '';
  const parts = [];
  if (record.runtime?.version) parts.push(L(`Chimera runs ${record.runtime.version}`, `Chimera draait ${record.runtime.version}`));
  if (record.reviewed?.version && plain(record.reviewed.version) !== plain(record.runtime?.version)) parts.push(L(`checked ${record.reviewed.version}`, `nagekeken ${record.reviewed.version}`));
  if (record.upstream?.version) parts.push(L(`newest ${record.upstream.version}`, `nieuwste ${record.upstream.version}`));
  if (record.onConsole?.version) parts.push(L(`on your PS5 ${record.onConsole.version}`, `op je PS5 ${record.onConsole.version}`));
  const line = parts.join(' · ');
  return isStale(record, now)
    ? `${line} · ${L(`this check is older than ${STALE_AFTER_DAYS} days`, `deze controle is ouder dan ${STALE_AFTER_DAYS} dagen`)}`
    : `${line} · ${L(`checked ${record.upstream?.checkedAt || 'never'}`, `gecontroleerd ${record.upstream?.checkedAt || 'nooit'}`)}`;
}

function byCatalogId(id) {
  return Object.values(RECORDS).find(record => record.catalogId === id) || null;
}

function snapshot(now = Date.now()) {
  return {
    checkedAt: REGISTER_CHECKED_AT, staleAfterDays: STALE_AFTER_DAYS,
    records: Object.fromEntries(Object.entries(RECORDS).map(([id, record]) => [id, { ...record, stale: isStale(record, now), summary: summary(record, now) }])),
  };
}

module.exports = { RECORDS, REGISTER_CHECKED_AT, STALE_AFTER_DAYS, isStale, summary, byCatalogId, snapshot };
