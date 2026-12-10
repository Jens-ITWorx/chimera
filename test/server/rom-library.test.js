'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRomLibraryService, systemOfFolder, n64Sha1, sheetCompanions, ps5sx2Config, porpoiseConfig, psflycastConfig, ps5cemuConfig, ROUTES } = require('../../src/services/rom-library-service');

// A drawn PS5: files in a map, FTP calls on top. Nothing reaches a real console.
function fakeConsole(files = {}, { failRename = null, corruptUpload = false } = {}) {
  const store = new Map(Object.entries(files).map(([key, value]) => [key, Buffer.from(value)]));
  const calls = [];
  const dirs = () => new Set([...store.keys()].flatMap(key => key.split('/').slice(1, -1).map((_, i, parts) => '/' + parts.slice(0, i + 1).join('/'))));
  return {
    store, calls,
    isConnected: () => true,
    async listDir(directory) {
      const names = new Map();
      for (const key of store.keys()) if (path.posix.dirname(key) === directory) names.set(path.posix.basename(key), { isFile: true, isDir: false, size: store.get(key).length });
      for (const dir of dirs()) if (path.posix.dirname(dir) === directory) names.set(path.posix.basename(dir), { isFile: false, isDir: true, size: 0 });
      if (!names.size && !dirs().has(directory)) throw new Error('550 no such directory');
      return [...names].map(([name, facts]) => ({ name, isSymbolicLink: false, ...facts }));
    },
    async downloadPartialFile(remote, local) { fs.writeFileSync(local, store.get(remote)); },
    async uploadFile(local, remote) { calls.push(['upload', remote]); store.set(remote, corruptUpload ? Buffer.from('x') : fs.readFileSync(local)); },
    async renameRemote(from, to) {
      calls.push(['rename', from, to]);
      if (failRename && failRename(from, to)) throw new Error('550 rename failed');
      store.set(to, store.get(from)); store.delete(from);
    },
    async deleteRemote(remote) { calls.push(['delete', remote]); store.delete(remote); },
  };
}

function library() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-roms-'));
  const put = (relative, data = 'rom') => { fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true }); fs.writeFileSync(path.join(root, relative), data); };
  put('n64/Mario.z64', 'n64rom');
  put('n64/readme.txt');
  put('PS1/Crash.cue', 'FILE "Crash (Track 1).bin" BINARY\n  TRACK 01 MODE2/2352\nFILE "Crash (Track 2).bin" BINARY\n');
  put('PS1/Crash (Track 1).bin'); put('PS1/Crash (Track 2).bin');
  put('PS1/Spyro.bin');
  put('ps2/Okami.iso');
  put('wii/Zelda/game.wbfs');
  put('Tools/app.exe');
  return root;
}

function service(overrides = {}) {
  const queued = [];
  const ftp = overrides.ftp || fakeConsole({ '/data/homebrew/PPSA99064/eboot.bin': 'e', '/data/homebrew/PPSA99203/eboot.bin': 'e' });
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-roms-state-'));
  const roms = createRomLibraryService({
    ftp, getContext: () => ({ profileId: 'p1', host: 'console.test' }), sourceRoot: overrides.root || library(), stateRoot, tmpRoot: path.join(stateRoot, 'tmp'),
    volumeProvider: () => [{ id: 7, label: 'USB drive', mountPath: '/mnt/usb0', consoleProfileId: 'p1', availabilityState: 'available', deviceAvailability: 'available' },
      { id: 8, label: 'Old drive', mountPath: '/mnt/usb1', consoleProfileId: 'p1', availabilityState: 'unavailable', deviceAvailability: 'unavailable' }],
    queueTransfer: (type, options, runner) => { queued.push({ type, options, runner }); return { jobId: 'job-' + queued.length, promise: Promise.resolve() }; },
    discoverRunning: overrides.discoverRunning || (async () => ({ known: true, titleId: '' })),
    uuid: (() => { let n = 0; return () => 'id-' + (++n); })(), now: () => 1_700_000_000_000,
  });
  return { roms, queued, ftp, stateRoot };
}

test('library folders map to systems by name and unknown folders are left out', () => {
  assert.equal(systemOfFolder('PS1').id, 'ps1');
  assert.equal(systemOfFolder('ngc').id, 'gamecube');
  assert.equal(systemOfFolder('switch 2').id, 'switch2');
  assert.equal(systemOfFolder('switch').id, 'switch');
  assert.equal(systemOfFolder('switch 3'), null);
  const { roms } = service();
  const packet = roms.library();
  assert.equal(packet.available, true);
  assert.deepEqual(packet.systems.map(item => [item.id, item.count]), [['n64', 1], ['ps1', 2], ['ps2', 1], ['wii', 1]]);
});

test('a cue sheet takes its tracks along and a loose bin stays its own game', () => {
  const { roms } = service();
  const ps1 = roms.games('ps1').items;
  assert.deepEqual(ps1.map(item => item.name), ['Crash.cue', 'Spyro.bin']);
  assert.deepEqual(ps1[0].files, ['Crash.cue', 'Crash (Track 1).bin', 'Crash (Track 2).bin']);
  assert.deepEqual(roms.games('n64').items.map(item => item.name), ['Mario.z64'], 'a text file is no game');
  assert.deepEqual(roms.games('wii').items.map(item => [item.name, item.kind]), [['Zelda', 'folder']]);
});

test('sheet companions refuse paths that leave the folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-cue-'));
  fs.writeFileSync(path.join(root, 'x.cue'), 'FILE "../../etc/passwd" BINARY\nFILE "ok.bin" BINARY\n');
  assert.deepEqual(sheetCompanions(path.join(root, 'x.cue')), ['ok.bin']);
});

test('server-only targets resolve internal folders without accessing FTP or asserting installation', async () => {
  const { roms } = service({ ftp: {
    isConnected() { assert.fail('server browsing must not check the PS5 connection'); },
  } });
  const targets = await roms.targets('n64', { serverOnly: true });
  const mupen = targets.emulators.find(item => item.id === 'mupen64plus-ps5');
  assert.equal(mupen.installed, null);
  assert.deepEqual(mupen.places.map(item => item.path), ['/data/mupen64plus/roms']);
  const target = 'mario64-ps5';
  assert.equal(targets.emulators.find(item => item.id === target).accepted, null);
  const explicit = await roms.targets('n64', { serverOnly: true, emulator: target });
  assert.deepEqual(explicit.emulators.find(item => item.id === target).accepted, []);
});

test('targets name the emulator, whether it is on the PS5 and only drives that are attached', async () => {
  const { roms } = service();
  const n64 = await roms.targets('n64');
  assert.deepEqual(n64.emulators.map(item => [item.id, item.installed]), [['mupen64plus-ps5', true], ['soh-ps5', false], ['mario64-ps5', false], ['waverace64-ps5', false], ['retroarch', false]]);
  assert.deepEqual(n64.emulators[0].places.map(place => [place.id, place.path]), [['internal', '/data/mupen64plus/roms'], ['7', '/mnt/usb0/mupen64plus/roms']]);
  const gba = await roms.targets('gba');
  assert.deepEqual(gba.emulators.map(item => [item.id, item.installed, item.places.map(place => place.path)]), [['retroarch', false, ['/data/homebrew/PPSA99169/content/gba']]], 'RetroArch reads its ES-DE folder per system');
  const switchTargets = await roms.targets('switch');
  assert.deepEqual(switchTargets.emulators.map(item => item.id), ['ps5cemu', 'prosperoeden', 'savagewind']);
  assert.deepEqual(switchTargets.emulators[1].places.map(place => place.id), ['internal'], 'ProsperoEden only reads its own folder');
  const ps1 = await roms.targets('ps1');
  assert.deepEqual(ps1.emulators.map(item => item.id), ['swanstationps5', 'psxs5', 'retroarch'], 'an emulator made for the system comes before RetroArch');
  assert.equal(ps1.emulators.find(item => item.id === 'retroarch').places[0].path, '/data/homebrew/PPSA99169/content/psx');
});

test('a recomp that needs its own ROM only takes the games it can use', async () => {
  const root = library();
  fs.writeFileSync(path.join(root, 'n64', 'Legend of Zelda, The - Ocarina of Time (Europe).z64'), 'oot');
  const { roms, queued } = service({ root, ftp: fakeConsole({ '/data/homebrew/PPSA99320/eboot.bin': 'e' }) });
  const soh = (await roms.targets('n64')).emulators.find(item => item.id === 'soh-ps5');
  assert.deepEqual([soh.installed, soh.only, soh.places.map(place => place.path)], [true, 'ocarina of time', ['/data/soh']]);
  assert.equal((await roms.targets('n64')).emulators[0].id, 'mupen64plus-ps5', 'the emulator stays the first choice');
  await assert.rejects(roms.copy({ system: 'n64', emulator: 'soh-ps5', place: 'internal', names: ['Mario.z64'] }), /Mario\.z64/);
  const result = await roms.copy({ system: 'n64', emulator: 'soh-ps5', place: 'internal', names: ['Legend of Zelda, The - Ocarina of Time (Europe).z64'] });
  assert.equal(result.folder, '/data/soh');
  assert.deepEqual(queued.map(item => item.options.remotePath), ['/data/soh/Legend of Zelda, The - Ocarina of Time (Europe).z64']);
});

test('Switch 2 games go to EglantinePS5 and both ProsperoEden editions count as installed', async () => {
  const { roms } = service({ ftp: fakeConsole({ '/data/homebrew/PPSA98515/eboot.bin': 'e', '/data/homebrew/PPSA99186/eboot.bin': 'e' }) });
  const switch2 = await roms.targets('switch2');
  assert.deepEqual(switch2.emulators.map(item => [item.id, item.installed, item.places.map(place => place.path)]), [['eglantineps5', true, ['/data/eglantineps5/roms']]]);
  const eden = (await roms.targets('switch')).emulators.find(item => item.id === 'prosperoeden');
  assert.equal(eden.installed, true, 'the Switch UI edition PPSA99186 is ProsperoEden too');
  const old = service({ ftp: fakeConsole({ '/data/homebrew/PPSA99008/eboot.bin': 'e' }) }).roms;
  assert.equal((await old.targets('switch')).emulators.find(item => item.id === 'prosperoeden').installed, true, 'the older PPSA99008 still counts');
  const root = library();
  fs.mkdirSync(path.join(root, 'switch 2'), { recursive: true });
  fs.writeFileSync(path.join(root, 'switch 2', 'Zelda [0400486024DEC000][v131072].nup'), 'nup');
  fs.writeFileSync(path.join(root, 'switch 2', 'Zelda.rar'), 'archive');
  const withSwitch2 = service({ root }).roms;
  assert.deepEqual(withSwitch2.games('switch2').items.map(item => item.name), ['Zelda [0400486024DEC000][v131072].nup'], 'an archive next to the game is no game');
});

test('copy queues a restartable upload per file into the emulator folder and never claims an install', async () => {
  const { roms, queued } = service();
  const result = await roms.copy({ system: 'ps1', emulator: 'swanstationps5', place: 'internal', names: ['Crash.cue'] });
  assert.equal(result.folder, '/data/SwanStationPS5/games');
  assert.deepEqual(queued.map(item => item.options.remotePath), ['/data/SwanStationPS5/games/Crash.cue', '/data/SwanStationPS5/games/Crash (Track 1).bin', '/data/SwanStationPS5/games/Crash (Track 2).bin']);
  assert.ok(queued.every(item => item.type === 'upload' && item.options.descriptor.kind === 'ftp-upload-path'));
  const uploads = [];
  const outcome = await queued[0].runner({ client: { uploadFile: async (local, remote) => uploads.push(remote) }, progress() {}, throwIfCancelled() {} });
  assert.equal(outcome.state, 'on-console');
  assert.deepEqual(uploads, ['/data/SwanStationPS5/games/Crash.cue']);
  await assert.rejects(roms.copy({ system: 'ps1', emulator: 'swanstationps5', place: 'internal', names: ['../secret'] }), { code: 'ROM_SELECTION' });
  await assert.rejects(roms.copy({ system: 'ps1', emulator: 'swanstationps5', place: '8', names: ['Spyro.bin'] }), { code: 'ROM_TARGET_UNKNOWN' }, 'a detached drive is no target');
});

test('PS5SX2: adds the folder and keeps its own default folder when the key is new', () => {
  const fresh = ps5sx2Config('EmuCore/GS/Renderer=1\n', '/data/roms/ps2');
  assert.equal(fresh.text, 'EmuCore/GS/Renderer=1\nPS5SX2/GameFolders=/data/PCSX2/games;/data/roms/ps2\n');
  const existing = ps5sx2Config('PS5SX2/GameFolders=/mnt/usb0/PS2\nX=1\n', '/data/roms/ps2');
  assert.equal(existing.text, 'PS5SX2/GameFolders=/mnt/usb0/PS2;/data/roms/ps2\nX=1\n');
  assert.equal(ps5sx2Config('PS5SX2/GameFolders=/data/roms/ps2/\n', '/data/roms/ps2').unchanged, true);
  assert.equal(ps5sx2Config(null, '/data/roms/ps2').text, 'PS5SX2/GameFolders=/data/PCSX2/games;/data/roms/ps2\n');
  assert.throws(() => ps5sx2Config('PS5SX2/GameFolders=' + '/data/x'.repeat(40) + '\n', '/data/roms/ps2'), { code: 'ROM_CONFIG_TOO_LONG' });
});

test('Porpoise: auto search already covers /data/roms; otherwise one folder line is added and the version stays', () => {
  assert.equal(porpoiseConfig('settings_version = 18\nauto_search = 1\n', '/data/roms/wii').unchanged, true);
  const off = porpoiseConfig('settings_version = 18\nauto_search = 0\nfolder = /data/games\nvolume = 5\n', '/data/roms/wii');
  assert.equal(off.text, 'settings_version = 18\nauto_search = 0\nfolder = /data/games\nfolder = /data/roms/wii\nvolume = 5\n');
});

test('PSFlyCast: appends to the content path inside [config] and keeps the rest, credentials included', () => {
  const text = '[config]\nDreamcast.ContentPath = /data/homebrew/PPSA99247/games\nachievements.Token = secret\n[input]\nx = 1\n';
  const result = psflycastConfig(text, '/data/roms/dreamcast');
  assert.equal(result.text, '[config]\nDreamcast.ContentPath = /data/homebrew/PPSA99247/games;/data/roms/dreamcast\nachievements.Token = secret\n[input]\nx = 1\n');
  assert.equal(psflycastConfig(result.text, '/data/roms/dreamcast').unchanged, true);
  assert.throws(() => psflycastConfig('x = 1\n', '/data/roms/dreamcast'), { code: 'ROM_CONFIG_UNKNOWN' });
});

test('PS5-ECAM: sets one system\'s games folder and keeps every other setting; a broken file is refused', () => {
  const text = JSON.stringify({ gamesFolder: '/data/cemu/games', theme: 'dark', n3ds: { gamesFolder: '/data/azahar/games', speed: 2 } });
  const result = JSON.parse(ps5cemuConfig(text, '/data/roms/3ds', '3ds').text);
  assert.deepEqual(result, { gamesFolder: '/data/cemu/games', theme: 'dark', n3ds: { gamesFolder: '/data/roms/3ds', speed: 2 } });
  assert.deepEqual(JSON.parse(ps5cemuConfig(text, '/data/roms/switch', 'switch').text).switch, { gamesFolder: '/data/roms/switch' });
  assert.equal(JSON.parse(ps5cemuConfig(text, '/data/roms/wiiu', 'wiiu').text).gamesFolder, '/data/roms/wiiu');
  assert.throws(() => ps5cemuConfig('{broken', '/data/roms/3ds', '3ds'), { code: 'ROM_CONFIG_UNREADABLE' });
});

test('every route with a setting names a known settings file', () => {
  for (const route of ROUTES) for (const rule of Object.values(route.systems)) if (rule.config) assert.ok(['ps5sx2', 'porpoise', 'psflycast', 'ps5cemu'].includes(rule.config), route.id);
});

test('apply: refuses while the emulator runs or when Chimera cannot see what runs', async () => {
  const files = { '/data/homebrew/PPSA99203/eboot.bin': 'e', '/data/PCSX2/gs.ini': 'X=1\n' };
  let running = { known: true, titleId: 'PPSA99203' };
  const { roms, ftp } = service({ ftp: fakeConsole(files), discoverRunning: async () => running });
  const plan = await roms.planConfig({ system: 'ps2', emulator: 'ps5sx2', place: 'internal' });
  assert.equal(plan.needed, true);
  assert.equal(plan.next, '/data/PCSX2/games;/data/roms/ps2');
  await assert.rejects(roms.applyConfig({ planId: plan.planId }), { code: 'ROM_APP_RUNNING' });
  assert.equal(ftp.store.get('/data/PCSX2/gs.ini').toString(), 'X=1\n', 'nothing changed');
  running = { known: false, titleId: '' };
  const again = await roms.planConfig({ system: 'ps2', emulator: 'ps5sx2', place: 'internal' });
  await assert.rejects(roms.applyConfig({ planId: again.planId }), { code: 'ROM_APP_STATE_UNKNOWN' });
  await assert.rejects(roms.applyConfig({ planId: again.planId }), { code: 'ROM_PLAN_EXPIRED' }, 'a plan is used once');
});

test('apply: keeps the original on the PS5 and in Chimera, swaps, reads back and audits', async () => {
  const files = { '/data/homebrew/PPSA99203/eboot.bin': 'e', '/data/PCSX2/gs.ini': 'X=1\n' };
  const { roms, ftp, stateRoot } = service({ ftp: fakeConsole(files) });
  const plan = await roms.planConfig({ system: 'ps2', emulator: 'ps5sx2', place: 'internal' });
  const result = await roms.applyConfig({ planId: plan.planId });
  assert.equal(ftp.store.get('/data/PCSX2/gs.ini').toString(), 'X=1\nPS5SX2/GameFolders=/data/PCSX2/games;/data/roms/ps2\n');
  assert.equal(ftp.store.get(result.backup).toString(), 'X=1\n');
  assert.equal(fs.readdirSync(path.join(stateRoot, 'rom-config-backups')).length, 1);
  const audit = fs.readFileSync(path.join(stateRoot, 'rom-config-audit.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(audit[0].result, 'applied');
  assert.equal((await roms.planConfig({ system: 'ps2', emulator: 'ps5sx2', place: 'internal' })).reason, 'already-set');
});

test('apply: a file that changed after planning or a failed read-back leaves the original in place', async () => {
  const files = { '/data/homebrew/PPSA99360/eboot.bin': 'e', '/data/ps5cemu/ps5cemu.json': '{"gamesFolder":"/data/cemu/games"}' };
  const first = service({ ftp: fakeConsole(files) });
  const plan = await first.roms.planConfig({ system: 'wiiu', emulator: 'ps5cemu', place: 'internal' });
  first.ftp.store.set('/data/ps5cemu/ps5cemu.json', Buffer.from('{"gamesFolder":"/mnt/usb0/wiiu"}'));
  await assert.rejects(first.roms.applyConfig({ planId: plan.planId }), { code: 'ROM_CONFIG_CHANGED' });
  assert.equal(first.ftp.store.get('/data/ps5cemu/ps5cemu.json').toString(), '{"gamesFolder":"/mnt/usb0/wiiu"}');

  const second = service({ ftp: fakeConsole(files, { corruptUpload: true }) });
  const bad = await second.roms.planConfig({ system: 'wiiu', emulator: 'ps5cemu', place: 'internal' });
  await assert.rejects(second.roms.applyConfig({ planId: bad.planId }), { code: 'ROM_CONFIG_VERIFY' });
  assert.equal(second.ftp.store.get('/data/ps5cemu/ps5cemu.json').toString(), '{"gamesFolder":"/data/cemu/games"}', 'the original is back');
  assert.deepEqual([...second.ftp.store.keys()].filter(key => key.includes('.chimera-')), [], 'no leftovers');
});

test('plan: a missing settings file asks to start the emulator once; Porpoise on a drive is left alone; USB Dreamcast needs no setting', async () => {
  const empty = service({ ftp: fakeConsole({ '/data/homebrew/PPSA99360/eboot.bin': 'e' }) });
  await assert.rejects(empty.roms.planConfig({ system: '3ds', emulator: 'ps5cemu', place: 'internal' }), { code: 'ROM_CONFIG_MISSING' });
  const moved = service({ ftp: fakeConsole({ '/data/porpoise/location.txt': '/mnt/usb0/porpoise', '/data/porpoise/settings.ini': 'auto_search = 0\n' }) });
  await assert.rejects(moved.roms.planConfig({ system: 'wii', emulator: 'porpoise', place: 'internal' }), { code: 'ROM_CONFIG_ELSEWHERE' });
  const flycast = service({ ftp: fakeConsole({ '/data/homebrew/PPSA99247/emu.cfg': '[config]\nx = 1\n' }) });
  assert.deepEqual(await flycast.roms.planConfig({ system: 'dreamcast', emulator: 'psflycast', place: '7' }), { needed: false, reason: 'fixed', folder: '/mnt/usb0/dreamcast' });
});

function folderLibrary() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-roms-folders-'));
  const put = (relative, data = 'rom') => { fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true }); fs.writeFileSync(path.join(root, relative), data); };
  // The usual download: the game one or two folders down, with pictures and a web page beside it.
  put('PS1/Crash Bandicoot/Crash Bandicoot (USA)/Crash Bandicoot (USA).cue', 'FILE "Crash Bandicoot (USA).bin" BINARY\n');
  put('PS1/Crash Bandicoot/Crash Bandicoot (USA)/Crash Bandicoot (USA).bin', 'disc');
  put('PS1/Crash Bandicoot/cover.jpg');
  put('PS1/Final Fantasy VII/FF7.m3u', 'FF7 (Disc 1).cue\nFF7 (Disc 2).cue\n');
  put('PS1/Final Fantasy VII/FF7 (Disc 1).cue', 'FILE "FF7 (Disc 1).bin" BINARY\n'); put('PS1/Final Fantasy VII/FF7 (Disc 1).bin');
  put('PS1/Final Fantasy VII/FF7 (Disc 2).cue', 'FILE "FF7 (Disc 2).bin" BINARY\n'); put('PS1/Final Fantasy VII/FF7 (Disc 2).bin');
  put('PS1/Tekken.m3u', 'Tekken (Disc 1).cue\n'); put('PS1/Tekken (Disc 1).cue', 'FILE "Tekken (Disc 1).bin" BINARY\n'); put('PS1/Tekken (Disc 1).bin');
  put('3ds/Pokemon Moon/Pokemon Moon.zip', 'zip'); put('3ds/Pokemon Moon/metadata.json'); put('3ds/Pokemon Moon/BLUEROMS.WS.html'); put('3ds/Pokemon Moon/imgs/cover.png');
  put('wiiu/Mario Kart 8/code/game.rpx'); put('wiiu/Mario Kart 8/content/a.app'); put('wiiu/Mario Kart 8/meta/meta.xml');
  put('switch/Twins/a/game.nsp'); put('switch/Twins/b/game.nsp');
  return root;
}

test('a game folder sends only its own files, flat, and leaves pictures and web pages at home', () => {
  const { roms } = service({ root: folderLibrary() });
  const ps1 = Object.fromEntries(roms.games('ps1').items.map(item => [item.name, item]));
  assert.deepEqual(Object.keys(ps1), ['Crash Bandicoot', 'Final Fantasy VII', 'Tekken.m3u'], 'the cue an m3u names is not its own game');
  assert.deepEqual(ps1['Crash Bandicoot'].files, ['Crash Bandicoot/Crash Bandicoot (USA)/Crash Bandicoot (USA).bin', 'Crash Bandicoot/Crash Bandicoot (USA)/Crash Bandicoot (USA).cue']);
  assert.equal(ps1['Crash Bandicoot'].flat, true);
  assert.deepEqual(ps1['Tekken.m3u'].files, ['Tekken.m3u', 'Tekken (Disc 1).cue', 'Tekken (Disc 1).bin'], 'an m3u takes its cue sheets and their tracks along');
  assert.equal(ps1['Final Fantasy VII'].files.length, 5);
  assert.deepEqual(roms.games('3ds').items[0].files, ['Pokemon Moon/Pokemon Moon.zip']);
  assert.deepEqual(roms.games('wiiu').items[0], { name: 'Mario Kart 8', kind: 'folder', flat: false, files: ['Mario Kart 8'], size: 9 }, 'a Wii U game keeps its layout');
  assert.equal(roms.games('switch').items[0].flat, false, 'two files with one name keep their folder');
});

test('copy lands a folder game flat in the emulator folder and skips what is already there at the same size', async () => {
  const ftp = fakeConsole({ '/data/homebrew/PPSA98510/eboot.bin': 'e', '/data/SwanStationPS5/games/Crash Bandicoot (USA).bin': 'disc' });
  const { roms, queued } = service({ root: folderLibrary(), ftp });
  const result = await roms.copy({ system: 'ps1', emulator: 'swanstationps5', place: 'internal', names: ['Crash Bandicoot'] });
  assert.deepEqual(queued.map(item => item.options.remotePath), ['/data/SwanStationPS5/games/Crash Bandicoot (USA).cue']);
  assert.ok(queued[0].options.localPath.endsWith(path.join('Crash Bandicoot', 'Crash Bandicoot (USA)', 'Crash Bandicoot (USA).cue')));
  assert.deepEqual(result.skipped, ['Crash Bandicoot (USA).bin']);
  assert.deepEqual((await roms.present({ system: 'ps1', emulator: 'swanstationps5', place: 'internal' })).names, [], 'half a game is not on the PS5');
  ftp.store.set('/data/SwanStationPS5/games/Crash Bandicoot (USA).cue', fs.readFileSync(queued[0].options.localPath));
  assert.deepEqual((await roms.present({ system: 'ps1', emulator: 'swanstationps5', place: 'internal' })).names, ['Crash Bandicoot']);
  const kept = await service({ root: folderLibrary() }).roms.copy({ system: 'wiiu', emulator: 'ps5cemu', place: 'internal', names: ['Mario Kart 8'] });
  assert.deepEqual(kept.jobs.map(job => job.remotePath), ['/data/roms/wiiu/Mario Kart 8']);
});

test('copy refuses two chosen games that would drop a file with the same name side by side', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-roms-clash-'));
  for (const game of ['One', 'Two']) { fs.mkdirSync(path.join(root, 'nds', game), { recursive: true }); fs.writeFileSync(path.join(root, 'nds', game, 'game.nds'), game); }
  const { roms, queued } = service({ root });
  await assert.rejects(roms.copy({ system: 'nds', emulator: 'ps5cemu', place: 'internal', names: ['One', 'Two'] }), { code: 'ROM_SELECTION' });
  assert.equal(queued.length, 0, 'nothing is queued when the choice clashes');
});

test('an N64 dump hashes the same in every byte order', () => {
  const z64 = Buffer.from([0x80, 0x37, 0x12, 0x40, 1, 2, 3, 4, 5, 6, 7, 8]);
  const v64 = Buffer.from(z64); v64.swap16();
  const n64 = Buffer.from(z64); n64.swap32();
  assert.equal(n64Sha1(v64), n64Sha1(z64));
  assert.equal(n64Sha1(n64), n64Sha1(z64));
});

test('a recomp that wants one exact dump hides the versions it cannot use', async () => {
  const root = library();
  fs.writeFileSync(path.join(root, 'n64', 'Super Mario 64 (Europe).z64'), Buffer.from([0x80, 0x37, 0x12, 0x40, 9, 9, 9, 9]));
  const { roms, queued } = service({ root, ftp: fakeConsole({ '/data/homebrew/PPSA99310/eboot.bin': 'e' }) });
  const mario = (await roms.targets('n64')).emulators.find(item => item.id === 'mario64-ps5');
  assert.deepEqual([mario.installed, mario.accepted, mario.places[0].path], [true, [], '/data/homebrew/PPSA99310'], 'the European dump is not offered');
  await assert.rejects(roms.copy({ system: 'n64', emulator: 'mario64-ps5', place: 'internal', names: ['Super Mario 64 (Europe).z64'] }), /Super Mario 64/);
  assert.equal(queued.length, 0);
  const switchTargets = (await roms.targets('switch')).emulators.map(item => item.id);
  assert.ok(switchTargets.includes('savagewind') && (await roms.targets('gamecube')).emulators.some(item => item.id === 'prosperowake'));
});

test('recompilations reports app installation, required game presence on PS5, and server ROM matches', async () => {
  const root = library();
  fs.writeFileSync(path.join(root, 'n64', 'Legend of Zelda, The - Ocarina of Time (Europe).z64'), 'oot');
  const ftpMissing = fakeConsole({ '/data/homebrew/PPSA99320/eboot.bin': 'e' });
  const resMissing = await service({ root, ftp: ftpMissing }).roms.recompilations();
  assert.equal(resMissing.connected, true);
  const sohMissing = resMissing.items.find(item => item.id === 'soh-ps5');
  assert.equal(sohMissing.appInstalled, true);
  assert.equal(sohMissing.gamePresent, false);
  assert.deepEqual(sohMissing.serverMatches, ['Legend of Zelda, The - Ocarina of Time (Europe).z64']);
  assert.equal(sohMissing.targetFolder, '/data/soh');

  const ftpPresent = fakeConsole({ '/data/homebrew/PPSA99320/eboot.bin': 'e', '/data/soh/oot.z64': 'oot' });
  const resPresent = await service({ root, ftp: ftpPresent }).roms.recompilations();
  const sohPresent = resPresent.items.find(item => item.id === 'soh-ps5');
  assert.equal(sohPresent.appInstalled, true);
  assert.equal(sohPresent.gamePresent, true);
  assert.deepEqual(sohPresent.presentFiles, ['oot.z64']);

  const offline = await service({ root, ftp: { isConnected: () => false } }).roms.recompilations();
  assert.equal(offline.connected, false);
  assert.equal(offline.items.find(item => item.id === 'soh-ps5').appInstalled, null);
  assert.equal(offline.items.find(item => item.id === 'soh-ps5').gamePresent, null);
});
