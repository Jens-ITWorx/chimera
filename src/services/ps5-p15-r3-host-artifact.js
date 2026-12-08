'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const JSZip = require('jszip');

function coded(message, code, details = null) {
  return Object.assign(new Error(message), { code, details });
}

function parseSize(value, field) {
  const text = String(value || '').trim();
  const parsed = /^0x[0-9a-f]+$/i.test(text) ? Number.parseInt(text.slice(2), 16) : Number(text);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw coded('The PS5 control package contains invalid install geometry.', 'P15_R3_INSTALL_GEOMETRY_INVALID', { field, value: text });
  }
  return parsed;
}

function xmlValue(xml, name) {
  const match = String(xml).match(new RegExp(`<${name}>\\s*([^<]+?)\\s*</${name}>`, 'i'));
  return match?.[1] || null;
}

async function inspectP15R3InstallGeometry(filePath) {
  const bytes = await fs.readFile(filePath);
  const localHeader = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (localHeader < 0) {
    throw coded('The PS5 control package has no readable signed-image archive.', 'P15_R3_INSTALL_GEOMETRY_MISSING');
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes.subarray(localHeader));
  } catch (error) {
    throw coded('The PS5 control package signed-image archive is unreadable.', 'P15_R3_INSTALL_GEOMETRY_INVALID', { cause: error?.message || String(error) });
  }
  const entry = zip.file('common/etc/pfsimage.xml');
  if (!entry) {
    throw coded('The PS5 control package has no pfsimage.xml geometry evidence.', 'P15_R3_INSTALL_GEOMETRY_MISSING');
  }
  const xml = await entry.async('string');
  const packageSize = parseSize(xmlValue(xml, 'package-size'), 'package-size');
  const mountImageSize = parseSize(xmlValue(xml, 'mount-image-size'), 'mount-image-size');
  if (packageSize !== mountImageSize) {
    throw coded('The package and mount image sizes disagree.', 'P15_R3_INSTALL_GEOMETRY_MISMATCH', { packageSize, mountImageSize });
  }
  return Object.freeze({
    packageSize,
    mountImageSize,
    installedAppPkgSize: packageSize,
    provenance: 'signed-image:pfsimage.xml',
  });
}

async function sha256File(filePath) {
  const bytes = await fs.readFile(filePath);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function profileExact(inspected, descriptor) {
  const validation = inspected?.validation || {};
  return inspected?.format === 'ps5-fih-debug-package'
    && validation.structurallyValid === true
    && validation.validationLevel === 'fih-cnt-structural-v3'
    && validation.contentId === descriptor.contentId
    && validation.imageCount === 0
    && validation.imageKey?.profile === 'opaque-filled-0x800';
}

async function qualifyP15R3HostArtifact({
  filePath,
  descriptor,
  inspectPackage,
  inspectInstallGeometry = inspectP15R3InstallGeometry,
  historicalState = null,
} = {}) {
  const historicalRegistration = historicalState && typeof historicalState === 'object'
    ? structuredClone(historicalState)
    : { status: 'not-imported' };
  const base = {
    schema: 'chimera.ps5-p15-r3-host-artifact.v1',
    absolutePath: String(filePath || ''),
    currentArtifactAvailable: false,
    currentArtifactVerified: false,
    historicalRegistration,
    expected: { size: descriptor?.size ?? null, sha256: descriptor?.sha256 || null },
  };
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return Object.freeze({ ...base, status: 'missing' });
    return Object.freeze({ ...base, status: 'unproven', reason: error?.code || 'stat_failed' });
  }
  if (!stat.isFile()) return Object.freeze({ ...base, status: 'not_regular_file', currentArtifactAvailable: true });
  const available = { ...base, currentArtifactAvailable: true, size: stat.size };
  if (stat.size !== descriptor.size) return Object.freeze({ ...available, status: 'size_mismatch' });
  const sha256 = await sha256File(filePath);
  if (sha256 !== descriptor.sha256) return Object.freeze({ ...available, status: 'hash_mismatch', sha256 });
  let inspected;
  try {
    inspected = await inspectPackage(filePath);
  } catch (error) {
    return Object.freeze({ ...available, status: 'identity_unproven', sha256, reason: error?.code || 'inspection_failed' });
  }
  if (!profileExact(inspected, descriptor)) return Object.freeze({ ...available, status: 'identity_mismatch', sha256 });
  let geometry;
  try {
    geometry = await inspectInstallGeometry(filePath);
  } catch (error) {
    return Object.freeze({ ...available, status: 'geometry_unproven', sha256, reason: error?.code || 'geometry_failed' });
  }
  return Object.freeze({
    ...available,
    status: 'ready',
    sha256,
    currentArtifactVerified: true,
    geometry,
    provenance: {
      sourceRevision: descriptor.revision || null,
      sourceUrl: descriptor.url || null,
      identity: 'size+sha256+fih-profile+signed-image-geometry',
    },
  });
}

module.exports = {
  inspectP15R3InstallGeometry,
  qualifyP15R3HostArtifact,
};
