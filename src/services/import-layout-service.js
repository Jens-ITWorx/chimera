'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { L } = require('../core/localized-message');
const { sanitizeRelativePath } = require('./import-upload-service');
const { validateManifest } = require('./portable-manifest-service');

function failure(code) {
  return Object.assign(new Error(L('The managed import layout could not be verified; staging is preserved.', 'De beheerde importindeling kon niet worden geverifieerd; staging blijft bewaard.')), { code, statusCode: 409 });
}
function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return !relative || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
function confined(root, relative) {
  const candidate = path.resolve(root, ...sanitizeRelativePath(relative).split('/'));
  if (!inside(root, candidate)) throw failure('IMPORT_LAYOUT_PATH');
  let ancestor = candidate;
  while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
  if (!inside(fs.realpathSync(root), fs.realpathSync(ancestor)) || fs.existsSync(candidate) && fs.lstatSync(candidate).isSymbolicLink()) throw failure('IMPORT_LAYOUT_PATH');
  return candidate;
}
async function hash(filename) {
  const digest = crypto.createHash('sha256');
  for await (const bytes of fs.createReadStream(filename)) digest.update(bytes);
  return digest.digest('hex');
}
async function matches(filename, item) {
  return fs.existsSync(filename) && fs.statSync(filename).isFile() && fs.statSync(filename).size === item.size && await hash(filename) === item.sha256;
}

async function verifyTree(root, expected, allowedDirectories = []) {
  const directories = new Set(allowedDirectories);
  for (const relative of expected.keys()) {
    const parts = relative.split('/'); parts.pop();
    while (parts.length) { directories.add(parts.join('/')); parts.pop(); }
  }
  const pending = [''], seen = new Set();
  while (pending.length) {
    const relative = pending.pop();
    for (const entry of fs.readdirSync(relative ? confined(root, relative) : root, { withFileTypes: true })) {
      const name = [relative, entry.name].filter(Boolean).join('/');
      if (entry.isSymbolicLink()) throw failure('IMPORT_LAYOUT_PATH');
      if (entry.isDirectory()) { if (!directories.has(name)) throw failure('IMPORT_LAYOUT_EXTRA'); pending.push(name); }
      else {
        const item = expected.get(name);
        if (!item) throw failure('IMPORT_LAYOUT_EXTRA');
        if (!await matches(confined(root, name), item)) throw failure('IMPORT_LAYOUT_HASH');
        seen.add(name);
      }
    }
  }
  if (seen.size !== expected.size) throw failure('IMPORT_LAYOUT_HASH');
}

async function prepareImportLayout({ sourceRoot, outputRoot, components, manifest, manifestBytes, afterFile = () => {}, withCapacity = (_bytes, work) => work() }) {
  if (inside(fs.realpathSync(sourceRoot), fs.realpathSync(outputRoot)) || inside(fs.realpathSync(outputRoot), fs.realpathSync(sourceRoot))) throw failure('IMPORT_LAYOUT_PATH');
  if (!Buffer.isBuffer(manifestBytes) || manifestBytes.length > 1024 * 1024) throw failure('IMPORT_LAYOUT_MANIFEST');
  if (!validateManifest(manifest).valid) throw failure('IMPORT_LAYOUT_MANIFEST');
  if (manifest.components.some(item => item.type === 'dump_folder' && !(item.platform === 'ps5' && /(?:^|\/)sce_sys\/param\.json$/.test(item.originalRelativePath) && item.normalizedRelativePath === 'base/sce_sys/param.json'))) throw failure('IMPORT_LAYOUT_UNSUPPORTED');
  const mappings = new Map();
  for (const item of manifest.components) {
    const original = components.find(file => file.relativePath === item.originalRelativePath);
    if (!original || original.sha256 !== item.sha256 || original.size !== item.size || mappings.has(item.originalRelativePath)) throw failure('IMPORT_LAYOUT_IDENTITY');
    mappings.set(item.originalRelativePath, item.normalizedRelativePath);
  }
  const occupied = new Set();
  const files = components.map(item => {
    const relative = mappings.get(item.relativePath) || item.relativePath;
    const normalized = sanitizeRelativePath(relative);
    if (normalized.split('/')[0].toLowerCase() === '.chimera' || item.relativePath.split('/')[0].toLowerCase() === '.chimera') throw failure('IMPORT_LAYOUT_RESERVED');
    const key = normalized.toLowerCase();
    if (occupied.has(key)) throw failure('IMPORT_LAYOUT_COLLISION');
    occupied.add(key);
    return { ...item, targetRelativePath: normalized };
  });
  const manifestEvidence = { size: manifestBytes.length, sha256: crypto.createHash('sha256').update(manifestBytes).digest('hex') };
  const sourceEvidence = new Map(files.map(item => [item.relativePath, item]));
  sourceEvidence.set('.chimera/manifest.json', manifestEvidence);
  const outputEvidence = new Map(files.map(item => [item.targetRelativePath, item]));
  outputEvidence.set('.chimera/manifest.json', manifestEvidence);
  const marker = confined(outputRoot, '.chimera/import-finalization.json');
  if (fs.existsSync(marker)) {
    if (fs.statSync(marker).size > 4096 || JSON.parse(fs.readFileSync(marker)).jobId !== manifest.import.jobId) throw failure('IMPORT_LAYOUT_MANIFEST');
    outputEvidence.set('.chimera/import-finalization.json', { size: fs.statSync(marker).size, sha256: await hash(marker) });
  }
  // Files cannot shadow another component's parent directory, even on a case-sensitive host.
  for (const key of occupied) {
    const parts = key.split('/'); parts.pop();
    while (parts.length) { if (occupied.has(parts.join('/'))) throw failure('IMPORT_LAYOUT_COLLISION'); parts.pop(); }
  }
  const manifestPath = confined(outputRoot, '.chimera/manifest.json');
  let requiredBytes = fs.existsSync(manifestPath) ? 0 : manifestBytes.length;
  const needsCopy = new Set();
  for (const [index, item] of files.entries()) {
    const source = confined(sourceRoot, item.relativePath);
    if (!await matches(source, item)) throw failure('IMPORT_LAYOUT_HASH');
    const target = confined(outputRoot, item.targetRelativePath);
    if (fs.existsSync(target)) { if (!await matches(target, item)) throw failure('IMPORT_LAYOUT_HASH'); }
    else {
      const partial = confined(outputRoot, `.chimera/layout-parts/${index}.part`);
      if (fs.existsSync(partial)) {
        if (!fs.statSync(partial).isFile()) throw failure('IMPORT_LAYOUT_PATH');
        if (await matches(partial, item)) continue;
        // An owned incomplete part can be removed before reserving space for a replacement.
        fs.unlinkSync(partial);
      }
      needsCopy.add(index);
      requiredBytes += item.size;
    }
  }
  const space = fs.statfsSync(outputRoot);
  const available = Number(space.bavail) * Number(space.bsize);
  if (!Number.isSafeInteger(requiredBytes) || !Number.isSafeInteger(available) || available < requiredBytes) throw failure('IMPORT_LAYOUT_SPACE');
  return withCapacity(requiredBytes, async (lease) => {
    const parts = confined(outputRoot, '.chimera/layout-parts');
    fs.mkdirSync(parts, { recursive: true, mode: 0o750 });
    let remaining = requiredBytes;
    for (const [index, item] of files.entries()) {
      const source = confined(sourceRoot, item.relativePath);
      const target = confined(outputRoot, item.targetRelativePath);
      if (!fs.existsSync(target)) {
        const partial = confined(outputRoot, `.chimera/layout-parts/${index}.part`);
        if (needsCopy.has(index)) {
          if (remaining > 0) lease?.assertCurrent({ requiredBytes: remaining });
          await fs.promises.copyFile(source, partial, fs.constants.COPYFILE_EXCL);
          remaining -= item.size;
        }
        if (!await matches(partial, item) || !await matches(source, item)) throw failure('IMPORT_LAYOUT_HASH');
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o750 });
        confined(outputRoot, item.targetRelativePath);
        if (fs.existsSync(target)) throw failure('IMPORT_LAYOUT_COLLISION');
        fs.renameSync(partial, target);
      }
      if (!await matches(target, item)) throw failure('IMPORT_LAYOUT_HASH');
      await afterFile({ relativePath: item.targetRelativePath });
    }
    if (fs.existsSync(manifestPath)) {
      if (!fs.readFileSync(manifestPath).equals(manifestBytes)) throw failure('IMPORT_LAYOUT_MANIFEST');
    } else {
      if (remaining < manifestBytes.length) throw failure('IMPORT_LAYOUT_SPACE');
      if (remaining > 0) lease?.assertCurrent({ requiredBytes: remaining });
      fs.writeFileSync(manifestPath, manifestBytes, { flag: 'wx', mode: 0o600 });
    }
    // Earlier files may change while later files are copied. Check the frozen set again.
    await verifyTree(sourceRoot, sourceEvidence);
    await verifyTree(outputRoot, outputEvidence, ['.chimera/layout-parts']);
    return { state: 'applied', componentCount: files.length };
  });
}

module.exports = { prepareImportLayout };
