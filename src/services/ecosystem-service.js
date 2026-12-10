'use strict';
const { compareVersions: sharedCompareVersions } = require('../core/version-compare');
const { createComponentReleaseRefresher } = require('./component-release-refresh');
const { L } = require('../core/localized-message');
const { createLogTail } = require('../core/log-tail');

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const nodeFetch = require('node-fetch');
const JSZip = require('jszip');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { crc32 } = require('node:zlib');
const { readZipEntryBounded } = require('../server/zip-limits');
const { atomicWrite } = require('../persistence/settings-store');
const { AsyncLocalStorage } = require('node:async_hooks');
const { garlicIdentity } = require('./garlic-contract');
const upstreamRegister = require('./upstream-register');
const { NATIVE_RECIPES, normalizeRelease, selectRelease, releaseRules } = require('./homebrew-release-policy');
const { createPs5ErrorHistoryReader } = require('./ps5-error-history-reader');
const { createBoundedConsoleReader } = require('./ps5-native-io');

const COMPONENTS = Object.freeze([
  { id: 'etahen', name: 'etaHEN', kind: 'hen', platform: 'ps5', repo: 'etaHEN/etaHEN', trust: 'official', risk: 'normal', installPath: '/data/etaHEN', ports: [1337, 9021, 9081], dependencies: [] },
  { id: 'elfldr', name: 'ELF Loader', kind: 'daemon', platform: 'ps5', repo: 'ps5-payload-dev/elfldr', trust: 'official', risk: 'normal', port: 9021, dependencies: [] },
  { id: 'payload-manager', name: 'Payload Manager (pldmgr)', kind: 'manager', platform: 'ps5', repo: 'itsPLK/ps5-payload-manager', trust: 'official', risk: 'normal', port: 8084, dependencies: ['elfldr'] },
  { id: 'ps5debug-ng', name: 'ps5debug-NG', kind: 'debugger', platform: 'ps5', repo: 'Pharaoh2k/ps5debug-NG', trust: 'official', risk: 'expert', port: 744, dependencies: ['elfldr'] },
  { id: 'kexp', name: 'itsPLK Kernel Exploit', kind: 'kernel', platform: 'ps5', repo: 'itsPLK/ps5-kexp', trust: 'official', risk: 'expert', dependencies: [] },
  { id: 'websrv', name: 'PS5 websrv', kind: 'daemon', platform: 'ps5', repo: 'ps5-payload-dev/websrv', trust: 'official', risk: 'normal', port: 8080, dependencies: ['elfldr'] },
  { id: 'pacbrew', name: 'PacBrew Repository', kind: 'catalog', platform: 'ps5', repo: 'ps5-payload-dev/pacbrew-repo', trust: 'official', risk: 'normal', dependencies: [] },
  { id: 'ps5-linux-loader', name: 'PS5 Linux Loader', kind: 'experimental-os', platform: 'ps5', repo: 'ps5-linux/ps5-linux-loader', trust: 'official', risk: 'expert', dependencies: [] },
  { id: 'ps5-linux-image', name: 'PS5 Linux Image', kind: 'experimental-os', platform: 'ps5', repo: 'ps5-linux/ps5-linux-image', trust: 'official', risk: 'expert', dependencies: ['ps5-linux-loader'] },
  { id: 'ps5-linux-patches', name: 'PS5 Linux Patches', kind: 'experimental-os', platform: 'ps5', repo: 'ps5-linux/ps5-linux-patches', trust: 'official', risk: 'expert', dependencies: ['ps5-linux-loader'] },
  { id: 'ezremote-client', name: 'ezRemote Client', kind: 'homebrew', platform: 'ps5', repo: 'cy33hc/ps5-ezremote-client', trust: 'official', risk: 'normal', port: 9090, dependencies: ['websrv'] },
  { id: 'ezremote-server', name: 'ezRemote Server', kind: 'daemon', platform: 'ps5', repo: 'cy33hc/ps5-ezremote-server', trust: 'official', risk: 'normal', dependencies: ['elfldr'] },
  { id: 'ftpsrv', name: 'FTP Server', kind: 'daemon', platform: 'ps4-ps5', repo: 'ps5-payload-dev/ftpsrv', trust: 'official', risk: 'normal', port: 2121, dependencies: ['elfldr'] },
  { id: 'klogsrv', name: 'Kernel Log Server', kind: 'daemon', platform: 'ps4-ps5', repo: 'ps5-payload-dev/klogsrv', trust: 'official', risk: 'advanced', port: 3232, dependencies: ['elfldr'] },
  { id: 'gdbsrv', name: 'GDB Server', kind: 'expert', platform: 'ps4-ps5', repo: 'ps5-payload-dev/gdbsrv', trust: 'official', risk: 'expert', dependencies: ['elfldr'] },
  { id: 'shsrv', name: 'Shell Server', kind: 'expert', platform: 'ps5', repo: 'ps5-payload-dev/shsrv', trust: 'official', risk: 'expert', port: 2323, dependencies: ['elfldr'] },
  { id: 'garlic', name: 'Garlic Save Manager', kind: 'daemon', platform: 'ps5', repo: 'earthonion/garlic-savemgr', trust: 'official', risk: 'normal', port: 8082, dependencies: ['elfldr'] },
  { id: 'system-state', name: 'System State Manager', kind: 'daemon', platform: 'ps5', repo: 'StonedModder/PS5-SystemStateManager', trust: 'official', risk: 'advanced', port: 9112, dependencies: ['elfldr'] },
  { id: 'shadowmount', name: 'ShadowMountPlus', kind: 'plugin', platform: 'ps5', repo: 'drakmor/ShadowMountPlus', trust: 'official', risk: 'advanced', dependencies: [] },
  { id: 'kstuff-lite', name: 'kstuff-lite', kind: 'kernel', platform: 'ps5', repo: 'EchoStretch/kstuff-lite', trust: 'official', risk: 'expert', dependencies: [] },
  { id: 'shadps4', name: 'shadPS4', kind: 'emulator', platform: 'desktop-mobile', repo: 'shadps4-emu/shadPS4', trust: 'official', risk: 'advanced', dependencies: [] },
  { id: 'etahen-plugins', name: 'etaHEN Plugins SDK', kind: 'plugin-catalog', platform: 'ps5', repo: 'etaHEN/etaHEN-Plugins', trust: 'official', risk: 'advanced', dependencies: ['etahen'] },
  { id: 'itemzflow', name: 'Itemzflow', kind: 'homebrew', platform: 'ps4-ps5', repo: 'LightningMods/Itemzflow', trust: 'official', risk: 'normal', dependencies: ['etahen'] },
  { id: 'ps5-cheats', name: 'etaHEN PS5 Cheats', kind: 'database', platform: 'ps5', repo: 'etaHEN/PS5_Cheats', trust: 'official', risk: 'advanced', dependencies: ['etahen'] },
  { id: 'goldhen-cheats', name: 'GoldHEN Cheats', kind: 'database', platform: 'ps4', repo: 'GoldHEN/GoldHEN_Cheat_Repository', trust: 'official', risk: 'advanced', dependencies: [] },
  { id: 'ps-game-patch', name: 'PS4/PS5 Game Patches', kind: 'database', platform: 'ps4-ps5', repo: 'illusionyy/PS-Game-Patch', trust: 'official', risk: 'advanced', dependencies: [] },
  { id: 'chiaki-ng', name: 'chiaki-ng Remote Play Client', kind: 'client-companion', platform: 'desktop-mobile', repo: 'chiaki-ng/chiaki-ng', repoAliases: ['streetpea/chiaki-ng'], trust: 'official', risk: 'normal', dependencies: [] },
  { id: 'fetchpkg', name: 'Official Package Fetcher', kind: 'download-tool', platform: 'ps4-ps5', repo: 'ps5-payload-dev/fetchpkg', trust: 'official', risk: 'advanced', dependencies: ['shsrv', 'ftpsrv'] },
  { id: 'linkdev', name: 'PS5 Link Device', kind: 'remote-play-helper', platform: 'ps5', repo: 'ps5-payload-dev/linkdev', trust: 'official', risk: 'advanced', dependencies: ['websrv', 'offact'] },
  { id: 'offact', name: 'PS5 Offline Account Activation', kind: 'account-tool', platform: 'ps5', repo: 'ps5-payload-dev/offact', trust: 'official', risk: 'expert', dependencies: ['websrv'] },
  { id: 'regdump', name: 'PS5 Registry Dumper', kind: 'diagnostic', platform: 'ps5', repo: 'ps5-payload-dev/regdump', trust: 'official', risk: 'expert', dependencies: ['elfldr'] },
  { id: 'payload-sdk', name: 'PS5 Payload SDK', kind: 'toolchain', platform: 'build-host', repo: 'ps5-payload-dev/sdk', trust: 'official', risk: 'advanced', dependencies: [] },
  { id: 'ps5-app-dumper', name: 'PS5 App Dumper', kind: 'dump-tool', platform: 'ps5', repo: 'EchoStretch/ps5-app-dumper', trust: 'official', risk: 'advanced', dependencies: ['etahen'] },
  { id: 'ps4mount', name: 'ps4mount', kind: 'mount-tool', platform: 'ps5', repo: 'gasb07/ps4mount', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'webkit-autoloader', name: 'WebKit autoloader', kind: 'loader', platform: 'ps5', repo: 'itsPLK/ps5-webkit-autoloader', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'lua-autoloader', name: 'Lua autoloader', kind: 'loader', platform: 'ps5', repo: 'itsPLK/ps5-lua-autoloader', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'zftpd', name: 'zftpd', kind: 'daemon', platform: 'ps5', repo: 'seregonwar/zftpd', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'dump-forge', name: 'ps5-dump-forge', kind: 'dump-tool', platform: 'ps5', repo: 'quer3q/ps5-dump-forge', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'ps5-exporter', name: 'ps5-exporter', kind: 'daemon', platform: 'ps5', repo: 'Marice/ps5-exporter', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'ps5-firmware-pin', name: 'ps5-firmware-pin', kind: 'client-companion', platform: 'desktop-mobile', repo: 'lvndry/ps5-firmware-pin', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'ps5-youtube-update-blocker', name: 'ps5-youtube-update-blocker', kind: 'homebrew', platform: 'ps5', repo: 'Forte500/ps5-youtube-update-blocker', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'ps5-patchdl', name: 'PatchDL', kind: 'download-tool', platform: 'ps5', repo: 'knutwurst/ps5-patchdl', trust: 'community', risk: 'advanced', port: 12880, optional: true, automaticStart: false, watchOnly: true },
  { id: 'breeze', name: 'Breeze', kind: 'daemon', platform: 'ps5', repo: 'MiladRTX/Breeze', trust: 'community', risk: 'advanced', port: 2878, optional: true, automaticStart: false, watchOnly: true },
  { id: 'syncps5', name: 'syncps5', kind: 'daemon', platform: 'ps5', repo: 'heydemoura/syncps5', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'ps5-homeassistant', name: 'ps5-homeassistant', kind: 'daemon', platform: 'ps5', repo: 'Marice/ps5-homeassistant', trust: 'community', risk: 'advanced', dependencies: ['ps5-exporter'], optional: true, automaticStart: false, watchOnly: true },
  { id: 'playtime', name: 'PlayTime', kind: 'homebrew', platform: 'ps5', repo: 'ghost1372/PlayTime', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'hush', name: 'hush', kind: 'homebrew', platform: 'ps5', repo: 'disco-trooper/hush', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'ps5-payloader', name: 'PayLoader', kind: 'homebrew', platform: 'ps5', repo: 'Marice/ps5-payloader', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'orbit-play', name: 'Orbit Play', kind: 'client-companion', platform: 'desktop-mobile', repo: 'saawant12/orbit-play-ps5', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'prosperoweb', name: 'ProsperoWeb', kind: 'homebrew', platform: 'ps5', repo: 'kvaps/ProsperoWeb', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'nasbridge-ps5', name: 'nasbridge-ps5', kind: 'homebrew', platform: 'ps5', repo: 'J7mbo/nasbridge-ps5', trust: 'community', risk: 'advanced', optional: true, automaticStart: false, watchOnly: true },
  { id: 'hearbridge', name: 'HearBridge', reviewedTag: 'v1.4.0', sourceRevision: '12a695b259cc92582e9928aa0780fc964c750877', capabilities: ['bluetooth-audio', 'typed-audio-controls'], kind: 'audio-tool', platform: 'ps5', repo: 'X-F1REBALL-X/HearBridge-PS5', trust: 'official', risk: 'advanced', port: 8090, optional: true, automaticStart: false, dependencies: ['elfldr'] },
  { id: 'game-compressor', name: 'Game Compressor', reviewedTag: 'v1.0.4', sourceRevision: '5a040799eed7a8355ae9194608f353717b6634d5', capabilities: ['compression-discovery', 'validation-discovery'], mutationEligible: false, kind: 'storage-tool', platform: 'ps5', repo: 'juma-sayeh/PS5-Game-Compressor', trust: 'official', risk: 'expert', port: 5910, optional: true, automaticStart: false, dependencies: ['shadowmount'] },
  { id: 'prospero-mgr', name: 'ProsperoMgr', referenceRevision: '89987cacc20c236b4318a3dd327f3b0dc9de91d2', capabilities: ['architecture-reference'], mutationEligible: false, kind: 'alternative-manager', platform: 'ps5', repo: 'notmaj0r/ProsperoMgr', trust: 'official', risk: 'expert', optional: true, automaticStart: false, dependencies: [] },
  { id: 'ps5-web-file-manager', name: 'PS5 Web File Manager', kind: 'file-manager', platform: 'ps5', repo: 'owendswang/ps5-web-file-manager', trust: 'official', risk: 'advanced', dependencies: [] },
  { id: 'bfpilot', name: 'BFpilot', kind: 'file-manager', platform: 'ps5', repo: 'ItsBlurf/BFpilot', trust: 'official', risk: 'advanced', dependencies: [] },
  { id: 'onionhen', name: 'OnionHEN', kind: 'alternative-hen', platform: 'ps5', repo: 'aydencharles/onionHEN', trust: 'official', risk: 'advanced', dependencies: [] },
  ...NATIVE_RECIPES.map(recipe => ({ ...recipe, kind: recipe.kind || 'native-emulator', platform: 'ps5', trust: 'official', risk: recipe.maturity === 'experimental' ? 'expert' : 'advanced', dependencies: [] })),
]);

const SERVICE_DEFINITIONS = Object.freeze([
  { id: 'etahen-ftp', port: 1337, label: 'etaHEN FTP', section: 'Backups & media' },
  { id: 'ftpsrv', port: 2121, label: 'FTP payload', section: 'Backups & media' },
  { id: 'elfldr', port: 9021, label: 'ELF Loader', section: 'Payloads', essential: true },
  { id: 'elf-arsenal', port: 6969, label: 'ELF Arsenal', section: 'Payloads' },
  { id: 'websrv', port: 8080, label: 'websrv', section: 'Homebrew Hub' },
  { id: 'garlic', port: 8082, label: 'Garlic Save Manager', section: 'Saves' },
  { id: 'payload-manager', port: 8084, label: 'Payload Manager', section: 'Payloads' },
  { id: 'dpi', port: 9090, label: 'etaHEN DPI command service', section: 'Packages' },
  { id: 'etahen-klog', port: 9081, label: 'etaHEN klog', section: 'Consolelog' },
  { id: 'system-state', port: 9112, label: 'System State Manager', section: 'Systeembeheer' },
  // A getter: the interface language is only known after startup, so translate when the label is read.
  { id: 'ps5upload', port: 9114, get label() { return L('PS5Upload installation service', 'PS5Upload-installatieservice'); }, section: 'Packages' },
  { id: 'klogsrv', port: 3232, label: 'klogsrv', section: 'Consolelog' },
  { id: 'dpi-v2', port: 12800, label: 'etaHEN DPI V2 WebUI', section: 'Packages' },
  { id: 'patchdl', port: 12880, label: 'PatchDL', section: 'Packages' },
]);

const ETAHEN_SCHEMA = Object.freeze({
  PS5Debug: { type: 'bool', label: 'PS5Debug autoload', risk: 'advanced' },
  FTP: { type: 'bool', label: 'etaHEN FTP' },
  discord_rpc: { type: 'bool', label: 'Discord RPC' },
  toolbox_auto_start: { type: 'bool', label: 'Toolbox autostart' },
  Allow_data_in_sandbox: { type: 'bool', label: '/data in app-sandboxes', risk: 'advanced' },
  DPI: { type: 'bool', label: 'Direct Package Installer' },
  DPI_v2: { type: 'bool', label: 'Direct Package Installer V2' },
  Klog: { type: 'bool', label: 'Kernel logging', risk: 'advanced' },
  ALLOW_FTP_DEV_ACCESS: { type: 'bool', label: 'FTP developer access', risk: 'expert' },
  StartOption: { type: 'int', min: 0, max: 4, label: 'Startscherm' },
  Rest_Mode_Delay_Seconds: { type: 'int', min: 0, max: 300, label: 'Rest-modevertraging' },
  Util_rest_kill: { type: 'bool', label: 'Util-daemon stoppen in rest mode' },
  Game_rest_kill: { type: 'bool', label: 'Game stoppen in rest mode' },
  disable_toolbox_auto_start_for_rest_mode: { type: 'bool', label: 'Toolboxautostart uit na rest mode' },
  libhijacker_cheats: { type: 'bool', label: 'libhijacker-cheats', risk: 'advanced' },
  launch_itemzflow: { type: 'bool', label: 'Itemzflow automatisch starten' },
  testkit: { type: 'bool', label: 'TestKit-modus', risk: 'expert' },
  Display_tids: { type: 'bool', label: 'Title-ID’s tonen' },
  APP_JB_Debug_Msg: { type: 'bool', label: 'App-jailbreakdebugmeldingen', risk: 'advanced' },
  etaHEN_Game_Options: { type: 'bool', label: 'etaHEN-gameopties' },
  auto_eject_disc: { type: 'bool', label: 'Disc automatisch uitwerpen' },
  Cheats_shortcut_opt: { type: 'int', min: 0, max: 32, label: 'Cheat-shortcut' },
  Toolbox_shortcut_opt: { type: 'int', min: 0, max: 32, label: 'Toolbox-shortcut' },
  Games_shortcut_opt: { type: 'int', min: 0, max: 32, label: 'Games-shortcut' },
  Kstuff_shortcut_opt: { type: 'int', min: 0, max: 32, label: 'kstuff-shortcut' },
  overlay_ram: { type: 'bool', label: 'RAM-overlay' },
  overlay_cpu: { type: 'bool', label: 'CPU-overlay' },
  overlay_gpu: { type: 'bool', label: 'GPU-overlay' },
  overlay_ip: { type: 'bool', label: 'IP-overlay' },
  overlay_kstuff: { type: 'bool', label: 'kstuff-overlay' },
  Overlay_pos: { type: 'int', min: 0, max: 8, label: 'Overlaypositie' },
});

const ETAHEN_PRESETS = Object.freeze({
  stable: { label: 'Stable', patch: { PS5Debug: 0, FTP: 1, discord_rpc: 0, toolbox_auto_start: 1, DPI: 0, DPI_v2: 0, Klog: 0, ALLOW_FTP_DEV_ACCESS: 0, libhijacker_cheats: 0, testkit: 0, etaHEN_Game_Options: 1 } },
  gaming: { label: 'Gaming', patch: { FTP: 1, toolbox_auto_start: 1, DPI: 0, DPI_v2: 0, Klog: 0, launch_itemzflow: 0, etaHEN_Game_Options: 1, overlay_cpu: 1, overlay_gpu: 1, overlay_ip: 1, overlay_kstuff: 1 } },
  developer: { label: 'Developer', patch: { FTP: 1, PS5Debug: 1, Klog: 1, toolbox_auto_start: 1, APP_JB_Debug_Msg: 1, Display_tids: 1, ALLOW_FTP_DEV_ACCESS: 0 } },
  rest: { label: 'Rest Mode', patch: { FTP: 1, toolbox_auto_start: 1, Rest_Mode_Delay_Seconds: 5, Util_rest_kill: 0, Game_rest_kill: 0, disable_toolbox_auto_start_for_rest_mode: 0 } },
});

const HOMEBREW_ROOTS = Object.freeze([
  '/data/homebrew',
  ...Array.from({ length: 7 }, (_, index) => `/mnt/usb${index}/homebrew`),
  '/mnt/ext0/homebrew', '/mnt/ext1/homebrew',
]);
const WEBSRV_BROWSE_ROOTS = Object.freeze([
  '/data', '/user/home',
  ...Array.from({ length: 7 }, (_, index) => `/mnt/usb${index}`),
  '/mnt/ext0', '/mnt/ext1',
]);

const PLUGIN_ROOTS = Object.freeze([
  { path: '/data/etaHEN/plugins', location: 'internal', priority: 1 },
  ...Array.from({ length: 7 }, (_, index) => ({ path: `/mnt/usb${index}/etaHEN/plugins`, location: `usb${index}`, priority: 2 })),
]);

const CHEAT_SOURCES = Object.freeze([
  { id: 'etahen-ps5', name: 'etaHEN PS5 Cheats', repo: 'etaHEN/PS5_Cheats', platform: 'ps5', kind: 'cheat', formats: ['json', 'shn', 'mc4'] },
  { id: 'goldhen-ps4', name: 'GoldHEN PS4 Cheats', repo: 'GoldHEN/GoldHEN_Cheat_Repository', platform: 'ps4', kind: 'cheat', formats: ['json', 'shn', 'mc4'] },
  { id: 'game-patches', name: 'PS4/PS5 Game Patches', repo: 'illusionyy/PS-Game-Patch', platform: 'ps4-ps5', kind: 'patch', formats: ['xml'] },
]);

const REMOTE_PROTOCOLS = Object.freeze({ smb: 445, nfs: 2049, sftp: 22, ftp: 21, webdav: 80, http: 80, https: 443 });
const ITEMZFLOW_LOGS = Object.freeze([
  { id: 'app', label: 'Itemzflow App', path: '/user/app/ITEM00001/logs/itemzflow_app.log' },
  { id: 'dumper', label: 'Dumper', path: '/user/app/ITEM00001/logs/if_dumper.log' },
  { id: 'loader', label: 'Loader', path: '/user/app/ITEM00001/logs/loader.log' },
  { id: 'daemon', label: 'Daemon', path: '/data/itemzflow_daemon/daemon.log' },
  { id: 'libfuse', label: 'libfuse', path: '/data/itemzflow_daemon/libfuse.log' },
]);
const SAVE_RESTORE_PLAN_TTL_MS = 15 * 60 * 1000;
const SAVE_RESTORE_MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const SAVE_RESTORE_MAX_ENTRIES = 100;
const PS5_LINUX_FIRMWARES = Object.freeze(['3.00', '3.10', '3.20', '3.21', '4.00', '4.02', '4.03', '4.50', '4.51', '5.00', '5.02', '5.10', '5.50', '6.00', '6.02', '6.50', '7.20', '7.40', '7.60', '7.61']);

async function parseRepoArchive(buffer, { maxEntries = 50_000 } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) throw new Error(L('GitHub archive is not a valid ZIP file.', 'GitHub-archief is geen geldig ZIP-bestand.'));
  const zip = await JSZip.loadAsync(buffer);
  const files = Object.values(zip.files).filter(entry => !entry.dir);
  if (files.length > maxEntries) throw new Error(L(`GitHub archive contains more than ${maxEntries} files.`, `GitHub-archief bevat meer dan ${maxEntries} bestanden.`));
  return files.map(entry => {
    const parts = String(entry.name || '').split('/').filter(Boolean);
    const relativePath = parts.length > 1 ? parts.slice(1).join('/') : parts[0] || '';
    const size = Number(entry._data?.uncompressedSize || 0);
    return {
      path: relativePath,
      type: 'blob',
      size,
      readText: async (maxBytes = 1024 * 1024) => {
        if (size && size > maxBytes) throw new Error('Repositorybestand is te groot om veilig te inspecteren.');
        const content = await readZipEntryBounded(entry, maxBytes).catch(error => { throw error.code === 'ZIP_ENTRY_TOO_LARGE' ? new Error('Repositorybestand is te groot om veilig te inspecteren.') : error; });
        return content.toString('utf8');
      },
    };
  }).filter(entry => entry.path);
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function safeId(value) { return String(value || '').replace(/[^a-z0-9._-]/gi, '-').slice(0, 120); }
function safeRemotePath(value) {
  const result = String(value || '').replace(/\\/g, '/');
  if (!result.startsWith('/') || result.includes('\0') || result.split('/').includes('..')) throw new Error(L('Invalid absolute PS5 path.', 'Ongeldig absoluut PS5-pad.'));
  return path.posix.normalize(result);
}
function parseVersion(value) {
  const match = String(value || '').match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : null;
}
// Shared comparator: knows beta/rc ordering, so 1.7beta11 is newer than 1.7beta10.
const compareVersions = sharedCompareVersions;
function parseItemzflowLog(text, definition = ITEMZFLOW_LOGS[0]) {
  const lines = String(text || '').replace(/\0/g, '').split(/\r?\n/).filter(Boolean).slice(-4_000);
  const events = lines.map((line, index) => {
    const progress = Number(line.match(/(?:^|\s)(\d{1,3})(?:\.\d+)?\s*%/)?.[1] || NaN);
    const benignErrorCount = /\b(?:no|zero)\s+errors?\b|\b0\s+errors?\b|errors?\s*[:=]\s*0\b/i.test(line);
    const fatal = /\b(?:fatal|panic|segmentation fault|crash(?:ed)?)\b/i.test(line);
    const error = !benignErrorCount && /\b(?:error|failed|failure|unable to)\b/i.test(line);
    const warning = /\b(?:warn(?:ing)?|timeout|timed out|retry|deprecated)\b/i.test(line);
    const type = fatal || error ? 'error' : /dump|decrypt|encrypt/i.test(line) ? 'dump' : /install|\bpkg\b|package/i.test(line) ? 'install' : /nfs|mount|fuse/i.test(line) ? 'mount' : /copy|move|transfer|download|upload/i.test(line) ? 'transfer' : 'log';
    const timestamp = line.match(/(?:^|\[)(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/)?.slice(1, 3).join('T');
    const at = timestamp && Number.isFinite(Date.parse(timestamp)) ? Date.parse(timestamp) : null;
    return {
      id: `${definition.id}-${index}-${sha256(Buffer.from(line)).slice(0, 10)}`, source: definition.id,
      sourceLabel: definition.label, type, progress: Number.isFinite(progress) ? Math.min(100, progress) : null,
      level: fatal || error ? 'error' : warning ? 'warning' : 'info', fatal, at,
      message: line.slice(0, 2_000),
    };
  });
  return {
    id: definition.id, label: definition.label, path: definition.path, online: true,
    bytes: Buffer.byteLength(String(text || ''), 'utf8'), lines: lines.length,
    errorCount: events.filter(event => event.level === 'error').length,
    warningCount: events.filter(event => event.level === 'warning').length,
    fatalCount: events.filter(event => event.fatal).length,
    latestProgress: events.slice().reverse().find(event => event.progress !== null) || null,
    events: events.filter(event => event.type !== 'log' || event.progress !== null).slice(-150).reverse(),
    recentLogs: events.slice(-400).reverse(),
  };
}
function parsePkgbuild(raw) {
  const text = String(raw || '').replace(/\r/g, '');
  const scalar = name => {
    const value = text.match(new RegExp(`^${name}=([^\\n]+)$`, 'm'))?.[1]?.trim() || '';
    return value.replace(/^(['"])([\s\S]*)\1$/, '$2').slice(0, 1_000);
  };
  const array = name => {
    const body = text.match(new RegExp(`^${name}=\\(([\\s\\S]*?)\\)`, 'm'))?.[1] || '';
    return [...body.matchAll(/'([^']*)'|"([^"]*)"|([A-Za-z0-9+_.:@/-]+)/g)].map(match => match[1] ?? match[2] ?? match[3]).filter(Boolean).slice(0, 200);
  };
  return {
    pkgname: scalar('pkgname'), version: scalar('pkgver'), release: scalar('pkgrel'),
    description: scalar('pkgdesc'), url: scalar('url'), architecture: array('arch'),
    licenses: array('license'), groups: array('groups'), dependencies: array('depends'),
    buildDependencies: array('makedepends'), sources: array('source'), checksums: array('sha256sums'),
  };
}
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', chunk => hash.update(chunk)).once('error', reject).once('end', () => resolve(hash.digest('hex')));
  });
}
function jsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return clone(fallback); }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o750 });
  atomicWrite(file, JSON.stringify(value, null, 2) + '\n', 0o640);
}
function iniMap(raw) {
  const values = {};
  String(raw || '').split(/\r?\n/).forEach(line => {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !line.trim().startsWith('#') && !line.trim().startsWith(';')) values[match[1]] = match[2];
  });
  return values;
}
function validateEtaHenPatch(patch) {
  const normalized = {};
  for (const [key, raw] of Object.entries(patch || {})) {
    const definition = ETAHEN_SCHEMA[key];
    if (!definition) throw new Error(`Onbekende etaHEN-instelling: ${key}`);
    const value = Number(raw);
    if (!Number.isInteger(value)) throw new Error(L(`${definition.label} requires a whole number.`, `${definition.label} vereist een geheel getal.`));
    if (definition.type === 'bool' && ![0, 1].includes(value)) throw new Error(L(`${definition.label} must be 0 or 1.`, `${definition.label} moet 0 of 1 zijn.`));
    if (definition.type === 'int' && (value < definition.min || value > definition.max)) throw new Error(L(`${definition.label} must be between ${definition.min} and ${definition.max}.`, `${definition.label} moet tussen ${definition.min} en ${definition.max} liggen.`));
    normalized[key] = String(value);
  }
  return normalized;
}
function patchIni(raw, patch) {
  const normalized = validateEtaHenPatch(patch);
  const seen = new Set();
  const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n').map(line => {
    const match = line.match(/^(\s*)([A-Za-z0-9_]+)(\s*=\s*)(.*)$/);
    if (!match || normalized[match[2]] === undefined || line.trim().startsWith('#') || line.trim().startsWith(';')) return line;
    seen.add(match[2]);
    return `${match[1]}${match[2]}${match[3]}${normalized[match[2]]}`;
  });
  for (const [key, value] of Object.entries(normalized)) if (!seen.has(key)) lines.push(`${key}=${value}`);
  return lines.join('\n').replace(/\n*$/, '\n');
}
function iniDiff(before, after) {
  const left = iniMap(before); const right = iniMap(after);
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter(key => left[key] !== right[key])
    .map(key => ({ key, label: ETAHEN_SCHEMA[key]?.label || key, before: left[key] ?? null, after: right[key] ?? null, risk: ETAHEN_SCHEMA[key]?.risk || 'normal' }));
}

// Which save snapshots of one title to remove. Keeping simply the last N let ten identical daily
// copies push out the last copy from before a save went bad. Now: the newest copy of each distinct
// archive (by SHA-256) up to N, plus the newest snapshot of each of the last 12 weeks, and never a
// pre-restore snapshot. Snapshots are newest first.
function saveRetentionVictims(snapshots, retention, now = Date.now()) {
  const keep = new Set();
  const seen = new Set();
  let distinct = 0;
  for (const item of snapshots) {
    if (item.purpose === 'pre-restore') { keep.add(item.id); continue; }
    if (seen.has(item.sha256)) continue;
    seen.add(item.sha256);
    if (distinct < retention) { keep.add(item.id); distinct += 1; }
  }
  const weeks = new Set();
  for (const item of snapshots) {
    const week = Math.floor(Number(item.createdAt) / (7 * 24 * 60 * 60 * 1000));
    if (now - Number(item.createdAt) > 12 * 7 * 24 * 60 * 60 * 1000 || weeks.has(week)) continue;
    weeks.add(week);
    keep.add(item.id);
  }
  return snapshots.filter(item => !keep.has(item.id));
}

function createEcosystemService({ db, ftp, settings, secrets, paths, logger, broadcast = () => {}, fetchImpl = nodeFetch, getConsoleContext = () => null, serializeConsole = action => action(), garlicCoordinator = null }) {
  let saveQueue = Promise.resolve();
  const saveOperation = new AsyncLocalStorage();
  const captureSaveTarget = () => ({ host: ps5Host(), port: Number(settings.get('savemgr.port', 8082)) || 8082, console: getConsoleContext() });
  function queuedSave(action, needsMount = false) {
    return (...args) => {
      const target = captureSaveTarget(), identity = saveTargetIdentity();
      const guard = garlicCoordinator ? garlicCoordinator.protectedRun : serializeConsole;
      const result = saveQueue.then(() => guard(() => saveOperation.run({ target, identity }, async () => {
        if (identity !== saveTargetIdentity()) throw new Error(L('The selected console changed before this save operation started.', 'De geselecteerde console wijzigde voordat deze savebewerking begon.'));
        if (needsMount) {
          const mounted = await garlicRequest('/api/status');
          if (mounted.mounted !== false) throw Object.assign(new Error(L('A save is already mounted or its state is unknown. Unmount it in the save editor before using Save Vault.', 'Er is al een save gemount of de status is onbekend. Unmount deze in de save-editor voordat je Save Vault gebruikt.')), { code: 'SAVE_PROVIDER_BUSY' });
        }
        const value = await action(...args);
        if (identity !== saveTargetIdentity()) throw new Error(L('The selected console changed during this save operation.', 'De geselecteerde console wijzigde tijdens deze savebewerking.'));
        return value;
      })));
      saveQueue = result.catch(() => {});
      return result;
    };
  }
  const cacheRoot = path.join(paths.cache, 'ecosystem');
  const backupRoot = path.join(paths.backups, 'ecosystem');
  const componentCache = path.join(cacheRoot, 'components.json');
  const pacbrewCache = path.join(cacheRoot, 'pacbrew.json');
  const pacbrewDetailRoot = path.join(cacheRoot, 'pacbrew-packages');
  const homebrewCache = path.join(cacheRoot, 'homebrew.json');
  const pluginCache = path.join(cacheRoot, 'plugins.json');
  const cheatCache = path.join(cacheRoot, 'cheats-v2.json');
  const iconRoot = path.join(paths.cache, 'homebrew-icons');
  const etaHistoryRoot = path.join(backupRoot, 'etahen');
  const pluginBackupRoot = path.join(backupRoot, 'plugins');
  const saveVaultRoot = path.join(paths.backups, 'save-vault');
  const timelineRoot = path.join(backupRoot, 'timeline');
  const timelineFile = path.join(timelineRoot, 'events.jsonl');
  for (const directory of [cacheRoot, backupRoot, iconRoot, etaHistoryRoot, pluginBackupRoot, saveVaultRoot, pacbrewDetailRoot, timelineRoot]) fs.mkdirSync(directory, { recursive: true, mode: 0o750 });

  let timelineSocket = null;
  let timelineBuffer = '';
  let timelineState = { connected: false, port: null, startedAt: null, error: null };
  const timeline = [];
  let timelinePersistentWrites = 0;
  const saveRestorePlans = new Map();
  let saveRestoreInProgress = false;

  const timelineOptions = () => ({
    enabled: Boolean(settings.get('ecosystem.timeline.persistenceEnabled', false)),
    retentionDays: Math.max(1, Math.min(365, Number(settings.get('ecosystem.timeline.retentionDays', 14)) || 14)),
    maxEvents: Math.max(100, Math.min(50_000, Number(settings.get('ecosystem.timeline.maxEvents', 5_000)) || 5_000)),
  });
  const redactTimeline = value => String(value || '')
    .replace(/([?&](?:token|key|secret|password|authorization)=)[^\s&]+/gi, '$1[REDACTED]')
    .replace(/\b((?:password|passwd|secret|authorization|bearer)\s*[:=]\s*)\S+/gi, '$1[REDACTED]')
    .replace(/\b(?:[a-f0-9]{64})\b/gi, '[REDACTED-64HEX]')
    .replace(/\0/g, '').trim().slice(0, 4_000);
  const retainedTimeline = events => {
    const options = timelineOptions();
    const cutoff = Date.now() - options.retentionDays * 86_400_000;
    return events.filter(event => Number(event.at) >= cutoff).slice(-options.maxEvents);
  };
  const compactTimeline = () => {
    if (!timelineOptions().enabled) return;
    const retained = retainedTimeline(timeline);
    timeline.splice(0, timeline.length, ...retained);
    atomicWrite(timelineFile, retained.map(event => JSON.stringify(event)).join('\n') + (retained.length ? '\n' : ''), 0o640);
    timelinePersistentWrites = 0;
  };
  const loadPersistentTimeline = () => {
    if (!timelineOptions().enabled || !fs.existsSync(timelineFile)) return;
    const rows = fs.readFileSync(timelineFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-50_000);
    for (const row of rows) {
      try {
        const event = JSON.parse(row);
        if (event && typeof event.id === 'string' && Number.isFinite(Number(event.at))) timeline.push({ id: event.id.slice(0, 64), at: Number(event.at), source: safeId(event.source || 'unknown'), level: ['info', 'warning', 'error'].includes(event.level) ? event.level : 'info', message: redactTimeline(event.message), ...(Number.isFinite(Number(event.restored)) ? { restored: Math.max(0, Number(event.restored)) } : {}) });
      } catch (_) {}
    }
    compactTimeline();
  };
  const addTimeline = (source, message, level = null, extra = {}) => {
    const text = redactTimeline(message);
    if (!text) return;
    const inferred = level || (/panic|fatal|error|failed/i.test(text) ? 'error' : /warn|timeout|retry/i.test(text) ? 'warning' : 'info');
    const event = { id: crypto.randomUUID(), at: Date.now(), source: safeId(source || 'unknown'), level: inferred, message: text, ...(Number.isFinite(Number(extra.restored)) ? { restored: Math.max(0, Number(extra.restored)) } : {}) };
    timeline.push(event);
    const options = timelineOptions();
    if (timeline.length > Math.max(2_000, options.maxEvents)) timeline.splice(0, timeline.length - Math.max(2_000, options.maxEvents));
    if (options.enabled) {
      fs.appendFileSync(timelineFile, `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o640 });
      timelinePersistentWrites += 1;
      if (timelinePersistentWrites >= 100) compactTimeline();
    }
    broadcast('ecosystem:timeline', event);
  };
  loadPersistentTimeline();

  const ps5Host = () => {
    const host = String(settings.get('ftp.host', '') || '').trim();
    if (!host || host.length > 253 || /[\s\0/:]/.test(host)) throw new Error(L('Configure a valid PS5 host address first.', 'Configureer eerst een geldig PS5-hostadres.'));
    return host;
  };
  const ensureFtp = () => {
    if (!ftp.isConnected() && !ftp.hasCredentials()) throw new Error(L('Connect to the PS5 via FTP first.', 'Maak eerst verbinding met de PS5 via FTP.'));
  };
  const probePort = (host, port, timeoutMs = 1_500) => new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (reachable, error = null) => {
      if (done) return; done = true; socket.destroy(); resolve({ port, reachable, error });
    };
    socket.setTimeout(timeoutMs, () => finish(false, 'timeout'));
    socket.once('connect', () => finish(true));
    socket.once('error', error => finish(false, error.code || error.message));
  });
  const tempFile = prefix => path.join(paths.tmp, `${prefix}-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  const downloadRemote = async (remotePath, maxBytes = 32 * 1024 * 1024) => {
    ensureFtp();
    const temporary = tempFile('ecosystem-download');
    try {
      await ftp.downloadFile(safeRemotePath(remotePath), temporary);
      const stat = fs.statSync(temporary);
      if (stat.size > maxBytes) throw new Error(L(`Remote file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`, `Remote bestand is groter dan ${Math.round(maxBytes / 1024 / 1024)} MB.`));
      return fs.readFileSync(temporary);
    } finally { fs.rmSync(temporary, { force: true }); }
  };
  // Itemzflow logs are read from their end and then only what was added (src/core/log-tail.js).
  const itemzflowLogTail = createLogTail({
    statSize: async remotePath => {
      ensureFtp();
      const safe = safeRemotePath(remotePath);
      const entry = (await ftp.listDir(path.posix.dirname(safe))).find(item => item.name === path.posix.basename(safe) && !item.isDir);
      if (!entry) throw new Error(L('The log file is not on the PS5.', 'Het logbestand staat niet op de PS5.'));
      return Number(entry.size) || 0;
    },
    readFrom: async (remotePath, offset) => {
      ensureFtp();
      const temporary = tempFile('itemzflow-log');
      try {
        await ftp.downloadFile(safeRemotePath(remotePath), temporary, undefined, offset);
        return fs.readFileSync(temporary);
      } finally { fs.rmSync(temporary, { force: true }); }
    },
  });
  const uploadRemote = async (remotePath, content) => {
    ensureFtp();
    const temporary = tempFile('ecosystem-upload');
    try {
      fs.writeFileSync(temporary, content, { mode: 0o600 });
      await ftp.uploadFile(temporary, safeRemotePath(remotePath));
    } finally { fs.rmSync(temporary, { force: true }); }
  };
  const remoteExists = async remotePath => {
    try {
      const clean = safeRemotePath(remotePath);
      const parent = path.posix.dirname(clean); const name = path.posix.basename(clean);
      return (await ftp.listDir(parent)).some(entry => entry.name === name);
    } catch (_) { return false; }
  };
  const fetchJson = async (url, options = {}) => {
    const response = await fetchImpl(url, { headers: { 'User-Agent': 'Chimera/2.0', Accept: 'application/vnd.github+json', ...(options.headers || {}) }, redirect: 'follow', timeout: options.timeout || 20_000, size: options.size || 10 * 1024 * 1024 });
    if (!response.ok) throw new Error(L(`HTTP ${response.status} for ${new URL(url).hostname}`, `HTTP ${response.status} voor ${new URL(url).hostname}`));
    return response.json();
  };

  function compatibilityFor(component, rules = {}) {
    const profile = settings.get('operations.compatibility', {}) || {};
    const checks = [];
    if (component.minFirmware && profile.firmware) checks.push(compareVersions(profile.firmware, component.minFirmware) >= 0);
    if (component.maxFirmware && profile.firmware) checks.push(compareVersions(profile.firmware, component.maxFirmware) <= 0);
    const active = settings.get('ecosystem.runtimeEvidence', {}) || {};
    const runtimeFresh = active.host === settings.get('ftp.host', '') && Number(active.observedAt) > Date.now() - 15 * 60 * 1000;
    const conflict = runtimeFresh && (rules.runtimeConflicts || []).find(item => active.components?.[item.componentId]?.active === true);
    if (conflict) return { status: 'incompatible', firmware: profile.firmware || '', reason: conflict.reason, sourceUrl: conflict.sourceUrl };
    return {
      status: checks.includes(false) ? 'incompatible' : checks.length ? 'compatible' : 'unknown',
      firmware: profile.firmware || '',
      reason: checks.includes(false) ? 'Outside the firmware range published by the source.' : checks.length ? 'Firmware is within the published range.' : 'Upstream does not publish an unambiguous firmware range for this component.',
    };
  }

  function listComponents() {
    const cached = jsonFile(componentCache, { checkedAt: null, releases: {} });
    const channels = settings.get('ecosystem.releaseChannels', {}) || {};
    return { checkedAt: cached.checkedAt, components: COMPONENTS.map(component => {
      const entry = cached.releases?.[component.id];
      const candidates = entry?.candidates || (entry?.tag ? [normalizeRelease(entry)] : []);
      // Projects that only publish betas (ShadowMountPlus 1.7, kstuff-lite 1.11) still show their newest
      // release; an explicit owner choice of a channel always wins.
      const releaseChannelFallback = !channels[component.id] && !selectRelease(candidates, 'stable') && Boolean(selectRelease(candidates, 'preview'));
      const selectedReleaseChannel = channels[component.id] === 'preview' || releaseChannelFallback ? 'preview' : 'stable';
      const release = selectRelease(candidates, selectedReleaseChannel);
      const rules = releaseRules(component, release);
      return { ...component, ...rules, upstream: `https://github.com/${component.repo}`, release,
        selectedReleaseChannel, releaseChannelFallback, releaseChannels: { stable: selectRelease(candidates, 'stable'), preview: selectRelease(candidates, 'preview') },
        releaseEvidence: { checkedAt: entry?.checkedAt ?? (cached.schema !== 2 && entry?.tag ? cached.checkedAt : null), attemptedAt: entry?.attemptedAt || null, stale: Boolean(entry?.error), error: entry?.error || null, sourceGone: entry?.sourceGone === true, retryAt: Number(cached.retryAt) > Date.now() ? cached.retryAt : null, legacy: cached.schema !== 2 || entry?.legacy === true },
        compatibility: compatibilityFor(component, rules), registerNote: upstreamRegister.summary(upstreamRegister.byCatalogId(component.id)), autoExecute: false };
    }) };
  }

  function setReleaseChannel({ componentId, channel } = {}) {
    if (!COMPONENTS.some(item => item.id === componentId) || !['stable', 'preview'].includes(channel)) throw new Error('Select a known component and release channel.');
    settings.set('ecosystem.releaseChannels', { ...(settings.get('ecosystem.releaseChannels', {}) || {}), [componentId]: channel });
    return listComponents();
  }

  const refreshReleaseSources = createComponentReleaseRefresher({ components: COMPONENTS, fetchImpl, fetchFeed: fetchImpl, normalizeRelease, broadcast,
    readCache: () => jsonFile(componentCache, { checkedAt: null, releases: {} }), writeCache: value => writeJson(componentCache, value) });
  async function refreshComponents(input = {}) {
    await refreshReleaseSources(input);
    addTimeline('chimera', 'Upstream componentcatalogus bijgewerkt.');
    return listComponents();
  }

  function pacbrewPackageKind(name) {
    const value = String(name || '').toLowerCase();
    if (/^(lib|sdl|openssl|mbedtls|mesa|llvm|zlib|bzip|xz|lz|ffmpeg|freetype|harfbuzz|json|jpeg|png|webp|ogg|opus|vorbis)/.test(value)) return 'library';
    if (/^(sdk|cmake|pkgconf|ninja|make|yasm|nasm|python|lua|git|curl|7zip)/.test(value)) return 'toolchain';
    if (/(srv|server|loader|shell)/.test(value)) return 'service';
    return 'application';
  }

  function pacbrewPackageNames(entries = []) {
    return [...new Set(entries.map(entry => String(entry?.path || ''))
      .filter(entryPath => /^[A-Za-z0-9][A-Za-z0-9+_.-]{0,79}\/PKGBUILD$/.test(entryPath))
      .map(entryPath => entryPath.split('/')[0]))];
  }

  async function pacbrewCatalog({ force = false } = {}) {
    const prior = jsonFile(pacbrewCache, { schema: 2, checkedAt: null, release: null, packages: [] });
    if (!force && prior.schema === 2 && prior.checkedAt && Date.now() - prior.checkedAt < 6 * 60 * 60 * 1000) return prior;
    let packages = [];
    let transport = 'github-api';
    let warning = '';
    let release = await fetchJson('https://api.github.com/repos/ps5-payload-dev/pacbrew-repo/releases/latest')
      .catch(error => ({ error: error.message }));
    // main moves; resolve it once to a commit and read the index (and later recipes) from that commit,
    // so the list and the recipes always belong to one recorded revision.
    let revision = null;
    try {
      const commit = await fetchJson('https://api.github.com/repos/ps5-payload-dev/pacbrew-repo/commits/main');
      revision = /^[0-9a-f]{40}$/.test(String(commit?.sha || '')) ? commit.sha : null;
    } catch (_) { revision = null; }
    try {
      const contents = await fetchJson(`https://api.github.com/repos/ps5-payload-dev/pacbrew-repo/contents?ref=${revision || 'main'}`);
      if (!Array.isArray(contents)) throw new Error('PacBrew returned an invalid package index.');
      packages = contents.filter(item => item?.type === 'dir' && /^[A-Za-z0-9][A-Za-z0-9+_.-]{0,79}$/.test(item.name || ''))
        .map(item => ({
          name: item.name,
          kind: pacbrewPackageKind(item.name),
          upstream: item.html_url,
          sourceSha: String(item.sha || '').slice(0, 40),
          installable: false,
        }));
    } catch (apiError) {
      try {
        const archive = await fetchRepoTree('ps5-payload-dev/pacbrew-repo', 'main');
        const names = pacbrewPackageNames(archive.entries);
        const snapshot = sha256(archive.entries.map(entry => entry.path).sort().join('\n')).slice(0, 40);
        packages = names.map(name => ({
          name,
          kind: pacbrewPackageKind(name),
          upstream: `https://github.com/ps5-payload-dev/pacbrew-repo/tree/main/${encodeURIComponent(name)}`,
          sourceSha: snapshot,
          installable: false,
        }));
        transport = 'official-branch-archive';
        warning = `GitHub API unavailable (${apiError.message}); loaded the official main-branch archive instead.`;
      } catch (archiveError) {
        if (prior.packages?.length) {
          return {
            ...prior,
            stale: true,
            warning: `Upstream refresh failed (${archiveError.message}). Showing the last verified PacBrew index.`,
          };
        }
        throw archiveError;
      }
    }
    packages.sort((a, b) => a.name.localeCompare(b.name));
    if (!release?.tag_name && prior.release?.tag) release = {
      tag_name: prior.release.tag,
      published_at: prior.release.publishedAt,
      html_url: prior.release.url,
      error: release?.error,
    };
    const result = {
      schema: 2,
      checkedAt: Date.now(),
      repository: 'ps5-payload-dev/pacbrew-repo',
      upstream: 'https://github.com/ps5-payload-dev/pacbrew-repo',
      transport,
      revision: transport === 'github-api' ? revision : null,
      stale: false,
      warning: warning || release?.error || '',
      release: release?.tag_name
        ? { tag: release.tag_name, publishedAt: release.published_at || null, url: release.html_url }
        : { error: release?.error || 'No release information is available.' },
      packages,
      policy: {
        catalogOnly: true,
        installsDisabled: true,
        sourceRevisionVisible: true,
        reason: 'PacBrew contains build recipes; Chimera never executes package builds or installs them on the PS5.',
      },
    };
    writeJson(pacbrewCache, result);
    addTimeline('pacbrew', `${packages.length} PacBrew recipes safely indexed via ${transport}.`);
    return result;
  }

  async function pacbrewPackage({ name } = {}) {
    const packageName = String(name || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9+_.-]{0,79}$/.test(packageName)) throw new Error('Invalid PacBrew package name.');
    const catalog = await pacbrewCatalog({ force: false });
    const catalogItem = catalog.packages.find(item => item.name === packageName);
    if (!catalogItem) throw new Error('PacBrew package is not present in the current official index.');
    const cacheFile = path.join(pacbrewDetailRoot, `${packageName}.json`);
    const prior = jsonFile(cacheFile, null);
    const ref = /^[0-9a-f]{40}$/.test(String(catalog.revision || '')) ? catalog.revision : 'main';
    const downloadUrl = `https://raw.githubusercontent.com/ps5-payload-dev/pacbrew-repo/${ref}/${encodeURIComponent(packageName)}/PKGBUILD`;
    let raw;
    try {
      const response = await nodeFetch(downloadUrl, { headers: { 'User-Agent': 'Chimera/2.0' }, redirect: 'follow', timeout: 20_000, size: 512 * 1024 });
      if (!response.ok) throw new Error(`PacBrew PKGBUILD returned HTTP ${response.status}.`);
      raw = await response.text();
      if (Buffer.byteLength(raw, 'utf8') > 512 * 1024) throw new Error('PacBrew PKGBUILD is unexpectedly large.');
    } catch (error) {
      if (prior) return { ...prior, stale: true, warning: `Recipe refresh failed: ${error.message}` };
      throw error;
    }
    const sourceSha = sha256(raw).slice(0, 40);
    if (prior?.sourceSha === sourceSha) return { ...prior, checkedAt: Date.now(), stale: false, warning: '' };
    const metadata = parsePkgbuild(raw);
    const result = {
      schema: 1, checkedAt: Date.now(), name: packageName, kind: catalogItem.kind,
      sourceSha,
      revision: ref === 'main' ? null : ref,
      recipeUrl: `https://github.com/ps5-payload-dev/pacbrew-repo/blob/${ref}/${encodeURIComponent(packageName)}/PKGBUILD`,
      ...metadata,
      stale: false,
      warning: '',
      installable: false,
      policy: { parsedWithoutExecution: true, buildDisabled: true, installDisabled: true, reason: 'Chimera parses PKGBUILD as text and never executes shell, make, or package commands.' },
    };
    writeJson(cacheFile, result);
    return result;
  }

  function linuxLab() {
    const profile = settings.get('operations.compatibility', {}) || {};
    const firmware = String(profile.firmware || '').trim();
    const parsedFirmware = parseVersion(firmware);
    const normalizedFirmware = parsedFirmware ? `${parsedFirmware[0]}.${String(parsedFirmware[1]).padStart(2, '0')}` : '';
    const supported = Boolean(normalizedFirmware && PS5_LINUX_FIRMWARES.includes(normalizedFirmware));
    const henConfigured = Boolean(String(profile.hen || '').trim());
    const kstuffConfigured = Boolean(String(profile.kstuffVersion || '').trim());
    const components = listComponents().components.filter(item => item.id.startsWith('ps5-linux-'));
    return {
      checkedAt: Date.now(), sourceReviewedAt: '2026-07-15', firmware, normalizedFirmware,
      status: !firmware ? 'unknown' : supported ? 'compatible' : 'incompatible',
      supportedFirmwares: PS5_LINUX_FIRMWARES,
      supportedModels: ['PS5 Phat', 'PS5 Slim'],
      requirements: [
        { id: 'firmware', status: !firmware ? 'unknown' : supported ? 'compatible' : 'incompatible', label: 'Firmware staat expliciet in de upstreamlijst', detail: firmware || 'Vul firmware in bij Operations → Compatibiliteit.' },
        { id: 'hen', status: henConfigured ? 'warning' : 'unknown', label: 'etaHEN moet voor de Linux-boot uitgeschakeld zijn', detail: henConfigured ? `${profile.hen}${profile.henVersion ? ` ${profile.henVersion}` : ''} staat in je profiel; Chimera schakelt dit nooit automatisch uit.` : 'Niet uit het profiel af te leiden.' },
        { id: 'kstuff', status: kstuffConfigured ? 'warning' : 'unknown', label: 'kstuff moet voor de Linux-boot uitgeschakeld zijn', detail: kstuffConfigured ? `kstuff ${profile.kstuffVersion} staat in je profiel; Chimera schakelt dit nooit automatisch uit.` : 'Niet uit het profiel af te leiden.' },
        { id: 'usb', status: 'unknown', label: 'Aparte USB-drive of externe SSD van minimaal 64 GB', detail: 'Handmatige hardwarecontrole vereist; Chimera schrijft nooit een blockdevice.' },
        { id: 'settings', status: 'unknown', label: 'USB-voeding in rustmodus aan en HDMI Device Link uit', detail: 'Handmatig op de PS5 controleren.' },
      ],
      components,
      links: {
        guide: 'https://github.com/ps5-linux/ps5-linux-loader', image: 'https://github.com/ps5-linux/ps5-linux-image',
        patches: 'https://github.com/ps5-linux/ps5-linux-patches', tools: 'https://github.com/ps5-linux/ps5-linux-tools',
      },
      policy: { readOnly: true, downloadDisabled: true, payloadSendDisabled: true, blockDeviceWritesDisabled: true, automaticHenChangesDisabled: true },
    };
  }

  // Every port waits 1.5 s on a PS5 that is off, and several pages ask at once. Share a probe that is
  // still running, and keep an answer with nothing reachable for a short while.
  let serviceProbe = null;
  const OFFLINE_PROBE_REUSE_MS = 15_000;
  function serviceStatus() {
    const host = ps5Host();
    const last = serviceProbe;
    if (last && last.host === host && (last.pending || (last.offline && Date.now() - last.at < OFFLINE_PROBE_REUSE_MS))) return last.promise;
    const entry = { host, pending: true, offline: false, at: 0 };
    entry.promise = probeServices(host).then(result => {
      Object.assign(entry, { pending: false, at: Date.now(), offline: !result.services.some(service => service.reachable) });
      return result;
    }, error => { entry.pending = false; if (serviceProbe === entry) serviceProbe = null; throw error; });
    serviceProbe = entry;
    return entry.promise;
  }

  async function probeServices(host) {
    const probes = await Promise.all(SERVICE_DEFINITIONS.map(definition => probePort(host, definition.port)));
    // A probe only proves that something answers on the port: 9021, 2121, 3232 and 6969 are each used
    // by more than one tool (scene review R8). identified stays false until a tool proves its identity.
    return {
      host, checkedAt: Date.now(),
      services: probes.map((probe, index) => ({ ...SERVICE_DEFINITIONS[index], ...probe, identified: false })),
    };
  }

  async function overview() {
    let services = { host: '', services: [], error: null };
    try { services = await serviceStatus(); } catch (error) { services.error = error.message; }
    const components = listComponents();
    const homebrew = jsonFile(homebrewCache, { scannedAt: null, items: [] });
    const plugins = jsonFile(pluginCache, { scannedAt: null, items: [] });
    const cheats = jsonFile(cheatCache, { syncedAt: null, items: [] });
    const serviceMap = new Map((services.services || []).map(service => [service.id, service]));
    const hostConfigured = Boolean(services.host);
    const transportOnline = ['etahen-ftp', 'ftpsrv'].some(id => serviceMap.get(id)?.reachable);
    const readiness = [
      { id: 'profile', label: 'Consoleprofiel', detail: hostConfigured ? services.host : 'IP-adres nog niet ingesteld', state: hostConfigured ? 'ready' : 'not-configured', required: true, route: 'settings/general' },
      { id: 'transport', label: 'Bestandsverbinding', detail: transportOnline ? 'FTP-transport bereikbaar' : 'etaHEN FTP of ftpsrv vereist voor bestanden', state: !hostConfigured ? 'not-configured' : transportOnline ? 'ready' : 'attention', required: true, route: 'console/status' },
      { id: 'elfldr', label: 'ELF Loader', detail: 'Basis voor Payload Manager en meerdere homebrewservices', state: !hostConfigured ? 'not-configured' : serviceMap.get('elfldr')?.reachable ? 'ready' : 'attention', required: false, route: 'payloads/installed', dependsOn: ['profile'] },
      { id: 'payload-manager', label: 'Payload Manager', detail: 'Catalogus, imports en expliciete payloadstart', state: !hostConfigured ? 'not-configured' : serviceMap.get('payload-manager')?.reachable ? 'ready' : 'optional', required: false, route: 'payloads/installed', dependsOn: ['elfldr'] },
      { id: 'websrv', label: 'websrv', detail: 'Homebrew, filesystem en aanvullende netwerkservices', state: !hostConfigured ? 'not-configured' : serviceMap.get('websrv')?.reachable ? 'ready' : 'optional', required: false, route: 'payloads/homebrew', dependsOn: ['elfldr'] },
      { id: 'diagnostics', label: 'Diagnostiek', detail: 'Klog is optioneel en alleen nodig bij onderzoek', state: !hostConfigured ? 'not-configured' : ['etahen-klog', 'klogsrv'].some(id => serviceMap.get(id)?.reachable) ? 'ready' : 'optional', required: false, route: 'tools/diagnostics' },
    ];
    return {
      services,
      readiness: { state: !hostConfigured ? 'not-configured' : transportOnline ? 'ready' : 'attention', steps: readiness },
      components: { total: components.components.length, current: components.components.filter(item => item.release?.tag).length, checkedAt: components.checkedAt },
      homebrew: { count: homebrew.items?.length || 0, scannedAt: homebrew.scannedAt },
      plugins: { count: plugins.items?.length || 0, conflicts: (plugins.items || []).filter(item => item.duplicate).length, scannedAt: plugins.scannedAt },
      cheats: { count: cheats.items?.length || 0, syncedAt: cheats.syncedAt },
      sources: listRemoteSources().length,
      saveVault: { snapshots: listSaveVault().length },
      safety: { automaticExecution: false, checksumRequiredWhenPublished: true, expertServicesExposed: false },
    };
  }

  async function getEtaHenConfig() {
    const raw = (await downloadRemote('/data/etaHEN/config.ini', 256 * 1024)).toString('utf8');
    return { raw, hash: sha256(raw), values: iniMap(raw), schema: ETAHEN_SCHEMA, presets: Object.fromEntries(Object.entries(ETAHEN_PRESETS).map(([id, preset]) => [id, { label: preset.label, patch: preset.patch }])) };
  }

  async function previewEtaHen({ raw, preset, patch = {} } = {}) {
    const source = raw === undefined ? (await getEtaHenConfig()).raw : String(raw);
    if (Buffer.byteLength(source, 'utf8') > 256 * 1024 || source.includes('\0')) throw new Error(L('Invalid etaHEN configuration.', 'Ongeldige etaHEN-configuratie.'));
    const presetPatch = preset ? ETAHEN_PRESETS[preset]?.patch : {};
    if (preset && !presetPatch) throw new Error('Onbekende etaHEN-preset.');
    const proposed = patchIni(source, { ...(presetPatch || {}), ...(patch || {}) });
    const values = iniMap(proposed);
    const warnings = [];
    if (values.DPI === '1' && values.DPI_v2 === '1') warnings.push('DPI en DPI V2 staan beide aan; gebruik bij voorkeur slechts één package-service.');
    if (values.PS5Debug === '1') warnings.push('PS5Debug is een geavanceerde ontwikkelaarsfunctie.');
    if (values.ALLOW_FTP_DEV_ACCESS === '1') warnings.push('FTP developer access vergroot de schrijfrechten op de console.');
    if (values.testkit === '1') warnings.push('TestKit-modus hoort alleen in een bewust developerprofiel.');
    return { raw: source, proposed, values, diff: iniDiff(source, proposed), warnings };
  }

  function etaHistory() {
    return fs.readdirSync(etaHistoryRoot, { withFileTypes: true }).filter(entry => entry.isFile() && entry.name.endsWith('.json')).map(entry => {
      try { return JSON.parse(fs.readFileSync(path.join(etaHistoryRoot, entry.name), 'utf8')); } catch (_) { return null; }
    }).filter(Boolean).sort((a, b) => b.createdAt - a.createdAt);
  }

  async function applyEtaHen({ proposed, expectedHash = null, label = 'Handmatige wijziging' } = {}) {
    const raw = String(proposed || '');
    if (!raw || raw.includes('\0') || Buffer.byteLength(raw, 'utf8') > 256 * 1024) throw new Error(L('Invalid etaHEN configuration.', 'Ongeldige etaHEN-configuratie.'));
    const current = await getEtaHenConfig();
    if (expectedHash && sha256(current.raw) !== expectedHash) throw new Error(L('The etaHEN configuration changed in the meantime. Reload it before saving.', 'De etaHEN-configuratie is ondertussen gewijzigd. Laad ze opnieuw voordat je opslaat.'));
    const preview = await previewEtaHen({ raw, patch: {} });
    preview.diff = iniDiff(current.raw, raw);
    if (!preview.diff.length) return { ok: true, changed: 0, unchanged: true };
    const createdAt = Date.now(); const id = `${createdAt}-${crypto.randomBytes(4).toString('hex')}`;
    const contentFile = path.join(etaHistoryRoot, `${id}.ini`);
    fs.writeFileSync(contentFile, current.raw, { mode: 0o640 });
    writeJson(path.join(etaHistoryRoot, `${id}.json`), { id, createdAt, label: String(label || '').slice(0, 120), sha256: sha256(current.raw), file: path.basename(contentFile), diff: preview.diff });
    await uploadRemote('/data/etaHEN/config.ini', Buffer.from(raw, 'utf8'));
    const verified = await getEtaHenConfig();
    if (sha256(verified.raw) !== sha256(raw)) {
      await uploadRemote('/data/etaHEN/config.ini', Buffer.from(current.raw, 'utf8')).catch(() => {});
      throw new Error(L('Verification after upload failed; Chimera tried to restore the previous configuration.', 'De verificatie na upload mislukte; Chimera heeft de vorige configuratie proberen te herstellen.'));
    }
    addTimeline('etahen', `Configuratie bijgewerkt (${preview.diff.length} wijziging(en)).`);
    return { ok: true, changed: preview.diff.length, snapshotId: id, hash: sha256(raw), warnings: preview.warnings };
  }

  async function restoreEtaHen({ id } = {}) {
    const manifest = etaHistory().find(item => item.id === String(id || ''));
    if (!manifest) throw new Error(L('etaHEN restore point not found.', 'etaHEN-herstelpunt niet gevonden.'));
    const raw = fs.readFileSync(path.join(etaHistoryRoot, manifest.file), 'utf8');
    return applyEtaHen({ proposed: raw, label: `Voor herstel van ${manifest.id}` });
  }

  async function cacheHomebrewIcon(iconPath) {
    const filename = `${sha256(iconPath).slice(0, 24)}.png`;
    const local = path.join(iconRoot, filename);
    if (!fs.existsSync(local)) {
      try { fs.writeFileSync(local, await downloadRemote(iconPath, 5 * 1024 * 1024), { mode: 0o640 }); } catch (_) { return null; }
    }
    return `/pork-cache/homebrew-icons/${filename}`;
  }

  // Reads only the identity fields of a native app's param.json; a missing or odd file leaves the app out.
  async function readNativeAppParams(base) {
    try {
      const params = JSON.parse((await downloadRemote(`${base}/sce_sys/param.json`, 256 * 1024)).toString('utf8'));
      const titleId = String(params.titleId || '');
      if (!/^[A-Z]{4}\d{5}$/.test(titleId)) return null;
      const localized = params.localizedParameters || {};
      const language = localized[localized.defaultLanguage] || localized['en-US'] || {};
      const titleName = String(language.titleName || params.titleName || '').trim().slice(0, 120);
      const version = String(params.contentVersion || '').replace(/^0+(\d)/, '$1').slice(0, 32);
      return { titleId, titleName, version };
    } catch (_) { return null; }
  }

  async function scanHomebrew() {
    ensureFtp();
    const items = [];
    for (const root of HOMEBREW_ROOTS) {
      let directories;
      try { directories = (await ftp.listDir(root)).filter(entry => entry.isDir).slice(0, 250); } catch (_) { continue; }
      for (const directory of directories) {
        const base = `${root}/${directory.name}`;
        let entries;
        try { entries = await ftp.listDir(base); } catch (_) { continue; }
        // A loader app (homebrew.js, eboot.elf) starts through websrv; a native app (eboot.bin with sce_sys/param.json)
        // is registered by ShadowMountPlus and starts from the PS5 home screen. Live 2026-11-19: ten native apps in
        // /data/homebrew were missing from this list because only the loader files counted.
        const loader = ['homebrew.js', 'eboot.elf'].find(name => entries.some(entry => !entry.isDir && entry.name === name));
        const native = !loader && entries.some(entry => !entry.isDir && entry.name === 'eboot.bin') && entries.some(entry => entry.isDir && entry.name === 'sce_sys')
          ? await readNativeAppParams(base) : null;
        const executable = loader || (native ? 'eboot.bin' : null);
        if (!executable) continue;
        let iconPath = null;
        try {
          if ((await ftp.listDir(`${base}/sce_sys`)).some(entry => !entry.isDir && entry.name === 'icon0.png')) iconPath = `${base}/sce_sys/icon0.png`;
        } catch (_) {}
        items.push({ id: sha256(`${base}/${executable}`).slice(0, 24), name: native?.titleName || directory.name, root,
          kind: native ? 'native-app' : 'loader', ...(native ? { titleId: native.titleId, version: native.version } : {}), location: root.startsWith('/data/') ? 'internal' : root.includes('/usb') ? 'usb' : 'external', executable, path: `${base}/${executable}`, cwd: base, iconUrl: iconPath ? await cacheHomebrewIcon(iconPath) : null, extensionUi: executable === 'homebrew.js', size: entries.find(entry => entry.name === executable)?.size || 0 });
        broadcast('ecosystem:homebrew-scan', { count: items.length, current: directory.name });
      }
    }
    const groups = new Map();
    for (const item of items) { const key = item.name.toLowerCase(); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(item); }
    for (const item of items) item.duplicate = groups.get(item.name.toLowerCase()).length > 1;
    const result = { schema: 1, scannedAt: Date.now(), items: items.sort((a, b) => a.name.localeCompare(b.name)) };
    writeJson(homebrewCache, result);
    addTimeline('websrv', `${items.length} homebrew-applicaties geïnventariseerd.`);
    return result;
  }

  function listHomebrew() { return jsonFile(homebrewCache, { schema: 1, scannedAt: null, items: [] }); }

  async function launchHomebrew({ id } = {}) {
    const item = listHomebrew().items.find(entry => entry.id === String(id || ''));
    if (!item) throw new Error(L('Homebrew item not found; run a new scan first.', 'Homebrew-item niet gevonden; voer eerst een nieuwe scan uit.'));
    if (item.kind === 'native-app') throw new Error(L('This is a PS5 app; start it from the PS5 home screen.', 'Dit is een PS5-app; start hem vanaf het startscherm van de PS5.'));
    const host = ps5Host(); const probe = await probePort(host, 8080);
    if (!probe.reachable) throw new Error(L('PS5 websrv is not reachable on port 8080.', 'PS5 websrv is niet bereikbaar op poort 8080.'));
    const query = new URLSearchParams({ pipe: '0', daemon: '0', path: safeRemotePath(item.path), cwd: safeRemotePath(item.cwd) });
    const response = await nodeFetch(`http://${host}:8080/hbldr?${query}`, { timeout: 15_000, size: 1024 * 1024 });
    if (!response.ok) throw new Error(L(`websrv could not start the application (HTTP ${response.status}).`, `websrv kon de applicatie niet starten (HTTP ${response.status}).`));
    addTimeline('websrv', `${item.name} gestart via Homebrew Hub.`);
    return { ok: true, item: { id: item.id, name: item.name }, warning: 'websrv kan crashen wanneer al andere homebrew actief is.' };
  }

  function listRemoteSources() {
    return (settings.get('ecosystem.remoteSources', []) || []).map(source => ({ ...source, passwordConfigured: secrets.has(`ecosystem.remoteSource.${source.id}`) }));
  }

  function saveRemoteSource(input = {}) {
    const protocol = String(input.protocol || '').toLowerCase();
    if (!REMOTE_PROTOCOLS[protocol]) throw new Error(L('Supported protocols: SMB, NFS, SFTP, FTP, WebDAV, HTTP or HTTPS.', 'Ondersteund protocol: SMB, NFS, SFTP, FTP, WebDAV, HTTP of HTTPS.'));
    const host = String(input.host || '').trim();
    if (!host || host.length > 253 || /[\s\0/]/.test(host)) throw new Error(L('Invalid remote host.', 'Ongeldige remote host.'));
    const port = Number(input.port || REMOTE_PROTOCOLS[protocol]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(L('Invalid remote port.', 'Ongeldige remote poort.'));
    const id = input.id ? safeId(input.id) : crypto.randomUUID();
    const source = { id, label: String(input.label || `${protocol.toUpperCase()} ${host}`).trim().slice(0, 80), protocol, host, port, path: String(input.path || '/').trim().slice(0, 1_024), username: String(input.username || '').trim().slice(0, 128), enabled: input.enabled !== false };
    const sources = (settings.get('ecosystem.remoteSources', []) || []).filter(item => item.id !== id);
    sources.push(source); settings.set('ecosystem.remoteSources', sources);
    if (input.password !== undefined) secrets.set(`ecosystem.remoteSource.${id}`, input.password);
    addTimeline('sources', `${source.label} opgeslagen.`);
    return listRemoteSources();
  }

  function removeRemoteSource({ id } = {}) {
    const safe = safeId(id); const sources = settings.get('ecosystem.remoteSources', []) || [];
    settings.set('ecosystem.remoteSources', sources.filter(item => item.id !== safe));
    secrets.set(`ecosystem.remoteSource.${safe}`, '');
    return listRemoteSources();
  }

  async function testRemoteSource({ id } = {}) {
    const source = listRemoteSources().find(item => item.id === safeId(id));
    if (!source) throw new Error(L('Remote source not found.', 'Remote bron niet gevonden.'));
    const started = Date.now();
    if (['http', 'https', 'webdav'].includes(source.protocol)) {
      const protocol = source.protocol === 'webdav' ? (source.port === 443 ? 'https' : 'http') : source.protocol;
      const url = `${protocol}://${source.host}:${source.port}${String(source.path || '/').startsWith('/') ? source.path : `/${source.path}`}`;
      const response = await nodeFetch(url, { method: 'HEAD', redirect: 'manual', timeout: 5_000, size: 64 * 1024 });
      return { ok: response.status < 500, status: response.status, latencyMs: Date.now() - started };
    }
    const probe = await probePort(source.host, source.port, 5_000);
    return { ok: probe.reachable, latencyMs: Date.now() - started, error: probe.error };
  }

  function remoteWebUis() {
    const host = ps5Host();
    return { websrv: `http://${host}:8080/index.html`, ezremote: `http://${host}:9090/`, dpiV2: `http://${host}:12800/` };
  }

  async function scanPlugins() {
    ensureFtp(); const items = [];
    const mountedUsb = new Set();
    try {
      for (const entry of await ftp.listDir('/mnt')) {
        if (entry.isDir && /^usb[0-6]$/.test(entry.name)) mountedUsb.add(entry.name);
      }
    } catch (_) {}
    const roots = PLUGIN_ROOTS.filter(root => root.location === 'internal' || mountedUsb.has(root.location));
    const rootStatus = [];
    for (const root of roots) {
      let entries; try { entries = await ftp.listDir(root.path); } catch (_) { continue; }
      rootStatus.push({ ...root, available: true });
      for (const entry of entries) {
        if (entry.isDir || !/\.(?:elf|prx)(?:\.disabled)?$/i.test(entry.name)) continue;
        const disabled = entry.name.endsWith('.disabled');
        const baseName = entry.name.replace(/\.disabled$/i, '');
        const remotePath = `${root.path}/${entry.name}`;
        items.push({ id: sha256(remotePath).slice(0, 24), name: baseName, filename: entry.name, path: remotePath, root: root.path, location: root.location, priority: root.priority, enabled: !disabled, size: entry.size || 0 });
      }
    }
    const groups = new Map();
    for (const item of items) { const key = item.name.toLowerCase(); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(item); }
    for (const item of items) {
      const group = groups.get(item.name.toLowerCase());
      item.duplicate = group.length > 1;
      const effective = group.filter(entry => entry.enabled).sort((a, b) => b.priority - a.priority)[0];
      item.effective = effective?.path === item.path;
    }
    const result = {
      schema: 1,
      scannedAt: Date.now(),
      roots: rootStatus,
      skippedUnmountedUsbRoots: PLUGIN_ROOTS.filter(root => root.location !== 'internal' && !mountedUsb.has(root.location)).length,
      items: items.sort((a, b) => a.name.localeCompare(b.name) || b.priority - a.priority),
    };
    writeJson(pluginCache, result); addTimeline('plugins', `${items.length} etaHEN plugins inventoried.`); return result;
  }

  function listPlugins() { return jsonFile(pluginCache, { schema: 1, scannedAt: null, items: [] }); }

  async function inspectPlugin({ id } = {}) {
    const item = listPlugins().items.find(entry => entry.id === String(id || ''));
    if (!item) throw new Error(L('Plugin not found; run a scan first.', 'Plugin niet gevonden; voer eerst een scan uit.'));
    const content = await downloadRemote(item.path, 64 * 1024 * 1024);
    const text = content.toString('latin1');
    const titleIds = [...new Set(text.match(/[A-Z]{4}\d{5}/g) || [])].slice(0, 20);
    const versions = [...new Set(text.match(/\b\d{1,3}\.\d{1,3}(?:\.\d{1,3})?\b/g) || [])].slice(0, 20);
    return { ...item, sha256: sha256(content), titleIds, versions };
  }

  async function togglePlugin({ id, enabled } = {}) {
    ensureFtp(); const item = listPlugins().items.find(entry => entry.id === String(id || ''));
    if (!item) throw new Error(L('Plugin not found; run a scan first.', 'Plugin niet gevonden; voer eerst een scan uit.'));
    const targetEnabled = Boolean(enabled);
    if (item.enabled === targetEnabled) return { ok: true, unchanged: true };
    const destination = targetEnabled ? item.path.replace(/\.disabled$/i, '') : `${item.path}.disabled`;
    if (await remoteExists(destination)) throw new Error(L('The target name already exists; resolve the plugin conflict first.', 'De doelnaam bestaat al; los eerst het pluginconflict op.'));
    const backup = await downloadRemote(item.path, 64 * 1024 * 1024);
    const backupFile = path.join(pluginBackupRoot, `${Date.now()}-${safeId(item.filename)}`);
    fs.writeFileSync(backupFile, backup, { mode: 0o640 });
    if (typeof ftp.renameRemote !== 'function') throw new Error(L('The FTP backend does not support renaming plugins yet.', 'De FTP-backend ondersteunt pluginhernoemen nog niet.'));
    await ftp.renameRemote(item.path, destination);
    addTimeline('plugins', `${item.name} ${targetEnabled ? 'ingeschakeld' : 'uitgeschakeld'}; herstart etaHEN of gebruik de Toolbox.`);
    return { ok: true, path: destination, backup: path.basename(backupFile), requiresEtaHenReload: true, inventory: await scanPlugins() };
  }

  async function installPlugin({ filename, data, targetRoot = '/data/etaHEN/plugins' } = {}) {
    ensureFtp();
    const name = String(filename || '');
    if (path.posix.basename(name) !== name || !/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,119}\.(?:elf|prx)$/i.test(name)) {
      throw new Error('Select a valid .elf or .prx plugin file.');
    }
    const root = PLUGIN_ROOTS.find(item => item.path === String(targetRoot || ''));
    if (!root) throw new Error('The selected plugin destination is not allowed.');
    const buffer = Buffer.isBuffer(data) ? data : data?.type === 'Buffer' && Array.isArray(data.data) ? Buffer.from(data.data) : null;
    if (!buffer?.length || buffer.length > 64 * 1024 * 1024) throw new Error('Select a plugin file no larger than 64 MB.');
    const remotePath = `${root.path}/${name}`;
    let backup = null;
    if (await remoteExists(remotePath)) {
      const previous = await downloadRemote(remotePath, 64 * 1024 * 1024);
      backup = `${Date.now()}-${safeId(name)}`;
      fs.writeFileSync(path.join(pluginBackupRoot, backup), previous, { mode: 0o640 });
    }
    await uploadRemote(remotePath, buffer);
    const verified = await downloadRemote(remotePath, 64 * 1024 * 1024);
    const expectedHash = sha256(buffer);
    if (sha256(verified) !== expectedHash) throw new Error('Plugin verification failed after upload.');
    addTimeline('plugins', `${name} installed to ${root.location}; etaHEN reload is required.`);
    return {
      ok: true,
      filename: name,
      path: remotePath,
      location: root.location,
      bytes: buffer.length,
      sha256: expectedHash,
      backup,
      requiresEtaHenReload: true,
      inventory: await scanPlugins(),
    };
  }

  async function fetchRepoTree(repo, branch = 'main') {
    // The scheduled catalogue uses GitHub's public branch archive instead of
    // the rate-limited REST tree API. All sources and branches are fixed,
    // official inputs; individual XML files are read from this same archive.
    const response = await nodeFetch(`https://github.com/${repo}/archive/refs/heads/${encodeURIComponent(branch)}.zip`, {
      headers: { 'User-Agent': 'Chimera/2.0', Accept: 'application/zip' },
      redirect: 'follow', timeout: 60_000, size: 128 * 1024 * 1024,
    });
    if (!response.ok) { const host = new URL(response.url || `https://github.com/${repo}`).hostname; throw new Error(L(`HTTP ${response.status} for ${host}`, `HTTP ${response.status} voor ${host}`)); }
    return { branch, entries: await parseRepoArchive(await response.buffer()) };
  }

  function normalizeCheatEntry(source, branch, entry, content = '') {
    const extension = path.posix.extname(entry.path).slice(1).toLowerCase();
    if (!source.formats.includes(extension)) return null;
    const basename = path.posix.basename(entry.path);
    const idMatch = `${basename} ${entry.path} ${content.slice(0, 64 * 1024)}`.match(/(?:CUSA|PPSA)\d{5}/i);
    const gameId = idMatch ? idMatch[0].toUpperCase() : '';
    const versionMatch = basename.replace(gameId, '').match(/(?:^|[_\s.-])(\d{1,3}\.\d{1,3}(?:\.\d{1,3})?)(?:[_\s.-]|$)/);
    const platform = gameId.startsWith('CUSA') ? 'ps4' : gameId.startsWith('PPSA') ? 'ps5' : source.platform;
    const title = path.posix.basename(entry.path, `.${extension}`).replace(gameId, '').replace(/[_-]+/g, ' ').trim() || gameId || basename;
    const rawUrl = `https://raw.githubusercontent.com/${source.repo}/${encodeURIComponent(branch)}/${entry.path.split('/').map(encodeURIComponent).join('/')}`;
    const deployable = Boolean(gameId) && !(source.kind === 'patch' && platform === 'ps5');
    return { key: sha256(`${source.id}:${entry.path}`).slice(0, 32), sourceId: source.id, sourceName: source.name, repo: source.repo, branch, kind: source.kind, platform, path: entry.path, filename: basename, format: extension, gameId, version: versionMatch?.[1] || '', title, size: entry.size || 0, rawUrl, deployable, upstream: `https://github.com/${source.repo}/blob/${encodeURIComponent(branch)}/${entry.path.split('/').map(encodeURIComponent).join('/')}`, note: source.kind === 'patch' && platform === 'ps5' ? 'PS5-deployment is upstream niet gedocumenteerd; Chimera toont deze patch alleen.' : '' };
  }

  async function syncCheatsV2() {
    const previous = jsonFile(cheatCache, { schema: 1, syncedAt: null, items: [], errors: [] });
    const items = []; const errors = []; const successfulSources = [];
    for (const source of CHEAT_SOURCES) {
      try {
        const tree = await fetchRepoTree(source.repo, source.branch || 'main');
        const candidates = tree.entries.filter(entry => source.formats.includes(path.posix.extname(entry.path).slice(1).toLowerCase()));
        let cursor = 0;
        const sourceItems = [];
        const worker = async () => {
          while (cursor < candidates.length) {
            const entry = candidates[cursor++];
            let normalized = normalizeCheatEntry(source, tree.branch, entry);
            if (source.kind === 'patch' && !normalized?.gameId && normalized?.format === 'xml') {
              try {
                normalized = normalizeCheatEntry(source, tree.branch, entry, await entry.readText(1024 * 1024));
              } catch (_) {}
            }
            if (normalized) sourceItems.push(normalized);
          }
        };
        await Promise.all(Array.from({ length: Math.min(6, Math.max(1, candidates.length)) }, worker));
        items.push(...sourceItems);
        successfulSources.push(source.id);
      } catch (error) {
        errors.push({ sourceId: source.id, error: error.message });
        items.push(...(previous.items || []).filter(item => item.sourceId === source.id));
        logger.warn('[Ecosystem] Cheatbron mislukt', { source: source.id, error: error.message });
      }
      broadcast('ecosystem:cheats-sync', { sourceId: source.id, count: items.length });
    }
    const result = { schema: 1, checkedAt: Date.now(), syncedAt: successfulSources.length ? Date.now() : previous.syncedAt, successfulSources, items, errors };
    writeJson(cheatCache, result); addTimeline('cheats', `${items.length} cheats en patches geïndexeerd.`); return cheatIndex({});
  }

  function cheatIndex({ query = '', platform = 'all', kind = 'all', installedOnly = false, limit = 50, offset = 0 } = {}) {
    const cache = jsonFile(cheatCache, { schema: 1, syncedAt: null, items: [], errors: [] });
    const games = new Map((typeof db.listGames === 'function' ? db.listGames() : []).map(game => [String(game.game_id || '').toUpperCase(), game]));
    const needle = String(query || '').trim().toLowerCase();
    let sourceItems = Array.isArray(cache.items) ? cache.items : [];
    if (needle) sourceItems = sourceItems.filter(item => `${item.title} ${item.gameId} ${item.sourceName} ${item.path}`.toLowerCase().includes(needle));
    if (platform !== 'all') sourceItems = sourceItems.filter(item => item.platform === platform || item.platform === 'ps4-ps5');
    if (kind !== 'all') sourceItems = sourceItems.filter(item => item.kind === kind);
    let items = sourceItems.map(item => {
      const game = games.get(item.gameId) || null;
      const installedVersion = game?.consoleInstalls?.find(install => install.installState === 'observed')?.installedVersion || '';
      const exactVersion = !item.version || !installedVersion ? null : compareVersions(item.version, installedVersion) === 0;
      const compatibility = !game
        ? 'not-installed'
        : exactVersion === true
          ? 'exact'
          : exactVersion === false
            ? 'version-mismatch'
            : item.version
              ? 'version-unknown'
              : 'title-match';
      const recommended = Boolean(game) && (compatibility === 'exact' || compatibility === 'title-match');
      return {
        ...item,
        installed: Number(game?.availability?.confirmedInstallCount || 0) > 0,
        installedTitle: game?.prospero_name || game?.title || '',
        installedVersion,
        versionMatch: exactVersion,
        compatibility,
        recommended,
      };
    });
    if (installedOnly) items = items.filter(item => item.installed);
    const conflictGroups = new Map();
    for (const item of items.filter(entry => entry.gameId)) { const key = `${item.gameId}:${item.version || '*'}`; if (!conflictGroups.has(key)) conflictGroups.set(key, new Set()); conflictGroups.get(key).add(item.format); }
    items = items.map(item => ({ ...item, conflict: item.gameId ? (conflictGroups.get(`${item.gameId}:${item.version || '*'}`)?.size || 0) > 1 : false }));
    const safeLimit = Math.min(100, Math.max(10, Number(limit) || 50));
    const safeOffset = Math.min(items.length, Math.max(0, Number(offset) || 0));
    const page = items.slice(safeOffset, safeOffset + safeLimit);
    return {
      syncedAt: cache.syncedAt,
      errors: cache.errors || [],
      total: items.length,
      offset: safeOffset,
      limit: safeLimit,
      hasMore: safeOffset + page.length < items.length,
      nextOffset: safeOffset + page.length < items.length ? safeOffset + page.length : null,
      previousOffset: safeOffset > 0 ? Math.max(0, safeOffset - safeLimit) : null,
      compatibility: {
        exact: items.filter(item => item.compatibility === 'exact').length,
        titleMatch: items.filter(item => item.compatibility === 'title-match').length,
        versionMismatch: items.filter(item => item.compatibility === 'version-mismatch').length,
        versionUnknown: items.filter(item => item.compatibility === 'version-unknown').length,
      },
      items: page,
    };
  }

  function cheatDestination(item) {
    if (item.sourceId === 'etahen-ps5') return `/data/etaHEN/cheats/${item.format}/${item.filename}`;
    if (item.sourceId === 'goldhen-ps4') return `/user/data/GoldHEN/cheats/${item.format}/${item.filename}`;
    if (item.sourceId === 'game-patches' && item.platform === 'ps4') return `/user/data/GoldHEN/patches/xml/${item.gameId}.xml`;
    throw new Error(L('Upstream documents no safe install destination for this item.', 'Upstream documenteert voor dit item geen veilige installatiebestemming.'));
  }

  async function deployCheat({ key, forceVersion = false, replaceConflicts = false } = {}) {
    ensureFtp(); const item = jsonFile(cheatCache, { items: [] }).items.find(entry => entry.key === String(key || ''));
    if (!item || !item.deployable) throw new Error(L('This item cannot be installed automatically.', 'Dit item kan niet automatisch worden geïnstalleerd.'));
    const game = (typeof db.listGames === 'function' ? db.listGames() : []).find(entry => String(entry.game_id || '').toUpperCase() === item.gameId);
    if (game?.version && item.version && compareVersions(game.version, item.version) !== 0 && !forceVersion) throw new Error(L(`Game version ${game.version} does not match patch/cheat version ${item.version}.`, `Gameversie ${game.version} komt niet overeen met patch/cheatversie ${item.version}.`));
    const deployments = settings.get('ecosystem.cheatDeployments', []) || [];
    const conflicts = deployments.filter(entry => entry.gameId === item.gameId && (entry.version || '') === (item.version || '') && entry.format !== item.format);
    if (conflicts.length && !replaceConflicts) throw new Error(L('Another cheat format is already installed for this game version. Explicitly choose to replace it.', 'Er is al een ander cheatformaat voor deze gameversie geïnstalleerd. Kies expliciet voor vervangen.'));
    const response = await nodeFetch(item.rawUrl, { timeout: 30_000, size: 4 * 1024 * 1024 });
    if (!response.ok) throw new Error(`Download gaf HTTP ${response.status}.`);
    const content = await response.buffer();
    if (item.format === 'json') JSON.parse(content.toString('utf8'));
    for (const conflict of conflicts) {
      try {
        if (await remoteExists(conflict.remotePath)) {
          const backup = await downloadRemote(conflict.remotePath, 4 * 1024 * 1024);
          const directory = path.join(backupRoot, 'cheats', item.gameId); fs.mkdirSync(directory, { recursive: true });
          fs.writeFileSync(path.join(directory, `${Date.now()}-${safeId(path.posix.basename(conflict.remotePath))}`), backup, { mode: 0o640 });
          await ftp.deleteRemote(conflict.remotePath);
        }
      } catch (error) { throw new Error(L(`The conflicting cheat could not be replaced safely: ${error.message}`, `Conflicterende cheat kon niet veilig worden vervangen: ${error.message}`)); }
    }
    const destination = cheatDestination(item);
    if (await remoteExists(destination)) {
      const backup = await downloadRemote(destination, 4 * 1024 * 1024);
      const directory = path.join(backupRoot, 'cheats', item.gameId); fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, `${Date.now()}-${safeId(path.posix.basename(destination))}`), backup, { mode: 0o640 });
    }
    await uploadRemote(destination, content);
    const record = { key: item.key, gameId: item.gameId, version: item.version, format: item.format, sourceId: item.sourceId, remotePath: destination, sha256: sha256(content), deployedAt: Date.now() };
    settings.set('ecosystem.cheatDeployments', [...deployments.filter(entry => entry.key !== item.key && !conflicts.some(conflict => conflict.key === entry.key)), record]);
    addTimeline('cheats', `${item.title} naar ${destination} geïnstalleerd.`);
    return { ok: true, deployment: record, versionWarning: Boolean(game?.version && item.version && compareVersions(game.version, item.version) !== 0) };
  }

  async function listRemoteSaves() {
    const { host, port } = saveOperation.getStore()?.target || captureSaveTarget();
    const response = await fetchImpl(`http://${host}:${port}/api/saves`, { timeout: 15_000, size: 20 * 1024 * 1024 });
    if (!response.ok) throw new Error(L(`Garlic Save Manager answered with HTTP ${response.status}.`, `Garlic Save Manager antwoordde met HTTP ${response.status}.`));
    const data = await response.json();
    const names = knownTitleNames((data.saves || []).map(save => save.title_id));
    // Garlic often reports the title ID as the name; the library knows the real one.
    return { saves: (data.saves || []).map(save => {
      const id = String(save.title_id || '').toUpperCase();
      const reported = String(save.title_name || '').trim();
      return { ...save, title_name: reported && reported.toUpperCase() !== id ? reported : names.get(id) || save.title_id };
    }) };
  }

  // Names for title IDs straight from the library, including games that are not on a drive right now.
  function knownTitleNames(ids) {
    const wanted = [...new Set(ids.map(id => String(id || '').toUpperCase()).filter(id => /^[A-Z]{4}\d{5}$/.test(id)))];
    const names = new Map();
    if (!wanted.length) return names;
    if (typeof db.runQuery !== 'function') {
      for (const game of db.listGames?.() || []) {
        const id = String(game.game_id || '').toUpperCase(), name = game.prospero_name || game.title;
        if (name && wanted.includes(id)) names.set(id, name);
      }
      return names;
    }
    try {
      const rows = db.runQuery(`SELECT UPPER(t.title_id) AS id, COALESCE(NULLIF(g.prospero_name, ''), NULLIF(g.title, ''), NULLIF(t.name, '')) AS name FROM titles t LEFT JOIN games g ON UPPER(g.game_id)=UPPER(t.title_id) WHERE UPPER(t.title_id) IN (${wanted.map(id => `'${id}'`).join(',')})`);
      for (const row of rows || []) if (row.name && !names.has(row.id)) names.set(row.id, row.name);
    } catch (_) { /* names are a nicety; the save list still works with IDs */ }
    return names;
  }

  function safeWebsrvPath(value, { allowRoot = false } = {}) {
    const remote = path.posix.normalize(String(value || '/').replace(/\\/g, '/'));
    if (!remote.startsWith('/') || remote.includes('\0') || remote.split('/').includes('..')) throw new Error(L('Invalid PS5 path.', 'Ongeldig PS5-pad.'));
    if (allowRoot && remote === '/') return remote;
    if (!WEBSRV_BROWSE_ROOTS.some(root => remote === root || remote.startsWith(`${root}/`))) throw new Error(L('This PS5 path is outside the read-only websrv allowlist.', 'Dit PS5-pad valt buiten de read-only websrv-allowlist.'));
    return remote;
  }

  function websrvPathUrl(remotePath, { directory = true } = {}) {
    const segments = safeWebsrvPath(remotePath).split('/').filter(Boolean).map(encodeURIComponent).join('/');
    return `http://${ps5Host()}:8080/fs/${segments}${directory ? '/' : ''}${directory ? '?fmt=json' : ''}`;
  }

  async function websrvFsList({ remotePath = '/' } = {}) {
    const selected = safeWebsrvPath(remotePath, { allowRoot: true });
    if (selected === '/') {
      return { path: '/', parent: null, roots: WEBSRV_BROWSE_ROOTS.map(root => ({ name: root, path: root, isDirectory: true, mode: 'm', size: 0, mtime: 0 })), items: [] };
    }
    const response = await nodeFetch(websrvPathUrl(selected), { timeout: 15_000, size: 8 * 1024 * 1024, redirect: 'manual' });
    if (!response.ok) throw new Error(L(`websrv file list returned HTTP ${response.status}.`, `websrv-bestandslijst gaf HTTP ${response.status}.`));
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error(L('websrv file list has an unexpected format.', 'websrv-bestandslijst heeft een onverwacht formaat.'));
    const items = data.filter(item => item && typeof item === 'object' && !['.', '..'].includes(String(item.name || ''))).slice(0, 10_000).map(item => {
      const name = String(item.name || '').replace(/[\0/\\]/g, '').slice(0, 255);
      const child = safeWebsrvPath(path.posix.join(selected, name));
      return { name, path: child, mode: String(item.mode || ''), isDirectory: ['d', 'm'].includes(String(item.mode || '')), size: Number(item.size || 0), mtime: Number(item.mtime || 0) };
    }).filter(item => item.name);
    const parentCandidate = path.posix.dirname(selected);
    const parent = WEBSRV_BROWSE_ROOTS.some(root => parentCandidate === root || parentCandidate.startsWith(`${root}/`)) ? parentCandidate : '/';
    return { path: selected, parent, roots: [], items };
  }

  async function cacheWebsrvDownload(response, filename, maximum = 512 * 1024 * 1024) {
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > maximum) throw new Error(L(`Download is larger than ${Math.round(maximum / 1024 / 1024)} MB.`, `Download is groter dan ${Math.round(maximum / 1024 / 1024)} MB.`));
    const directory = path.join(paths.cache, 'downloads'); fs.mkdirSync(directory, { recursive: true, mode: 0o750 });
    const safe = safeId(path.posix.basename(filename) || 'ps5-download.bin');
    const stored = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safe}`;
    const destination = path.join(directory, stored); const temporary = `${destination}.part`;
    let bytes = 0;
    try {
      await new Promise((resolve, reject) => {
        const output = fs.createWriteStream(temporary, { mode: 0o640 });
        const fail = error => { response.body.destroy(); output.destroy(); reject(error); };
        response.body.on('data', chunk => { bytes += chunk.length; if (bytes > maximum) fail(new Error('Download overschrijdt de veilige limiet.')); });
        response.body.once('error', fail); output.once('error', fail); output.once('finish', resolve); response.body.pipe(output);
      });
      if (!bytes) throw new Error(L('websrv returned an empty file.', 'websrv leverde een leeg bestand.'));
      fs.renameSync(temporary, destination);
      return { ok: true, filename: safe, size: bytes, sha256: await sha256File(destination), downloadUrl: `/pork-cache/downloads/${encodeURIComponent(stored)}` };
    } catch (error) { fs.rmSync(temporary, { force: true }); throw error; }
  }

  async function websrvFsDownload({ remotePath } = {}) {
    const selected = safeWebsrvPath(remotePath);
    const response = await nodeFetch(websrvPathUrl(selected, { directory: false }), { timeout: 10 * 60 * 1000, size: 0, redirect: 'manual' });
    if (!response.ok) throw new Error(`websrv-download gaf HTTP ${response.status}.`);
    return cacheWebsrvDownload(response, path.posix.basename(selected));
  }

  function safeSmbSegments(value) {
    const raw = String(value || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!raw) return [];
    const segments = raw.split('/');
    if (segments.some(segment => !segment || segment === '.' || segment === '..' || /[\0]/.test(segment))) throw new Error(L('Invalid SMB path.', 'Ongeldig SMB-pad.'));
    return segments.map(segment => segment.slice(0, 255));
  }

  async function websrvSmbList({ sourceId, smbPath = '' } = {}) {
    const source = listRemoteSources().find(item => item.id === String(sourceId || '') && item.protocol === 'smb');
    if (!source) throw new Error(L('Choose a saved SMB source.', 'Kies een opgeslagen SMB-bron.'));
    const segments = safeSmbSegments(smbPath);
    const suffix = segments.length ? `/${segments.map(encodeURIComponent).join('/')}` : '';
    const response = await nodeFetch(`http://${ps5Host()}:8080/smb${suffix}?addr=${encodeURIComponent(source.host)}`, { timeout: 20_000, size: 8 * 1024 * 1024, redirect: 'manual' });
    if (!response.ok) throw new Error(`websrv-SMB-lijst gaf HTTP ${response.status}.`);
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error(L('websrv SMB response has an unexpected format.', 'websrv-SMB-antwoord heeft een onverwacht formaat.'));
    const items = data.slice(0, 10_000).map(item => {
      const name = String(item?.name || '').replace(/[\0/\\]/g, '').slice(0, 255);
      const childSegments = [...segments, name];
      return { name, path: childSegments.join('/'), mode: String(item?.mode || ''), isDirectory: ['d', 'm'].includes(String(item?.mode || '')), size: Number(item?.size || 0), mtime: Number(item?.mtime || 0) };
    }).filter(item => item.name && !['.', '..'].includes(item.name));
    return { source: { id: source.id, label: source.label, host: source.host }, path: segments.join('/'), parent: segments.length ? segments.slice(0, -1).join('/') : null, items };
  }

  async function websrvSmbDownload({ sourceId, smbPath } = {}) {
    const source = listRemoteSources().find(item => item.id === String(sourceId || '') && item.protocol === 'smb');
    if (!source) throw new Error(L('Choose a saved SMB source.', 'Kies een opgeslagen SMB-bron.'));
    const segments = safeSmbSegments(smbPath);
    if (segments.length < 2) throw new Error(L('Choose a file inside an SMB share.', 'Kies een bestand binnen een SMB-share.'));
    const suffix = `/${segments.map(encodeURIComponent).join('/')}`;
    const response = await nodeFetch(`http://${ps5Host()}:8080/smb${suffix}?addr=${encodeURIComponent(source.host)}`, { timeout: 10 * 60 * 1000, size: 0, redirect: 'manual' });
    if (!response.ok) throw new Error(`websrv-SMB-download gaf HTTP ${response.status}.`);
    return cacheWebsrvDownload(response, segments[segments.length - 1]);
  }

  async function garlicRequest(endpoint, { method = 'GET', body = null, timeout = 30_000, size = 2 * 1024 * 1024, target = null } = {}) {
    target ||= saveOperation.getStore()?.target;
    const host = target?.host || ps5Host();
    const port = target?.port || Number(settings.get('savemgr.port', 8082)) || 8082;
    const response = await fetchImpl(`http://${host}:${port}${endpoint}`, {
      method,
      body,
      timeout,
      size,
      headers: body ? { 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length) } : undefined,
    });
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; }
    catch (_) { throw new Error(L(`Garlic returned no valid JSON response for ${endpoint} (HTTP ${response.status}).`, `Garlic gaf geen geldig JSON-antwoord voor ${endpoint} (HTTP ${response.status}).`)); }
    if (!response.ok || data.error) throw new Error(data.error || `Garlic antwoordde met HTTP ${response.status}.`);
    return data;
  }

  // The Saves page reads this on every visit. An offline PS5 takes seconds to time out, so the page
  // reuses a recent answer for the same console; a restore always checks again.
  let lastRestoreCapabilities = null;
  const RESTORE_CHECK_REUSE_MS = { offline: 60_000, online: 15_000 };
  function recentSaveRestoreCapabilities() {
    const { host, port } = captureSaveTarget();
    const last = lastRestoreCapabilities;
    return last && last.host === host && last.port === port && Date.now() - last.result.checkedAt < RESTORE_CHECK_REUSE_MS[last.result.online ? 'online' : 'offline'] ? last.result : null;
  }

  async function saveRestoreCapabilities() {
    const { host, port } = saveOperation.getStore()?.target || captureSaveTarget();
    const result = {
      checkedAt: Date.now(), online: false, port,
      encryptedImport: false, importCheck: false, importFinish: false, usersEndpoint: false,
      automatedRestore: false, ps5Only: true,
      safety: {
        dryRunRequired: true, preRestoreSnapshotRequired: true, exactConfirmationRequired: true,
        accountMismatchBlocked: true, zeroedSfoBlocked: true, automaticResign: false,
        automaticRollback: false, postRestoreVerification: true,
      },
    };
    try {
      const response = await fetchImpl(`http://${host}:${port}/`, { timeout: 10_000, size: 2 * 1024 * 1024 });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const html = await response.text();
      result.online = true;
      result.encryptedImport = html.includes('/api/import_encrypted');
      result.provider = garlicIdentity(html, result.checkedAt);
      result.importCheck = html.includes('/api/import_check');
      result.importFinish = html.includes('/api/import_finish');
      result.usersEndpoint = html.includes('/api/users');
      result.automatedRestore = result.provider.reviewedContract && result.encryptedImport && result.importCheck && result.importFinish && result.usersEndpoint;
      if (!result.automatedRestore) result.reason = L('This Garlic version cannot restore saves by itself yet. Restore them on the PS5 in Garlic.', 'Deze Garlic-versie kan saves nog niet zelf terugzetten. Zet ze terug op de PS5 in Garlic.');
    } catch (error) {
      result.error = error.message;
      result.reason = L('Chimera cannot reach Garlic Save Manager on your PS5. Start Garlic on the PS5 and try again.', 'Chimera bereikt Garlic Save Manager niet op je PS5. Start Garlic op de PS5 en probeer opnieuw.');
    }
    lastRestoreCapabilities = { host, port, result };
    return result;
  }

  async function inspectSaveArchive(file, expectedTitleId = '') {
    const stat = fs.statSync(file);
    if (!stat.isFile() || !stat.size) throw new Error(L('Save backup is empty or not a file.', 'Savebackup is leeg of geen bestand.'));
    if (stat.size > SAVE_RESTORE_MAX_ARCHIVE_BYTES) {
      throw new Error(L(`Automatic restore is limited to ${Math.round(SAVE_RESTORE_MAX_ARCHIVE_BYTES / 1024 / 1024)} MB; download and import this larger archive manually.`, `Geautomatiseerd herstel is begrensd tot ${Math.round(SAVE_RESTORE_MAX_ARCHIVE_BYTES / 1024 / 1024)} MB; download en importeer dit grotere archief handmatig.`));
    }
    const buffer = fs.readFileSync(file);
    if (buffer.length < 4 || buffer.readUInt32LE(0) !== 0x04034b50) throw new Error(L('Save backup is not a valid ZIP archive.', 'Savebackup is geen geldig ZIP-archief.'));
    // CRC checking in loadAsync inflates every entry before size validation.
    const zip = await JSZip.loadAsync(buffer, { checkCRC32: false, createFolders: false });
    const entries = Object.values(zip.files).filter(entry => !entry.dir);
    if (!entries.length || entries.length > SAVE_RESTORE_MAX_ENTRIES) throw new Error(L(`Save backup must contain 1 to ${SAVE_RESTORE_MAX_ENTRIES} files.`, `Savebackup moet 1 tot ${SAVE_RESTORE_MAX_ENTRIES} bestanden bevatten.`));
    const expected = String(expectedTitleId || '').toUpperCase();
    let totalUncompressed = 0;
    const inspected = [];
    for (const entry of entries) {
      const normalized = path.posix.normalize(String(entry.name || '').replace(/\\/g, '/'));
      if (!normalized || normalized.startsWith('/') || normalized.startsWith('../') || normalized.includes('/../')) throw new Error(L('Save backup contains an unsafe path.', 'Savebackup bevat een onveilig pad.'));
      const parts = normalized.split('/').filter(Boolean);
      if (parts.length !== 2 || !/^PPSA\d{5}$/.test(parts[0]) || !/^sdimg_[A-Za-z0-9._-]+$/.test(parts[1])) {
        throw new Error(L(`Unsupported save file in archive: ${normalized}. Only encrypted PS5 saves are restored automatically.`, `Niet-ondersteund savebestand in archief: ${normalized}. Alleen versleutelde PS5-saves worden automatisch hersteld.`));
      }
      if (expected && parts[0] !== expected) throw new Error(`Archief bevat ${parts[0]}, maar manifest verwacht ${expected}.`);
      const declared = Number(entry._data?.uncompressedSize || 0);
      totalUncompressed += declared;
      if (totalUncompressed > SAVE_RESTORE_MAX_ARCHIVE_BYTES) throw new Error(L('Extracted save backup exceeds the safe restore limit.', 'Uitgepakte savebackup overschrijdt de veilige herstelgrens.'));
      const content = await readZipEntryBounded(entry, declared);
      if (!content.length || content.length !== declared) throw new Error(L(`Save file ${parts[1]} is empty or incomplete.`, `Savebestand ${parts[1]} is leeg of onvolledig.`));
      if (crc32(content) !== (Number(entry._data.crc32) >>> 0)) throw new Error(L('Save archive CRC verification failed.', 'CRC-verificatie van het savearchief is mislukt.'));
      inspected.push({
        path: normalized, titleId: parts[0], name: parts[1], bytes: content.length,
        sha256: sha256(content), backup: /^sdimg_sce_bu_/i.test(parts[1]),
      });
    }
    const titleIds = [...new Set(inspected.map(entry => entry.titleId))];
    if (titleIds.length !== 1) throw new Error('Savebackup bevat meerdere title ID\'s.');
    return { format: 'garlic-encrypted-ps5-title', titleId: titleIds[0], archiveBytes: stat.size, totalBytes: totalUncompressed, entries: inspected };
  }

  function saveSnapshotItem(id) {
    const item = listSaveVault().find(entry => entry.id === String(id || ''));
    if (!item) throw new Error(L('Save backup not found.', 'Savebackup niet gevonden.'));
    const directory = path.resolve(saveVaultRoot, item.titleId);
    const source = path.resolve(directory, item.file);
    if (!source.startsWith(directory + path.sep) || !fs.existsSync(source)) throw new Error(L('Save backup file is missing or outside the vault.', 'Savebackupbestand ontbreekt of ligt buiten de kluis.'));
    return { item, source };
  }

  async function verifySaveSnapshot({ id } = {}) {
    const { item, source } = saveSnapshotItem(id);
    const actualHash = await sha256File(source);
    if (!/^[a-f0-9]{64}$/i.test(String(item.sha256 || '')) || actualHash !== String(item.sha256).toLowerCase()) {
      return { ok: false, id: item.id, titleId: item.titleId, manifestSha256: item.sha256 || null, actualSha256: actualHash, error: L('SHA-256 does not match; restore is blocked.', 'SHA-256 komt niet overeen; herstel is geblokkeerd.') };
    }
    try {
      const archive = await inspectSaveArchive(source, item.titleId);
      return { ok: true, id: item.id, titleId: item.titleId, manifestSha256: item.sha256, actualSha256: actualHash, archive };
    } catch (error) {
      return { ok: false, id: item.id, titleId: item.titleId, manifestSha256: item.sha256, actualSha256: actualHash, error: error.message };
    }
  }

  async function garlicUsers() {
    const data = await garlicRequest('/api/users');
    const source = Array.isArray(data) ? data : (data.users || []);
    return source.map(user => ({
      uid: String(user.uid || user.id || user.user_id || '').trim(),
      name: String(user.name || user.username || user.online_id || user.uid || '').trim().slice(0, 120),
    })).filter(user => /^[a-f0-9]{8,16}$/i.test(user.uid));
  }

  function saveSetFingerprint(items) {
    const normalized = items.map(item => ({
      titleId: String(item.title_id || '').toUpperCase(), uid: String(item.uid || ''),
      name: String(item.save_name || ''), slotDirectory: String(item.dir || ''), path: String(item.path || ''), backup: Boolean(item.backup), usb: item.usb === true, type: String(item.type || ''),
    })).sort((left, right) => `${left.uid}:${left.name}:${left.path}`.localeCompare(`${right.uid}:${right.name}:${right.path}`));
    return sha256(Buffer.from(JSON.stringify(normalized)));
  }

  const saveTargetIdentity = () => JSON.stringify(captureSaveTarget());
  function saveContentFingerprint(archive) {
    const entries = archive.entries.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }))
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    return sha256(Buffer.from(JSON.stringify(entries)));
  }

  async function downloadSaveExport(titleId, destination, maximum, onProgress = () => {}, target = null) {
    target ||= saveOperation.getStore()?.target;
    const host = target?.host || ps5Host(); const port = target?.port || Number(settings.get('savemgr.port', 8082)) || 8082;
    const response = await fetchImpl(`http://${host}:${port}/api/export_title?id=${encodeURIComponent(titleId)}`, { timeout: 30 * 60 * 1000, size: 0 });
    if (!response.ok) { response.body?.destroy(); throw new Error(`Garlic-export HTTP ${response.status}.`); }
    if (Number(response.headers.get('content-length')) > maximum) {
      response.body?.destroy();
      throw new Error(L('Save archive exceeds the safe size limit.', 'Savearchief overschrijdt de veilige groottebegrenzing.'));
    }
    let bytes = 0;
    const limiter = new Transform({ transform(chunk, encoding, callback) {
      bytes += chunk.length;
      if (bytes > maximum) return callback(new Error(L('Save archive exceeds the safe size limit.', 'Savearchief overschrijdt de veilige groottebegrenzing.')));
      onProgress(bytes);
      callback(null, chunk);
    } });
    let created = false;
    const output = fs.createWriteStream(destination, { mode: 0o640, flags: 'wx' });
    output.once('open', () => { created = true; });
    try {
      await pipeline(response.body, limiter, output);
      if (!bytes) throw new Error(L('Garlic returned an empty save archive.', 'Garlic leverde een leeg savearchief.'));
      return bytes;
    } catch (error) { if (created) fs.rmSync(destination, { force: true }); throw error; }
  }

  async function inspectDestinationContent(titleId) {
    fs.mkdirSync(paths.tmp, { recursive: true });
    const temporary = path.join(paths.tmp, `save-dry-run-${crypto.randomBytes(16).toString('hex')}.zip`);
    try {
      await downloadSaveExport(titleId, temporary, SAVE_RESTORE_MAX_ARCHIVE_BYTES);
      return saveContentFingerprint(await inspectSaveArchive(temporary, titleId));
    } finally { fs.rmSync(temporary, { force: true }); }
  }

  async function planSaveRestore({ id, targetUid = '' } = {}) {
    const targetIdentity = saveTargetIdentity();
    for (const [token, plan] of saveRestorePlans) if (plan.expiresAt <= Date.now()) saveRestorePlans.delete(token);
    const capabilities = await saveRestoreCapabilities();
    if (!capabilities.automatedRestore) throw new Error(capabilities.reason || 'Garlic-import is niet veilig beschikbaar.');
    const verification = await verifySaveSnapshot({ id });
    if (!verification.ok) throw new Error(verification.error || 'Savebackup kon niet worden geverifieerd.');
    if (verification.archive.entries.some(entry => entry.backup)) throw new Error(L('This archive includes backup-slot files whose embedded slot mapping is unproven. Download it for manual review; no save was imported.', 'Dit archief bevat backupslotbestanden waarvan de interne slotkoppeling niet bewezen is. Download het voor handmatige controle; er is geen save geïmporteerd.'));
    if (!/^PPSA\d{5}$/.test(verification.titleId)) throw new Error(L('Automatic restore is currently allowed only for PS5 PPSA saves.', 'Automatisch herstel is voorlopig uitsluitend voor PS5 PPSA-saves toegestaan.'));
    const [remote, users] = await Promise.all([listRemoteSaves(), garlicUsers()]);
    const existing = remote.saves.filter(save => String(save.title_id || '').toUpperCase() === verification.titleId);
    const candidateUids = [...new Set(existing.map(save => String(save.uid || '')).filter(Boolean))];
    let uid = String(targetUid || '').trim();
    if (!uid && candidateUids.length === 1) [uid] = candidateUids;
    if (!uid && users.length === 1) uid = users[0].uid;
    if (!uid && users.length > 1) return { requiresTargetUser: true, id: verification.id, titleId: verification.titleId, users };
    if (!users.some(user => user.uid.toLowerCase() === uid.toLowerCase())) throw new Error(L('The target user could not be determined safely.', 'De doelgebruiker kon niet veilig worden vastgesteld.'));
    const targetExisting = existing.filter(save => String(save.uid || '').toLowerCase() === uid.toLowerCase());
    if (candidateUids.some(candidate => candidate.toLowerCase() !== uid.toLowerCase()))
      throw new Error(L('This title has saves for multiple users; its export cannot be scoped safely.', 'Deze titel heeft saves voor meerdere gebruikers; de export kan niet veilig worden afgebakend.'));
    const targetContentFingerprint = targetExisting.length ? await inspectDestinationContent(verification.titleId) : null;
    if (targetIdentity !== saveTargetIdentity()) throw new Error(L('The selected console changed during the dry run.', 'De geselecteerde console wijzigde tijdens de dry-run.'));
    const token = crypto.randomBytes(32).toString('base64url');
    const plan = {
      schema: 1, token, snapshotId: verification.id, titleId: verification.titleId, targetUid: uid,
      createdAt: Date.now(), expiresAt: Date.now() + SAVE_RESTORE_PLAN_TTL_MS,
      snapshotSha256: verification.actualSha256, remoteFingerprint: saveSetFingerprint(targetExisting),
      targetIdentity, targetContentFingerprint, provider: capabilities.provider,
      target: { host: ps5Host(), port: Number(settings.get('savemgr.port', 8082)) || 8082 },
      archive: verification.archive,
      impact: {
        existingSaves: targetExisting.map(save => ({ name: save.save_name, slotDirectory: save.dir || null, uid: save.uid, type: save.type || null, backup: Boolean(save.backup), path: save.path })),
        incomingSaves: verification.archive.entries.map(entry => ({ name: entry.name, backup: entry.backup, bytes: entry.bytes, sha256: entry.sha256 })),
        overwriteLikely: targetExisting.length > 0,
      },
      safeguards: capabilities.safety,
      confirmationPhrase: `HERSTEL ${verification.titleId}`,
    };
    saveRestorePlans.set(token, plan);
    return { ...plan, token, targetUser: users.find(user => user.uid.toLowerCase() === uid.toLowerCase()) };
  }

  async function executeSaveRestore({ token, phrase } = {}) {
    if (saveRestoreInProgress) throw new Error(L('A save restore is already running.', 'Er loopt al een saveherstel.'));
    const plan = saveRestorePlans.get(String(token || ''));
    if (!plan || plan.expiresAt <= Date.now()) throw new Error(L('Restore plan is missing or has expired; create a new dry-run plan.', 'Herstelplan ontbreekt of is verlopen; maak een nieuw dry-runplan.'));
    if (String(phrase || '') !== plan.confirmationPhrase) throw new Error(L(`Type exactly ${plan.confirmationPhrase} to restore.`, `Typ exact ${plan.confirmationPhrase} om te herstellen.`));
    saveRestorePlans.delete(plan.token);
    saveRestoreInProgress = true;
    let preRestoreSnapshot = null;
    let postRestoreSnapshot = null;
    const restored = [];
    const assertTarget = () => { if (plan.targetIdentity !== saveTargetIdentity()) throw new Error(L('The selected console changed; create a new restore plan.', 'De geselecteerde console is gewijzigd; maak een nieuw herstelplan.')); };
    const request = (endpoint, options = {}) => garlicRequest(endpoint, { ...options, target: plan.target });
    try {
      assertTarget();
      const capabilities = await saveRestoreCapabilities();
      if (!capabilities.automatedRestore) throw new Error(L('Garlic import capabilities have changed; restore is blocked.', 'Garlic-importcapabilities zijn gewijzigd; herstel is geblokkeerd.'));
      if (capabilities.provider.observedVersion !== plan.provider?.observedVersion) throw new Error(L('The save provider changed since the dry run.', 'De saveprovider wijzigde sinds de dry-run.'));
      const verification = await verifySaveSnapshot({ id: plan.snapshotId });
      if (!verification.ok || verification.actualSha256 !== plan.snapshotSha256) throw new Error('De geselecteerde snapshot is sinds de dry-run gewijzigd.');
      const remote = await listRemoteSaves();
      const current = remote.saves.filter(save => String(save.title_id || '').toUpperCase() === plan.titleId && String(save.uid || '').toLowerCase() === plan.targetUid.toLowerCase());
      if (remote.saves.some(save => String(save.title_id || '').toUpperCase() === plan.titleId && String(save.uid || '').toLowerCase() !== plan.targetUid.toLowerCase()))
        throw new Error(L('Save user scope changed since the dry run.', 'De gebruikersafbakening van de saves wijzigde sinds de dry-run.'));
      if (saveSetFingerprint(current) !== plan.remoteFingerprint) throw new Error(L('The saves on the PS5 changed since the dry run; restore was cancelled.', 'De saves op de PS5 zijn sinds de dry-run gewijzigd; herstel is geannuleerd.'));

      assertTarget();
      preRestoreSnapshot = await snapshotSaveTitleForTarget({ titleId: plan.titleId, enforceRetention: false, purpose: 'pre-restore' }, plan.target);
      const preVerification = await verifySaveSnapshot({ id: preRestoreSnapshot.id });
      if (!preVerification.ok) throw new Error(L(`The required pre-restore snapshot could not be verified: ${preVerification.error}`, `De verplichte pre-restore snapshot kon niet worden geverifieerd: ${preVerification.error}`));
      if (plan.targetContentFingerprint && saveContentFingerprint(preVerification.archive) !== plan.targetContentFingerprint)
        throw new Error(L('Destination save contents changed since the dry run; restore was cancelled.', 'De inhoud van de doelsaves wijzigde sinds de dry-run; herstel is geannuleerd.'));
      assertTarget();

      const { source } = saveSnapshotItem(plan.snapshotId);
      const zip = await JSZip.loadAsync(fs.readFileSync(source), { checkCRC32: false, createFolders: false });
      for (const expected of plan.archive.entries) {
        assertTarget();
        const entry = zip.file(expected.path);
        if (!entry) throw new Error(L(`Archive file missing during restore: ${expected.path}.`, `Archiefbestand ontbreekt tijdens herstel: ${expected.path}.`));
        const content = await readZipEntryBounded(entry, expected.bytes);
        if (sha256(content) !== expected.sha256) throw new Error(L(`Archive file changed during restore: ${expected.name}.`, `Archiefbestand wijzigde tijdens herstel: ${expected.name}.`));
        let imported;
        try {
          assertTarget();
          imported = await request(`/api/import_encrypted?uid=${encodeURIComponent(plan.targetUid)}`, {
            method: 'POST', body: content, timeout: 30 * 60 * 1000, size: 2 * 1024 * 1024,
          });
          if (String(imported.title_id || '').toUpperCase() !== plan.titleId) throw new Error(`Garlic detecteerde onverwacht ${imported.title_id || 'geen title ID'}.`);
          if (String(imported.dir_name || '') !== expected.name.slice('sdimg_'.length)) throw new Error(L('The imported save slot differs from the selected archive entry.', 'Het geïmporteerde saveslot wijkt af van het geselecteerde archiefbestand.'));
          if (imported.sfo_zeroed) throw new Error(L('Garlic detected a zeroed param.sfo; force import is blocked.', 'Garlic detecteerde een nulgestelde param.sfo; force-import is geblokkeerd.'));
          if (imported.match !== true) throw new Error(L('Account ID does not match; automatic resigning is blocked.', 'Account-ID komt niet overeen; automatisch resignen is geblokkeerd.'));
          const knownAccount = value => typeof value === 'string' && /^[a-f0-9]{16}$/i.test(value) && !/^0{16}$/.test(value);
          if (!knownAccount(imported.save_aid) || !knownAccount(imported.user_aid) || imported.save_aid.toLowerCase() !== imported.user_aid.toLowerCase())
            throw new Error(L('Explicit known account IDs must match; automatic resigning and unknown-account imports are blocked.', 'Expliciete bekende account-ID’s moeten overeenkomen; automatisch resignen en imports met onbekend account zijn geblokkeerd.'));
          assertTarget();
          const finished = await request(`/api/import_finish?uid=${encodeURIComponent(plan.targetUid)}`, { timeout: 5 * 60 * 1000 });
          assertTarget();
          if (String(finished.title_id || '').toUpperCase() !== plan.titleId) throw new Error(L('Garlic confirmed an unexpected title ID after the import.', 'Garlic bevestigde een onverwachte title ID na import.'));
          if (finished.dir_name !== imported.dir_name) throw new Error(L('Garlic confirmed a different save slot after import.', 'Garlic bevestigde een ander saveslot na import.'));
          restored.push({ name: expected.name, bytes: expected.bytes, sha256: expected.sha256, dirName: finished.dir_name || null, ok: true });
        } catch (error) {
          try { await request('/api/unmount', { timeout: 30_000 }); } catch (_) {}
          restored.push({ name: expected.name, ok: false, error: error.message });
          throw error;
        }
      }

      assertTarget();
      postRestoreSnapshot = await snapshotSaveTitleForTarget({ titleId: plan.titleId, enforceRetention: false, purpose: 'post-restore-verification' }, plan.target);
      const postVerification = await verifySaveSnapshot({ id: postRestoreSnapshot.id });
      if (!postVerification.ok) throw new Error(L(`The restore ran, but the verification snapshot failed: ${postVerification.error}`, `Herstel is uitgevoerd, maar de verificatiesnapshot faalde: ${postVerification.error}`));
      const expectedByName = new Map(plan.archive.entries.map(entry => [entry.name, entry.sha256]));
      const matchingEntries = postVerification.archive.entries.filter(entry => expectedByName.get(entry.name) === entry.sha256).length;
      if (matchingEntries !== expectedByName.size) throw new Error(L(`The restore ran, but only ${matchingEntries}/${expectedByName.size} saves were verified byte for byte.`, `Herstel is uitgevoerd, maar slechts ${matchingEntries}/${expectedByName.size} saves zijn bytegelijk geverifieerd.`));
      assertTarget();
      addTimeline('save-vault', `${plan.titleId} veilig hersteld en bytegelijk geverifieerd.`);
      return { ok: true, titleId: plan.titleId, targetUid: plan.targetUid, restored, preRestoreSnapshot, postRestoreSnapshot, verifiedEntries: matchingEntries };
    } catch (error) {
      addTimeline('save-vault', `Herstel van ${plan.titleId} gestopt: ${error.message}`, 'error', { restored: restored.length });
      error.restoreState = { titleId: plan.titleId, restored, preRestoreSnapshot, postRestoreSnapshot, automaticRollbackAttempted: false };
      throw error;
    } finally {
      saveRestoreInProgress = false;
    }
  }

  function listSaveVault() {
    const output = [];
    const walk = directory => {
      if (!fs.existsSync(directory)) return;
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (entry.isFile() && entry.name.endsWith('.json')) { try { const manifest = JSON.parse(fs.readFileSync(file, 'utf8')); if (manifest?.schema === 1 && manifest?.file) output.push(manifest); } catch (_) {} }
      }
    };
    walk(saveVaultRoot);
    const names = knownTitleNames(output.map(item => item.titleId));
    return output.map(item => names.has(String(item.titleId || '').toUpperCase()) ? { ...item, titleName: names.get(String(item.titleId).toUpperCase()) } : item)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  function enforceSaveRetention(titleId) {
    const retention = Math.min(100, Math.max(1, Number(settings.get('ecosystem.saveVaultRetention', 10)) || 10));
    for (const stale of saveRetentionVictims(listSaveVault().filter(item => item.titleId === titleId), retention)) {
      const directory = path.join(saveVaultRoot, titleId); const zip = path.join(directory, stale.file); const manifest = path.join(directory, `${stale.id}.json`);
      if (zip.startsWith(directory + path.sep)) fs.rmSync(zip, { force: true });
      if (manifest.startsWith(directory + path.sep)) fs.rmSync(manifest, { force: true });
    }
  }

  async function snapshotSaveTitle(input = {}) {
    return snapshotSaveTitleForTarget(input, null);
  }

  // Internal target parameter never comes from a command payload.
  async function snapshotSaveTitleForTarget({ titleId, enforceRetention = true, purpose = 'scheduled-or-manual' } = {}, target = null) {
    target ||= saveOperation.getStore()?.target || captureSaveTarget();
    const id = String(titleId || '').toUpperCase();
    if (!/^(?:CUSA|PPSA)\d{5}$/.test(id)) throw new Error(L('Invalid game ID for save backup.', 'Ongeldige game-ID voor savebackup.'));
    const inventory = await listRemoteSaves();
    const selected = inventory.saves.filter(save => String(save.title_id || '').toUpperCase() === id);
    const owners = [...new Set(selected.map(save => String(save.uid || '').toLowerCase()))];
    if (owners.length !== 1 || !/^[a-f0-9]{8,16}$/.test(owners[0])) throw new Error(L('A title-wide export needs one verified local user; ambiguous exports are blocked.', 'Een export per game vereist één geverifieerde lokale gebruiker; onduidelijke exports zijn geblokkeerd.'));
    const port = target?.port || Number(settings.get('savemgr.port', 8082)) || 8082;
    const createdAt = Date.now(); const snapshotId = `${createdAt}-${crypto.randomBytes(4).toString('hex')}`;
    const directory = path.join(saveVaultRoot, id); fs.mkdirSync(directory, { recursive: true, mode: 0o750 });
    const filename = `${snapshotId}.zip`; const destination = path.join(directory, filename); const temporary = `${destination}.part`;
    const maximum = ['pre-restore', 'post-restore-verification'].includes(purpose) ? SAVE_RESTORE_MAX_ARCHIVE_BYTES : 20 * 1024 * 1024 * 1024;
    const bytes = await downloadSaveExport(id, temporary, maximum, bytes => broadcast('ecosystem:save-progress', { titleId: id, bytes }), target);
    fs.renameSync(temporary, destination);
    const manifest = { schema: 1, id: snapshotId, titleId: id, createdAt, file: filename, bytes, sha256: await sha256File(destination), source: `garlic-savemgr:${port}`, target, userId: owners[0], slots: selected.map(save => ({ directory: save.dir || null, name: save.save_name || null, type: save.type || null })), purpose };
    writeJson(path.join(directory, `${snapshotId}.json`), manifest); if (enforceRetention) enforceSaveRetention(id); addTimeline('save-vault', `Savebackup voor ${id} gemaakt (${purpose}).`); return manifest;
  }

  async function snapshotAllSaves() {
    const remote = await listRemoteSaves(); const ids = [...new Set(remote.saves.map(save => String(save.title_id || '').toUpperCase()).filter(id => /^(?:CUSA|PPSA)\d{5}$/.test(id)))];
    const results = [];
    for (const titleId of ids) { try { results.push({ titleId, ok: true, snapshot: await snapshotSaveTitle({ titleId }) }); } catch (error) { results.push({ titleId, ok: false, error: error.message }); } }
    return { total: ids.length, succeeded: results.filter(item => item.ok).length, failed: results.filter(item => !item.ok).length, results };
  }

  function downloadSaveSnapshot({ id } = {}) {
    const item = listSaveVault().find(entry => entry.id === String(id || ''));
    if (!item) throw new Error(L('Save backup not found.', 'Savebackup niet gevonden.'));
    const source = path.join(saveVaultRoot, item.titleId, item.file); const directory = path.join(paths.cache, 'downloads'); fs.mkdirSync(directory, { recursive: true });
    const stored = `${Date.now()}-${safeId(item.titleId)}-saves.zip`; fs.copyFileSync(source, path.join(directory, stored));
    return { ok: true, filename: `${item.titleId}-saves-${new Date(item.createdAt).toISOString().slice(0, 10)}.zip`, downloadUrl: `/pork-cache/downloads/${encodeURIComponent(stored)}`, size: item.bytes };
  }

  function deleteSaveSnapshot({ id } = {}) {
    const item = listSaveVault().find(entry => entry.id === String(id || ''));
    if (!item) return { ok: false };
    const directory = path.join(saveVaultRoot, item.titleId);
    for (const target of [path.join(directory, item.file), path.join(directory, `${item.id}.json`)]) if (target.startsWith(directory + path.sep)) fs.rmSync(target, { force: true });
    return { ok: true };
  }

  function startTimeline({ port } = {}) {
    if (timelineSocket) stopTimeline();
    const host = ps5Host(); const selected = Number(port || settings.get('ecosystem.klogPort', 9081) || 9081);
    if (!Number.isInteger(selected) || selected < 1 || selected > 65535) throw new Error(L('Invalid klog port.', 'Ongeldige klogpoort.'));
    settings.set('ecosystem.klogPort', selected);
    timelineState = { connected: false, port: selected, startedAt: Date.now(), error: null };
    const socket = net.createConnection({ host, port: selected }); timelineSocket = socket;
    socket.setEncoding('utf8'); socket.setTimeout(0);
    socket.on('connect', () => { timelineState.connected = true; addTimeline('klog', `Verbonden met ${host}:${selected}.`); });
    socket.on('data', chunk => {
      timelineBuffer += chunk;
      const lines = timelineBuffer.split(/\r?\n/); timelineBuffer = lines.pop() || '';
      lines.forEach(line => addTimeline('klog', line));
    });
    socket.on('error', error => { timelineState.error = error.message; addTimeline('klog', error.message, 'error'); });
    socket.on('close', () => { timelineState.connected = false; if (timelineSocket === socket) timelineSocket = null; });
    return timelineStatus();
  }

  function stopTimeline() {
    if (timelineBuffer.trim()) addTimeline('klog', timelineBuffer);
    timelineBuffer = '';
    if (timelineSocket) { timelineSocket.destroy(); timelineSocket = null; }
    timelineState.connected = false;
    if (timelineOptions().enabled) compactTimeline();
    return timelineStatus();
  }

  function timelineStatus(input = {}) {
    const query = String(input.search || '').trim().toLowerCase().slice(0, 200);
    const source = safeId(input.source || '');
    const level = ['info', 'warning', 'error'].includes(input.level) ? input.level : '';
    const limit = Math.max(1, Math.min(5_000, Number(input.limit) || 500));
    const events = timeline.filter(event => (!query || `${event.source} ${event.message}`.toLowerCase().includes(query)) && (!source || event.source === source) && (!level || event.level === level)).slice(-limit);
    return { state: { ...timelineState }, options: timelineOptions(), total: timeline.length, filtered: events.length, events };
  }

  function configureTimeline(input = {}) {
    if (input.enabled !== undefined) settings.set('ecosystem.timeline.persistenceEnabled', input.enabled === true);
    if (input.retentionDays !== undefined) settings.set('ecosystem.timeline.retentionDays', Math.max(1, Math.min(365, Number(input.retentionDays) || 14)));
    if (input.maxEvents !== undefined) settings.set('ecosystem.timeline.maxEvents', Math.max(100, Math.min(50_000, Number(input.maxEvents) || 5_000)));
    if (timelineOptions().enabled) compactTimeline();
    return timelineStatus();
  }

  function exportTimeline(input = {}) {
    const result = timelineStatus({ ...input, limit: Math.min(50_000, Number(input.limit) || 50_000) });
    return JSON.stringify({ schema: 1, exportedAt: new Date().toISOString(), redacted: true, profileHostIncluded: false, options: result.options, events: result.events }, null, 2) + '\n';
  }

  async function importConsoleLogs() {
    const historyIdentity = () => {
      const { connectionRevision: _transportRevision, ...consoleContext } = getConsoleContext() || {};
      return JSON.stringify({ host: settings.get('ftp.host', ''), endpoint: ftp.connectionIdentity?.() || null, consoleContext });
    };
    const expectedHistoryTarget = historyIdentity();
    const helperLogContext = () => ({ ...getConsoleContext(), host: settings.get('ftp.host', ''),
      ftpPort: Number(ftp.connectionIdentity?.()?.port || settings.get('ftp.port', 21)) });
    const expectedHelperContext = helperLogContext();
    const helperReader = createBoundedConsoleReader({ ftp, tmpRoot: paths.tmp, getContext: helperLogContext });
    const definitions = [
      { source: 'etahen', path: '/data/etaHEN/etaHEN.log' },
      { source: 'shadowmount', path: '/data/shadowmount/debug.log' },
      // Pinned PS5Upload 5.4.19 main.c persists these even when port 9114 is gone.
      { source: 'ps5upload-stderr', path: '/data/ps5upload/stderr.log', bounded: true },
      { source: 'ps5upload-startup', path: '/data/ps5upload/startup.log', bounded: true },
      { source: 'ps5upload-startup-fallback', path: '/data/ps5upload_startup.log', bounded: true },
      ...ITEMZFLOW_LOGS.map(log => ({ source: `itemzflow-${log.id}`, path: log.path })),
    ];
    const result = [];
    for (const definition of definitions) {
      try {
        const observed = definition.bounded
          ? await helperReader.read(definition.path, 8 * 1024 * 1024, expectedHelperContext)
          : { data: await downloadRemote(definition.path, 8 * 1024 * 1024) };
        if (definition.bounded) helperReader.assertContext(expectedHelperContext);
        const text = observed.data.toString('utf8').slice(-256 * 1024);
        text.split(/\r?\n/).filter(Boolean).slice(-500).forEach(line => addTimeline(definition.source, line));
        result.push({ ...definition, ok: true, ...(observed.evidence ? { evidence: observed.evidence } : {}) });
      } catch (error) { result.push({ ...definition, ok: false, error: error.message }); }
    }
    const history = await serializeConsole(async () => {
      const read = createPs5ErrorHistoryReader({ ftp, tmpRoot: paths.tmp, targetIdentity: historyIdentity, expectedTarget: expectedHistoryTarget });
      return read();
    }).catch(error => ({ error: error.message }));
    if (!history.error && historyIdentity() !== expectedHistoryTarget) history.error = L('The selected console changed before error-history publication.', 'De geselecteerde console wijzigde voordat de foutgeschiedenis werd getoond.');
    if (history.error) result.push({ source: 'ps5-error-history', ok: false, error: history.error });
    else {
      for (const entry of history.entries) addTimeline('ps5-error-history', `${entry.filename}: ${JSON.stringify(entry.record)}`);
      for (const entry of history.failures) addTimeline('ps5-error-history', `${entry.filename}: ${entry.code}`, 'warning');
      result.push({ source: 'ps5-error-history', ok: history.failures.length === 0 && history.rejected === 0, selected: history.selected, rejected: history.rejected, entries: history.entries.map(({ record, ...identity }) => identity), failures: history.failures });
    }
    return { imported: result, ...timelineStatus() };
  }

  async function itemzflowStatus() {
    const games = (db.listGames?.() || []).filter(game => Number(game.installed || 0) === 1 || game.ftp_path);
    const nfsSources = listRemoteSources().filter(source => source.protocol === 'nfs').map(source => ({ id: source.id, label: source.label, host: source.host, port: source.port, path: source.path }));
    const logs = [];
    for (const definition of ITEMZFLOW_LOGS) {
      try { logs.push(parseItemzflowLog((await itemzflowLogTail.read(definition.path)).text, definition)); }
      catch (error) { logs.push({ ...definition, online: false, bytes: 0, lines: 0, errorCount: 0, warningCount: 0, fatalCount: 0, events: [], recentLogs: [], error: error.message }); }
    }
    const onlineLogs = logs.filter(log => log.online);
    const events = onlineLogs.flatMap(log => log.events).sort((left, right) => Number(right.at || 0) - Number(left.at || 0)).slice(0, 400);
    const recentLogs = onlineLogs.flatMap(log => log.recentLogs).sort((left, right) => Number(right.at || 0) - Number(left.at || 0)).slice(0, 800);
    const latestProgress = onlineLogs.map(log => log.latestProgress).filter(Boolean).sort((left, right) => Number(right.at || 0) - Number(left.at || 0))[0] || null;
    const health = {
      available: onlineLogs.length, missing: logs.length - onlineLogs.length,
      errors: logs.reduce((total, log) => total + log.errorCount, 0), warnings: logs.reduce((total, log) => total + log.warningCount, 0), fatals: logs.reduce((total, log) => total + log.fatalCount, 0),
    };
    health.state = health.fatals || health.errors ? 'error' : health.warnings ? 'warning' : onlineLogs.length ? 'ok' : 'offline';
    return {
      checkedAt: Date.now(), online: onlineLogs.length > 0, logPath: ITEMZFLOW_LOGS[0].path,
      lines: logs.reduce((total, log) => total + log.lines, 0), latestProgress, events, recentLogs, logs, health,
      error: onlineLogs.length ? null : logs.map(log => log.error).filter(Boolean).join(' · '),
      games: { installed: games.filter(game => Number(game.availability?.confirmedInstallCount || 0) > 0).length, items: games.slice(0, 500).map(game => ({ gameId: game.game_id, title: game.prospero_name || game.title || game.game_id, version: game.consoleInstalls?.find(install => install.installState === 'observed')?.installedVersion || '', path: game.ftp_path || '' })) }, nfsSources,
    };
  }

  function stop() { stopTimeline(); }

  return {
    overview, serviceStatus,
    listComponents, refreshComponents, setReleaseChannel,
    getEtaHenConfig, previewEtaHen, applyEtaHen, etaHistory, restoreEtaHen,
    scanHomebrew, listHomebrew, launchHomebrew, pacbrewCatalog, pacbrewPackage, linuxLab,
    websrvFsList, websrvFsDownload, websrvSmbList, websrvSmbDownload,
    listRemoteSources, saveRemoteSource, removeRemoteSource, testRemoteSource, remoteWebUis,
    scanPlugins, listPlugins, inspectPlugin, togglePlugin, installPlugin,
    syncCheatsV2, cheatIndex, deployCheat,
    listRemoteSaves: queuedSave(listRemoteSaves), listSaveVault, snapshotSaveTitle: queuedSave(snapshotSaveTitle, true), snapshotAllSaves: queuedSave(snapshotAllSaves, true), downloadSaveSnapshot, deleteSaveSnapshot,
    saveRestoreCapabilities: (queued => (...args) => recentSaveRestoreCapabilities() || queued(...args))(queuedSave(saveRestoreCapabilities)), verifySaveSnapshot, planSaveRestore: queuedSave(planSaveRestore, true), executeSaveRestore: queuedSave(executeSaveRestore, true),
    startTimeline, stopTimeline, timelineStatus, configureTimeline, exportTimeline, importConsoleLogs,
    itemzflowStatus,
    stop,
  };
}

module.exports = {
  saveRetentionVictims,
  createEcosystemService,
  COMPONENTS,
  ETAHEN_SCHEMA,
  ETAHEN_PRESETS,
  patchIni,
  iniDiff,
  compareVersions,
  SERVICE_DEFINITIONS,
  parseRepoArchive,
  parseItemzflowLog,
  ITEMZFLOW_LOGS,
  parsePkgbuild,
};
