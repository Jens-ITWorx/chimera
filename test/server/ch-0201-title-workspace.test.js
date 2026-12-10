'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const workspace = require('../../renderer/modules/title-workspace');

const root = path.join(__dirname, '..', '..');
test('generated title model retains its public API and matches its readable source', async () => {
  assert.deepEqual(Object.keys(workspace).sort(), ['cheatMatch', 'mainAction', 'packageActions', 'packageEvidence', 'project', 'render']);
  assert.equal(fs.readFileSync(path.join(root, 'renderer/modules/title-workspace.js'), 'utf8').replace(/\r\n/g, '\n'), await require('../../scripts/build-modal').buildTitleWorkspace());
});

test('canonical protection result is authoritative over obsolete legacy state labels', () => {
  const title = { localCopies: [{ id: 1 }], protection: { healthy: true, distinctDeviceCount: 2 } };
  assert.equal(workspace.project(title).protectedCopy, true);
  assert.equal(workspace.project({ ...title, protection: { healthy: false, state: 'healthy' } }).protectedCopy, false);
});

test('title activity ignores scan sightings and first registration', () => {
  const model = workspace.project({ createdAt: 1000, localCopies: [
    { id: 1, lastSeenAt: 3000, detectedAt: 2000 },
    { id: 2, lastSeenAt: 4000, verifiedAt: 2500 },
  ] });
  assert.deepEqual(model.activity.map(item => item.timestamp), [new Date(2500).toISOString()]);
});

test('one canonical title projects multiple copies and confirmed installs as distinct locations', () => {
  const model = workspace.project({
    id: 'title-1',
    localCopies: [
      { id: 'copy-a', volume: { label: 'Archive A', device: { availabilityState: 'available' } }, version: { value: '1.00' } },
      { id: 'copy-b', volume: { label: 'Archive B', device: { availabilityState: 'available' } }, version: { value: '1.02' } }
    ],
    consoleInstalls: [
      { id: 'install-a', consoleName: 'Living room PS5', presenceState: 'present', version: { value: '1.02' } },
      { id: 'install-b', consoleName: 'Lab PS5', presenceState: 'unknown' }
    ],
    protection: { state: 'healthy' }
  });

  assert.equal(model.locations.length, 4);
  assert.equal(model.localCopies.length, 2);
  assert.equal(model.consoleInstalls.length, 2);
  assert.equal(model.installed, true);
  assert.deepEqual(model.badges.map(item => item.code), ['installed', 'local-copy', 'protected']);
});

test('missing drive badge is derived from device evidence without erasing the copy', () => {
  const model = workspace.project({
    id: 'title-2',
    localCopies: [{ id: 'copy-a', volume: { label: 'USB Archive', device: { availabilityState: 'disconnected' } } }],
    consoleInstalls: []
  });

  assert.equal(model.locations.length, 1);
  assert.equal(model.locations[0].missing, true);
  assert.equal(model.missingDrive, true);
  assert.ok(model.badges.some(item => item.code === 'missing-drive'));
  assert.ok(model.badges.some(item => item.code === 'needs-protection'));
});

test('actual v3 installation locations retain drive, version and unavailable evidence',()=>{
 const title={consoleInstalls:[{id:7,installState:'observed',remoteLocationKey:'/fixture/console-volume/game',installedVersion:'02.010.000',availabilityState:'available',lastSeenAt:123,
  device:{id:3,displayName:'Archive SSD',availabilityState:'unavailable'},volume:{stableVolumeKey:'fixture-volume',mountPath:'/fixture/console-volume',availabilityState:'unavailable'}}]};
 const projected=workspace.project(title),location=projected.locations[0];assert.equal(location.label,'Archive SSD');assert.equal(location.path,'/fixture/console-volume/game');assert.equal(location.version,'02.010.000');assert.equal(location.confirmed,true);assert.equal(location.missing,true);assert.equal(projected.installed,true);assert.equal(projected.missingDrive,true);assert.equal(projected.consoleInstalls.length,1);
 title.consoleInstalls[0].versionEvidence={storage:{sourcePath:'/fixture/usb/Game.ffpkg'},runtimePath:'/fixture/console-volume/game'};
 assert.equal(workspace.project(title).locations[0].path,'/fixture/usb/Game.ffpkg');
});

test('title detail exposes the required accessible tabs and responsive layout', () => {
  const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'renderer', 'styles', 'title-workspace.css'), 'utf8');
  const stateSource = fs.readFileSync(path.join(root, 'renderer', 'modules', 'state.js'), 'utf8');
  const requiredTabs = ['copies', 'packages', 'compatibility', 'saves', 'trophies', 'activity'];

  for (const tab of requiredTabs) {
    assert.match(html, new RegExp(`role="tab"[^>]+aria-controls="mpanel-${tab}"[^>]+data-mtab="${tab}"`));
    assert.match(html, new RegExp(`id="mpanel-${tab}"[^>]+role="tabpanel"`));
  }
  assert.match(html, /data-mtab="info"[^>]*>Overview/);
  assert.match(html, /data-mtab="patches"[^>]*>Updates/);
  assert.match(css, /@media\s*\(max-width:\s*680px\)/);
  assert.match(css, /grid-template-columns:\s*1fr/);
  assert.match(stateSource, /ArrowLeft/);
  assert.match(stateSource, /ArrowRight/);
  assert.match(stateSource, /Home/);
  assert.match(stateSource, /End/);
});


test('package evidence exposes registered root files and unverified scanned PKGs after source-folder removal', () => {
  const title = {game_id:'PPSA01234',localCopies:[
    {id:8,copyType:'archive',relativePath:'release/PPSA01234-base.pkg',baseVersion:'02.000.000',availabilityState:'available',volume:{mountPath:'/storage'}},
    {id:9,copyType:'archive',relativePath:'release/other.pkg',baseVersion:'01.000.000',availabilityState:'available',volume:{mountPath:'/storage'}},
    {id:10,copyType:'archive',relativePath:'old/missing.pkg',availabilityState:'missing',volume:{mountPath:'/storage'}},
  ]};
  const sets = [{id:91,platform:'ps5',manifest:{title:{titleId:title.game_id},packageFormat:{container:'FIH'}},components:[{version:'02.000.000',sha256:'1'.repeat(64),absolutePath:'/storage/release/PPSA01234-base.pkg'}]}];
  const rows = workspace.packageEvidence(title, sets);
  assert.equal(rows.length,2); assert.equal(rows[0].packageSetId,91); assert.equal(rows[0].version,'02.000.000');
  assert.equal(rows[0].path,'/storage/release/PPSA01234-base.pkg'); assert.equal(rows[0].installed,undefined);
  assert.equal(rows[1].copyId,9); assert.equal(rows[1].packageSetId,undefined);
  assert.equal(workspace.packageEvidence({...title,game_id:'PPSA99999',localCopies:[]},sets).length,0);
  assert.equal(workspace.packageEvidence({...title,localCopies:[]},[...sets,{...sets[0],id:92}]).length,1, 'same physical artifact has one library install choice');
});

test('library actions prefer available packages over source folders and never use console history as a source', () => {
  const folder = { id: 1, copyType: 'folder', availabilityState: 'available', relativePath: 'game/app0', volume: { mountPath: '/storage' } };
  const pkg = { id: 2, copyType: 'archive', availabilityState: 'available', relativePath: 'game/base.pkg', volume: { mountPath: '/storage' } };
  const title = { game_id: 'PPSA01234', localCopies: [folder], consoleInstalls: [{ installState: 'observed' }] };
  assert.equal(workspace.packageActions(title, [], [{ copyId: '1' }]).canCreate, true);
  for (const copies of [[pkg], [folder, pkg]]) {
    const result = workspace.packageActions({ ...title, localCopies: copies }, [], [{ copyId: '1' }]);
    assert.equal(result.canCreate, false); assert.equal(result.packages.length, 1); assert.equal(result.packages[0].copyId, 2);
  }
  assert.equal(workspace.packageActions({ ...title, localCopies: [] }, [], []).canCreate, false);
  for (const patch of [{ availabilityState: 'stale' }, { availabilityState: 'missing' }, { volume: { mountPath: '/storage', availabilityState: 'offline' } }])
    assert.equal(workspace.packageActions({ ...title, localCopies: [{ ...pkg, ...patch }] }, [], []).packages.length, 0);
  const set = { id: 18, platform: 'ps5', manifest: { title: { titleId: title.game_id }, packageFormat: { container: 'FIH' } }, components: [{ absolutePath: '/storage/game/base.pkg', sha256: '1'.repeat(64) }] };
  const damaged = workspace.packageActions({ ...title, localCopies: [folder, { ...pkg, integrityState: 'corrupt' }] }, [set], [{ copyId: '1' }]);
  assert.equal(damaged.hasPackage, true); assert.equal(damaged.canCreate, false, 'a detected file must never trigger an overwrite/rebuild');
  assert.equal(damaged.packages[0].packageSetId, null); assert.equal(damaged.packages[0].copyId, 2, 'damage requires explicit verification before installation');
});

test('legacy console paths have useful location labels without inventing a physical drive',()=>{
  const raw={installState:'observed',remoteLocationKey:'legacy:/mnt/ext0/user/app/CUSA00021',device:{displayName:'Legacy legacy:mnt',identityKind:'unknown'}};
  const location=workspace.project({consoleInstalls:[raw]}).locations[0];
  assert.equal(location.label,'PS5 · /mnt/ext0');assert.equal(location.identityUnproven,true);
  assert.equal(location.path,raw.remoteLocationKey);assert.equal(raw.device.identityKind,'unknown');
  assert.equal(workspace.project({consoleInstalls:[{...raw,device:{...raw.device,label:'My archive'}}]}).locations[0].label,'My archive');
  assert.equal(workspace.project({consoleInstalls:[{...raw,device:{...raw.device,label:'Legacy legacy:my chosen name'}}]}).locations[0].label,'Legacy legacy:my chosen name');
  assert.equal(workspace.project({localCopies:[{...raw,path:'/mnt/ext0/example'}]}).locations[0].label,'Legacy legacy:mnt');
});


test('opaque package-set metadata cannot suppress an available conversion folder',()=>{
 const title={game_id:'PPSA01234',localCopies:[{copyType:'package-set',relativePath:'old',volume:{mountPath:'/storage'}},{copyType:'folder',relativePath:'game',volume:{mountPath:'/storage'}}]};
 const result=workspace.packageActions(title,[],[{copyId:'2'}]);
 assert.equal(result.hasPackage,false);assert.equal(result.canCreate,true);
});


test('registered package-set root files retain the library install action without loaded catalog',()=>{
 const title={game_id:'PPSA01234',localCopies:[{id:18,copyType:'package-set',relativePath:'game/base.pkg',availabilityState:'available',volume:{mountPath:'/storage'}}]};
 const actions=workspace.packageActions(title);
 assert.equal(actions.hasPackage,true);assert.equal(actions.canCreate,false);assert.equal(actions.packages.length,1);assert.equal(actions.packages[0].copyId,18);
 assert.equal(actions.packages[0].packageSetId,undefined,'catalog verification still required');
});

test('a present library copy counts as the backup, as on the game card', () => {
  const model = workspace.project({
    id: 'title-3',
    localCopies: [{ id: 'copy-a', availabilityState: 'available', volume: { label: 'Games', device: { availabilityState: 'available' } } }],
    consoleInstalls: [{ id: 'install-a', installState: 'observed', presenceState: 'present' }],
    protection: { healthy: false, status: 'degraded' }
  });
  assert.ok(model.badges.some(item => item.code === 'local-copy'));
  assert.ok(!model.badges.some(item => item.code === 'needs-protection'));
});
