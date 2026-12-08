'use strict';

module.exports = {
  version: 12,
  description: 'Create immutable read-only PSN trophy proof snapshots',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS trophy_psn_snapshots (
        id                 TEXT    PRIMARY KEY,
        canonical_sha256   TEXT    NOT NULL UNIQUE CHECK (length(canonical_sha256) = 64),
        schema_version     INTEGER NOT NULL CHECK (schema_version = 1),
        provider_id        TEXT    NOT NULL,
        provider_version   TEXT    NOT NULL,
        account_id         TEXT    NOT NULL,
        online_id          TEXT    NOT NULL,
        region             TEXT    NOT NULL,
        language           TEXT    NOT NULL,
        fetched_at         INTEGER NOT NULL CHECK (fetched_at > 0),
        imported_at        INTEGER NOT NULL CHECK (imported_at > 0),
        title_count        INTEGER NOT NULL CHECK (title_count >= 0),
        trophy_count       INTEGER NOT NULL CHECK (trophy_count >= 0),
        snapshot_json      TEXT    NOT NULL,
        provenance_json    TEXT    NOT NULL,
        warnings_json      TEXT    NOT NULL
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_trophy_psn_account_fetched ON trophy_psn_snapshots(account_id, fetched_at DESC)');
    db.run(`CREATE TRIGGER IF NOT EXISTS trophy_psn_snapshots_no_update
      BEFORE UPDATE ON trophy_psn_snapshots BEGIN
        SELECT RAISE(ABORT, 'trophy PSN snapshots are immutable');
      END`);
    db.run(`CREATE TRIGGER IF NOT EXISTS trophy_psn_snapshots_no_delete
      BEFORE DELETE ON trophy_psn_snapshots BEGIN
        SELECT RAISE(ABORT, 'trophy PSN snapshots are immutable');
      END`);
  },
};