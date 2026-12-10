'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { SettingsStore } = require('../../src/persistence/settings-store');
const { SecretsStore } = require('../../src/security/secrets-store');
const { recoverSettingsPatch } = require('../../src/services/settings-patch-service');
const { fixtureServerRegistry } = require('../fixtures/chimera-server-registry');

async function fixture(t, ftp = {}) {
  let disconnected = 0;
  const f = await fixtureServerRegistry(t, {
    ftp: { isConnected: () => true, disconnect: async () => { disconnected++; }, ...ftp },
    configure(settings, secrets) {
      settings.set('accentColor', '#143256');
      settings.set('ftp.host', 'fixture-old.invalid');
      secrets.set('discord.webhookUrl', 'https://fixture-old.invalid/webhook');
    },
  });
  const read = () => f.invoke('settings:get');
  const before = await read();
  return {
    ...f, before, read, disconnects: () => disconnected,
    patch: (input) => f.invoke('settings:set', { consoleProfileContext: before.consoleProfileContext, ...input }),
  };
}

test('whole patch validation precedes all persistent and transport effects', async (t) => {
  const f = await fixture(t);
  const baseline = f.settings.snapshot();
  for (const patch of [
    { accentColor: '#336699', gameConversionMode: 'invalid' },
    { gameConversionMode: 'invalid', accentColor: '#336699' },
    { ftpHost: 'fixture-new.invalid', ftpPass: 'private-fixture', interfaceDensity: 'invalid' },
    { ftpHost: 'fixture-new.invalid', backupPath: path.dirname(f.paths.root) },
  ]) await assert.rejects(f.patch(patch));
  assert.deepEqual(f.settings.snapshot(), baseline);
  assert.deepEqual(new SettingsStore(f.settingsFile).snapshot(), baseline);
  assert.equal(f.disconnects(), 0);
});

test('a valid patch reopens with matching profile and encrypted secrets', async (t) => {
  const f = await fixture(t);
  const password = 'fixture-new-private-password';
  assert.equal(await f.patch({ accentColor: '#336699', ftpHost: 'fixture-new.invalid', ftpPass: password }), true);
  const settings = new SettingsStore(f.settingsFile);
  const secrets = new SecretsStore(f.secretsOptions);
  assert.equal(settings.get('accentColor'), '#336699');
  assert.equal(settings.get('ftp.host'), 'fixture-new.invalid');
  const profiles = settings.get('consoleProfiles.state');
  assert.equal(profiles.profiles.find(profile => profile.id === profiles.activeId).host, 'fixture-new.invalid');
  assert.equal(secrets.get(`consoleProfile:${profiles.activeId}:ftpPassword`), password);
  assert.doesNotMatch(fs.readFileSync(f.secretsOptions.filePath, 'utf8'), /fixture-new-private-password/);
  assert.equal(f.disconnects(), 1);
});

for (const [name, firstTarget] of [['before settings', 'settingsFile'], ['between settings and secrets', 'secretsOptions']]) {
  test(`a write failure ${name} restores both durable and in-memory stores`, async (t) => {
    const f = await fixture(t);
    const baseline = f.settings.snapshot();
    const target = firstTarget === 'settingsFile' ? f.settingsFile : f.secretsOptions.filePath;
    const rename = fs.renameSync;
    let fail = true;
    const writer = t.mock.method(fs, 'renameSync', (from, to) => {
      if (fail && to === target) { fail = false; throw Object.assign(new Error('fixture write failed'), { code: 'EIO' }); }
      return rename(from, to);
    });
    try {
      await assert.rejects(f.patch({
        accentColor: '#336699', ftpHost: 'fixture-new.invalid', ftpPass: 'fixture-secret-new',
      }), { code: 'SETTINGS_WRITE_FAILED' });
    } finally {
      writer.mock.restore();
    }
    assert.deepEqual(f.settings.snapshot(), baseline);
    assert.deepEqual(new SettingsStore(f.settingsFile).snapshot(), baseline);
    assert.equal(new SecretsStore(f.secretsOptions).get('discord.webhookUrl'), 'https://fixture-old.invalid/webhook');
    assert.equal(f.disconnects(), 0);
  });
}

test('an interrupted rollback remains encrypted and recovers before opening either store', async (t) => {
  const f = await fixture(t);
  const baseline = f.settings.snapshot();
  const rename = fs.renameSync;
  const writer = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === f.secretsOptions.filePath) throw Object.assign(new Error('fixture storage unavailable'), { code: 'EIO' });
    return rename(from, to);
  });
  const journal = path.join(path.dirname(f.settingsFile), '.settings-patch.json');
  try {
    await assert.rejects(f.patch({ accentColor: '#336699', ftpPass: 'fixture-sealed-secret' }), { code: 'SETTINGS_RECOVERY_REQUIRED' });
    assert.doesNotMatch(fs.readFileSync(journal, 'utf8'), /fixture-sealed-secret|fixture-old.invalid/);
    assert.throws(() => f.settings.set('accentColor', '#cccccc'), { code: 'SETTINGS_RECOVERY_REQUIRED' });
    assert.throws(() => f.secrets.set('discord.webhookUrl', 'fixture-ignored'), { code: 'SETTINGS_RECOVERY_REQUIRED' });
  } finally {
    writer.mock.restore();
  }
  assert.equal(recoverSettingsPatch(f.settingsFile, f.secretsOptions), true);
  assert.deepEqual(new SettingsStore(f.settingsFile).snapshot(), baseline);
  assert.equal(new SecretsStore(f.secretsOptions).get('discord.webhookUrl'), 'https://fixture-old.invalid/webhook');
  assert.equal(fs.existsSync(journal), false);
});

test('a running transfer requires confirmation and is cancelled only after committing', async (t) => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const f = await fixture(t, { uploadFile: async () => { started.resolve(); await finish.promise; } });
  const localPath = path.join(f.paths.root, 'transfer-fixture.pkg');
  fs.writeFileSync(localPath, 'fixture');
  const { jobId } = await f.invoke('ftp:upload', { localPath, remotePath: '/fixture/transfer-fixture.pkg' });
  await started.promise;
  try {
    await assert.rejects(f.patch({ ftpHost: 'fixture-new.invalid' }), { code: 'CONNECTION_CHANGE_CANCELS_JOBS' });
    assert.equal(f.disconnects(), 0);
    const readState = () => f.invoke('transfer:state');
    assert.equal((await readState()).jobs.find(job => job.id === jobId).status, 'active');
    await assert.rejects(f.patch({ ftpHost: 'fixture-new.invalid', gameConversionMode: 'invalid', confirmCancelRunningJobs: true }));
    assert.equal((await readState()).jobs.find(job => job.id === jobId).status, 'active');
    assert.equal(f.disconnects(), 0);
    await f.patch({ ftpHost: 'fixture-new.invalid', confirmCancelRunningJobs: true });
    assert.equal(new SettingsStore(f.settingsFile).get('ftp.host'), 'fixture-new.invalid');
    assert.equal(f.disconnects(), 1);
  } finally {
    finish.resolve();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal((await f.invoke('transfer:state')).jobs.find(job => job.id === jobId).status, 'cancelled');
});

test('a stale console context fails without applying a patch', async (t) => {
  const f = await fixture(t);
  const live = await f.invoke('console-profiles:list');
  await f.invoke('console-profiles:activate', { id: live.activeId });
  const afterActivation = f.disconnects();
  await assert.rejects(f.patch({ accentColor: '#336699', ftpHost: 'fixture-new.invalid' }), { code: 'CONSOLE_PROFILE_CONTEXT_STALE' });
  assert.equal(f.settings.get('accentColor'), '#143256');
  assert.equal(f.disconnects(), afterActivation);
});
