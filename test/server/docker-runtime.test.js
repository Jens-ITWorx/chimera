'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('Docker runtime includes the bundled community game-hash catalog', () => {
  const root = path.resolve(__dirname, '..', '..');
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'data', 'game_hashes.json'), 'utf8'));

  assert.match(dockerfile, /^COPY --chown=chimera:chimera data \.\/data$/m);
  assert.equal(catalog.version, 1);
  assert.ok(Array.isArray(catalog.hashes));
});

test('git archives preserve Linux shell entrypoints with LF endings', () => {
  const root = path.resolve(__dirname, '..', '..');
  const attributes = fs.readFileSync(path.join(root, '.gitattributes'), 'utf8');
  const entrypoint = fs.readFileSync(path.join(root, 'docker', 'entrypoint.sh'));

  assert.match(attributes, /^\*\.sh text eol=lf$/m);
  assert.equal(entrypoint.includes(Buffer.from('\r\n')), false);
  assert.equal(entrypoint.subarray(0, 10).toString(), '#!/bin/sh\n');
});

test('git archives preserve canonical migration checksums with LF endings', () => {
  const root = path.resolve(__dirname, '..', '..');
  const attributes = fs.readFileSync(path.join(root, '.gitattributes'), 'utf8');
  const migrationsDir = path.join(root, 'src', 'database', 'migrations');
  const migrations = fs.readdirSync(migrationsDir).filter((name) => name.endsWith('.js'));

  assert.match(attributes, /^src\/database\/migrations\/\*\.js text eol=lf$/m);
  assert.ok(migrations.length > 0);
  for (const migration of migrations) {
    const contents = fs.readFileSync(path.join(migrationsDir, migration));
    assert.equal(contents.includes(Buffer.from('\r\n')), false, `${migration} must use LF endings`);
  }
});

test('production deploy is runnerless and image provenance is explicit', () => {
  const root = path.resolve(__dirname, '..', '..');
  assert.equal(
    fs.existsSync(path.join(root, '.gitea', 'workflows', 'unraid-deploy.yml')),
    false,
  );

  const compose = fs.readFileSync(path.join(root, 'compose.yaml'), 'utf8');
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const dockerignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8');
  assert.match(compose, /CHIMERA_SOURCE_TREE: "\$\{CHIMERA_SOURCE_TREE:-\}"/);
  assert.match(compose, /CHIMERA_SOURCE_REPOSITORY: "\$\{CHIMERA_SOURCE_REPOSITORY:-development\}"/);
  assert.match(dockerfile, /^ARG CHIMERA_SOURCE_REPOSITORY=development$/m);
  assert.match(dockerfile, /org\.opencontainers\.image\.source="\$\{CHIMERA_SOURCE_REPOSITORY\}"/);
  assert.match(dockerignore, /^\.gitea-deploy$/m);
});

test('Gitea CI publishes the SBOM with the Gitea-compatible artifact client', () => {
  const root = path.resolve(__dirname, '..', '..');
  const workflow = fs.readFileSync(path.join(root, '.gitea', 'workflows', 'ci.yml'), 'utf8');
  const containerJob = workflow.slice(workflow.indexOf('\n  container:'));

  assert.match(containerJob, /runs-on: ubuntu-latest/);
  assert.match(containerJob, /gitea\.com\/actions\/checkout@[a-f0-9]{40}/);
  assert.match(containerJob, /gitea\.com\/actions\/setup-node@[a-f0-9]{40}[\s\S]*node-version: '24'[\s\S]*cache: npm/);
  assert.match(containerJob, /run: npm ci/);
  assert.match(containerJob, /docker buildx build --load --pull --metadata-file[\s\S]*CHIMERA_SOURCE_REPOSITORY[\s\S]*CHIMERA_SOURCE_REVISION[\s\S]*CHIMERA_SOURCE_TREE[\s\S]*CHIMERA_BUILD_ID[\s\S]*CHIMERA_BUILD_DATE/);
  assert.match(containerJob, /image-sbom\.mjs --image chimera:ci/);
  assert.match(containerJob, /npm sbom --omit=dev --sbom-format cyclonedx > chimera-npm\.cdx\.json/);
  assert.match(containerJob, /gitea\.com\/actions\/upload-artifact@ff15f0306b3f739f7b6fd43fb5d26cd321bd4de5 # v3/);
  assert.doesNotMatch(containerJob, /gitea\.com\/actions\/upload-artifact@v4/);
  assert.match(containerJob, /if-no-files-found: error/);
  assert.doesNotMatch(containerJob, /unraid-deploy|Bootstrap Node|docker (?:cp|create|rm)\b/);
});

test('Docker runtime includes the hash-pinned trophy adapter that services load at runtime', () => {
  const root = path.resolve(__dirname, '..', '..');
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const dockerignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8');
  // ps5-native-trophy-catalog-service and ps5-trophy-state-adapter import vendor/ps5-trophy-adapter.
  for (const service of ['ps5-native-trophy-catalog-service.js', 'ps5-trophy-state-adapter.js']) {
    assert.match(fs.readFileSync(path.join(root, 'src', 'services', service), 'utf8'), /'vendor'/);
  }
  assert.match(dockerfile, /^COPY --chown=chimera:chimera vendor \.\/vendor$/m);
  assert.doesNotMatch(dockerignore, /^\/?vendor\/?$/m);
  assert.ok(fs.existsSync(path.join(root, 'vendor', 'ps5-trophy-adapter', 'protocol', 'trophy2-integrity.mjs')));
});

test('compiler stages share a bounded job count so a deploy build cannot exhaust the host', () => {
  const dockerfile = fs.readFileSync(path.join(path.resolve(__dirname, '..', '..'), 'Dockerfile'), 'utf8');
  // On 2026-10-22 parallel unbounded stages helped drive the Unraid host into a global OOM.
  assert.match(dockerfile, /^ARG CHIMERA_BUILD_JOBS=2$/m);
  assert.match(dockerfile, /cmake --build \/tmp\/pup-build --parallel "\$CHIMERA_BUILD_JOBS"/);
  assert.match(dockerfile, /cargo build --locked --release --jobs "\$CHIMERA_BUILD_JOBS"/);
  for (const command of dockerfile.match(/dotnet (?:build|publish) [^\n]+/g)) assert.match(command, /-maxcpucount:"\$CHIMERA_BUILD_JOBS"/, command);
  assert.equal((dockerfile.match(/--parallel(?! "\$CHIMERA_BUILD_JOBS")/g) || []).length, 0);
});

test('desktop and image packaging leave out local scratch, docs and the standalone UFS2 app', () => {
  const root = path.resolve(__dirname, '..', '..');
  const files = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).build.files;
  for (const pattern of ['!docs/**', '!artifacts/**', '!tasks/**', '!.tmp-*/**', '!.autonomy-runtime/**', '!chimera.zip', '!src/ufs2ElectronApp/**', '!*.md'])
    assert.ok(files.includes(pattern), pattern);
  const dockerignore = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8').split(/\r?\n/);
  for (const pattern of ['chimera.zip', '.tmp-*', '.autonomy-runtime', 'artifacts', 'docs']) assert.ok(dockerignore.includes(pattern), pattern);
});

test('CI workflows take hosts and host keys from repository variables, not IP literals', () => {
  const dir = path.resolve(__dirname, '..', '..', '.gitea', 'workflows');
  for (const name of fs.readdirSync(dir).filter(file => /\.ya?ml$/.test(file))) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.doesNotMatch(source, /\b(?:\d{1,3}\.){3}\d{1,3}\b/, name);
  }
});
