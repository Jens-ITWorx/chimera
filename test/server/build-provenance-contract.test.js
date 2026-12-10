'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n');

test('build inputs require pinned bases and actions, native revisions and patch contents', async () => {
  const { checkBuildInputLock, sourceBuildInputs } = await import('../../scripts/ci/check-build-provenance.mjs');
  const inputs = sourceBuildInputs(read);
  const lock = JSON.parse(read('scripts/ci/build-inputs.lock.json'));
  assert.doesNotThrow(() => checkBuildInputLock(inputs, lock));
  assert.equal(inputs.bases.length, 5);
  assert.ok(inputs.actions.every(value => /@[a-f0-9]{40}$/.test(value)));
  assert.ok(inputs.revisions.LIBPROSPEROPKG_COMMIT);
  assert.throws(() => sourceBuildInputs(file => file === 'Dockerfile' ? read(file).replace(/@sha256:[a-f0-9]{64}/, '') : read(file)), /Unpinned image base/);
  assert.throws(() => sourceBuildInputs(file => file.endsWith('ci.yml') ? read(file).replace(/@[a-f0-9]{40}/, '@v4') : read(file)), /Unpinned build action/);
  assert.throws(() => sourceBuildInputs(file => file === 'Dockerfile' ? read(file).replace(/^ARG LIBARCHIVE_COMMIT=.*$/m, '') : read(file)), /Native build input missing/);
  assert.throws(() => sourceBuildInputs(file => file.endsWith('.patch') ? '' : read(file)), /Build input missing/);
  const changed = sourceBuildInputs(file => file.endsWith('.patch') ? read(file) + '\n# changed\n' : read(file));
  assert.throws(() => checkBuildInputLock(changed, lock), /Build inputs differ/);
});

test('provenance binds checkout, image and SBOM; Docker secrets never enter the result', async () => {
  const { buildProvenance } = await import('../../scripts/ci/check-build-provenance.mjs');
  const source = 'a'.repeat(40), tree = 'b'.repeat(40), id = 'sha256:' + 'c'.repeat(64), manifest = 'sha256:' + 'd'.repeat(64);
  const result = buildProvenance({
    source, tree, inspect: { Id: id, Config: { Labels: {
      'org.opencontainers.image.revision': source, 'org.opencontainers.image.source-tree': tree,
      'org.opencontainers.image.version': 'test-fixture', fixture: 'secret-marker',
    }, Env: ['APP_SECRET_KEY=secret-marker'] } }, metadata: { 'containerimage.digest': manifest, 'containerimage.config.digest': id },
    syft: { source: { metadata: { imageID: id } } }, inputs: {}, tools: {},
  });
  assert.deepEqual(result.image, { id, manifest, config: id });
  assert.doesNotMatch(JSON.stringify(result), /secret-marker/);
  assert.throws(() => buildProvenance({
    source, tree, inspect: { Id: id, Config: { Labels: { 'org.opencontainers.image.revision': source, 'org.opencontainers.image.source-tree': tree } } },
    metadata: { 'containerimage.digest': manifest, 'containerimage.config.digest': id },
    syft: { source: { metadata: { imageID: manifest } } },
  }), /do not identify the same artifact/);
});

test('a BuildKit export without the config field verifies the local index and ordered layers', async () => {
  const { buildProvenance } = await import('../../scripts/ci/check-build-provenance.mjs');
  const source = 'a'.repeat(40), tree = 'b'.repeat(40), config = 'sha256:' + 'c'.repeat(64), manifest = 'sha256:' + 'd'.repeat(64);
  const layer = 'sha256:' + 'e'.repeat(64);
  const info = {
    source, tree, inputs: {}, tools: {}, metadata: { 'containerimage.digest': manifest },
    inspect: { Id: manifest, RootFS: { Layers: [layer] }, Config: { Labels: {
      'org.opencontainers.image.revision': source, 'org.opencontainers.image.source-tree': tree,
    } } },
    syft: { source: { metadata: { imageID: config, userInput: manifest, layers: [{ digest: layer }] } } },
  };
  assert.deepEqual(buildProvenance(info).image, { id: manifest, manifest, config });
  info.syft.source.metadata.layers[0].digest = 'sha256:' + 'f'.repeat(64);
  assert.throws(() => buildProvenance(info), /do not identify the same artifact/);
});
