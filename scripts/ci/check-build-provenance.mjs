import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const sha = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const digest = /^sha256:[0-9a-f]{64}$/;
const workflows = ['.gitea/workflows/ci.yml', '.gitea/workflows/managed-validation.yml'];
const nativeArgs = ['LIBARCHIVE_COMMIT', 'PS5_PAYLOAD_SDK_SHA256', 'PUP_UNPACKER_COMMIT', 'BDJ_SDK_COMMIT', 'LIBPROSPEROPKG_COMMIT', 'PS5UPLOAD_COMMIT'];
const patches = [
  'tools/chimera-prospero-bridge/patches/0001-stream-large-package-assembly.patch',
  'payloads/ps5upload-rest-recovery/upstream.patch',
];

export function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}: ${result.stderr.trim().slice(0, 400)}`);
  return result.stdout;
}

export function sourceBuildInputs(read) {
  const dockerfile = read('Dockerfile');
  const bases = new Set(), stages = new Set();
  for (const [, base, stage] of dockerfile.matchAll(/^FROM (\S+) AS ([\w-]+)$/gm)) {
    if (!stages.has(base)) {
      if (!digest.test(base.split('@')[1] || '')) throw new Error(`Unpinned image base: ${base}`);
      bases.add(base);
    }
    stages.add(stage);
  }
  if (bases.size === 0 || !stages.has('runtime')) throw new Error('Runtime build stages missing.');
  const actions = new Set();
  for (const file of workflows) {
    for (const [, action] of read(file).matchAll(/^\s*(?:- )?uses:\s+(\S+)/gm)) {
      if (!sha.test(action.split('@')[1] || '')) throw new Error(`Unpinned build action: ${action}`);
      actions.add(action);
    }
  }
  const revisions = Object.fromEntries(nativeArgs.map(name => {
    const actual = dockerfile.match(new RegExp(`^ARG ${name}=([0-9a-f]+)$`, 'm'))?.[1] || '';
    if (name.endsWith('SHA256') ? !digest.test('sha256:' + actual) : !sha.test(actual)) throw new Error(`Native build input missing: ${name}`);
    return [name, actual];
  }));
  const hashes = Object.fromEntries([...patches, 'Dockerfile', 'package-lock.json'].map(file => {
    const value = read(file);
    if (!value.trim()) throw new Error(`Build input missing: ${file}`);
    return [file, createHash('sha256').update(value).digest('hex')];
  }));
  return { bases: [...bases].sort(), actions: [...actions].sort(), revisions, hashes };
}

export function pinnedInputs(inputs) {
  const { bases, actions, revisions, hashes } = inputs;
  return { bases, actions, revisions, patches: Object.fromEntries(patches.map(file => [file, hashes[file]])) };
}

export function checkBuildInputLock(inputs, lock) {
  if (JSON.stringify(pinnedInputs(inputs)) !== JSON.stringify(lock)) throw new Error('Build inputs differ from scripts/ci/build-inputs.lock.json.');
}

export function buildProvenance({ source, tree, inspect, metadata, inputs, syft, tools }) {
  const labels = inspect.Config?.Labels || {};
  const id = inspect.Id;
  const manifest = metadata['containerimage.digest'];
  const scan = syft.source?.metadata;
  const config = metadata['containerimage.config.digest'] || scan?.imageID;
  if (!sha.test(source) || !sha.test(tree) || labels['org.opencontainers.image.revision'] !== source || labels['org.opencontainers.image.source-tree'] !== tree) {
    throw new Error('Image source revision or tree does not match the checkout.');
  }
  const sameLayers = inspect.RootFS?.Layers?.length > 0
    && JSON.stringify(inspect.RootFS.Layers) === JSON.stringify(scan?.layers?.map(layer => layer.digest));
  const dockerExportMatched = id === manifest && scan?.userInput === id && sameLayers;
  if (!digest.test(manifest) || !digest.test(config) || scan?.imageID !== config
      || !(dockerExportMatched || id === config && metadata['containerimage.config.digest'] === config)) {
    throw new Error('Build metadata, local image and SBOM do not identify the same artifact.');
  }
  return { schema: 1, source, tree, image: { id, manifest, config }, buildId: labels['org.opencontainers.image.version'], inputs, tools };
}

export function checkedMetadata(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}
