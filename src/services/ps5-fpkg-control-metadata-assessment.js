'use strict';

const fs = require('node:fs');

const FIH_HEADER_BYTES = 0x100;
const CNT_HEADER_BYTES = 0x520;
const CNT_ENTRY_BYTES = 0x20;
const PARAM_ENTRY_ID = 0x2000;
const MAX_ENTRY_COUNT = 0x10000;
const MAX_PARAM_BYTES = 256 * 1024;

function failure(message, code, details = null) {
  return Object.assign(new Error(message), { code, details });
}

function safeOffset(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw failure(`${label} is outside the supported range.`, 'PS5_FPKG_CONTROL_METADATA_GEOMETRY');
  }
  return number;
}

function readExact(fd, length, position, label) {
  const bytes = Buffer.alloc(length);
  const read = fs.readSync(fd, bytes, 0, length, position);
  if (read !== length) throw failure(`${label} is truncated.`, 'PS5_FPKG_CONTROL_METADATA_TRUNCATED');
  return bytes;
}

function issue(field, expected, actual) {
  return Object.freeze({ field, expected, actual: actual ?? null });
}

function validateParam(param, expected = {}) {
  const issues = [];
  if (!param || typeof param !== 'object' || Array.isArray(param)) {
    return [issue('param', 'JSON object', typeof param)];
  }
  if (expected.titleId && param.titleId !== expected.titleId) issues.push(issue('titleId', expected.titleId, param.titleId));
  if (expected.contentId && param.contentId !== expected.contentId) issues.push(issue('contentId', expected.contentId, param.contentId));
  if (!/^\d{2}\.\d{3}\.\d{3}$/.test(String(param.contentVersion || ''))) {
    issues.push(issue('contentVersion', 'MM.mmm.ppp', param.contentVersion));
  }
  if (!/^\d{2}\.\d{2}$/.test(String(param.masterVersion || ''))) {
    issues.push(issue('masterVersion', 'MM.mm', param.masterVersion));
  }
  if (param.applicationCategoryType !== 0) issues.push(issue('applicationCategoryType', 0, param.applicationCategoryType));
  if (param.applicationDrmType !== 'free') issues.push(issue('applicationDrmType', 'free', param.applicationDrmType));
  if (param.contentBadgeType !== 2) issues.push(issue('contentBadgeType', 2, param.contentBadgeType));
  for (const field of ['requiredSystemSoftwareVersion', 'sdkVersion']) {
    if (!/^0x[0-9a-f]{16}$/i.test(String(param[field] || ''))) issues.push(issue(field, '0x + 16 hexadecimal digits', param[field]));
  }
  const defaultLanguage = param.localizedParameters?.defaultLanguage;
  if (typeof defaultLanguage !== 'string' || !defaultLanguage
      || typeof param.localizedParameters?.[defaultLanguage]?.titleName !== 'string'
      || !param.localizedParameters[defaultLanguage].titleName.trim()) {
    issues.push(issue('localizedParameters', 'non-empty default-language titleName', null));
  }
  return issues;
}

function assessPs5FpkgControlMetadata({ sourcePath, expected = {} } = {}) {
  if (!sourcePath) throw new TypeError('sourcePath is required');
  const resolved = fs.realpathSync(String(sourcePath));
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw failure('Control artifact is not a regular file.', 'PS5_FPKG_CONTROL_METADATA_PATH');
  const fd = fs.openSync(resolved, 'r');
  try {
    const fih = readExact(fd, FIH_HEADER_BYTES, 0, 'FIH header');
    if (!fih.subarray(0, 4).equals(Buffer.from([0x7f, 0x46, 0x49, 0x48]))) {
      throw failure('Control artifact is not a finalized FIH image.', 'PS5_FPKG_CONTROL_METADATA_FORMAT');
    }
    const cntOffset = safeOffset(fih.readBigUInt64LE(0x58), 'CNT offset');
    if (cntOffset > stat.size - CNT_HEADER_BYTES) {
      throw failure('Embedded CNT header is outside the artifact.', 'PS5_FPKG_CONTROL_METADATA_GEOMETRY');
    }
    const cnt = readExact(fd, CNT_HEADER_BYTES, cntOffset, 'CNT header');
    if (!cnt.subarray(0, 4).equals(Buffer.from([0x7f, 0x43, 0x4e, 0x54]))) {
      throw failure('Embedded CNT magic is missing.', 'PS5_FPKG_CONTROL_METADATA_FORMAT');
    }
    const entryCount = cnt.readUInt32BE(0x10);
    const entryTableOffset = cnt.readUInt32BE(0x18);
    if (entryCount < 1 || entryCount > MAX_ENTRY_COUNT) {
      throw failure('CNT entry count exceeds the metadata bound.', 'PS5_FPKG_CONTROL_METADATA_ENTRIES');
    }
    const tableBytes = entryCount * CNT_ENTRY_BYTES;
    if (cntOffset + entryTableOffset > stat.size - tableBytes) {
      throw failure('CNT entry table is outside the artifact.', 'PS5_FPKG_CONTROL_METADATA_GEOMETRY');
    }
    const table = readExact(fd, tableBytes, cntOffset + entryTableOffset, 'CNT entry table');
    const matches = [];
    for (let index = 0; index < entryCount; index += 1) {
      const offset = index * CNT_ENTRY_BYTES;
      if (table.readUInt32BE(offset) !== PARAM_ENTRY_ID) continue;
      matches.push({
        flags1: table.readUInt32BE(offset + 0x08),
        dataOffset: table.readUInt32BE(offset + 0x10),
        dataSize: table.readUInt32BE(offset + 0x14),
      });
    }
    if (matches.length !== 1) {
      throw failure('Control artifact must contain exactly one param.json entry.', 'PS5_FPKG_CONTROL_METADATA_PARAM_COUNT', { count: matches.length });
    }
    const entry = matches[0];
    if ((entry.flags1 & 0x80000000) !== 0) {
      throw failure('Control param.json entry must be directly inspectable.', 'PS5_FPKG_CONTROL_METADATA_PARAM_ENCRYPTED');
    }
    if (entry.dataSize < 2 || entry.dataSize > MAX_PARAM_BYTES
        || cntOffset + entry.dataOffset > stat.size - entry.dataSize) {
      throw failure('Control param.json entry exceeds its bounded artifact range.', 'PS5_FPKG_CONTROL_METADATA_PARAM_SIZE');
    }
    const raw = readExact(fd, entry.dataSize, cntOffset + entry.dataOffset, 'param.json');
    let param;
    try { param = JSON.parse(raw.toString('utf8')); }
    catch (_) { throw failure('Control param.json is invalid JSON.', 'PS5_FPKG_CONTROL_METADATA_PARAM_JSON'); }
    const issues = validateParam(param, expected);
    return Object.freeze({
      schema: 'chimera.ps5-fpkg-control-metadata-assessment.v1',
      status: issues.length ? 'metadata_rejected' : 'metadata_qualified',
      qualified: issues.length === 0,
      sourceSize: stat.size,
      paramSize: raw.length,
      metadata: Object.freeze({
        titleId: param.titleId || null,
        contentId: param.contentId || null,
        contentVersion: param.contentVersion || null,
        masterVersion: param.masterVersion || null,
        applicationCategoryType: param.applicationCategoryType ?? null,
        applicationDrmType: param.applicationDrmType || null,
        contentBadgeType: param.contentBadgeType ?? null,
        requiredSystemSoftwareVersion: param.requiredSystemSoftwareVersion || null,
        sdkVersion: param.sdkVersion || null,
      }),
      issues: Object.freeze(issues),
      consoleContacted: false,
      consoleMutationPerformed: false,
      installedInferred: false,
      launchInferred: false,
    });
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { assessPs5FpkgControlMetadata, validateParam };
