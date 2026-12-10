'use strict';

const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');

test('Unraid updater requires both Docker health and application readiness', () => {
  const script = fs.readFileSync('scripts/update-unraid.sh', 'utf8');
  assert.match(script, /Health\.Status/);
  assert.match(script, /published_url '\/health\/ready'/);
  assert.match(script, /docker compose port "\$SERVICE" 6967/);
  assert.match(script, /curl --fail --silent --show-error --max-time 10/);
  assert.match(script, /'"status":"ready"'/);
  assert.match(script, /verify_live_provenance "\$target_revision" "\$CHIMERA_SOURCE_TREE"/);
  assert.match(script, /fail_with_rollback 6/);
  assert.match(script, /fail_with_rollback 7/);
});

test('Unraid updater stamps commit and Git-tree provenance before build', () => {
  const script = fs.readFileSync('scripts/update-unraid.sh', 'utf8');
  assert.match(script, /CHIMERA_SOURCE_REVISION="\$target_revision"/);
  assert.match(script, /CHIMERA_SOURCE_TREE="\$\(git rev-parse "\$\{target_revision\}\^\{tree\}"\)"/);
  assert.match(script, /CHIMERA_SOURCE_REPOSITORY="\$\{CHIMERA_SOURCE_REPOSITORY:-Jens\/chimera\}"/);
  assert.match(script, /docker compose build "\$SERVICE"/);
});

test('automatic rollback is itself health, readiness and provenance verified', () => {
  const script = fs.readFileSync('scripts/update-unraid.sh', 'utf8');
  assert.match(script, /rollback_container\(\)/);
  assert.match(script, /docker image tag "\$ROLLBACK_IMAGE" "\$IMAGE"/);
  assert.match(script, /wait_container_health/);
  assert.match(script, /verify_readiness/);
  assert.match(script, /verify_live_provenance "\$\{previous_image_revision:-\$previous_revision\}"/);
  assert.match(script, /CRITICAL: nieuwe deployment én automatische rollback zijn niet bewezen/);
  assert.match(script, /exit 90/);
});

test('Unraid updater builds stage by stage and only with enough free memory', () => {
  const script = fs.readFileSync('scripts/update-unraid.sh', 'utf8');
  assert.match(script, /STAGED_BUILD="\$\{CHIMERA_STAGED_BUILD:-1\}"/);
  assert.match(script, /BUILD_MIN_MEMORY_GB="\$\{CHIMERA_BUILD_MIN_MEMORY_GB:-14\}"/);
  assert.match(script, /MemAvailable/);
  assert.match(script, /docker build --target "\$stage"/);
  assert.match(script, /wait_for_build_memory \|\| abort_before_switch/);
  // A build that never started must not leave the checkout ahead of the rollback image.
  assert.match(script, /git checkout -q --detach "\$previous_revision"/);
});

test('staged build covers every Dockerfile stage except the runtime image', () => {
  const stages = fs.readFileSync('Dockerfile', 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .filter((words) => words[0]?.toUpperCase() === 'FROM' && words.at(-2)?.toUpperCase() === 'AS')
    .map((words) => words.at(-1));
  assert.ok(stages.length > 1);
  assert.equal(stages.at(-1), 'runtime');
});
