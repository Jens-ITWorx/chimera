'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const JSZip = require('jszip');
const os = require('os');
const path = require('path');
const { SettingsStore } = require('../../src/persistence/settings-store');
const { createEcosystemService, patchIni, iniDiff, SERVICE_DEFINITIONS, parseRepoArchive, parseItemzflowLog, parsePkgbuild } = require('../../src/services/ecosystem-service');

function fixture(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-ecosystem-'));
  const paths = Object.fromEntries(['backups', 'cache', 'tmp'].map(name => [name, path.join(root, name)]));
  for (const directory of Object.values(paths)) fs.mkdirSync(directory, { recursive: true });
  const settings = new SettingsStore(path.join(root, 'config', 'settings.json'));
  settings.set('ftp.host', '127.0.0.1');
  const secretValues = new Map();
  const secrets = {
    set(name, value) { if (value) secretValues.set(name, value); else secretValues.delete(name); },
    has: name => secretValues.has(name),
    get: name => secretValues.get(name) || '',
  };
  const remote = new Map([
    ['/data/etaHEN/config.ini', Buffer.from('# preserve\nFTP=1\nPS5Debug=0\nUnknownFutureKey=42\n')],
    ['/data/homebrew/Demo/eboot.elf', Buffer.from('ELF')],
    ['/data/homebrew/Demo/sce_sys/icon0.png', Buffer.from('PNG')],
    ['/data/homebrew/PPSA99000/eboot.bin', Buffer.from('SELF')],
    ['/data/homebrew/PPSA99000/sce_sys/param.json', Buffer.from(JSON.stringify({ titleId: 'PPSA99000', contentVersion: '01.000.120', localizedParameters: { defaultLanguage: 'en-US', 'en-US': { titleName: 'ProsperoStore' } } }))],
    ['/data/homebrew/NoParams/eboot.bin', Buffer.from('SELF')],
    ['/data/etaHEN/plugins/example.elf', Buffer.from('binary TEST00001 version 1.23')],
    ['/mnt/usb0/etaHEN/plugins/example.elf', Buffer.from('usb TEST00001 version 1.24')],
  ]);
  const downloads = [];
  const directories = new Set([
    '/data', '/data/etaHEN', '/data/etaHEN/plugins', '/data/homebrew', '/data/homebrew/Demo', '/data/homebrew/Demo/sce_sys', '/data/homebrew/PPSA99000', '/data/homebrew/PPSA99000/sce_sys', '/data/homebrew/NoParams',
    '/mnt', '/mnt/usb0', '/mnt/usb0/etaHEN', '/mnt/usb0/etaHEN/plugins',
  ]);
  const children = directory => {
    const rows = new Map();
    for (const candidate of directories) {
      if (candidate === directory || path.posix.dirname(candidate) !== directory) continue;
      rows.set(path.posix.basename(candidate), { name: path.posix.basename(candidate), isDir: true, size: 0 });
    }
    for (const [candidate, content] of remote) {
      if (path.posix.dirname(candidate) !== directory) continue;
      rows.set(path.posix.basename(candidate), { name: path.posix.basename(candidate), isDir: false, isFile: true, size: content.length });
    }
    return [...rows.values()];
  };
  const ftp = {
    isConnected: () => true,
    hasCredentials: () => true,
    listDir: async directory => {
      // Like a console: a folder exists when it was created or holds a file.
      if (!directories.has(directory) && ![...remote.keys()].some(file => path.posix.dirname(file) === directory)) throw new Error('missing directory');
      return children(directory);
    },
    downloadFile: async (remotePath, localPath, onProgress, startAt = 0) => {
      if (!remote.has(remotePath)) throw new Error('missing file');
      downloads.push({ remotePath, startAt });
      fs.writeFileSync(localPath, remote.get(remotePath).subarray(startAt));
    },
    downloadPartialFile: async (remotePath, localPath, maxBytes) => {
      if (!remote.has(remotePath)) throw new Error('missing file');
      fs.writeFileSync(localPath, remote.get(remotePath).subarray(0, maxBytes));
    },
    uploadFile: async (localPath, remotePath) => {
      remote.set(remotePath, fs.readFileSync(localPath));
      let current = path.posix.dirname(remotePath);
      while (current && current !== '.') { directories.add(current); if (current === '/') break; current = path.posix.dirname(current); }
    },
    deleteRemote: async remotePath => remote.delete(remotePath),
    renameRemote: async (source, destination) => {
      if (!remote.has(source)) throw new Error('missing source');
      remote.set(destination, remote.get(source)); remote.delete(source);
    },
  };
  const db = {
    listGames: () => [{ game_id: 'CUSA00001', title: 'Test Game',
      availability: { confirmedInstallCount: 1 },
      consoleInstalls: [{ installState: 'observed', installedVersion: '1.00' }] }],
  };
  const service = createEcosystemService({ db, ftp, settings, secrets, paths, logger: { info() {}, warn() {}, error() {} }, ...options });
  return { root, paths, settings, secrets, remote, directories, downloads, ftp, service };
}

test('normal console log import exposes stored system errors without uploads or a live timeline', async () => {
  const f=fixture();try {
    const root='/system_data/priv/error/history';f.directories.add(root);
    f.remote.set(root+'/000000E1.json',Buffer.from(JSON.stringify({errorCode:'CE-108262-9',titleId:'PPSA08576',accountId:'private-account'})));
    const before=[...f.remote].map(([key,value])=>[key,value.toString('hex')]);
    const imported=await f.service.importConsoleLogs();
    assert.equal(imported.imported.find(item=>item.source==='ps5-error-history').ok,true);
    const timeline=f.service.timelineStatus({search:'000000E1.json'});
    assert.equal(timeline.state.connected,false);assert.equal(timeline.events.length,1);
    assert.match(timeline.events[0].message,/CE-108262-9/);assert.doesNotMatch(timeline.events[0].message,/private-account/);
    assert.deepEqual([...f.remote].map(([key,value])=>[key,value.toString('hex')]),before);
  } finally {f.service.stop();fs.rmSync(f.root,{recursive:true,force:true});}
});

test('stored helper diagnostics use bounded read-only files and reject oversized or linked logs', async () => {
  const f = fixture();
  try {
    f.directories.add('/'); f.directories.add('/data/ps5upload');
    f.remote.set('/data/ps5upload/stderr.log', Buffer.from('[payload2] mgmt accept: Network is down\n'));
    f.remote.set('/data/ps5upload/startup.log', Buffer.from('123 ENTER_MAIN\n'));
    f.remote.set('/data/ps5upload_startup.log', Buffer.from('122 ENTER_MAIN\n'));
    const list = f.ftp.listDir, partial = f.ftp.downloadPartialFile, full = f.ftp.downloadFile;
    let hostile = false; const reads = [];
    f.ftp.listDir = async directory => (await list(directory)).map(row => ({ ...row, isSymbolicLink: hostile && row.name === 'startup.log',
      ...(hostile && row.name === 'stderr.log' ? { size: 8 * 1024 * 1024 + 1 } : {}) }));
    f.ftp.downloadPartialFile = async (remote, local, limit) => { reads.push({ remote, limit }); return partial(remote, local, limit); };
    f.ftp.downloadFile = async (remote, local) => { assert.ok(!remote.includes('ps5upload'), 'helper logs must never use an unbounded download'); return full(remote, local); };
    const before = [...f.remote].map(([key, value]) => [key, value.toString('hex')]);
    const result = await f.service.importConsoleLogs();
    assert.equal(result.imported.filter(row => row.source.startsWith('ps5upload-') && row.ok).length, 3);
    assert.match(f.service.timelineStatus({ search: 'Network is down' }).events[0].message, /mgmt accept/);
    assert.equal(reads.length, 3);
    assert.ok(reads.every(read => read.limit <= 8 * 1024 * 1024 + 1));
    hostile = true; reads.length = 0;
    const rejected = await f.service.importConsoleLogs();
    assert.equal(rejected.imported.find(row => row.path === '/data/ps5upload/stderr.log').ok, false);
    assert.equal(rejected.imported.find(row => row.path === '/data/ps5upload/startup.log').ok, false);
    assert.ok(reads.every(read => read.remote === '/data/ps5upload_startup.log'));
    assert.deepEqual([...f.remote].map(([key, value]) => [key, value.toString('hex')]), before);
  } finally { f.service.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('helper logs are discarded when the target changes at bounded-read completion', async () => {
  let target = 'original', switchAfterCheck = false, downloaded = false;
  const f = fixture({ getConsoleContext: () => {
    const context = { id: target, revision: 1 };
    if (switchAfterCheck) { switchAfterCheck = false; queueMicrotask(() => { target = 'replacement'; }); }
    return context;
  } });
  try {
    f.directories.add('/'); f.directories.add('/data/ps5upload');
    f.remote.set('/data/ps5upload/stderr.log', Buffer.from('original-target-only\n'));
    const list = f.ftp.listDir, partial = f.ftp.downloadPartialFile;
    f.ftp.listDir = async directory => {
      const rows = (await list(directory)).map(row => ({ ...row, isSymbolicLink: false }));
      if (downloaded && directory === '/data/ps5upload') switchAfterCheck = true;
      return rows;
    };
    f.ftp.downloadPartialFile = async (...args) => { await partial(...args); downloaded = true; };
    const result = await f.service.importConsoleLogs();
    assert.equal(target, 'replacement');
    assert.equal(result.imported.find(row => row.source === 'ps5upload-stderr').ok, false);
    assert.equal(f.service.timelineStatus({ search: 'original-target-only' }).events.length, 0);
  } finally { f.service.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('queued error-history import cannot adopt a different console or FTP endpoint', async () => {
  for(const changed of ['profile','endpoint','publication','after-check']) {
    let profile='a',port=1337;
    const f=fixture({getConsoleContext:()=>({profileId:profile,epoch:1}),serializeConsole:action=>{if(changed==='after-check'){const pending=action();pending.then(()=>queueMicrotask(()=>{profile='b';}));return pending;}return(async()=>{if(changed==='publication'){const result=await action();profile='b';return result;}if(changed==='profile')profile='b';else port=2121;return action();})();}});
    try {
      f.ftp.connectionIdentity=()=>({host:'127.0.0.1',port});
      f.directories.add('/system_data/priv/error/history');f.remote.set('/system_data/priv/error/history/00000001.json',Buffer.from('{"errorCode":"CE-108262-9"}'));
      const result=await f.service.importConsoleLogs();
      assert.equal(result.imported.find(item=>item.source==='ps5-error-history').ok,false);
      assert.equal(f.service.timelineStatus({search:'ps5-error-history'}).events.length,0);
    } finally {f.service.stop();fs.rmSync(f.root,{recursive:true,force:true});}
  }
});

test('etaHEN INI patching preserves comments and unknown future keys', () => {
  const before = '# comment\nFTP=1\nFutureSetting=abc\n';
  const after = patchIni(before, { FTP: 0, Klog: 1 });
  assert.match(after, /^# comment/m);
  assert.match(after, /^FutureSetting=abc/m);
  assert.match(after, /^FTP=0/m);
  assert.match(after, /^Klog=1/m);
  assert.deepEqual(iniDiff(before, after).map(item => item.key).sort(), ['FTP', 'Klog']);
  assert.throws(() => patchIni(before, { UnknownSetting: 1 }), /Onbekende etaHEN-instelling/);
});

test('service matrix covers every Chimera PS5 integration on unique ports', () => {
  const ports = SERVICE_DEFINITIONS.map(service => service.port);
  assert.equal(new Set(ports).size, ports.length);
  for (const required of [1337, 2121, 9021, 6969, 8080, 8082, 8084, 9090, 9081, 9112, 9114, 3232, 12800]) {
    assert.ok(ports.includes(required), `missing service port ${required}`);
  }
});

test('GitHub branch archives are parsed with their generated root removed', async () => {
  const zip = new JSZip();
  zip.file('PS5_Cheats-main/json/PPSA00001_1.00.json', '{"mods":[]}');
  zip.file('PS5_Cheats-main/README.md', '# Cheats');
  const entries = await parseRepoArchive(await zip.generateAsync({ type: 'nodebuffer' }));
  assert.deepEqual(entries.map(entry => entry.path).sort(), ['README.md', 'json/PPSA00001_1.00.json']);
  assert.equal(await entries.find(entry => entry.path.endsWith('.json')).readText(), '{"mods":[]}');
  await assert.rejects(() => entries.find(entry => entry.path.endsWith('.json')).readText(2), /te groot/);
});

test('Itemzflow parser separates jobs, warnings and real errors without false positives', () => {
  const parsed = parseItemzflowLog([
    '[2026-07-16 12:00:00] Installing package 25%',
    '[2026-07-16 12:00:01] Daemon returned with no errors',
    '[2026-07-16 12:00:02] WARNING mount retry',
    '[2026-07-16 12:00:03] ERROR dump failed',
  ].join('\n'), { id: 'app', label: 'App', path: '/app.log' });
  assert.equal(parsed.lines, 4);
  assert.equal(parsed.errorCount, 1);
  assert.equal(parsed.warningCount, 1);
  assert.equal(parsed.latestProgress.progress, 25);
  assert.ok(parsed.events.some(event => event.type === 'install'));
  assert.ok(parsed.events.some(event => event.type === 'error'));
});

test('PacBrew PKGBUILD metadata is parsed as inert text', () => {
  const metadata = parsePkgbuild(`pkgname=ps5-payload-websrv\npkgver=git\npkgdesc="A web server"\nlicense=('GPLv3')\ndepends=('ps5-payload-libmicrohttpd')\nmakedepends=('ps5-payload-sdk' 'ps5-payload-libsmb2')\nsource=("git+https://github.com/ps5-payload-dev/websrv.git")\n`);
  assert.equal(metadata.pkgname, 'ps5-payload-websrv');
  assert.equal(metadata.description, 'A web server');
  assert.deepEqual(metadata.licenses, ['GPLv3']);
  assert.deepEqual(metadata.dependencies, ['ps5-payload-libmicrohttpd']);
  assert.deepEqual(metadata.buildDependencies, ['ps5-payload-sdk', 'ps5-payload-libsmb2']);
});

test('Itemzflow log center combines every available official log and tolerates missing logs', async () => {
  const f = fixture();
  try {
    f.remote.set('/user/app/ITEM00001/logs/itemzflow_app.log', Buffer.from('Installing package 50%\nDone\n'));
    f.remote.set('/data/itemzflow_daemon/daemon.log', Buffer.from('WARNING NFS mount retry\n'));
    const packet = await f.service.itemzflowStatus();
    assert.equal(packet.online, true);
    assert.equal(packet.logs.length, 5);
    assert.equal(packet.health.available, 2);
    assert.equal(packet.health.missing, 3);
    assert.equal(packet.health.errors, 0);
    assert.equal(packet.health.warnings, 1);
    assert.equal(packet.latestProgress.progress, 50);
    assert.ok(packet.events.some(event => event.source === 'daemon'));
    // A second status read downloads only what was added, not every log again.
    const before = f.downloads.length;
    f.remote.set('/data/itemzflow_daemon/daemon.log', Buffer.from('WARNING NFS mount retry\nmounted\n'));
    const again = await f.service.itemzflowStatus();
    assert.deepEqual(f.downloads.slice(before), [{ remotePath: '/data/itemzflow_daemon/daemon.log', startAt: 24 }]);
    assert.equal(again.health.warnings, 1);
  } finally { f.service.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('etaHEN profile changes are snapshotted, uploaded and verified', async () => {
  const f = fixture();
  try {
    const current = await f.service.getEtaHenConfig();
    const preview = await f.service.previewEtaHen({ raw: current.raw, patch: { PS5Debug: 1, Klog: 1 } });
    assert.equal(preview.diff.length, 2);
    assert.match(preview.proposed, /UnknownFutureKey=42/);
    const result = await f.service.applyEtaHen({ proposed: preview.proposed, expectedHash: current.hash, label: 'Test' });
    assert.equal(result.changed, 2);
    assert.equal(f.service.etaHistory().length, 1);
    assert.match(f.remote.get('/data/etaHEN/config.ini').toString(), /PS5Debug=1/);
    assert.match(f.remote.get('/data/etaHEN/config.ini').toString(), /Klog=1/);
  } finally { f.service.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('homebrew and plugins are inventoried with icons, priority and safe toggles', async () => {
  const f = fixture();
  try {
    const homebrew = await f.service.scanHomebrew();
    assert.deepEqual(homebrew.items.map(item => item.name), ['Demo', 'ProsperoStore']);
    const demo = homebrew.items.find(item => item.name === 'Demo');
    assert.equal(demo.kind, 'loader');
    assert.match(demo.iconUrl, /^\/pork-cache\/homebrew-icons\//);
    // A native app (eboot.bin + sce_sys/param.json) is listed with its identity; one without param.json is not.
    const store = homebrew.items.find(item => item.kind === 'native-app');
    assert.deepEqual([store.titleId, store.version, store.executable], ['PPSA99000', '1.000.120', 'eboot.bin']);
    await assert.rejects(f.service.launchHomebrew({ id: store.id }), /PS5 home screen|startscherm van de PS5/);

    let plugins = await f.service.scanPlugins();
    assert.equal(plugins.items.length, 2);
    assert.equal(plugins.items.filter(item => item.duplicate).length, 2);
    assert.equal(plugins.items.find(item => item.location === 'usb0').effective, true);
    assert.equal(plugins.skippedUnmountedUsbRoots, 6);
    const internal = plugins.items.find(item => item.location === 'internal');
    const inspected = await f.service.inspectPlugin({ id: internal.id });
    assert.deepEqual(inspected.titleIds, ['TEST00001']);
    const toggled = await f.service.togglePlugin({ id: internal.id, enabled: false });
    assert.equal(toggled.ok, true);
    assert.equal(f.remote.has('/data/etaHEN/plugins/example.elf.disabled'), true);
    plugins = toggled.inventory;
    assert.equal(plugins.items.find(item => item.location === 'internal').enabled, false);

    const pluginBytes = Buffer.from('plugin TEST00002 version 2.00');
    const installed = await f.service.installPlugin({
      filename: 'new-plugin.prx',
      data: pluginBytes,
      targetRoot: '/data/etaHEN/plugins',
    });
    assert.equal(installed.path, '/data/etaHEN/plugins/new-plugin.prx');
    assert.equal(installed.sha256, crypto.createHash('sha256').update(pluginBytes).digest('hex'));
    assert.deepEqual(f.remote.get(installed.path), pluginBytes);
    assert.ok(installed.inventory.items.some(item => item.filename === 'new-plugin.prx'));
    await assert.rejects(
      () => f.service.installPlugin({ filename: '../unsafe.prx', data: pluginBytes, targetRoot: '/data/etaHEN/plugins' }),
      /valid \.elf or \.prx plugin file/
    );
  } finally { f.service.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('cheat catalog is filtered and paginated server-side', () => {
  const f = fixture();
  try {
    const items = Array.from({ length: 135 }, (_, index) => ({
      key: `cheat-${index}`,
      title: `Catalog Game ${String(index).padStart(3, '0')}`,
      gameId: index === 0 ? 'CUSA00001' : `PPSA${String(index).padStart(5, '0')}`,
      sourceName: 'Test Source',
      sourceId: 'test',
      path: `/json/cheat-${index}.json`,
      platform: index % 2 ? 'ps5' : 'ps4',
      kind: 'cheat',
      format: 'json',
    }));
    const cacheFile = path.join(f.paths.cache, 'ecosystem', 'cheats-v2.json');
    fs.writeFileSync(cacheFile, JSON.stringify({ schema: 1, syncedAt: 123, items, errors: [] }));

    const first = f.service.cheatIndex({ limit: 50 });
    assert.equal(first.total, 135);
    assert.equal(first.items.length, 50);
    assert.equal(first.offset, 0);
    assert.equal(first.nextOffset, 50);
    assert.equal(first.previousOffset, null);

    const last = f.service.cheatIndex({ limit: 50, offset: first.nextOffset });
    assert.equal(last.items.length, 50);
    assert.equal(last.previousOffset, 0);
    assert.equal(last.nextOffset, 100);

    const installed = f.service.cheatIndex({ installedOnly: true, limit: 50 });
    assert.equal(installed.total, 1);
    assert.equal(installed.items[0].installedTitle, 'Test Game');

    const searched = f.service.cheatIndex({ query: 'Catalog Game 134', limit: 50 });
    assert.equal(searched.total, 1);
    assert.equal(searched.items[0].key, 'cheat-134');
  } finally { f.service.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('remote source passwords never leave the encrypted secret interface', () => {
  const f = fixture();
  try {
    const sources = f.service.saveRemoteSource({ label: 'Unraid', protocol: 'smb', host: 'tower.local', path: '/Media/roms', username: 'chimera', password: 'secret' });
    assert.equal(sources.length, 1);
    assert.equal(sources[0].passwordConfigured, true);
    assert.equal(Object.prototype.hasOwnProperty.call(sources[0], 'password'), false);
    const removed = f.service.removeRemoteSource({ id: sources[0].id });
    assert.equal(removed.length, 0);
  } finally { f.service.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('PS5 Linux Lab is a read-only preflight and warns about active HEN components', () => {
  const f = fixture();
  try {
    f.settings.set('operations.compatibility', { firmware: '7.61', hen: 'etaHEN', henVersion: '2.5B', kstuffVersion: '1.07' });
    let report = f.service.linuxLab();
    assert.equal(report.status, 'compatible');
    assert.equal(report.normalizedFirmware, '7.61');
    assert.equal(report.policy.payloadSendDisabled, true);
    assert.equal(report.policy.blockDeviceWritesDisabled, true);
    assert.equal(report.requirements.find(item => item.id === 'hen').status, 'warning');
    assert.equal(report.requirements.find(item => item.id === 'kstuff').status, 'warning');

    f.settings.set('operations.compatibility', { firmware: '8.00' });
    report = f.service.linuxLab();
    assert.equal(report.status, 'incompatible');
    assert.equal(report.requirements.find(item => item.id === 'firmware').status, 'incompatible');
  } finally { f.service.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('Save Vault restore verification rejects tampering and accepts only bounded PS5 title archives', async () => {
  const f = fixture();
  try {
    const titleId = 'PPSA03016';
    const id = '1700000000000-test';
    const directory = path.join(f.paths.backups, 'save-vault', titleId);
    fs.mkdirSync(directory, { recursive: true });
    const zip = new JSZip();
    zip.file(`${titleId}/sdimg_profile`, Buffer.from([2, 4, 6, 8]));
    zip.file(`${titleId}/sdimg_sce_bu_profile`, Buffer.from([1, 3, 5, 7]));
    const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
    const filename = `${id}.zip`;
    fs.writeFileSync(path.join(directory, filename), archive);
    fs.writeFileSync(path.join(directory, `${id}.json`), JSON.stringify({
      schema: 1, id, titleId, createdAt: Date.now(), file: filename, bytes: archive.length,
      sha256: crypto.createHash('sha256').update(archive).digest('hex'), source: 'test',
    }));

    const verified = await f.service.verifySaveSnapshot({ id });
    assert.equal(verified.ok, true);
    assert.equal(verified.archive.titleId, titleId);
    assert.equal(verified.archive.entries.length, 2);
    assert.equal(verified.archive.entries.filter(entry => entry.backup).length, 1);

    fs.appendFileSync(path.join(directory, filename), Buffer.from('tamper'));
    const rejected = await f.service.verifySaveSnapshot({ id });
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /SHA-256/);
  } finally { f.service.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('Console Timeline persistence is opt-in, bounded, searchable and redacted', () => {
  const f = fixture();
  try {
    const configured = f.service.configureTimeline({ enabled: true, retentionDays: 7, maxEvents: 100 });
    assert.equal(configured.options.enabled, true);
    f.service.saveRemoteSource({ protocol: 'smb', host: 'nas.local', port: 445, path: '/roms', label: 'password=supersecret' });
    const result = f.service.timelineStatus({ search: 'sources', limit: 10 });
    assert.equal(result.filtered, 1);
    assert.doesNotMatch(result.events[0].message, /supersecret/);
    assert.match(result.events[0].message, /REDACTED/);
    const exported = f.service.exportTimeline({ limit: 100 });
    assert.doesNotMatch(exported, /supersecret/);
    assert.equal(JSON.parse(exported).redacted, true);
    f.service.stop();
    assert.equal(fs.existsSync(path.join(f.paths.backups, 'ecosystem', 'timeline', 'events.jsonl')), true);
  } finally { f.service.stop(); fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('a project that only publishes betas still shows its newest release unless the owner chose stable', () => {
  const f = fixture();
  try {
    const beta = { id: 1, tag: 'v1.11-beta', name: 'v1.11 Beta', prerelease: true, publishedAt: '2026-09-23T00:00:00Z', assets: [] };
    fs.writeFileSync(path.join(f.paths.cache, 'ecosystem', 'components.json'), JSON.stringify({ schema: 2, checkedAt: Date.now(), releases: { 'kstuff-lite': { candidates: [beta] } } }));
    const pick = () => f.service.listComponents().components.find(item => item.id === 'kstuff-lite');
    assert.equal(pick().selectedReleaseChannel, 'preview');
    assert.equal(pick().releaseChannelFallback, true);
    assert.equal(pick().release.tag, 'v1.11-beta');
    f.service.setReleaseChannel({ componentId: 'kstuff-lite', channel: 'stable' });
    assert.equal(pick().selectedReleaseChannel, 'stable');
    assert.equal(pick().release, null);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('console saves show the library name when Garlic only reports the title ID', async () => {
  const db = {
    listGames: () => [],
    runQuery: sql => (/FROM titles/.test(sql) ? [{ id: 'PPSA04170', name: 'Evil Genius 2' }] : []),
  };
  const fetchImpl = async () => ({ ok: true, json: async () => ({ saves: [
    { title_id: 'PPSA04170', title_name: 'PPSA04170', save_name: 'a' },
    { title_id: 'CUSA00002', title_name: 'Reported Name', save_name: 'b' },
    { title_id: 'PPSA09999', save_name: 'c' },
  ] }) });
  const { service } = fixture({ db, fetchImpl });
  const { saves } = await service.listRemoteSaves();
  assert.deepEqual(saves.map(save => save.title_name), ['Evil Genius 2', 'Reported Name', 'PPSA09999']);
});

test('the Saves page reuses a recent offline restore check instead of waiting on the PS5 again', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error('connect EHOSTUNREACH'); };
  const { service } = fixture({ fetchImpl });
  const first = await service.saveRestoreCapabilities();
  assert.equal(first.online, false);
  const second = await service.saveRestoreCapabilities();
  assert.equal(second, first, 'the same answer comes back');
  assert.equal(calls, 1, 'the PS5 is asked once');
});

test('a PS5 that answers on no port is probed once for pages that ask at the same time or just after', async () => {
  const { service, settings } = fixture();
  settings.set('ftp.host', '192.0.2.1'); // TEST-NET: never answers
  const [first, second] = await Promise.all([service.serviceStatus(), service.serviceStatus()]);
  assert.equal(first, second, 'a running probe is shared');
  assert.ok(first.services.every(item => !item.reachable));
  assert.equal(await service.serviceStatus(), first, 'an all-offline answer is reused for a short while');
  settings.set('ftp.host', '192.0.2.2');
  assert.notEqual(await service.serviceStatus(), first, 'another console is probed again');
});
