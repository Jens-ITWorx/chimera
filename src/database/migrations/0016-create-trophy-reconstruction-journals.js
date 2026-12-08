'use strict';

module.exports = {
  version: 16,
  description: 'Create verified trophy backup manifests and reconstruction journals',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS trophy_reconstruction_backups (
        id                  TEXT    PRIMARY KEY,
        plan_id             TEXT    NOT NULL,
        manifest_sha256     TEXT    NOT NULL UNIQUE CHECK (length(manifest_sha256) = 64),
        adapter_id          TEXT    NOT NULL,
        adapter_version     TEXT    NOT NULL,
        created_at          INTEGER NOT NULL CHECK (created_at > 0),
        relative_directory  TEXT    NOT NULL,
        manifest_json       TEXT    NOT NULL
      )
    `);
    db.run(`
      CREATE TABLE IF NOT EXISTS trophy_reconstruction_runs (
        id            TEXT    PRIMARY KEY,
        plan_id       TEXT    NOT NULL,
        plan_sha256   TEXT    NOT NULL CHECK (length(plan_sha256) = 64),
        backup_id     TEXT    NOT NULL,
        status        TEXT    NOT NULL CHECK (status IN ('prepared', 'applying', 'verifying', 'completed', 'failed', 'rolled_back', 'rollback_failed')),
        started_at    INTEGER NOT NULL CHECK (started_at > 0),
        completed_at  INTEGER,
        error_message TEXT    NOT NULL DEFAULT '',
        FOREIGN KEY (backup_id) REFERENCES trophy_reconstruction_backups(id)
      )
    `);
    db.run(`
      CREATE TABLE IF NOT EXISTS trophy_reconstruction_run_items (
        run_id       TEXT    NOT NULL,
        item_key     TEXT    NOT NULL,
        ordinal      INTEGER NOT NULL CHECK (ordinal >= 0),
        status       TEXT    NOT NULL CHECK (status IN ('pending', 'applying', 'applied', 'verified', 'failed')),
        item_json    TEXT    NOT NULL,
        result_json  TEXT    NOT NULL DEFAULT '{}',
        error_message TEXT  NOT NULL DEFAULT '',
        updated_at   INTEGER NOT NULL CHECK (updated_at > 0),
        PRIMARY KEY (run_id, item_key),
        FOREIGN KEY (run_id) REFERENCES trophy_reconstruction_runs(id) ON DELETE CASCADE
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_trophy_runs_plan_status ON trophy_reconstruction_runs(plan_id, status, started_at DESC)');
    db.run(`CREATE TRIGGER IF NOT EXISTS trophy_reconstruction_backups_no_update
      BEFORE UPDATE ON trophy_reconstruction_backups BEGIN
        SELECT RAISE(ABORT, 'trophy backup manifests are immutable');
      END`);
    db.run(`CREATE TRIGGER IF NOT EXISTS trophy_reconstruction_backups_no_delete
      BEFORE DELETE ON trophy_reconstruction_backups BEGIN
        SELECT RAISE(ABORT, 'trophy backup manifests are immutable');
      END`);
  },
};