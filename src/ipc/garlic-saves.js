'use strict';
module.exports = function register(ipcMain, { win, store, ftp, path, fs, app, net, github, ps5Notify }) {
// ── GarlicSaves ────────────────────────────────────────────────────────────────
ipcMain.handle('garlic:start', async () => {
  throw Object.assign(new Error('GarlicSaves Worker is uitgeschakeld totdat upstream unieke enrollment en aantoonbaar versleuteld transport ondersteunt.'), { code: 'GARLIC_SECURE_ENROLLMENT_REQUIRED' });
});
};
