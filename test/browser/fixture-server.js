'use strict';
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { blockServerEgress } = require('./helpers/network-boundary');

async function start() {
  blockServerEgress(() => process.send({ type: 'server-egress' }));
  const database = require('../../src/database');
  const { createAppServer } = require('../../src/server/app-server');
  const { SettingsStore } = require('../../src/persistence/settings-store');
  const { SecretsStore } = require('../../src/security/secrets-store');
  const { CommandRegistry } = require('../../src/core/command-registry');
  const { setMessageLanguageProvider } = require('../../src/core/localized-message');
  const { seedLibrary } = require('./fixtures/library');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chimera-browser-fixture-'));
  const appRoot = path.resolve(__dirname, '../..');
  const logger = { info() {}, warn() {}, error() {}, audit() {} };
  let app;
  let payloadRegistry;
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    try {
      await app?.close();
      await database.close();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      if (process.connected) process.disconnect();
    }
  }
  process.once('disconnect', stop);
  try {
    const settings = new SettingsStore(path.join(root, 'settings.json'));
    setMessageLanguageProvider(() => settings.get('language', 'en'));
    const secrets = new SecretsStore({ filePath: path.join(root, 'secrets.json'), keyFile: path.join(root, 'key') });
    database.configure({ dataDir: path.join(root, 'db'), logger });
    await database.initialize();
    seedLibrary(database);
    const titleCount = Number(process.env.CHIMERA_FIXTURE_TITLE_COUNT || 1);
    if ([1000, 12000].includes(titleCount)) {
      database.runMutatingSqlWithParams(`WITH RECURSIVE sequence(n) AS (
          SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < @count
        )
        INSERT INTO titles (platform, title_id, name, sort_name, metadata_source)
        SELECT 'ps5', printf('PPSA%05d', n), printf('Measured game %05d', n), printf('Measured game %05d', n), 'fixture'
        FROM sequence`, { count: titleCount - 1 });
    }
    let mode = 'success';
    const loadingRequests = new Set();
    function releaseLoads() {
      for (const release of loadingRequests) release();
      loadingRequests.clear();
    }
    const registry = new CommandRegistry({ platform: 'server' });
    const register = (name, handler) => registry.register({ name, handler, classification: 'read-only' });
    register('settings:get', () => ({ language: 'en', autoConnect: false, backupPaths: [], remoteGamePaths: [] }));
    register('lang:list', () => [{ code: 'en', name: 'English' }, { code: 'nl', name: 'Nederlands' }]);
    register('lang:load', (code) => require(code === 'nl' ? '../../build/lang/nl.json' : '../../build/lang/en.json'));
    register('ftp:status', () => ({ connected: false }));
    register('db:stats', () => ({ totalGames: 1, installed: 0, backedUp: 0, totalBackups: 0 }));
    register('db:games:list', (filter) => database.listLibraryTitles(filter).items);
    register('library:titles:list', async (filter) => {
      const current = mode;
      if (current === 'loading') await new Promise((resolve) => loadingRequests.add(resolve));
      if (current === 'error') throw new Error('Synthetic library read failure');
      if (current === 'empty') return { items: [], total: 0, platformCounts: { all: 0, ps4: 0, ps5: 0, unknown: 0 } };
      return database.listLibraryTitles(filter);
    });
    register('games:catalog-health', () => ({ complete: 1, missing: 0, total: 1 }));
    register('hash:game-summary', () => []);
    register('db:firmware:labels', () => []);
    register('console-profiles:list', () => ({ profiles: [], activeId: null }));
    register('transfer:state', () => ({ jobs: [], queuedCount: 0, activeCount: 0, paused: false }));
    register('conv:queue:is-paused', () => false);
    register('conv:queue:list', () => []);
    if (process.env.CHIMERA_FIXTURE_PAYLOAD_IMPORT === '1') {
      const { createRegistry } = require('../../src/server/create-registry');
      const paths = { root, ...Object.fromEntries(['cache', 'backups', 'tmp', 'config', 'logs'].map(dir => [dir, path.join(root, dir)])) };
      for (const dir of Object.values(paths)) fs.mkdirSync(dir, { recursive: true });
      settings.set('payload.localPath', path.join(root, 'payloads'));
      payloadRegistry = createRegistry({
        db: database, ftp: { isConnected: () => false }, settings, secrets, paths,
        logger: { ...logger, file: path.join(paths.logs, 'chimera.log') },
        capabilities: { features: {} }, broadcast() {}, appRoot,
      });
      for (const name of ['payload:catalog', 'payload:import-local', 'payload:list-local']) {
        registry.register(payloadRegistry.commands.get(name));
      }
    }
    app = createAppServer({
      appRoot, paths: { root, cache: path.join(root, 'cache') }, settings, secrets, registry, logger,
      ftp: { disconnect: async () => {} }, capabilities: { features: {} }, version: 'test',
    });
    const originalRequest = app.server.listeners('request')[0];
    app.server.removeListener('request', originalRequest);
    app.server.on('request', (request, response) => {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      const canRead = ['GET', 'HEAD'].includes(request.method) && (
        ['/', '/bootstrap.js', '/pork-web-shim.js', '/pork-evidence-bridge.js', '/server-login.html',
          '/server-login.js', '/health/live', '/api/setup/status', '/api/auth/status'].includes(pathname)
        || /^\/(?:assets|styles|modules|build\/lang|src\/renderer)\//.test(pathname)
      );
      const canPost = request.method === 'POST' && (
        pathname === '/api/setup' || pathname === '/api/auth/login' || pathname.startsWith('/api/commands/')
      );
      const canStage = payloadRegistry && (
        (request.method === 'POST' && pathname === '/api/import/uploads')
        || (request.method === 'PUT' && /^\/api\/import\/uploads\/[\w-]+\/files\/[\w-]+$/.test(pathname))
      );
      if (canRead || canPost || canStage) return originalRequest(request, response);
      response.writeHead(404).end();
    });
    const address = await app.listen(0, 'localhost');
    process.on('message', (message) => {
      if (message.type === 'mode') {
        mode = message.mode;
        if (mode !== 'loading') releaseLoads();
        process.send({ type: 'mode', id: message.id });
      }
      if (message.type === 'stop') {
        releaseLoads();
        app.server.closeAllConnections();
        void stop();
      }
      if (message.type === 'probe-egress') {
        const socket = net.connect({ host: 'localhost', port: address.port });
        socket.once('error', (error) => process.send({ type: 'probe-egress', denied: error.message === 'Fixture server outbound network denied' }));
        socket.once('connect', () => {
          socket.destroy();
          process.send({ type: 'probe-egress', denied: false });
        });
      }
    });
    process.send({ type: 'ready', baseURL: `http://localhost:${address.port}`, root });
  } catch (error) {
    process.send?.({ type: 'error', message: error.message });
    await stop();
    process.exitCode = 1;
  }
}

void start();
