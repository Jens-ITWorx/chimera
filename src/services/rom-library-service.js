'use strict';

// ROMs from the owner's own library on the server, copied to a ROM folder on the PS5 where the chosen
// emulator finds them. Chimera reads the library and never changes it. A copy means "on the PS5", never
// "installed". Emulator settings are only changed through planConfig/applyConfig: the app must be closed,
// the original is kept, the new file is read back and the original returns on any failure.
// Folder rules and setting keys come from each emulator's source at its reviewed revision (2026-11-19).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { L } = require('../core/localized-message');
const { cleanRemotePath } = require('./ps5-native-io');

const SYSTEMS = [
  { id: 'n64', label: 'Nintendo 64', aliases: ['n64', 'nintendo 64', 'nintendo64'], extensions: ['z64', 'n64', 'v64', 'rom', 'zip'] },
  { id: 'ps1', label: 'PlayStation', aliases: ['ps1', 'psx', 'psone', 'playstation', 'playstation 1'], extensions: ['cue', 'bin', 'chd', 'pbp', 'm3u', 'iso', 'img', 'ccd', 'mds', 'mdf', 'ecm'] },
  { id: 'ps2', label: 'PlayStation 2', aliases: ['ps2', 'playstation 2', 'playstation2'], extensions: ['iso', 'chd', 'cso', 'zso', 'bin', 'img', 'cue'] },
  { id: 'gamecube', label: 'GameCube', aliases: ['gamecube', 'ngc', 'gc', 'gcn'], extensions: ['iso', 'gcm', 'rvz', 'ciso', 'gcz', 'wia', 'tgc'] },
  { id: 'wii', label: 'Wii', aliases: ['wii'], extensions: ['iso', 'rvz', 'wbfs', 'wia', 'wad', 'ciso', 'gcz'] },
  { id: 'wiiu', label: 'Wii U', aliases: ['wiiu', 'wii u', 'wii-u'], extensions: ['wua', 'wud', 'wux', 'rpx', 'wuhb', 'zip', '7z'], keepFolders: true },
  { id: 'switch', label: 'Nintendo Switch', aliases: ['switch', 'nintendo switch', 'nsw'], extensions: ['nsp', 'xci'] },
  { id: 'switch2', label: 'Nintendo Switch 2', aliases: ['switch 2', 'switch2', 'switch-2', 'nintendo switch 2', 'ns2'], extensions: ['nup', 'nsp', 'xci'] },
  { id: '3ds', label: 'Nintendo 3DS', aliases: ['3ds', 'n3ds', 'nintendo 3ds'], extensions: ['3ds', 'cci', 'cxi', 'cia', '3dsx', 'z3ds', 'zcci', 'zcxi', 'zcia', 'zip', '7z'] },
  { id: 'nds', label: 'Nintendo DS', aliases: ['nds', 'ds', 'nintendo ds'], extensions: ['nds', 'srl', 'dsi', 'zip', '7z'] },
  { id: 'dreamcast', label: 'Dreamcast', aliases: ['dreamcast', 'dc'], extensions: ['cdi', 'cue', 'chd', 'gdi', 'zip', '7z'] },
  { id: 'xbox360', label: 'Xbox 360', aliases: ['xbox360', 'xbox 360', 'x360'], extensions: ['iso', 'xex', 'god', 'xbla'], keepFolders: true },
  { id: 'nes', label: 'NES', aliases: ['nes', 'famicom'], extensions: ['nes', 'zip', '7z'] },
  { id: 'snes', label: 'SNES', aliases: ['snes', 'super nintendo', 'sfc'], extensions: ['smc', 'sfc', 'zip', '7z'] },
  { id: 'gb', label: 'Game Boy', aliases: ['gb', 'game boy', 'gameboy'], extensions: ['gb', 'zip', '7z'] },
  { id: 'gbc', label: 'Game Boy Color', aliases: ['gbc', 'game boy color'], extensions: ['gbc', 'gb', 'zip', '7z'] },
  { id: 'gba', label: 'Game Boy Advance', aliases: ['gba', 'game boy advance'], extensions: ['gba', 'zip', '7z'] },
  { id: 'psp', label: 'PSP', aliases: ['psp'], extensions: ['iso', 'cso', 'pbp', 'chd'] },
];

// Where each emulator looks. internal: folder on the PS5's own storage; usb(mount): folder on a drive or
// null when the emulator cannot read drives that way; config: the setting Chimera may point at the folder.
const generic = system => ({ internal: `/data/roms/${system}`, usb: mount => `${mount}/roms/${system}` });
const ROUTES = [
  { id: 'mupen64plus-ps5', name: 'Mupen64Plus PS5', titleId: 'PPSA99064', systems: { n64: { internal: '/data/mupen64plus/roms', usb: mount => `${mount}/mupen64plus/roms` } } },
  { id: 'swanstationps5', name: 'SwanStationPS5', titleId: 'PPSA98510', systems: { ps1: { internal: '/data/SwanStationPS5/games', usb: mount => `${mount}/SwanStationPS5/games` } } },
  { id: 'ps5sx2', name: 'PS5SX2', titleId: 'PPSA99203', systems: { ps2: { ...generic('ps2'), config: 'ps5sx2' } } },
  { id: 'porpoise', name: 'Porpoise', titleId: 'PPSA99764', systems: { gamecube: { ...generic('gamecube'), config: 'porpoise' }, wii: { ...generic('wii'), config: 'porpoise' } } },
  { id: 'psflycast', name: 'PSFlyCast', titleId: 'PPSA99247', systems: { dreamcast: { internal: '/data/roms/dreamcast', usb: mount => `${mount}/dreamcast`, config: 'psflycast', configInternalOnly: true } } },
  { id: 'ps5cemu', name: 'PS5-ECAM', titleId: 'PPSA99360', systems: Object.fromEntries(['wiiu', '3ds', 'nds', 'switch'].map(system => [system, { ...generic(system), config: 'ps5cemu' }])) },
  // The Switch UI edition (PPSA99186) and the older ProsperoEden (PPSA99008) share /data/prosperoeden.
  { id: 'prosperoeden', name: 'ProsperoEden', titleId: 'PPSA99186', alsoTitleIds: ['PPSA99008'], systems: { switch: { internal: '/data/prosperoeden/roms', usb: null } } },
  // EglantinePS5 checks keys/, firmware/ and roms/ under /data/eglantineps5 (seen on the console, 2026-11-20).
  { id: 'eglantineps5', name: 'EglantinePS5', titleId: 'PPSA98515', systems: { switch2: { internal: '/data/eglantineps5/roms', usb: null } } },
  { id: 'psxs5', name: 'PSXS5', titleId: 'PPSA97510', systems: { ps1: { internal: '/data/PSXS5/games', usb: null } } },
  { id: 'ps5x360', name: 'PS5X360', titleId: 'PPSA50011', systems: { xbox360: { internal: '/data/xbox360', usb: mount => (/^\/mnt\/(?:usb[01]|ext[01])$/.test(mount) ? `${mount}/xbox360` : null) } } },
  // A recomp needs its own copy of one game. only: the games it accepts, matched on the name without regard to case;
  // sha1: when set, only a dump with one of these SHA-1s (an N64 ROM in big-endian order) is offered. Each path and
  // version comes from the recomp's own setup text or README (2026-11-20).
  // The PS5 Ship of Harkinian builds oot.o2r from a vanilla or Master Quest ROM in /data/soh.
  { id: 'soh-ps5', name: 'Ship of Harkinian', titleId: 'PPSA99320', systems: { n64: { internal: '/data/soh', usb: null, only: 'ocarina of time' } } },
  // Mario 64 (Ghostship) builds sm64.o2r from a US or JP ROM next to its eboot (its config.yml lists both hashes).
  { id: 'mario64-ps5', name: 'Mario 64', titleId: 'PPSA99310', systems: { n64: { internal: '/data/homebrew/PPSA99310', usb: null, only: 'mario 64',
    sha1: ['9bef1128717f958171a4afac3ed78ee2bb4e86ce', '8a20a5c83d6ceb0f0506cfc9fa20d8f438cafe51'] } } },
  // Wave Race 64 Recompiled takes only the USA Rev A (v1.1) ROM, any name, next to its eboot.
  { id: 'waverace64-ps5', name: 'Wave Race 64 Recompiled', titleId: 'PPSA69424', systems: { n64: { internal: '/data/homebrew/PPSA69424', usb: null, only: 'wave race',
    sha1: ['508dfc2d4caa42b6f6de5263d0aed5e44ac7966a'] } } },
  // ProsperoWake (The Wind Waker) reads a plain GZLE01/GZLP01 revision 0 .iso next to its eboot and checks it itself.
  { id: 'prosperowake', name: 'ProsperoWake', titleId: 'PPSA99309', systems: { gamecube: { internal: '/data/homebrew/PPSA99309', usb: null, only: 'wind waker' } } },
  // Breath of the Wild (Savage Wind) imports the base game and its update from /data/savagewind/import.
  { id: 'savagewind', name: 'Breath of the Wild (Savage Wind)', titleId: 'PPSA90212', systems: { switch: { internal: '/data/savagewind/import', usb: null, only: 'breath of the wild' } } },
  // RetroArch's ES-DE front end reads ROMDirectory /app0/content, one ES-DE folder per system. That folder lies
  // inside the app's own folder, so reinstalling RetroArch removes the games copied there. Last in the list: an
  // emulator made for one system stays the first choice.
  { id: 'retroarch', name: 'RetroArch', titleId: 'PPSA99169', systems: Object.fromEntries(Object.entries({
    nes: 'nes', snes: 'snes', gb: 'gb', gbc: 'gbc', gba: 'gba', psp: 'psp', n64: 'n64', ps1: 'psx', ps2: 'ps2',
    nds: 'nds', '3ds': 'n3ds', gamecube: 'gc', wii: 'wii', dreamcast: 'dreamcast',
  }).map(([system, folder]) => [system, { internal: `/data/homebrew/PPSA99169/content/${folder}`, usb: null }])) },
];
// Systems without an emulator from Chimera still get the plain ROM folder.
const FOLDER_ROUTE = { id: 'folder', name: null, titleId: null };

const CONFIG_FILES = {
  ps5sx2: '/data/PCSX2/gs.ini',
  porpoise: '/data/porpoise/settings.ini',
  psflycast: '/data/homebrew/PPSA99247/emu.cfg',
  ps5cemu: '/data/ps5cemu/ps5cemu.json',
};
const PORPOISE_LOCATION = '/data/porpoise/location.txt';
const ECAM_KEYS = { wiiu: null, '3ds': 'n3ds', nds: 'nds', switch: 'switch' };
const CONFIG_LIMIT = 256 * 1024;
const SHEETS = ['cue', 'gdi', 'm3u'];
const PLAN_TTL_MS = 10 * 60 * 1000;
const DRIVE = /^\/mnt\/(?:usb[0-7]|ext[01])$/;

function coded(code, message) { return Object.assign(new Error(message), { code }); }
const extensionOf = name => (/\.([a-z0-9]{1,6})$/i.exec(name)?.[1] || '').toLowerCase();
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const safeName = name => typeof name === 'string' && name && name.length <= 255 && !/[\\/\x00-\x1f\x7f]/.test(name) && name !== '.' && name !== '..';

// SHA-1 of an N64 ROM in big-endian (.z64) byte order, whatever order the file has.
function n64Sha1(data) {
  const magic = data.subarray(0, 4).toString('hex');
  if (data.length % 4 === 0 && magic === '37804012') { data = Buffer.from(data); data.swap16(); }
  else if (data.length % 4 === 0 && magic === '40123780') { data = Buffer.from(data); data.swap32(); }
  return crypto.createHash('sha1').update(data).digest('hex');
}

function systemOfFolder(name) {
  const key = String(name || '').trim().toLowerCase();
  return SYSTEMS.find(system => system.aliases.includes(key)) || null;
}

// Files a cue, gdi or m3u sheet names; they travel with the sheet and are not listed on their own.
function sheetCompanions(sheetPath) {
  let text;
  try { if (fs.statSync(sheetPath).size > 256 * 1024) return []; text = fs.readFileSync(sheetPath, 'utf8'); } catch (_) { return []; }
  const extension = extensionOf(sheetPath), names = new Set();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (extension === 'cue') { const match = /^FILE\s+"([^"]+)"|^FILE\s+(\S+)/i.exec(line); if (match) names.add(match[1] || match[2]); }
    else if (extension === 'gdi') { const parts = line.match(/"[^"]+"|\S+/g) || []; if (parts.length >= 5) names.add(parts[4].replace(/^"|"$/g, '')); }
    else if (extension === 'm3u') names.add(line);
  }
  return [...names].filter(name => safeName(name));
}

// --- Emulator setting changes: pure functions over the file text, each returns { text } or { unchanged } ---
function ps5sx2Config(text, folder) {
  const lines = text === null ? [] : text.split(/\r?\n/);
  const index = lines.findIndex(line => /^PS5SX2\/GameFolders\s*=/.test(line));
  const current = index < 0 ? null : lines[index].replace(/^PS5SX2\/GameFolders\s*=/, '');
  const folders = current === null ? ['/data/PCSX2/games'] : current.split(/[;|]/).map(item => item.trim().replace(/\/+$/, '')).filter(Boolean);
  if (folders.includes(folder)) return { unchanged: true, current };
  const line = 'PS5SX2/GameFolders=' + [...folders, folder].join(';');
  // The app reads its settings lines into a 256-byte buffer.
  if (Buffer.byteLength(line) >= 255) throw coded('ROM_CONFIG_TOO_LONG', L('PS5SX2 already has too many game folders to add another one.', 'PS5SX2 heeft al te veel spelmappen om er nog een toe te voegen.'));
  if (index >= 0) lines[index] = line;
  else if (lines.length && lines[lines.length - 1] === '') lines.splice(lines.length - 1, 0, line);
  else lines.push(line, '');
  return { text: lines.join(text?.includes('\r\n') ? '\r\n' : '\n'), current, next: line.slice('PS5SX2/GameFolders='.length) };
}

function porpoiseConfig(text, folder) {
  const lines = text.split(/\r?\n/);
  const value = key => { const line = lines.find(item => new RegExp(`^\\s*${key}\\s*=`).test(item)); return line === undefined ? null : line.replace(/^[^=]*=/, '').trim(); };
  const folders = lines.filter(line => /^\s*folder\s*=/.test(line)).map(line => line.replace(/^[^=]*=/, '').trim().replace(/\/+$/, ''));
  if (folders.includes(folder)) return { unchanged: true, current: folders.join('; ') };
  // With auto search on, Porpoise already searches /data/roms and the drives four levels deep.
  if (value('auto_search') !== '0' && (folder.startsWith('/data/roms/') || /^\/mnt\/(?:usb[0-7]|ext[01])\/roms\//.test(folder))) return { unchanged: true, current: folders.join('; '), autoSearch: true };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const last = lines.map(line => /^\s*folder\s*=/.test(line)).lastIndexOf(true);
  const at = last >= 0 ? last + 1 : (lines[lines.length - 1] === '' ? lines.length - 1 : lines.length);
  lines.splice(at, 0, `folder = ${folder}`);
  return { text: lines.join(eol), current: folders.join('; '), next: [...folders, folder].join('; ') };
}

function psflycastConfig(text, folder) {
  const lines = text.split(/\r?\n/);
  let section = '', index = -1, configEnd = -1;
  lines.forEach((line, i) => {
    const header = /^\s*\[([^\]]+)\]/.exec(line);
    if (header) { section = header[1].trim().toLowerCase(); return; }
    if (section === 'config') { if (line.trim()) configEnd = i; if (/^\s*Dreamcast\.ContentPath\s*=/.test(line)) index = i; }
  });
  const current = index < 0 ? '' : lines[index].replace(/^[^=]*=/, '').trim();
  const folders = current.split(';').map(item => item.trim().replace(/^"|"$/g, '').replace(/\/+$/, '')).filter(Boolean);
  if (folders.includes(folder)) return { unchanged: true, current };
  const next = [...folders, folder].join(';');
  if (index >= 0) lines[index] = `Dreamcast.ContentPath = ${next}`;
  else if (configEnd >= 0) lines.splice(configEnd + 1, 0, `Dreamcast.ContentPath = ${next}`);
  else throw coded('ROM_CONFIG_UNKNOWN', L('PSFlyCast\'s settings file has an unexpected layout; Chimera leaves it alone.', 'Het instellingenbestand van PSFlyCast ziet er anders uit dan verwacht; Chimera laat het met rust.'));
  return { text: lines.join(text.includes('\r\n') ? '\r\n' : '\n'), current, next };
}

function ps5cemuConfig(text, folder, system) {
  let data;
  try { data = JSON.parse(text); } catch (_) { throw coded('ROM_CONFIG_UNREADABLE', L('PS5-ECAM\'s settings file cannot be read; Chimera leaves it alone.', 'Het instellingenbestand van PS5-ECAM is onleesbaar; Chimera laat het met rust.')); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw coded('ROM_CONFIG_UNREADABLE', L('PS5-ECAM\'s settings file cannot be read; Chimera leaves it alone.', 'Het instellingenbestand van PS5-ECAM is onleesbaar; Chimera laat het met rust.'));
  const key = ECAM_KEYS[system];
  if (key && data[key] !== undefined && (typeof data[key] !== 'object' || data[key] === null || Array.isArray(data[key]))) throw coded('ROM_CONFIG_UNKNOWN', L('PS5-ECAM\'s settings file has an unexpected layout; Chimera leaves it alone.', 'Het instellingenbestand van PS5-ECAM ziet er anders uit dan verwacht; Chimera laat het met rust.'));
  const holder = key ? (data[key] || {}) : data;
  const current = typeof holder.gamesFolder === 'string' ? holder.gamesFolder : '';
  if (current.replace(/\/+$/, '') === folder) return { unchanged: true, current };
  holder.gamesFolder = folder;
  if (key) data[key] = holder;
  return { text: JSON.stringify(data, null, 2) + '\n', current, next: folder };
}

function createRomLibraryService({ ftp, getContext, sourceRoot, volumeProvider = () => [], queueTransfer, discoverRunning = async () => ({ known: false, titleId: '' }), stateRoot, tmpRoot, now = Date.now, uuid = crypto.randomUUID, logger = null }) {
  const plans = new Map();
  let applying = false;

  function root() {
    const value = typeof sourceRoot === 'function' ? sourceRoot() : sourceRoot;
    return value ? path.resolve(String(value)) : '';
  }
  function within(candidate, base) {
    const relative = path.relative(base, candidate);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  }
  function systemFolder(systemId) {
    const base = root();
    if (!base || !fs.existsSync(base)) throw coded('ROM_SOURCE_MISSING', L('Chimera cannot find your ROM library. Set its folder in the ROMs section (Expert mode).', 'Chimera vindt je ROM-bibliotheek niet. Stel de map in bij ROMs (Expertmodus).'));
    const entry = fs.readdirSync(base, { withFileTypes: true }).find(item => item.isDirectory() && systemOfFolder(item.name)?.id === systemId);
    if (!entry) throw coded('ROM_SYSTEM_UNKNOWN', L('This system has no folder in your ROM library.', 'Dit systeem heeft geen map in je ROM-bibliotheek.'));
    return path.join(base, entry.name);
  }
  function sizeOf(target) {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) return 0;
    if (stat.isFile()) return stat.size;
    let total = 0;
    for (const entry of fs.readdirSync(target)) total += sizeOf(path.join(target, entry));
    return total;
  }

  // The systems in the library, each with the number of games Chimera recognises.
  function library() {
    const base = root();
    if (!base || !fs.existsSync(base)) return { available: false, root: base, systems: [] };
    const systems = [];
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      const system = entry.isDirectory() ? systemOfFolder(entry.name) : null;
      if (!system || systems.some(item => item.id === system.id)) continue;
      let count = 0;
      try { count = games(system.id, { sizes: false }).items.length; } catch (error) { logger?.warn?.(`[ROMs] ${entry.name}: ${error.message}`); }
      systems.push({ id: system.id, label: system.label, folder: entry.name, count });
    }
    return { available: true, root: base, systems: systems.sort((a, b) => a.label.localeCompare(b.label)) };
  }

  // Files a sheet needs, following an m3u into its cue sheets. Names stay relative to the sheet's folder.
  function sheetFiles(directory, name, present, seen = new Set()) {
    if (seen.has(name)) return [];
    seen.add(name);
    const found = [];
    for (const companion of sheetCompanions(path.join(directory, name))) {
      if (!present(companion)) continue;
      found.push(companion);
      if (SHEETS.includes(extensionOf(companion))) found.push(...sheetFiles(directory, companion, present, seen));
    }
    return [...new Set(found)];
  }
  // Every file below a game folder, as relative paths with '/', at most three folders deep; hidden files are left out.
  function walk(directory, prefix = '', depth = 0) {
    if (depth > 3) return [];
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
      if (!safeName(entry.name) || entry.name.startsWith('.') || entry.isSymbolicLink()) return [];
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isFile()) return [relative];
      return entry.isDirectory() ? walk(path.join(directory, entry.name), relative, depth + 1) : [];
    });
  }
  // A game folder: only the game's own files travel, flat in the emulator folder, so a scan of that folder finds
  // them; pictures, web pages and notes from the download stay home. Wii U and Xbox 360 games need their layout.
  function folderGame(base, name, system) {
    const all = walk(path.join(base, name));
    const matched = all.filter(relative => system.extensions.includes(extensionOf(relative)));
    if (!matched.length) return null;
    const whole = { name, kind: 'folder', flat: false, files: [name] };
    if (system.keepFolders) return whole;
    const known = new Set(all), files = new Set(matched);
    for (const relative of matched) {
      if (!SHEETS.includes(extensionOf(relative))) continue;
      const directory = path.posix.dirname(relative), inside = item => (directory === '.' ? item : `${directory}/${item}`);
      sheetFiles(path.join(base, name, ...relative.split('/').slice(0, -1)), path.posix.basename(relative), item => known.has(inside(item))).forEach(item => files.add(inside(item)));
    }
    const names = [...files].map(relative => path.posix.basename(relative));
    // Two files with one name cannot lie side by side; such a game keeps its folder.
    if (new Set(names.map(item => item.toLowerCase())).size !== names.length) return whole;
    return { name, kind: 'folder', flat: true, files: [...files].sort().map(relative => `${name}/${relative}`) };
  }
  const local = (folder, relative) => path.join(folder, ...relative.split('/'));
  // Where a game's file lands inside the emulator folder.
  const landing = (item, relative) => (item.flat ? path.posix.basename(relative) : relative);

  // One system's games: loose ROM files (a sheet takes its tracks along) and folders holding a game.
  function games(systemId, { sizes = true } = {}) {
    const system = SYSTEMS.find(item => item.id === systemId);
    if (!system) throw coded('ROM_SYSTEM_UNKNOWN', L('Unknown system.', 'Onbekend systeem.'));
    const folder = systemFolder(system.id), entries = fs.readdirSync(folder, { withFileTypes: true });
    const loose = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
    const taken = new Set(), items = [];
    // An m3u first, so the cue sheets it names travel with it instead of standing on their own.
    const sheets = entries.filter(entry => entry.isFile() && SHEETS.includes(extensionOf(entry.name)) && system.extensions.includes(extensionOf(entry.name)))
      .sort((a, b) => (extensionOf(a.name) === 'm3u' ? 0 : 1) - (extensionOf(b.name) === 'm3u' ? 0 : 1));
    for (const entry of sheets) {
      if (taken.has(entry.name)) continue;
      const companions = sheetFiles(folder, entry.name, name => loose.has(name));
      companions.forEach(name => taken.add(name));
      items.push({ name: entry.name, kind: 'file', flat: true, files: [entry.name, ...companions] });
    }
    for (const entry of entries) {
      if (!safeName(entry.name) || entry.name.startsWith('.')) continue;
      if (entry.isFile() && !taken.has(entry.name) && !items.some(item => item.name === entry.name) && system.extensions.includes(extensionOf(entry.name))) items.push({ name: entry.name, kind: 'file', flat: true, files: [entry.name] });
      if (entry.isDirectory()) { const game = folderGame(folder, entry.name, system); if (game) items.push(game); }
    }
    const sized = sizes ? items.map(item => ({ ...item, size: item.files.reduce((total, name) => total + sizeOf(local(folder, name)), 0) })) : items;
    return { system: system.id, items: sized.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  function drives() {
    const context = getContext();
    return volumeProvider().filter(volume => context.profileId && volume.consoleProfileId === context.profileId && DRIVE.test(volume.mountPath || '')
      && volume.availabilityState === 'available' && volume.deviceAvailability === 'available')
      .map(volume => ({ id: String(volume.id ?? volume.volumeId), label: volume.label || volume.mountPath, mountPath: cleanRemotePath(volume.mountPath) }));
  }
  async function installedTitles() {
    if (!ftp.isConnected?.()) return null;
    try { return new Set((await ftp.listDir('/data/homebrew')).filter(entry => entry.isDir === true).map(entry => entry.name)); }
    catch (_) { return null; }
  }

  // Names of this system's games whose dump has one of the given SHA-1s. Only single-file ROMs up to 128 MB are
  // hashed; the result is remembered per file size and modification time.
  const hashCache = new Map();
  function matchingDumps(systemId, rule) {
    const source = systemFolder(systemId), wanted = new Set(rule.sha1);
    return games(systemId, { sizes: false }).items.filter(item => {
      if (item.files.length !== 1 || !String(item.name).toLowerCase().includes(rule.only || '')) return false;
      const file = local(source, item.files[0]);
      let stat; try { stat = fs.statSync(file); } catch (_) { return false; }
      if (!stat.isFile() || stat.size > 128 * 1024 * 1024) return false;
      const key = `${file}:${stat.size}:${stat.mtimeMs}`;
      if (!hashCache.has(key)) hashCache.set(key, n64Sha1(fs.readFileSync(file)));
      return wanted.has(hashCache.get(key));
    }).map(item => item.name);
  }

  // Which emulators can play this system, whether they are on the PS5, and the places to copy to.
  async function targets(systemId, { serverOnly = false, emulator = '' } = {}) {
    const system = SYSTEMS.find(item => item.id === systemId);
    if (!system) throw coded('ROM_SYSTEM_UNKNOWN', L('Unknown system.', 'Onbekend systeem.'));
    const installed = serverOnly ? null : await installedTitles();
    const available = serverOnly ? [] : drives();
    const routes = ROUTES.filter(route => route.systems[system.id]).map(route => ({ route, rule: route.systems[system.id] }));
    if (!routes.length) routes.push({ route: FOLDER_ROUTE, rule: generic(system.id) });
    return {
      system: system.id,
      emulators: routes.map(({ route, rule }) => ({
        id: route.id, name: route.name, installed: route.titleId && installed ? [route.titleId, ...(route.alsoTitleIds || [])].some(id => installed.has(id)) : null, settable: Boolean(rule.config),
        only: rule.only || null,
        accepted: rule.sha1 && (!serverOnly || emulator === route.id) ? matchingDumps(system.id, rule) : null,
        places: [{ id: 'internal', label: null, path: rule.internal, settable: Boolean(rule.config) },
          ...(rule.usb ? available.map(drive => ({ id: drive.id, label: drive.label, path: rule.usb(drive.mountPath), settable: Boolean(rule.config) && !rule.configInternalOnly })).filter(place => place.path) : [])],
      })),
    };
  }

  async function destination(systemId, emulatorId, placeId) {
    const target = (await targets(systemId)).emulators.find(item => item.id === emulatorId);
    const place = target?.places.find(item => item.id === String(placeId || 'internal'));
    if (!place) throw coded('ROM_TARGET_UNKNOWN', L('Choose an emulator and a place on the PS5.', 'Kies een emulator en een plek op de PS5.'));
    return { target, place, folder: cleanRemotePath(place.path) };
  }
  const accepts = (target, name) => (target.accepted ? target.accepted.includes(name) : !target.only || String(name).toLowerCase().includes(target.only));

  // What already lies in the emulator folder: name -> size (null for a folder). A missing folder is empty.
  async function remoteFolder(folder) {
    let entries;
    try { entries = await ftp.listDir(folder); } catch (_) { return new Map(); }
    return new Map(entries.map(entry => [entry.name, entry.isDir === true ? null : Number(entry.size)]));
  }
  // A game is on the PS5 when each of its files lies in the folder at the same size (a kept folder: when it exists).
  function onConsole(item, source, remote) {
    if (!item.flat) return remote.has(item.name) && remote.get(item.name) === null;
    return item.files.every(file => remote.get(landing(item, file)) === sizeOf(local(source, file)));
  }

  // Which of this system's games are already in the chosen emulator folder.
  async function present({ system, emulator, place } = {}) {
    if (!ftp.isConnected?.()) return { known: false, names: [] };
    const { target, folder } = await destination(system, emulator, place);
    const listed = games(system, { sizes: false }), source = systemFolder(system), remote = await remoteFolder(folder);
    return { known: true, folder, names: listed.items.filter(item => accepts(target, item.name) && onConsole(item, source, remote)).map(item => item.name) };
  }

  // Queues one copy per file; each is retried and survives a restart like every other upload. A file that already
  // lies there at the same size is skipped.
  async function copy({ system, emulator, place, names } = {}) {
    if (!ftp.isConnected?.()) throw coded('NOT_CONNECTED', L('Connect to your PS5 first.', 'Verbind eerst met je PS5.'));
    if (!Array.isArray(names) || !names.length || names.length > 200) throw coded('ROM_SELECTION', L('Choose between 1 and 200 games.', 'Kies tussen 1 en 200 games.'));
    const { target: emulatorTarget, folder } = await destination(system, emulator, place);
    const listed = games(system, { sizes: false }), source = systemFolder(system), remote = await remoteFolder(folder);
    const planned = [], landed = new Map(), skipped = [];
    for (const name of new Set(names.map(String))) {
      const item = listed.items.find(entry => entry.name === name);
      if (!item) throw coded('ROM_SELECTION', L(`${name} is not in your ROM library.`, `${name} staat niet in je ROM-bibliotheek.`));
      if (!accepts(emulatorTarget, name)) throw coded('ROM_SELECTION', L(`${emulatorTarget.name} cannot use ${name}.`, `${emulatorTarget.name} kan ${name} niet gebruiken.`));
      for (const file of item.files) {
        const localPath = local(source, file);
        if (!within(path.resolve(localPath), source)) throw coded('ROM_SELECTION', L('Invalid game name.', 'Ongeldige gamenaam.'));
        const target = landing(item, file), key = target.toLowerCase();
        if (landed.has(key) && landed.get(key) !== localPath) throw coded('ROM_SELECTION', L(`Two chosen games both have a file called ${path.posix.basename(target)}. Copy them one at a time.`, `Twee gekozen games hebben allebei een bestand ${path.posix.basename(target)}. Kopieer ze één voor één.`));
        landed.set(key, localPath);
        const isDirectory = fs.statSync(localPath).isDirectory();
        if (!isDirectory && remote.get(target) === fs.statSync(localPath).size) { skipped.push(target); continue; }
        planned.push({ localPath, remotePath: cleanRemotePath(folder + '/' + target), isDirectory });
      }
    }
    const jobs = planned.map(({ localPath, remotePath, isDirectory }) => {
      const queued = queueTransfer('upload', { label: `ROM ${path.posix.basename(remotePath)}`, localPath, remotePath, idempotencyKey: `rom-copy:${localPath}:${remotePath}`, provenance: 'roms:copy',
        descriptor: { kind: 'ftp-upload-path', source: localPath, destination: remotePath } }, async ({ client, progress, throwIfCancelled }) => {
        const onProgress = info => { throwIfCancelled(); progress(info); };
        if (isDirectory) await client.uploadDirectory(localPath, remotePath, onProgress); else await client.uploadFile(localPath, remotePath, onProgress);
        return { success: true, remotePath, state: 'on-console' };
      });
      return { name: path.posix.basename(remotePath), jobId: queued.jobId, remotePath };
    });
    return { folder, jobs, skipped };
  }

  // --- Emulator settings ---
  async function readRemote(remotePath) {
    const directory = path.posix.dirname(remotePath), name = path.posix.basename(remotePath);
    let entries;
    try { entries = await ftp.listDir(directory); } catch (_) { return null; }
    const entry = entries.find(item => item.name === name);
    if (!entry) return null;
    if (entry.isFile !== true || entry.isSymbolicLink === true || Number(entry.size) > CONFIG_LIMIT) throw coded('ROM_CONFIG_UNKNOWN', L('The emulator\'s settings file is not a normal small file; Chimera leaves it alone.', 'Het instellingenbestand van de emulator is geen gewoon klein bestand; Chimera laat het met rust.'));
    fs.mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
    const temporary = path.join(tmpRoot, 'rom-config-' + uuid());
    try {
      await ftp.downloadPartialFile(remotePath, temporary, CONFIG_LIMIT + 1);
      const data = fs.readFileSync(temporary);
      if (data.length > CONFIG_LIMIT) throw coded('ROM_CONFIG_UNKNOWN', L('The emulator\'s settings file is too large.', 'Het instellingenbestand van de emulator is te groot.'));
      return data;
    } finally { fs.rmSync(temporary, { force: true }); }
  }

  function change(kind, text, folder, system) {
    if (kind === 'ps5sx2') return ps5sx2Config(text, folder);
    if (text === null) {
      if (kind === 'porpoise' && (folder.startsWith('/data/roms/') || /^\/mnt\/(?:usb[0-7]|ext[01])\/roms\//.test(folder))) return { unchanged: true, current: '', autoSearch: true };
      throw coded('ROM_CONFIG_MISSING', L('Start the emulator once on the PS5 so it creates its settings, then try again.', 'Start de emulator één keer op de PS5 zodat die zijn instellingen aanmaakt, en probeer dan opnieuw.'));
    }
    if (kind === 'porpoise') return porpoiseConfig(text, folder);
    if (kind === 'psflycast') return psflycastConfig(text, folder);
    return ps5cemuConfig(text, folder, system);
  }

  // Shows what would change; nothing on the PS5 changes here.
  async function planConfig({ system, emulator, place } = {}) {
    if (!ftp.isConnected?.()) throw coded('NOT_CONNECTED', L('Connect to your PS5 first.', 'Verbind eerst met je PS5.'));
    const { target, place: chosen, folder } = await destination(system, emulator, place);
    const rule = ROUTES.find(route => route.id === target.id)?.systems[system];
    if (!rule?.config || !chosen.settable) return { needed: false, reason: 'fixed', folder };
    if (rule.config === 'porpoise' && await readRemote(PORPOISE_LOCATION) !== null) throw coded('ROM_CONFIG_ELSEWHERE', L('Porpoise keeps its settings on a drive; Chimera leaves them alone. Add the folder in Porpoise under Settings > Games.', 'Porpoise bewaart zijn instellingen op een schijf; Chimera laat ze met rust. Voeg de map toe in Porpoise onder Settings > Games.'));
    const file = CONFIG_FILES[rule.config], before = await readRemote(file);
    const result = change(rule.config, before === null ? null : before.toString('utf8'), folder, system);
    if (result.unchanged) return { needed: false, reason: result.autoSearch ? 'auto-search' : 'already-set', folder, current: result.current };
    const planId = uuid();
    plans.set(planId, { planId, context: JSON.stringify(getContext()), titleId: ROUTES.find(route => route.id === target.id).titleId, emulator: target.id, name: target.name, system, folder, file,
      beforeSha256: before === null ? null : sha256(before), before, after: Buffer.from(result.text, 'utf8'), expiresAt: now() + PLAN_TTL_MS });
    return { needed: true, planId, emulator: target.name, file, folder, current: result.current || '', next: result.next };
  }

  function audit(entry) {
    fs.mkdirSync(stateRoot, { recursive: true });
    fs.appendFileSync(path.join(stateRoot, 'rom-config-audit.jsonl'), JSON.stringify({ at: new Date(now()).toISOString(), ...entry }) + '\n');
  }

  // Writes next to the file, keeps the original on the PS5 and in Chimera, swaps, reads back; any failure puts the original back.
  async function applyConfig({ planId } = {}) {
    const plan = plans.get(String(planId || ''));
    if (!plan || plan.expiresAt <= now()) throw coded('ROM_PLAN_EXPIRED', L('This change has expired. Start again.', 'Deze wijziging is verlopen. Begin opnieuw.'));
    if (plan.context !== JSON.stringify(getContext())) throw coded('ROM_CONTEXT_CHANGED', L('The console changed. Start again.', 'De console is gewijzigd. Begin opnieuw.'));
    if (applying) throw coded('ROM_CONFIG_BUSY', L('Another settings change is running.', 'Er loopt al een andere instellingswijziging.'));
    applying = true;
    plans.delete(plan.planId);
    const stamp = String(now()), backupRemote = `${plan.file}.chimera-${stamp}.bak`, temporaryRemote = `${plan.file}.chimera-${stamp}.new`;
    const record = { emulator: plan.emulator, system: plan.system, file: plan.file, folder: plan.folder, beforeSha256: plan.beforeSha256, afterSha256: sha256(plan.after) };
    let swapped = false, movedAside = false;
    try {
      const running = await discoverRunning();
      if (!running?.known) throw coded('ROM_APP_STATE_UNKNOWN', L('Chimera cannot see what runs on the PS5, so it cannot be sure the emulator is closed. Turn on Remote Play discovery or try again.', 'Chimera ziet niet wat er op de PS5 draait en kan dus niet zeker zijn dat de emulator dicht is. Zet Remote Play-detectie aan of probeer opnieuw.'));
      if (running.titleId && running.titleId.toUpperCase() === plan.titleId) throw coded('ROM_APP_RUNNING', L(`Close ${plan.name} on the PS5 first; it would overwrite the change.`, `Sluit eerst ${plan.name} op de PS5; anders overschrijft die de wijziging.`));
      const current = await readRemote(plan.file);
      if ((current === null ? null : sha256(current)) !== plan.beforeSha256) throw coded('ROM_CONFIG_CHANGED', L('The settings file changed since you looked. Start again.', 'Het instellingenbestand is gewijzigd sinds je keek. Begin opnieuw.'));
      fs.mkdirSync(path.join(stateRoot, 'rom-config-backups'), { recursive: true });
      if (current !== null) fs.writeFileSync(path.join(stateRoot, 'rom-config-backups', `${stamp}-${plan.emulator}-${path.posix.basename(plan.file)}`), current);
      fs.mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
      const local = path.join(tmpRoot, 'rom-config-new-' + uuid());
      fs.writeFileSync(local, plan.after);
      try { await ftp.uploadFile(local, temporaryRemote); } finally { fs.rmSync(local, { force: true }); }
      if (current !== null) { await ftp.renameRemote(plan.file, backupRemote); movedAside = true; }
      await ftp.renameRemote(temporaryRemote, plan.file); swapped = true;
      const written = await readRemote(plan.file);
      if (!written || sha256(written) !== record.afterSha256) throw coded('ROM_CONFIG_VERIFY', L('The PS5 did not keep the new settings exactly; the original is back.', 'De PS5 bewaarde de nieuwe instellingen niet exact; het origineel staat terug.'));
      audit({ ...record, result: 'applied', backup: movedAside ? backupRemote : null });
      return { success: true, file: plan.file, folder: plan.folder, backup: movedAside ? backupRemote : null };
    } catch (error) {
      let restored = !swapped && !movedAside;
      try {
        if (swapped) { await ftp.deleteRemote(plan.file); swapped = false; }
        if (movedAside) { await ftp.renameRemote(backupRemote, plan.file); movedAside = false; }
        restored = true;
      } catch (rollbackError) { logger?.warn?.(`[ROMs] Terugzetten van ${plan.file} mislukte: ${rollbackError.message}`); }
      try { await ftp.deleteRemote(temporaryRemote); } catch (_) { /* nothing was uploaded */ }
      audit({ ...record, result: 'failed', error: String(error.message).slice(0, 300), restored });
      if (!restored) throw coded('ROM_CONFIG_ROLLBACK', L(`The change failed and Chimera could not put the original back. A copy is on the PS5 as ${backupRemote} and in Chimera's ROM settings backups.`, `De wijziging mislukte en Chimera kon het origineel niet terugzetten. Een kopie staat op de PS5 als ${backupRemote} en in Chimera's back-ups van ROM-instellingen.`));
      throw error;
    } finally { applying = false; }
  }

  const RECOMP_GAME_EXT = /\.(?:z64|n64|v64|o2r|otr|iso|gcm|ciso|nsp|xci|nsz|rom)$/i;
  // Subcategory overview of all known PS5 recompilations: whether the app is on the PS5,
  // whether its required game/ROM/assets are already present on the PS5, and which matching
  // server ROMs can be copied in one click.
  async function recompilations() {
    const connected = Boolean(ftp.isConnected?.());
    const installed = connected ? await installedTitles() : null;
    const lib = library();
    const items = [];
    for (const route of ROUTES) {
      const entries = Object.entries(route.systems || {}).filter(([, rule]) => Boolean(rule?.only));
      if (!entries.length) continue;
      const [systemId, rule] = entries[0];
      const system = SYSTEMS.find(item => item.id === systemId) || { id: systemId, label: systemId.toUpperCase() };
      const appInstalled = route.titleId && installed ? [route.titleId, ...(route.alsoTitleIds || [])].some(id => installed.has(id)) : null;
      let gamePresent = null;
      let presentFiles = [];
      if (connected) {
        const remote = await remoteFolder(cleanRemotePath(rule.internal));
        presentFiles = [...remote.entries()].filter(([name, size]) => size !== null && size > 0 && RECOMP_GAME_EXT.test(name)).map(([name]) => name);
        gamePresent = presentFiles.length > 0;
      }
      let serverMatches = [];
      if (lib.available) {
        try {
          if (rule.sha1) {
            serverMatches = matchingDumps(systemId, rule);
          } else {
            serverMatches = games(systemId, { sizes: false }).items
              .filter(item => String(item.name).toLowerCase().includes(rule.only))
              .map(item => item.name);
          }
        } catch (_) { serverMatches = []; }
      }
      items.push({
        id: route.id,
        name: route.name,
        titleId: route.titleId || null,
        system: system.id,
        systemLabel: system.label,
        requiredGame: rule.only,
        requiresSha1: Boolean(rule.sha1?.length),
        targetFolder: cleanRemotePath(rule.internal),
        appInstalled,
        gamePresent,
        presentFiles: presentFiles.slice(0, 5),
        serverMatches: serverMatches.slice(0, 10),
      });
    }
    return { connected, libraryAvailable: Boolean(lib.available), items };
  }

  return { library, games, targets, present, copy, planConfig, applyConfig, recompilations };
}

module.exports = { SYSTEMS, ROUTES, CONFIG_FILES, createRomLibraryService, systemOfFolder, n64Sha1, sheetCompanions, ps5sx2Config, porpoiseConfig, psflycastConfig, ps5cemuConfig };
