import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildProvenance, checkBuildInputLock, checkedMetadata, run, sourceBuildInputs } from './check-build-provenance.mjs';

const expectedSyft = '1.57.2';
const nativeFiles = [
  '/usr/local/bin/ps5-pup-unpacker',
  '/usr/local/bin/chimera-process-guard',
  '/usr/local/bin/chimera-atomic-publish',
  '/usr/local/bin/chimera-archive-reader',
  '/opt/bdj-sdk/host/jdk8/bin/java',
  '/opt/bdj-sdk/host/jdk8/bin/javac',
  '/opt/chimera-prospero-bridge/chimera-prospero-bridge',
  '/opt/chimera-fpkg-cli/chimera-fpkg-cli',
];
const hashFiles = `
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const entries = process.argv.slice(1).map(file => ({
  file, hash: createHash('sha256').update(readFileSync(file)).digest('hex')
}));
const java = spawnSync('/opt/bdj-sdk/host/jdk8/bin/java', ['-version'], { encoding: 'utf8' });
if (java.status !== 0) throw new Error('Packaged Java version could not be read.');
process.stdout.write(JSON.stringify({ files: entries, node: process.versions.node, java: java.stderr.split(String.fromCharCode(10))[0] }));
`;

function arg(name) {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1] : '';
  if (!value || value.startsWith('--')) throw new Error(`Required argument ${name}`);
  return value;
}

function main() {
  const image = arg('--image');
  const syftCli = arg('--syft');
  const metadata = checkedMetadata(arg('--build-metadata'));
  const out = resolve(arg('--out'));
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{0,191}$/.test(image)) throw new Error('Invalid local image reference.');
  const inspect = JSON.parse(run('docker', ['image', 'inspect', image]))[0];
  if (!/^sha256:[0-9a-f]{64}$/.test(inspect.Id)) throw new Error('Missing local image identity.');
  const candidate = process.argv.includes('--source') ? arg('--source') : run('git', ['rev-parse', 'HEAD']).trim();
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(candidate)) throw new Error('Provide the exact source Git SHA.');
  const source = run('git', ['rev-parse', `${candidate}^{commit}`]).trim();
  const tree = run('git', ['rev-parse', `${source}^{tree}`]).trim();
  const readSource = file => run('git', ['show', `${source}:${file}`]);
  const inputs = sourceBuildInputs(readSource);
  checkBuildInputLock(inputs, JSON.parse(readSource('scripts/ci/build-inputs.lock.json')));
  const version = run(syftCli, ['version']).match(/^Version:\s+(\S+)/m)?.[1];
  if (version !== expectedSyft) throw new Error(`Syft ${expectedSyft} is required.`);
  const raw = run(syftCli, ['scan', `docker:${inspect.Id}`, '-o', 'syft-json']);
  const syft = JSON.parse(raw);
  if (!syft.artifacts?.some(item => item.type === 'deb') || !syft.artifacts?.some(item => item.type === 'npm')) {
    throw new Error('The runtime SBOM must include installed OS and npm components.');
  }
  const runImage = (entrypoint, args) => run('docker', ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges:true', '--entrypoint', entrypoint, inspect.Id, ...args]);
  const runtime = JSON.parse(runImage('node', ['-e', hashFiles, '--', ...nativeFiles]));
  const upstream = JSON.parse(runImage('cat', ['/usr/share/src/LibProsperoPkg-9084c0e-streaming/CHIMERA_UPSTREAM_PROVENANCE.json']));
  const patch = inputs.hashes['tools/chimera-prospero-bridge/patches/0001-stream-large-package-assembly.patch'];
  if (upstream.revision !== inputs.revisions.LIBPROSPEROPKG_COMMIT || upstream.patch?.sha256 !== patch || upstream.license !== 'GPL-3.0-or-later') {
    throw new Error('The image does not contain the expected upstream revision, patch and licence.');
  }
  const provenance = buildProvenance({ source, tree, inspect, metadata, inputs, syft, tools: {
    syft: version, node: runtime.node, java: runtime.java, buildx: run('docker', ['buildx', 'version']).trim(),
  } });
  provenance.native = runtime.files;
  const temporary = mkdtempSync(join(tmpdir(), 'chimera-sbom-'));
  try {
    const file = join(temporary, 'scan.json');
    writeFileSync(file, raw, { mode: 0o600 });
    const sbom = JSON.parse(run(syftCli, ['convert', file, '-o', 'cyclonedx-json']));
    const identity = sbom.metadata.component;
    identity.properties = [...(identity.properties || []), { name: 'chimera:image-config', value: provenance.image.config },
      { name: 'chimera:image-manifest', value: provenance.image.manifest }];
    for (const { file, hash } of runtime.files) sbom.components.push({
      type: 'file', name: file, 'bom-ref': `chimera-native:${file}`, hashes: [{ alg: 'SHA-256', content: hash }],
    });
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'chimera-image.cdx.json'), JSON.stringify(sbom, null, 2) + '\n');
    writeFileSync(join(out, 'chimera-image-provenance.json'), JSON.stringify(provenance, null, 2) + '\n');
    console.log(`Image SBOM and provenance verified for ${provenance.image.manifest} (${sbom.components.length} components).`);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

try { main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
