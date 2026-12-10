'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPs5DrivesService } = require('../../src/services/ps5-drives-service');
const { createStorageInventoryService } = require('../../src/services/storage-inventory-service');

function fixture() {
  let profile = { id: 'a', revision: 1 }, renamed = 0, collision = false, lostReply = false, moved = false;
  const queued = [], mutations = [];
  const device = (id, consoleProfileId, state, mountPath) => ({
    id, scope: 'console', consoleProfileId, availabilityState: state,
    stableFingerprint: 'drive-' + id, displayName: 'Drive ' + id, deviceType: 'usb',
    volumes: [{ id, availabilityState: state, mountPath, capacityBytes: 10000, freeBytes: 5000 }],
  });
  const devices = [
    device(1, 'a', 'available', '/fixture/source'),
    device(2, 'a', 'available', '/fixture/target'),
    device(3, 'b', 'available', '/fixture/other'),
    device(4, 'a', 'unknown', '/fixture/unknown'),
    device(5, 'a', 'unavailable', '/fixture/history'),
  ];
  const storageInventory = {
    list: () => ({ devices }),
    locateTitles: () => ({ records: [
      { locationKind: 'console-install', consoleProfileId: 'a', titleId: 'PPSA02002', titleName: 'Fixture game', installState: 'installed', volumeId: 1, relativePath: '/fixture/source/games/PPSA02002' },
      { locationKind: 'console-install', consoleProfileId: 'b', titleId: 'PPSA02003', titleName: 'Other profile', installState: 'installed', volumeId: 1, relativePath: '/fixture/source/games/PPSA02003' },
    ] }),
    forgetDevice: input => { mutations.push(input); return { removed: true }; },
    setFriendlyLabel: input => { mutations.push(input); return input; },
  };
  const ftp = {
    isConnected: () => true,
    listEntries: async remote => remote === '/fixture/source/games'
      ? (moved ? [] : [{ name: 'PPSA02002', isDirectory: true }])
      : ((collision || moved) ? [{ name: 'PPSA02002', isDirectory: true }] : []),
    renameRemote: async () => { renamed++; moved = true; if (lostReply) throw Error('reply lost'); },
  };
  const service = createPs5DrivesService({ storageInventory, ftp, getConsoleContext: () => profile,
    queueTransfer: (type, options, runner) => { queued.push({ type, options, runner }); return { jobId: 'move-1' }; },
  });
  const request = { titleId: 'PPSA02002', sourceVolumeId: 1, targetVolumeId: 2 };
  return { service, ftp, queued, mutations, request, setProfile: value => { profile = value; }, collide: () => { collision = true; }, loseReply: () => { lostReply = true; }, renamed: () => renamed };
}

test('drive overview is profile-bound and distinguishes unknown from disconnected', () => {
  const f = fixture(), state = f.service.overview();
  assert.equal(state.connectedCount, 2);
  assert.equal(state.unknownCount, 1);
  assert.equal(state.historicalCount, 1);
  assert.equal(state.drives.find(d => d.deviceId === 3), undefined);
  assert.equal(state.drives.find(d => d.deviceId === 4).canForget, false);
  assert.equal(state.drives.find(d => d.deviceId === 5).canForget, true);
  assert.deepEqual(state.drives.find(d => d.deviceId === 1).games.map(g => g.titleId), ['PPSA02002']);
  assert.throws(() => f.service.forgetDrive({ deviceId: 3 }), { code: 'DRIVE_PROFILE_MISMATCH' });
  assert.throws(() => f.service.renameDrive({ deviceId: 3, label: 'No' }), { code: 'DRIVE_PROFILE_MISMATCH' });
  assert.equal(f.mutations.length, 0);
});

test('queued move refuses an intervening console profile change', async () => {
  const f = fixture();
  await f.service.moveGame(f.request);
  f.setProfile({ id: 'b', revision: 2 });
  await assert.rejects(() => f.queued[0].runner({ client: f.ftp }), { code: 'DRIVE_PROFILE_MISMATCH' });
  assert.equal(f.renamed(), 0);
});

test('queued move refuses destination collision without touching the source', async () => {
  const f = fixture();
  await f.service.moveGame(f.request);
  f.collide();
  await assert.rejects(() => f.queued[0].runner({ client: f.ftp }), { code: 'DRIVE_MOVE_COLLISION' });
  assert.equal(f.renamed(), 0);
});

test('rename is executed once and independently read back', async () => {
  const f = fixture();
  const result = await f.service.moveGame(f.request);
  assert.equal(result.queued, true);
  assert.equal(f.queued[0].options.maxAttempts, 1);
  assert.equal(f.queued[0].options.descriptor, undefined);
  assert.equal((await f.queued[0].runner({ client: f.ftp })).state, 'moved');
  assert.equal(f.renamed(), 1);
});

test('lost rename reply is an uncertain outcome, not a replayable transfer', async () => {
  const f = fixture();
  await f.service.moveGame(f.request);
  f.loseReply();
  await assert.rejects(() => f.queued[0].runner({ client: f.ftp }), { code: 'DRIVE_MOVE_OUTCOME_UNKNOWN' });
  assert.equal(f.renamed(), 1);
});

test('forget history refuses server devices, unknown devices and local copy records', () => {
  const writes = [];
  const row = (id, scope, state) => ({
    device_id: id, scope, console_profile_id: 'a', stable_fingerprint: 'dev-' + id,
    device_availability_state: state, volume_id: id, volume_availability_state: state,
  });
  const db = {
    runQuery: sql => sql.includes('UNION ALL')
      ? [{ location_kind: 'local-copy', copy_id: 7, device_id: 3, volume_id: 3, title_id: 'PPSA02002' }]
      : [row(1, 'server', 'unavailable'), row(2, 'console', 'unknown'), row(3, 'console', 'unavailable')],
    runMutatingSqlWithParams: (...args) => writes.push(args),
    runInTransaction: action => action(),
  };
  const service = createStorageInventoryService({ db });
  assert.throws(() => service.forgetDevice({ deviceId: 1 }), { code: 'STORAGE_DEVICE_UNKNOWN' });
  assert.throws(() => service.forgetDevice({ deviceId: 2 }), { code: 'STORAGE_DEVICE_CONNECTED' });
  assert.throws(() => service.forgetDevice({ deviceId: 3 }), { code: 'STORAGE_DEVICE_LOCAL_COPIES' });
  assert.equal(writes.length, 0);
});
