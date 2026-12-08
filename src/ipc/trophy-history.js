'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { SecretsStore } = require('../security/secrets-store');
const { createSqliteTrophySnapshotRepository } = require('../services/trophy-snapshot-service');
const { createPsnTrophyHistoryImportService } = require('../services/psn-trophy-history-import-service');

const COOKIE_URL = 'https://ca.account.sony.com/api/v1/ssocookie';
const LOGIN_URL = 'https://www.playstation.com/';
const AUTH_TIMEOUT_MS = 5 * 60 * 1000;
const ALLOWED_SUFFIXES = ['.sony.com', '.playstation.com', '.sonyentertainmentnetwork.com'];

function allowedSonyUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ALLOWED_SUFFIXES.some(suffix => url.hostname === suffix.slice(1) || url.hostname.endsWith(suffix));
  } catch (_) { return false; }
}

function createSonyBrowserAuthentication({ BrowserWindow, parent, authenticate, log, randomBytes = crypto.randomBytes, timeoutMs = AUTH_TIMEOUT_MS }) {
  let active = null;
  return async function browserAuthenticate() {
    if (active) throw Object.assign(new Error('Er is al een Sony-aanmeldvenster actief.'), { code: 'TROPHY_AUTH_IN_PROGRESS' });
    const partition = `chimera-psn-auth-${randomBytes(12).toString('hex')}`;
    const authWindow = new BrowserWindow({
      parent, modal: Boolean(parent), width: 940, height: 760, show: false, title: 'Chimera · Sony read-only trophy login',
      webPreferences: { partition, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false },
    });
    const session = authWindow.webContents.session;
    authWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (allowedSonyUrl(url)) authWindow.loadURL(url).catch(() => {});
      return { action: 'deny' };
    });
    authWindow.webContents.on('will-navigate', event => { if (!allowedSonyUrl(event.url)) event.preventDefault(); });
    active = authWindow;
    return new Promise((resolve, reject) => {
      let settled = false; let checking = false;
      const cleanup = async () => {
        clearTimeout(deadline); clearInterval(poll);
        if (!authWindow.isDestroyed()) authWindow.destroy();
        await session.clearStorageData({ storages: ['cookies', 'localstorage', 'sessionstorage', 'cachestorage', 'serviceworkers'] }).catch(() => {});
        await session.clearCache().catch(() => {});
        active = null;
      };
      const finish = async (error, result) => {
        if (settled) return; settled = true;
        await cleanup();
        if (error) reject(error); else resolve(result);
      };
      const check = async () => {
        if (settled || checking) return; checking = true;
        try {
          const response = await session.fetch(COOKIE_URL, { method: 'GET', credentials: 'include', cache: 'no-store' });
          if (response.ok) {
            const payload = await response.json();
            if (/^[A-Za-z0-9._~-]{32,128}$/.test(String(payload?.npsso || ''))) {
              const result = await authenticate({ npsso: payload.npsso });
              return finish(null, { ...result, automated: true, temporaryBrowserDataCleared: true });
            }
          }
        } catch (error) { log?.debug?.('[TrophyAuth] Sony session not ready', { message: error.message }); }
        finally { checking = false; }
      };
      const deadline = setTimeout(() => finish(Object.assign(new Error('Sony-aanmelding is na vijf minuten gestopt.'), { code: 'TROPHY_AUTH_TIMEOUT' })), timeoutMs);
      const poll = setInterval(check, 1000);
      authWindow.once('closed', () => { if (!settled) finish(Object.assign(new Error('Sony-aanmelding werd geannuleerd.'), { code: 'TROPHY_AUTH_CANCELLED' })); });
      authWindow.webContents.once('did-finish-load', () => { authWindow.show(); check(); });
      authWindow.loadURL(LOGIN_URL).catch(error => finish(error));
    });
  };
}

module.exports = function registerTrophyHistory(ipcMain, { app, BrowserWindow, db, parent, log }) {
  const secretsRoot = path.join(app.getPath('userData'), 'secrets');
  const secrets = new SecretsStore({ filePath: path.join(secretsRoot, 'secrets.json'), keyFile: path.join(secretsRoot, 'key') });
  const service = createPsnTrophyHistoryImportService({ repository: createSqliteTrophySnapshotRepository({ db }), secrets });
  const browserAuthenticate = createSonyBrowserAuthentication({ BrowserWindow, parent, authenticate: input => service.authenticate(input), log });
  ipcMain.handle('trophy:history-import:status', () => service.status());
  ipcMain.handle('trophy:history-import:authenticate', (_event, input) => service.authenticate(input || {}));
  ipcMain.handle('trophy:history-import:browser-authenticate', () => browserAuthenticate());
  ipcMain.handle('trophy:history-import:revoke', () => service.revoke());
  ipcMain.handle('trophy:history-import:preview', (_event, input) => service.preview(input || {}));
  ipcMain.handle('trophy:history-import:apply', (_event, input) => service.importSelection(input || {}));
  ipcMain.handle('trophy:history-import:snapshots', (_event, input) => service.listSnapshots(input || {}));
  ipcMain.handle('trophy:history-import:snapshot', (_event, input) => service.getSnapshot(input || {}));
  return { service, browserAuthenticate };
};

module.exports.allowedSonyUrl = allowedSonyUrl;
module.exports.createSonyBrowserAuthentication = createSonyBrowserAuthentication;
