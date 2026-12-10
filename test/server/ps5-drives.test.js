'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db = require('../../src/database');
const { createStorageInventoryService } = require('../../src/services/storage-inventory-service');
const { createPs5DrivesService } = require('../../src/services/ps5-drives-service');

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-ps5-drives-'));
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  db.configure({ dataDir: root, logger: { info() {}, warn() {}, error() {} } });
  await db.initialize();
  const storageInventory = createStorageInventoryService({ db });

  // Observe internal SSD + external USB 1, then swap to USB 2 so USB 1 becomes historical.
  storageInventory.observe({
    scope: 'console',
    consoleProfileId: 'ps5-main',
    adapterId: 'ps5-sensor',
    source: 'ps5-sensor',
    observedAt: 1_700_000_000_000,
    completeCoverage: true,
    devices: [
      {
        stableFingerprint: 'ps5-internal',
        displayName: 'Internal SSD',
        deviceType: 'internal',
        availabilityState: 'available',
        volumes: [{ stableVolumeKey: 'internal', mountPath: '/data', capacityBytes: 800e9, freeBytes: 200e9, availabilityState: 'available' }],
      },
      {
        stableFingerprint: 'usb-drive-a',
        displayName: 'USB Drive A (4TB)',
        deviceType: 'usb',
        availabilityState: 'available',
        volumes: [{ stableVolumeKey: 'usb-a', mountPath: '/mnt/usb0', capacityBytes: 4000e9, freeBytes: 1500e9, availabilityState: 'available' }],
      },
    ],
  });

  // Second observation: USB Drive A disconnected, USB Drive B connected.
  storageInventory.observe({
    scope: 'console',
    consoleProfileId: 'ps5-main',
    adapterId: 'ps5-sensor',
    source: 'ps5-sensor',
    observedAt: 1_700_000_100_000,
    completeCoverage: true,
    devices: [
      {
        stableFingerprint: 'ps5-internal',
        displayName: 'Internal SSD',
        deviceType: 'internal',
        availabilityState: 'available',
        volumes: [{ stableVolumeKey: 'internal', mountPath: '/data', capacityBytes: 800e9, freeBytes: 200e9, availabilityState: 'available' }],
      },
      {
        stableFingerprint: 'usb-drive-b',
        displayName: 'USB Drive B (2TB)',
        deviceType: 'usb',
        availabilityState: 'available',
        volumes: [{ stableVolumeKey: 'usb-b', mountPath: '/mnt/usb0', capacityBytes: 2000e9, freeBytes: 1000e9, availabilityState: 'available' }],
      },
    ],
  });

  // Insert titles: 1 native PS5 game, 1 folder game, 1 homebrew/recomp (must be excluded).
  db.runMutatingSqlWithParams("INSERT INTO titles(platform,title_id,name,sort_name) VALUES ('ps5','PPSA01001','Returnal','Returnal')", {});
  db.runMutatingSqlWithParams("INSERT INTO titles(platform,title_id,name,sort_name) VALUES ('ps5','PPSA02002','Astro Bot Folder','Astro Bot Folder')", {});
  db.runMutatingSqlWithParams("INSERT INTO titles(platform,title_id,name,sort_name) VALUES ('ps5','PPSA99320','Ship of Harkinian','Ship of Harkinian')", {});
  const t1 = db.runQuery("SELECT id FROM titles WHERE title_id='PPSA01001'")[0].id;
  const t2 = db.runQuery("SELECT id FROM titles WHERE title_id='PPSA02002'")[0].id;
  const t3 = db.runQuery("SELECT id FROM titles WHERE title_id='PPSA99320'")[0].id;

  const vols = storageInventory.list({ scope: 'console' }).devices;
  const internalVol = vols.find(d => d.stableFingerprint === 'ps5-internal').volumes[0].id;
  const usbAVol = vols.find(d => d.stableFingerprint === 'usb-drive-a').volumes[0].id;
  const usbBVol = vols.find(d => d.stableFingerprint === 'usb-drive-b').volumes[0].id;

  db.runMutatingSqlWithParams("INSERT INTO console_installs(title_id,console_profile_id,volume_id,remote_location_key,installed_version,install_state,last_seen_at) VALUES (@tid,'ps5-main',@vid,'/user/app/PPSA01001','01.004.000','observed',1700000100000)", { tid: t1, vid: internalVol });
  db.runMutatingSqlWithParams("INSERT INTO console_installs(title_id,console_profile_id,volume_id,remote_location_key,installed_version,install_state,last_seen_at) VALUES (@tid,'ps5-main',@vid,'/data/games/PPSA02002','01.000.000','installed',1700000100000)", { tid: t2, vid: internalVol });
  db.runMutatingSqlWithParams("INSERT INTO console_installs(title_id,console_profile_id,volume_id,remote_location_key,installed_version,install_state,last_seen_at) VALUES (@tid,'ps5-main',@vid,'/data/homebrew/PPSA99320','01.000.000','installed',1700000100000)", { tid: t3, vid: internalVol });
  db.runMutatingSqlWithParams("INSERT INTO console_installs(title_id,console_profile_id,volume_id,remote_location_key,installed_version,install_state,last_seen_at) VALUES (@tid,'ps5-main',@vid,'/mnt/usb0/games/PPSA01001','01.004.000','installed',1700000000000)", { tid: t1, vid: usbAVol });

  return { storageInventory, internalVol, usbAVol, usbBVol };
}

test('overview lists connected and historical external drives with last-known usage and excludes homebrew/recomps', async t => {
  const { storageInventory } = await setup(t);
  const service = createPs5DrivesService({ storageInventory, getConsoleContext: () => ({ id: 'ps5-main', revision: 1 }) });
  const result = service.overview();
  assert.equal(result.connectedCount, 2);
  assert.equal(result.historicalCount, 1);
  assert.deepEqual(result.drives.map(d => [d.label, d.connected]), [
    ['Internal SSD', true],
    ['USB Drive B (2TB)', true],
    ['USB Drive A (4TB)', false],
  ]);
  const internal = result.drives[0];
  assert.equal(internal.percentUsed, 75);
  assert.deepEqual(internal.games.map(g => g.titleId).sort(), ['PPSA01001', 'PPSA02002'], 'recompilation PPSA99320 is excluded');
  const historical = result.drives[2];
  assert.equal(historical.canForget, true);
  assert.equal(historical.capacityBytes, 4000e9);
  assert.equal(historical.percentUsed, 63);
  assert.equal(historical.games.length, 1);
});

test('forgetDrive refuses connected drives and removes disconnected historical drives cleanly', async t => {
  const { storageInventory } = await setup(t);
  const service = createPs5DrivesService({ storageInventory, getConsoleContext: () => ({ id: 'ps5-main', revision: 1 }) });
  const { drives } = service.overview();
  const connected = drives.find(d => d.connected);
  const historical = drives.find(d => !d.connected);
  assert.throws(() => service.forgetDrive({ deviceId: connected.deviceId }), { code: 'STORAGE_DEVICE_CONNECTED' });
  const removed = service.forgetDrive({ deviceId: historical.deviceId });
  assert.equal(removed.removed, true);
  const after = service.overview();
  assert.equal(after.historicalCount, 0);
  assert.equal(after.drives.length, 2);
});

test('moveGame queues FTP move for folder games and protects app.db for native PS5 games', async t => {
  const { storageInventory, internalVol, usbBVol } = await setup(t);
  const queued = [];
  const service = createPs5DrivesService({
    storageInventory, getConsoleContext: () => ({ id: 'ps5-main', revision: 1 }),
    ftp: { isConnected: () => true, renameRemote: async () => {} },
    queueTransfer: (type, options, runner) => { queued.push({ type, options, runner }); return { jobId: 'move-1' }; },
  });

  // Native PS5 game must NOT do raw FTP mv.
  const nativeRes = await service.moveGame({ titleId: 'PPSA01001', sourceVolumeId: internalVol, targetVolumeId: usbBVol });
  assert.equal(nativeRes.ok, false);
  assert.equal(nativeRes.code, 'NATIVE_APPDB_MOVE_UNSUPPORTED');
  assert.equal(queued.length, 0);

  // Folder game queues safe move.
  const folderRes = await service.moveGame({ titleId: 'PPSA02002', sourceVolumeId: internalVol, targetVolumeId: usbBVol });
  assert.equal(folderRes.ok, true);
  assert.equal(folderRes.mode, 'ftp-folder-move');
  assert.equal(folderRes.to, '/mnt/usb0/games/PPSA02002');
  assert.equal(queued.length, 1);
  assert.equal(queued[0].options.gameId, 'PPSA02002');
  assert.match(queued[0].options.label, /→/);
  assert.equal(queued[0].options.maxAttempts, 1);
  assert.equal(queued[0].options.descriptor, undefined, 'remote rename must not be automatically replayed');
  assert.equal(queued[0].options.cancellable, false, 'a rename cannot be interrupted safely');
});

test('installs on an old device without console profile appear on the internal SSD or on the drive at their mount', async t => {
  const { storageInventory } = await setup(t);
  // Old scans: a device without console profile, with the internal SSD and an external path.
  db.runMutatingSqlWithParams("INSERT INTO storage_devices(scope,stable_fingerprint,display_name,device_type,availability_state) VALUES ('console','legacy:user','Legacy legacy:user','console','available')", {});
  const legacyDevice = db.runQuery("SELECT id FROM storage_devices WHERE stable_fingerprint='legacy:user'")[0].id;
  db.runMutatingSqlWithParams("INSERT INTO storage_volumes(device_id,stable_volume_key,mount_path,availability_state) VALUES (@d,'legacy:user/app','/user/app/PPSA03003','available')", { d: legacyDevice });
  db.runMutatingSqlWithParams("INSERT INTO storage_volumes(device_id,stable_volume_key,mount_path,availability_state) VALUES (@d,'legacy:mnt/usb0','/mnt/usb0/user/app','available')", { d: legacyDevice });
  db.runMutatingSqlWithParams("INSERT INTO storage_volumes(device_id,stable_volume_key,mount_path,availability_state) VALUES (@d,'legacy:mnt/sandbox','/mnt/sandbox/x','available')", { d: legacyDevice });
  const vol = key => db.runQuery(`SELECT id FROM storage_volumes WHERE stable_volume_key='${key}'`)[0].id;
  db.runMutatingSqlWithParams("INSERT INTO titles(platform,title_id,name,sort_name) VALUES ('ps5','PPSA03003','Ratchet','Ratchet')", {});
  db.runMutatingSqlWithParams("INSERT INTO titles(platform,title_id,name,sort_name) VALUES ('ps5','PPSA04004','Spider-Man','Spider-Man')", {});
  const tid = id => db.runQuery(`SELECT id FROM titles WHERE title_id='${id}'`)[0].id;
  const install = (titleId, volumeKey, remote, state = 'observed') => db.runMutatingSqlWithParams(
    "INSERT INTO console_installs(title_id,console_profile_id,volume_id,remote_location_key,install_state,last_seen_at) VALUES (@t,'ps5-main',@v,@r,@s,1700000100000)",
    { t: tid(titleId), v: vol(volumeKey), r: remote, s: state });
  install('PPSA03003', 'legacy:user/app', 'legacy:/user/app/PPSA03003');
  install('PPSA04004', 'legacy:user/app', 'legacy:/user/app/PPSA04004', 'absent');
  install('PPSA04004', 'legacy:mnt/usb0', 'legacy:/mnt/usb0/user/app/PPSA04004');
  install('PPSA03003', 'legacy:mnt/sandbox', 'legacy:/mnt/sandbox/PPSA03003-app0');

  const service = createPs5DrivesService({ storageInventory, getConsoleContext: () => ({ id: 'ps5-main', revision: 1 }) });
  const { drives } = service.overview();
  const internal = drives.find(d => d.kind === 'internal' && d.deviceId == null);
  assert.ok(internal, 'the internal SSD is listed');
  assert.equal(internal.kind, 'internal');
  assert.equal(internal.deviceId, null, 'it cannot be renamed or forgotten');
  assert.deepEqual(internal.games.map(g => g.titleId), ['PPSA03003'], 'absent installs and sandbox mounts stay out');
  const usbB = drives.find(d => d.label === 'USB Drive B (2TB)');
  assert.deepEqual(usbB.games.map(g => g.titleId), ['PPSA04004'], 'external installs join the drive mounted at their path');
});

test('an older record of the same external disk is not shown as a second, disconnected drive', async t => {
  const { storageInventory } = await setup(t);
  const service = createPs5DrivesService({ storageInventory, getConsoleContext: () => ({ id: 'ps5-main', revision: 1 }) });
  // Make the historical USB A look like the connected USB B: same mount, same size.
  db.runMutatingSqlWithParams("UPDATE storage_volumes SET capacity_bytes=2000e9 WHERE stable_volume_key='usb-a'", {});
  const labels = service.overview().drives.map(d => d.label);
  assert.ok(!labels.includes('USB Drive A (4TB)'));
  assert.ok(labels.includes('USB Drive B (2TB)'));
});

test('a USB drive named after its raw serial is shown by its size instead', async t => {
  const { storageInventory } = await setup(t);
  const service = createPs5DrivesService({ storageInventory, getConsoleContext: () => ({ id: 'ps5-main', revision: 1 }) });
  db.runMutatingSqlWithParams("UPDATE storage_devices SET display_name='USB · C21792EEG61866500014' WHERE stable_fingerprint='usb-drive-a'", {});
  const drive = service.overview().drives.find(d => d.stableFingerprint === 'usb-drive-a');
  assert.ok(drive, 'the drive is listed');
  assert.match(drive.label, /^USB(-schijf| drive) · 4\.0 TB$/);
});
