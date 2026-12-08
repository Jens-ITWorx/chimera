'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const MAX_BRIDGE_LOG_BYTES = 8 * 1024 * 1024;
const PINNED_PS5_BUILDER = Object.freeze({
  id: 'libprosperopkg-bridge',
  product: 'LibProsperoPkg',
  version: '2.6.0',
  revision: '9084c0e88cd8d7cd9c0b353b8b6b89f7d1cc4275',
  abi: 'chimera-prospero-bridge-v4',
  patched: true,
  patch: 'chimera-stream-large-package-assembly-u2c24-v2',
  patchSha256: '65e04ca3462ef4e619d296d3656c3658a6083283102a38bfb69d095f369db135',
  executable: process.platform === 'win32' ? 'chimera-prospero-bridge.exe' : 'chimera-prospero-bridge',
  license: 'GPL-3.0-or-later',
});
const A8_DISTINCT_CONTROL = Object.freeze({
  schema: 'chimera.p15-a9-canonical-control.v2',
  stateSchema: 'chimera.p15-a9-canonical-control-state.v2',
  controlProfile: 'chimera-a9-canonical-control-v2',
  adapterHint: 'ps5-a9-canonical-control',
  builderCapability: 'controlAvailable',
  storageDirectory: 'a9-canonical-control',
  planSchema: 'chimera.p15-a9-canonical-control-install-plan.v2',
  confirmation: 'INSTALL PS5 A9 CONTROL CHIM00002',
  titleId: 'CHIM00002',
  contentId: 'UP9000-CHIM00002_00-A9CONTROL0000002',
  title: 'Chimera A9 Canonical Control',
  version: '01.00',
  contentVersion: '01.000.000',
  upstreamRevision: PINNED_PS5_BUILDER.revision,
  selectedArtifact: Object.freeze({
    filename: 'UP9000-CHIM00002_00-A9CONTROL0000002-A0100-V0100.pkg',
    size: 1_062_175,
    sha256: '1e47f078e1dca9815e85a3f175409ae4eac042d1b76ad409f25a5e35b0c70889',
  }),
  assets: Object.freeze({
    ebootSha256: '51588dba41b41a12a39ba15dd75d17f4891d5fa1528aff105dc7d78a24b5b237',
    iconSha256: 'b9fab18e20126870d0039867f73c1dec01ea9425a28773513ba572361f252014',
  }),
});
const A10_TRANSITION_CONTROL = Object.freeze({
  schema: 'chimera.p15-a10-transition-control.v1',
  stateSchema: 'chimera.p15-a10-transition-control-state.v1',
  controlProfile: 'chimera-a10-transition-control-v1',
  adapterHint: 'ps5-a10-transition-control',
  builderCapability: 'transitionControlAvailable',
  storageDirectory: 'a10-transition-control',
  planSchema: 'chimera.p15-a10-transition-control-install-plan.v1',
  confirmation: 'INSTALL PS5 A10 CONTROL CHIM00003',
  titleId: 'CHIM00003',
  contentId: 'UP9000-CHIM00003_00-A10CONTROL000003',
  title: 'Chimera A10 Transition Control',
  version: '01.00',
  contentVersion: '01.000.000',
  upstreamRevision: PINNED_PS5_BUILDER.revision,
  selectedArtifact: Object.freeze({
    filename: 'UP9000-CHIM00003_00-A10CONTROL000003-A0100-V0100.pkg',
    size: 1_062_177,
    sha256: 'af66219c869b8e29782479db3f239d6ae2b91f78dcd9dff6b94a115b1e67343e',
  }),
  assets: A8_DISTINCT_CONTROL.assets,
});

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
function contained(candidate, roots, { mustExist = true } = {}) {
  const absolute = path.resolve(String(candidate || ''));
  let resolved;
  try { resolved = mustExist ? fs.realpathSync(absolute) : (fs.existsSync(absolute) ? fs.realpathSync(absolute) : absolute); }
  catch (_) { throw failure('PS5-builderpad bestaat niet of kan niet veilig worden opgelost.', 'PS5_BUILDER_PATH', { path: absolute }); }
  const allowed = roots.some(root => fs.existsSync(root) && isInside(fs.realpathSync(path.resolve(root)), resolved));
  if (!allowed) throw failure('PS5-builderpad valt buiten de toegestane werkruimte.', 'PS5_BUILDER_PATH', { path: absolute });
  return resolved;
}
function atomicJson(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { flag: 'wx' });
  fs.rmSync(filename, { force: true });
  fs.renameSync(temporary, filename);
}
function sha256File(filename) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filename, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
function requireWorkspaceCapacity(workPath, sourceBytes) {
  const bytes = Number(sourceBytes);
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > Number.MAX_SAFE_INTEGER / 5) throw failure('PS5-builder ontving geen geldige broninventaris.', 'PS5_BUILDER_PREFLIGHT');
  const requiredBytes = bytes * 5 + 1024 ** 3;
  const stat = fs.statfsSync(path.dirname(workPath));
  const availableBytes = Number(stat.bavail) * Number(stat.bsize);
  if (!Number.isFinite(availableBytes) || availableBytes < requiredBytes) {
    throw failure('Onvoldoende vrije werkruimte voor een veilige PS5-packagebuild.', 'PS5_BUILDER_DISK', { sourceBytes: bytes, requiredBytes, availableBytes });
  }
  return { sourceBytes: bytes, requiredBytes, availableBytes };
}
function runProcess({ command, args, cwd, logPath, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env ? { ...process.env, ...env } : undefined,
    });
    let output = '';
    let logFd = null;
    let logBytes = 0;
    let logTruncated = false;
    if (logPath) {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      logFd = fs.openSync(logPath, 'w', 0o600);
      const header = Buffer.from(`--- bridge run ${new Date().toISOString()} ---\n`);
      fs.writeSync(logFd, header); logBytes = header.length;
    }
    const consume = chunk => {
      output = `${output}${chunk}`.slice(-64_000);
      if (logFd !== null && logBytes < MAX_BRIDGE_LOG_BYTES) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const remaining = MAX_BRIDGE_LOG_BYTES - logBytes;
        const written = Math.min(remaining, bytes.length);
        if (written > 0) { fs.writeSync(logFd, bytes, 0, written); logBytes += written; }
        if (written < bytes.length && !logTruncated) {
          logTruncated = true;
          const marker = Buffer.from('\n--- bridge log truncated at 8 MiB ---\n');
          if (logBytes + marker.length <= MAX_BRIDGE_LOG_BYTES) { fs.writeSync(logFd, marker); logBytes += marker.length; }
        }
      }
    };
    const closeLog = () => { if (logFd !== null) { fs.closeSync(logFd); logFd = null; } };
    child.stdout.on('data', consume); child.stderr.on('data', consume);
    child.once('error', error => { closeLog(); reject(error); });
    child.once('close', code => { closeLog(); code === 0 ? resolve({ code, output }) : reject(failure(`PS5 packagebridge stopte met code ${code}.`, 'PS5_BUILDER_FAILED', { code, output })); });
  });
}

function createPs5NativePkgBuilderProvider({
  toolRoot,
  allowedWorkRoots = [],
  allowedSourceRoots = [],
  runner = runProcess,
  distinctControl = A8_DISTINCT_CONTROL,
} = {}) {
  const executablePath = path.join(path.resolve(String(toolRoot || '')), PINNED_PS5_BUILDER.executable);
  const workRoots = allowedWorkRoots.map(root => path.resolve(root));
  const sourceRoots = allowedSourceRoots.map(root => path.resolve(root));
  async function probe() {
    try {
      if (!toolRoot || !fs.statSync(executablePath).isFile()) return { available: false, ...PINNED_PS5_BUILDER, reason: 'bridge-missing' };
      const command = fs.realpathSync(executablePath);
      const result = await runner({ command, args: ['probe', '--json'], cwd: path.dirname(command), shell: false });
      const report = JSON.parse(String(result?.output || '').trim());
      const capabilities = report.capabilities || {};
      const pinned = report.product === PINNED_PS5_BUILDER.product
        && report.version === PINNED_PS5_BUILDER.version
        && report.revision === PINNED_PS5_BUILDER.revision
        && report.abi === PINNED_PS5_BUILDER.abi;
      const clean = report.patched === PINNED_PS5_BUILDER.patched
        && report.patch === PINNED_PS5_BUILDER.patch
        && report.patchSet === undefined;
      const required = ['backupToDebugFpkg', 'dataDlcToDebugFpkg', 'backupInspection', 'packageInspection', 'packageValidation', 'launchReadiness', 'licenseFreeBuild', 'finalizedFihOutput'];
      const complete = capabilities.updateToDebugFpkg === false && required.every(name => capabilities[name] === true);
      const controlAvailable = pinned && clean && capabilities.distinctTitleControlBuild === true;
      const transitionControlAvailable = pinned && clean && capabilities.transitionControlBuild === true;
      return {
        ...PINNED_PS5_BUILDER,
        ...report,
        executablePath: command,
        pinned,
        clean,
        controlAvailable,
        transitionControlAvailable,
        available: pinned && clean && complete,
        reason: !pinned ? 'revision-mismatch' : (!clean ? 'patch-identity-mismatch' : (complete ? null : 'capability-mismatch')),
      };
    } catch (error) { return { available: false, ...PINNED_PS5_BUILDER, reason: 'probe-failed', detail: String(error.message || error) }; }
  }

  async function buildDistinctControl(input = {}) {
    const status = await probe();
    const requiredControlAvailable = distinctControl.titleId === A10_TRANSITION_CONTROL.titleId
      ? status.transitionControlAvailable : status.controlAvailable;
    if (!requiredControlAvailable) throw failure('De vastgepinde schone PS5 bridge kan deze vaste distinct-title control niet bouwen.', 'PS5_A8_CONTROL_BUILDER_UNAVAILABLE', status);
    if (!workRoots.length || !sourceRoots.length) throw failure('Geen toegestane PS5 control-werkruimte geconfigureerd.', 'PS5_BUILDER_PATH');
    if ((input.titleId && String(input.titleId).toUpperCase() !== distinctControl.titleId)
      || (input.contentId && String(input.contentId) !== distinctControl.contentId)) {
      throw failure('De A8 control-identiteit is vast en kan niet door de caller worden gewijzigd.', 'PS5_A8_CONTROL_IDENTITY_FIXED');
    }
    const sourcePath = contained(input.sourcePath, sourceRoots);
    const ebootPath = path.join(sourcePath, 'eboot.bin');
    const iconPath = path.join(sourcePath, 'sce_sys', 'icon0.png');
    let ebootSha256; let iconSha256;
    try {
      if (!fs.statSync(ebootPath).isFile() || !fs.statSync(iconPath).isFile()) throw new Error('asset is not a file');
      ebootSha256 = sha256File(ebootPath);
      iconSha256 = sha256File(iconPath);
    } catch (_) {
      throw failure('De gepinde A8 control-bron is onvolledig.', 'PS5_A8_CONTROL_SOURCE_DRIFT');
    }
    if (ebootSha256 !== distinctControl.assets.ebootSha256 || iconSha256 !== distinctControl.assets.iconSha256) {
      throw failure('De gepinde A8 control-bron wijkt af van de upstream assetidentiteit.', 'PS5_A8_CONTROL_SOURCE_DRIFT', { ebootSha256, iconSha256 });
    }
    const outputPath = contained(input.outputPath, workRoots, { mustExist: false });
    const workPath = contained(input.workPath, workRoots, { mustExist: false });
    if (path.extname(outputPath).toLowerCase() !== '.pkg') throw failure('PS5 control-uitvoer moet .pkg gebruiken.', 'PS5_BUILDER_PATH');
    fs.mkdirSync(workPath, { recursive: true });
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const sourceBytes = fs.statSync(ebootPath).size + fs.statSync(iconPath).size;
    const preflight = requireWorkspaceCapacity(workPath, sourceBytes);
    const requestPath = path.join(workPath, 'build-request.json');
    const resultPath = path.join(workPath, 'build-result.json');
    const logPath = path.join(workPath, 'build.log');
    atomicJson(requestPath, {
      abi: PINNED_PS5_BUILDER.abi,
      operation: 'build-control',
      componentType: 'base',
      sourcePath,
      outputPath,
      titleId: distinctControl.titleId,
      contentId: distinctControl.contentId,
      title: distinctControl.title,
      version: distinctControl.version,
      sourceAssets: { ebootSha256, iconSha256 },
      preflight,
    });
    if (fs.existsSync(resultPath)) fs.rmSync(resultPath, { force: true });
    try {
      await runner({
        command: status.executablePath,
        args: ['build-control', '--request', requestPath, '--result', resultPath],
        cwd: workPath,
        shell: false,
        logPath,
        env: {
          CHIMERA_PROSPERO_ALLOWED_SOURCE_ROOTS: JSON.stringify(sourceRoots),
          CHIMERA_PROSPERO_ALLOWED_OUTPUT_ROOTS: JSON.stringify(workRoots),
        },
      });
    } catch (error) {
      let bridgeReport = null;
      try { if (fs.existsSync(resultPath)) bridgeReport = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (_) {}
      throw failure(bridgeReport?.error?.message || 'De PS5 distinct-title control-build faalde.', 'PS5_A8_CONTROL_BUILD_FAILED', { bridgeReport, logPath });
    }
    if (!fs.existsSync(resultPath) || fs.statSync(resultPath).size > 4 * 1024 * 1024) throw failure('De control-builder rapporteerde geen begrensd resultaat.', 'PS5_A8_CONTROL_BUILD_FAILED');
    const report = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    if (report.ok !== true || report.licenseFree !== true || report.fixedIdentity !== true
      || !fs.existsSync(outputPath) || !fs.statSync(outputPath).isFile()) {
      throw failure('De control-builder produceerde geen vast, license-free pakket.', 'PS5_A8_CONTROL_BUILD_FAILED', { report });
    }
    return { provider: status, outputPath, report, descriptor: distinctControl };
  }

  async function build(input = {}) {
    const status = await probe();
    if (!status.available) throw failure('De vastgepinde schone PS5 fPKG-bridge voldoet niet aan alle productiecontracten.', 'PS5_FPKG_BUILDER_VERSION_MISMATCH', status);
    if (!workRoots.length || !sourceRoots.length) throw failure('Geen toegestane PS5 builderwerkruimte geconfigureerd.', 'PS5_BUILDER_PATH');
    const sourcePath = contained(input.sourcePath, sourceRoots);
    const outputPath = contained(input.outputPath, workRoots, { mustExist: false });
    const workPath = contained(input.workPath, workRoots, { mustExist: false });
    const titleId = String(input.titleId || '').toUpperCase();
    const contentId = String(input.contentId || '');
    const componentType = String(input.componentType || 'base');
    if (!['base', 'dlc'].includes(componentType)) throw failure('Dit PS5-componenttype wordt niet door de vastgepinde builder ondersteund.', 'PS5_BUILDER_COMPONENT', { componentType });
    if (!/^[A-Z]{4}\d{5}$/.test(titleId)
      || !/^[A-Z]{2}\d{4}-[A-Z]{4}\d{5}_\d{2}-[A-Z0-9]{16}$/.test(contentId)
      || contentId.slice(7, 16) !== titleId) {
      throw failure('PS5 builderidentiteit is ongeldig.', 'PS5_FPKG_IDENTITY_INVALID');
    }
    if (path.extname(outputPath).toLowerCase() !== '.pkg') throw failure('PS5 native package-uitvoer moet .pkg gebruiken.', 'PS5_BUILDER_PATH');
    fs.mkdirSync(workPath, { recursive: true });
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const preflight = requireWorkspaceCapacity(workPath, input.sourceSize);
    const requestPath = path.join(workPath, 'build-request.json');
    const resultPath = path.join(workPath, 'build-result.json');
    const logPath = path.join(workPath, 'build.log');
    const diagnosticPath = path.join(workPath, 'build-failure.json');
    atomicJson(requestPath, {
      abi: PINNED_PS5_BUILDER.abi,
      operation: componentType === 'base' ? 'build-backup' : 'build-data-dlc',
      componentType,
      sourcePath,
      outputPath,
      titleId,
      contentId,
      title: String(input.title || titleId).slice(0, 200),
      version: String(input.version || '01.00'),
      preflight,
    });
    if (fs.existsSync(resultPath)) fs.rmSync(resultPath, { force: true });
    if (fs.existsSync(diagnosticPath)) fs.rmSync(diagnosticPath, { force: true });
    const args = [componentType === 'base' ? 'build-backup' : 'build-data-dlc', '--request', requestPath, '--result', resultPath];
    let result;
    try {
      result = await runner({
        command: status.executablePath,
        args,
        cwd: workPath,
        shell: false,
        logPath,
        env: {
          CHIMERA_PROSPERO_ALLOWED_SOURCE_ROOTS: JSON.stringify(sourceRoots),
          CHIMERA_PROSPERO_ALLOWED_OUTPUT_ROOTS: JSON.stringify(workRoots),
        },
      });
    } catch (error) {
      const source = error?.details && typeof error.details === 'object' ? error.details : {};
      let bridgeReport = null;
      try { if (fs.existsSync(resultPath)) bridgeReport = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (_) { bridgeReport = { ok: false, error: { message: 'Bridge failure result was not valid JSON.' } }; }
      const output = String(source.output || error?.message || error).slice(-64_000);
      const exitCode = Number.isInteger(source.code) ? source.code : (Number.isInteger(source.exitCode) ? source.exitCode : null);
      const bridgeMessage = bridgeReport?.error?.message ? String(bridgeReport.error.message) : null;
      const message = bridgeMessage ? `PS5 packagebridge: ${bridgeMessage}` : String(error?.message || error);
      const diagnostic = { schema: 'chimera.ps5-native-builder-failure.v1', recordedAt: Date.now(), code: String(error?.code || 'PS5_BUILDER_FAILED'), exitCode, message, output, bridgeReport, logPath };
      atomicJson(diagnosticPath, diagnostic);
      throw failure(diagnostic.message, diagnostic.code, { exitCode, output, diagnosticPath, logPath, bridgeReport });
    }
    if (!fs.existsSync(resultPath)) throw failure('PS5 packagebridge rapporteerde geen begrensd resultaatbestand.', 'PS5_BUILDER_OUTPUT', { output: String(result?.output || '').slice(-4000) });
    let report;
    try { report = JSON.parse(fs.readFileSync(resultPath, 'utf8')); } catch (_) { throw failure('PS5 packagebridge gaf een ongeldig resultaat.', 'PS5_BUILDER_OUTPUT'); }
    if (report.ok !== true || !fs.existsSync(outputPath) || !fs.statSync(outputPath).isFile()) throw failure('PS5 packagebridge produceerde geen package.', 'PS5_BUILDER_OUTPUT', report);
    if (componentType === 'base' && status.capabilities?.backupBuildApi
      && (status.capabilities.backupBuildApi !== 'ProsperoPackageBuilder'
        || report.buildApi !== status.capabilities.backupBuildApi || report.licenseFree !== true
        || report.outputPath !== outputPath || report.validation?.accepted !== true
        || report.launchReadiness?.isLaunchReady !== true
        || !Array.isArray(report.unresolvedModules) || report.unresolvedModules.length !== 0)) {
      throw failure('PS5 packagebridge-resultaat bewijst het directe bouwcontract niet.', 'PS5_BUILDER_OUTPUT', report);
    }
    return { provider: status, outputPath, report };
  }

  async function semanticOperation(operation, input = {}) {
    const capabilityByOperation = {
      'inspect-backup': 'backupInspection',
      'inspect-package': 'packageInspection',
      'validate-package': 'packageValidation',
    };
    const capability = capabilityByOperation[operation];
    if (!capability) throw failure('Niet-ondersteunde semantische PS5 bridgeoperatie.', 'PS5_FPKG_VALIDATION_FAILED');
    const status = await probe();
    if (!status.pinned || !status.clean || status.capabilities?.[capability] !== true) throw failure('De vastgepinde schone PS5 bridge kan deze semantische operatie niet bewijzen.', 'PS5_FPKG_BUILDER_VERSION_MISMATCH', status);
    if (!workRoots.length) throw failure('Geen toegestane PS5 bridgewerkruimte geconfigureerd.', 'PS5_BUILDER_PATH');
    fs.mkdirSync(workRoots[0], { recursive: true });
    const candidateRoots = [...sourceRoots, ...workRoots];
    const sourcePath = operation === 'inspect-backup'
      ? contained(input.sourcePath, sourceRoots)
      : contained(input.sourcePath, candidateRoots);
    const operationRoot = fs.mkdtempSync(path.join(workRoots[0], `bridge-${operation}-${crypto.randomUUID()}-`));
    const requestPath = path.join(operationRoot, 'build-request.json');
    const resultPath = path.join(operationRoot, 'build-result.json');
    atomicJson(requestPath, {
      abi: PINNED_PS5_BUILDER.abi,
      operation,
      componentType: String(input.componentType || 'base'),
      sourcePath,
      outputPath: String(input.outputPath || path.join(operationRoot, 'unused.pkg')),
      titleId: String(input.titleId || ''),
      contentId: String(input.contentId || ''),
      title: String(input.title || ''),
      version: String(input.version || ''),
    });
    try {
      await runner({
        command: status.executablePath,
        args: [operation, '--request', requestPath, '--result', resultPath],
        cwd: operationRoot,
        shell: false,
        env: {
          CHIMERA_PROSPERO_ALLOWED_SOURCE_ROOTS: JSON.stringify(candidateRoots),
          CHIMERA_PROSPERO_ALLOWED_OUTPUT_ROOTS: JSON.stringify(workRoots),
        },
      });
      if (!fs.existsSync(resultPath) || fs.statSync(resultPath).size > 4 * 1024 * 1024) throw failure('PS5 bridge gaf geen begrensd semantisch resultaat.', 'PS5_FPKG_VALIDATION_FAILED');
      const report = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
      if (operation === 'validate-package' && report.accepted !== true) throw failure('De upstream PS5 packagevalidator heeft het artifact afgewezen.', 'PS5_FPKG_VALIDATION_FAILED', { report });
      return report;
    } catch (error) {
      if (error?.code?.startsWith('PS5_FPKG_')) throw error;
      throw failure('De semantische PS5 bridgeoperatie faalde.', 'PS5_FPKG_VALIDATION_FAILED', { operation, message: String(error?.message || error) });
    } finally {
      fs.rmSync(operationRoot, { recursive: true, force: true });
    }
  }

  return Object.freeze({
    build,
    buildDistinctControl,
    probe,
    inspectBackup: input => semanticOperation('inspect-backup', input),
    inspectPackage: input => semanticOperation('inspect-package', input),
    validatePackage: input => semanticOperation('validate-package', input),
  });
}

module.exports = { A8_DISTINCT_CONTROL, A10_TRANSITION_CONTROL, PINNED_PS5_BUILDER, createPs5NativePkgBuilderProvider, runProcess };
