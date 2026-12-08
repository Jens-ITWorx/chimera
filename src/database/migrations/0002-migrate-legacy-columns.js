'use strict';

function columnExists(database, table, column) {
  const rows = database.exec(`PRAGMA table_info(${table})`)?.[0]?.values || [];
  return rows.some(([_, name]) => name === column);
}

function ensureColumn(database, table, column, definition) {
  if (!columnExists(database, table, column)) {
    database.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

module.exports = {
  version: 2,
  description: 'Apply legacy column migrations and one-time enrichment backfills',
  up(database) {
    ensureColumn(database, 'backups', 'source', "TEXT DEFAULT 'local'");
    ensureColumn(database, 'backups', 'backup_type', "TEXT DEFAULT 'folder'");
    ensureColumn(database, 'backups', 'size', 'INTEGER DEFAULT 0');
    if (!columnExists(database, 'backups', 'source')) {
      // Failsafe for environments where ALTER TABLE to add the source column is
      // unavailable (e.g. legacy SQL.js edge cases).
      if (!database.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='backups'").length) {
        throw new Error('Backups table missing during legacy migration');
      }
    }
    database.exec(`CREATE INDEX IF NOT EXISTS idx_backups_source ON backups(source)`);

    ensureColumn(database, 'game_hashes', 'hash_type', "TEXT DEFAULT 'game'");
    ensureColumn(database, 'game_hashes', 'firmware_label', 'TEXT DEFAULT NULL');

    ensureColumn(database, 'payload_sources', 'category', "TEXT DEFAULT 'other'");
    ensureColumn(database, 'payload_sources', 'description', "TEXT DEFAULT ''");
    ensureColumn(database, 'payload_sources', 'homepage', "TEXT DEFAULT ''");
    ensureColumn(database, 'payload_sources', 'trust', "TEXT DEFAULT 'custom'");
    ensureColumn(database, 'payload_sources', 'built_in', 'INTEGER DEFAULT 0');
    ensureColumn(database, 'payload_sources', 'auto_update', 'INTEGER DEFAULT 0');
    ensureColumn(database, 'payload_sources', 'last_error', 'TEXT DEFAULT NULL');

    ensureColumn(database, 'payload_files', 'asset_size', 'INTEGER DEFAULT NULL');
    ensureColumn(database, 'payload_files', 'published_at', 'TEXT DEFAULT NULL');
    ensureColumn(database, 'payload_files', 'download_count', 'INTEGER DEFAULT NULL');
    ensureColumn(database, 'payload_files', 'content_type', 'TEXT DEFAULT NULL');
    ensureColumn(database, 'payload_files', 'release_url', 'TEXT DEFAULT NULL');
    ensureColumn(database, 'payload_files', 'local_path', 'TEXT DEFAULT NULL');
    ensureColumn(database, 'payload_files', 'local_version', 'TEXT DEFAULT NULL');

    const prosperoColumns = [
      ['porked_firmware',        'TEXT    DEFAULT NULL'],
      ['porked_at',              'TEXT    DEFAULT NULL'],
      ['prospero_name',          'TEXT    DEFAULT NULL'],
      ['prospero_publisher',     'TEXT    DEFAULT NULL'],
      ['prospero_publisher_id',  'TEXT    DEFAULT NULL'],
      ['prospero_icon_url',      'TEXT    DEFAULT NULL'],
      ['prospero_banner_url',    'TEXT    DEFAULT NULL'],
      ['prospero_cover_url',     'TEXT    DEFAULT NULL'],
      ['cover_source',           'TEXT    DEFAULT NULL'],
      ['cover_source_url',       'TEXT    DEFAULT NULL'],
      ['cover_fetched_at',       'INTEGER DEFAULT NULL'],
      ['prospero_region',        'TEXT    DEFAULT NULL'],
      ['prospero_last_updated',  'TEXT    DEFAULT NULL'],
      ['prospero_patch_count',   'INTEGER DEFAULT NULL'],
      ['prospero_fetched_at',    'INTEGER DEFAULT NULL'],
      ['prospero_patches',       'TEXT    DEFAULT NULL'],
      ['prospero_dlc',           'TEXT    DEFAULT NULL'],
      ['prospero_other_regions', 'TEXT    DEFAULT NULL'],
      ['prospero_description',   'TEXT    DEFAULT NULL'],
      ['prospero_content_id',    'TEXT    DEFAULT NULL'],
      ['prospero_version',       'TEXT    DEFAULT NULL'],
      ['prospero_size',          'TEXT    DEFAULT NULL'],
      ['metadata_failure_count', 'INTEGER DEFAULT 0'],
      ['metadata_last_error',    'TEXT    DEFAULT NULL'],
      ['metadata_retry_at',      'INTEGER DEFAULT NULL'],
      ['metadata_source',        'TEXT    DEFAULT NULL'],
      ['metadata_confidence',    'TEXT    DEFAULT NULL'],
      ['metadata_override',      'TEXT    DEFAULT NULL'],
    ];
    for (const [column, definition] of prosperoColumns) {
      ensureColumn(database, 'games', column, definition);
    }

    database.run(`UPDATE payload_files SET local_version = version WHERE local_path IS NOT NULL AND local_version IS NULL`);

    database.run(`
      UPDATE game_hashes
      SET hash_type      = 'backpork',
          firmware_label = (
            SELECT bf.name FROM backpork_folders bf
            WHERE game_hashes.backup_path LIKE bf.path || '%'
            ORDER BY LENGTH(bf.path) DESC
            LIMIT 1
          )
      WHERE hash_type = 'game'
        AND EXISTS (
          SELECT 1 FROM backpork_folders bf
          WHERE game_hashes.backup_path LIKE bf.path || '%'
        )
    `);

    // Reset fetch timestamp for titles with missing icon URLs.
    database.run(`
      UPDATE games SET prospero_fetched_at = NULL
      WHERE (prospero_icon_url IS NULL OR prospero_icon_url = '')
        AND prospero_fetched_at IS NOT NULL
    `);

    // Re-mark older encyclopedia and SteamGridDB references for re-fetch.
    database.run(`
      UPDATE games
      SET cover_fetched_at = NULL
      WHERE (prospero_cover_url IS NULL OR prospero_cover_url = '')
        AND cover_fetched_at IS NOT NULL
        AND COALESCE(cover_source, '') NOT IN ('wikipedia-no-match', 'catalog-no-match')
    `);
    database.run(`UPDATE games SET cover_fetched_at = NULL WHERE cover_source = 'wikipedia'`);
    database.run(`
      UPDATE games
      SET prospero_cover_url = NULL,
          cover_source = 'steamgriddb-retired',
          cover_source_url = NULL,
          cover_fetched_at = NULL
      WHERE cover_source = 'steamgriddb'
         OR prospero_cover_url LIKE '%steamgriddb.com%'
    `);
    database.run(`
      UPDATE games
      SET prospero_cover_url = NULL,
          cover_source = 'wikipedia-retired',
          cover_source_url = NULL,
          cover_fetched_at = NULL
      WHERE cover_source IN ('wikipedia', 'wikipedia-fallback', 'wikipedia-portrait-v2')
    `);

    database.run(`DELETE FROM backups WHERE backup_type NOT IN ('folder','pkg','iso')`);
    database.run(`
      UPDATE backups SET source = 'backpork'
      WHERE EXISTS (
        SELECT 1 FROM backpork_folders bf
        WHERE backups.backup_path LIKE bf.path || '%'
      )
    `);
  },
};
