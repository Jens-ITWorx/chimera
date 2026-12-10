'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fixtureServerRegistry } = require('../fixtures/chimera-server-registry');
const { createImportRoutes } = require('../../src/server/import-routes');

test('settings and transfer registry entries preserve their classifiers and execute through the real registry', async t => {
  const f = await fixtureServerRegistry(t);
  const catalog = f.registry.describe().filter(item => /^(settings|transfer):/.test(item.name));
  assert.equal(new Set(catalog.map(item => item.name)).size, catalog.length);
  const classes = Object.fromEntries(catalog.map(item => [item.name, item.classification]));
  assert.deepEqual(classes, {
    'settings:get': 'read-only', 'settings:set': 'sensitive',
    'transfer:state': 'read-only', 'transfer:pause': 'mutating', 'transfer:resume': 'mutating',
    'transfer:cancel': 'mutating', 'transfer:clear-done': 'mutating',
    'transfer:set-concurrent': 'mutating', 'transfer:retry': 'mutating', 'transfer:set-policy': 'sensitive',
  });
  assert.equal(catalog.find(item => item.name === 'settings:get').output, 'SettingsView');
  assert.equal(catalog.find(item => item.name === 'settings:set').input, 'SettingsPatch');
  await assert.rejects(f.registry.invoke('settings:set', { language: 'nl' }), { statusCode: 401 });
  await assert.rejects(f.registry.invoke('transfer:pause', undefined), { statusCode: 401 });
  const read = await f.invoke('settings:get');
  assert.equal(read.ftpPass, '');
  assert.equal(await f.invoke('settings:set', { language: 'nl', consoleProfileContext: read.consoleProfileContext }), true);
  assert.equal((await f.invoke('settings:get')).language, 'nl');
  assert.deepEqual(await f.invoke('transfer:pause'), { success: true });
  assert.equal((await f.invoke('transfer:state')).paused, true);
  assert.deepEqual(await f.invoke('transfer:cancel', { id: 'missing-fixture' }), { success: false });
  assert.deepEqual(await f.invoke('transfer:retry', { id: 'missing-fixture' }), { success: false });
  assert.deepEqual(await f.invoke('transfer:set-concurrent', { n: 2 }), { success: true, maxConcurrent: 2 });
  assert.deepEqual(await f.invoke('transfer:resume'), { success: true });
  assert.equal((await f.invoke('transfer:state')).paused, false);
});

test('finalized import routing keeps the owner, body limit and registry context', async () => {
  const uploadOwner = 'fixture-owner';
  const id = '00000000-0000-4000-8000-000000000001';
  const url = `/api/import/jobs/${id}/register-ps5-package`;
  const account = { username: uploadOwner };
  const calls = [];
  const input = { path: '/fixture/artifact.pkg', expectedSha256: 'a'.repeat(64) };
  const routes = createImportRoutes({
    originAllowed: req => req.origin,
    csrfAllowed: req => req.csrf,
    readJson: (req, limit) => {
      assert.equal(limit, 1024);
      if (req.oversized) throw Object.assign(new Error('fixture body too large'), { statusCode: 413 });
      return {};
    },
    requestIp: () => 'fixture-request',
    json: (_res, status, payload, headers) => ({ status, payload, headers }),
    importJobs: { async resolveFinalizedPs5Package(jobId, owner) {
      assert.equal(jobId, id);
      if (owner !== uploadOwner) throw Object.assign(new Error('fixture owner mismatch'), { statusCode: 404 });
      return input;
    } },
    registry: { async invoke(command, accepted, context) {
      calls.push({ command, accepted, context });
      return { registration: { packageSetId: 1 } };
    } },
    logger: { audit() {} },
  });
  const request = { method: 'POST', origin: true, csrf: true };
  assert.equal((await routes({ ...request, csrf: false }, {}, url, account)).status, 403);
  assert.equal((await routes({ ...request, oversized: true }, {}, url, account)).status, 413);
  assert.equal((await routes(request, {}, url, { username: 'other-fixture' })).status, 404);
  assert.deepEqual(calls, []);
  const accepted = await routes(request, {}, url, account);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers['Cache-Control'], 'no-store');
  assert.deepEqual(calls, [{ command: 'ps5-native-packages:import-package', accepted: input,
    context: { session: account, requestIp: 'fixture-request' } }]);
  assert.equal(await routes({ method: 'PATCH' }, {}, url, account), false);
});
