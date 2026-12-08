'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_ARTIFACTS = 500;
const MAX_STAGE_BYTES = 16 * 1024 * 1024 * 1024;

function rootId(root) {
  return crypto.createHash('sha256').update(root).digest('hex').slice(0, 16);
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function createPlatformArtifactStagingService({ settings, allowedRoots, autoloader, now = () => Date.now(), uuid = () => crypto.randomUUID() } = {}) {
  function candidates() {
    const configured = typeof allowedRoots === 'function' ? allowedRoots() : allowedRoots;
    return [...new Set((Array.isArray(configured) ? configured : []).map(value => path.resolve(String(value))))]
      .flatMap(root => {
        try {
          const realPath = fs.realpathSync(root);
          if (!fs.statSync(realPath).isDirectory()) return [];
          return [{ id: rootId(realPath), label: path.basename(realPath) || realPath, path: realPath }];
        } catch (_) { return []; }
      });
  }

  function publicRoots() {
    return candidates().map(({ id, label }) => ({ id, label }));
  }

  function records() {
    const value = settings?.get?.('platformArtifacts.records', []);
    return Array.isArray(value) ? value.slice(0, MAX_ARTIFACTS) : [];
  }

  function runs() {
    const value = settings?.get?.('platformArtifacts.stageRuns', []);
    return Array.isArray(value) ? value.slice(0, 100) : [];
  }

  function storeRecords(value) {
    settings?.set?.('platformArtifacts.records', value.slice(-MAX_ARTIFACTS));
  }

  function storeRuns(value) {
    settings?.set?.('platformArtifacts.stageRuns', value.slice(-100));
  }

  function resolveRoot(id) {
    const root = candidates().find(item => item.id === String(id || ''));
    if (!root) throw new Error('Select an available semantic artifact root');
    return root;
  }

  function resolveRelative(root, relativePath, { mustExist = true } = {}) {
    const relative = String(relativePath || '').trim();
    if (!relative || path.isAbsolute(relative) || relative.includes('\0')) throw new Error('A safe root-relative artifact path is required');
    const candidate = path.resolve(root.path, relative);
    const relation = path.relative(root.path, candidate);
    if (!relation || relation === '..' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) throw new Error('Artifact path escapes the selected semantic root');
    if (!mustExist) return candidate;
    const stat = fs.lstatSync(candidate);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Artifact must be a regular file without symlinks');
    const real = fs.realpathSync(candidate);
    const realRelation = path.relative(root.path, real);
    if (!realRelation || realRelation.startsWith(`..${path.sep}`) || path.isAbsolute(realRelation)) throw new Error('Artifact resolves outside the selected semantic root');
    return real;
  }

  async function inspect(input = {}) {
    const root = resolveRoot(input.rootId);
    const sourcePath = resolveRelative(root, input.relativePath);
    const stat = fs.statSync(sourcePath);
    if (stat.size <= 0 || stat.size > MAX_STAGE_BYTES) throw new Error('Artifact size is outside the supported staging quota');
    const sha256 = await hashFile(sourcePath);
    const relativePath = path.relative(root.path, sourcePath);
    const id = crypto.createHash('sha256').update(`${root.id}:${relativePath}:${sha256}`).digest('hex').slice(0, 24);
    const record = {
      id,
      rootId: root.id,
      rootLabel: root.label,
      relativePath,
      fileName: path.basename(sourcePath),
      size: stat.size,
      sha256,
      lifecycleState: 'hashed',
      observedAt: new Date(now()).toISOString(),
      reviewedAt: null,
      stagedAt: null,
      installed: false,
    };
    const current = records().filter(item => item.id !== id);
    current.push(record);
    storeRecords(current);
    return record;
  }

  function review(input = {}) {
    const current = records();
    const index = current.findIndex(item => item.id === String(input.artifactId || ''));
    if (index < 0) throw new Error('Artifact evidence was not found');
    const expected = String(input.sha256 || '').toLowerCase();
    if (expected !== current[index].sha256) throw new Error('Exact SHA-256 confirmation does not match the inspected artifact');
    current[index] = {
      ...current[index],
      lifecycleState: 'reviewed',
      reviewedAt: new Date(now()).toISOString(),
      upstreamBindingId: String(input.upstreamBindingId || '').trim() || null,
      upstreamRevision: String(input.upstreamRevision || '').trim() || null,
    };
    storeRecords(current);
    return current[index];
  }

  async function stageAutoloader(input = {}) {
    const preview = autoloader.preview({ id: String(input.profileId || '') });
    if (preview.blocked) throw new Error('Autoloader compatibility preflight contains a blocking finding');
    const target = resolveRoot(input.targetRootId);
    const selected = [...new Set(Array.isArray(input.artifactIds) ? input.artifactIds.map(String) : [])]
      .map(id => records().find(item => item.id === id))
      .filter(Boolean);
    const byName = new Map(selected.map(item => [item.fileName, item]));
    const missing = preview.profile.payloads.filter(fileName => !byName.has(fileName));
    if (missing.length) throw new Error(`Reviewed artifacts are missing for: ${missing.join(', ')}`);
    if (selected.some(item => item.lifecycleState !== 'reviewed')) throw new Error('Every staged artifact requires explicit SHA-256 review');
    const bytes = selected.reduce((total, item) => total + Number(item.size || 0), 0);
    if (bytes <= 0 || bytes > MAX_STAGE_BYTES) throw new Error('Staging plan exceeds the bounded quota');
    if (typeof fs.statfsSync === 'function') {
      const disk = fs.statfsSync(target.path);
      const free = Number(disk.bavail) * Number(disk.bsize);
      if (Number.isFinite(free) && bytes + 1024 * 1024 > free) throw new Error('Selected semantic root has insufficient free space');
    }
    const destination = path.join(target.path, preview.directory);
    if (fs.existsSync(destination)) throw new Error('Destination already exists; Chimera never overwrites an autoloader directory silently');
    const runId = uuid();
    const temporary = path.join(target.path, `.${preview.directory}.chimera-${runId}`);
    const createdAt = new Date(now()).toISOString();
    let run = { id: runId, profileId: preview.profile.id, targetRootId: target.id, directory: preview.directory, bytes, lifecycleState: 'staging', createdAt, updatedAt: createdAt, installed: false };
    storeRuns([...runs(), run]);
    try {
      fs.mkdirSync(temporary, { recursive: false });
      for (const fileName of preview.profile.payloads) {
        const artifact = byName.get(fileName);
        const sourceRoot = resolveRoot(artifact.rootId);
        const source = resolveRelative(sourceRoot, artifact.relativePath);
        const targetPath = path.join(temporary, fileName);
        await fs.promises.copyFile(source, targetPath, fs.constants.COPYFILE_EXCL);
        const copiedHash = await hashFile(targetPath);
        if (copiedHash !== artifact.sha256) throw new Error(`Staged hash mismatch for ${fileName}`);
      }
      fs.writeFileSync(path.join(temporary, 'autoload.txt'), preview.autoloadText, { encoding: 'utf8', flag: 'wx' });
      const manifest = {
        schemaVersion: 1,
        runId,
        generatedAt: createdAt,
        profile: preview.profile,
        artifacts: preview.profile.payloads.map(fileName => {
          const artifact = byName.get(fileName);
          return { fileName, size: artifact.size, sha256: artifact.sha256, evidenceId: artifact.id };
        }),
        lifecycleState: 'staged',
        installed: false,
      };
      fs.writeFileSync(path.join(temporary, 'chimera-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(temporary, destination);
      const stagedAt = new Date(now()).toISOString();
      const current = records().map(item => selected.some(selectedItem => selectedItem.id === item.id) ? { ...item, lifecycleState: 'staged', stagedAt, installed: false } : item);
      storeRecords(current);
      run = { ...run, lifecycleState: 'staged', stagedAt, updatedAt: stagedAt, manifest, destinationLabel: `${target.label}/${preview.directory}` };
      storeRuns([...runs().filter(item => item.id !== runId), run]);
      return run;
    } catch (error) {
      try { if (fs.existsSync(temporary)) fs.rmSync(temporary, { recursive: true, force: true }); } catch (_) {}
      run = { ...run, lifecycleState: 'failed', error: String(error.message || error), updatedAt: new Date(now()).toISOString() };
      storeRuns([...runs().filter(item => item.id !== runId), run]);
      throw error;
    }
  }

  return Object.freeze({
    roots: () => ({ roots: publicRoots(), rawPathsExposed: false }),
    list: () => ({ artifacts: records(), stageRuns: runs(), lifecycle: ['observed', 'hashed', 'reviewed', 'staged'], installedDerived: false }),
    inspect,
    review,
    stageAutoloader,
  });
}

module.exports = { createPlatformArtifactStagingService, hashFile };
