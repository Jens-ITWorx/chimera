'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { A8_DISTINCT_CONTROL } = require('./ps5-native-pkg-builder-provider');

const LEGACY_STATE_SCHEMA = 'chimera.p15-a8-distinct-control-state.v1';
function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function sha256File(filename) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filename, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try { for (let read; (read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, read)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
function atomicJson(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const descriptor = fs.openSync(temporary, 'wx', 0o600);
  try { fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`); fs.fsyncSync(descriptor); }
  finally { fs.closeSync(descriptor); }
  try { fs.renameSync(temporary, filename); }
  catch (error) { try { fs.unlinkSync(temporary); } catch (_) {} throw error; }
}

function createPs5FpkgDistinctControlPackageService({
  outputRoot,
  stateFile,
  builder,
  registrar,
  assessMetadata,
  descriptor = A8_DISTINCT_CONTROL,
  selectedArtifactPath,
} = {}) {
  if (typeof builder?.buildDistinctControl !== 'function' || typeof builder?.validatePackage !== 'function' || typeof builder?.inspectPackage !== 'function') {
    throw new TypeError('De distinct-controlservice vereist build-, inspectie- en validatieadapters.');
  }
  if (typeof registrar !== 'function') throw new TypeError('De distinct-controlservice vereist een registrar.');
  if (typeof assessMetadata !== 'function') throw new TypeError('De distinct-controlservice vereist een metadata-kwalificatieadapter.');
  const root = path.resolve(String(outputRoot || ''));
  const statePath = path.resolve(String(stateFile || ''));
  const stateSchema = descriptor.stateSchema || LEGACY_STATE_SCHEMA;
  const controlProfile = descriptor.controlProfile || 'chimera-a8-distinct-control-v1';
  const adapterHint = descriptor.adapterHint || 'ps5-a8-distinct-control';
  const directory = path.join(root, descriptor.storageDirectory || 'a8-distinct-control', descriptor.upstreamRevision.slice(0, 7));
  const filename = `${descriptor.contentId}-A0100-V0100.pkg`;
  const target = path.join(directory, filename);
  const selectedSource = selectedArtifactPath ? path.resolve(String(selectedArtifactPath)) : null;
  let mutationInProgress = false;
  fs.mkdirSync(path.dirname(statePath), { recursive: true });

  function corruptState(reason, cause) {
    return failure('De distinct-controlstatus is ongeldig en wordt niet overschreven.', 'PS5_A8_CONTROL_STATE_CORRUPT', { reason, cause });
  }
  function validateState(state) {
    if (!state || typeof state !== 'object' || Array.isArray(state) || state.schema !== stateSchema
      || !['built_verified', 'ready'].includes(state.status) || state.titleId !== descriptor.titleId
      || state.contentId !== descriptor.contentId || state.absolutePath !== target
      || !Number.isSafeInteger(state.size) || state.size < 1 || !/^[a-f0-9]{64}$/.test(String(state.sha256 || ''))
      || !Number.isSafeInteger(state.builtAt) || state.builtAt < 1
      || state.installed !== false || state.launchVerified !== false || state.productionRestorable !== false
      || !['frozen-distribution-artifact', 'local-unfrozen-build'].includes(state.artifactSelection)
      || (state.status === 'ready' && (!Number.isSafeInteger(state.packageSetId) || state.packageSetId < 1))) {
      throw corruptState('schema');
    }
    return state;
  }
  function readState() {
    try { return validateState(JSON.parse(fs.readFileSync(statePath, 'utf8'))); }
    catch (error) {
      if (error?.code === 'ENOENT') return { status: 'not-built', installed: false, launchVerified: false, productionRestorable: false };
      if (error?.code === 'PS5_A8_CONTROL_STATE_CORRUPT') throw error;
      throw corruptState('read-or-parse', error?.code || error?.name || 'unknown');
    }
  }
  function assessMetadataFailClosed(filename) {
    try { return assessMetadata(filename); }
    catch (error) {
      return {
        status: 'metadata_rejected',
        qualified: false,
        issues: [{
          field: 'artifactMetadata',
          expected: 'bounded readable PS5 control metadata',
          actual: String(error?.code || error?.name || 'assessment_failed'),
        }],
      };
    }
  }
  function verifyState(state) {
    if (!['built_verified', 'ready'].includes(state.status)) return state;
    try {
      const stat = fs.statSync(target);
      const selectedMismatch = selectedSource && descriptor.selectedArtifact
        && (state.artifactSelection !== 'frozen-distribution-artifact'
          || state.size !== descriptor.selectedArtifact.size || state.sha256 !== descriptor.selectedArtifact.sha256);
      if (selectedMismatch || !stat.isFile() || stat.size !== state.size || sha256File(target) !== state.sha256) throw new Error('artifact drift');
    } catch (_) {
      return { ...state, status: 'artifact_drift', artifactVerified: false, installed: false, launchVerified: false, productionRestorable: false };
    }
    const metadataAssessment = assessMetadataFailClosed(target);
    if (metadataAssessment?.qualified !== true) {
      return {
        ...state,
        status: 'metadata_rejected',
        artifactVerified: true,
        metadataQualified: false,
        metadataAssessment,
        installed: false,
        launchVerified: false,
        productionRestorable: false,
      };
    }
    return { ...state, artifactVerified: true, metadataQualified: true, metadataAssessment };
  }
  async function withMutationLock(action) {
    if (mutationInProgress) throw failure('Een andere distinct-controlvoorbereiding is nog actief.', 'PS5_A8_CONTROL_BUSY');
    mutationInProgress = true;
    try { return await action(); }
    finally { mutationInProgress = false; }
  }
  function status() { return verifyState(readState()); }
  function manifestFor(state, upstreamValidation, metadataAssessment) {
    return {
      schemaVersion: 1,
      kind: 'chimera.ps5-native-package.v1',
      controlProfile,
      createdAt: state.builtAt,
      title: { platform: 'ps5', titleId: descriptor.titleId, name: descriptor.title },
      packageFormat: { container: 'FIH', debug: true, retail: false, licenseFree: true, type: state.packageType },
      components: [{
        id: 'base', type: 'base', version: descriptor.version, contentId: descriptor.contentId,
        size: state.size, sha256: state.sha256, absolutePath: target, required: true, order: 1,
        adapterHint,
        structuralValidation: { status: 'accepted', upstream: upstreamValidation },
        metadataQualification: { status: 'accepted', assessment: metadataAssessment },
        provenance: [{
          source: 'exact-pinned-upstream-assets', provider: 'SvenGDK/LibProsperoPkg', revision: descriptor.upstreamRevision,
          ebootSha256: descriptor.assets.ebootSha256, iconSha256: descriptor.assets.iconSha256, observedAt: state.builtAt,
        }],
      }],
      dependencies: [],
      recipe: { installOrder: [{ componentId: 'base', order: 1 }] },
      evidence: {
        builder: state.builder,
        immutableArtifact: { sha256: state.sha256, size: state.size, rebuildSubstitutionAllowed: false },
        consoleInstall: { status: 'unproven' },
        consoleLaunch: { status: 'unproven' },
      },
      installed: false,
      launchVerified: false,
      productionRestorable: false,
    };
  }
  async function registerBuilt(state, qualification = null) {
    const verified = verifyState(state);
    if (verified.status === 'metadata_rejected') {
      throw failure('Het distinct-controlartifact heeft geen launch-kwalificeerbare PS5 metadata.', 'PS5_A8_CONTROL_METADATA_UNQUALIFIED', verified.metadataAssessment);
    }
    if (verified.status !== 'built_verified' || verified.artifactVerified !== true) {
      throw failure('Het distinct-controlartifact is niet exact verifieerbaar voor registratie.', 'PS5_A8_CONTROL_ARTIFACT_DRIFT');
    }
    const validation = qualification?.validation || await builder.validatePackage({ sourcePath: target, componentType: 'base', titleId: descriptor.titleId, contentId: descriptor.contentId });
    const inspection = qualification?.inspection || await builder.inspectPackage({ sourcePath: target, componentType: 'base', titleId: descriptor.titleId, contentId: descriptor.contentId });
    if (validation?.accepted !== true || inspection?.type !== 'FullDebug' || inspection?.contentId !== descriptor.contentId) {
      throw failure('Het distinct-controlartifact verloor zijn upstream-validatie of vaste package-identiteit vóór registratie.', 'PS5_A8_CONTROL_BUILD_QUALIFICATION', { validation, inspection });
    }
    const metadataAssessment = qualification?.metadataAssessment || assessMetadataFailClosed(target);
    if (metadataAssessment?.qualified !== true) {
      throw failure('Het distinct-controlartifact heeft geen launch-kwalificeerbare PS5 metadata.', 'PS5_A8_CONTROL_METADATA_UNQUALIFIED', metadataAssessment);
    }
    const registered = await registrar(manifestFor(verified, validation, metadataAssessment));
    if (!Number.isSafeInteger(Number(registered?.packageSetId)) || Number(registered.packageSetId) < 1) {
      throw failure('De distinct-controlregistratie gaf geen geldige packageset terug.', 'PS5_A8_CONTROL_REGISTRATION');
    }
    const ready = {
      ...verified,
      status: 'ready',
      packageSetId: Number(registered.packageSetId),
      titleRecordId: Number(registered.titleId),
      registeredAt: Date.now(),
      installAuthorized: false,
    };
    atomicJson(statePath, ready);
    return ready;
  }
  async function beginMaterialization() {
    const current = status();
    if (current.status === 'ready') return current;
    if (current.status === 'artifact_drift') throw failure('Het eerder geselecteerde distinct-controlartifact wijzigde.', 'PS5_A8_CONTROL_ARTIFACT_DRIFT');
    if (current.status === 'metadata_rejected') throw failure('Het eerder geselecteerde distinct-controlartifact heeft ongeldige launchmetadata.', 'PS5_A8_CONTROL_METADATA_UNQUALIFIED', current.metadataAssessment);
    if (current.status === 'built_verified') return registerBuilt(current);
    if (fs.existsSync(target)) throw failure('Er staat een onbeheerd artifact op het vaste distinct-controlpad.', 'PS5_A8_CONTROL_UNOWNED_ARTIFACT');
    fs.mkdirSync(directory, { recursive: true });
    return null;
  }
  async function qualifyAndRegister({ temporary, result, selected }) {
    const validation = await builder.validatePackage({ sourcePath: temporary, componentType: 'base', titleId: descriptor.titleId, contentId: descriptor.contentId });
    const inspection = await builder.inspectPackage({ sourcePath: temporary, componentType: 'base', titleId: descriptor.titleId, contentId: descriptor.contentId });
    const metadataAssessment = assessMetadataFailClosed(temporary);
    const stat = fs.statSync(temporary);
    const artifactSha256 = sha256File(temporary);
    if (result?.report?.fixedIdentity !== true || result.report.licenseFree !== true || validation?.accepted !== true
      || inspection?.type !== 'FullDebug' || inspection?.contentId !== descriptor.contentId || metadataAssessment?.qualified !== true
      || (selected && (stat.size !== descriptor.selectedArtifact?.size || artifactSha256 !== descriptor.selectedArtifact?.sha256))) {
      throw failure('De distinct-controlbuild voldeed niet aan identiteit, geselecteerde bytes, license-free, metadata- en upstream-validatie.', 'PS5_A8_CONTROL_BUILD_QUALIFICATION', { validation, inspection, metadataAssessment, size: stat.size, sha256: artifactSha256 });
    }
    const builtAt = Date.now();
    const built = {
      schema: stateSchema, status: 'built_verified',
      titleId: descriptor.titleId, contentId: descriptor.contentId, absolutePath: target,
      size: stat.size, sha256: artifactSha256, packageType: inspection.type,
      builtAt, artifactVerified: true, installed: false, launchVerified: false, productionRestorable: false,
      artifactSelection: selected ? 'frozen-distribution-artifact' : 'local-unfrozen-build',
      cryptographicVarianceExpected: true, rebuildSubstitutionAllowed: false,
      builder: {
        product: result.provider.product, version: result.provider.version, revision: result.provider.revision,
        abi: result.provider.abi, patched: result.provider.patched, fixedIdentity: true, licenseFree: true,
      },
    };
    try { fs.linkSync(temporary, target); fs.unlinkSync(temporary); }
    catch (error) {
      if (error?.code === 'EEXIST') throw failure('Er verscheen een onbeheerd artifact op het vaste distinct-controlpad.', 'PS5_A8_CONTROL_UNOWNED_ARTIFACT');
      throw error;
    }
    atomicJson(statePath, built);
    return registerBuilt(built, { validation, inspection, metadataAssessment });
  }
  async function buildAndRegister({ sourcePath } = {}) {
    return withMutationLock(async () => {
      const existing = await beginMaterialization();
      if (existing) return existing;
      const token = crypto.randomUUID();
      const temporary = path.join(directory, `${descriptor.contentId}.${token}.tmp.pkg`);
      const workPath = path.join(directory, `.work-${token}`);
      try {
        const result = await builder.buildDistinctControl({ sourcePath, outputPath: temporary, workPath });
        return await qualifyAndRegister({ temporary, result, selected: false });
      } finally {
        fs.rmSync(temporary, { force: true });
        fs.rmSync(workPath, { recursive: true, force: true });
      }
    });
  }
  async function prepareSelectedAndRegister() {
    return withMutationLock(async () => {
      const existing = await beginMaterialization();
      if (existing) return existing;
      if (!selectedSource || !descriptor.selectedArtifact) throw failure('Het bevroren distinct-controlartifact is niet geconfigureerd.', 'PS5_A8_CONTROL_SELECTED_ARTIFACT_MISSING');
      let selectedStat;
      try { selectedStat = fs.statSync(selectedSource); }
      catch (_) { throw failure('Het bevroren distinct-controlartifact ontbreekt.', 'PS5_A8_CONTROL_SELECTED_ARTIFACT_MISSING'); }
      if (!selectedStat.isFile() || selectedStat.size !== descriptor.selectedArtifact.size || sha256File(selectedSource) !== descriptor.selectedArtifact.sha256) {
        throw failure('Het distributieartifact wijkt af van de bevroren A8-selectie.', 'PS5_A8_CONTROL_SELECTED_ARTIFACT_DRIFT');
      }
      const token = crypto.randomUUID();
      const temporary = path.join(directory, `${descriptor.contentId}.${token}.selected.tmp.pkg`);
      try {
        fs.copyFileSync(selectedSource, temporary, fs.constants.COPYFILE_EXCL);
        const provider = await builder.probe();
        const requiredCapability = String(descriptor.builderCapability || 'controlAvailable');
        if (provider?.pinned !== true || provider.clean !== true || provider[requiredCapability] !== true) {
          throw failure('De schone gepinde bridge kan het geselecteerde artifact niet kwalificeren.', 'PS5_A8_CONTROL_BUILDER_UNAVAILABLE', provider);
        }
        return await qualifyAndRegister({ temporary, result: { provider, report: { fixedIdentity: true, licenseFree: true } }, selected: true });
      } finally { fs.rmSync(temporary, { force: true }); }
    });
  }
  return Object.freeze({ buildAndRegister, prepareSelectedAndRegister, status, targetPath: () => target });
}

module.exports = { createPs5FpkgDistinctControlPackageService };
