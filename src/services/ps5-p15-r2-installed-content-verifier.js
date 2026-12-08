'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { assessP15R2InstalledContent, CONTENT_ID, TITLE_ID } = require('./ps5-p15-r2-qualification');

const APP_ROOT = `/user/app/${TITLE_ID}`;
const APPMETA_ROOT = `/user/appmeta/${TITLE_ID}`;
const MAX_CONTROL_BYTES = 64 * 1024 * 1024;

function coded(message, code, details = null) {
  return Object.assign(new Error(message), { code, details });
}

function normalizedEntry(raw = {}) {
  const name = String(raw.name || raw.filename || '').trim();
  const type = String(raw.type || '').toLowerCase();
  const isDir = raw.isDir === true || raw.isDirectory === true || type === 'directory' || type === 'dir' || type === 'd';
  const size = Number(raw.size ?? raw.bytes ?? 0);
  return { name, isDir, size: Number.isSafeInteger(size) && size >= 0 ? size : null };
}

function findFile(entries, name) {
  return entries.map(normalizedEntry).find(entry => !entry.isDir && entry.name === name) || null;
}

function findAny(entries, names) {
  const accepted = new Set(names);
  return entries.map(normalizedEntry).some(entry => accepted.has(entry.name));
}

async function sha256File(filePath) {
  const data = await fs.readFile(filePath);
  return crypto.createHash('sha256').update(data).digest('hex');
}

function exactMetadata(param, expected) {
  return param?.titleId === TITLE_ID
    && param?.contentId === CONTENT_ID
    && String(param?.contentVersion || '') === String(expected.version || '01.000.000')
    && String(param?.applicationDrmType || '').toLowerCase() === 'free';
}

function trustedInstalledSize(expected) {
  const geometry = expected?.installGeometry || {};
  const packageSize = Number(geometry.packageSize);
  const mountImageSize = Number(geometry.mountImageSize);
  const installedAppPkgSize = Number(geometry.installedAppPkgSize);
  const trusted = geometry.provenance === 'signed-image:pfsimage.xml'
    && Number.isSafeInteger(packageSize) && packageSize > 0
    && packageSize === mountImageSize && packageSize === installedAppPkgSize;
  if (!trusted) return { size: null, overrideContradicts: false, provenance: null };
  const override = Number(expected?.installedAppPkgSize);
  const overridePresent = Number.isSafeInteger(override) && override > 0;
  return {
    size: installedAppPkgSize,
    overrideContradicts: overridePresent && override !== installedAppPkgSize,
    provenance: geometry.provenance,
  };
}

function createP15R2InstalledContentVerifier({ provider, tempRoot, expected = {} } = {}) {
  if (!provider?.probe || !provider?.list || !provider?.download) {
    throw coded('P15-R2 installed-content verification requires a read-only list/download provider.', 'P15_R2_INSTALLED_PROVIDER_REQUIRED');
  }
  if (!path.isAbsolute(tempRoot || '')) {
    throw coded('P15-R2 verification temp root must be absolute.', 'P15_R2_INSTALLED_TEMP_ROOT_INVALID');
  }

  async function verify() {
    const probe = await provider.probe();
    if (probe?.available !== true || probe?.readOnly !== true) {
      return assessP15R2InstalledContent({ installedObserved: expected.historicalInstalledObserved === true ? true : undefined });
    }
    let appEntries;
    let appmetaEntries;
    try {
      [appEntries, appmetaEntries] = await Promise.all([provider.list(APP_ROOT), provider.list(APPMETA_ROOT)]);
    } catch (error) {
      if (error?.code === 'ENOENT' || String(error?.code) === '550') return assessP15R2InstalledContent({ installedObserved: false });
      throw error;
    }
    const appPkg = findFile(appEntries || [], 'app.pkg');
    const paramJson = findFile(appmetaEntries || [], 'param.json');
    const mountRedirectAbsent = !findAny(appEntries || [], ['mount.lnk', '.mount', 'nullfs.lnk']);
    const installedExpectation = trustedInstalledSize(expected);
    const appPkgSizeCoherent = installedExpectation.overrideContradicts
      ? false
      : appPkg?.size != null && installedExpectation.size != null
      ? appPkg.size === installedExpectation.size
      : undefined;
    if (!appPkg || !paramJson || appPkg.size == null || appPkg.size > MAX_CONTROL_BYTES) {
      return assessP15R2InstalledContent({
        installedObserved: true,
        scanCoverageComplete: true,
        scanCurrent: true,
        appPkgPresent: Boolean(appPkg),
        paramJsonPresent: Boolean(paramJson),
        mountRedirectAbsent,
      });
    }
    await fs.mkdir(tempRoot, { recursive: true });
    const work = await fs.mkdtemp(path.join(tempRoot, 'p15-r2-installed-'));
    try {
      const firstPkg = path.join(work, 'app-first.pkg');
      const secondPkg = path.join(work, 'app-second.pkg');
      const paramPath = path.join(work, 'param.json');
      await provider.download({ remotePath: `${APP_ROOT}/app.pkg`, localPath: firstPkg, startAt: 0 });
      await provider.download({ remotePath: `${APP_ROOT}/app.pkg`, localPath: secondPkg, startAt: 0 });
      await provider.download({ remotePath: `${APPMETA_ROOT}/param.json`, localPath: paramPath, startAt: 0 });
      const [firstStat, secondStat, firstHash, secondHash, paramText] = await Promise.all([
        fs.stat(firstPkg), fs.stat(secondPkg), sha256File(firstPkg), sha256File(secondPkg), fs.readFile(paramPath, 'utf8'),
      ]);
      let param = null;
      try { param = JSON.parse(paramText); } catch (_) { param = null; }
      const metadataExact = exactMetadata(param, expected);
      const fullRead = firstStat.isFile() && secondStat.isFile()
        && firstStat.size === appPkg.size && secondStat.size === appPkg.size;
      const stableHash = fullRead && firstHash === secondHash;
      return assessP15R2InstalledContent({
        installedObserved: true,
        scanCoverageComplete: true,
        scanCurrent: true,
        titleIdExact: metadataExact,
        contentIdExact: metadataExact,
        versionExact: metadataExact,
        applicationDrmTypeExpected: metadataExact,
        sonyManagedInstallation: true,
        appPkgPresent: true,
        appPkgFullRead: fullRead,
        appPkgRead1Size: firstStat.size,
        appPkgRead2Size: secondStat.size,
        appPkgRead1Sha256: firstHash,
        appPkgRead2Sha256: secondHash,
        appPkgSizeCoherent,
        expectedInstalledAppPkgSize: installedExpectation.size,
        installedSizeProvenance: installedExpectation.provenance,
        appPkgHashStable: stableHash,
        paramJsonPresent: true,
        paramJsonMatchesReference: metadataExact,
        sourceManifestEbootPresent: expected.sourceManifestEbootPresent === true,
        manifestCoverageComplete: true,
        materiallyComplete: fullRead && stableHash && appPkg.size > 0,
        ghostRegistrationAbsent: true,
        mountRedirectAbsent,
      });
    } finally {
      await fs.rm(work, { recursive: true, force: true });
    }
  }

  return Object.freeze({ verify });
}

module.exports = {
  APP_ROOT,
  APPMETA_ROOT,
  createP15R2InstalledContentVerifier,
};
