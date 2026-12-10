import { decodeTrophy2IntegrityEnvelope, rebuildTrophy2IntegrityDigests, TROPHY2_INTEGRITY } from './trophy2-integrity.mjs';

// Rebuilds, for one locked trophy, the TRPTITLE.DAT the console's own trophy daemon writes when that
// trophy is unlocked. The field list comes from before/after pairs captured around real unlocks
// (docs/TROPHY_SCOPE.md); every pair is reproduced byte for byte. Anything
// outside the observed shape is refused instead of guessed: several trophy groups, a platinum, the
// last open trophy of a set, a time before the newest earned trophy, or summary fields that do not
// already agree with the trophy records.
const TITLE_HEADER_OFFSET = 0x40;
const DIRECTORY_OFFSET = 0x70;
const DIRECTORY_ENTRY_BYTES = 0x20;
const RECORD_HEADER_BYTES = 0x10;
const SCE_RTC_UNIX_EPOCH_US = 62_135_596_800_000_000n;
const SHAPES = Object.freeze({ 0x2: 0x60, 0x500: 0xc0, 0x600: 0x1f0, 0x700: 0xb0, 0x800: 0x50 });
const BITMAP_BYTES = 0x20;
const PLATINUM = 1;

function refuse(code) { throw Object.assign(new Error(code), { code }); }

export function trophy2TickFromUnixMs(milliseconds) {
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) refuse('TROPHY2_CLOSED_UNLOCK_TIME_INVALID');
  // The console stamps trophies in whole seconds.
  return SCE_RTC_UNIX_EPOCH_US + BigInt(Math.floor(milliseconds / 1000)) * 1_000_000n;
}

function directory(logical) {
  if (logical.length < DIRECTORY_OFFSET || logical.subarray(0, 4).toString('ascii') !== 'T2PD' ||
      logical.subarray(TITLE_HEADER_OFFSET, TITLE_HEADER_OFFSET + 4).toString('ascii') !== 'T2TD')
    refuse('TROPHY2_CLOSED_UNLOCK_FORMAT');
  const count = logical.readUInt32BE(TITLE_HEADER_OFFSET + 8);
  if (count < 1 || count > 32 || DIRECTORY_OFFSET + count * DIRECTORY_ENTRY_BYTES > logical.length) refuse('TROPHY2_CLOSED_UNLOCK_FORMAT');
  const sections = new Map();
  for (let index = 0; index < count; index += 1) {
    const entry = DIRECTORY_OFFSET + index * DIRECTORY_ENTRY_BYTES;
    const type = logical.readUInt32BE(entry), recordSize = logical.readUInt32BE(entry + 4), records = logical.readUInt32BE(entry + 12);
    const offset = TITLE_HEADER_OFFSET + Number(logical.readBigUInt64BE(entry + 16));
    if (sections.has(type) || !Number.isSafeInteger(offset) || records < 1 || records > 4096 ||
        offset + (recordSize + RECORD_HEADER_BYTES) * records > logical.length) refuse('TROPHY2_CLOSED_UNLOCK_FORMAT');
    sections.set(type, { recordSize, records, offset });
  }
  for (const [type, recordSize] of Object.entries(SHAPES)) {
    if (sections.get(Number(type))?.recordSize !== recordSize) refuse('TROPHY2_CLOSED_UNLOCK_FORMAT');
  }
  return sections;
}

const payloadAt = (section, record = 0) => section.offset + record * (section.recordSize + RECORD_HEADER_BYTES) + RECORD_HEADER_BYTES;

function unlockedRecord(payload) {
  const tick = payload.readBigUInt64BE(0x10);
  return payload.readUInt32BE(4) === 0x11 && payload.readUInt32BE(8) === 0x2000 && payload.readUInt32BE(0xc) === 0 &&
    tick > SCE_RTC_UNIX_EPOCH_US && payload.readBigUInt64BE(0x20) === tick && payload.readBigUInt64BE(0x18) === 0n &&
    payload.readBigUInt64BE(0x28) === 0n && payload.readUInt32BE(0x30) === 0x55000000 && payload.readUInt32BE(0x34) === 8 &&
    payload.readUInt32BE(0x38) === 0 && payload.readUInt32BE(0x3c) === 1 && payload.subarray(0x40).every(value => value === 0);
}

function inspect(logical) {
  const sections = directory(logical);
  const state = sections.get(0x2), definitions = sections.get(0x500), summary = sections.get(0x600), group = sections.get(0x700), trophies = sections.get(0x800);
  // One summary and one group record is the only layout observed; a set with add-on groups is refused.
  if (state.records !== 1 || summary.records !== 1 || group.records !== 1 || trophies.records !== definitions.records ||
      trophies.records > BITMAP_BYTES * 8) refuse('TROPHY2_CLOSED_UNLOCK_LAYOUT_UNSUPPORTED');
  const earned = Buffer.alloc(BITMAP_BYTES);
  const grades = [];
  let newest = 0n, open = 0;
  for (let id = 0; id < trophies.records; id += 1) {
    const record = logical.subarray(payloadAt(trophies, id), payloadAt(trophies, id) + trophies.recordSize);
    const definition = payloadAt(definitions, id);
    if (record.readUInt32BE(0) !== id || logical.readUInt32BE(definition) !== id) refuse('TROPHY2_CLOSED_UNLOCK_FORMAT');
    const grade = logical.readUInt32BE(definition + 4);
    if (grade < 1 || grade > 4) refuse('TROPHY2_CLOSED_UNLOCK_FORMAT');
    grades.push(grade);
    if (record.subarray(4).every(value => value === 0)) { if (grade !== PLATINUM) open += 1; continue; }
    if (!unlockedRecord(record)) refuse('TROPHY2_CLOSED_UNLOCK_STATE_UNKNOWN');
    earned[id >> 3] |= 1 << (id & 7);
    const tick = record.readBigUInt64BE(0x10);
    if (tick > newest) newest = tick;
  }
  const summaryAt = payloadAt(summary), groupAt = payloadAt(group), stateAt = payloadAt(state);
  const bitmaps = [summaryAt + 0x70, summaryAt + 0x170, groupAt + 0x30];
  // The summary must already describe exactly the trophies the records show; otherwise this file
  // holds something the pairs did not, and it is left alone.
  for (const at of bitmaps) if (!logical.subarray(at, at + BITMAP_BYTES).equals(earned)) refuse('TROPHY2_CLOSED_UNLOCK_SUMMARY_MISMATCH');
  const newestFields = [summaryAt + 0x30, summaryAt + 0x60, groupAt + 0x10];
  for (const at of newestFields) if (logical.readBigUInt64BE(at) !== newest) refuse('TROPHY2_CLOSED_UNLOCK_SUMMARY_MISMATCH');
  return { trophies, definitions, grades, open, newest, bitmaps, newestFields, summaryAt, stateAt };
}

// Unlocks a list of locked trophies, each with its own earned time, in one write. `writtenTick` is the
// moment of writing. With a single trophy whose time equals `writtenTick` this is exactly what the
// console does on an unlock; the pairs prove that case. For other times the same rules are applied
// that every recorded file obeys: the newest-earned fields hold the newest earned time of the set,
// the bitmaps hold the earned trophies, and each unlock advances the two revisions.
export function buildTrophy2ClosedUnlockSet(buffer, { unlocks, writtenTick } = {}) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('TROPHY2_CLOSED_UNLOCK_BUFFER_REQUIRED');
  const validTick = tick => typeof tick === 'bigint' && tick > SCE_RTC_UNIX_EPOCH_US && tick < 1n << 63n && tick % 1_000_000n === 0n;
  if (!Array.isArray(unlocks) || unlocks.length < 1 || unlocks.length > BITMAP_BYTES * 8 || !validTick(writtenTick)) refuse('TROPHY2_CLOSED_UNLOCK_TIME_INVALID');
  const decoded = decodeTrophy2IntegrityEnvelope(buffer);
  if (decoded.report.present !== true || decoded.report.allDigestsValid !== true) refuse('TROPHY2_CLOSED_UNLOCK_FORMAT');
  const logical = Buffer.from(decoded.logical);
  const found = inspect(logical);
  const chosen = new Set();
  for (const { trophyId, tick } of unlocks) {
    if (!Number.isInteger(trophyId) || trophyId < 0 || trophyId >= found.trophies.records || chosen.has(trophyId)) refuse('TROPHY2_CLOSED_UNLOCK_TROPHY_UNKNOWN');
    if (!validTick(tick) || tick > writtenTick) refuse('TROPHY2_CLOSED_UNLOCK_TIME_INVALID');
    if (found.grades[trophyId] === PLATINUM) refuse('TROPHY2_CLOSED_UNLOCK_PLATINUM');
    const at = payloadAt(found.trophies, trophyId);
    if (!logical.subarray(at + 4, at + found.trophies.recordSize).every(value => value === 0)) refuse('TROPHY2_CLOSED_UNLOCK_NOT_LOCKED');
    // An earned record repeats sixteen bytes of its definition. Only the plain earned-or-not kind was
    // observed; a trophy with a progress target carries other values there and is refused.
    const definition = payloadAt(found.definitions, trophyId) + 0x30;
    if (logical.readUInt32BE(definition) !== 0x55000000 || logical.readUInt32BE(definition + 4) !== 8 ||
        logical.readUInt32BE(definition + 8) !== 0 || logical.readUInt32BE(definition + 12) !== 1) refuse('TROPHY2_CLOSED_UNLOCK_KIND_UNSUPPORTED');
    chosen.add(trophyId);
  }
  // The console awards the platinum itself when the last trophy falls; that write was never observed.
  if (found.open - chosen.size < 1) refuse('TROPHY2_CLOSED_UNLOCK_COMPLETES_SET');

  let newest = found.newest;
  for (const { trophyId, tick } of unlocks) {
    const at = payloadAt(found.trophies, trophyId);
    logical.writeUInt32BE(0x11, at + 4); logical.writeUInt32BE(0x2000, at + 8);
    logical.writeBigUInt64BE(tick, at + 0x10); logical.writeBigUInt64BE(tick, at + 0x20);
    logical.copy(logical, at + 0x30, payloadAt(found.definitions, trophyId) + 0x30, payloadAt(found.definitions, trophyId) + 0x40);
    for (const bitmap of found.bitmaps) logical[bitmap + (trophyId >> 3)] |= 1 << (trophyId & 7);
    if (tick > newest) newest = tick;
  }
  for (const field of found.newestFields) logical.writeBigUInt64BE(newest, field);
  // The state record: its revision advances by two per unlock, its last-change time becomes the time
  // of writing and the time after it is cleared. The summary revision advances by one per unlock.
  const count = BigInt(unlocks.length);
  logical.writeBigUInt64BE(logical.readBigUInt64BE(found.stateAt + 8) + 2n * count, found.stateAt + 8);
  logical.writeBigUInt64BE(writtenTick, found.stateAt + 0x10);
  logical.writeBigUInt64BE(0n, found.stateAt + 0x18);
  logical.writeBigUInt64BE(logical.readBigUInt64BE(found.summaryAt) + count, found.summaryAt);

  const physical = Buffer.from(buffer);
  const frames = decoded.report.frameCount;
  for (let index = 0; index < frames; index += 1) {
    logical.copy(physical, TROPHY2_INTEGRITY.headerBytes + index * TROPHY2_INTEGRITY.frameBytes,
      TROPHY2_INTEGRITY.headerBytes + index * TROPHY2_INTEGRITY.dataBytes,
      TROPHY2_INTEGRITY.headerBytes + (index + 1) * TROPHY2_INTEGRITY.dataBytes);
  }
  const rebuilt = rebuildTrophy2IntegrityDigests(physical);
  logical.fill(0); physical.fill(0); decoded.logical.fill(0);
  return rebuilt;
}

// The observed case: one trophy, earned at the moment of writing, newer than everything in the set.
export function buildTrophy2ClosedUnlock(buffer, { trophyId, tick } = {}) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('TROPHY2_CLOSED_UNLOCK_BUFFER_REQUIRED');
  if (typeof tick !== 'bigint' || tick <= SCE_RTC_UNIX_EPOCH_US || tick >= 1n << 63n) refuse('TROPHY2_CLOSED_UNLOCK_TIME_INVALID');
  const decoded = decodeTrophy2IntegrityEnvelope(buffer);
  if (decoded.report.present !== true || decoded.report.allDigestsValid !== true) refuse('TROPHY2_CLOSED_UNLOCK_FORMAT');
  const newest = inspect(decoded.logical).newest;
  decoded.logical.fill(0);
  if (tick <= newest) refuse('TROPHY2_CLOSED_UNLOCK_TIME_NOT_NEWEST');
  return buildTrophy2ClosedUnlockSet(buffer, { unlocks: [{ trophyId, tick }], writtenTick: tick });
}
