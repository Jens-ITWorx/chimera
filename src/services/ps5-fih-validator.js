'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const FIH_MAGIC = Buffer.from([0x7f, 0x46, 0x49, 0x48]);
const CNT_MAGIC = Buffer.from([0x7f, 0x43, 0x4e, 0x54]);
const FIH_HEADER_SIZE = 0x10000;
const CNT_HEADER_DIGEST_OFFSET = 0x0fe0;
const CNT_HEADER_SIZE = 0x1000;
const CNT_ENTRY_SIZE = 0x20;
const IMAGE_KEY_ID = 0x20;
const IMAGE_KEY_SIZE = 0x800;
const IMAGE_KEY_WRAP_SIZE = 0x100;
const IMAGE_KEY_SLOT_STRIDE = 0x180;
const IMAGE_KEY_SLOT_OFFSETS = Object.freeze([0x000, 0x180, 0x300, 0x480, 0x600]);

function issue(code, message) { return { code, message }; }
function readExactly(fd, length, position) {
  const value = Buffer.alloc(length);
  const read = fs.readSync(fd, value, 0, length, position);
  return read === length ? value : null;
}
function safeNumber(value) { return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null; }
function isZero(value) { return value.every(byte => byte === 0); }
function nonZeroCount(value) { let count = 0; for (const byte of value) if (byte !== 0) count++; return count; }

function classifyImageKey(bytes) {
  const nativeRecords = IMAGE_KEY_SLOT_OFFSETS.map(offset => bytes.subarray(offset, offset + IMAGE_KEY_WRAP_SIZE));
  const nativePadding = IMAGE_KEY_SLOT_OFFSETS.map(offset => bytes.subarray(offset + IMAGE_KEY_WRAP_SIZE, offset + IMAGE_KEY_SLOT_STRIDE));
  nativePadding.push(bytes.subarray(0x780, IMAGE_KEY_SIZE));
  const nativeStride = nativeRecords.every(value => !isZero(value)) &&
    new Set(nativeRecords.map(value => value.toString('hex'))).size === nativeRecords.length &&
    nativePadding.every(isZero);
  if (nativeStride) return { profile: 'experimental-kstuff-rsa2048-native-stride', rsaRecordCount: nativeRecords.length, nonZeroBytes: nonZeroCount(bytes) };

  const contiguousRecords = Array.from({ length: IMAGE_KEY_SIZE / IMAGE_KEY_WRAP_SIZE }, (_, index) => bytes.subarray(index * IMAGE_KEY_WRAP_SIZE, (index + 1) * IMAGE_KEY_WRAP_SIZE));
  const filled = contiguousRecords.every(value => !isZero(value)) && nonZeroCount(bytes) >= Math.floor(IMAGE_KEY_SIZE * 0.75);
  if (filled) return { profile: 'opaque-filled-0x800', rsaRecordCount: null, nonZeroBytes: nonZeroCount(bytes) };
  return { profile: 'invalid-sparse-or-empty', rsaRecordCount: 0, nonZeroBytes: nonZeroCount(bytes) };
}

function validatePs5FihFile(filename) {
  const absolutePath = fs.realpathSync(path.resolve(String(filename || '')));
  const stat = fs.statSync(absolutePath);
  if (!stat.isFile()) throw Object.assign(new Error('PS5 packagebron moet een bestand zijn.'), { code: 'PS5_PACKAGE_FILE' });

  const errors = [];
  const warnings = [];
  const geometry = {};
  let contentId = null;
  let entryCount = 0;
  let imageCount = null;
  let imageKey = null;
  let imageKeyProfile = null;
  const fd = fs.openSync(absolutePath, 'r');
  try {
    const header = readExactly(fd, Math.min(FIH_HEADER_SIZE, stat.size), 0);
    if (!header || header.length < FIH_HEADER_SIZE) {
      errors.push(issue('FIH_HEADER_TRUNCATED', 'De FIH-header is kleiner dan 0x10000 bytes.'));
      return result();
    }
    if (!header.subarray(0, 4).equals(FIH_MAGIC)) {
      errors.push(issue('FIH_MAGIC', 'De FIH-magic ontbreekt.'));
      return result();
    }
    if (header[4] !== 1 || header.readUInt16LE(6) !== 3) errors.push(issue('FIH_VERSION', 'De FIH-structuurversie is niet 1/3.'));
    if (header[5] !== 0) errors.push(issue('FIH_NOT_DEBUG', 'Deze validator accepteert uitsluitend debug-FIH containers.'));

    const pfsOffset = safeNumber(header.readBigUInt64LE(0x10));
    const pfsSize = safeNumber(header.readBigUInt64LE(0x18));
    const cntOffset = safeNumber(header.readBigUInt64LE(0x58));
    Object.assign(geometry, { pfsOffset, pfsSize, cntOffset, blockSize: FIH_HEADER_SIZE });
    if (pfsOffset !== FIH_HEADER_SIZE) errors.push(issue('FIH_PFS_OFFSET', 'De PFS-image start niet op de vereiste 0x10000-grens.'));
    if (!pfsSize || pfsSize % FIH_HEADER_SIZE !== 0) errors.push(issue('FIH_PFS_SIZE', 'De PFS-imagegrootte is nul of niet 64-KiB uitgelijnd.'));
    if (cntOffset === null || cntOffset !== pfsOffset + pfsSize) errors.push(issue('FIH_CNT_GEOMETRY', 'De embedded CNT volgt niet exact op de PFS-image.'));
    imageCount = header.readUInt32LE(0xfc);
    if (imageCount === 0) warnings.push(issue('FIH_IMAGE_COUNT_STOCK_PROFILE', 'De FIH gebruikt het upstream stockprofiel met image-count nul; dit is structureel bekend maar bewijst geen launchcompatibiliteit.'));
    else if (imageCount !== 1) errors.push(issue('FIH_IMAGE_COUNT', 'De FIH image-count is noch het stockprofiel nul, noch één gefinaliseerde image.'));

    const gameDigest = header.subarray(0x30, 0x50);
    if (isZero(gameDigest) || !gameDigest.equals(header.subarray(0x70, 0x90)) || !gameDigest.equals(header.subarray(0xd0, 0xf0))) errors.push(issue('FIH_DIGEST_MIRRORS', 'De drie FIH game-digestvelden zijn leeg of niet identiek.'));
    if (cntOffset === null || cntOffset < FIH_HEADER_SIZE || cntOffset + CNT_HEADER_SIZE > stat.size) {
      errors.push(issue('CNT_BOUNDS', 'De embedded CNT-header valt buiten het bestand.'));
      return result();
    }

    const cnt = readExactly(fd, CNT_HEADER_SIZE, cntOffset);
    if (!cnt || !cnt.subarray(0, 4).equals(CNT_MAGIC)) {
      errors.push(issue('CNT_MAGIC', 'De embedded CNT-magic ontbreekt.'));
      return result();
    }
    entryCount = cnt.readUInt32BE(0x10);
    const mirroredEntryCount = cnt.readUInt16BE(0x16);
    const entryTableOffset = cnt.readUInt32BE(0x18);
    const bodyOffset = safeNumber(cnt.readBigUInt64BE(0x20));
    const bodySize = safeNumber(cnt.readBigUInt64BE(0x28));
    contentId = cnt.subarray(0x40, 0x70).toString('ascii').replace(/\0.*$/s, '').trim();
    Object.assign(geometry, { entryTableOffset, bodyOffset, bodySize, cntSize: bodyOffset !== null && bodySize !== null ? bodyOffset + bodySize : null });
    if (!entryCount || entryCount > 0x10000 || mirroredEntryCount !== (entryCount & 0xffff)) errors.push(issue('CNT_ENTRY_COUNT', 'De CNT-entrytelling is leeg, te groot of inconsistent.'));
    if (entryTableOffset < 0x5a0 || bodyOffset === null || bodySize === null || entryTableOffset + entryCount * CNT_ENTRY_SIZE > bodyOffset + bodySize) errors.push(issue('CNT_ENTRY_TABLE', 'De CNT-entrytabel valt buiten het begrensde CNT-gebied.'));
    if (bodyOffset === null || bodySize === null || bodyOffset < 0x2000 || bodyOffset + bodySize > stat.size - cntOffset) errors.push(issue('CNT_BODY_BOUNDS', 'De CNT-body valt buiten de packagegrenzen.'));
    if (!/^[A-Z]{2}[0-9]{4}-[A-Z]{4}[0-9]{5}_00-[A-Z0-9]{16}$/.test(contentId)) errors.push(issue('CNT_CONTENT_ID', 'De CNT bevat geen geldige PS5 content-ID.'));

    const expectedSeal = crypto.createHash('sha3-256').update(cnt.subarray(0, CNT_HEADER_DIGEST_OFFSET)).digest();
    const storedSeal = cnt.subarray(CNT_HEADER_DIGEST_OFFSET, CNT_HEADER_SIZE);
    if (!expectedSeal.equals(storedSeal)) errors.push(issue('CNT_HEADER_SEAL', 'De SHA3-256 CNT-headerseal komt niet overeen.'));

    if (entryTableOffset >= 0x5a0 && bodyOffset !== null && bodySize !== null && entryTableOffset + entryCount * CNT_ENTRY_SIZE <= bodyOffset + bodySize) {
      const entries = readExactly(fd, entryCount * CNT_ENTRY_SIZE, cntOffset + entryTableOffset);
      for (let index = 0; entries && index < entryCount; index++) {
        const offset = index * CNT_ENTRY_SIZE;
        const id = entries.readUInt32BE(offset);
        const dataOffset = entries.readUInt32BE(offset + 0x10);
        const dataSize = entries.readUInt32BE(offset + 0x14);
        if (bodyOffset !== null && bodySize !== null && (dataOffset < bodyOffset || dataOffset + dataSize > bodyOffset + bodySize)) errors.push(issue('CNT_ENTRY_BOUNDS', `CNT-entry ${index} valt buiten de body.`));
        if (id === IMAGE_KEY_ID) imageKey = { dataOffset, dataSize };
      }
    }
    if (!imageKey || imageKey.dataSize !== IMAGE_KEY_SIZE || cntOffset + imageKey.dataOffset + IMAGE_KEY_SIZE > stat.size) {
      errors.push(issue('CNT_IMAGE_KEY', 'De CNT bevat geen begrensde 0x800-byte image_key-entry.'));
    } else {
      const bytes = readExactly(fd, IMAGE_KEY_SIZE, cntOffset + imageKey.dataOffset);
      imageKeyProfile = classifyImageKey(bytes);
      if (imageKeyProfile.profile === 'invalid-sparse-or-empty') errors.push(issue('CNT_IMAGE_KEY_PROFILE', 'De image_key-entry is leeg of te schaars om een bekend begrensd profiel te vormen.'));
      else if (imageKeyProfile.profile === 'opaque-filled-0x800') warnings.push(issue('CNT_IMAGE_KEY_OPAQUE_PROFILE', 'De image_key-entry gebruikt een gevuld upstream profiel; de interne RSA-slotselectie blijft op retailhardware onbewezen.'));
      else warnings.push(issue('CNT_IMAGE_KEY_EXPERIMENTAL_PROFILE', 'De image_key-entry gebruikt Chimera\'s experimentele kstuff-slotprofiel; structurele geldigheid bewijst geen mailboxroute of launchcompatibiliteit.'));
    }
  } finally { fs.closeSync(fd); }

  return result();

  function result() {
    const structurallyValid = errors.length === 0;
    const validationLevel = structurallyValid ? 'fih-cnt-structural-v3' : 'invalid';
    const installTrust = structurallyValid
      ? { status: 'unproven', basis: 'structural-only', evidence: [validationLevel] }
      : { status: 'invalid', basis: 'structural-failure', evidence: [] };
    const resultWarnings = structurallyValid
      ? [...warnings, issue('APPINST_TRUST_UNPROVEN', 'Een geldige FIH/CNT-structuur en herkend image_key-profiel bewijzen niet dat Sony AppInst of de launchroute de package vertrouwt.')]
      : warnings;
    return {
      structurallyValid,
      validationLevel,
      errors,
      warnings: resultWarnings,
      installTrust,
      geometry,
      contentId,
      entryCount,
      imageCount,
      imageKey: imageKey ? { size: imageKey.dataSize, profile: imageKeyProfile?.profile || 'invalid', rsaRecordCount: imageKeyProfile?.rsaRecordCount ?? 0, nativeSlotStride: imageKeyProfile?.profile === 'experimental-kstuff-rsa2048-native-stride' ? IMAGE_KEY_SLOT_STRIDE : null, nonZeroBytes: imageKeyProfile?.nonZeroBytes || 0 } : null,
      routeCompatibility: structurallyValid ? { status: 'unproven', basis: 'mailbox-route-not-established', evidence: [imageKeyProfile?.profile || 'unknown-image-key-profile'] } : { status: 'invalid', basis: 'structural-failure', evidence: [] },
    };
  }
}

function validatePs5FpkgCandidate(filename, { expectedContentId, upstreamValidation } = {}) {
  const requested = path.resolve(String(filename || ''));
  let absolutePath;
  try { absolutePath = fs.realpathSync(requested); }
  catch (_) { throw Object.assign(new Error('PS5 fPKG-artifact bestaat niet.'), { code: 'PS5_FPKG_VALIDATION_FAILED' }); }
  const lstat = fs.lstatSync(requested);
  const stat = fs.statSync(absolutePath);
  if (lstat.isSymbolicLink() || !stat.isFile()) throw Object.assign(new Error('PS5 fPKG-artifact moet een regulier niet-gelinkt bestand zijn.'), { code: 'PS5_FPKG_VALIDATION_FAILED' });
  if (path.extname(absolutePath).toLowerCase() !== '.pkg') throw Object.assign(new Error('PS5 fPKG-artifact moet de letterlijke .pkg-extensie gebruiken.'), { code: 'PS5_FPKG_OUTPUT_NOT_FIH' });
  const fd = fs.openSync(absolutePath, 'r');
  let head;
  try { head = readExactly(fd, 4, 0); } finally { fs.closeSync(fd); }
  if (!head?.equals(FIH_MAGIC)) throw Object.assign(new Error(head?.equals(CNT_MAGIC) ? 'Een CNT-only container is geen finalized PS5 fPKG.' : 'Artifact heeft geen finalized FIH-magic.'), { code: 'PS5_FPKG_OUTPUT_NOT_FIH' });

  const hostInspection = validatePs5FihFile(absolutePath);
  const contentId = hostInspection.contentId;
  if (expectedContentId && contentId !== expectedContentId) throw Object.assign(new Error('FIH content-ID komt niet overeen met de geregistreerde bron.'), { code: 'PS5_FPKG_TITLE_MISMATCH', details: { expectedContentId, contentId } });
  if (!upstreamValidation || upstreamValidation.accepted !== true) throw Object.assign(new Error('De vastgepinde upstream packagevalidator heeft het artifact niet geaccepteerd.'), { code: 'PS5_FPKG_VALIDATION_FAILED', details: { upstreamValidation: upstreamValidation || null } });
  return {
    accepted: true,
    absolutePath,
    size: stat.size,
    extension: '.pkg',
    magic: '7f464948',
    contentId,
    structuralValidation: {
      status: 'accepted',
      hostCandidateChecks: ['regular-file', 'literal-pkg-extension', 'fih-magic', 'content-identity'],
      upstream: upstreamValidation,
    },
    consoleCryptographicAcceptance: { status: 'unproven' },
    consoleLaunch: { status: 'unproven' },
  };
}

module.exports = { validatePs5FihFile, validatePs5FpkgCandidate };
