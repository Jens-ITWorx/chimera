'use strict';

module.exports = {
  version: 13,
  description: 'Create immutable read-only local trophy inventory snapshots',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS trophy_local_snapshots (
        id                    TEXT    PRIMARY KEY,
        canonical_sha256      TEXT    NOT NULL UNIQUE CHECK (length(canonical_sha256) = 64),
        raw_sha256            TEXT    NOT NULL CHECK (length(raw_sha256) = 64),
        schema_version        INTEGER NOT NULL CHECK (schema_version = 1),
        provider_id           TEXT    NOT NULL,
        provider_version      TEXT    NOT NULL,
        firmware              TEXT    NOT NULL,
        profile_id            TEXT    NOT NULL,
        local_user_id         TEXT    NOT NULL,
        account_id            TEXT,
        coverage_status       TEXT    NOT NULL CHECK (coverage_status IN ('complete', 'partial', 'inaccessible')),
        observed_at           INTEGER NOT NULL CHECK (observed_at > 0),
        captured_at           INTEGER NOT NULL CHECK (captured_at > 0),
        title_count           INTEGER NOT NULL CHECK (title_count >= 0),
        trophy_count          INTEGER NOT NULL CHECK (trophy_count >= 0),
        snapshot_json         TEXT    NOT NULL,
        provenance_json       TEXT    NOT NULL
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_trophy_local_profile_observed ON trophy_local_snapshots(profile_id, observed_at DESC)');
    db.run(`CREATE TRIGGER IF NOT EXISTS trophy_local_snapshots_no_update
      BEFORE UPDATE ON trophy_local_snapshots BEGIN
        SELECT RAISE(ABORT, 'local trophy snapshots are immutable');
      END`);
    db.run(`CREATE TRIGGER IF NOT EXISTS trophy_local_snapshots_no_delete
      BEFORE DELETE ON trophy_local_snapshots BEGIN
        SELECT RAISE(ABORT, 'local trophy snapshots are immutable');
      END`);
  },
};