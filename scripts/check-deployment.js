'use strict';

const { execFileSync } = require('child_process');

function argument(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 ? String(process.argv[index + 1] || '') : fallback;
}

function gitRevParse(value) {
  return execFileSync('git', ['rev-parse', value], {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim().toLowerCase();
}

function localRevision() { return gitRevParse('HEAD'); }
function localTree() { return gitRevParse('HEAD^{tree}'); }

function assessDeployment({ body, expectedRevision, expectedTree, url }) {
  const expected = String(expectedRevision || '').toLowerCase();
  const treeExpected = String(expectedTree || '').toLowerCase();
  const running = String(body?.build?.revision || '').toLowerCase();
  const runningTree = String(body?.build?.tree || '').toLowerCase();
  const comparable = /^[a-f0-9]{7,64}$/.test(running) && /^[a-f0-9]{7,64}$/.test(expected);
  const revisionAligned = comparable && (running.startsWith(expected) || expected.startsWith(running));
  const treeComparable = /^[a-f0-9]{40}$/.test(runningTree) && /^[a-f0-9]{40}$/.test(treeExpected);
  const treeAligned = treeComparable && runningTree === treeExpected;
  const aligned = revisionAligned && treeAligned;
  return {
    status: aligned ? 'aligned' : (comparable && treeComparable) ? 'drift' : 'unverifiable',
    url,
    version: body?.version || null,
    expectedRevision: expected || null,
    runningRevision: running || null,
    revisionAligned,
    expectedTree: treeExpected || null,
    runningTree: runningTree || null,
    treeAligned,
    treeDigest: body?.build?.treeDigest || null,
    buildId: body?.build?.id || null,
    builtAt: body?.build?.builtAt || null,
  };
}

async function main() {
  const baseUrl = argument('--url', process.env.CHIMERA_URL || '');
  if (!baseUrl) throw new Error('Pass --url <https://your-chimera-host> or set CHIMERA_URL.');
  const expected = argument('--revision', process.env.CHIMERA_EXPECTED_REVISION || localRevision()).toLowerCase();
  const expectedTree = argument('--tree', process.env.CHIMERA_EXPECTED_TREE || localTree()).toLowerCase();
  const endpoint = new URL('/health/live', baseUrl);
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Health endpoint returned HTTP ${response.status}.`);
  const body = await response.json();
  const result = assessDeployment({
    body,
    expectedRevision: expected,
    expectedTree,
    url: endpoint.origin,
  });
  const readyResponse = await fetch(new URL('/health/ready', baseUrl), { signal: AbortSignal.timeout(15_000) });
  const readyBody = await readyResponse.json();
  const ready = readyResponse.ok && readyBody.status === 'ready' && readyBody.database === true && readyBody.dataWritable === true;
  result.readiness = { ready, httpStatus: readyResponse.status, status: readyBody.status };
  const aligned = result.status === 'aligned' && ready;
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!aligned) process.exitCode = 2;
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`Deployment check failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { assessDeployment };

