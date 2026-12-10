'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { brotliDecompressSync } = require('node:zlib');
const { json } = require('../../src/server/app-server');
const { createTransferService } = require('../../src/services/transfer-service');

function response(encoding) {
  return {
    req: { headers: { 'accept-encoding': encoding } },
    writeHead(status, headers) { Object.assign(this, { status, headers }); },
    end(body) { this.body = body; },
  };
}

test('ongoing response compression allows small health replies and has a bounded backlog', async () => {
  const payload = { items: Array.from({ length: 2000 }, (_, i) => ({ name: `Synthetic ${i}`, detail: 'abcdefgh'.repeat(60) })) };
  const outputs = Array.from({ length: 17 }, () => response('br'));
  const compressions = outputs.map(item => json(item, 200, payload));
  const health = response('br');
  await json(health, 200, { status: 'live' });
  assert.deepEqual(JSON.parse(health.body), { status: 'live' });
  assert.equal(outputs[0].body, undefined, 'the small response can finish before the first compressed response');
  await Promise.all(compressions);
  assert.equal(outputs.filter(item => item.headers['Content-Encoding'] === 'br').length, 16);
  for (const item of outputs) {
    assert.equal(item.headers.Vary, 'Accept-Encoding');
    assert.equal(item.headers['Content-Length'], item.body.length);
    const body = item.headers['Content-Encoding'] === 'br' ? brotliDecompressSync(item.body) : item.body;
    assert.deepEqual(JSON.parse(body), payload);
  }
});

test('a single coalesced progress burst delivers cancelled and completed states in queue order', async t => {
  const seen = [];
  const held = Promise.withResolvers(), started = Promise.withResolvers();
  const service = createTransferService({ ftp: {}, broadcast(_channel, packet) {
    seen.push(packet.jobs.map(job => ({ id: job.id, status: job.status, percent: job.progress.percent })));
  } });
  t.after(() => service.close());
  service.pause();
  const first = service.enqueue('fixture', { label: 'First' }, async ({ progress }) => {
    for (let i = 1; i <= 1000; i++) progress({ bytes: i, size: 1000 });
    started.resolve();
    await held.promise;
  });
  const second = service.enqueue('fixture', { label: 'Second' }, async ({ progress }) => {
    for (let i = 1; i <= 1000; i++) progress({ bytes: i, size: 1000 });
  });
  service.resume();
  await started.promise;
  assert.equal(service.cancel(first.jobId), true);
  held.resolve();
  await assert.rejects(first.promise, /cancelled|geannuleerd/i);
  await second.promise;
  assert.ok(seen.length < 20);
  const cancellation = seen.findIndex(jobs => jobs[0]?.status === 'cancelled');
  const completion = seen.findIndex(jobs => jobs[1]?.status === 'done');
  assert.ok(cancellation >= 0 && completion > cancellation);
  assert.deepEqual(seen.at(-1).map(job => [job.status, job.percent]), [['cancelled', 99], ['done', 100]]);
});
