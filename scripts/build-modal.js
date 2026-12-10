'use strict';
// Keep the existing classic-script interface and global bindings. Edit the
// readable source to regenerate the shipped code.
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'src/renderer/modal.js');
const OUTPUT = path.join(ROOT, 'renderer/modules/modal.js');
async function buildModal() {
  const result = await require('terser').minify(fs.readFileSync(SOURCE, 'utf8'), { ecma: 2022, compress: { passes: 2, sequences: false }, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/modal.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildModal().then(built => {
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(OUTPUT, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('Modal is out of date; run npm run build:modal.');
  } else fs.writeFileSync(OUTPUT, built);
}).catch(error => { console.error(error); process.exitCode = 1; });
async function buildTitleWorkspace() {
  const source = path.join(ROOT, 'src/renderer/title-workspace.js');
  const result = await require('terser').minify(fs.readFileSync(source, 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/title-workspace.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildTitleWorkspace().then(built => {
  const output = path.join(ROOT, 'renderer/modules/title-workspace.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('Title workspace is out of date; run npm run build:modal.');
  } else fs.writeFileSync(output, built);
}).catch(error => { console.error(error); process.exitCode = 1; });
async function buildGames() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/games.js'), 'utf8'), { ecma: 2022, compress: true, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/games.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildGames().then(built => {
  const output = path.join(ROOT, 'renderer/modules/games.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('Games renderer is out of date; run npm run build:modal.');
  } else fs.writeFileSync(output, built);
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { SOURCE, OUTPUT, buildModal, buildTitleWorkspace, buildGames };

async function buildPs5Progress() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/ps5-install-progress.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated.\n${result.code}\n`;
}
if (require.main === module) buildPs5Progress().then(built => {
  const output = path.join(ROOT, 'renderer/modules/ps5-install-progress.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('PS5 progress is out of date; run npm run build:modal.');
  } else fs.writeFileSync(output, built);
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildPs5Progress = buildPs5Progress;

async function buildHomebrewControls() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/homebrew-controls.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/homebrew-controls.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildHomebrewControls().then(built => {
  const output = path.join(ROOT, 'renderer/modules/homebrew-controls.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('Homebrew controls are out of date; run npm run build:modal.');
  } else fs.writeFileSync(output, built);
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildHomebrewControls = buildHomebrewControls;

async function buildNativeHomebrew() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/native-homebrew.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/native-homebrew.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildNativeHomebrew().then(built => {
  const output = path.join(ROOT, 'src/renderer/generated/native-homebrew.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('Native Homebrew is out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildNativeHomebrew = buildNativeHomebrew;

async function buildNavigation() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/navigation.js'), 'utf8'), { ecma: 2022, compress: { defaults: false, unused: true, dead_code: true }, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/navigation.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildNavigation().then(built => {
  const output = path.join(ROOT, 'renderer/modules/navigation.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('navigation is out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildNavigation = buildNavigation;

async function buildClassicRenderer(name) {
  const sourceFile = `src/renderer/${name}.js`;
  const source = fs.readFileSync(path.join(ROOT, sourceFile), 'utf8');
  const result = await require('terser').minify(source, {
    ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false },
  });
  return `// Generated from ${sourceFile}; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) for (const name of ['connection', 'media', 'navigation-routes']) {
  buildClassicRenderer(name).then(built => {
    const output = path.join(ROOT, `renderer/modules/${name}.js`);
    if (!process.argv.includes('--check')) fs.writeFileSync(output, built);
    else if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error(`${name} is out of date; run npm run build:modal.`);
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports.buildClassicRenderer = buildClassicRenderer;

async function buildTrophiesPage() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/trophies-page.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/trophies-page.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildTrophiesPage().then(built => {
  const output = path.join(ROOT, 'src/renderer/generated/trophies-page.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('trophies-page is out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildTrophiesPage = buildTrophiesPage;

async function buildTrophyAdvanced() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/trophy-advanced.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/trophy-advanced.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildTrophyAdvanced().then(built => {
  const output = path.join(ROOT, 'src/renderer/generated/trophy-advanced.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('trophy-advanced is out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildTrophyAdvanced = buildTrophyAdvanced;

async function buildState() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/state.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/state.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildState().then(built => {
  const output = path.join(ROOT, 'renderer/modules/state.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('state is out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildState = buildState;

async function buildI18n() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/i18n.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/i18n.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildI18n().then(built => {
  const output = path.join(ROOT, 'renderer/modules/i18n.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('i18n is out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildI18n = buildI18n;

async function buildSettings() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/settings.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/settings.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildSettings().then(built => {
  const output = path.join(ROOT, 'renderer/modules/settings.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('settings is out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildSettings = buildSettings;

async function buildTrophyLibrary() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/trophy-library.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/trophy-library.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildTrophyLibrary().then(built => {
  const output = path.join(ROOT, 'src/renderer/generated/trophy-library.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('trophy-library is out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildTrophyLibrary = buildTrophyLibrary;

async function buildGameMetadataEditor() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/game-metadata-editor.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/game-metadata-editor.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildGameMetadataEditor().then(built => {
  const output = path.join(ROOT, 'src/renderer/generated/game-metadata-editor.js');
  if (process.argv.includes('--check')) { if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('Metadata editor is out of date; run npm run build:modal.'); }
  else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildGameMetadataEditor = buildGameMetadataEditor;

async function buildPs5PackageControls(){const result=await require('terser').minify(fs.readFileSync(path.join(ROOT,'src/renderer/ps5-package-controls.js'),'utf8'),{ecma:2022,compress:false,mangle:{toplevel:false},format:{comments:false}});return '// Generated from src/renderer/ps5-package-controls.js; run npm run build:modal.\n'+result.code+'\n';}
if(require.main===module)buildPs5PackageControls().then(built=>{const output=path.join(ROOT,'src/renderer/generated/ps5-package-controls.js');if(process.argv.includes('--check')){if(fs.readFileSync(output,'utf8').replace(/\r\n/g,'\n')!==built)throw new Error('PS5 package controls are out of date; run npm run build:modal.');}else{fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,built);}}).catch(error=>{console.error(error);process.exitCode=1;});
module.exports.buildPs5PackageControls=buildPs5PackageControls;

async function buildOperations(){const result=await require('terser').minify(fs.readFileSync(path.join(ROOT,'src/renderer/operations.js'),'utf8'),{ecma:2022,compress:false,mangle:{toplevel:false},format:{comments:false}});return '// Generated from src/renderer/operations.js; run npm run build:modal.\n'+result.code+'\n';}
if(require.main===module)buildOperations().then(built=>{const output=path.join(ROOT,'renderer/modules/operations.js');if(process.argv.includes('--check')){if(fs.readFileSync(output,'utf8').replace(/\r\n/g,'\n')!==built)throw new Error('operations is out of date; run npm run build:modal.');}else fs.writeFileSync(output,built);}).catch(error=>{console.error(error);process.exitCode=1;});
module.exports.buildOperations=buildOperations;

async function buildInstallDestination(){const result=await require('terser').minify(fs.readFileSync(path.join(ROOT,'src/renderer/install-destination.js'),'utf8'),{ecma:2022,compress:false,mangle:{toplevel:false},format:{comments:false}});return '// Generated from src/renderer/install-destination.js; run npm run build:modal.\n'+result.code+'\n';}
if(require.main===module)buildInstallDestination().then(built=>{const output=path.join(ROOT,'renderer/modules/install-destination.js');if(process.argv.includes('--check')){if(fs.readFileSync(output,'utf8').replace(/\r\n/g,'\n')!==built)throw new Error('install-destination is out of date; run npm run build:modal.');}else fs.writeFileSync(output,built);}).catch(error=>{console.error(error);process.exitCode=1;});
module.exports.buildInstallDestination=buildInstallDestination;

async function buildBackporkGenerator() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT,'src/renderer/backpork-gen.js'),'utf8'),
    {ecma:2022,compress:false,mangle:{toplevel:false},format:{comments:false}});
  return '// Generated from src/renderer/backpork-gen.js; run npm run build:modal.\n'+result.code+'\n';
}
if (require.main === module) buildBackporkGenerator().then(built => {
  const output = path.join(ROOT,'renderer/modules/backpork-gen.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output,'utf8').replace(/\r\n/g,'\n') !== built) throw new Error('backpork-gen is out of date; run npm run build:modal.');
  } else fs.writeFileSync(output,built);
}).catch(error=>{console.error(error);process.exitCode=1;});
module.exports.buildBackporkGenerator=buildBackporkGenerator;

async function buildPs5AppIndicator(){const result=await require('terser').minify(fs.readFileSync(path.join(ROOT,'src/renderer/ps5-app-indicator.js'),'utf8'),{ecma:2022,compress:true,mangle:true,format:{comments:false}});return '// Generated from src/renderer/ps5-app-indicator.js; run npm run build:modal.\n'+result.code+'\n';}
if(require.main===module)buildPs5AppIndicator().then(built=>{const output=path.join(ROOT,'renderer/modules/ps5-app-indicator.js');if(process.argv.includes('--check')){if(fs.readFileSync(output,'utf8').replace(/\r\n/g,'\n')!==built)throw new Error('ps5-app-indicator is out of date; run npm run build:modal.');}else fs.writeFileSync(output,built);}).catch(error=>{console.error(error);process.exitCode=1;});
module.exports.buildPs5AppIndicator=buildPs5AppIndicator;

// Claude control (2026-11-15): the Settings card (lazy) and the top-bar indicator (with the PS5 app bar).
async function buildClaudeControl(name){const result=await require('terser').minify(fs.readFileSync(path.join(ROOT,`src/renderer/${name}.js`),'utf8'),{ecma:2022,compress:true,mangle:true,format:{comments:false}});return `// Generated from src/renderer/${name}.js; run npm run build:modal.\n${result.code}\n`;}
for(const name of ['claude-control','claude-control-indicator'])if(require.main===module)buildClaudeControl(name).then(built=>{const output=path.join(ROOT,`src/renderer/generated/${name}.js`);if(process.argv.includes('--check')){if(fs.readFileSync(output,'utf8').replace(/\r\n/g,'\n')!==built)throw new Error(`${name} is out of date; run npm run build:modal.`);}else{fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,built);}}).catch(error=>{console.error(error);process.exitCode=1;});
module.exports.buildClaudeControl=buildClaudeControl;

async function buildRomLibrary() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/rom-library.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/rom-library.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildRomLibrary().then(built => {
  const output = path.join(ROOT, 'src/renderer/generated/rom-library.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('ROM library is out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildRomLibrary = buildRomLibrary;

async function buildPs5Drives() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/ps5-drives.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/ps5-drives.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildPs5Drives().then(built => {
  const output = path.join(ROOT, 'src/renderer/generated/ps5-drives.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('PS5 drives is out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildPs5Drives = buildPs5Drives;

async function buildPatchDlUpdates() {
  const result = await require('terser').minify(fs.readFileSync(path.join(ROOT, 'src/renderer/patchdl-updates.js'), 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/patchdl-updates.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildPatchDlUpdates().then(built => {
  const output = path.join(ROOT, 'src/renderer/generated/patchdl-updates.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('PatchDL updates are out of date; run npm run build:modal.');
  } else { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, built); }
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildPatchDlUpdates = buildPatchDlUpdates;

async function buildTransfers() {
  const source = path.join(ROOT, 'src/renderer/transfers.js');
  const result = await require('terser').minify(fs.readFileSync(source, 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/transfers.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildTransfers().then(built => {
  const output = path.join(ROOT, 'renderer/modules/transfers.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('Transfers is out of date; run npm run build:modal.');
  } else fs.writeFileSync(output, built);
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildTransfers = buildTransfers;

async function buildBackups() {
  const source = path.join(ROOT, 'src/renderer/backups.js');
  const result = await require('terser').minify(fs.readFileSync(source, 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated from src/renderer/backups.js; run npm run build:modal.\n${result.code}\n`;
}
if (require.main === module) buildBackups().then(built => {
  const output = path.join(ROOT, 'renderer/modules/backups.js');
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error('Backups is out of date; run npm run build:modal.');
  } else fs.writeFileSync(output, built);
}).catch(error => { console.error(error); process.exitCode = 1; });
module.exports.buildBackups = buildBackups;

if (require.main === module) for (const name of ['helpers', 'library-events']) {
  buildPackageWorkspaceModule(name).then(built => {
    const output = path.join(ROOT, 'renderer/modules', name + '.js');
    if (process.argv.includes('--check')) {
      if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error(name + ' is out of date; run npm run build:modal.');
    } else fs.writeFileSync(output, built);
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
async function buildPackageWorkspaceModule(name) {
  const source = path.join(ROOT, 'src/renderer', `${name}.js`);
  const result = await require('terser').minify(fs.readFileSync(source, 'utf8'), { ecma: 2022, compress: false, mangle: { toplevel: false }, format: { comments: false } });
  return `// Generated.\n${result.code}\n`;
}
if (require.main === module) for (const name of ['recipe-editor', 'ps5-console-capture', 'pfs-ripper']) {
  buildPackageWorkspaceModule(name).then(built => {
    const output = path.join(ROOT, name === 'pfs-ripper' ? 'renderer/modules' : 'src/renderer/generated', `${name}.js`);
    if (process.argv.includes('--check')) {
      if (fs.readFileSync(output, 'utf8').replace(/\r\n/g, '\n') !== built) throw new Error(`${name} is out of date; run npm run build:modal.`);
    } else fs.writeFileSync(output, built);
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports.buildPackageWorkspaceModule = buildPackageWorkspaceModule;
