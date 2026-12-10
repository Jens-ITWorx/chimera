import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { cpus, platform } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
const { json } = require('../src/server/app-server');
const { directoryTransfers } = require('../src/ftp');
const { createTransferService } = require('../src/services/transfer-service');
const { runLibraryBenchmark } = require('./check-v3-query-performance');
const budgets = require('../test/fixtures/performance/user-flow-budgets.json');

function decimals(value) { return Math.round(value * 10) / 10; }
function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = percentile => decimals(sorted[Math.ceil(percentile * sorted.length) - 1]);
  return { p50: at(0.5), p95: at(0.95), samples: values.length };
}

async function measureServer(titleCount) {
  const detailCount = titleCount === 1000 ? 10 : 100;
  const queueSize = titleCount === 1000 ? 20 : 500;
  const page = Array.from({ length: 200 }, (_, n) => ({
    title: `Fixture title ${n}`,
    files: Array.from({ length: detailCount }, (_, i) => ({
      name: `file-${n}-${i}.dat`, sha256: createHash('sha256').update(`${n}:${i}`).digest('hex'),
    })),
  }));
  const http = createServer((request, response) => request.url === '/health/live'
    ? json(response, 200, { status: 'live' }) : json(response, 200, { items: page }));
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const host = `http://127.0.0.1:${http.address().port}`;
  const liveness = [], commands = [], transferEvents = [];
  const delays = monitorEventLoopDelay({ resolution: 5 });
  delays.enable();
  let folder;
  const inventory = {
    async cd(path) { folder = path; },
    async list() {
      if (folder === '/fixture') return Array.from({ length: 20 }, (_, i) => ({ type: 2, name: `folder-${i}` }));
      return Array.from({ length: detailCount }, (_, i) => ({ type: 1, name: `file-${i}`, size: titleCount === 1000 ? 64 * 1024 ** 2 + i : i + 1 }));
    },
  };
  try {
    await fetch(host + '/health/live').then(response => response.json());
    delays.reset();
    const started = performance.now();
    const [inventoryLength] = await Promise.all([
      directoryTransfers.inventory(inventory, '/fixture').then(files => files.length),
      ...Array.from({ length: 12 }, async (_, i) => {
        await setTimeout(i * 3);
        const before = performance.now();
        const response = await fetch(host + '/health/live');
        assert.equal((await response.json()).status, 'live');
        liveness.push(performance.now() - before);
      }),
      ...Array.from({ length: 8 }, async () => {
        const before = performance.now();
        const response = await fetch(host + '/library', { headers: { 'Accept-Encoding': 'br, gzip' } });
        assert.equal(response.headers.get('content-encoding'), 'br');
        assert.equal((await response.json()).items.length, page.length);
        commands.push(performance.now() - before);
      }),
    ]);
    assert.equal(inventoryLength, 20 * detailCount);
    const workloadMs = decimals(performance.now() - started);
    const progressEnd = Promise.withResolvers();
    const progress = createTransferService({ ftp: {}, broadcast(_channel, packet) {
      const statuses = packet.jobs.map(job => job.status);
      transferEvents.push(statuses[0]);
      if (statuses[0] === 'done') progressEnd.resolve();
    } });
    progress.pause();
    const measured = progress.enqueue('measured', {}, async ({ progress: emit }) => {
      for (let n = 1; n <= 2000; n++) {
        emit({ bytes: n, bytesTotal: 2000 });
        if (n % 50 === 0) await setImmediate();
      }
      progress.pause();
    });
    for (let n = 1; n < queueSize; n++) progress.enqueue('unstarted', {}, async () => {});
    transferEvents.length = 0;
    const progressBefore = performance.now();
    progress.resume();
    await measured.promise;
    await progressEnd.promise;
    assert.equal(progress.state().jobs[0].status, 'done');
    const progressMs = decimals(performance.now() - progressBefore);
    progress.close();
    return {
      titleCount, detailCount, queueSize, inventoryLength, workloadMs, progressMs, progressEvents: transferEvents.length,
      loopP95Ms: decimals(delays.percentile(95) / 1e6), healthMs: percentiles(liveness), commandMs: percentiles(commands),
      heapBytes: process.memoryUsage().heapUsed,
    };
  } finally {
    delays.disable();
    http.closeAllConnections();
    await new Promise(done => http.close(done));
  }
}

function measureBrowser() {
  const result = spawnSync(process.execPath, [require.resolve('@playwright/test/cli'), 'test', 'ch-2232-performance.spec.js', '--reporter=line'], {
    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, env: { ...process.env, CHIMERA_FLOW_BENCHMARK: '1' },
  });
  if (result.status !== 0) throw new Error((result.stdout + result.stderr).slice(-6000));
  const measurements = [...result.stdout.matchAll(/CHIMERA_FLOW_METRIC (\{[^\r\n]+\})/g)].map(match => JSON.parse(match[1]));
  assert.equal(measurements.length, 12);
  return [1000, 12000].flatMap(titleCount => ['desktop', 'mobile'].map(profile => {
    const data = measurements.filter(row => row.titleCount === titleCount && row.profile === profile);
    assert.equal(data.length, 3);
    const keys = ['coldMs', 'warmMs', 'searchMs', 'openMs', 'routeMs', 'jobsMs', 'maxLongTaskMs', 'requests', 'heapBytes'];
    return { titleCount, profile, browser: data[0].browser, metrics: Object.fromEntries(keys.map(key => [key, data[0][key] == null ? null : percentiles(data.map(row => row[key]))])) };
  }));
}

export async function benchmark({ includeBrowser = true } = {}) {
  const shell = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
  const source = shell.status === 0 ? shell.stdout.trim() : process.env.CHIMERA_SOURCE_SHA || 'unknown';
  const server = [];
  for (const titles of [1000, 12000]) {
    const library = await runLibraryBenchmark({ titleCount: titles });
    server.push({ ...await measureServer(titles), libraryMs: decimals(library.elapsedMs), librarySeedMs: decimals(library.seedMs) });
  }
  return { source, node: process.versions.node, platform: platform(), cpu: cpus()[0]?.model, server, browser: includeBrowser ? measureBrowser() : null };
}

function checkBudgets({ server, browser }) {
  const errors = [];
  const check = (identity, limits, observations) => {
    for (const [key, limit] of Object.entries(limits)) {
      const observed = observations[key];
      if (!Number.isFinite(observed) || observed > limit) errors.push(`${identity} ${key}: ${observed} exceeds ${limit}`);
    }
  };
  for (const row of server) check(`server ${row.titleCount}`, budgets.server, { ...row, healthP95Ms: row.healthMs.p95, commandP95Ms: row.commandMs.p95 });
  for (const row of browser || []) check(`${row.profile} ${row.titleCount}`, budgets.browser,
    Object.fromEntries(Object.entries(row.metrics).map(([key, value]) => [key, value?.p95])));
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const output = args.find(value => !value.startsWith('--'));
  const options = new Set(['--sizes=1000,12000', '--profiles=desktop,mobile', '--server-only', '--check']);
  if (args.some(value => value.startsWith('--') && !options.has(value))) throw new Error('Use --sizes=1000,12000 and --profiles=desktop,mobile.');
  const result = await benchmark({ includeBrowser: !process.argv.includes('--server-only') });
  if (args.includes('--check')) result.budgetFailures = checkBudgets(result);
  const report = JSON.stringify(result, null, 2) + '\n';
  if (output) writeFileSync(resolve(output), report);
  else process.stdout.write(report);
  if (result.budgetFailures?.length) {
    for (const error of result.budgetFailures) console.error(error);
    process.exitCode = 1;
  }
}
