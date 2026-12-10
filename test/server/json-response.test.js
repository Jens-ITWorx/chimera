'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { json } = require('../../src/server/app-server');

function capture(acceptEncoding) {
  const out = { headers: null, body: null };
  const res = { req: { headers: { 'accept-encoding': acceptEncoding } }, writeHead(status, headers) { out.status = status; out.headers = headers; }, end(body) { out.body = body; } };
  return { res, out };
}

test('large answers are compressed when accepted, and binary values keep their shape', async () => {
  const data = { ok: true, items: Array.from({ length: 400 }, (_, index) => ({ id: index, name: `Game ${index}` })), blob: Buffer.from('hi'), at: new Date('2026-11-06T00:00:00Z') };
  const br = capture('gzip, deflate, br');
  await json(br.res, 200, data);
  assert.equal(br.out.headers['Content-Encoding'], 'br');
  const decoded = JSON.parse(zlib.brotliDecompressSync(br.out.body).toString('utf8'));
  assert.deepEqual(decoded.blob, { __porkBinary: true, base64: Buffer.from('hi').toString('base64') });
  assert.equal(decoded.at, '2026-11-06T00:00:00.000Z');
  assert.equal(decoded.items.length, 400);
  assert.equal(br.out.headers['Content-Length'], br.out.body.length);

  const gzip = capture('gzip');
  await json(gzip.res, 200, data);
  assert.equal(gzip.out.headers['Content-Encoding'], 'gzip');
  assert.equal(JSON.parse(zlib.gunzipSync(gzip.out.body)).items.length, 400);

  for (const header of ['', 'gzip;q=0, br;q=0']) {
    const plain = capture(header);
    await json(plain.res, 200, data);
    assert.equal(plain.out.headers['Content-Encoding'], undefined, `no compression for "${header}"`);
  }
  const small = capture('br');
  await json(small.res, 200, { ok: true });
  assert.equal(small.out.headers['Content-Encoding'], undefined, 'tiny answers stay plain');
});
