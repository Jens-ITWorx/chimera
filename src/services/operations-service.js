'use strict';
const { L } = require('../core/localized-message');
const { withinTimeWindow, validTime } = require('../core/time-window');

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const JSZip = require('jszip');
const { readZipEntryBounded } = require('../server/zip-limits');
const nodeFetch = require('node-fetch');
const { redact } = require('../platform/logger');
const { redactBugReport, bugReportText, buildBugReportZip } = require('./bug-report-redaction');
const { readBuildInfo } = require('../platform/build-info');
const github = require('../github');
const { createShadowMountReadOnlyClient } = require('./shadowmount-readonly-client');

const TASK_DEFINITIONS = Object.freeze([
  { id: 'library-scan', label: 'Scan game libraries', defaultIntervalMinutes: 15, initialDelayMs: 4_000 },
  { id: 'metadata-refresh', label: 'Fill in game details', defaultIntervalMinutes: 30, initialDelayMs: 12_000 },
  { id: 'game-update-refresh', label: 'Check official game updates', defaultIntervalMinutes: 360, initialDelayMs: 20_000 },
  { id: 'payload-sync', label: 'Sync the payload catalog', defaultIntervalMinutes: 360, initialDelayMs: 25_000 },
  { id: 'ecosystem-refresh', label: 'Sync the ecosystem catalog', defaultIntervalMinutes: 360, initialDelayMs: 35_000 },
  { id: 'cheat-sync', label: 'Sync cheats and patches', defaultIntervalMinutes: 1_440, initialDelayMs: 45_000 },
  { id: 'ecosystem-health', label: 'Check console health', defaultIntervalMinutes: 30, initialDelayMs: 60_000 },
  { id: 'storage-audit', label: 'Check storage and integrity', defaultIntervalMinutes: 360, initialDelayMs: 70_000 },
  { id: 'recovery-snapshot', label: 'Create a restore point', defaultIntervalMinutes: 1_440, initialDelayMs: 90_000 },
  { id: 'save-vault', label: 'Create Save Vault snapshots', defaultIntervalMinutes: 1_440, initialDelayMs: 90_000, defaultEnabled: false, needsConsole: true },
  { id: 'backup-replication', label: 'Copy backups to the second location', defaultIntervalMinutes: 1_440, initialDelayMs: 110_000, defaultEnabled: false },
  { id: 'backup-restore-drill', label: 'Test restore the latest copy', defaultIntervalMinutes: 10_080, initialDelayMs: 130_000, defaultEnabled: false },
  // Re-reads a bounded number of library bytes against their manifest (src/core/library-scrub.js).
  // Off by default: on Unraid it would spin up array disks every night.
  // Read-only console scan, also started when the PS5 becomes reachable again or shows other external
  // drives (create-registry). On by default since 2026-11-17: the owner deletes games on the console and
  // swaps external SSDs, and the library has to notice that without a button.
  { id: 'console-rescan', label: 'Read what is on the PS5 again', defaultIntervalMinutes: 360, initialDelayMs: 140_000, needsConsole: true },
  // Read-only: the trophy lists of the PS5 games on the console, kept for the Trophies page and the TV.
  { id: 'trophy-refresh', label: 'Read trophies from the PS5', defaultIntervalMinutes: 360, initialDelayMs: 180_000, needsConsole: true },
  // Read-only on the library: takes the three trophy files of games that are not installed out of
  // their archive, one archive at a time, so their trophy set can be placed without waiting.
  { id: 'trophy-set-prepare', label: 'Read trophy lists from library archives', defaultIntervalMinutes: 360, initialDelayMs: 200_000 },
  // Read-only snapshots of emulator saves on the PS5 (register-native-homebrew-commands).
  { id: 'emulator-save-vault', label: 'Back up emulator saves', defaultIntervalMinutes: 1_440, initialDelayMs: 160_000, defaultEnabled: false, needsConsole: true },
  // Removes what Chimera itself left behind: downloads already handed over and the staged game copies
  // of builds that failed or were cancelled a week ago. Never touches the library or a backup.
  { id: 'housekeeping', label: 'Clean up temporary files', defaultIntervalMinutes: 1_440, initialDelayMs: 240_000 },
  { id: 'library-scrub', label: 'Re-check library copies byte for byte', defaultIntervalMinutes: 1_440, initialDelayMs: 150_000, defaultEnabled: false },
]);

const REMOTE_CONFIGS = Object.freeze([
  { id: 'etahen-config', label: 'etaHEN-configuratie', remotePath: '/data/etaHEN/config.ini', maxBytes: 256 * 1024 },
  { id: 'pldmgr-config', label: 'Payload Manager configuration', remotePath: '/data/pldmgr/pldmgr_config.txt', maxBytes: 256 * 1024 },
  { id: 'pldmgr-autoload', label: 'Payload Manager autoload', remotePath: '/data/pldmgr/autoload.txt', maxBytes: 64 * 1024 },
  { id: 'shadowmount-config', label: 'ShadowMount-configuratie', remotePath: '/data/shadowmount/config.ini', maxBytes: 256 * 1024 },
  { id: 'shadowmount-manual', label: 'ShadowMount manual.lst', remotePath: '/data/shadowmount/manual.lst', maxBytes: 512 * 1024 },
  { id: 'shadowmount-status', label: 'ShadowMount-status', remotePath: '/data/shadowmount/manual.status', maxBytes: 512 * 1024 },
]);

const SNAPSHOT_ID = /^\d{8}T\d{6}Z-[a-f0-9]{8}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const RECOVERY_ARCHIVE_MAX_BYTES = 256 * 1024 * 1024;
const RECOVERY_UNPACKED_MAX_BYTES = 192 * 1024 * 1024;
const GAME_ID = /(?:CUSA|PPSA)\d{5}/i;
const PARTIAL_FILE = /(?:\.part|\.partial|\.tmp|\.download|\.crdownload|\.aria2)$/i;

function asText(value, maxBytes, label) {
  const text = String(value ?? '');
  if (text.includes('\0')) throw new Error(L(`${label} contains invalid null characters.`, `${label} bevat ongeldige nultekens.`));
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error(`${label} is te groot.`);
  return text.replace(/\r\n/g, '\n');
}

function safeJson(value) {
  try { return JSON.stringify(value); } catch (_) { return JSON.stringify({ result: String(value) }); }
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function validSqliteBuffer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 100 && buffer.subarray(0, 16).toString('binary') === 'SQLite format 3\0';
}

function summarize(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value.slice(0, 2_000);
  return safeJson(value).slice(0, 4_000);
}

function parseVersion(value) {
  const match = String(value || '').trim().match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : null;
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) > (b[index] || 0) ? 1 : -1;
  }
  return 0;
}

function formatBytes(value) {
  const bytes = Number(value || 0);
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let amount = bytes;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit += 1; }
  return `${amount >= 10 || unit === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unit]}`;
}

function sanitizeShadowValue(value, limit = 2_048) {
  return String(value == null ? '' : value)
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, limit);
}

const SHADOW_BOOLEAN_KEYS = new Set([
  'debug', 'quiet_mode', 'mount_read_only', 'force_mount', 'app_install_all', 'recursive_scan',
  'backport_fakelib', 'global_fakelib', 'kstuff_game_auto_toggle', 'kstuff_crash_detection',
]);
const SHADOW_RANGES = Object.freeze({
  scan_depth: [1, 2], scan_interval_seconds: [1, 3600], stability_wait_seconds: [0, 3600],
  kstuff_pause_delay_image_seconds: [0, 3600], kstuff_pause_delay_direct_seconds: [0, 3600],
  lvd_exfat_sector_size: [512, 65536], lvd_ufs_sector_size: [512, 65536], lvd_pfs_sector_size: [512, 65536],
  md_exfat_sector_size: [512, 65536], md_ufs_sector_size: [512, 65536],
});
const SHADOW_ENUMS = Object.freeze({ exfat_backend: ['lvd', 'md'], ufs_backend: ['lvd', 'md'], global_fakelib_priority: ['game', 'global'] });
const SHADOW_REPEATABLE = new Set(['image_ro', 'image_rw', 'image_sector', 'global_fakelib_exclude', 'kstuff_no_pause', 'kstuff_delay', 'scanpath']);

function analyzeShadowMountConfig(input) {
  const text = asText(input, 64 * 1024, 'config.ini');
  const findings = [];
  const values = {};
  const knownKeys = new Set([...SHADOW_BOOLEAN_KEYS, ...Object.keys(SHADOW_RANGES), ...Object.keys(SHADOW_ENUMS), ...SHADOW_REPEATABLE, 'global_fakelib_path']);
  const push = (severity, key, message, line) => findings.push({ severity, key: key || null, message, line });
  const booleanValue = (key, value) => {
    const normalized = String(value || '').toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(normalized) || (key === 'mount_read_only' && normalized === 'ro')) return true;
    if (['0', 'false', 'no', 'off'].includes(normalized) || (key === 'mount_read_only' && normalized === 'rw')) return false;
    return null;
  };
  const lines = text.split('\n');
  lines.forEach((raw, index) => {
    const lineNumber = index + 1;
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';') || /^\[[^\]\0]{1,80}\]$/.test(line)) return;
    const equals = line.indexOf('=');
    if (equals <= 0) { push('invalid', null, 'Regel is geen key=value-configuratie.', lineNumber); return; }
    const key = line.slice(0, equals).trim().toLowerCase();
    const value = line.slice(equals + 1).trim();
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) { push('invalid', key, 'Configuratiesleutel bevat ongeldige tekens.', lineNumber); return; }
    if (!knownKeys.has(key)) { push('unknown', key, L('Chimera does not know this setting. It keeps it as it is and does not use it.', 'Onbekende toekomstige key blijft behouden maar wordt niet geïnterpreteerd.'), lineNumber); return; }
    if (!SHADOW_REPEATABLE.has(key) && values[key] !== undefined) push('warning', key, 'Niet-herhaalbare key komt meermaals voor; upstream kan alleen de laatste waarde gebruiken.', lineNumber);
    if (SHADOW_REPEATABLE.has(key)) (values[key] ||= []).push(value); else values[key] = value;
    if (SHADOW_BOOLEAN_KEYS.has(key) && booleanValue(key, value) === null) push('invalid', key, 'Boolean moet 1/0, true/false, yes/no of on/off zijn.', lineNumber);
    if (SHADOW_RANGES[key]) {
      const number = Number(value); const [minimum, maximum] = SHADOW_RANGES[key];
      if (!Number.isInteger(number) || number < minimum || number > maximum) push('invalid', key, `Waarde moet een geheel getal tussen ${minimum} en ${maximum} zijn.`, lineNumber);
      if (key.endsWith('_sector_size') && Number.isInteger(number) && (number & (number - 1)) !== 0) push('invalid', key, 'Sectorgrootte moet een macht van twee zijn.', lineNumber);
    }
    if (SHADOW_ENUMS[key] && !SHADOW_ENUMS[key].includes(value.toLowerCase())) push('invalid', key, `Waarde moet ${SHADOW_ENUMS[key].join(' of ')} zijn.`, lineNumber);
    if (['scanpath', 'global_fakelib_path'].includes(key) && (!value.startsWith('/') || value.includes('..') || value.includes('\0'))) push('invalid', key, 'Pad moet absoluut zijn en mag geen traversal bevatten.', lineNumber);
    if (['global_fakelib_exclude', 'kstuff_no_pause'].includes(key) && !/^(?:CUSA|PPSA)\d{5}$/i.test(value)) push('invalid', key, 'Waarde moet een geldige CUSA/PPSA-title-ID zijn.', lineNumber);
    if (key === 'kstuff_delay') {
      const match = value.match(/^((?:CUSA|PPSA)\d{5}):(\d{1,4})$/i);
      if (!match || Number(match[2]) > 3600) push('invalid', key, 'Gebruik TITLE_ID:seconden met 0 t/m 3600 seconden.', lineNumber);
    }
    if (['image_ro', 'image_rw'].includes(key) && (!value || value.length > 240 || /[\\/\0]/.test(value))) push('invalid', key, 'Gebruik alleen een imagebestandsnaam, geen pad.', lineNumber);
    if (key === 'image_sector') {
      const match = value.match(/^(.{1,240}):(512|1024|2048|4096|8192|16384|32768|65536)$/);
      if (!match || /[\\/\0]/.test(match?.[1] || '')) push('invalid', key, 'Gebruik bestandsnaam:geldige_sectorgrootte zonder pad.', lineNumber);
    }
  });
  if (values.mount_read_only !== undefined && booleanValue('mount_read_only', values.mount_read_only) === false) push('critical', 'mount_read_only', 'Read-write mounts verhogen het risico op datacorruptie.', null);
  if (booleanValue('force_mount', values.force_mount) === true) push('critical', 'force_mount', 'Force-mount kan beschadigde bestandssystemen toch aankoppelen.', null);
  if (booleanValue('app_install_all', values.app_install_all) === true) push('critical', 'app_install_all', 'Nieuwe titels kunnen automatisch aan de systeemdatabase worden aangeboden.', null);
  if (Array.isArray(values.image_rw) && values.image_rw.length) push('critical', 'image_rw', `${values.image_rw.length} image(s) worden expliciet read-write gemount.`, null);
  if (String(values.exfat_backend || '').toLowerCase() === 'md' || String(values.ufs_backend || '').toLowerCase() === 'md') push('warning', 'backend', 'MD-backend geselecteerd; LVD is upstream de aanbevolen standaard.', null);
  if (Number(values.scan_interval_seconds) > 0 && Number(values.scan_interval_seconds) < 5) push('warning', 'scan_interval_seconds', 'Een scaninterval onder 5 seconden kan onnodige belasting veroorzaken.', null);
  if (Number(values.stability_wait_seconds) >= 0 && Number(values.stability_wait_seconds) < 5) push('warning', 'stability_wait_seconds', 'Een korte stabiliteitswachttijd kan half gekopieerde images detecteren.', null);
  const counts = { invalid: 0, critical: 0, warning: 0, unknown: 0 };
  findings.forEach(item => { counts[item.severity] += 1; });
  return { ok: counts.invalid === 0, requiresRiskConfirmation: counts.critical > 0, confirmationPhrase: counts.critical > 0 ? 'IK BEGRIJP SHADOWMOUNT RISICO' : null, counts, findings, parsedKeys: Object.keys(values).length, unknownKeysPreserved: true, sourceContract: 'ShadowMountPlus runtime config 2026-07-16' };
}

function shadowImageFormat(sourcePath) {
  const extension = path.posix.extname(String(sourcePath || '').toLowerCase());
  if (extension === '.ffpkg') return { id: 'ffpkg', label: 'UFS image', support: 'recommended' };
  if (extension === '.exfat') return { id: 'exfat', label: 'exFAT image', support: 'compatibility' };
  if (extension === '.ffpfs') return { id: 'ffpfs', label: 'PFS image', support: 'experimental' };
  if (extension === '.ffpfsc') return { id: 'ffpfsc', label: 'PFS-container', support: 'experimental' };
  if (!extension) return { id: 'folder', label: 'Gamemap', support: 'normal' };
  return { id: extension.slice(1, 20) || 'unknown', label: 'Onbekend formaat', support: 'unknown' };
}

function parseShadowMountStatus(text) {
  const entries = [];
  const unknownLines = [];
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n').slice(0, 2_048);
  for (const [index, original] of lines.entries()) {
    const line = original.trim();
    if (!line || line.startsWith('#')) continue;
    const fields = original.split('\t');
    const state = sanitizeShadowValue(fields[0], 32).toLowerCase();
    const titleId = sanitizeShadowValue(fields[1], 32).toUpperCase();
    const sourcePath = sanitizeShadowValue(fields[2]);
    const titleName = sanitizeShadowValue(fields.slice(3).join('\t'), 512);
    if (!['installed', 'deleted'].includes(state) || !/^(?:CUSA|PPSA)\d{5}$/.test(titleId) || !sourcePath.startsWith('/')) {
      if (unknownLines.length < 100) unknownLines.push({ line: index + 1, text: sanitizeShadowValue(original, 1_024) });
      continue;
    }
    entries.push({ state, titleId, sourcePath, titleName });
  }
  return { entries, unknownLines, truncated: lines.length >= 2_048 };
}

function parseShadowMountModel(manualText, statusText, games = []) {
  const status = parseShadowMountStatus(statusText);
  const gameMap = new Map((Array.isArray(games) ? games : []).map(game => [String(game?.game_id || '').toUpperCase(), game]));
  const statusByPath = new Map(status.entries.map(entry => [entry.sourcePath, entry]));
  const entries = [];
  const activePaths = new Set();
  const manualLines = String(manualText || '').replace(/\r\n/g, '\n').split('\n').slice(0, 2_000);
  for (const [index, original] of manualLines.entries()) {
    const sourcePath = sanitizeShadowValue(original);
    if (!sourcePath || sourcePath.startsWith('#')) continue;
    if (!sourcePath.startsWith('/') || sourcePath.includes('..')) {
      entries.push({ sourcePath, sourceName: path.posix.basename(sourcePath), titleId: '', titleName: '', state: 'invalid', inManual: true, libraryMatch: false, format: shadowImageFormat(sourcePath), warnings: [`Ongeldig pad op regel ${index + 1}.`] });
      continue;
    }
    activePaths.add(sourcePath);
    const recorded = statusByPath.get(sourcePath);
    const titleId = recorded?.titleId || (sourcePath.match(GAME_ID)?.[0] || '').toUpperCase();
    const game = gameMap.get(titleId);
    const format = shadowImageFormat(sourcePath);
    const warnings = [];
    if (!titleId) warnings.push('Geen CUSA/PPSA-code in pad of status gevonden.');
    if (format.support === 'experimental') warnings.push(`${format.label} is experimenteel in ShadowMountPlus.`);
    if (format.support === 'unknown') warnings.push('Bestandsformaat wordt niet als ondersteund herkend.');
    entries.push({
      sourcePath,
      sourceName: path.posix.basename(sourcePath),
      titleId,
      titleName: recorded?.titleName || game?.prospero_name || game?.title || '',
      state: recorded?.state || 'pending',
      inManual: true,
      libraryMatch: Boolean(game),
      format,
      warnings,
    });
  }
  for (const recorded of status.entries) {
    if (activePaths.has(recorded.sourcePath)) continue;
    const game = gameMap.get(recorded.titleId);
    const format = shadowImageFormat(recorded.sourcePath);
    entries.push({
      sourcePath: recorded.sourcePath,
      sourceName: path.posix.basename(recorded.sourcePath),
      titleId: recorded.titleId,
      titleName: recorded.titleName || game?.prospero_name || game?.title || '',
      state: recorded.state,
      inManual: false,
      libraryMatch: Boolean(game),
      format,
      warnings: recorded.state === 'deleted' ? [L('ShadowMountPlus marked this folder as removed; it is no longer in manual.lst.', 'Bron is door ShadowMountPlus als verwijderd geregistreerd en staat niet meer in manual.lst.')] : [L('This folder is not in the current manual.lst.', 'Statusrecord staat niet in de actuele manual.lst.')],
    });
  }
  return {
    schema: 1,
    entries,
    unknownStatusLines: status.unknownLines,
    truncated: status.truncated || manualLines.length >= 2_000,
    summary: {
      total: entries.length,
      active: entries.filter(entry => entry.inManual).length,
      installed: entries.filter(entry => entry.state === 'installed').length,
      pending: entries.filter(entry => entry.state === 'pending').length,
      deleted: entries.filter(entry => entry.state === 'deleted').length,
      invalid: entries.filter(entry => entry.state === 'invalid').length,
      experimental: entries.filter(entry => entry.format.support === 'experimental').length,
      libraryMatches: entries.filter(entry => entry.libraryMatch).length,
      unknownStatusLines: status.unknownLines.length,
    },
  };
}

function createOperationsService({
  db,
  ftp,
  settings,
  paths,
  logger,
  broadcast = () => {},
  taskRunners = {},
  onTaskEvent = async () => {},
  localRoots = () => [],
  capabilities = {},
  version = '2.0.0',
  shadowMountReadRequest,
  // True while a large transfer runs; a task with notDuringTransfer waits for it.
  isTransferActive = () => false,
  // False while the PS5 is known to be offline; a task with needsConsole is then recorded as skipped.
  isConsoleOnline = () => true,
  // True once a Save Vault snapshot succeeded, which proves Garlic Save Manager answers. Never starts it.
  saveHelperVerified = () => true,
}) {
  const snapshotsRoot = path.join(paths.backups, 'operations');
  const operationsCache = path.join(paths.cache, 'operations');
  fs.mkdirSync(snapshotsRoot, { recursive: true, mode: 0o750 });
  fs.mkdirSync(operationsCache, { recursive: true, mode: 0o750 });

  const shadowMountApi = createShadowMountReadOnlyClient({ request: shadowMountReadRequest });
  let schedulerTimer = null;
  let restoreInProgress = false;
  let cachedShadowMountModel = parseShadowMountModel('', '', []);
  const nextDue = new Map();
  const inFlight = new Map();

  const schedules = () => {
    const stored = settings.get('operations.automation', {});
    return TASK_DEFINITIONS.map(definition => {
      const item = stored?.[definition.id] || {};
      const intervalMinutes = Math.min(10_080, Math.max(5, Number(item.intervalMinutes) || definition.defaultIntervalMinutes));
      const enabled = item.enabled === undefined ? definition.defaultEnabled !== false : Boolean(item.enabled);
      // Optional time window (local time) and condition; without them a task runs on its interval.
      const windowStart = validTime(item.windowStart) ? item.windowStart : null;
      const windowEnd = validTime(item.windowEnd) ? item.windowEnd : null;
      return { ...definition, enabled, intervalMinutes, windowStart, windowEnd, notDuringTransfer: item.notDuringTransfer === true };
    });
  };

  const scheduleMap = () => Object.fromEntries(schedules().map(item => [item.id, {
    enabled: item.enabled,
    intervalMinutes: item.intervalMinutes,
    ...(item.windowStart && item.windowEnd ? { windowStart: item.windowStart, windowEnd: item.windowEnd } : {}),
    ...(item.notDuringTransfer ? { notDuringTransfer: true } : {}),
  }]));

  function configureTask({ taskId, enabled, intervalMinutes, windowStart, windowEnd, notDuringTransfer }) {
    const definition = TASK_DEFINITIONS.find(item => item.id === String(taskId || ''));
    if (!definition) throw new Error('Onbekende automatiseringstaak.');
    if ((enabled !== undefined && typeof enabled !== 'boolean')
      || (notDuringTransfer !== undefined && typeof notDuringTransfer !== 'boolean')) {
      throw new Error(L('Schedule switches must be true or false.', 'Schakelaars voor de planning moeten aan of uit zijn.'));
    }
    // CH-1914: automatic save snapshots only turn on after verified helper evidence.
    if (definition.id === 'save-vault' && enabled === true && !saveHelperVerified()) {
      throw Object.assign(new Error(L('Take one Save Vault snapshot by hand first, so Chimera knows Garlic Save Manager answers on your PS5.', 'Maak eerst één Save Vault-snapshot met de hand, zodat Chimera weet dat Garlic Save Manager op je PS5 antwoordt.')), { code: 'SAVE_HELPER_UNVERIFIED' });
    }
    const current = scheduleMap();
    const merged = current[definition.id];
    if (enabled !== undefined) merged.enabled = enabled;
    if (intervalMinutes !== undefined) {
      const interval = Number(intervalMinutes);
      if (!['number', 'string'].includes(typeof intervalMinutes) || !String(intervalMinutes).trim() || !Number.isFinite(interval)) {
        throw new Error(L('Enter a valid schedule interval in minutes.', 'Geef een geldig planningsinterval in minuten op.'));
      }
      merged.intervalMinutes = Math.min(10_080, Math.max(5, interval));
    }
    if (windowStart !== undefined || windowEnd !== undefined) {
      const start = windowStart === undefined ? merged.windowStart : windowStart;
      const end = windowEnd === undefined ? merged.windowEnd : windowEnd;
      if ((start == null || start === '') && (end == null || end === '')) {
        delete merged.windowStart;
        delete merged.windowEnd;
      } else if (typeof start === 'string' && typeof end === 'string' && validTime(start) && validTime(end)) {
        Object.assign(merged, { windowStart: start, windowEnd: end });
      } else {
        throw new Error(L('Use a time window like 02:00 to 06:00.', 'Gebruik een tijdvenster zoals 02:00 tot 06:00.'));
      }
    }
    if (notDuringTransfer === true) merged.notDuringTransfer = true;
    else if (notDuringTransfer === false) delete merged.notDuringTransfer;
    if ([enabled, intervalMinutes, windowStart, windowEnd, notDuringTransfer].every(value => value === undefined)) return status();
    settings.set('operations.automation', current);
    nextDue.set(definition.id, Date.now() + merged.intervalMinutes * 60_000);
    return status();
  }

  async function runTask(taskId, trigger = 'manual') {
    const definition = TASK_DEFINITIONS.find(item => item.id === String(taskId || ''));
    if (!definition) throw new Error('Onbekende automatiseringstaak.');
    if (restoreInProgress) throw new Error(L('A database restore is in progress; wait until it has completed.', 'Databaseherstel is bezig; wacht tot dit voltooid is.'));
    if (inFlight.has(definition.id)) return inFlight.get(definition.id);

    const promise = (async () => {
      const runId = db.startAutomationRun({ task_id: definition.id, trigger: String(trigger || 'manual').slice(0, 32) });
      broadcast('operations:task-update', { taskId: definition.id, status: 'running', runId });
      try {
        let result;
        if (definition.id === 'recovery-snapshot') result = await createSnapshot({ label: L('Automatic restore point', 'Automatisch herstelpunt'), includeRemote: true, enforceRetention: true, kind: 'automatic' });
        else if (definition.id === 'storage-audit') result = await auditStorage();
        else {
          const runner = taskRunners[definition.id];
          if (typeof runner !== 'function') throw new Error(L(`Task ${definition.id} has no executor.`, `Taak ${definition.id} heeft geen uitvoerder.`));
          result = await runner();
        }
        db.finishAutomationRun(runId, { status: 'completed', summary: summarize(result) });
        broadcast('operations:task-update', { taskId: definition.id, status: 'completed', runId, result });
        await Promise.resolve(onTaskEvent({ taskId: definition.id, status: 'completed', result }))
          .catch(error => logger.warn('[Operations] Task event notification failed', { taskId: definition.id, error: error.message }));
        return result;
      } catch (error) {
        db.finishAutomationRun(runId, { status: 'failed', error: String(error.message || error).slice(0, 4_000) });
        broadcast('operations:task-update', { taskId: definition.id, status: 'failed', runId, error: error.message });
        await Promise.resolve(onTaskEvent({ taskId: definition.id, status: 'failed', error: error.message }))
          .catch(notificationError => logger.warn('[Operations] Task failure notification failed', { taskId: definition.id, error: notificationError.message }));
        throw error;
      } finally {
        const configured = schedules().find(item => item.id === definition.id);
        nextDue.set(definition.id, Date.now() + configured.intervalMinutes * 60_000);
      }
    })().finally(() => inFlight.delete(definition.id));
    inFlight.set(definition.id, promise);
    return promise;
  }

  function tick() {
    if (restoreInProgress) return;
    const now = Date.now();
    for (const task of schedules()) {
      if (!task.enabled || inFlight.has(task.id)) continue;
      if (!nextDue.has(task.id)) nextDue.set(task.id, now + task.initialDelayMs);
      if (Number(nextDue.get(task.id)) <= now) {
        // Outside its window or during a transfer the task stays due and runs at the first chance.
        if (!withinTimeWindow(task.windowStart, task.windowEnd, new Date(now))) continue;
        if (task.notDuringTransfer && isTransferActive()) continue;
        // CH-1914: a console task due while the PS5 is offline is recorded as skipped, not failed, and waits
        // one interval instead of retrying every tick.
        if (task.needsConsole && !isConsoleOnline()) {
          const runId = db.startAutomationRun({ task_id: task.id, trigger: 'scheduled' });
          db.finishAutomationRun(runId, { status: 'skipped', summary: L('Skipped: the PS5 was offline.', 'Overgeslagen: de PS5 was offline.') });
          broadcast('operations:task-update', { taskId: task.id, status: 'skipped', runId });
          nextDue.set(task.id, now + task.intervalMinutes * 60_000);
          continue;
        }
        runTask(task.id, 'scheduled').catch(error => logger.warn('[Operations] Geplande taak mislukt', { taskId: task.id, error: error.message }));
      }
    }
  }

  function start() {
    if (schedulerTimer) return;
    const now = Date.now();
    if (typeof db.interruptRunningAutomationRuns === 'function') db.interruptRunningAutomationRuns(now);
    // A restart or deploy continues the schedule from the last completed run instead of running every
    // task again a few minutes after start.
    const runs = typeof db.listAutomationRuns === 'function' ? db.listAutomationRuns(500) : [];
    for (const task of schedules()) {
      const last = runs.find(run => run.task_id === task.id && run.status === 'completed');
      const lastAt = Number(last?.started_at) || 0;
      nextDue.set(task.id, lastAt ? Math.max(now + task.initialDelayMs, lastAt + task.intervalMinutes * 60_000) : now + task.initialDelayMs);
    }
    schedulerTimer = setInterval(tick, 5_000);
    schedulerTimer.unref?.();
    logger.info('[Operations] Taakplanner gestart', { tasks: schedules().length });
  }

  function stop() {
    if (schedulerTimer) clearInterval(schedulerTimer);
    schedulerTimer = null;
    nextDue.clear();
  }

  function status() {
    const recent = db.listAutomationRuns(100);
    return {
      running: Boolean(schedulerTimer),
      tasks: schedules().map(task => ({
        ...task,
        running: inFlight.has(task.id),
        nextRunAt: task.enabled ? (nextDue.get(task.id) || null) : null,
        latestRun: recent.find(run => run.task_id === task.id) || null,
      })),
      recentRuns: recent,
    };
  }

  function snapshotPath(id) {
    if (!SNAPSHOT_ID.test(String(id || ''))) throw new Error(L('Invalid restore point ID.', 'Ongeldig herstelpunt-ID.'));
    return path.join(snapshotsRoot, id);
  }

  async function readRemoteFile(definition) {
    const parent = path.posix.dirname(definition.remotePath);
    const name = path.posix.basename(definition.remotePath);
    const item = (await ftp.listDir(parent)).find(entry => entry.name === name && !entry.isDir);
    if (!item) throw new Error(L('File does not exist on the PS5.', 'Bestand bestaat niet op de PS5.'));
    if (Number(item.size || 0) > definition.maxBytes) throw new Error(L('Remote file is larger than the safety limit.', 'Remote bestand is groter dan de veiligheidslimiet.'));
    const temporary = path.join(paths.tmp, `operations-${crypto.randomUUID()}.tmp`);
    try {
      await ftp.downloadFile(definition.remotePath, temporary);
      const buffer = fs.readFileSync(temporary);
      if (buffer.length > definition.maxBytes) throw new Error(L('Remote file is larger than the safety limit.', 'Remote bestand is groter dan de veiligheidslimiet.'));
      return buffer;
    } finally {
      try { fs.unlinkSync(temporary); } catch (_) {}
    }
  }

  async function writeRemoteFile(definition, buffer) {
    const content = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    if (content.length > definition.maxBytes) throw new Error(L('Remote file is larger than the safety limit.', 'Remote bestand is groter dan de veiligheidslimiet.'));
    const temporary = path.join(paths.tmp, `operations-${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, content, { mode: 0o600 });
      await ftp.uploadFile(temporary, definition.remotePath);
    } finally {
      try { fs.unlinkSync(temporary); } catch (_) {}
    }
  }

  function snapshotManifests() {
    return fs.readdirSync(snapshotsRoot, { withFileTypes: true })
      .filter(item => item.isDirectory() && SNAPSHOT_ID.test(item.name))
      .map(item => {
        try {
          const manifest = JSON.parse(fs.readFileSync(path.join(snapshotsRoot, item.name, 'manifest.json'), 'utf8'));
          if (!manifest || manifest.id !== item.name) return null;
          const hashed = Number(manifest.schema) >= 2
            && (manifest.files || []).every(file => SHA256.test(String(file.sha256 || '')))
            && (manifest.remote || []).filter(file => file.included).every(file => SHA256.test(String(file.sha256 || '')));
          return { ...manifest, integrity: hashed ? 'sha256' : 'legacy-structural' };
        } catch (_) { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  }

  // Only automatic restore points rotate by the retention setting. Points made by hand or before a change
  // stay until there are more than the overall cap, so a series of deploys never removes them.
  const MAX_KEPT_POINTS = 90;
  const automaticPoint = manifest => manifest.kind ? manifest.kind === 'automatic' : /^(Automatic restore point|Automatisch herstelpunt)$/.test(String(manifest.label || ''));
  function enforceSnapshotRetention() {
    const retention = Math.min(90, Math.max(2, Number(settings.get('operations.recovery.retention', 14)) || 14));
    const manifests = snapshotManifests();
    const stale = [...manifests.filter(automaticPoint).slice(retention), ...manifests.filter(manifest => !automaticPoint(manifest)).slice(MAX_KEPT_POINTS)];
    for (const manifest of stale) fs.rmSync(snapshotPath(manifest.id), { recursive: true, force: true });
  }

  async function createSnapshot({ label = 'Handmatig herstelpunt', includeRemote = true, enforceRetention: shouldRetain = true, kind = 'manual' } = {}) {
    const date = new Date();
    const id = `${date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}-${crypto.randomBytes(4).toString('hex')}`;
    const target = snapshotPath(id);
    const staging = `${target}.tmp-${process.pid}`;
    fs.mkdirSync(staging, { recursive: true, mode: 0o750 });
    const manifest = {
      schema: 2,
      id,
      label: String(label || 'Herstelpunt').trim().slice(0, 120),
      kind: kind === 'automatic' ? 'automatic' : 'manual',
      createdAt: date.getTime(),
      createdAtIso: date.toISOString(),
      chimeraVersion: version,
      files: [],
      remote: [],
    };
    try {
      const database = db.exportDatabaseBuffer();
      fs.writeFileSync(path.join(staging, 'chimera.db'), database, { mode: 0o640 });
      manifest.files.push({ name: 'chimera.db', bytes: database.length, sha256: sha256Buffer(database) });
      const settingsBuffer = Buffer.from(JSON.stringify(settings.snapshot(), null, 2) + '\n', 'utf8');
      fs.writeFileSync(path.join(staging, 'settings.json'), settingsBuffer, { mode: 0o640 });
      manifest.files.push({ name: 'settings.json', bytes: settingsBuffer.length, sha256: sha256Buffer(settingsBuffer) });

      if (includeRemote) {
        const remoteDir = path.join(staging, 'remote');
        fs.mkdirSync(remoteDir, { recursive: true, mode: 0o750 });
        for (const definition of REMOTE_CONFIGS) {
          try {
            const buffer = await readRemoteFile(definition);
            fs.writeFileSync(path.join(remoteDir, `${definition.id}.bin`), buffer, { mode: 0o640 });
            manifest.remote.push({ id: definition.id, remotePath: definition.remotePath, bytes: buffer.length, sha256: sha256Buffer(buffer), included: true });
          } catch (error) {
            manifest.remote.push({ id: definition.id, remotePath: definition.remotePath, included: false, error: error.message });
          }
        }
      }
      fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o640 });
      fs.renameSync(staging, target);
      if (shouldRetain) enforceSnapshotRetention();
      return manifest;
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }

  function verifySnapshot(id, { requireHashes = false } = {}) {
    const source = snapshotPath(id);
    if (!fs.existsSync(source)) throw new Error(L('Restore point does not exist.', 'Herstelpunt bestaat niet.'));
    let manifest;
    try { manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8')); }
    catch (_) { throw new Error(L('Restore point manifest is invalid.', 'Herstelpuntmanifest is ongeldig.')); }
    if (!manifest || manifest.id !== id || ![1, 2].includes(Number(manifest.schema))) throw new Error(L('Restore point manifest has an invalid schema or ID.', 'Herstelpuntmanifest heeft een ongeldig schema of ID.'));
    if (!Array.isArray(manifest.files) || !Array.isArray(manifest.remote)) throw new Error(L('Restore point manifest is missing file lists.', 'Herstelpuntmanifest mist bestandslijsten.'));
    const topLevel = fs.readdirSync(source, { withFileTypes: true });
    if (topLevel.some(item => !['manifest.json', 'chimera.db', 'settings.json', 'remote'].includes(item.name) || (item.name === 'remote' ? !item.isDirectory() : !item.isFile()))) throw new Error(L('Restore point contains an unexpected file or file type.', 'Herstelpunt bevat een onverwacht bestand of bestandstype.'));
    const expectedLocal = new Set(['chimera.db', 'settings.json']);
    const localNames = manifest.files.map(file => String(file.name || ''));
    if (localNames.length !== expectedLocal.size || new Set(localNames).size !== localNames.length || localNames.some(name => !expectedLocal.has(name))) throw new Error(L('Restore point contains an unexpected local file list.', 'Herstelpunt bevat een onverwachte lokale bestandslijst.'));
    const checked = [];
    let hashed = 0;
    for (const entry of manifest.files) {
      const file = path.join(source, entry.name);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(L(`Restore point is missing ${entry.name}.`, `Herstelpunt mist ${entry.name}.`));
      const buffer = fs.readFileSync(file);
      if (Number(entry.bytes) !== buffer.length) throw new Error(L(`File size of ${entry.name} does not match.`, `Bestandsgrootte van ${entry.name} klopt niet.`));
      if (entry.name === 'chimera.db' && !validSqliteBuffer(buffer)) throw new Error(L('Restore database has no valid SQLite header.', 'Hersteldatabase heeft geen geldige SQLite-header.'));
      if (entry.name === 'settings.json') {
        let parsed;
        try { parsed = JSON.parse(buffer.toString('utf8')); } catch (_) { throw new Error(L('Restore settings contain invalid JSON.', 'Herstelinstellingen bevatten ongeldige JSON.')); }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(L('Restore settings must be a JSON object.', 'Herstelinstellingen moeten een JSON-object zijn.'));
      }
      if (entry.sha256 != null) {
        if (!SHA256.test(String(entry.sha256)) || sha256Buffer(buffer) !== entry.sha256) throw new Error(L(`SHA-256 of ${entry.name} does not match.`, `SHA-256 van ${entry.name} klopt niet.`));
        hashed += 1;
      } else if (requireHashes) throw new Error(L(`SHA-256 is missing for ${entry.name}.`, `SHA-256 ontbreekt voor ${entry.name}.`));
      checked.push({ name: entry.name, bytes: buffer.length, hashed: Boolean(entry.sha256) });
    }
    const remoteDefinitions = new Map(REMOTE_CONFIGS.map(definition => [definition.id, definition]));
    if (new Set(manifest.remote.map(entry => entry.id)).size !== manifest.remote.length) throw new Error(L('Restore point contains duplicate remote manifest entries.', 'Herstelpunt bevat dubbele remote manifestentries.'));
    for (const entry of manifest.remote) {
      const definition = remoteDefinitions.get(String(entry.id || ''));
      if (!definition || entry.remotePath !== definition.remotePath || typeof entry.included !== 'boolean') throw new Error(L('Restore point contains an unknown remote manifest entry.', 'Herstelpunt bevat een onbekende remote manifestentry.'));
    }
    const includedRemote = manifest.remote.filter(entry => entry.included === true);
    const remoteDirectory = path.join(source, 'remote');
    const actualRemote = fs.existsSync(remoteDirectory)
      ? fs.readdirSync(remoteDirectory, { withFileTypes: true }).map(item => ({ name: item.name, isFile: item.isFile() }))
      : [];
    const expectedRemoteNames = new Set(includedRemote.map(entry => `${entry.id}.bin`));
    if (actualRemote.some(item => !item.isFile || !expectedRemoteNames.has(item.name)) || actualRemote.length !== expectedRemoteNames.size) throw new Error(L('Restore point contains an unexpected remote file list.', 'Herstelpunt bevat een onverwachte remote bestandslijst.'));
    for (const entry of includedRemote) {
      const definition = remoteDefinitions.get(String(entry.id || ''));
      if (!definition || entry.remotePath !== definition.remotePath) throw new Error(L('Restore point contains an unknown remote configuration file.', 'Herstelpunt bevat een onbekend remote configuratiebestand.'));
      const file = path.join(source, 'remote', `${definition.id}.bin`);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(L(`Restore point is missing remote file ${definition.id}.`, `Herstelpunt mist remote bestand ${definition.id}.`));
      const buffer = fs.readFileSync(file);
      if (buffer.length > definition.maxBytes || Number(entry.bytes) !== buffer.length) throw new Error(L(`Remote file ${definition.id} exceeds the limit or its size does not match.`, `Remote bestand ${definition.id} overschrijdt de limiet of grootte klopt niet.`));
      if (entry.sha256 != null) {
        if (!SHA256.test(String(entry.sha256)) || sha256Buffer(buffer) !== entry.sha256) throw new Error(L(`SHA-256 of ${definition.id} does not match.`, `SHA-256 van ${definition.id} klopt niet.`));
        hashed += 1;
      } else if (requireHashes) throw new Error(L(`SHA-256 is missing for ${definition.id}.`, `SHA-256 ontbreekt voor ${definition.id}.`));
      checked.push({ name: `remote/${definition.id}.bin`, bytes: buffer.length, hashed: Boolean(entry.sha256) });
    }
    const expectedHashed = manifest.files.length + includedRemote.length;
    return { ok: true, id, schema: Number(manifest.schema), integrity: hashed === expectedHashed ? 'sha256' : 'legacy-structural', files: checked, bytes: checked.reduce((sum, item) => sum + item.bytes, 0), restoreExecuted: false };
  }

  async function importSnapshot(archive) {
    const buffer = Buffer.isBuffer(archive) ? archive : Buffer.from(archive || []);
    if (!buffer.length || buffer.length > RECOVERY_ARCHIVE_MAX_BYTES) throw new Error(L('Recovery archive is missing or larger than 256 MB.', 'Recovery-archief ontbreekt of is groter dan 256 MB.'));
    let zip;
    try { zip = await JSZip.loadAsync(buffer, { checkCRC32: true, createFolders: false }); }
    catch (_) { throw new Error(L('Recovery archive is not a valid ZIP or fails the CRC check.', 'Recovery-archief is geen geldige ZIP of faalt de CRC-controle.')); }
    const entries = Object.values(zip.files);
    if (!entries.length || entries.length > 16) throw new Error(L('Recovery archive contains an invalid number of entries.', 'Recovery-archief bevat een ongeldig aantal entries.'));
    const remoteIds = new Set(REMOTE_CONFIGS.map(item => item.id));
    const allowed = name => ['manifest.json', 'chimera.db', 'settings.json'].includes(name)
      || (name.startsWith('remote/') && name.endsWith('.bin') && remoteIds.has(name.slice(7, -4)));
    const extracted = new Map();
    let totalBytes = 0;
    for (const entry of entries) {
      const original = String(entry.unsafeOriginalName || entry.name || '');
      const normalized = String(entry.name || '');
      if (original.includes('\\') || original.startsWith('/') || original.split('/').includes('..') || normalized !== original || (!entry.dir && !allowed(normalized))) throw new Error(L('Recovery archive contains an unknown or unsafe path.', 'Recovery-archief bevat een onbekend of onveilig pad.'));
      if (entry.dir) {
        if (normalized !== 'remote/') throw new Error(L('Recovery archive contains an unknown folder.', 'Recovery-archief bevat een onbekende map.'));
        continue;
      }
      // Counted while inflating, so a small archive cannot expand past the limit in memory.
      const content = await readZipEntryBounded(entry, RECOVERY_UNPACKED_MAX_BYTES - totalBytes)
        .catch(error => { throw error.code === 'ZIP_ENTRY_TOO_LARGE' ? new Error(L('The unpacked recovery archive exceeds 192 MB.', 'Uitgepakt recovery-archief overschrijdt 192 MB.')) : error; });
      totalBytes += content.length;
      if (totalBytes > RECOVERY_UNPACKED_MAX_BYTES) throw new Error('Uitgepakt recovery-archief overschrijdt 192 MB.');
      extracted.set(normalized, content);
    }
    for (const required of ['manifest.json', 'chimera.db', 'settings.json']) if (!extracted.has(required)) throw new Error(`Recovery-archief mist ${required}.`);
    let manifest;
    try { manifest = JSON.parse(extracted.get('manifest.json').toString('utf8')); }
    catch (_) { throw new Error(L('Recovery manifest contains invalid JSON.', 'Recovery-manifest bevat ongeldige JSON.')); }
    if (Number(manifest.schema) !== 2 || !SNAPSHOT_ID.test(String(manifest.id || ''))) throw new Error(L('Only Chimera Recovery schema 2 with a valid source ID can be imported.', 'Alleen Chimera Recovery schema 2 met een geldig bron-ID kan worden geïmporteerd.'));
    const date = new Date();
    const id = `${date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}-${crypto.randomBytes(4).toString('hex')}`;
    const target = snapshotPath(id);
    const staging = `${target}.tmp-${process.pid}`;
    fs.mkdirSync(path.join(staging, 'remote'), { recursive: true, mode: 0o750 });
    try {
      for (const [name, content] of extracted) {
        if (name === 'manifest.json') continue;
        const destination = path.join(staging, ...name.split('/'));
        fs.writeFileSync(destination, content, { mode: 0o640 });
      }
      const importedManifest = { ...manifest, id, label: String(manifest.label || 'Geïmporteerd herstelpunt').slice(0, 120), importedFromId: manifest.id, importedAt: date.getTime(), importedAtIso: date.toISOString() };
      fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(importedManifest, null, 2) + '\n', { mode: 0o640 });
      fs.renameSync(staging, target);
      const verification = verifySnapshot(id, { requireHashes: true });
      enforceSnapshotRetention();
      return { ok: true, id, importedFromId: manifest.id, label: importedManifest.label, verification, restoreExecuted: false };
    } catch (error) {
      fs.rmSync(staging, { recursive: true, force: true });
      fs.rmSync(target, { recursive: true, force: true });
      throw error;
    }
  }

  // What a restore point would change, without changing anything: per console config whether the
  // stored copy differs from what is on the PS5 now (lines added/removed), plus its database and
  // settings sizes. Reading the console is read-only.
  async function previewRestore({ id } = {}) {
    const source = snapshotPath(id);
    if (!fs.existsSync(source)) throw new Error(L('Restore point does not exist.', 'Herstelpunt bestaat niet.'));
    const lines = text => String(text || '').replace(/\r\n/g, '\n').split('\n');
    const remote = [];
    for (const definition of REMOTE_CONFIGS) {
      const file = path.join(source, 'remote', `${definition.id}.bin`);
      if (!fs.existsSync(file)) continue;
      const stored = fs.readFileSync(file).toString('utf8');
      let current = null;
      try { const buffer = await readRemoteFile(definition); current = buffer ? buffer.toString('utf8') : ''; } catch (error) { remote.push({ id: definition.id, label: definition.label, readable: false, error: error.message }); continue; }
      const before = new Set(lines(current)); const after = new Set(lines(stored));
      remote.push({ id: definition.id, label: definition.label, readable: true, same: stored === current,
        linesAdded: [...after].filter(line => line && !before.has(line)).length, linesRemoved: [...before].filter(line => line && !after.has(line)).length });
    }
    const size = name => { try { return fs.statSync(path.join(source, name)).size; } catch (_) { return null; } };
    return { id, parts: { database: { bytes: size('chimera.db') }, settings: { bytes: size('settings.json') } }, remote };
  }

  // parts: which of 'database' and 'settings' to restore (default both, as before); remoteIds: which
  // console configs (default all when restoreRemote is on). A safety restore point is made first.
  async function restoreSnapshot({ id, restoreRemote = true, parts = ['database', 'settings'], remoteIds = null } = {}) {
    if (restoreInProgress) throw new Error(L('A database restore is already running.', 'Er loopt al een databaseherstel.'));
    if (inFlight.size) throw new Error(L('Wait until the active maintenance task has completed before restoring.', 'Wacht tot de actieve onderhoudstaak voltooid is voordat je herstelt.'));
    restoreInProgress = true;
    try {
    const source = snapshotPath(id);
    if (!fs.existsSync(source)) throw new Error(L('Restore point does not exist.', 'Herstelpunt bestaat niet.'));
    const verification = verifySnapshot(id);
    if (!verification.ok) throw new Error(L('Restore point verification failed.', 'Herstelpuntverificatie is mislukt.'));
    await createSnapshot({ label: `Voor herstel van ${id}`, includeRemote: restoreRemote, enforceRetention: false });
    const databaseFile = path.join(source, 'chimera.db');
    const settingsFile = path.join(source, 'settings.json');
    if (!fs.existsSync(databaseFile) || !fs.existsSync(settingsFile)) throw new Error(L('Restore point is incomplete.', 'Herstelpunt is onvolledig.'));
    // Restore exactly the bytes that match the manifest, read once, not a second read after verification.
    const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
    const verifiedBytes = file => {
      const buffer = fs.readFileSync(file);
      const entry = manifest.files.find(item => item.name === path.basename(file));
      if (!entry || Number(entry.bytes) !== buffer.length || (entry.sha256 != null && sha256Buffer(buffer) !== entry.sha256))
        throw new Error(`${path.basename(file)} changed after verification; nothing was restored.`);
      return buffer;
    };
    const wanted = new Set(Array.isArray(parts) ? parts : []);
    // Both are verified before anything is written, so a damaged point restores nothing.
    const databaseBytes = verifiedBytes(databaseFile);
    const settingsBytes = verifiedBytes(settingsFile);
    const restoredDatabase = wanted.has('database') ? db.restoreDatabaseBuffer(databaseBytes) : null;
    if (wanted.has('settings')) settings.replace(JSON.parse(settingsBytes.toString('utf8')));
    for (const task of schedules()) nextDue.set(task.id, Date.now() + task.intervalMinutes * 60_000);
    const remote = [];
    if (restoreRemote) {
      for (const definition of REMOTE_CONFIGS) {
        if (Array.isArray(remoteIds) && !remoteIds.includes(definition.id)) continue;
        const file = path.join(source, 'remote', `${definition.id}.bin`);
        if (!fs.existsSync(file)) continue;
        try {
          await writeRemoteFile(definition, fs.readFileSync(file));
          remote.push({ id: definition.id, restored: true });
        } catch (error) { remote.push({ id: definition.id, restored: false, error: error.message }); }
      }
    }
    return { ok: true, id, parts: [...wanted], database: restoredDatabase, remote };
    } finally {
      restoreInProgress = false;
    }
  }

  async function exportSnapshot(id) {
    const source = snapshotPath(id);
    if (!fs.existsSync(source)) throw new Error(L('Restore point does not exist.', 'Herstelpunt bestaat niet.'));
    verifySnapshot(id);
    const zip = new JSZip();
    const addDirectory = (directory, prefix = '') => {
      for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, item.name);
        const relative = path.posix.join(prefix, item.name);
        if (item.isDirectory()) addDirectory(absolute, relative);
        else if (item.isFile()) zip.file(relative, fs.readFileSync(absolute));
      }
    };
    addDirectory(source);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }

  function deleteSnapshot(id) {
    const target = snapshotPath(id);
    if (!fs.existsSync(target)) return false;
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  }

  function safeRoots() {
    return [...new Set((localRoots() || []).map(root => path.resolve(String(root))).filter(root => fs.existsSync(root)))];
  }

  function auditStorage() {
    const roots = safeRoots();
    const games = db.listGames();
    const backups = db.listBackups();
    const knownIds = new Set(games.map(game => String(game.game_id || '').toUpperCase()));
    const report = {
      generatedAt: Date.now(),
      generatedAtIso: new Date().toISOString(),
      roots: [], missingBackups: [], supersededBackups: [], duplicateBackups: [], partialFiles: [], orphanGameFolders: [],
      summary: {},
    };
    for (const root of roots) {
      const item = { path: root, totalBytes: null, freeBytes: null, availableBytes: null };
      try {
        const stats = fs.statfsSync(root);
        item.totalBytes = Number(stats.blocks) * Number(stats.bsize);
        item.freeBytes = Number(stats.bfree) * Number(stats.bsize);
        item.availableBytes = Number(stats.bavail) * Number(stats.bsize);
        item.total = formatBytes(item.totalBytes);
        item.available = formatBytes(item.availableBytes);
      } catch (error) { item.error = error.message; }
      report.roots.push(item);
      try {
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          const absolute = path.join(root, entry.name);
          if (entry.isFile() && PARTIAL_FILE.test(entry.name)) report.partialFiles.push(absolute);
          if (entry.isDirectory()) {
            const match = entry.name.match(GAME_ID);
            if (match && !knownIds.has(match[0].toUpperCase())) report.orphanGameFolders.push({ path: absolute, gameId: match[0].toUpperCase() });
          }
        }
      } catch (error) { item.scanError = error.message; }
    }
    // An old backup row whose path is gone is not a missing backup when the game is present in the library:
    // the library copy is the backup. It is listed apart so the row can be tidied, and nothing is removed.
    const inLibrary = new Set((typeof db.titlesWithLibraryCopy === 'function' ? db.titlesWithLibraryCopy() : []).map(id => String(id).toUpperCase()));
    const gone = backups.filter(item => item.backup_path && !fs.existsSync(item.backup_path)).map(item => ({ id: item.id, gameId: item.game_id, path: item.backup_path }));
    report.missingBackups = gone.filter(item => !inLibrary.has(String(item.gameId || '').toUpperCase()));
    report.supersededBackups = gone.filter(item => inLibrary.has(String(item.gameId || '').toUpperCase()));
    const byGame = new Map();
    for (const backup of backups) {
      if (!backup.game_id) continue;
      if (!byGame.has(backup.game_id)) byGame.set(backup.game_id, []);
      byGame.get(backup.game_id).push(backup);
    }
    report.duplicateBackups = [...byGame.entries()]
      .filter(([, entries]) => entries.length > 1)
      .map(([gameId, entries]) => ({ gameId, count: entries.length, paths: entries.map(entry => entry.backup_path) }));
    report.summary = {
      roots: report.roots.length,
      games: games.length,
      backups: backups.length,
      missingBackups: report.missingBackups.length,
      supersededBackups: report.supersededBackups.length,
      duplicateGames: report.duplicateBackups.length,
      partialFiles: report.partialFiles.length,
      orphanGameFolders: report.orphanGameFolders.length,
    };
    fs.writeFileSync(path.join(operationsCache, 'storage-audit.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o640 });
    return report;
  }

  function latestStorageAudit() {
    const file = path.join(operationsCache, 'storage-audit.json');
    if (!fs.existsSync(file)) return null;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
  }

  function getProfile() {
    const stored = settings.get('operations.compatibility', {});
    return {
      firmware: String(stored.firmware || ''),
      hen: String(stored.hen || 'etaHEN'),
      henVersion: String(stored.henVersion || ''),
      kstuffVersion: String(stored.kstuffVersion || ''),
      loader: String(stored.loader || ''),
      notes: String(stored.notes || ''),
    };
  }

  function setProfile(input = {}) {
    const profile = {
      firmware: asText(input.firmware, 32, 'Firmware').trim(),
      hen: asText(input.hen, 64, 'HEN').trim(),
      henVersion: asText(input.henVersion, 32, 'HEN-versie').trim(),
      kstuffVersion: asText(input.kstuffVersion, 32, 'kstuff-versie').trim(),
      loader: asText(input.loader, 64, 'Loader').trim(),
      notes: asText(input.notes, 2_000, 'Notities').trim(),
    };
    if (profile.firmware && !parseVersion(profile.firmware)) throw new Error(L('Firmware version is invalid.', 'Firmwareversie is ongeldig.'));
    settings.set('operations.compatibility', profile);
    return compatibilityReport();
  }

  function compatibilityReport() {
    const profile = getProfile();
    const checks = [];
    const firmware = parseVersion(profile.firmware);
    if (!firmware) checks.push({ id: 'firmware', label: L('etaHEN firmware range', 'etaHEN-firmwarebereik'), status: 'unknown', detail: L('Enter your PS5 firmware to check it.', 'Vul de PS5-firmware in voor een controle.') });
    else {
      const minimum = compareVersions(profile.firmware, '1.00');
      const maximum = compareVersions(profile.firmware, '10.01');
      checks.push({
        id: 'firmware', label: L('etaHEN firmware range', 'etaHEN-firmwarebereik'),
        status: minimum >= 0 && maximum <= 0 ? 'compatible' : 'warning',
        detail: minimum >= 0 && maximum <= 0 ? L('Within the official etaHEN range 1.00–10.01.', 'Valt binnen het officieel vermelde etaHEN-bereik 1.00–10.01.') : L('Outside the official etaHEN range 1.00–10.01.', 'Valt buiten het officieel vermelde etaHEN-bereik 1.00–10.01.'),
      });
    }
    const kstuff = compareVersions(profile.kstuffVersion, '1.07');
    checks.push({
      id: 'shadowmount-kstuff', label: 'ShadowMountPlus / kstuff-lite',
      status: kstuff == null ? 'unknown' : kstuff >= 0 ? 'compatible' : 'warning',
      detail: kstuff == null ? L('Enter your kstuff-lite version.', 'Vul de kstuff-lite-versie in.') : kstuff >= 0 ? L('Meets the required kstuff-lite 1.07 or newer.', 'Voldoet aan de vereiste kstuff-lite 1.07 of nieuwer.') : L('ShadowMountPlus needs kstuff-lite 1.07 or newer.', 'ShadowMountPlus vermeldt kstuff-lite 1.07 of nieuwer als vereiste.'),
    });
    // Plaintext fPKGs need more than mounts: the same bar as the fPKG dialog's console check.
    const fpkgKstuff = compareVersions(profile.kstuffVersion, '1.11');
    const fpkgFirmware = firmware ? compareVersions(profile.firmware, '11.60') : null;
    const fpkgKnown = fpkgKstuff != null && fpkgFirmware != null;
    const fpkgVersionSupported = fpkgKnown && fpkgKstuff >= 0 && fpkgFirmware <= 0;
    checks.push({
      id: 'fpkg-kstuff', evidence: 'declared-profile', runtimeVerified: false, label: L('Plaintext fPKG / kstuff-lite', 'Plaintext-fPKG / kstuff-lite'),
      status: !fpkgKnown ? 'unknown' : fpkgVersionSupported ? 'compatible' : 'warning',
      detail: !fpkgKnown ? L('Enter firmware and kstuff-lite version.', 'Vul firmware en kstuff-lite-versie in.') : fpkgVersionSupported ? L('Version requirements match; PPR, ShadowMountPlus and the active runtime still need console verification.', "Versievereisten kloppen; PPR, ShadowMountPlus en de actieve runtime moeten nog op de console worden gecontroleerd.") : L('Plaintext fPKGs need kstuff-lite 1.11 or newer on firmware 11.60 or lower.', "Plaintext-fPKG's vragen kstuff-lite 1.11 of nieuwer op firmware 11.60 of lager."),
    });
    checks.push({ id: 'payloads', label: L('Other payloads', 'Overige payloads'), status: 'unknown', detail: L('Unknown unless the project itself says so.', 'Payloadcompatibiliteit blijft onbekend tenzij de bron dit expliciet vermeldt.') });
    return { profile, checks, sourcesVerifiedAt: '2026-07-15' };
  }

  // The library view asks often (every search and filter). It may reuse a recent answer instead of
  // reading three files from the PS5 each time; concurrent callers share one read.
  let shadowMountLast = null; let shadowMountInFlight = null;
  async function shadowMountStatusCached(maxAgeMs = 0) {
    const age = Math.max(0, Math.min(300_000, Number(maxAgeMs) || 0));
    if (age && shadowMountLast && Date.now() - shadowMountLast.at <= age) return shadowMountLast.value;
    if (!shadowMountInFlight) shadowMountInFlight = shadowMountStatus().finally(() => { shadowMountInFlight = null; });
    return shadowMountInFlight;
  }

  async function shadowMountStatus() {
    const files = {};
    for (const id of ['shadowmount-config', 'shadowmount-manual', 'shadowmount-status']) {
      const definition = REMOTE_CONFIGS.find(item => item.id === id);
      try { files[id] = { ok: true, text: (await readRemoteFile(definition)).toString('utf8') }; }
      catch (error) { files[id] = { ok: false, error: error.message, text: '' }; }
    }
    // Every title, not just the first page: only the ID and names are needed to match.
    const games = typeof db.runQuery === 'function'
      ? db.runQuery("SELECT t.title_id AS game_id, t.name AS title, g.prospero_name FROM titles t LEFT JOIN games g ON UPPER(g.game_id) = UPPER(t.title_id)") || []
      : typeof db.listGames === 'function' ? db.listGames({}) : [];
    cachedShadowMountModel = parseShadowMountModel(
      files['shadowmount-manual']?.text || '',
      files['shadowmount-status']?.text || '',
      games,
    );
    const preflight = files['shadowmount-config']?.ok
      ? analyzeShadowMountConfig(files['shadowmount-config'].text)
      : null;
    const packet = { connected: ftp.isConnected() || ftp.hasCredentials(), files, model: cachedShadowMountModel, preflight, api: shadowMountApi.status() };
    shadowMountLast = { at: Date.now(), value: packet };
    return packet;
  }

  async function shadowMountProposal() {
    const statusPacket = await shadowMountStatus();
    const current = new Set(String(statusPacket.files?.['shadowmount-manual']?.text || '')
      .split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('/') && !line.includes('..')));
    const candidates = new Map();
    const unresolved = [];
    const mappings = (settings.get('shadowmount.pathMappings', []) || []).filter(item =>
      item && typeof item.serverRoot === 'string' && typeof item.consoleRoot === 'string'
      && path.isAbsolute(item.serverRoot) && item.consoleRoot.startsWith('/') && !item.consoleRoot.includes('..'));
    const toConsolePath = source => {
      const raw = String(source || '');
      if (/^\/(?:data|mnt\/usb\d+)\//.test(raw) && !raw.includes('..')) return raw.replace(/\\/g, '/');
      for (const mapping of mappings) {
        const relative = path.relative(path.resolve(mapping.serverRoot), path.resolve(raw));
        if (relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
          return `${mapping.consoleRoot.replace(/\/+$/, '')}/${relative.split(path.sep).join('/')}`.replace(/\/+$/, '');
        }
      }
      return '';
    };
    for (const game of typeof db.listGames === 'function' ? db.listGames({}) : []) {
      const direct = toConsolePath(game.ftp_path);
      const backups = typeof db.listBackups === 'function' ? db.listBackups(game.game_id) : [];
      const resolved = [direct, ...backups.map(item => toConsolePath(item.backup_path))].filter(Boolean);
      if (!resolved.length) {
        unresolved.push({ gameId: game.game_id, title: game.prospero_name || game.title || game.game_id, reason: 'No PS5-visible path or path mapping.' });
        continue;
      }
      for (const source of resolved) candidates.set(source, { gameId: game.game_id, source });
    }
    const proposed = new Set([...current, ...candidates.keys()]);
    const additions = [...proposed].filter(item => !current.has(item)).sort();
    const unchanged = [...proposed].filter(item => current.has(item)).sort();
    return {
      generatedAt: Date.now(), safeToApply: additions.length > 0 && unresolved.length === 0,
      automaticWrite: false,
      current: [...current].sort(), additions, removals: [], unchanged, unresolved,
      proposedManual: [...proposed].sort().join('\n') + (proposed.size ? '\n' : ''),
      mappingsConfigured: mappings.length,
      applyContract: 'proposal-only; shadowmount:save remains confirmed and snapshots first',
    };
  }

  function shadowMountForGame(gameId) {
    const id = String(gameId || '').toUpperCase();
    const matches = cachedShadowMountModel.entries.filter(entry => entry.titleId === id);
    if (!matches.length) return null;
    return {
      state: matches.some(entry => entry.state === 'installed') ? 'installed' : matches[0].state,
      sources: matches.length,
      experimental: matches.some(entry => entry.format.support === 'experimental'),
      formats: [...new Set(matches.map(entry => entry.format.id))],
    };
  }

  async function saveShadowMount({ config, manual, confirmation } = {}) {
    if (config === undefined && manual === undefined) throw new Error(L('No ShadowMount changes received.', 'Geen ShadowMount-wijzigingen ontvangen.'));
    const validated = {};
    let preflight = null;
    if (config !== undefined) {
      validated.config = asText(config, 64 * 1024, 'config.ini');
      preflight = analyzeShadowMountConfig(validated.config);
      if (!preflight.ok) {
        const first = preflight.findings.find(item => item.severity === 'invalid');
        throw new Error(`ShadowMount-config faalt de preflight${first?.line ? ` op regel ${first.line}` : ''}: ${first?.message || 'ongeldige configuratie'}`);
      }
      if (preflight.requiresRiskConfirmation && confirmation !== preflight.confirmationPhrase) {
        throw new Error(L(`A risky ShadowMount config requires exactly: ${preflight.confirmationPhrase}`, `Risicovolle ShadowMount-config vereist exact: ${preflight.confirmationPhrase}`));
      }
    }
    if (manual !== undefined) {
      const text = asText(manual, 256 * 1024, 'manual.lst');
      const lines = text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
      if (lines.length > 500) throw new Error(L('manual.lst may contain at most 500 active lines.', 'manual.lst mag maximaal 500 actieve regels bevatten.'));
      for (const line of lines) {
        if (!line.startsWith('/') || line.includes('..')) throw new Error(L(`Invalid absolute path in manual.lst: ${line.slice(0, 100)}`, `Ongeldig absoluut pad in manual.lst: ${line.slice(0, 100)}`));
      }
      validated.manual = text;
    }
    const snapshot = await createSnapshot({ label: 'Voor ShadowMount-wijziging', includeRemote: true, enforceRetention: true });
    if (validated.config !== undefined) await writeRemoteFile(REMOTE_CONFIGS.find(item => item.id === 'shadowmount-config'), Buffer.from(validated.config, 'utf8'));
    if (validated.manual !== undefined) await writeRemoteFile(REMOTE_CONFIGS.find(item => item.id === 'shadowmount-manual'), Buffer.from(validated.manual, 'utf8'));
    return { ok: true, snapshotId: snapshot.id, changed: Object.keys(validated), preflight };
  }

  async function shadowMountLogs() {
    const definition = { id: 'shadowmount-log', label: 'ShadowMount debug.log', remotePath: '/data/shadowmount/debug.log', maxBytes: 1024 * 1024 };
    try {
      const text = (await readRemoteFile(definition)).toString('utf8');
      return { ok: true, text: text.slice(-128 * 1024) };
    } catch (error) { return { ok: false, error: error.message, text: '' }; }
  }

  function ps5Host() {
    const host = String(settings.get('ftp.host', '') || '').trim();
    if (!host || host.length > 253 || /[\s\0/:]/.test(host)) throw new Error(L('Set a valid PS5 host address first.', 'Stel eerst een geldig PS5-hostadres in.'));
    return host;
  }

  function probePort(host, port, timeoutMs = 2_000) {
    return new Promise(resolve => {
      const socket = net.createConnection({ host, port });
      let finished = false;
      const done = (reachable, error = null) => {
        if (finished) return;
        finished = true;
        socket.destroy();
        resolve({ port, reachable, error });
      };
      socket.setTimeout(timeoutMs, () => done(false, 'timeout'));
      socket.once('connect', () => done(true));
      socket.once('error', error => done(false, error.code || error.message));
    });
  }

  async function fetchVoidPkg(endpoint) {
    const host = ps5Host();
    const response = await nodeFetch(`http://${host}:9200${endpoint}`, { method: 'GET', timeout: 5_000, size: 5 * 1024 * 1024 });
    if (!response.ok) throw new Error(`VoidPKG antwoordde met HTTP ${response.status}.`);
    const text = await response.text();
    try { return JSON.parse(text); } catch (_) { return { text }; }
  }

  async function packageStatus() {
    const host = ps5Host();
    const probes = await Promise.all([
      probePort(host, 9090),
      probePort(host, 12800),
      probePort(host, 9200),
    ]);
    return {
      host,
      services: [
        { id: 'etahen-dpi', label: 'etaHEN DPI', ...probes[0] },
        { id: 'etahen-dpi-web', label: 'etaHEN DPI V2-webinterface', ...probes[1] },
        { id: 'voidpkg', label: 'VoidPKG', ...probes[2] },
      ],
    };
  }

  function installPackageUrl({ url } = {}) {
    const parsed = github.validatedHttpsUrl(String(url || ''));
    const host = ps5Host();
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host, port: 9090 });
      let response = '';
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (error) reject(error); else resolve(value);
      };
      socket.setTimeout(10_000, () => finish(new Error(L('etaHEN DPI did not respond in time.', 'etaHEN DPI reageerde niet op tijd.'))));
      socket.once('connect', () => socket.write(JSON.stringify({ url: parsed.href })));
      socket.on('data', chunk => {
        response += chunk.toString('utf8');
        if (Buffer.byteLength(response, 'utf8') > 64 * 1024) finish(new Error('etaHEN DPI-antwoord is te groot.'));
        try {
          const parsedResponse = JSON.parse(response);
          if (!['0', 0].includes(parsedResponse?.res)) finish(new Error('etaHEN DPI weigerde de packagehandoff.'));
          else finish(null, { ok: true, handoffAccepted: true, installed: false, requiresPostScan: true, response: parsedResponse });
        } catch (_) {}
      });
      socket.once('end', () => {
        if (!settled) {
          try {
            const parsedResponse = JSON.parse(response);
            if (!['0', 0].includes(parsedResponse?.res)) finish(new Error('etaHEN DPI weigerde de packagehandoff.'));
            else finish(null, { ok: true, handoffAccepted: true, installed: false, requiresPostScan: true, response: parsedResponse });
          }
          catch (_) { finish(new Error(L(`Invalid etaHEN DPI response: ${response.slice(0, 200)}`, `Ongeldig etaHEN DPI-antwoord: ${response.slice(0, 200)}`))); }
        }
      });
      socket.once('error', error => finish(new Error(L(`etaHEN DPI not reachable: ${error.message}`, `etaHEN DPI niet bereikbaar: ${error.message}`))));
    });
  }

  function logTail(limit = 200) {
    const safeLimit = Math.min(1_000, Math.max(1, Number(limit) || 200));
    if (!logger.file || !fs.existsSync(logger.file)) return [];
    const lines = fs.readFileSync(logger.file, 'utf8').trim().split(/\r?\n/).slice(-safeLimit);
    return lines.map(line => { try { return JSON.parse(line); } catch (_) { return { time: null, level: 'info', values: [line] }; } });
  }

  async function diagnosticsSummary() {
    let packages;
    try { packages = await packageStatus(); } catch (error) { packages = { error: error.message, services: [] }; }
    const compatibility = compatibilityReport();
    return redact({
      generatedAt: Date.now(),
      chimera: { version, build: readBuildInfo(), platform: process.platform, node: process.version, uptimeSeconds: Math.round(process.uptime()) },
      ps5: { hostConfigured: Boolean(String(settings.get('ftp.host', '') || '').trim()), ftpConnected: ftp.isConnected(), ftpReconnectAvailable: ftp.hasCredentials() },
      packages,
      automation: status(),
      storage: latestStorageAudit(),
      compatibility: { ...compatibility, profile: { ...compatibility.profile, notes: compatibility.profile.notes ? '[OMITTED FROM DIAGNOSTICS]' : '' } },
      capabilities,
      recentLogs: logTail(100),
    });
  }

  // Values this installation knows to be personal; they are replaced literally, on top of the patterns.
  function knownPersonalValues() {
    const hostOf = value => String(value || '').trim().replace(/^https?:\/\//i, '').replace(/[/:].*$/, '');
    const profiles = settings.get('consoleProfiles.state', null)?.profiles;
    const addresses = [
      settings.get('ftp.host', ''),
      ...(Array.isArray(profiles) ? profiles.map(profile => profile?.host) : []),
      hostOf(process.env.CHIMERA_PUBLIC_ORIGIN),
      ...String(process.env.CHIMERA_ALLOWED_HOSTS || '').split(',').map(hostOf),
    ];
    return {
      addresses: addresses.filter(value => value && !['localhost', '127.0.0.1', 'chimera'].includes(value)),
      users: [settings.get('ftp.user', ''), settings.get('admin.username', '')],
    };
  }

  async function bugReportPreview() {
    return { text: bugReportText(redactBugReport(await diagnosticsSummary(), knownPersonalValues())) };
  }

  // Only a download for the user; Chimera sends the report nowhere.
  async function exportDiagnostics() {
    return buildBugReportZip((await bugReportPreview()).text);
  }

  return {
    start, stop, status, configureTask, runTask,
    listRuns: limit => db.listAutomationRuns(limit),
    listSnapshots: snapshotManifests,
    createSnapshot, verifySnapshot, importSnapshot, restoreSnapshot, previewRestore, exportSnapshot, deleteSnapshot,
    auditStorage, latestStorageAudit,
    getProfile: compatibilityReport, setProfile,
    shadowMountStatus, shadowMountStatusCached, shadowMountApiRead: operation => shadowMountApi.read(operation), shadowMountProposal, shadowMountForGame, shadowMountPreflight: analyzeShadowMountConfig, saveShadowMount, shadowMountLogs,
    packageStatus,
    listPackages: () => fetchVoidPkg('/list'),
    packageProgress: () => fetchVoidPkg('/progress'),
    installPackageUrl,
    diagnosticsSummary, diagnosticsLogs: logTail, exportDiagnostics, bugReportPreview,
  };
}

module.exports = {
  createOperationsService,
  TASK_DEFINITIONS,
  REMOTE_CONFIGS,
  compareVersions,
  parseShadowMountStatus,
  parseShadowMountModel,
  analyzeShadowMountConfig,
  shadowImageFormat,
  RECOVERY_ARCHIVE_MAX_BYTES,
};
