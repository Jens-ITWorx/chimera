'use strict';
// Remote Play without PSN (owner request 2026-11-16): the PS5 asks for a PSN sign-in before it links
// a Remote Play device, and the owner's console is offline. ps5-payload-dev's OffAct activates the
// signed-in account offline, and LinkDev then shows the account ID and code that Remote Play needs.
// Both are websrv homebrew. Chimera places them, checked against the published SHA-256, and starts
// them through websrv; the owner chooses the account in OffAct on the TV himself. Chimera never
// writes the console registry. Sources and limits:
// "Koppelen zonder PSN".

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { L } = require('../../core/localized-message');

const HOMEBREW_ROOT = '/data/homebrew';
// Staging and the kept previous copy live outside /data/homebrew, so websrv never lists them as apps.
const WORK_ROOT = '/data/chimera-offline-link';
const MAX_ZIP_BYTES = 16 * 1024 * 1024;

// Release v0.4.2 of both, published 2025-06-28; tag commits from `git ls-remote`. Sizes are the zip
// listing; every file is checked against its SHA-256 from the verified zip before and after upload.
const PACKAGES = Object.freeze({
  offact: Object.freeze({
    id: 'offact', name: 'OffAct', version: 'v0.4.2', repository: 'ps5-payload-dev/offact', tagCommit: '8c870eb809cc46f96835e977cae3354b4cf70247',
    url: 'https://github.com/ps5-payload-dev/offact/releases/download/v0.4.2/OffAct.zip',
    sha256: '0fcb22174934387dc671cf134a8b802505657622dabc050d20fe930457eb34aa',
    elf: 'OffAct.elf',
    files: Object.freeze({ 'OffAct.elf': 6549256, 'homebrew.js': 917, 'sce_sys/icon0.png': 90609 }),
  }),
  linkdev: Object.freeze({
    id: 'linkdev', name: 'LinkDev', version: 'v0.4.2', repository: 'ps5-payload-dev/linkdev', tagCommit: '8b1d47ed3acb5ead61602708ac1e58ad43f066f6',
    url: 'https://github.com/ps5-payload-dev/linkdev/releases/download/v0.4.2/LinkDev.zip',
    sha256: 'a490769ebacf499b70dda5ce1ac9c9391972791f2b28e32004fe23fe893ce781',
    elf: 'LinkDev.elf',
    files: Object.freeze({ 'LinkDev.elf': 6540848, 'homebrew.js': 918, 'sce_sys/icon0.png': 94132 }),
  }),
});

function fail(message, code, statusCode = 409) { return Object.assign(new Error(message), { code, statusCode }); }
function sha256(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex'); }
function packageOf(packages, id) {
  const item = Object.hasOwn(packages, String(id || '')) ? packages[String(id || '')] : null;
  if (!item) throw fail(L('Unknown helper app.', 'Onbekende hulp-app.'), 'OFFLINE_LINK_UNKNOWN', 400);
  return item;
}

function createOfflineLinkService({
  ftp, cacheRoot, tmpRoot, fetchImpl = (...args) => fetch(...args), unzip = buffer => require('jszip').loadAsync(buffer),
  probeWebsrv, startWebsrvPayload, launchHomebrew, packages = PACKAGES, audit = () => {}, now = () => Date.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  if (!ftp || !cacheRoot || !tmpRoot || typeof probeWebsrv !== 'function' || typeof startWebsrvPayload !== 'function' || typeof launchHomebrew !== 'function') throw new Error('Offline link needs FTP, folders, a websrv probe, a websrv starter and a homebrew launcher.');
  let busy = false;

  const requireFtp = () => { if (!ftp.isConnected()) throw fail(L('Connect to your PS5 first.', 'Verbind eerst met je PS5.'), 'NOT_CONNECTED'); };
  async function exclusive(work) {
    if (busy) throw fail(L('Chimera is still busy with the previous step.', 'Chimera is nog bezig met de vorige stap.'), 'OFFLINE_LINK_BUSY', 429);
    busy = true;
    try { return await work(); } finally { busy = false; }
  }

  async function observe(item) {
    let files;
    try { files = await ftp.inventoryDirectory(`${HOMEBREW_ROOT}/${item.name}`); }
    catch (error) { return /no such|not found|550|ENOENT/i.test(`${error.code} ${error.message}`) ? 'absent' : 'unknown'; }
    if (!files.length) return 'absent';
    const sizes = new Map(files.map(file => [file.rel, file.size]));
    return Object.entries(item.files).every(([rel, size]) => sizes.get(rel) === size) ? 'placed' : 'different';
  }

  async function status() {
    const connected = ftp.isConnected();
    const websrv = await probeWebsrv().catch(() => false);
    const found = [];
    for (const item of Object.values(packages)) found.push({ id: item.id, name: item.name, version: item.version, state: connected ? await observe(item) : 'not-connected' });
    return { connected, websrv: websrv === true, packages: found };
  }

  // websrv is a payload: Chimera sends the catalogued, hash-checked websrv ELF to the PS5's ELF loader.
  // After a PS5 restart websrv is gone; every step that needs it starts it again by itself.
  function startWebsrv() { return exclusive(ensureWebsrv); }
  async function ensureWebsrv() {
    if (await probeWebsrv().catch(() => false)) return { websrv: true, started: false };
    const sent = await startWebsrvPayload();
    for (let waited = 0; waited < 15_000; waited += 1_000) {
      await sleep(1_000);
      if (await probeWebsrv().catch(() => false)) { audit('ps5-offline-link-websrv', { started: true, version: sent?.version || null }); return { websrv: true, started: true, version: sent?.version || null }; }
    }
    throw fail(L('websrv was sent to the PS5 but did not answer on port 8080.', 'websrv is naar de PS5 gestuurd maar antwoordde niet op poort 8080.'), 'OFFLINE_LINK_WEBSRV_SILENT', 502);
  }

  async function download(item) {
    fs.mkdirSync(cacheRoot, { recursive: true, mode: 0o700 });
    const cached = path.join(cacheRoot, `${item.name}-${item.version}.zip`);
    if (fs.existsSync(cached)) {
      const bytes = fs.readFileSync(cached);
      if (sha256(bytes) === item.sha256) return bytes;
      fs.rmSync(cached, { force: true });
    }
    const response = await fetchImpl(item.url, { redirect: 'follow' });
    if (!response.ok) throw fail(L(`Downloading ${item.name} failed (HTTP ${response.status}).`, `${item.name} downloaden mislukte (HTTP ${response.status}).`), 'OFFLINE_LINK_DOWNLOAD', 502);
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > MAX_ZIP_BYTES) throw fail(L('The download is larger than expected.', 'De download is groter dan verwacht.'), 'OFFLINE_LINK_DOWNLOAD', 502);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_ZIP_BYTES) throw fail(L('The download is larger than expected.', 'De download is groter dan verwacht.'), 'OFFLINE_LINK_DOWNLOAD', 502);
    if (sha256(bytes) !== item.sha256) throw fail(L(`${item.name} does not match its published checksum, so nothing was placed.`, `${item.name} komt niet overeen met de gepubliceerde checksum, dus er is niets geplaatst.`), 'OFFLINE_LINK_CHECKSUM', 502);
    fs.writeFileSync(cached, bytes, { mode: 0o600 });
    return bytes;
  }

  // Exactly the expected files, at the expected sizes; anything else stops before the PS5 is touched.
  async function extract(item, bytes) {
    const zip = await unzip(bytes);
    const entries = Object.values(zip.files).filter(entry => !entry.dir);
    const names = entries.map(entry => entry.name).sort();
    if (JSON.stringify(names) !== JSON.stringify(Object.keys(item.files).sort())) throw fail(L(`${item.name} does not contain the expected files.`, `${item.name} bevat niet de verwachte bestanden.`), 'OFFLINE_LINK_CONTENT', 502);
    const files = [];
    for (const entry of entries) {
      const content = Buffer.from(await entry.async('nodebuffer'));
      if (content.length !== item.files[entry.name]) throw fail(L(`${item.name} does not contain the expected files.`, `${item.name} bevat niet de verwachte bestanden.`), 'OFFLINE_LINK_CONTENT', 502);
      files.push({ rel: entry.name, content, size: content.length, sha256: sha256(content) });
    }
    return files;
  }

  async function verifyRemote(remoteDir, files) {
    for (const file of files) {
      const result = await ftp.hashRemoteFile(`${remoteDir}/${file.rel}`, { expectedSize: file.size });
      if (result?.sha256 !== file.sha256) throw fail(L(`A file did not arrive intact on the PS5: ${file.rel}.`, `Een bestand kwam niet goed aan op de PS5: ${file.rel}.`), 'OFFLINE_LINK_VERIFY', 502);
    }
  }

  // Upload to a work folder, check every file by reading it back, then move it into /data/homebrew.
  // A copy that was already there is kept under WORK_ROOT, not deleted.
  async function place({ id } = {}) {
    const item = packageOf(packages, id);
    return exclusive(async () => {
      requireFtp();
      const files = await extract(item, await download(item));
      const stamp = `${now()}-${crypto.randomBytes(3).toString('hex')}`;
      const staging = `${WORK_ROOT}/${item.name}-${stamp}`;
      const target = `${HOMEBREW_ROOT}/${item.name}`;
      fs.mkdirSync(tmpRoot, { recursive: true, mode: 0o700 });
      const local = fs.mkdtempSync(path.join(tmpRoot, 'offline-link-'));
      try {
        for (const file of files) {
          const localFile = path.join(local, 'entry');
          fs.writeFileSync(localFile, file.content, { mode: 0o600 });
          await ftp.uploadFile(localFile, `${staging}/${file.rel}`);
          fs.rmSync(localFile, { force: true });
        }
        await verifyRemote(staging, files);
      } catch (error) {
        try { await ftp.removeDir(staging); } catch (_) { /* the work folder is outside the homebrew list */ }
        throw error;
      } finally { fs.rmSync(local, { recursive: true, force: true }); }

      const before = await observe(item);
      let kept = null;
      if (before !== 'absent') {
        kept = `${WORK_ROOT}/previous-${item.name}-${stamp}`;
        await ftp.renameRemote(target, kept);
      }
      try {
        await ftp.ensureRemoteDir(HOMEBREW_ROOT);
        await ftp.renameRemote(staging, target);
        await verifyRemote(target, files);
      } catch (error) {
        // Put the earlier copy back; the new files stay in the work folder for inspection.
        try {
          if (kept) { try { await ftp.renameRemote(target, `${staging}-failed`); } catch (_) {} await ftp.renameRemote(kept, target); }
        } catch (restoreError) { error.message = `${error.message} ${L('The earlier copy is kept in', 'De eerdere kopie staat in')} ${kept}.`; }
        throw error;
      }
      audit('ps5-offline-link-placed', { app: item.name, version: item.version, sha256: item.sha256, keptPrevious: kept });
      return { id: item.id, name: item.name, version: item.version, state: 'placed', keptPrevious: kept };
    });
  }

  // Starts the app through websrv's homebrew loader, like its launcher page does (homebrew.js asks for
  // <workingDir>/<Name>.elf). websrv's README warns that homebrew can crash when another one runs.
  async function launch({ id } = {}) {
    const item = packageOf(packages, id);
    return exclusive(async () => {
      requireFtp();
      await ensureWebsrv();
      if (await observe(item) !== 'placed') throw fail(L(`Put ${item.name} on the PS5 first.`, `Zet eerst ${item.name} op de PS5.`), 'OFFLINE_LINK_NOT_PLACED');
      await launchHomebrew({ path: `${HOMEBREW_ROOT}/${item.name}/${item.elf}`, cwd: `${HOMEBREW_ROOT}/${item.name}` });
      audit('ps5-offline-link-launched', { app: item.name, version: item.version });
      return { id: item.id, name: item.name, launched: true };
    });
  }

  return { status, startWebsrv, ensureWebsrv: () => exclusive(ensureWebsrv), place, launch };
}

module.exports = { createOfflineLinkService, OFFLINE_LINK_PACKAGES: PACKAGES, OFFLINE_LINK_HOMEBREW_ROOT: HOMEBREW_ROOT, OFFLINE_LINK_WORK_ROOT: WORK_ROOT };
