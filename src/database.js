'use strict';

const { cleanTitleName } = require('./core/title-name');
const path      = require('path');
const { resolveConsoleLocation } = require('./services/console-location');
const fs        = require('fs');
const crypto    = require('crypto');
const initSqlJs = require('sql.js');
const { assertReadOnlySql } = require('./security/read-only-sql');

let db;      // sql.js Database instance
let dbPath;  // path to .db file on disk
let SQLRuntime;
let configuredDataDir = null;
let configuredLog = null;
let testMigrationFailureVersion = null;
const persistence = {
  exports: { count: 0, failures: 0, lastMs: 0, maxMs: 0, totalMs: 0, lastBytes: 0 },
  writes: { count: 0, failures: 0, lastMs: 0, maxMs: 0, totalMs: 0, lastBytes: 0 },
};
function measurePersistence(kind, action) {
  const started = performance.now(); const metric = persistence[kind];
  try { const result = action(); metric.count++; metric.lastBytes = result?.length || 0; return result; }
  catch (error) { metric.failures++; throw error; }
  finally { metric.lastMs = performance.now() - started; metric.maxMs = Math.max(metric.maxMs, metric.lastMs); metric.totalMs += metric.lastMs; }
}
function persistenceMetrics() {
  return { exports: { ...persistence.exports }, writes: { ...persistence.writes }, pendingSave: Boolean(_saveTimer), writing: _asyncInFlight, bulkDepth: _bulkDepth, bulkDirty: _bulkDirty, transactionDepth: _transactionDepth };
}

const migrationFiles = [
  '0001-create-core-schema.js',
  '0002-migrate-legacy-columns.js',
  '0003-create-v3-core.js',
  '0004-migrate-legacy-games-to-v3.js',
  '0005-create-semantic-evidence-overrides.js',
  '0006-add-storage-evidence.js',
  '0007-add-storage-friendly-label.js',
  '0008-create-guided-game-moves.js',
  '0009-create-package-sets.js',
  '0010-create-install-recipes.js',
  '0011-create-compatibility-findings.js',
  '0012-create-trophy-psn-snapshots.js',
  '0013-create-trophy-local-snapshots.js',
  '0014-create-trophy-account-mappings.js',
  '0015-create-trophy-reconstruction-plans.js',
  '0016-create-trophy-reconstruction-journals.js',
  '0017-create-ps5-system-backup-inventory.js',
  '0018-create-save-recovery-plans.js',
  '0019-add-v3-performance-indexes.js',
  '0020-create-trophy-progression-plans.js',
  '0021-create-native-trophy-catalog-imports.js',
  '0022-count-only-retained-local-copies.js',
  '0023-verified-protection-evidence.js',
  '0024-add-legacy-title-lookup-indexes.js',
  '0025-package-lifecycle-events.js',
  '0026-add-application-classification-indexes.js',
  '0027-add-title-id-lookup-indexes.js',
  '0028-compatibility-revision-history.js',
  '0029-storage-observation-history.js',
  '0030-local-copy-firmware-observations.js',
  '0031-retire-duplicate-legacy-console-installs.js',
  '0032-local-copy-verification-identity.js',
  '0033-repair-placeholder-title-names.js',
];

const migrationTableName = 'schema_migrations';

function configure({ dataDir, logger } = {}) {
  if (dataDir) configuredDataDir = path.resolve(dataDir);
  if (logger) configuredLog = logger;
}

function getLog() {
  // Avoid initializing electron-log's desktop file transport in headless mode.
  return configuredLog || require('electron-log');
}

function getDatabasePath() {
  if (configuredDataDir) {
    const target = path.join(configuredDataDir, 'chimera.db');
    const legacy = path.join(configuredDataDir, 'porkfolio.db');
    if (!fs.existsSync(target) && fs.existsSync(legacy)) fs.copyFileSync(legacy, target);
    return target;
  }
  // Keep the existing Electron desktop behaviour without importing Electron in server mode.
  const { app } = require('electron');
  const target = path.join(app.getPath('userData'), 'chimera.db');
  const legacy = path.join(app.getPath('userData'), 'porkfolio.db');
  if (!fs.existsSync(target) && fs.existsSync(legacy)) fs.copyFileSync(legacy, target);
  return target;
}

// Every write gets a number; a write only lands when no newer one was started meanwhile, so an
// older background write can never replace a newer database on disk.
let _writeSeq = 0;
let _tmpSeq = 0;
const temporaryPath = () => `${dbPath}.${process.pid}.${Date.now()}.${++_tmpSeq}.tmp`;

function atomicDatabaseWrite(data) {
  _writeSeq++;
  return measurePersistence('writes', () => {
  const tmp = temporaryPath();
  fs.writeFileSync(tmp, Buffer.from(data));
  fs.renameSync(tmp, dbPath);
  return data;
  });
}

// 2026-11-14 live: on the Unraid array the whole-file write can take seconds while a package build
// writes to the same disk, and done synchronously it stopped the server for that long, after every
// change. The coalesced saves now write in the background; the rename stays synchronous and is done
// in the same turn as the check, so a newer synchronous save (saveNow, close) always wins.
let _asyncInFlight = false;
let _asyncAgain = false;
async function writeDatabaseInBackground(data, seq) {
  const started = performance.now(); const metric = persistence.writes;
  const tmp = temporaryPath();
  try {
    await fs.promises.writeFile(tmp, Buffer.from(data));
    if (seq !== _writeSeq) { await fs.promises.unlink(tmp).catch(() => {}); return false; }
    fs.renameSync(tmp, dbPath);
    metric.count++; metric.lastBytes = data.length || 0;
    return true;
  } catch (error) {
    metric.failures++;
    await fs.promises.unlink(tmp).catch(() => {});
    throw error;
  } finally {
    metric.lastMs = performance.now() - started; metric.maxMs = Math.max(metric.maxMs, metric.lastMs); metric.totalMs += metric.lastMs;
  }
}
// One background write at a time; changes made meanwhile are written right after it.
// A background write that failed leaves changes that are only in memory. They are marked unsaved
// again: inside a bulk update the end of the batch writes them, otherwise a save is retried shortly.
let _retryTimer = null;
const SAVE_RETRY_MS = 5_000;
function rememberFailedWrite() {
  if (_bulkDepth > 0) { _bulkDirty = true; scheduleBulkFlush(); return; }
  if (_retryTimer) return;
  _retryTimer = setTimeout(() => { _retryTimer = null; save(); }, SAVE_RETRY_MS);
  _retryTimer.unref?.();
}
function flushInBackground() {
  if (_asyncInFlight) { _asyncAgain = true; return; }
  if (_transactionDepth > 0) { save(); return; }
  let data;
  _lastFlushAt = Date.now();
  try { data = exportDatabase(); } catch (e) { getLog().error('[DB] save failed:', e); rememberFailedWrite(); return; }
  const seq = ++_writeSeq;
  _asyncInFlight = true;
  writeDatabaseInBackground(data, seq)
    .catch(e => { getLog().error('[DB] background save failed:', e); rememberFailedWrite(); })
    .finally(() => { _asyncInFlight = false; if (_asyncAgain) { _asyncAgain = false; flushInBackground(); } });
}
// Resolves once no background write is pending (tests and orderly shutdowns).
async function settleBackgroundWrites() {
  while (_asyncInFlight || _saveTimer) await new Promise(resolve => setTimeout(resolve, 10));
}

// ── Persistence ───────────────────────────────────────────────────────────────
// sql.js is in-memory. saveNow() flushes immediately; save() coalesces writes
// and bulkUpdate() lets scan-heavy callers defer the expensive flush until the
// whole batch finishes.
let _saveTimer = null;
// Each flush exports and writes the whole database. One change is saved after 150 ms; a steady stream
// of changes (a metadata refresh writes a row per title) is saved at most every 2 s (2026-11-20).
const SAVE_EVERY_MS = 2000;
let _lastFlushAt = 0;
let _bulkDepth = 0;
let _bulkDirty = false;
let _transactionDepth = 0;

// sql.js export() closes and reopens the connection, which silently resets connection
// pragmas: without re-applying foreign_keys every cascade rule is inert after the first save.
// An export inside an open transaction would also discard that transaction.
function exportDatabase() {
  if (_transactionDepth > 0) throw new Error('Cannot export the database while a transaction is open.');
  return measurePersistence('exports', () => {
    try { return db.export(); }
    finally { db.run('PRAGMA foreign_keys = ON;'); }
  });
}

function foreignKeysEnabled() {
  return db?.exec('PRAGMA foreign_keys;')?.[0]?.values?.[0]?.[0] === 1;
}

// Bulk mode defers flushes for scan batches, but a scan can run for a long time: other writes
// made meanwhile still reach disk at least every bulk flush interval.
const DEFAULT_BULK_FLUSH_INTERVAL_MS = 30_000;
let _bulkFlushIntervalMs = DEFAULT_BULK_FLUSH_INTERVAL_MS;
let _bulkFlushTimer = null;
function scheduleBulkFlush() {
  if (_bulkFlushTimer) return;
  _bulkFlushTimer = setTimeout(() => {
    _bulkFlushTimer = null;
    if (_bulkDepth === 0 || !_bulkDirty) return;
    if (_transactionDepth > 0) { scheduleBulkFlush(); return; }
    _bulkDirty = false;
    flushInBackground();
  }, _bulkFlushIntervalMs);
  _bulkFlushTimer.unref?.();
}

function setBulkFlushIntervalMs(ms) {
  _bulkFlushIntervalMs = Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_BULK_FLUSH_INTERVAL_MS;
}

function databaseFilePath() {
  return dbPath;
}

function save() {
  if (_bulkDepth > 0) {
    _bulkDirty = true;
    scheduleBulkFlush();
    return;
  }
  if (_saveTimer) return; // already scheduled
  const wait = Math.max(150, SAVE_EVERY_MS - (Date.now() - _lastFlushAt));
  _saveTimer = setTimeout(() => {
    _saveTimer = null;
    if (_transactionDepth > 0) { save(); return; }
    // This runs from a timer context, so nothing here may throw; the write itself runs in the background.
    flushInBackground();
  }, wait);
}
function saveNow() {
  if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null; }
  const data = exportDatabase();
  atomicDatabaseWrite(data);
}

function beginBulkUpdate() {
  _bulkDepth++;
}

function endBulkUpdate() {
  if (_bulkDepth <= 0) return;
  _bulkDepth--;
  if (_bulkDepth === 0 && _bulkDirty) {
    _bulkDirty = false;
    saveNow();
  }
}

function bulkUpdate(fn) {
  beginBulkUpdate();
  try {
    return fn();
  } finally {
    endBulkUpdate();
  }
}

function setTestMigrationFailureVersion(version) {
  testMigrationFailureVersion = typeof version === 'number' ? version : null;
}

function migrationFilePath(file) {
  return path.join(__dirname, 'database', 'migrations', file);
}

function loadMigrations() {
  return migrationFiles.map((fileName) => {
    const filePath = migrationFilePath(fileName);
    const raw = fs.readFileSync(filePath, 'utf8');
    const migration = require(filePath);
    if (typeof migration.version !== 'number') {
      throw new Error(`[DB] migration invalid: ${fileName} has no numeric version`);
    }
    return {
      version: migration.version,
      description: migration.description || fileName,
      checksum: crypto.createHash('sha256').update(raw).digest('hex'),
      up: migration.up,
      file: fileName,
      path: filePath,
      source: raw,
    };
  }).sort((a, b) => a.version - b.version);
}

function tableExists(name) {
  return prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=@name").get({ name }) !== undefined;
}

function hasColumn(table, column) {
  if (!tableExists(table)) return false;
  const sql = `PRAGMA table_info(${table})`;
  const columns = prepare(sql).all();
  return columns.some((row) => row.name === column);
}

function tableCount(name) {
  if (!tableExists(name)) return 0;
  return Number(prepare(`SELECT COUNT(*) AS count FROM ${name}`).get().count || 0);
}

function tableCountsSnapshot() {
  const tables = ['games', 'backups', 'backpork_folders', 'game_hashes', 'payload_sources', 'payload_files', 'cheat_files', 'automation_runs'];
  const counts = {};
  for (const table of tables) counts[table] = tableCount(table);
  return counts;
}

function migrationLogPath(version) {
  const dir = path.join(path.dirname(dbPath), 'chimera-migrations');
  fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.join(dir, `pre-migration-v${String(version).padStart(4, '0')}-${timestamp}.db`);
}

function createMigrationSnapshot(version) {
  if (!db) return null;
  const snapshot = migrationLogPath(version);
  fs.writeFileSync(snapshot, Buffer.from(exportDatabase()));
  return snapshot;
}

function restoreMigrationSnapshot(snapshotPath) {
  if (!snapshotPath || !fs.existsSync(snapshotPath)) return;
  const restored = fs.readFileSync(snapshotPath);
  atomicDatabaseWrite(restored);
  const previous = db;
  db = new SQLRuntime.Database(restored);
  db.run('PRAGMA foreign_keys = ON;');
  try { previous?.close(); } catch (_) {}
}

function readMigrationRecords() {
  if (!tableExists(migrationTableName)) return [];
  return prepare(`SELECT version, checksum, status, error, snapshot_path, recovery_instructions
                 FROM ${migrationTableName}`).all();
}

function recordMigration(version, migration, status, details) {
  if (!tableExists(migrationTableName)) return;
  const before = JSON.stringify(details.beforeCounts || {});
  const after = JSON.stringify(details.afterCounts || {});
  const delta = JSON.stringify({
    before,
    after,
    diff: details.afterCounts
      ? Object.keys(details.afterCounts).reduce((acc, table) => {
        const beforeCount = (details.beforeCounts || {})[table] || 0;
        const afterCount = details.afterCounts[table] || 0;
        acc[table] = afterCount - beforeCount;
        return acc;
      }, {})
      : {},
  });
  const statement = `
    INSERT INTO ${migrationTableName} (version, checksum, description, status, applied_at, error, snapshot_path, recovery_instructions, row_count_delta_json)
    VALUES (@version, @checksum, @description, @status, @applied_at, @error, @snapshot_path, @recovery_instructions, @row_count_delta_json)
    ON CONFLICT(version) DO UPDATE SET
      checksum = excluded.checksum,
      description = excluded.description,
      status = excluded.status,
      applied_at = excluded.applied_at,
      error = excluded.error,
      snapshot_path = excluded.snapshot_path,
      recovery_instructions = excluded.recovery_instructions,
      row_count_delta_json = excluded.row_count_delta_json
  `;
  prepare(statement).run({
    version,
    checksum: migration.checksum,
    description: migration.description,
    status,
    applied_at: Date.now(),
    error: details.error || null,
    snapshot_path: details.snapshotPath || null,
    recovery_instructions: details.recoveryInstructions || null,
    row_count_delta_json: delta,
  });
}

function migrationHasBeenApplied(version, migration, migrationRows) {
  const row = migrationRows.find((entry) => entry.version === version);
  if (!row || row.status !== 'applied') return false;
  if (row.checksum !== migration.checksum) {
    throw new Error(`[DB] migration checksum mismatch for version ${version}`);
  }
  return true;
}

function assertIntegrity() {
  const integrity = db.exec('PRAGMA integrity_check;')?.[0]?.values?.[0]?.[0];
  if (integrity !== 'ok') {
    throw new Error(`Database-integriteitscontrole gefaald: ${integrity || 'unknown'}`);
  }
  const fkRows = db.exec('PRAGMA foreign_key_check;')?.[0]?.values || [];
  if (fkRows.length > 0) {
    throw new Error(`Foreign-key check faalde voor ${fkRows.length} relatie(s)`);
  }
}

// Every step of a batch takes a full copy for rollback; once the batch succeeds only the pre-run
// snapshot is a useful recovery point, and only the most recent batches are kept.
const KEPT_MIGRATION_SNAPSHOTS = 5;
function pruneMigrationSnapshots(batchSnapshots) {
  const [recoveryPoint, ...intermediate] = batchSnapshots;
  const dir = path.join(path.dirname(dbPath), 'chimera-migrations');
  const removed = new Set(intermediate);
  const retained = fs.readdirSync(dir).filter(name => /^pre-migration-v\d{4}-.+\.db$/.test(name))
    .map(name => path.join(dir, name))
    .filter(file => file !== recoveryPoint && !removed.has(file))
    .map(file => ({ file, mtime: fs.statSync(file).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  const limit = KEPT_MIGRATION_SNAPSHOTS - Number(Boolean(recoveryPoint));
  for (const { file } of retained.slice(limit)) removed.add(file);

  const update = 'UPDATE schema_migrations SET snapshot_path = @path, recovery_instructions = @instructions WHERE version = @version';
  for (const entry of readMigrationRecords()) {
    if (!entry.snapshot_path) continue;
    if (intermediate.includes(entry.snapshot_path)) {
      db.run(update, sqlParams({ version: entry.version, path: recoveryPoint, instructions: 'Herstel de migratiereeks met snapshot: ' + recoveryPoint }));
    } else if (removed.has(entry.snapshot_path) || !fs.existsSync(entry.snapshot_path)) {
      db.run(update, sqlParams({ version: entry.version, path: null, instructions: 'De migratiesnapshot is buiten de bewaartermijn of niet beschikbaar.' }));
    }
  }
  // Persist the new references before deleting the snapshots they replace.
  saveNow();
  for (const file of removed) {
    try { fs.rmSync(file, { force: true }); } catch (error) { getLog().warn('[DB] could not prune migration snapshot', error); }
  }
}

function runMigrations() {
  const migrations = loadMigrations();
  const migrationRows = readMigrationRecords();
  const pending = migrations.filter((migration) => !migrationHasBeenApplied(migration.version, migration, migrationRows));
  if (pending.length === 0) return;

  let snapshot = createMigrationSnapshot(pending[0].version);
  const batchSnapshots = [snapshot].filter(Boolean);
  for (const migration of pending) {
    const beforeCounts = tableCountsSnapshot();
    try {
      if (testMigrationFailureVersion === migration.version) {
        throw new Error(`Test-gedwongen migratiefout voor versie ${migration.version}`);
      }

      db.run('BEGIN;');
      _transactionDepth++;
      try {
        migration.up(db);
        db.run('COMMIT;');
      } finally {
        _transactionDepth--;
      }

      const afterCounts = tableCountsSnapshot();
      if (!migrationHasBeenApplied(migration.version, migration, readMigrationRecords())) {
        recordMigration(migration.version, migration, 'applied', {
          beforeCounts,
          afterCounts,
          snapshotPath: snapshot,
          recoveryInstructions: snapshot
            ? `Herstel door snapshot terug te zetten: ${snapshot}`
            : 'Geen snapshot beschikbaar; deze migratie startte op een nieuwe databank.',
        });
      }
      if (migration !== pending[pending.length - 1]) {
        snapshot = createMigrationSnapshot(migration.version + 1);
        if (snapshot) batchSnapshots.push(snapshot);
      }
    } catch (error) {
      try { db.run('ROLLBACK;'); } catch (_) {}
      if (snapshot) restoreMigrationSnapshot(snapshot);
      const recoveryInstructions = snapshot
        ? `Herstel door snapshot terug te zetten: ${snapshot}`
        : 'Geen pre-migratiesnapshot beschikbaar; maak nu een handmatige backup voor een herstart.';
      recordMigration(migration.version, migration, 'failed', {
        beforeCounts: tableCountsSnapshot(),
        snapshotPath: snapshot,
        recoveryInstructions,
        error: String(error && error.message ? error.message : error),
      });
      try { saveNow(); }
      catch (writeError) { throw new AggregateError([error, writeError], 'Migration failed and its diagnostic could not be saved: ' + error.message); }
      throw error;
    }
  }

  assertIntegrity();
  pruneMigrationSnapshots(batchSnapshots);
}

// ── Parameter adapter ─────────────────────────────────────────────────────────
// better-sqlite3 callers pass plain {key: val} with @key in SQL.
// sql.js needs the prefix in the object key too: {"@key": val}.
function sqlParams(p) {
  if (!p) return [];
  if (Array.isArray(p)) return p;
  const out = {};
  for (const [k, v] of Object.entries(p)) {
    out[/^[@:$]/.test(k) ? k : '@' + k] = v ?? null;
  }
  return out;
}

// ── Statement wrapper ─────────────────────────────────────────────────────────
// Provides the same .run() / .all() / .get() API as better-sqlite3.
// Rows as objects from get() plus the column names read once per statement: getAsObject() builds the
// names again for every row and was about twice as slow on large results. Same shape: for a repeated
// column name the last one wins, as with getAsObject().
function rowReader(statement) {
  let columns = null;
  return () => {
    columns ||= statement.getColumnNames();
    const values = statement.get();
    const row = {};
    for (let index = 0; index < columns.length; index++) row[columns[index]] = values[index];
    return row;
  };
}

class Stmt {
  constructor(raw) { this._raw = raw; }

  run(params) {
    this._raw.run(sqlParams(params));
    this._raw.free();
    save();
    return {};
  }

  all(params) {
    if (params !== undefined) this._raw.bind(sqlParams(params));
    const rows = []; const read = rowReader(this._raw);
    while (this._raw.step()) rows.push(read());
    this._raw.free();
    return rows;
  }

  get(params) {
    if (params !== undefined) this._raw.bind(sqlParams(params));
    const row = this._raw.step() ? rowReader(this._raw)() : undefined;
    this._raw.free();
    return row;
  }
}

function prepare(sql) {
  return new Stmt(db.prepare(sql));
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function initialize() {
  dbPath = getDatabasePath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o750 });
  getLog().info('[DB] Opening:', dbPath);

  // Locate the sql.js WASM file next to the JS bundle
  const sqlJsDist = path.dirname(require.resolve('sql.js'));
  const SQL = await initSqlJs({
    locateFile: file => path.join(sqlJsDist, file),
  });
  SQLRuntime = SQL;

  const buf = fs.existsSync(dbPath) ? fs.readFileSync(dbPath) : null;
  db = buf ? new SQL.Database(buf) : new SQL.Database();

  db.run('PRAGMA foreign_keys = ON;');
  runMigrations();
  // Earlier releases lost foreign_keys after the first save; report rows orphaned in that window.
  const orphans = db.exec('PRAGMA foreign_key_check;')?.[0]?.values?.length || 0;
  if (orphans) getLog().warn(`[DB] ${orphans} row(s) violate foreign keys; they predate enforced cascades and are left untouched.`);
  save();
  getLog().info('[DB] Ready');
}

// ── Games ─────────────────────────────────────────────────────────────────────
function listLibraryTitles(filter = {}) {
  const { createV3LibraryService } = require('./services/v3-library-service');
  return createV3LibraryService({ runQuery, activeConsoleProfile: () => activeConsoleProfile() }).list(filter);
}

function listGames(filter = {}) {
  const { createV3LibraryService } = require('./services/v3-library-service');
  return createV3LibraryService({ runQuery, activeConsoleProfile: () => activeConsoleProfile() }).listLegacyGames(filter);
}

function listGamesLegacySql(filter = {}) {
  // Use pre-aggregated sub-selects joined once rather than correlated subqueries
  // that re-execute for every row. With indexes this is O(n) not O(n²).
  let sql = `
    SELECT g.*,
      COALESCE(lc.cnt, 0)        AS backup_count,
      COALESCE(lc.total_size, 0) AS backup_size,
      COALESCE(bc.cnt, 0)        AS backpork_count,
      fw.firmware_labels,
      COALESCE(cc.cnt, 0)        AS cheat_count
    FROM games g
    LEFT JOIN (
      SELECT game_id, COUNT(*) AS cnt, SUM(size) AS total_size
      FROM backups WHERE source = 'local' GROUP BY game_id
    ) lc ON lc.game_id = g.game_id
    LEFT JOIN (
      SELECT game_id, COUNT(*) AS cnt
      FROM backups WHERE source = 'backpork' GROUP BY game_id
    ) bc ON bc.game_id = g.game_id
    LEFT JOIN (
      SELECT game_id, GROUP_CONCAT(folder_name, ',') AS firmware_labels
      FROM game_firmware GROUP BY game_id
    ) fw ON fw.game_id = g.game_id
    LEFT JOIN (
      SELECT cusa_id, COUNT(*) AS cnt
      FROM cheat_files GROUP BY cusa_id
    ) cc ON cc.cusa_id = g.game_id`;
  const params = [];
  const conds  = [];

  if (filter.installed !== undefined) {
    conds.push('g.installed = ?');
    params.push(filter.installed ? 1 : 0);
  }
  if (filter.backed_up !== undefined) {
    conds.push('g.backed_up = ?');
    params.push(filter.backed_up ? 1 : 0);
  }
  const platform = String(filter.platform || '').toLowerCase();
  if (platform === 'ps4') {
    conds.push("UPPER(g.game_id) LIKE 'CUSA%'");
  } else if (platform === 'ps5') {
    conds.push("UPPER(g.game_id) LIKE 'PPSA%'");
  } else if (platform === 'unknown') {
    conds.push("UPPER(g.game_id) NOT LIKE 'CUSA%' AND UPPER(g.game_id) NOT LIKE 'PPSA%'");
  }
  if (filter.search) {
    conds.push('(g.title LIKE ? OR g.game_id LIKE ? OR g.prospero_name LIKE ? OR g.prospero_publisher LIKE ?)');
    params.push(`%${filter.search}%`, `%${filter.search}%`, `%${filter.search}%`, `%${filter.search}%`);
  }

  if (conds.length) sql += ' WHERE ' + conds.join(' AND ');
  sql += " ORDER BY COALESCE(NULLIF(g.prospero_name, ''), NULLIF(g.title, ''), g.game_id) COLLATE NOCASE ASC";
  if (filter.limit !== undefined) {
    const limit = Math.max(1, Math.min(1000, Number(filter.limit) || 100));
    sql += ' LIMIT ?';
    params.push(limit);
  }

  return prepare(sql).all(params.length ? params : undefined);
}

function upsertGame(game) {
  game = { ...game, title: cleanTitleName(game.title) };
  const result = prepare(`
    INSERT INTO games (title, game_id, content_id, size, ftp_path, last_scanned)
    VALUES (@title, @game_id, @content_id, @size, @ftp_path, @last_scanned)
    ON CONFLICT(game_id) DO UPDATE SET
      title        = CASE WHEN excluded.title != '' THEN excluded.title ELSE games.title END,
      content_id   = excluded.content_id,
      size         = excluded.size,
      ftp_path     = excluded.ftp_path,
      last_scanned = excluded.last_scanned
  `).run(game);
  const externalTitleId = String(game.game_id || '').trim().toUpperCase();
  const platform = externalTitleId.startsWith('CUSA') ? 'ps4' : /^PPS[AB]/.test(externalTitleId) ? 'ps5' : 'unknown';
  const canonical = {
    platform,
    titleId: externalTitleId,
    contentId: String(game.content_id || ''),
    name: String(game.title || externalTitleId),
  };
  runMutatingSqlWithParams(`
    INSERT INTO titles (platform, title_id, content_id, name, sort_name, metadata_source)
    SELECT @platform, @titleId, @contentId, @name, @name, 'legacy-transition'
     WHERE @titleId != ''
       AND NOT EXISTS (
         SELECT 1 FROM titles WHERE platform = @platform AND title_id = @titleId
       )
  `, canonical);
  runMutatingSqlWithParams(`
    UPDATE titles
       SET content_id = CASE WHEN @contentId != '' THEN @contentId ELSE content_id END,
           name = CASE WHEN @name != '' AND @name != @titleId THEN @name ELSE name END,
           sort_name = CASE WHEN @name != '' AND @name != @titleId THEN @name ELSE sort_name END,
           updated_at = datetime('now')
     WHERE platform = @platform AND title_id = @titleId
  `, canonical);
  return result;
}

function updateGame(game_id, fields) {
  const forbidden = Object.keys(fields || {}).filter(key => ['version', 'installed', 'backed_up'].includes(key));
  if (forbidden.length) throw new Error(`Legacy semantic fields are read-only: ${forbidden.join(', ')}. Record evidence instead.`);
  const allowed = new Set([
    'title', 'content_id', 'size', 'ftp_path', 'last_scanned',
    'porked_folder', 'porked_firmware', 'porked_at',
    'prospero_name', 'prospero_publisher', 'prospero_publisher_id', 'prospero_icon_url',
    'prospero_banner_url', 'prospero_cover_url', 'cover_source', 'cover_source_url', 'cover_fetched_at',
    'prospero_region', 'prospero_last_updated', 'prospero_patch_count',
    'prospero_fetched_at', 'prospero_patches', 'prospero_dlc', 'prospero_other_regions',
    'prospero_description', 'prospero_content_id', 'prospero_version', 'prospero_size',
    'metadata_failure_count', 'metadata_last_error', 'metadata_retry_at', 'metadata_source',
    'metadata_confidence', 'metadata_override',
  ]);
  const keys = Object.keys(fields || {});
  if (!keys.length) throw new Error('Geen gamevelden opgegeven.');
  // A scan writes titles, not legacy rows: project a catalogued title first, then refuse an unknown id.
  ensureMetadataGame(String(game_id || ''));
  if (!prepare('SELECT 1 AS found FROM games WHERE game_id = @game_id').get({ game_id })) {
    throw new Error(`Unknown game ${game_id}: nothing was updated.`);
  }
  const invalid = keys.filter(key => !allowed.has(key));
  if (invalid.length) throw new Error(`Niet-toegestane gamevelden: ${invalid.join(', ')}`);
  const cols = keys.map(k => `${k} = @${k}`).join(', ');
  return prepare(`UPDATE games SET ${cols} WHERE game_id = @game_id`).run({ ...fields, game_id });
}

function getGame(game_id) {
  return prepare(`
    SELECT g.*,
      (SELECT COUNT(*) FROM backups b WHERE b.game_id = g.game_id AND b.source = 'local') as backup_count,
      (SELECT SUM(b.size)  FROM backups b WHERE b.game_id = g.game_id AND b.source = 'local') as backup_size
    FROM games g WHERE g.game_id = @game_id
  `).get({ game_id });
}

let activeConsoleProfile = () => null;
function setActiveConsoleProfileProvider(provider) { activeConsoleProfile = provider; }

function getConsoleLocation(game_id) {
  const id = String(game_id || '').toUpperCase();
  const installs = prepare(`SELECT ci.id, ci.remote_location_key AS key, ci.install_state AS state,
        ci.last_seen_at AS lastSeenAt, ci.console_profile_id AS profileId
      FROM console_installs ci JOIN titles t ON t.id = ci.title_id
     WHERE UPPER(t.title_id) = @id`).all({ id });
  const saved = prepare('SELECT ftp_path FROM games WHERE UPPER(game_id) = @id').get({ id })?.ftp_path || '';
  return resolveConsoleLocation({ gameId: id, installs, saved, activeProfileId: activeConsoleProfile() });
}


// Project metadata only for already catalogued titles. This never observes an installation.
function ensureMetadataGame(game_id = null) {
  return prepare(`INSERT OR IGNORE INTO games (game_id, title)
    SELECT UPPER(title_id), name FROM titles
    WHERE (UPPER(title_id) GLOB 'CUSA[0-9][0-9][0-9][0-9][0-9]'
      OR UPPER(title_id) GLOB 'PPSA[0-9][0-9][0-9][0-9][0-9]'
      OR UPPER(title_id) GLOB 'PPSB[0-9][0-9][0-9][0-9][0-9]')
      AND (@game_id IS NULL OR UPPER(title_id) = @game_id) ORDER BY id`).run({ game_id });
}

function updateLocalGameArtwork(game_id, artwork) {
  return runInTransaction(() => {
    const rows = prepare('SELECT id, metadata_json FROM titles WHERE UPPER(title_id) = @game_id').all({ game_id });
    for (const row of rows) {
      let metadata; try { metadata = JSON.parse(row.metadata_json || '{}'); } catch (_) { metadata = {}; }
      // Only a real change is written; an unchanged scan leaves the row (and the database file) alone.
      let changed = metadata.localArtworkSource !== 'local-game-files';
      for (const kind of ['icon', 'cover', 'banner']) {
        const key = `local${kind[0].toUpperCase()}${kind.slice(1)}Url`;
        if (artwork[kind] && metadata[key] !== artwork[kind]) { metadata[key] = artwork[kind]; changed = true; }
      }
      if (!changed) continue;
      metadata.localArtworkSource = 'local-game-files'; metadata.localArtworkObservedAt = Date.now();
      prepare('UPDATE titles SET metadata_json = @metadata WHERE id = @id').run({ id: row.id, metadata: JSON.stringify(metadata) });
    }
  });
}

function persistCoverEvidence(game_id, data) {
  if (!data.coverSource) return;
  for (const row of prepare('SELECT id, metadata_json FROM titles WHERE UPPER(title_id)=@game_id').all({ game_id })) {
    let metadata; try { metadata = JSON.parse(row.metadata_json || '{}'); } catch (_) { metadata = {}; }
    metadata.coverEvidence = data.coverEvidence || { policy: data.coverSource, kind: 'unavailable', observedAt: data.coverFetchedAt || Date.now() };
    prepare('UPDATE titles SET metadata_json=@metadata WHERE id=@id').run({ id: row.id, metadata: JSON.stringify(metadata) });
  }
}

function updateGameCover(game_id, data) {
  return runInTransaction(() => {
    ensureMetadataGame(game_id);
    const result = prepare(`UPDATE games SET prospero_cover_url=@url, cover_source=@source,
      cover_source_url=@sourceUrl, cover_fetched_at=@seen WHERE game_id=@game_id`)
      .run({ game_id, url: data.coverUrl || null, source: data.coverSource || null, sourceUrl: data.coverSourceUrl || null, seen: data.coverFetchedAt || null });
    persistCoverEvidence(game_id, data);
    return result;
  });
}

function updateProsperoData(game_id, data) {
  return runInTransaction(() => {
    ensureMetadataGame(game_id);
  const patches     = data.patches || [];
  const latestPatch = patches.find(p => p.isLatest) || patches[patches.length - 1] || null;
  const requestedCoverSource = String(data.coverSource || '');
  const retiredCoverSource = requestedCoverSource === 'steamgriddb'
    || ['wikipedia', 'wikipedia-fallback', 'wikipedia-portrait-v2'].includes(requestedCoverSource);
  const retiredCoverLabel = requestedCoverSource === 'steamgriddb' ? 'steamgriddb-retired' : 'wikipedia-retired';
  const result = prepare(`
    UPDATE games SET
      title                  = CASE WHEN COALESCE(title, '') = '' AND COALESCE(@name, '') != '' THEN @name ELSE title END,
      -- "Patch Installer" is what the PS5 shows for a patch without its base game, not the title.
      prospero_name          = CASE WHEN LOWER(TRIM(@name)) = 'patch installer' AND TRIM(COALESCE(title, '')) != '' AND UPPER(TRIM(title)) != UPPER(game_id) AND LOWER(TRIM(title)) != 'patch installer' THEN title ELSE @name END,
      prospero_publisher     = @publisher,
      prospero_publisher_id  = @publisherId,
      prospero_icon_url      = CASE WHEN COALESCE(@iconUrl, '') != '' THEN @iconUrl ELSE prospero_icon_url END,
      prospero_banner_url    = CASE WHEN COALESCE(@bannerUrl, '') != '' THEN @bannerUrl ELSE prospero_banner_url END,
      prospero_cover_url     = CASE WHEN @retiredCoverSource = 1 OR @coverSource IN ('box-front-no-match-v1','box-front-no-match-v3','box-front-no-match-v4') THEN NULL WHEN COALESCE(@coverUrl, '') != '' THEN @coverUrl ELSE prospero_cover_url END,
      cover_source           = CASE WHEN @retiredCoverSource = 1 THEN @retiredCoverLabel WHEN COALESCE(@coverSource, '') != '' THEN @coverSource ELSE cover_source END,
      cover_source_url       = CASE WHEN @retiredCoverSource = 1 THEN NULL WHEN COALESCE(@coverSourceUrl, '') != '' THEN @coverSourceUrl ELSE cover_source_url END,
      cover_fetched_at       = @coverFetchedAt,
      prospero_region        = @region,
      prospero_last_updated  = @lastUpdated,
      prospero_patch_count   = @patchCount,
      prospero_fetched_at    = @fetchedAt,
      prospero_patches       = @patches,
      prospero_dlc           = @dlc,
      prospero_other_regions = @otherRegions,
      prospero_description   = @description,
      prospero_content_id    = @contentId,
      prospero_version       = @prosperoVersion,
      prospero_size          = @prosperoSize,
      metadata_failure_count = 0,
      metadata_last_error    = NULL,
      metadata_retry_at      = NULL,
      metadata_source        = 'online',
      metadata_confidence    = 'provider'
    WHERE game_id = @game_id
  `).run({
    game_id,
    name:            cleanTitleName(data.name),
    publisher:       data.publisher         || '',
    publisherId:     data.publisherId       || '',
    iconUrl:         data.iconUrl           || '',
    bannerUrl:       data.bannerUrl         || '',
    coverUrl:        retiredCoverSource ? '' : (data.coverUrl || ''),
    coverSource:     retiredCoverSource ? retiredCoverLabel : requestedCoverSource,
    coverSourceUrl:  retiredCoverSource ? '' : (data.coverSourceUrl || ''),
    coverFetchedAt:  retiredCoverSource || data.coverFetchedAt == null ? null : Number(data.coverFetchedAt),
    retiredCoverSource: retiredCoverSource ? 1 : 0,
    retiredCoverLabel,
    region:          data.region            || '',
    lastUpdated:     data.lastUpdated       || '',
    patchCount:      data.patchCount        || 0,
    fetchedAt:       data.fetchedAt         || Date.now(),
    patches:         JSON.stringify(patches),
    dlc:             JSON.stringify(data.additionalContent || []),
    otherRegions:    JSON.stringify(data.otherRegions      || []),
    description:     data.description       || '',
    contentId:       data.contentId         || '',
    prosperoVersion: latestPatch?.contentVer || '',
    prosperoSize:    latestPatch?.filesize   || '',
  });
  prepare(`UPDATE titles SET
    name = CASE WHEN COALESCE(@name, '') != '' THEN @name ELSE name END,
    sort_name = CASE WHEN COALESCE(@name, '') != '' THEN @name ELSE sort_name END,
    metadata_source = 'online', metadata_seen_at = @seen
    WHERE UPPER(title_id) = @game_id AND COALESCE(metadata_source, '') != 'manual'`)
    .run({ game_id, name: data.name || '', seen: data.fetchedAt || Date.now() });
  persistCoverEvidence(game_id, data);
  return result;
  });
}

function getProsperoAge(game_id) {
  const row = prepare('SELECT prospero_fetched_at FROM games WHERE game_id = @game_id').get({ game_id });
  if (!row || !row.prospero_fetched_at) return Infinity;
  return Date.now() - row.prospero_fetched_at;
}

// ── Backups ───────────────────────────────────────────────────────────────────
function listBackups(game_id = null) {
  if (game_id) {
    return prepare('SELECT * FROM backups WHERE game_id = @game_id ORDER BY created_at DESC').all({ game_id });
  }
  return prepare(`
    SELECT b.*, g.title, g.prospero_name FROM backups b
    LEFT JOIN games g ON b.game_id = g.game_id
    ORDER BY b.created_at DESC
  `).all();
}

function upsertBackup({ game_id, backup_path, size, backup_type, source = 'local' }) {
  return prepare(`
    INSERT INTO backups (game_id, backup_path, size, backup_type, source)
    VALUES (@game_id, @backup_path, @size, @backup_type, @source)
    ON CONFLICT(backup_path) DO UPDATE SET size = excluded.size, source = excluded.source
  `).run({ game_id, backup_path, size, backup_type, source });
}

function deleteBackup(id) {
  return prepare('DELETE FROM backups WHERE id = @id').run({ id });
}

// Remove any backup rows whose path ends with a known archive extension
function purgeArchiveBackups() {
  const exts = ['.rar', '.zip', '.7z', '.tar', '.gz', '.bz2', '.xz', '.zst', '.001', '.002', '.003'];
  const conds = exts.map(e => `backup_path LIKE '%${e}'`).join(' OR ');
  return prepare(`DELETE FROM backups WHERE ${conds}`).run();
}

function clearBackupsForGame(game_id) {
  return prepare('DELETE FROM backups WHERE game_id = @game_id').run({ game_id });
}

// Delete backup rows whose path is under folderRoot but NOT in keepPaths.
// Returns the number of rows deleted so the caller can log it.
function deleteStaleBackupsInFolder(folderRoot, keepPaths) {
  const all = prepare('SELECT id, backup_path FROM backups').all();
  const toDelete = all.filter(
    b => b.backup_path.startsWith(folderRoot) && !keepPaths.has(b.backup_path)
  );
  for (const b of toDelete) {
    prepare('DELETE FROM backups WHERE id = @id').run({ id: b.id });
  }
  if (toDelete.length > 0) save();
  return toDelete.length;
}

// Set backed_up = 0 for any game that no longer has any backup row.
function syncBackedUpFlags() {
  return { changes: 0, derivedFrom: 'local_copies' };
}

// Remove game rows that have no backup entries and no firmware folder links.
// First, clear stale installed/ftp_path flags on games that have nothing left
// locally — this prevents orphan FTP-only ghosts from persisting when the PS5
// is disconnected.  Then delete the now-fully-orphaned rows.
function pruneOrphanScanGames() {
  // Clear stale PS5 flags on games with no backups and no firmware links so
  // they don't survive the DELETE below purely on a stale installed flag.
  return { changes: 0, retainedForCatalogIdentity: true };
}

// Local library volumes that still hold copies Chimera counts as present, for the mount health check.
function libraryVolumesInUse() {
  return prepare("SELECT sv.id AS volumeId, sv.mount_path AS mountPath, COUNT(*) AS copies FROM local_copies lc JOIN storage_volumes sv ON sv.id=lc.volume_id LEFT JOIN storage_devices sd ON sd.id=sv.device_id WHERE lc.availability_state = 'available' AND COALESCE(sd.scope, '')<>'console' AND COALESCE(sv.mount_path, '')<>'' GROUP BY sv.id, sv.mount_path").all();
}

// Titles with a present copy in the library (not on the console): the library copy is the backup.
function titlesWithLibraryCopy() {
  return prepare("SELECT DISTINCT t.title_id AS gameId FROM local_copies lc JOIN titles t ON t.id=lc.title_id JOIN storage_volumes sv ON sv.id=lc.volume_id LEFT JOIN storage_devices sd ON sd.id=sv.device_id WHERE lc.availability_state = 'available' AND COALESCE(sd.scope, '')<>'console' AND t.title_id IS NOT NULL").all().map(row => row.gameId);
}

// ── Stats ─────────────────────────────────────────────────────────────────────
// The same titles My games counts: games only, without apps, media or Chimera's own control
// packages. Home showed 55 games while My games showed 37 (2026-11-14).
function getStats() {
  const { gameOnlySql } = require('./services/library-title-classification');
  const { INTERNAL_LIBRARY_CONTROL_IDS } = require('./services/ps5-fpkg-control-taxonomy');
  const games = `t.title_id NOT IN (${INTERNAL_LIBRARY_CONTROL_IDS.map(id => `'${id}'`).join(',')}) AND ${gameOnlySql({ id: 't.title_id', names: ['t.name', 'g.title', 'g.prospero_name'] })}`;
  // Like My games, leave out titles whose every copy and install is gone (2026-12-09: Home said 86, My games 69).
  const { NOT_GONE_SQL } = require('./services/v3-library-service');
  const titles = `FROM titles t LEFT JOIN games g ON UPPER(g.game_id)=UPPER(t.title_id) WHERE ${games} AND ${NOT_GONE_SQL}`;
  const backupCopies = `FROM local_copies lc JOIN titles t ON t.id=lc.title_id LEFT JOIN games g ON UPPER(g.game_id)=UPPER(t.title_id) LEFT JOIN storage_volumes sv ON sv.id=lc.volume_id LEFT JOIN storage_devices sd ON sd.id=sv.device_id WHERE lc.availability_state NOT IN ('stale', 'missing', 'absent') AND COALESCE(sd.scope, '')<>'console' AND ${games}`;
  return {
    totalGames:   prepare(`SELECT COUNT(*) as c ${titles}`).get()?.c ?? 0,
    installed:    prepare(`SELECT COUNT(DISTINCT ci.title_id) as c FROM console_installs ci JOIN titles t ON t.id=ci.title_id LEFT JOIN games g ON UPPER(g.game_id)=UPPER(t.title_id) LEFT JOIN storage_volumes sv ON sv.id=ci.volume_id LEFT JOIN storage_devices sd ON sd.id=sv.device_id WHERE ci.install_state = 'observed' AND COALESCE(sd.availability_state, '') <> 'unavailable' AND ${games}`).get()?.c ?? 0,
    // A copy that lives on the PS5 itself is not a backup.
    backedUp:     prepare(`SELECT COUNT(DISTINCT lc.title_id) as c ${backupCopies}`).get()?.c ?? 0,
    totalBackups: prepare(`SELECT COUNT(*) as c ${backupCopies}`).get()?.c ?? 0,
  };
}

// ── DB Viewer ─────────────────────────────────────────────────────────────────
function runQuery(sql) {
  const safeSql = assertReadOnlySql(sql);
  const statement = db.prepare(safeSql);
  const rows = [];
  const maxRows = 2_000;
  const read = rowReader(statement);
  try {
    while (statement.step()) {
      if (rows.length >= maxRows) throw new Error(`De query levert meer dan ${maxRows} rijen op. Voeg een LIMIT of specifieker filter toe.`);
      rows.push(read());
    }
    return rows;
  } finally {
    statement.free();
  }
}

// Scans walk every copy or install of a volume or console profile; the 2,000-row cap above guards
// interactive db:query use and would abort scans of larger libraries partway through.
function runInternalQuery(sql) {
  const statement = db.prepare(assertReadOnlySql(sql));
  const rows = []; const read = rowReader(statement);
  try {
    while (statement.step()) rows.push(read());
    return rows;
  } finally {
    statement.free();
  }
}

function runReadOnlySqlWithParams(sql, params = {}) {
  const safeSql = assertReadOnlySql(sql);
  const statement = prepare(safeSql);
  const rows = statement.all(params);
  const maxRows = 2_000;
  if (rows.length > maxRows) throw new Error(`De query levert meer dan ${maxRows} rijen op. Voeg een LIMIT of specifieker filter toe.`);
  return rows;
}

function checkForeignKeys() {
  return prepare('PRAGMA foreign_key_check').all();
}

function runMutatingSql(sql) {
  return prepare(sql).run();
}

function runMutatingSqlWithParams(sql, params = {}) {
  return prepare(sql).run(params);
}

function runInTransaction(fn) {
  db.run('BEGIN;');
  _transactionDepth++;
  try {
    const result = fn();
    db.run('COMMIT;');
    return result;
  } catch (error) {
    try {
      db.run('ROLLBACK;');
    } catch (_) {}
    throw error;
  } finally {
    _transactionDepth--;
  }
}

// ── Export ────────────────────────────────────────────────────────────────────
function exportSql() {
  const tables = ['games', 'backups'];
  let out = `-- Chimera Export  ${new Date().toISOString()}\n\n`;

  for (const table of tables) {
    const info = prepare(`PRAGMA table_info(${table})`).all();
    const cols = info.map(c => c.name);
    const rows = prepare(`SELECT * FROM ${table}`).all();

    out += `-- ${table}\n`;
    for (const row of rows) {
      const vals = cols.map(c => {
        const v = row[c];
        return v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`;
      }).join(', ');
      out += `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${vals});\n`;
    }
    out += '\n';
  }
  return out;
}

function exportCsv(table) {
  // Guard against injection via the table name — only allow tables that exist.
  const known = prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map(r => r.name);
  if (!known.includes(table)) throw new Error(`Unknown table: ${table}`);
  const rows = prepare(`SELECT * FROM ${table}`).all();
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  return [
    headers.join(','),
    ...rows.map(r => headers.map(h => `"${(r[h] ?? '').toString().replace(/"/g, '""')}"`).join(',')),
  ].join('\n');
}

// ── Backpork folders ──────────────────────────────────────────────────────────
function listBackporkFolders() {
  return prepare(`
    SELECT bf.*, COUNT(gf.game_id) as game_count
    FROM backpork_folders bf
    LEFT JOIN game_firmware gf ON gf.folder_name = bf.name
    GROUP BY bf.id
    ORDER BY bf.name ASC
  `).all();
}

function addBackporkFolder(name, folderPath) {
  return prepare(`
    INSERT INTO backpork_folders (name, path) VALUES (@name, @path)
    ON CONFLICT(path) DO UPDATE SET name = excluded.name
  `).run({ name, path: folderPath });
}

function removeBackporkFolder(id) {
  const folder = prepare('SELECT name FROM backpork_folders WHERE id = @id').get({ id });
  if (folder) prepare('DELETE FROM game_firmware WHERE folder_name = @name').run({ name: folder.name });
  return prepare('DELETE FROM backpork_folders WHERE id = @id').run({ id });
}

// Minimal upsert — only creates the row if missing; never overwrites FTP-scanned data
function upsertGameMinimal(game_id) {
  return prepare(`
    INSERT INTO games (game_id, title, last_scanned)
    VALUES (@game_id, '', datetime('now'))
    ON CONFLICT(game_id) DO UPDATE SET last_scanned = excluded.last_scanned
  `).run({ game_id });
}

function markConsoleInstallAbsent(game_id, remote_location_key = '') {
  // Callers pass the raw FTP path; the console scan reconciler stores legacy:<normalized path>.
  const raw = String(remote_location_key || '');
  const normalized = raw.replace(/\\/g, '/').replace(/\/+$/g, '');
  return runMutatingSqlWithParams(`UPDATE console_installs SET install_state = 'absent', updated_at = datetime('now')
    WHERE title_id IN (SELECT id FROM titles WHERE UPPER(title_id) = UPPER(@gameId))
      AND (@remoteLocationKey = '' OR remote_location_key IN (@remoteLocationKey, @normalizedKey, @legacyKey))`,
  { gameId: String(game_id || ''), remoteLocationKey: raw, normalizedKey: normalized, legacyKey: `legacy:${normalized}` });
}
function semanticEvidence() {
  const { createSemanticEvidenceService } = require('./services/semantic-evidence-service');
  return createSemanticEvidenceService({ runQuery, runMutatingSqlWithParams });
}
function recordSemanticEvidence(input) { return semanticEvidence().record(input); }
function listSemanticEvidence(input) { return semanticEvidence().list(input); }
function getLegacySemanticDiagnostics() { return semanticEvidence().diagnostics(); }

function setGameFirmwareLabel(game_id, folder_name) {
  return prepare(`
    INSERT OR IGNORE INTO game_firmware (game_id, folder_name) VALUES (@game_id, @folder_name)
  `).run({ game_id, folder_name });
}

// Remove firmware label entries for games no longer found in a specific folder.
// keepGameIds is a Set of game_ids that were found during the current scan.
function pruneGameFirmwareForFolder(folder_name, keepGameIds) {
  const rows = prepare('SELECT game_id FROM game_firmware WHERE folder_name = @folder_name').all({ folder_name });
  let removed = 0;
  for (const r of rows) {
    if (!keepGameIds.has(r.game_id)) {
      prepare('DELETE FROM game_firmware WHERE game_id = @game_id AND folder_name = @folder_name')
        .run({ game_id: r.game_id, folder_name });
      removed++;
    }
  }
  if (removed > 0) save();
  return removed;
}

function listFirmwareLabels() {
  return prepare('SELECT DISTINCT folder_name FROM game_firmware ORDER BY folder_name ASC').all()
    .map(r => r.folder_name);
}

// Returns all games in a specific backpork firmware folder, with game data
function listGamesForFolder(folder_name) {
  return prepare(`
    SELECT g.*,
      (SELECT COUNT(*) FROM backups b WHERE b.game_id = g.game_id AND b.source = 'local') as backup_count
    FROM games g
    JOIN game_firmware gf ON gf.game_id = g.game_id
    WHERE gf.folder_name = @folder_name
    ORDER BY COALESCE(g.prospero_name, g.title, g.game_id) ASC
  `).all({ folder_name });
}

// Returns firmware folder entries for a specific game (for Manage tab backpork list).
// game_path is the game-specific subfolder within the backpork folder.
function getGameBackporkEntries(game_id) {
  return prepare(`
    SELECT gf.folder_name,
           bf.path AS folder_path,
           b.backup_path AS game_path
    FROM game_firmware gf
    JOIN backpork_folders bf ON bf.name = gf.folder_name
    LEFT JOIN backups b
           ON b.game_id = @game_id
          AND b.source = 'backpork'
          AND b.backup_path LIKE bf.path || '%'
    WHERE gf.game_id = @game_id
    ORDER BY gf.folder_name ASC
  `).all({ game_id });
}

function setGamePorked(game_id, firmware_label) {
  return prepare(`
    UPDATE games SET porked_firmware = @firmware_label, porked_at = datetime('now')
    WHERE game_id = @game_id
  `).run({ game_id, firmware_label });
}

// ── Payload Sources ───────────────────────────────────────────────────────────
function listPayloadSources() {
  return prepare('SELECT * FROM payload_sources ORDER BY name ASC').all();
}

function addPayloadSource({ name, github_url, category = 'other', description = '', homepage = '', trust = 'custom', built_in = 0, auto_update = 0 }) {
  return prepare(`
    INSERT INTO payload_sources (name, github_url, category, description, homepage, trust, built_in, auto_update)
    VALUES (@name, @github_url, @category, @description, @homepage, @trust, @built_in, @auto_update)
  `).run({ name, github_url, category, description, homepage, trust, built_in, auto_update });
}

function upsertPayloadSource(source) {
  return prepare(`
    INSERT INTO payload_sources (name, github_url, category, description, homepage, trust, built_in, auto_update)
    VALUES (@name, @github_url, @category, @description, @homepage, @trust, @built_in, @auto_update)
    ON CONFLICT(github_url) DO UPDATE SET
      name = CASE WHEN payload_sources.built_in = 1 THEN excluded.name ELSE payload_sources.name END,
      category = CASE WHEN payload_sources.built_in = 1 THEN excluded.category ELSE payload_sources.category END,
      description = CASE WHEN payload_sources.built_in = 1 THEN excluded.description ELSE payload_sources.description END,
      homepage = CASE WHEN payload_sources.built_in = 1 THEN excluded.homepage ELSE payload_sources.homepage END,
      trust = CASE WHEN payload_sources.built_in = 1 THEN excluded.trust ELSE payload_sources.trust END,
      built_in = MAX(payload_sources.built_in, excluded.built_in)
  `).run({
    name: source.name, github_url: source.github_url, category: source.category || 'other',
    description: source.description || '', homepage: source.homepage || source.github_url,
    trust: source.trust || 'custom', built_in: source.built_in ? 1 : 0,
    auto_update: source.auto_update ? 1 : 0,
  });
}

function removePayloadSource(id) {
  return prepare('DELETE FROM payload_sources WHERE id = @id').run({ id });
}

function togglePayloadSource(id) {
  return prepare('UPDATE payload_sources SET enabled = NOT enabled WHERE id = @id').run({ id });
}

function updatePayloadSourceChecked(id, tag, error = null) {
  return prepare(`
    UPDATE payload_sources SET last_checked = @now, latest_tag = COALESCE(@tag, latest_tag), last_error = @error WHERE id = @id
  `).run({ id, now: Date.now(), tag, error: error ? String(error).slice(0, 500) : null });
}

function updatePayloadSourceError(id, error) {
  return prepare(`UPDATE payload_sources SET last_error = @error WHERE id = @id`)
    .run({ id, error: String(error || '').slice(0, 500) });
}

function upsertPayloadFile({ source_id, asset_name, asset_url, remote_hash, version, asset_size = null, published_at = null, download_count = null, content_type = null, release_url = null }) {
  return prepare(`
    INSERT INTO payload_files (source_id, asset_name, asset_url, remote_hash, version, asset_size, published_at, download_count, content_type, release_url)
    VALUES (@source_id, @asset_name, @asset_url, @remote_hash, @version, @asset_size, @published_at, @download_count, @content_type, @release_url)
    ON CONFLICT(source_id, asset_name) DO UPDATE SET
      asset_url   = excluded.asset_url,
      remote_hash = excluded.remote_hash,
      version     = excluded.version,
      asset_size = excluded.asset_size,
      published_at = excluded.published_at,
      download_count = excluded.download_count,
      content_type = excluded.content_type,
      release_url = excluded.release_url
  `).run({ source_id, asset_name, asset_url: asset_url ?? null, remote_hash: remote_hash ?? null, version: version ?? null, asset_size, published_at, download_count, content_type, release_url });
}

function updatePayloadFileLocal({ source_id, asset_name, local_path, local_hash, local_size, version }) {
  return prepare(`
    UPDATE payload_files SET
      local_path    = @local_path,
      local_hash    = @local_hash,
      local_size    = @local_size,
      local_version = @version,
      downloaded_at = @now
    WHERE source_id = @source_id AND asset_name = @asset_name
  `).run({ source_id, asset_name, local_path: local_path ?? null, local_hash: local_hash ?? null, local_size: local_size ?? null, version: version ?? null, now: Date.now() });
}

function getPayloadFiles(source_id) {
  return prepare('SELECT * FROM payload_files WHERE source_id = @source_id ORDER BY asset_name ASC').all({ source_id });
}

function getPayloadCatalog() {
  const sources = listPayloadSources();
  const files = prepare(`
    SELECT f.*, s.name AS source_name, s.category, s.trust, s.homepage, s.enabled
    FROM payload_files f JOIN payload_sources s ON s.id = f.source_id
    ORDER BY s.name COLLATE NOCASE, f.asset_name COLLATE NOCASE
  `).all();
  return {
    sources,
    files,
    stats: {
      sources: sources.length,
      enabledSources: sources.filter(source => source.enabled).length,
      available: files.length,
      downloaded: files.filter(file => file.local_path).length,
      updates: files.filter(file => file.local_hash && ((file.remote_hash && file.local_hash !== file.remote_hash) || (file.local_version && file.version && file.local_version !== file.version))).length,
      verified: files.filter(file => file.remote_hash).length,
    },
  };
}

function deletePayloadFile(id) {
  return prepare('DELETE FROM payload_files WHERE id = @id').run({ id });
}

// ── Game hashes ───────────────────────────────────────────────────────────────
function addGameHash({ game_id, file_hash, file_size, backup_path, hash_type = 'game', firmware_label = null, verified = 1 }) {
  return prepare(`
    INSERT INTO game_hashes (game_id, file_hash, file_size, backup_path, hash_type, firmware_label, verified)
    VALUES (@game_id, @file_hash, @file_size, @backup_path, @hash_type, @firmware_label, @verified)
    ON CONFLICT(backup_path) DO UPDATE SET
      file_hash      = excluded.file_hash,
      file_size      = excluded.file_size,
      hash_type      = excluded.hash_type,
      firmware_label = excluded.firmware_label,
      verified       = excluded.verified,
      hashed_at      = datetime('now')
  `).run({ game_id, file_hash, file_size, backup_path, hash_type, firmware_label, verified });
}

// Return the firmware folder name for a given backup path (for backpork hashes).
function getBackporkFirmwareLabel(backup_path) {
  const row = prepare(`
    SELECT name FROM backpork_folders
    WHERE @path LIKE path || '%'
    ORDER BY LENGTH(path) DESC LIMIT 1
  `).get({ path: backup_path });
  return row?.name ?? null;
}

function getGameHashes(game_id) {
  return prepare('SELECT * FROM game_hashes WHERE game_id = @game_id ORDER BY hashed_at DESC').all({ game_id });
}

function exportAllHashes() {
  // backup_path is intentionally excluded — it's a local filesystem path
  // and carries no meaning for community hash sharing.
  return prepare(
    'SELECT game_id, file_hash, file_size FROM game_hashes WHERE verified = 1 ORDER BY game_id'
  ).all();
}

// All hashed rows (lightweight — includes type/label fields for summary).
function getAllGameHashes() {
  return prepare('SELECT game_id, file_hash, hash_type, firmware_label FROM game_hashes WHERE verified = 1').all();
}

// Quick count of verified hashes.
function getHashCount() {
  return prepare('SELECT COUNT(*) as c FROM game_hashes WHERE verified = 1').get()?.c ?? 0;
}

function resetAllProsperoFetchedAt() {
  prepare('UPDATE games SET prospero_fetched_at = NULL').run();
  save();
  return prepare('SELECT game_id FROM games').all().map(r => r.game_id);
}

// ── Cheats ────────────────────────────────────────────────────────────────────
function upsertCheatFile(filename, cusaId, version, title, dataJson) {
  prepare(`
    INSERT INTO cheat_files (filename, cusa_id, version, title, data, cached_at)
    VALUES (@filename, @cusa_id, @version, @title, @data, datetime('now'))
    ON CONFLICT(filename) DO UPDATE SET
      title     = excluded.title,
      data      = excluded.data,
      cached_at = excluded.cached_at
  `).run({ filename, cusa_id: cusaId, version, title, data: dataJson });
}

function getCheatFiles(cusaId) {
  return prepare(`SELECT filename, cusa_id, version, title, data, cached_at
                  FROM cheat_files WHERE cusa_id = @cusa_id ORDER BY version`
  ).all({ cusa_id: cusaId });
}

function searchCheats(query) {
  const q = `%${query}%`;
  return prepare(`
    SELECT filename, cusa_id, version, title,
           (SELECT COUNT(*) FROM cheat_files c2 WHERE c2.cusa_id = cf.cusa_id) as file_count
    FROM cheat_files cf
    WHERE cf.title LIKE @q OR cf.cusa_id LIKE @q
    GROUP BY cf.cusa_id
    ORDER BY cf.title ASC
    LIMIT 200
  `).all({ q });
}

function listAllCheatsGrouped() {
  return prepare(`
    SELECT cusa_id, title, COUNT(*) as file_count
    FROM cheat_files
    GROUP BY cusa_id
    ORDER BY title ASC
  `).all({});
}

function listCachedFilenames() {
  return prepare('SELECT filename FROM cheat_files').all({}).map(r => r.filename);
}

function markMetadataFailure(game_id, error, retry_at) {
  ensureMetadataGame(game_id);
  return prepare(`
    UPDATE games SET
      metadata_failure_count = COALESCE(metadata_failure_count, 0) + 1,
      metadata_last_error = @error,
      metadata_retry_at = @retry_at
    WHERE game_id = @game_id
  `).run({ game_id, error: String(error || '').slice(0, 500), retry_at });
}

function getGamesDueMetadata({ now = Date.now(), maxAgeMs = 7 * 24 * 60 * 60 * 1000 } = {}) {
  const gameOnly = require('./services/library-title-classification').gameOnlySql({ id: 'game_id', names: ['title', 'prospero_name'] });
  return prepare(`
    SELECT * FROM games
    WHERE (${gameOnly}) AND (metadata_retry_at IS NULL OR metadata_retry_at <= @now)
      AND (
        prospero_fetched_at IS NULL OR
        prospero_fetched_at <= @stale OR
        cover_fetched_at IS NULL OR
        cover_fetched_at <= @stale OR
        COALESCE(cover_source, '') NOT IN ('launchbox-box-front-v1', 'launchbox-community-box-front-v1', 'box-front-no-match-v4') OR
        COALESCE(prospero_name, '') = ''
      )
    ORDER BY COALESCE(metadata_retry_at, 0) ASC, COALESCE(prospero_fetched_at, 0) ASC
  `).all({ now, stale: now - maxAgeMs });
}

function getGameCatalogHealth() {
  const gameOnly = require('./services/library-title-classification').gameOnlySql({ id: 'game_id', names: ['title', 'prospero_name'] });
  const controlIds=require('./services/ps5-fpkg-control-taxonomy').INTERNAL_LIBRARY_CONTROL_IDS.map(id=>`'${id}'`).join(',');
  // A game whose every copy and install is gone is not in My games, so it is not counted here either.
  const { NOT_GONE_SQL } = require('./services/v3-library-service');
  const row = prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN COALESCE(prospero_name, '') != '' AND COALESCE(prospero_cover_url, '') != '' THEN 1 ELSE 0 END) AS complete,
      SUM(CASE WHEN COALESCE(prospero_name, '') = '' THEN 1 ELSE 0 END) AS missing_metadata,
      SUM(CASE WHEN COALESCE(prospero_cover_url, '') = '' THEN 1 ELSE 0 END) AS missing_artwork,
      SUM(CASE WHEN COALESCE(metadata_failure_count, 0) > 0 THEN 1 ELSE 0 END) AS retrying,
      MAX(prospero_fetched_at) AS last_enriched
    FROM games WHERE game_id NOT IN (${controlIds}) AND (${gameOnly})
      AND NOT EXISTS (SELECT 1 FROM titles t WHERE UPPER(t.title_id)=UPPER(games.game_id) AND NOT ${NOT_GONE_SQL})
  `).get();
  return Object.fromEntries(Object.entries(row || {}).map(([key, value]) => [key, value ?? 0]));
}

function listCachedCheatEntries() {
  return prepare('SELECT filename, cached_at FROM cheat_files').all({});
}

function deleteCheatFilesNotIn(filenames) {
  const keep = new Set((filenames || []).map(String));
  let deleted = 0;
  for (const row of prepare('SELECT id, filename FROM cheat_files').all({})) {
    if (keep.has(row.filename)) continue;
    prepare('DELETE FROM cheat_files WHERE id = @id').run({ id: row.id });
    deleted += 1;
  }
  return deleted;
}

function getAllCheatFilesWithData() {
  return prepare('SELECT filename, data FROM cheat_files ORDER BY filename').all({});
}

function getCheatStats() {
  const row = prepare('SELECT COUNT(*) as files, COUNT(DISTINCT cusa_id) as games FROM cheat_files').get({});
  return row || { files: 0, games: 0 };
}

function getUnmatchedCheats() {
  return prepare(`SELECT filename, cusa_id, version, title, cached_at
                  FROM cheat_files
                  WHERE cusa_id IS NULL OR cusa_id = ''
                  ORDER BY title ASC`).all({});
}

function assignCheatCusaId(filename, cusaId) {
  prepare(`UPDATE cheat_files SET cusa_id = @cusa_id WHERE filename = @filename`)
    .run({ filename, cusa_id: cusaId.trim().toUpperCase() });
  save();
}

function getGamesMissingIconUrl() {
  return prepare(`SELECT game_id FROM games WHERE game_id != '' AND (prospero_icon_url IS NULL OR prospero_icon_url = '')`).all().map(r => r.game_id);
}

function clearHashes() {
  db.run('DELETE FROM game_hashes');
  save();
}

function clearAll() {
  db.run('DELETE FROM cheat_files');
  db.run('DELETE FROM payload_files');
  db.run('DELETE FROM payload_sources');
  db.run('DELETE FROM game_hashes');
  db.run('DELETE FROM game_firmware');
  db.run('DELETE FROM backpork_folders');
  db.run('DELETE FROM backups');
  db.run('DELETE FROM games');
  save();
}

/**
 * Selectively clear specific categories of data.
 * @param {Object} opts
 * @param {boolean} opts.games    - Clear games table
 * @param {boolean} opts.backups  - Clear backups table
 * @param {boolean} opts.hashes   - Clear game_hashes table
 * @param {boolean} opts.backporks - Clear backpork_folders + game_firmware tables
 * @param {boolean} opts.payloads - Clear payload_sources + payload_files tables
 * @param {boolean} opts.cheats   - Clear cheat_files table
 */
function clearSelective(opts = {}) {
  if (opts.cheats)    db.run('DELETE FROM cheat_files');
  if (opts.payloads) {
    db.run('DELETE FROM payload_files');
    db.run('DELETE FROM payload_sources');
  }
  if (opts.hashes)    db.run('DELETE FROM game_hashes');
  if (opts.backporks) {
    db.run('DELETE FROM game_firmware');
    db.run('DELETE FROM backpork_folders');
  }
  if (opts.backups)   db.run('DELETE FROM backups');
  if (opts.games) {
    // Clearing games also clears backup records so games don't reappear
    // on the next rescan (upsertGameMinimal would otherwise recreate them
    // from the orphaned backup rows that pointed to the same folders).
    db.run('DELETE FROM backups');
    db.run('DELETE FROM game_hashes');
    db.run('DELETE FROM game_firmware');
    db.run('DELETE FROM games');
  }
  save();
}

/**
 * Delete specific rows by id from an allowed table.
 * @param {string} table - One of 'games', 'backups', 'game_hashes'
 * @param {number[]} ids - Array of row ids to delete
 * @returns {number} Number of rows deleted
 */
function deleteRows(table, ids) {
  const allowed = ['games', 'backups', 'game_hashes'];
  if (!allowed.includes(table)) throw new Error(`Cannot delete from table: ${table}`);
  if (!ids || !ids.length) return 0;
  // sql.js doesn't support array params, so use IN with placeholders
  const placeholders = ids.map(() => '?').join(',');
  const stmt = db.prepare(`DELETE FROM ${table} WHERE id IN (${placeholders})`);
  stmt.bind(ids);
  stmt.step();
  stmt.free();
  const deleted = db.getRowsModified();
  // If we deleted games, also clean up related backups/hashes/firmware for those game_ids
  if (table === 'games' && ids.length) {
    // Get game_ids we just deleted — they're gone, so clean up by orphan check
    db.run(`DELETE FROM backups WHERE game_id NOT IN (SELECT game_id FROM games WHERE game_id != '')`);
    db.run(`DELETE FROM game_hashes WHERE game_id NOT IN (SELECT game_id FROM games WHERE game_id != '')`);
    db.run(`DELETE FROM game_firmware WHERE game_id NOT IN (SELECT game_id FROM games WHERE game_id != '')`);
  }
  save();
  return deleted;
}

function close() {
  // Pending flush and retry timers belong to this database; saveNow() writes what they would have.
  if (_bulkFlushTimer) { clearTimeout(_bulkFlushTimer); _bulkFlushTimer = null; }
  if (_retryTimer) { clearTimeout(_retryTimer); _retryTimer = null; }
  if (db) { saveNow(); db.close(); }
}

// ── Auto-Backpork Generator helpers ───────────────────────────────────────────

/** Games that have at least one local folder backup (usable as backpork source).
 *  Returns exactly one row per game using the most recently added backup path. */
function listGamesWithLocalFolder() {
  return prepare(`
    SELECT g.game_id, g.title, g.prospero_name, g.prospero_icon_url,
           b.backup_path
      FROM games g
      JOIN backups b ON b.rowid = (
        SELECT MAX(b2.rowid) FROM backups b2
         WHERE b2.game_id = g.game_id
           AND b2.source = 'local'
           AND b2.backup_type = 'folder'
      )
     ORDER BY COALESCE(g.prospero_name, g.title, g.game_id)
  `).all();
}

/**
 * Set of game_ids that already have a backpork for the given firmware label.
 * Pass null/'' to return all game_ids that have ANY backpork.
 */
function gameIdsWithBackporkForFw(firmwareLabel) {
  if (firmwareLabel) {
    return new Set(
      prepare('SELECT DISTINCT game_id FROM game_firmware WHERE folder_name = @fw')
        .all({ fw: firmwareLabel }).map(r => r.game_id)
    );
  }
  return new Set(
    prepare("SELECT DISTINCT game_id FROM backups WHERE source = 'backpork'")
      .all().map(r => r.game_id)
  );
}

function startAutomationRun({ task_id, trigger = 'manual', started_at = Date.now() }) {
  prepare(`
    INSERT INTO automation_runs (task_id, trigger, status, started_at)
    VALUES (@task_id, @trigger, 'running', @started_at)
  `).run({ task_id, trigger, started_at });
  const id = Number(prepare('SELECT last_insert_rowid() AS id').get()?.id || 0);
  // The run history keeps 90 days, and always the newest 500 runs; it used to grow forever.
  prepare(`
    DELETE FROM automation_runs
     WHERE started_at < @cutoff AND status != 'running'
       AND id NOT IN (SELECT id FROM automation_runs ORDER BY id DESC LIMIT 500)
  `).run({ cutoff: Number(started_at) - AUTOMATION_RUN_KEEP_MS });
  return id;
}
const AUTOMATION_RUN_KEEP_MS = 90 * 24 * 60 * 60 * 1000;

function finishAutomationRun(id, { status, summary = null, error = null, finished_at = Date.now() }) {
  const row = prepare('SELECT started_at FROM automation_runs WHERE id = @id').get({ id });
  if (!row) return false;
  prepare(`
    UPDATE automation_runs
       SET status = @status,
           finished_at = @finished_at,
           duration_ms = @duration_ms,
           summary = @summary,
           error = @error
     WHERE id = @id
  `).run({
    id,
    status,
    finished_at,
    duration_ms: Math.max(0, finished_at - Number(row.started_at || finished_at)),
    summary,
    error,
  });
  return true;
}

// A run that was still "running" when Chimera stopped never finishes by itself; at start it is marked
// interrupted so it no longer shows as the latest run and can be pruned (2026-11-20).
function interruptRunningAutomationRuns(finished_at = Date.now()) {
  const running = prepare("SELECT id FROM automation_runs WHERE status = 'running'").all();
  for (const row of running) finishAutomationRun(row.id, { status: 'interrupted', error: 'Chimera restarted during this run.', finished_at });
  return running.length;
}

function listAutomationRuns(limit = 100) {
  const safeLimit = Math.min(500, Math.max(1, Number(limit) || 100));
  return prepare(`
    SELECT * FROM automation_runs
     ORDER BY started_at DESC, id DESC
     LIMIT ${safeLimit}
  `).all();
}

function exportDatabaseBuffer() {
  if (!db) throw new Error('Database is niet geopend.');
  return Buffer.from(exportDatabase());
}

function restoreDatabaseBuffer(buffer) {
  if (!SQLRuntime) throw new Error('Database-runtime is niet geïnitialiseerd.');
  // A running scan keeps writing row IDs of the current database; swapping underneath it mixes both.
  if (_bulkDepth > 0) throw new Error('A scan is writing the database; wait until it finishes before restoring.');
  const input = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!input.length || input.length > 512 * 1024 * 1024) throw new Error('Ongeldige snapshotdatabase.');
  const candidate = new SQLRuntime.Database(input);
  try {
    const integrity = candidate.exec('PRAGMA integrity_check;')?.[0]?.values?.[0]?.[0];
    if (integrity !== 'ok') throw new Error(`Database-integriteitscontrole: ${integrity || 'mislukt'}`);
    const tables = candidate.exec("SELECT name FROM sqlite_master WHERE type='table'")?.[0]?.values?.flat() || [];
    if (!tables.includes('games') || !tables.includes('automation_runs')) throw new Error('Snapshot mist verplichte Chimera-tabellen.');
    const knownVersion = Math.max(...loadMigrations().map(migration => migration.version));
    const snapshotVersion = Number(candidate.exec(`SELECT MAX(version) FROM ${migrationTableName}`)?.[0]?.values?.[0]?.[0] || 0);
    if (snapshotVersion > knownVersion) throw new Error(`This snapshot was created by a newer Chimera (schema ${snapshotVersion}); update Chimera before restoring it.`);
    candidate.run('PRAGMA foreign_keys = ON;');
    const restored = candidate.export();
    candidate.run('PRAGMA foreign_keys = ON;');
    atomicDatabaseWrite(restored);
    const previous = db;
    db = candidate;
    try { previous?.close(); } catch (_) {}
    // Older snapshots are brought up to the current schema exactly like a normal startup.
    runMigrations();
    saveNow();
    return { ok: true, bytes: restored.length, schemaVersion: snapshotVersion };
  } catch (error) {
    try { candidate.close(); } catch (_) {}
    throw error;
  }
}

function compatibilityRepository() {
  if (!db) throw new Error('Database is not initialized.');
  return require('./services/compatibility-provider-service').createSqliteCompatibilityRepository({ db });
}

// The repository writes through the raw sql.js handle, which never schedules a flush itself.
function saveCompatibilitySnapshot(snapshot) { const result = compatibilityRepository().save(snapshot); saveNow(); return result; }
function getCompatibilitySnapshot(providerId) { return compatibilityRepository().latest(providerId); }
function listCompatibilitySnapshots() { return compatibilityRepository().list(); }
function listCompatibilityHistory(input) { return compatibilityRepository().history(input); }
function getCompatibilityRevision(providerId,id) { return compatibilityRepository().revision(providerId,id); }
function getCompatibilityAttempt(providerId) { return compatibilityRepository().attempt(providerId); }
function recordCompatibilityAttempt(providerId,time,outcome) { compatibilityRepository().recordAttempt(providerId,time,outcome); saveNow(); }

module.exports = {
  configure,
  persistenceMetrics,
  settleBackgroundWrites,
  initialize, listLibraryTitles, libraryVolumesInUse, titlesWithLibraryCopy, listGames, upsertGame, updateGame, getGame, getConsoleLocation, setActiveConsoleProfileProvider,
  updateProsperoData, updateGameCover, ensureMetadataGame, updateLocalGameArtwork, getProsperoAge, resetAllProsperoFetchedAt,
  markMetadataFailure, getGamesDueMetadata, getGameCatalogHealth,
  listBackups, upsertBackup, deleteBackup, purgeArchiveBackups, clearBackupsForGame,
  deleteStaleBackupsInFolder, syncBackedUpFlags, pruneOrphanScanGames, getStats,
  runQuery, runReadOnlySqlWithParams, checkForeignKeys, exportSql, exportCsv,
  saveCompatibilitySnapshot, getCompatibilitySnapshot, listCompatibilitySnapshots, listCompatibilityHistory, getCompatibilityRevision, getCompatibilityAttempt, recordCompatibilityAttempt,
  listBackporkFolders, addBackporkFolder, removeBackporkFolder,
  upsertGameMinimal, markConsoleInstallAbsent, setGameFirmwareLabel, pruneGameFirmwareForFolder, listFirmwareLabels,
  listGamesForFolder, getGameBackporkEntries, setGamePorked,
  addGameHash, getGameHashes, exportAllHashes, getAllGameHashes, getHashCount, getBackporkFirmwareLabel,
  listPayloadSources, addPayloadSource, upsertPayloadSource, removePayloadSource, togglePayloadSource,
  updatePayloadSourceChecked, updatePayloadSourceError, upsertPayloadFile, updatePayloadFileLocal,
  getPayloadFiles, getPayloadCatalog, deletePayloadFile,
  upsertCheatFile, getCheatFiles, searchCheats, listAllCheatsGrouped,
  listCachedFilenames, listCachedCheatEntries, deleteCheatFilesNotIn,
  getAllCheatFilesWithData, getCheatStats, getUnmatchedCheats, assignCheatCusaId,
  getGamesMissingIconUrl,
  listGamesWithLocalFolder, gameIdsWithBackporkForFw,
  startAutomationRun, finishAutomationRun, interruptRunningAutomationRuns, listAutomationRuns,
  exportDatabaseBuffer, restoreDatabaseBuffer,
  runMutatingSql, runMutatingSqlWithParams, runInTransaction, foreignKeysEnabled, runInternalQuery,
  beginBulkUpdate, endBulkUpdate, bulkUpdate, setBulkFlushIntervalMs, databaseFilePath,
  clearHashes, clearAll, clearSelective, deleteRows, close,
  setTestMigrationFailureVersion, recordSemanticEvidence, listSemanticEvidence, getLegacySemanticDiagnostics,
};
