'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { fixtureServerRegistry } = require('../fixtures/chimera-server-registry');
const { createConsoleProfileService } = require('../../src/services/console-profile-service');
const { SettingsStore } = require('../../src/persistence/settings-store');
const { SecretsStore } = require('../../src/security/secrets-store');

async function fixture(t, extraFtp = {}, selected = 'second') {
  let connected = false;
  let active;
  const calls = [];
  let profiles, first, second;
  const f = await fixtureServerRegistry(t, {
    ftp: {
      isConnected: () => connected, hasCredentials: () => connected,
      connectionIdentity: () => active && { host: active.host, port: active.port },
      async connect(input) { calls.push(input); active = input; connected = true; },
      async disconnect() { connected = false; active = null; },
      async probePort(_host, port) { return [2021, 2022].includes(port); },
      ...extraFtp,
    },
    configure(settings, secrets) {
      settings.set('ftp.host', 'fixture-first.invalid');
      settings.set('ftp.port', 2021);
      settings.set('ftp.ports', ['2021']);
      settings.set('ftp.user', 'first-user');
      secrets.set('ftp.password', 'fixture-legacy');
      profiles = createConsoleProfileService({ settings, secrets });
      first = profiles.context().id;
      profiles.setSecret('ftpPassword', 'fixture-first');
      second = profiles.save({
        label: 'Fixture second', host: 'fixture-second.invalid',
        ftpPorts: ['2022'], ports: { ftp: 2022 }, ftpUser: 'second-user',
      }).profiles[1].id;
      profiles.activate(second);
      profiles.setSecret('ftpPassword', 'fixture-second');
      profiles.activate(selected === 'second' ? second : first);
      // The encrypted legacy secret can be older. Runtime calls should follow the active profile.
      secrets.set('ftp.password', 'fixture-obsolete');
    },
  });
  return { ...f, calls, profiles, first, second, disconnect: () => { connected = false; active = null; } };
}

test('startup and manual connections use the same scoped credentials', async (t) => {
  const f = await fixture(t);
  f.settings.set('ftp.host', 'fixture-obsolete.invalid');
  assert.equal((await f.registry.maintenance.connectInitialFtp()).connected, true);
  f.disconnect();
  await f.invoke('ftp:connect', {});
  assert.deepEqual(f.calls, Array.from({ length: 2 }, () => ({
    host: 'fixture-second.invalid', port: 2022, user: 'second-user', password: 'fixture-second',
  })));
  f.profiles.activate(f.first);
  f.disconnect();
  await f.invoke('ftp:connect', { password: '' });
  assert.equal(f.calls.at(-1).password, '');
  assert.equal(f.profiles.getSecret('ftpPassword'), '');
  assert.equal(f.secrets.get('ftp.password'), 'fixture-obsolete');
  const afterRestart = createConsoleProfileService({
    settings: new SettingsStore(f.settingsFile), secrets: new SecretsStore(f.secretsOptions),
  });
  assert.equal(afterRestart.ftpTarget().password, '');
  f.profiles.activate(f.second);
  const reopened = createConsoleProfileService({
    settings: new SettingsStore(f.settingsFile), secrets: new SecretsStore(f.secretsOptions),
  });
  assert.equal(reopened.ftpTarget().password, 'fixture-second');
});

test('startup respects disabled and manually disconnected state', async (t) => {
  const f = await fixture(t);
  f.settings.set('autoConnect', false);
  assert.equal((await f.registry.maintenance.connectInitialFtp()).reason, 'disabled');
  assert.deepEqual(f.calls, []);
  await f.invoke('ftp:connect', {});
  await f.invoke('ftp:disconnect');
  f.settings.set('autoConnect', true);
  assert.equal((await f.registry.maintenance.connectInitialFtp()).reason, 'user-disconnected');
  assert.equal(f.calls.length, 1);
  await f.invoke('ftp:connect', {});
  assert.equal(f.settings.get('ftp.userDisconnected'), false);
});

test('a profile switch during probing discards the abandoned target', async (t) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await fixture(t, { probePort: async () => { started.resolve(); return release.promise; } });
  const connecting = f.registry.maintenance.connectInitialFtp();
  await started.promise;
  f.profiles.activate(f.first);
  release.resolve(true);
  assert.equal((await connecting).connected, false);
  assert.deepEqual(f.calls, []);
});

test('dedicated transfer clients receive the current profile packet', async (t) => {
  const connectedClient = Promise.withResolvers();
  const f = await fixture(t, { createTransferClient: async (credentials) => {
    connectedClient.resolve(credentials);
    return { uploadFile: async () => {}, close() {} };
  } });
  await f.invoke('ftp:connect', {});
  const file = path.join(f.paths.root, 'profile-fixture.pkg');
  fs.writeFileSync(file, 'fixture');
  await f.invoke('ftp:upload', { localPath: file, remotePath: '/fixture/profile-fixture.pkg' });
  const credentials = await connectedClient.promise;
  assert.equal(credentials.host, 'fixture-second.invalid');
  assert.equal(credentials.port, 2022);
  assert.equal(credentials.password, 'fixture-second');
});

test('a transfer client that finishes connecting after the profile changes is closed before use', async (t) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const closed = Promise.withResolvers();
  let uploads = 0;
  const f = await fixture(t, { createTransferClient: async () => {
    started.resolve();
    await release.promise;
    return { async uploadFile() { uploads++; }, close() { closed.resolve(); } };
  } });
  await f.invoke('ftp:connect', {});
  const file = path.join(f.paths.root, 'delayed-fixture.pkg');
  fs.writeFileSync(file, 'fixture');
  const { jobId } = await f.invoke('ftp:upload', { localPath: file, remotePath: '/fixture/delayed-fixture.pkg' });
  await started.promise;
  f.profiles.activate(f.first);
  release.resolve();
  await closed.promise;
  assert.equal(uploads, 0);
  const state = await f.invoke('transfer:state');
  assert.equal(state.jobs.find(job => job.id === jobId).status, 'error');
  assert.doesNotMatch(JSON.stringify(state), /fixture-second"/);
});
