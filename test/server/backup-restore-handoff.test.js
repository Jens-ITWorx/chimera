'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const model = require('../../renderer/modules/protection-model');
function fixture(platform = 'ps5') {
  const title = { game_id: platform === 'ps5' ? 'PPSA00001' : 'CUSA00001', localCopies: [
    { id: 1, deviceId: 1, relativePath: '/fixture/first', copyType: 'folder', availabilityState: 'available' },
    { id: 2, deviceId: 2, relativePath: '/fixture/selected', copyType: 'folder', sizeBytes: 512, availabilityState: 'available' },
  ] };
  const selected = model.flatten([title])[1]; const calls = []; const state = {};
  const source = fs.readFileSync(path.join(__dirname, '../../src/renderer/backups.js'), 'utf8').match(/async function reviewBackupCopy\(copy\) \{[\s\S]*?\n\}/)[0];
  const review = vm.runInNewContext(`(${source})`, { state, protectionText: (_, fallback) => fallback,
    window: { ChimeraModuleLoader: { ensureForPage: async page => calls.push(['load', page]) }, pork: { listLibraryTitles: async () => ({ items: [title] }) }, chimeraLibraryModel: { items: packet => packet.items }, chimeraProtectionModel: model },
    openPs5NativePackageWorkspace: async source => calls.push(['ps5-review', source]),
    openPs4PackageWorkspace: async source => calls.push(['ps4-review', source]),
  });
  return { title, selected, calls, state, review };
}
test('second selected copy reaches guarded preparation without selecting a legacy first backup or executing writes', async () => {
  for (const platform of ['ps4', 'ps5']) {
    const f = fixture(platform); const source = await f.review(f.selected);
    assert.equal(source.localCopyId, '2'); assert.equal(source.sourcePath, '/fixture/selected'); assert.equal(source.sizeBytes, 512);
    assert.deepEqual(f.calls.map(call => call[0]), ['load', `${platform}-review`]);
    assert.equal(f.state.currentGame, f.title);
    assert.equal(f.state.protectionRestoreTarget.copyId, '2');
  }
});
test('changed, disappeared, damaged and unsupported selected copies fail before any workspace action', async () => {
  for (const change of [f => f.title.localCopies.pop(), f => { f.title.localCopies[1].relativePath = '/fixture/replaced'; }, f => { f.selected = { ...f.selected, missing: true }; }, f => { f.title.localCopies[1].copyType = 'image'; }]) {
    const f = fixture(); change(f); await assert.rejects(f.review(f.selected));
    assert.equal(f.calls.filter(call => call[0].endsWith('-review')).length, 0);
  }
});

test('PS5 workspace refresh preserves explicit source over a historical staged capture', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/renderer/modal.js'), 'utf8');
  const functions = ['ps5SourcesFromStagedJob', 'syncPs5WorkspaceSource'].map(name => source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0]).join('\n');
  const input = { value: '/fixture/selected' };
  const context = vm.createContext({ $: () => input });
  vm.runInContext(`let ps5Sources = [{componentType:'base',sourcePath:'/fixture/selected'}]; ${functions}`, context);
  context.jobs = [{ status: 'staged', stagedPath: '/fixture/old', manifest: { components: [{ id: 'base', type: 'base', packageBuild: { supported: true } }] } }];
  vm.runInContext('syncPs5WorkspaceSource(jobs)', context);
  assert.equal(input.value, '/fixture/selected');
  assert.match(source, /if \(selectedSource\?\.sourcePath\) ps5Sources =/);
});
