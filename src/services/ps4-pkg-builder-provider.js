'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PINNED_PS4_BUILDER = Object.freeze({
  id: 'fake-pkg-tools',
  version: '3.87',
  executable: process.platform === 'win32' ? 'orbis-pub-cmd.exe' : 'orbis-pub-cmd',
  contract: 'orbis-pub-cmd-img-create-v1',
});

function failure(message, code, details) {
  return Object.assign(new Error(message), { code, details });
}

function realContained(candidate, roots, { mustExist = true } = {}) {
  const absolute = path.resolve(String(candidate || ''));
  let resolved;
  try { resolved = mustExist ? fs.realpathSync(absolute) : path.resolve(fs.existsSync(absolute) ? fs.realpathSync(absolute) : absolute); }
  catch (_) { throw failure('Builderpad bestaat niet of kan niet veilig worden opgelost.', 'PS4_BUILDER_PATH', { path: absolute }); }
  const allowed = roots.some(root => {
    const base = fs.realpathSync(path.resolve(root));
    const relative = path.relative(base, resolved);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
  if (!allowed) throw failure('Builderpad valt buiten de toegestane werkruimte.', 'PS4_BUILDER_PATH', { path: absolute });
  return resolved;
}

function runProcess({ command, args, cwd, shell = false }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, windowsHide: true });
    let output = '';
    const consume = chunk => { output = `${output}${chunk}`.slice(-32_000); };
    child.stdout.on('data', consume); child.stderr.on('data', consume);
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve({ code, output }) : reject(failure(`PS4 packagebuilder stopte met code ${code}.`, 'PS4_BUILDER_FAILED', { code, output })));
  });
}

function createPs4PkgBuilderProvider({ toolRoot, allowedWorkRoots = [], allowedSourceRoots = [], runner = runProcess } = {}) {
  const configuredRoot = path.resolve(String(toolRoot || ''));
  const executablePath = path.join(configuredRoot, PINNED_PS4_BUILDER.executable);
  const roots = allowedWorkRoots.map(root => path.resolve(root));
  const sourceRoots = allowedSourceRoots.map(root => path.resolve(root));

  async function probe() {
    try {
      if (!toolRoot || !fs.statSync(executablePath).isFile()) return { available: false, ...PINNED_PS4_BUILDER, reason: 'executable-missing' };
      return { available: true, ...PINNED_PS4_BUILDER, executablePath: fs.realpathSync(executablePath) };
    } catch (_) { return { available: false, ...PINNED_PS4_BUILDER, reason: 'executable-missing' }; }
  }

  async function build(input = {}) {
    const status = await probe();
    if (!status.available) throw failure('De vastgepinde PS4 packagebuilder is niet beschikbaar.', 'PS4_BUILDER_UNAVAILABLE', status);
    if (!roots.length) throw failure('Geen toegestane builderwerkruimte geconfigureerd.', 'PS4_BUILDER_PATH');
    const projectPath = realContained(input.projectPath, roots);
    const outputPath = realContained(input.outputPath, roots, { mustExist: false });
    const tempPath = realContained(input.tempPath, roots, { mustExist: false });
    const sourcePath = realContained(input.sourcePath, sourceRoots);
    if (path.extname(projectPath).toLowerCase() !== '.gp4' || path.extname(outputPath).toLowerCase() !== '.pkg') throw failure('Builder verwacht uitsluitend een GP4-project en PKG-uitvoer.', 'PS4_BUILDER_PATH');
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.mkdirSync(tempPath, { recursive: true });
    const args = ['img_create', '--no_progress_bar', '--oformat', 'pkg', '--tmp_path', tempPath, projectPath, outputPath];
    const result = await runner({ command: status.executablePath, args, cwd: sourcePath, shell: false });
    if (!fs.existsSync(outputPath) || !fs.statSync(outputPath).isFile()) throw failure('Builder rapporteerde succes zonder PKG-uitvoer.', 'PS4_BUILDER_OUTPUT');
    return { provider: PINNED_PS4_BUILDER, outputPath, output: String(result?.output || '').slice(-4000) };
  }

  return Object.freeze({ build, probe });
}

module.exports = { PINNED_PS4_BUILDER, createPs4PkgBuilderProvider, runProcess };
