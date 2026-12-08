'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-z0-9][a-z0-9._-]{0,95}$/i;
const TITLE_ID = /^(?:CUSA|PPSA)\d{5}$/;
const DEFAULT_LIMITS = Object.freeze({ manifestBytes: 256 * 1024, operations: 1_000, files: 20_000, bytes: 256 * 1024 ** 3, fileBytes: 128 * 1024 ** 3 });
const MANIFEST_KEYS = new Set(['schemaVersion', 'bundleId', 'version', 'revision', 'applicability', 'operations']);
const APPLICABILITY_KEYS = new Set(['titleId', 'version', 'firmware', 'loaders', 'storage', 'formats']);
const RANGE_KEYS = new Set(['min', 'max']);
const OPERATION_KEYS = new Set(['id', 'type', 'sourcePath', 'sourceSha256', 'replacementPath', 'replacementSha256', 'outputSha256']);

function patchError(code, message) { return Object.assign(new Error(message), { code }); }
function object(value, label) { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw patchError('PATCH_SCHEMA', `${label} must be an object.`); return value; }
function keys(value, allowed, label) { for (const key of Object.keys(value)) if (!allowed.has(key)) throw patchError('PATCH_EXECUTABLE_FIELD', `${label} contains unsupported field ${key}.`); }
function text(value, label, max, required = false) { const output = String(value ?? '').trim(); if ((required && !output) || output.length > max || /[\u0000-\u001f]/.test(output)) throw patchError('PATCH_SCHEMA', `${label} is invalid.`); return output; }
function relativePath(value, label) { const output = text(value, label, 512, true); if (output.includes('\\') || path.posix.isAbsolute(output) || output.split('/').some(part => !part || part === '.' || part === '..') || output.split('/')[0] === '.chimera') throw patchError('PATCH_PATH', `${label} is not a safe relative path.`); return output; }
function hash(value, label) { const output = text(value, label, 64, true).toLowerCase(); if (!HASH.test(output)) throw patchError('PATCH_SCHEMA', `${label} must be SHA-256.`); return output; }
function list(value, label) { if (value == null) return []; if (!Array.isArray(value) || value.length > 32) throw patchError('PATCH_LIMIT', `${label} exceeds its limit.`); return [...new Set(value.map(item => text(item, label, 64, true).toLowerCase()))]; }
function range(value, label) { if (value == null) return { min: '', max: '' }; const input = object(value, label); keys(input, RANGE_KEYS, label); const output = { min: text(input.min, `${label}.min`, 32), max: text(input.max, `${label}.max`, 32) }; for (const item of Object.values(output)) if (item && !/^\d+(?:\.\d+){0,3}$/.test(item)) throw patchError('PATCH_SCHEMA', `${label} has an invalid version.`); return output; }

function validateManifest(value, limits = DEFAULT_LIMITS) {
  const serialized = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
  if (!serialized.length || serialized.length > limits.manifestBytes) throw patchError('PATCH_LIMIT', 'Patch manifest exceeds its byte limit.');
  let input;
  try { input = object(typeof value === 'string' ? JSON.parse(value) : JSON.parse(serialized.toString('utf8')), 'manifest'); } catch (error) { if (error.code) throw error; throw patchError('PATCH_SCHEMA', 'Patch manifest is invalid JSON.'); }
  keys(input, MANIFEST_KEYS, 'manifest');
  if (input.schemaVersion !== 1) throw patchError('PATCH_SCHEMA', 'Unsupported patch manifest version.');
  const applicabilityInput = object(input.applicability, 'applicability'); keys(applicabilityInput, APPLICABILITY_KEYS, 'applicability');
  const titleId = text(applicabilityInput.titleId, 'titleId', 16, true).toUpperCase(); if (!TITLE_ID.test(titleId)) throw patchError('PATCH_SCHEMA', 'Patch titleId is invalid.');
  if (!Array.isArray(input.operations) || !input.operations.length || input.operations.length > limits.operations) throw patchError('PATCH_LIMIT', 'Patch operation limit exceeded.');
  const operations = input.operations.map((value, index) => {
    const operation = object(value, `operations[${index}]`); keys(operation, OPERATION_KEYS, `operations[${index}]`);
    const type = text(operation.type, 'operation type', 32, true); if (type !== 'replace-file') throw patchError('PATCH_EXECUTABLE_FIELD', 'Only declarative replace-file operations are supported.');
    const normalized = { id: text(operation.id, 'operation id', 96, true), type, sourcePath: relativePath(operation.sourcePath, 'sourcePath'), sourceSha256: hash(operation.sourceSha256, 'sourceSha256'), replacementPath: relativePath(operation.replacementPath, 'replacementPath'), replacementSha256: hash(operation.replacementSha256, 'replacementSha256'), outputSha256: hash(operation.outputSha256, 'outputSha256') };
    if (!ID.test(normalized.id) || normalized.replacementSha256 !== normalized.outputSha256) throw patchError('PATCH_SCHEMA', 'Operation identity or output hash is invalid.');
    return normalized;
  });
  if (new Set(operations.map(item => item.id)).size !== operations.length || new Set(operations.map(item => item.sourcePath)).size !== operations.length) throw patchError('PATCH_SCHEMA', 'Operation ids and target paths must be unique.');
  const manifest = { schemaVersion: 1, bundleId: text(input.bundleId, 'bundleId', 96, true), version: text(input.version, 'bundle version', 32, true), revision: text(input.revision, 'bundle revision', 128, true), applicability: { titleId, version: range(applicabilityInput.version, 'version'), firmware: range(applicabilityInput.firmware, 'firmware'), loaders: list(applicabilityInput.loaders, 'loaders'), storage: list(applicabilityInput.storage, 'storage'), formats: list(applicabilityInput.formats, 'formats') }, operations };
  if (!ID.test(manifest.bundleId) || !/^\d+(?:\.\d+){0,3}(?:[-+][a-z0-9.-]+)?$/i.test(manifest.version)) throw patchError('PATCH_SCHEMA', 'Bundle identity or version is invalid.');
  return Object.freeze({ manifest, sha256: crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex') });
}

function inside(root, candidate) { const relative = path.relative(root, candidate); return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)); }
function safeJoin(root, relative) { const target = path.resolve(root, ...relative.split('/')); if (!inside(path.resolve(root), target)) throw patchError('PATCH_PATH', 'Path escapes its managed root.'); return target; }
function allowedRoot(value, roots, label) { const target = path.resolve(String(value || '')); const allowed = roots.map(item => path.resolve(String(item))); if (!allowed.some(root => inside(root, target))) throw patchError('PATCH_ROOT', `${label} is outside the configured roots.`); if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw patchError('PATCH_ROOT', `${label} is unavailable.`); return target; }
function realFile(root, relative) { const target = safeJoin(root, relative); const stat = fs.lstatSync(target); if (!stat.isFile() || stat.isSymbolicLink() || !inside(fs.realpathSync(root), fs.realpathSync(target))) throw patchError('PATCH_PATH', 'Patch files must be contained regular files.'); return target; }
function sha256File(filename, maxBytes) { const stat = fs.statSync(filename); if (stat.size > maxBytes) throw patchError('PATCH_LIMIT', 'Patch file exceeds its byte limit.'); const digest = crypto.createHash('sha256'); const descriptor = fs.openSync(filename, 'r'); const buffer = Buffer.allocUnsafe(1024 * 1024); try { let bytes; do { bytes = fs.readSync(descriptor, buffer, 0, buffer.length, null); if (bytes) digest.update(buffer.subarray(0, bytes)); } while (bytes); } finally { fs.closeSync(descriptor); } return digest.digest('hex'); }
function atomicJson(filename, value) { fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o750 }); const temporary = `${filename}.${process.pid}.tmp`; fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); fs.renameSync(temporary, filename); }
function removeManaged(root, target) { const resolved = path.resolve(target); if (resolved === path.resolve(root) || !inside(path.resolve(root), resolved)) throw patchError('PATCH_PATH', 'Refusing to remove an unmanaged path.'); if (fs.existsSync(resolved)) fs.rmSync(resolved, { recursive: true, force: true }); }

function copyTree(source, target, limits) {
  const queue = [{ source, target }]; let files = 0; let bytes = 0;
  while (queue.length) {
    const current = queue.shift(); fs.mkdirSync(current.target, { recursive: true, mode: 0o750 });
    for (const entry of fs.readdirSync(current.source, { withFileTypes: true })) {
      const from = path.join(current.source, entry.name); const to = path.join(current.target, entry.name); const stat = fs.lstatSync(from);
      if (stat.isSymbolicLink()) throw patchError('PATCH_PATH', 'Symbolic links are not allowed in patch inputs.');
      if (stat.isDirectory()) queue.push({ source: from, target: to });
      else if (stat.isFile()) { files += 1; bytes += stat.size; if (files > limits.files || bytes > limits.bytes || stat.size > limits.fileBytes) throw patchError('PATCH_LIMIT', 'Patch copy exceeds configured limits.'); fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); }
      else throw patchError('PATCH_PATH', 'Only regular files and directories are supported.');
    }
  }
  return { files, bytes };
}

function compareVersions(left, right) { const a = String(left || '').split('.').map(Number); const b = String(right || '').split('.').map(Number); for (let index = 0; index < Math.max(a.length, b.length); index += 1) { const difference = (a[index] || 0) - (b[index] || 0); if (difference) return Math.sign(difference); } return 0; }
function rangeMatches(value, expected) { if (!expected.min && !expected.max) return true; if (!value) return false; return (!expected.min || compareVersions(value, expected.min) >= 0) && (!expected.max || compareVersions(value, expected.max) <= 0); }
function listMatches(value, expected) { return !expected.length || Boolean(value && expected.includes(String(value).toLowerCase())); }
function assertApplicable(applicability, context) { if (String(context.titleId || '').toUpperCase() !== applicability.titleId || !rangeMatches(context.version, applicability.version) || !rangeMatches(context.firmware, applicability.firmware) || !listMatches(context.loader, applicability.loaders) || !listMatches(context.storage, applicability.storage) || !listMatches(context.format, applicability.formats)) throw patchError('PATCH_APPLICABILITY', 'Patch bundle does not apply to the selected context.'); }

function createPatchBundleService({ sourceRoots = [], bundleRoots = [], stagingRoot, now = Date.now, limits: overrides = {} } = {}) {
  const root = path.resolve(String(stagingRoot || '')); const limits = Object.freeze({ ...DEFAULT_LIMITS, ...overrides }); fs.mkdirSync(root, { recursive: true, mode: 0o750 });
  async function apply({ manifest: input, sourceRoot, bundleRoot, context, applicationId = crypto.randomUUID() }) {
    const validated = validateManifest(input, limits); assertApplicable(validated.manifest.applicability, context || {});
    if (!ID.test(applicationId)) throw patchError('PATCH_SCHEMA', 'applicationId is invalid.');
    const source = allowedRoot(sourceRoot, sourceRoots, 'Source root'); const bundle = allowedRoot(bundleRoot, bundleRoots, 'Bundle root');
    const final = safeJoin(root, applicationId); const temporary = safeJoin(root, `.${applicationId}.tmp`); const failure = safeJoin(root, `${applicationId}.failed.json`);
    if (fs.existsSync(final)) throw patchError('PATCH_COLLISION', 'Patch staging output already exists.'); removeManaged(root, temporary);
    try {
      copyTree(source, temporary, limits);
      const metadata = path.join(temporary, '.chimera'); const backupRoot = path.join(metadata, 'rollback-files'); fs.mkdirSync(backupRoot, { recursive: true, mode: 0o750 });
      const records = [];
      for (const operation of validated.manifest.operations) {
        const original = realFile(source, operation.sourcePath); const target = realFile(temporary, operation.sourcePath); const replacement = realFile(bundle, operation.replacementPath);
        if (sha256File(original, limits.fileBytes) !== operation.sourceSha256 || sha256File(target, limits.fileBytes) !== operation.sourceSha256) throw patchError('PATCH_SOURCE_MISMATCH', `Source hash mismatch for ${operation.sourcePath}.`);
        if (sha256File(replacement, limits.fileBytes) !== operation.replacementSha256) throw patchError('PATCH_REPLACEMENT_MISMATCH', `Replacement hash mismatch for ${operation.replacementPath}.`);
        const backup = safeJoin(backupRoot, operation.sourcePath); fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o750 }); fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
        if (sha256File(backup, limits.fileBytes) !== operation.sourceSha256) throw patchError('PATCH_BACKUP_MISMATCH', 'Rollback backup verification failed.');
        const output = `${target}.chimera-patching`; fs.copyFileSync(replacement, output, fs.constants.COPYFILE_EXCL);
        if (sha256File(output, limits.fileBytes) !== operation.outputSha256) throw patchError('PATCH_OUTPUT_MISMATCH', `Output hash mismatch for ${operation.sourcePath}.`);
        fs.renameSync(output, target); records.push({ path: operation.sourcePath, sourceSha256: operation.sourceSha256, outputSha256: operation.outputSha256, backupPath: path.posix.join('rollback-files', operation.sourcePath) });
      }
      const rollback = { schemaVersion: 1, applicationId, bundleId: validated.manifest.bundleId, bundleVersion: validated.manifest.version, manifestSha256: validated.sha256, createdAt: Number(now()), records };
      atomicJson(path.join(metadata, 'patch-manifest.json'), { ...validated.manifest, manifestSha256: validated.sha256 }); atomicJson(path.join(metadata, 'patch-rollback.json'), rollback);
      for (const record of records) if (sha256File(safeJoin(temporary, record.path), limits.fileBytes) !== record.outputSha256) throw patchError('PATCH_OUTPUT_MISMATCH', 'Final output verification failed.');
      fs.renameSync(temporary, final); if (fs.existsSync(failure)) fs.unlinkSync(failure);
      return { applicationId, outputRoot: final, manifestSha256: validated.sha256, state: 'applied', originalUntouched: true, outputsVerified: true, rollback };
    } catch (error) { removeManaged(root, temporary); atomicJson(failure, { schemaVersion: 1, applicationId, bundleId: validated.manifest.bundleId, failedAt: Number(now()), code: error.code || 'PATCH_FAILED', message: String(error.message || error).slice(0, 500) }); throw error; }
  }
  async function rollback(applicationId) {
    if (!ID.test(String(applicationId || ''))) throw patchError('PATCH_SCHEMA', 'applicationId is invalid.');
    const final = safeJoin(root, applicationId); if (!fs.existsSync(final) || !fs.statSync(final).isDirectory()) throw patchError('PATCH_NOT_FOUND', 'Patched staging output was not found.');
    const metadata = path.join(final, '.chimera'); const rollbackManifest = JSON.parse(fs.readFileSync(path.join(metadata, 'patch-rollback.json'), 'utf8'));
    if (rollbackManifest.schemaVersion !== 1 || rollbackManifest.applicationId !== applicationId || !Array.isArray(rollbackManifest.records)) throw patchError('PATCH_ROLLBACK_MANIFEST', 'Rollback manifest is invalid.');
    for (const record of rollbackManifest.records) { relativePath(record.path, 'rollback path'); relativePath(record.backupPath, 'backup path'); if (!HASH.test(record.sourceSha256) || !HASH.test(record.outputSha256)) throw patchError('PATCH_ROLLBACK_MANIFEST', 'Rollback hashes are invalid.'); if (sha256File(realFile(final, record.path), limits.fileBytes) !== record.outputSha256 || sha256File(realFile(metadata, record.backupPath), limits.fileBytes) !== record.sourceSha256) throw patchError('PATCH_ROLLBACK_MISMATCH', 'Rollback preflight verification failed.'); }
    const temporary = safeJoin(root, `.${applicationId}.rollback`); const patched = safeJoin(root, `.${applicationId}.patched`); removeManaged(root, temporary); removeManaged(root, patched);
    copyTree(final, temporary, limits);
    try {
      for (const record of rollbackManifest.records) { const target = safeJoin(temporary, record.path); const backup = safeJoin(path.join(temporary, '.chimera'), record.backupPath); const output = `${target}.chimera-rollback`; fs.copyFileSync(backup, output, fs.constants.COPYFILE_EXCL); if (sha256File(output, limits.fileBytes) !== record.sourceSha256) throw patchError('PATCH_ROLLBACK_MISMATCH', 'Rollback output verification failed.'); fs.renameSync(output, target); }
      atomicJson(path.join(temporary, '.chimera', 'patch-rollback-result.json'), { schemaVersion: 1, applicationId, rolledBackAt: Number(now()), outputsVerified: true });
      fs.renameSync(final, patched); try { fs.renameSync(temporary, final); } catch (error) { fs.renameSync(patched, final); throw error; } removeManaged(root, patched);
      return { applicationId, outputRoot: final, state: 'rolled-back', outputsVerified: true };
    } catch (error) { removeManaged(root, temporary); throw error; }
  }
  return Object.freeze({ apply, rollback, validateManifest: value => validateManifest(value, limits) });
}

module.exports = { createPatchBundleService, validateManifest };
