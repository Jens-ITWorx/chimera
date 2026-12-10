'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const database = require('../../src/database');
const { SettingsStore } = require('../../src/persistence/settings-store');
const { SecretsStore } = require('../../src/security/secrets-store');
const { createRegistry } = require('../../src/server/create-registry');

async function fixtureServerRegistry(t, { ftp = {}, configure = () => {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-registry-fixture-'));
  const paths = { root, ...Object.fromEntries(['cache', 'backups', 'tmp', 'config', 'logs'].map(name => [name, path.join(root, name)])) };
  for (const directory of Object.values(paths)) fs.mkdirSync(directory, { recursive: true });
  const logger = { file: path.join(paths.logs, 'test.log'), info() {}, warn() {}, error() {}, audit() {} };
  const settingsFile = path.join(paths.config, 'settings.json');
  const secretsOptions = { filePath: path.join(paths.config, 'secrets.json'), keyFile: path.join(paths.config, 'secrets.key') };
  const settings = new SettingsStore(settingsFile);
  const secrets = new SecretsStore(secretsOptions);
  configure(settings, secrets);
  database.configure({ dataDir: path.join(root, 'db'), logger });
  let registry;
  t.after(async () => {
    await registry?.dispose?.();
    await database.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await database.initialize();
  registry = createRegistry({
    db: database, ftp: { isConnected: () => false, hasCredentials: () => false, ...ftp },
    settings, secrets, paths, logger, capabilities: { features: {} }, broadcast() {},
    appRoot: path.resolve(__dirname, '../..'),
  });
  const session = { id: 'fixture-session', username: 'fixture', role: 'admin', expertMode: true };
  return {
    registry, settings, secrets, paths, session, settingsFile, secretsOptions,
    invoke: (name, input) => registry.invoke(name, input, { session }),
  };
}

module.exports = { fixtureServerRegistry };
