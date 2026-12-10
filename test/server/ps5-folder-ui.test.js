'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
test('compact production modal preserves all classic-script global bindings', async () => {
  const acorn = require('acorn'), source = fs.readFileSync('src/renderer/modal.js', 'utf8');
  const globals = code => acorn.parse(code, { ecmaVersion: 'latest' }).body.flatMap(node => node.type === 'FunctionDeclaration' ? [node.id.name]
    : node.type === 'VariableDeclaration' ? node.declarations.map(item => item.id.name).filter(Boolean) : []).sort();
  assert.deepEqual(globals(await require('../../scripts/build-modal').buildModal()), globals(source));
});
function fixture() {
  const source = fs.readFileSync('src/renderer/modal.js', 'utf8');
  const nodes = new Map(), calls = [];
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', dataset: {}, setAttribute() {}, querySelector() { return this; }, addEventListener(name, handler) { this[name] = handler; } });
    return nodes.get(id);
  };
  const pork = new Proxy({
    setSettings: async () => { calls.push('settings'); },
    ps5FakelibList: async () => [],
    ps5NativeFolderPrepare: async input => { calls.push(['prepare', input]); return { id: 'job', status: 'package_ready', components: [] }; },
    ps5NativeFolderConvert: async input => { calls.push(['convert', input]); return { id: 'job', status: 'analyzing', continuation: { state: 'awaiting_analysis' } }; },
    ps5NativeFolderStart: async input => { calls.push(['start', input]); return { id: 'job', status: 'queued' }; },
  }, { get(target, name) { if (!(name in target)) throw new Error(`Unexpected API: ${String(name)}`); return target[name]; } });
  const context = vm.createContext({ $, window: { t: key => key, pork }, fmt: String, escHtml: String,
    refreshPs5PackageWorkspace: async () => { calls.push('refresh'); }, monitorPs5NativePackageBuild: async id => { calls.push(['observe', id]); } });
  vm.runInContext(source.slice(source.indexOf('let ps5FolderState ='), source.indexOf('const ps5Control =')), context);
  vm.runInContext("ps5FolderState = { titleId: 'PPSA01234', sources: [{copyId:'7',sourceKey:'reviewed-key'}], sourceKey:'reviewed-key', job:null, busy:false };", context);
  return { $, pork, context, calls, current: () => vm.runInContext('ps5FolderState', context) };
}
test('checking a folder never builds or touches a console; only the explicit create action schedules the reviewed job', async () => {
  const f = fixture();
  vm.runInContext('renderPs5Folder()', f.context);
  assert.equal(f.$('ps5-folder-review').hidden, false);
  assert.equal(f.$('ps5-folder-build').hidden, true);
  await f.$('ps5-folder-review').click();
  assert.equal(f.$('ps5-folder-review').hidden, true);
  assert.equal(f.$('ps5-folder-build').hidden, false);
  assert.equal(f.current().job.status, 'package_ready');
  assert.deepEqual(f.calls.map(item => Array.isArray(item) ? item[0] : item), ['settings', 'prepare', 'refresh']);
  await f.$('ps5-folder-build').click();
  const start = f.calls.find(item => item[0] === 'start')[1];
  assert.equal(start.copyId, '7'); assert.equal(start.sourceKey, 'reviewed-key'); assert.equal(start.jobId, 'job');
  assert.equal(f.current().job.status, 'queued'); assert.equal(f.$('ps5-folder-build').disabled, true);
  assert.deepEqual(f.calls.at(-1), ['observe', 'job']);
});

test('Create PKG requests a guarded server continuation for the selected folder in one click', async () => {
  const f = fixture();
  await f.$('ps5-folder-convert').click();
  assert.equal(f.calls[1][0], 'convert');
  assert.equal(f.calls[1][1].sourceKey, 'reviewed-key');
  assert.deepEqual(f.calls.at(-1), ['observe', 'job']);
  assert.equal(f.$('ps5-folder-convert').disabled, true);
  assert.equal(f.$('ps5-folder-build').hidden, true);
});
test('a late analysis cannot attach to another selected folder or repaint its status', async () => {
  const f = fixture(); let release;
  f.pork.ps5NativeFolderPrepare = () => new Promise(resolve => { release = resolve; });
  const pending = f.$('ps5-folder-review').click();
  for (let attempt = 0; !release && attempt < 100; attempt++) await new Promise(setImmediate);
  assert.ok(release, 'the reviewed source must reach the analysis adapter');
  f.$('ps5-folder-source').value = '8'; f.$('ps5-folder-source').change();
  assert.equal(f.current().sourceKey, 'reviewed-key', 'active analysis locks its source selector');
  vm.runInContext("ps5FolderState = { ...ps5FolderState, sourceKey: '8', job: null, busy: false };", f.context);
  release({ id: 'old-job', status: 'package_ready' }); await pending;
  assert.equal(f.current().sourceKey, '8'); assert.equal(f.current().job, null);
  assert.equal(f.calls.includes('refresh'), false);
});

test('two variants from the same copy select and prepare only the chosen source key', async () => {
  const f = fixture();
  vm.runInContext("ps5FolderState.sources.push({copyId:'7',sourceKey:'second-variant'});", f.context);
  f.$('ps5-folder-source').value = 'second-variant'; f.$('ps5-folder-source').change();
  await f.$('ps5-folder-review').click();
  const prepared = f.calls.find(item => item[0] === 'prepare')[1];
  assert.equal(prepared.copyId, '7'); assert.equal(prepared.sourceKey, 'second-variant');
});
test('choosing a backport invalidates an old review and sends the explicit optional selection', async () => {
  const f = fixture();
  vm.runInContext("ps5FolderState.job={id:'old',status:'package_ready'};ps5FolderState.sources[0].backports=[{key:'patch-key',label:'Release backport',version:'01.000.000'}];", f.context);
  f.$('ps5-folder-backport').value = 'patch-key';
  f.$('ps5-folder-include-backport').checked = true; f.$('ps5-folder-include-backport').change();
  assert.equal(f.current().job, null); assert.equal(f.$('ps5-folder-build').disabled, true);
  await f.$('ps5-folder-review').click();
  assert.equal(f.calls.find(item => item[0] === 'prepare')[1].backportKey, 'patch-key');
});

test('an unchecked detected backport does not enter the build request', async () => {
  const f = fixture();
  vm.runInContext("ps5FolderState.backportKey='patch-key';ps5FolderState.sources[0].backports=[{key:'patch-key',label:'Release backport',version:'01.000.000'}];", f.context);
  f.$('ps5-folder-backport').value = 'patch-key';
  f.$('ps5-folder-include-backport').checked = false; f.$('ps5-folder-include-backport').change();
  await f.$('ps5-folder-convert').click();
  assert.equal(f.calls.find(item => item[0] === 'convert')[1].backportKey, undefined);
});

test('opening a copy with multiple variants never implicitly selects its first application', async () => {
  const source = fs.readFileSync('src/renderer/modal.js', 'utf8'), nodes = new Map();
  const node = id => { if (!nodes.has(id)) nodes.set(id, { hidden: false, value: '', dataset: {}, options: [], querySelector() { return this; }, setAttribute() {}, closest() { return this; }, focus() {} }); return nodes.get(id); };
  const variants = [{ copyId: '7', sourceKey: 'version-one', label: 'Release one' }, { copyId: '7', sourceKey: 'version-two', label: 'Release two' }];
  const context = vm.createContext({ $: node, state: { currentGame: { game_id: 'PPSA01234' } }, modalRevision: 0, ps5CaptureGeneration: 0,
    isPs5NativeWorkspaceTitle: () => true, ps5CaptureWorkspaceCurrent: () => () => true, syncPs5PackageIntent() {}, renderPs5Folder() {},
    ps5Text: String, ps5FolderText: String, escHtml: String, openAccessibleDialog() {}, refreshPs5PackageWorkspace: async () => {},
    window: { t: String, ChimeraModuleLoader: { ensureForPage: async () => {} }, pork: { ps5NativeFolderSources: async () => variants, listBackups: async () => [] } } });
  vm.runInContext(source.match(/async function openPs5NativePackageWorkspace\([^\n]+\) \{[\s\S]*?\n\}/)[0], context);
  await context.openPs5NativePackageWorkspace({ intent: 'build', localCopyId: 7 });
  assert.equal(node('ps5-folder-source').value, '');
  assert.match(node('ps5-folder-source').innerHTML, /value="version-one"/);
  assert.match(node('ps5-folder-source').innerHTML, /value="version-two"/);
});


test('Library Install opens native PS5 package selection without legacy PFS or a folder backup', async () => {
  const source = fs.readFileSync('src/renderer/modal.js', 'utf8'); const calls = [];
  const game = { id: 77, game_id: 'PPSA01234', localCopies: [{copyType:'package-set'}] };
  const context = vm.createContext({ modalRevision: 0, state: {}, window: { chimeraLibraryModel: { items: x => x }, pork: {
    listLibraryTitles: async () => [game], getSettings: async () => { throw new Error('PS5 install should not request legacy settings'); },
  } }, isPs5NativeWorkspaceTitle: id => /^PPS[AB]/.test(id),
  openPs5NativePackageWorkspace: async input => calls.push(input), $: () => { throw new Error('legacy PFS surface must not open'); } });
  vm.runInContext(source.match(/async function openInstallModal\([^\n]+\) \{[\s\S]*?\n\}/)[0], context);
  await context.openInstallModal(game.game_id, 'pfs', 501);
  assert.equal(context.state.currentGame, game); assert.equal(calls.length, 1);
  assert.equal(calls[0].intent, 'install'); assert.equal(calls[0].packageSetId, 501);
  await context.openInstallModal(game.game_id, 'ffpfsc'); assert.equal(calls.at(-1).intent, 'install');
});

test('package-only install needs no game folder or backup and hides conversion and research activity', async () => {
  const source = fs.readFileSync('src/renderer/modal.js', 'utf8'), nodes = new Map();
  const node = id => { if (!nodes.has(id)) nodes.set(id, { hidden: false, value: '', dataset: {}, options: [], setAttribute() {}, querySelector() { return this; }, closest() { return this; }, focus() { this.focused = true; } }); return nodes.get(id); };
  const game = { id: 1, game_id: 'PPSA01234', localCopies: [{ copyType: 'package-set', relativePath: 'base.pkg', availabilityState: 'available', volume: { mountPath: '/storage' } }] };
  const context = vm.createContext({ $: node, state: { currentGame: game }, modalRevision:0, ps5CaptureGeneration: 0, isPs5NativeWorkspaceTitle: () => true,
    ps5CaptureWorkspaceCurrent: () => () => true, renderPs5Folder() {}, ps5Text: String, ps5FolderText: String, escHtml: String, openAccessibleDialog() {},
    window: { t: String, ChimeraModuleLoader:{ensureForPage:async key=>assert.ok(['ps5-install-progress','ps5-package-controls'].includes(key))}, chimeraTitleWorkspace: require('../../renderer/modules/title-workspace'), pork: new Proxy({}, { get() { throw new Error('install must not analyze folders or start a console action'); } }) },
    refreshPs5PackageWorkspace: async () => { node('ps5-native-package-set').value = '18'; node('ps5-native-package-set').options = [{ value: '18' }]; } });
  for (const name of ['syncPs5PackageIntent', 'openPs5NativePackageWorkspace']) vm.runInContext(source.match(new RegExp(`(?:async )?function ${name}\\([^\\n]+\\) \\{[\\s\\S]*?\\n\\}`))[0], context);
  await context.openPs5NativePackageWorkspace();
  assert.equal(node('ps5-folder-conversion').hidden, true);
  assert.equal(node('ps5-native-package-jobs').hidden, true);
  assert.equal(node('ps5-fpkg-guided-progress').hidden, true);
  assert.equal(node('ps5-native-packages-title').textContent, 'install');
  assert.equal(node('ps5-native-package-set').focused, true); assert.equal(node('ps5-native-package-set').value, '18');
  context.window.pork = { ps5NativeFolderSources: async () => [], listBackups: async () => [] };
  await context.openPs5NativePackageWorkspace({ intent: 'build' });
  assert.equal(node('ps5-folder-conversion').hidden, false);
  assert.equal(context.ps5FolderState.explicitBuild, true, 'old package evidence must not switch a Create request to Install');
});

test('existing package installation uses its preflight independently of builder settings', () => {
  const source = fs.readFileSync('src/renderer/modal.js', 'utf8');
  const steps = vm.runInNewContext(`(${source.match(/function ps5FpkgGuidedSteps\([^\n]+\) \{[\s\S]*?\n\}/)[0]})`);
  for (const builderKind of ['ps5upload-plaintext', 'libprospero']) {
    const result = steps({ sets: 1, installOnly: true, builderKind, builderAvailable: false, consoleConfigured: false });
    assert.equal(result.next.step, 'install'); assert.equal(result.next.action, 'ps5-native-package-restore');
  }
  assert.equal(steps({ sets: 1, builderKind: 'ps5upload-plaintext', consoleConfigured: false }).next.step, 'consoleNotReady');
  const unverified = steps({ sets: 0, installOnly: true, unverified: true });
  assert.equal(unverified.next.step, 'verifyPackage'); assert.equal(unverified.next.action, null);
});


test('a late library install lookup cannot open a different title after close or navigation', async () => {
  const source = fs.readFileSync('src/renderer/modal.js','utf8'); let release; const calls=[];
  const context=vm.createContext({modalRevision:0,state:{},window:{chimeraLibraryModel:{items:x=>x},pork:{listLibraryTitles:()=>new Promise(r=>release=r),getSettings:async()=>({})}},isPs5NativeWorkspaceTitle:()=>true,openPs5NativePackageWorkspace:x=>calls.push(x)});
  vm.runInContext(source.match(/async function openInstallModal\([^\n]+\) \{[\s\S]*?\n\}/)[0],context);
  const pending=context.openInstallModal('PPSA01234','pkg',501);context.modalRevision++;
  release([{id:1,game_id:'PPSA01234'}]);await pending;assert.equal(calls.length,0);
});

test('an exact library package selection never falls back to another package version', async () => {
  const source=fs.readFileSync('src/renderer/modal.js','utf8');
  for (const [requested, disappear] of [[501,false],[502,false],[501,true]]) {
    let refreshes=0;
    const nodes=new Map(), statuses=[];
    const node=id=>{if(!nodes.has(id))nodes.set(id,{value:'',options:[],dataset:{},querySelector(){return this;},closest(){return this;},setAttribute(){},focus(){this.focused=true;}});return nodes.get(id);};
    const context=vm.createContext({$:node,modalRevision:0,ps5CaptureGeneration:0,state:{currentGame:{id:1,game_id:'PPSA01234'}},isPs5NativeWorkspaceTitle:()=>true,
      ps5CaptureWorkspaceCurrent:()=>()=>true,syncPs5PackageIntent(){},renderPs5Folder(){},ps5Text:x=>x,ps5FolderText:x=>x,escHtml:String,openAccessibleDialog(){},
      window:{t:x=>x,ChimeraModuleLoader:{ensureForPage:async key=>assert.ok(['ps5-install-progress','ps5-package-controls'].includes(key))},pork:{ps5NativeFolderSources:async()=>[],listBackups:async()=>[]}},
      refreshPs5PackageWorkspace:async selected=>{refreshes++;assert.equal(selected,requested);const id=disappear?'502':'501';node('ps5-native-package-set').options=[{value:id}];node('ps5-native-package-set').value=id;},
      ps5InstallId:'other-version-operation',renderPs5RestoreQualification:value=>{assert.equal(value,null);context.ps5InstallId=null;node('ps5-native-package-launch').disabled=true;},setPs5Status:(text,status)=>statuses.push([text,status])});
    vm.runInContext(source.match(/async function openPs5NativePackageWorkspace\([^\n]+\) \{[\s\S]*?\n\}/)[0],context);
    await context.openPs5NativePackageWorkspace({intent:'install',packageSetId:requested});
    assert.equal(refreshes,1);
    assert.equal(node('ps5-folder-console').open,true);assert.equal(node('ps5-native-package-set').focused,true);
    if(requested===502||disappear){assert.equal(node('ps5-native-package-set').value,'');assert.equal(node('ps5-native-package-restore').disabled,true);assert.equal(statuses.at(-1)[1],'blocked');assert.equal(context.ps5InstallId,null);assert.equal(node('ps5-native-package-launch').disabled,true);}
    else assert.equal(node('ps5-native-package-set').value,'501');
  }
});

test('a verification result arriving after title navigation never opens an installation workspace', async () => {
  const source=fs.readFileSync('src/renderer/modal.js','utf8');let handler,release;const opened=[];
  const button={dataset:{ps5PackageCopy:'8'},textContent:'Verify'};
  const game={game_id:'PPSA01234',packages:[{copyId:8,path:'/fixture/owned.pkg'}]};
  const context=vm.createContext({modalRevision:1,state:{currentGame:game},$:()=>({addEventListener:(_name,fn)=>handler=fn}),window:{t:x=>x,pork:{ps5NativePackageImportFile:()=>new Promise(r=>release=r)}},toastError:assert.fail,openInstallModal:(...args)=>opened.push(args)});
  vm.runInContext(source.slice(source.indexOf('async function openLibraryPackage('),source.indexOf("$('btn-modal-install').addEventListener")),context);
  const pending=handler({target:{closest:()=>button}});context.modalRevision++;context.state.currentGame={game_id:'PPSA99999'};
  release({registration:{packageSetId:501}});await pending;assert.equal(opened.length,0);assert.equal(button.disabled,false);
});

test('large package verification joins one request and opens review for that registered set', async () => {
  const source = fs.readFileSync('src/renderer/modal.js', 'utf8');
  const button = { dataset: { ps5PackageCopy: '8' }, textContent: 'Verify' };
  const game = { id: 71, game_id: 'PPSA01234', packages: [{ copyId: 8, path: '/fixture/owned.pkg' }] };
  const requests = [], opened = [];
  const requestId = '31c19f41-e1bd-4763-bd90-af69860e0773';
  const context = vm.createContext({ modalRevision: 1, state: { currentGame: game }, window: {
    t: String, crypto: { randomUUID: () => requestId }, pork: { ps5NativePackageImportFile: async input => {
      requests.push(input); return requests.length === 1 ? { pending: true, requestId } : { registration: { packageSetId: 501 } };
    } },
  }, openInstallModal: (...args) => opened.push(args) });
  vm.runInContext(source.match(/async function openLibraryPackage\([^\n]+\) \{[\s\S]*?\n\}/)[0], context);
  await context.openLibraryPackage({ target: { closest: () => button } });
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.equal(requests[0].requestId, requestId);
  assert.deepEqual(opened, [[game.game_id, 'pkg', 501, game.id, true]]);
  assert.equal(button.disabled, false);
});


test('PS5 conversion uses explicit build intent even with legacy pkg preference', async () => {
  const source=fs.readFileSync('src/renderer/games.js','utf8');
  const handler=source.slice(source.indexOf('const handleLibraryClick ='),source.indexOf('tbody.onclick = handleLibraryClick'));
  const calls=[];
  const context=vm.createContext({window:{pork:{getSettings:async()=>({gameConversionMode:'pkg'})}},openInstallModal:async(...args)=>calls.push(args)});
  vm.runInContext(handler+'globalThis.handle=handleLibraryClick;',context);
  const row = { dataset: { titlePk: '42' } };
  const button = { dataset: { action: 'convert', id: 'PPSA01234' }, closest: () => row };
  await context.handle({target:{closest:()=>button}});
  assert.deepEqual(calls, [['PPSA01234', 'build', null, '42']]);
});


test('an unavailable folder remains visible with its bounded diagnostic and cannot be built',()=>{
 const f=fixture();
 vm.runInContext("ps5FolderState={titleId:'PPSA01234',sources:[],rejectedSources:[{label:'Fixture game',reason:'layout'}],copyId:'',busy:false};renderPs5Folder();",f.context);
 assert.equal(f.$('ps5-folder-review').disabled,true);assert.equal(f.$('ps5-folder-build').disabled,true);
 assert.equal(f.$('ps5-folder-issues').hidden,false);assert.match(f.$('ps5-folder-issues').innerHTML,/Fixture game/);assert.match(f.$('ps5-folder-issues').innerHTML,/ps5Folder.source.layout/);
 assert.equal(f.calls.length,0);
});


test('a transient analysis polling failure clears the monitor so Refresh can reconnect',async()=>{
 const source=fs.readFileSync('src/renderer/modal.js','utf8');let reads=0;const statuses=[];
 const context=vm.createContext({ps5FolderState:null,plainTransportError:String,ps5FolderText:String,ps5CaptureGeneration:1,ps5BuildMonitor:null,setTimeout:fn=>fn(),window:{pork:{ps5NativePackageJob:async()=>{reads++;throw new Error('temporary connection failure');}}},setPs5Status:(...args)=>statuses.push(args)});
 vm.runInContext(source.match(/async function monitorPs5NativePackageBuild\([^\n]+\) \{[\s\S]*?\n\}/)[0],context);
 await context.monitorPs5NativePackageBuild('job');assert.equal(context.ps5BuildMonitor,null);
 await context.monitorPs5NativePackageBuild('job');assert.equal(reads,8);assert.equal(statuses.length,8);
});


test('hiding generic builder success never hides a subsequent source or package error',()=>{
 const source=fs.readFileSync('src/renderer/modal.js','utf8'),node={dataset:{}};
 const context=vm.createContext({$:()=>node,ps5InstallFlowCurrent:()=>false});
 vm.runInContext(source.match(/function setPs5Status[^\n]+/)[0],context);
 context.setPs5Status('','ready');assert.equal(node.hidden,true);
 context.setPs5Status('The selected package changed','blocked');assert.equal(node.hidden,false);assert.equal(node.textContent,'The selected package changed');
});


test('generated on-demand PS5 progress preserves globals and has no source drift',async()=>{
 const acorn=require('acorn'),build=require('../../scripts/build-modal');
 const generated=await build.buildPs5Progress();
 assert.equal(fs.readFileSync('renderer/modules/ps5-install-progress.js','utf8').replace(/\r\n/g,'\n'),generated);
 const globals=code=>acorn.parse(code,{ecmaVersion:'latest'}).body.filter(node=>node.type==='FunctionDeclaration').map(node=>node.id.name).sort();
 assert.deepEqual(globals(generated),globals(fs.readFileSync('src/renderer/ps5-install-progress.js','utf8')));
});

test('a game that needs newer firmware gets its one fitting backport preselected and a plain notice before building', async () => {
  const f = fixture();
  const need = { required: '11.60', console: '9.60', needsBackport: true };
  const fits = { key: 'b'.repeat(64), label: 'backports/FW 9.60', version: '01.000.000', firmware: '9.00', trust: 'fits', recommended: true };
  const unproven = { key: 'c'.repeat(64), label: 'backports/other', version: '01.000.000', firmware: null, trust: 'unproven', recommended: false };
  vm.runInContext(`ps5FolderState = { titleId: 'PPSA01234', sources: [{copyId:'7',sourceKey:'k',firmware:${JSON.stringify(need)},backports:[${JSON.stringify(fits)},${JSON.stringify(unproven)}]}], sourceKey:'', job:null, busy:false };`, f.context);
  f.$('ps5-folder-source').value = 'k'; f.$('ps5-folder-source').change();
  assert.equal(f.current().backportKey, fits.key);
  assert.equal(f.$('ps5-folder-firmware').hidden, false);
  assert.equal(f.$('ps5-folder-firmware').textContent, 'ps5Folder.firmware.withBackport');
  assert.match(f.$('ps5-folder-backport').innerHTML, /ps5Folder\.backport\.trust\.unproven/);
  await f.$('ps5-folder-review').click();
  assert.equal(f.calls.find(item => item[0] === 'prepare')[1].backportKey, fits.key);
  // The owner may still choose no backport; Chimera then warns instead of choosing again.
  f.$('ps5-folder-backport').value = ''; f.$('ps5-folder-backport').change();
  assert.equal(f.current().backportKey, ''); assert.equal(f.$('ps5-folder-firmware').textContent, 'ps5Folder.firmware.choose');
  vm.runInContext(`ps5FolderState = { titleId: 'PPSA01234', sources: [{copyId:'7',sourceKey:'k',firmware:${JSON.stringify(need)},backports:[]}], sourceKey:'', job:null, busy:false };`, f.context);
  f.$('ps5-folder-source').value = 'k'; f.$('ps5-folder-source').change();
  assert.equal(f.$('ps5-folder-firmware').textContent, 'ps5Folder.firmware.none');
});

test('make backport appears only when a game needs one and none fits, and the new one is selected afterwards', async () => {
  const f = fixture();
  const need = { required: '11.60', console: '9.60', needsBackport: true };
  const made = { key: 'd'.repeat(64), label: 'backports/FW 9.00 (Chimera)', version: '01.000.000', firmware: '9.00', trust: 'fits', recommended: true };
  let listed = [];
  const calls = [];
  vm.runInContext('window', f.context).pork = new Proxy({
    ps5NativeFolderMakeBackport: async input => { calls.push(input); listed = [made]; return { label: made.label, sdkFirmware: '9.00', fakelib: false, trust: 'created-untested' }; },
    ps5NativeFolderSources: async () => [{ copyId: '7', sourceKey: 'k', firmware: need, backports: listed }],
    ps5FakelibList: async () => [],
  }, { get(target, name) { if (!(name in target)) throw new Error(`Unexpected API: ${String(name)}`); return target[name]; } });
  vm.runInContext(`ps5FolderState = { titleId: 'PPSA01234', sources: [{copyId:'7',sourceKey:'k',firmware:${JSON.stringify(need)},backports:[]}], sourceKey:'', job:null, busy:false };`, f.context);
  f.$('ps5-folder-source').value = 'k'; f.$('ps5-folder-source').change();
  assert.equal(f.$('ps5-folder-make-backport').hidden, false);
  await f.$('ps5-folder-make-backport').click();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ titleId: 'PPSA01234', copyId: '7', sourceKey: 'k' }]);
  assert.equal(f.current().backportKey, made.key);
  assert.equal(f.$('ps5-folder-make-backport').hidden, true);
  assert.match(f.current().error, /ps5Folder\.backport\.made ps5Folder\.backport\.noFakelib/);
});

test('fakelib import shows the active set and reports a set without Agc libraries', async () => {
  const f = fixture();
  let sets = [];
  vm.runInContext('window', f.context).pork = {
    ps5FakelibList: async () => sets,
    ps5FakelibImport: async input => { sets = [{ id: 'a'.repeat(16), label: 'pack', firmware: '10.00', hasAgc: false, files: [{ name: 'libX.sprx' }], active: true }]; return { ...sets[0], path: input.sourcePath }; },
  };
  const progress = fs.readFileSync('src/renderer/ps5-install-progress.js', 'utf8');
  vm.runInContext(progress.slice(progress.indexOf("// The owner's imported fakelib set"), progress.indexOf('// The package asks for newer firmware')), f.context);
  vm.runInContext(`plainTransportError = m => m; ps5FolderState = { titleId: 'PPSA01234', sources: [{copyId:'7',sourceKey:'k',firmware:{required:'11.60',console:'9.60',needsBackport:true},backports:[]}], sourceKey:'k', job:null, busy:false };`, f.context);
  vm.runInContext('renderPs5Folder()', f.context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.$('ps5-folder-fakelib').hidden, false);
  assert.equal(f.$('ps5-folder-fakelib-state').textContent, 'ps5Folder.fakelib.none');
  f.$('ps5-folder-fakelib-path').value = '/mnt/user/games/fakelib';
  await f.$('ps5-folder-fakelib-import').click();
  assert.equal(f.$('ps5-folder-fakelib-state').textContent, 'ps5Folder.fakelib.activeNoAgc');
  assert.match(f.current().error, /ps5Folder\.fakelib\.imported ps5Folder\.fakelib\.noAgc/);
});

test('a firmware-blocked install offers backport and rebuild, then shows the new build with that backport', async () => {
  const source = fs.readFileSync('src/renderer/ps5-install-progress.js', 'utf8');
  const nodes = new Map(), $ = id => { if (!nodes.has(id)) nodes.set(id, { value: '', hidden: true, dataset: {}, open: true }); return nodes.get(id); };
  const calls = [];
  const result = { made: { label: 'backports/FW 9.00 (Chimera)' }, backport: { key: 'b'.repeat(64), label: 'backports/FW 9.00 (Chimera)', firmware: '9.00' },
    selection: { titleId: 'PPSA30490', copyId: '7', sourceKey: 'k', backportKey: 'b'.repeat(64) }, job: { id: 'job-2', status: 'analyzing' },
    sources: [{ copyId: '7', sourceKey: 'k', label: 'NAS · game', eligible: true, backports: [] }] };
  const context = vm.createContext({ $, escHtml: String, plainTransportError: m => m,
    window: { t: key => key, pork: { ps5NativeFolderBackportBuild: async input => { calls.push(['build', input]); return result; } } },
    renderPs5InstallFlow: () => calls.push('renderInstall'), renderPs5Folder: () => calls.push('renderFolder'),
    syncPs5PackageIntent: installing => calls.push(['intent', installing]), monitorPs5NativePackageBuild: id => calls.push(['monitor', id]),
    reloadPs5FolderSources: async () => true, ps5FolderText: key => key });
  vm.runInContext("let ps5InstallFlow = null, ps5FolderState = null, ps5ComponentSelection = { components: [{type:'base', version:'01.000.005'}] }; function ps5InstallFlowCurrent(flow = ps5InstallFlow) { return Boolean(flow) && flow === ps5InstallFlow; }", context);
  vm.runInContext(source.slice(source.indexOf('async function startPs5BackportRebuild'), source.indexOf("$('ps5-install-backport')")), context);
  vm.runInContext("ps5FolderState = { titleId: 'PPSA30490', sources: [], sourceKey: '', job: null, busy: false }; ps5InstallFlow = { phase: 'blocked', backportOffer: true, error: 'too new' };", context);
  await vm.runInContext('startPs5BackportRebuild()', context);
  const folder = vm.runInContext('ps5FolderState', context);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.filter(Array.isArray))), [['build', { titleId: 'PPSA30490', version: '01.000.005' }], ['intent', false], ['monitor', 'job-2']]);
  assert.equal(vm.runInContext('ps5InstallFlow', context), null);
  assert.equal(folder.backportKey, 'b'.repeat(64)); assert.equal(folder.backportRebuild, true); assert.equal(folder.job.id, 'job-2');
  assert.equal(folder.error, 'ps5Install.backport.made'); assert.equal($('ps5-folder-conversion').hidden, false);
});
