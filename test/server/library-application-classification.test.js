'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const db = require('../../src/database');
test('applications are excluded before library paging and counts while operational lookup retains their evidence', async t => {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-game-classes-')); t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
 db.configure({ dataDir: root, logger: { info() {}, warn() {}, error() {} } }); await db.initialize();
 for (const [id, name] of [['PPSA50011', 'PS5X360'], ['PPSA01234', 'YouTube'], ['CUSA01234', 'Netflix™'], ['FAKE00000', 'websrv Homebrew Launcher reference'], ['CUSA90002', 'Patch Installer'], ['PPSB01234', 'A future game'], ['PPSA04567', 'YouTube Warriors']]) {
   db.runMutatingSqlWithParams('INSERT INTO titles(platform,title_id,name,sort_name) VALUES (@platform,@id,@name,@name)', { id, name, platform: id.startsWith('CUSA') ? 'ps4' : 'ps5' });
 }
 const page = db.listLibraryTitles({ limit: 1, includeCounts: true });
 assert.equal(page.total, 2); assert.equal(page.items.length, 1); assert.equal(page.platformCounts.all, 2); assert.equal(page.platformCounts.ps4, 0);
 assert.deepEqual(db.listLibraryTitles({ limit: 100 }).items.map(item => item.game_id).sort(), ['PPSA04567', 'PPSB01234']);
 const all = db.listLibraryTitles({ includeApplications: true, limit: 100 }); assert.equal(all.total, 7);
 assert.equal(all.items.find(item => item.game_id === 'FAKE00000').classification.kind, 'utility-app');
 assert.equal(all.items.find(item => item.game_id === 'CUSA90002').classification.kind, 'utility-app');
 assert.equal(all.items.find(item => item.game_id === 'PPSA50011').classification.kind, 'homebrew');
 const youtube = require('../../src/services/ps5upload-boot-evidence').listYouTubeBootTitles(db);
 assert.equal(youtube.some(item => item.game_id === 'PPSA01234'), true);
 assert.equal(db.runQuery('SELECT COUNT(*) AS count FROM titles')[0].count, 7);
 db.upsertGame({ game_id: 'PPSB54321', title: 'Another future PS5 game' });
 assert.equal(db.listLibraryTitles({ search: 'PPSB54321' }).items[0].platform, 'ps5');
 for (const [id, name] of [['PPSA98515', 'Eglantine alternate'], ['PPSA99186', 'ProsperoEden Switch UI'], ['PPSA12345', '2 Ship 2 Harkinian'], ['PPSA12346', 'RecompStore'], ['HBRE12345', 'Unknown homebrew application'], ['PPSA19580', 'Car Mechanic Simulator VR']]) {
   db.runMutatingSqlWithParams('INSERT INTO titles(platform,title_id,name,sort_name) VALUES (\'ps5\',@id,@name,@name)', { id, name });
 }
 assert.equal(db.listLibraryTitles({ search: 'PPSA19580' }).items[0].classification.kind, 'game');
 db.runMutatingSqlWithParams('INSERT INTO games (game_id,title) VALUES (@id,@name)', { id: 'PPSA19580', name: 'Chimera' });
 assert.deepEqual(db.listLibraryTitles({ limit: 100 }).items.map(item => item.game_id).sort(), ['PPSA04567', 'PPSB01234', 'PPSB54321']);
 assert.equal(db.listLibraryTitles({ includeApplications: true, search: 'Eglantine' }).items[0].classification.kind, 'homebrew');
 assert.equal(db.listLibraryTitles({ includeApplications: true, search: 'PPSA19580' }).items[0].classification.kind, 'homebrew');
 assert.equal(db.listLibraryTitles({ includeApplications: true, search: '2 Ship 2 Harkinian' }).items[0].classification.subcategory, 'recompilation');
 db.runMutatingSqlWithParams('INSERT INTO titles(platform,title_id,name,sort_name) VALUES (\'ps5\',@id,@name,@name)', { id: 'PPSA99320', name: 'Ship of Harkinian' });
 db.runMutatingSqlWithParams('INSERT INTO titles(platform,title_id,name,sort_name) VALUES (\'ps5\',@id,@name,@name)', { id: 'PPSA88777', name: 'Mystery Folder App' });
 db.runMutatingSqlWithParams('INSERT INTO games (game_id,title,ftp_path) VALUES (@id,@name,@ftp)', { id: 'PPSA88777', name: 'Mystery Folder App', ftp: '/data/homebrew/PPSA88777' });
 assert.equal(db.listLibraryTitles({ includeApplications: true, search: 'PPSA99320' }).items[0].classification.subcategory, 'recompilation');
 assert.equal(db.listLibraryTitles({ search: 'PPSA99320' }).total, 0, 'recompilations never appear as games');
 assert.equal(db.listLibraryTitles({ search: 'PPSA88777' }).total, 0, 'apps installed under /data/homebrew/ never appear as games');
});
