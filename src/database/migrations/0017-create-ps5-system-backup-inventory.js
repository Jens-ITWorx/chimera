'use strict';

module.exports = {
  version: 17,
  description: 'Create immutable PS5 system backup inventory',
  id: '0017-create-ps5-system-backup-inventory',
  up(db) {
    db.run(`CREATE TABLE IF NOT EXISTS ps5_system_backup_artifacts (
      id TEXT PRIMARY KEY,
      source_path TEXT NOT NULL,
      source_path_sha256 TEXT NOT NULL,
      display_name TEXT NOT NULL,
      size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
      sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
      format TEXT NOT NULL,
      integrity_status TEXT NOT NULL CHECK (integrity_status IN ('candidate', 'unsupported', 'corrupt')),
      duplicate_of TEXT REFERENCES ps5_system_backup_artifacts(id),
      read_only_verified INTEGER NOT NULL CHECK (read_only_verified = 1),
      modified_at INTEGER NOT NULL,
      registered_at INTEGER NOT NULL,
      metadata_json TEXT NOT NULL,
      checklist_json TEXT NOT NULL,
      claims_json TEXT NOT NULL
    )`);
    db.run('CREATE INDEX IF NOT EXISTS idx_ps5_system_backup_hash ON ps5_system_backup_artifacts(sha256, registered_at)');
    db.run(`CREATE TRIGGER IF NOT EXISTS ps5_system_backup_artifacts_immutable_update BEFORE UPDATE ON ps5_system_backup_artifacts BEGIN SELECT RAISE(ABORT, 'PS5 system backup evidence is immutable'); END`);
    db.run(`CREATE TRIGGER IF NOT EXISTS ps5_system_backup_artifacts_immutable_delete BEFORE DELETE ON ps5_system_backup_artifacts BEGIN SELECT RAISE(ABORT, 'PS5 system backup evidence is immutable'); END`);
  },
};