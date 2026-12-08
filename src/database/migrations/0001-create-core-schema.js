'use strict';

module.exports = {
  version: 1,
  description: 'Create baseline Chimera schema and initial indexes',
  up(db) {
    db.run(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version               INTEGER PRIMARY KEY,
      checksum              TEXT NOT NULL,
      description           TEXT NOT NULL,
      status                TEXT NOT NULL,
      applied_at            INTEGER NOT NULL,
      error                 TEXT DEFAULT NULL,
      snapshot_path         TEXT DEFAULT NULL,
      recovery_instructions TEXT DEFAULT NULL,
      row_count_delta_json  TEXT DEFAULT NULL
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS games (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      title        TEXT    NOT NULL DEFAULT '',
      game_id      TEXT    UNIQUE NOT NULL,
      content_id   TEXT    DEFAULT '',
      size         INTEGER DEFAULT 0,
      version      TEXT    DEFAULT '',
      installed    INTEGER DEFAULT 0,
      backed_up    INTEGER DEFAULT 0,
      ftp_path     TEXT    DEFAULT '',
      last_scanned TEXT    DEFAULT NULL,
      created_at   TEXT    DEFAULT (datetime('now'))
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS backups (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id     TEXT    NOT NULL,
      backup_path TEXT    NOT NULL UNIQUE,
      size        INTEGER DEFAULT 0,
      backup_type TEXT    DEFAULT 'dump',
      source      TEXT    DEFAULT 'local',
      created_at  TEXT    DEFAULT (datetime('now')),
      FOREIGN KEY (game_id) REFERENCES games(game_id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS backpork_folders (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT    NOT NULL,
      path       TEXT    NOT NULL UNIQUE,
      created_at TEXT    DEFAULT (datetime('now'))
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS game_firmware (
      game_id     TEXT NOT NULL,
      folder_name TEXT NOT NULL,
      PRIMARY KEY (game_id, folder_name)
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS game_hashes (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id     TEXT    NOT NULL,
      file_hash   TEXT    NOT NULL,
      file_size   INTEGER NOT NULL,
      backup_path TEXT    NOT NULL UNIQUE,
      verified    INTEGER DEFAULT 1,
      hashed_at   TEXT    DEFAULT (datetime('now'))
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS payload_sources (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT    NOT NULL,
      github_url   TEXT    NOT NULL UNIQUE,
      enabled      INTEGER DEFAULT 1,
      last_checked INTEGER DEFAULT NULL,
      latest_tag   TEXT    DEFAULT NULL,
      category     TEXT    DEFAULT 'other',
      description  TEXT    DEFAULT '',
      homepage     TEXT    DEFAULT '',
      trust        TEXT    DEFAULT 'custom',
      built_in     INTEGER DEFAULT 0,
      auto_update  INTEGER DEFAULT 0,
      last_error   TEXT    DEFAULT NULL
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS payload_files (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id     INTEGER NOT NULL,
      asset_name    TEXT    NOT NULL,
      asset_url     TEXT    DEFAULT NULL,
      remote_hash   TEXT    DEFAULT NULL,
      local_path    TEXT    DEFAULT NULL,
      local_hash    TEXT    DEFAULT NULL,
      local_size    INTEGER DEFAULT NULL,
      version       TEXT    DEFAULT NULL,
      local_version TEXT    DEFAULT NULL,
      downloaded_at INTEGER DEFAULT NULL,
      asset_size    INTEGER DEFAULT NULL,
      published_at  TEXT    DEFAULT NULL,
      download_count INTEGER DEFAULT NULL,
      content_type  TEXT    DEFAULT NULL,
      release_url   TEXT    DEFAULT NULL,
      UNIQUE(source_id, asset_name),
      FOREIGN KEY (source_id) REFERENCES payload_sources(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS cheat_files (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      filename  TEXT    UNIQUE NOT NULL,
      cusa_id   TEXT    NOT NULL,
      version   TEXT    NOT NULL DEFAULT '',
      title     TEXT    NOT NULL DEFAULT '',
      data      TEXT    NOT NULL DEFAULT '{}',
      cached_at TEXT    DEFAULT (datetime('now'))
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS automation_runs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     TEXT    NOT NULL,
      trigger     TEXT    NOT NULL DEFAULT 'manual',
      status      TEXT    NOT NULL DEFAULT 'running',
      started_at  INTEGER NOT NULL,
      finished_at INTEGER DEFAULT NULL,
      duration_ms INTEGER DEFAULT NULL,
      summary     TEXT    DEFAULT NULL,
      error       TEXT    DEFAULT NULL
    )`);

    db.run(`CREATE INDEX IF NOT EXISTS idx_cheat_cusa        ON cheat_files(cusa_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_backups_game_id   ON backups(game_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_fw_game_id        ON game_firmware(game_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_hashes_game_id    ON game_hashes(game_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_bpfolders_path    ON backpork_folders(path)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_automation_task   ON automation_runs(task_id, started_at DESC)`);
  },
};
