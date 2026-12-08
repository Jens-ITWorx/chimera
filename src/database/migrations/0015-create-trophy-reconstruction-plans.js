'use strict';

module.exports = {
  version: 15,
  description: 'Create immutable proof-constrained trophy reconstruction plans',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS trophy_reconstruction_plans (
        id                  TEXT    PRIMARY KEY,
        plan_sha256         TEXT    NOT NULL UNIQUE CHECK (length(plan_sha256) = 64),
        idempotency_key     TEXT    NOT NULL UNIQUE CHECK (length(idempotency_key) = 64),
        psn_snapshot_id     TEXT    NOT NULL,
        psn_snapshot_hash   TEXT    NOT NULL CHECK (length(psn_snapshot_hash) = 64),
        local_snapshot_id   TEXT    NOT NULL,
        local_snapshot_hash TEXT    NOT NULL CHECK (length(local_snapshot_hash) = 64),
        mapping_id          TEXT    NOT NULL,
        mapping_revision    INTEGER NOT NULL CHECK (mapping_revision > 0),
        mapping_state_hash  TEXT    NOT NULL CHECK (length(mapping_state_hash) = 64),
        context_hash        TEXT    NOT NULL CHECK (length(context_hash) = 64),
        adapter_id          TEXT    NOT NULL,
        adapter_version     TEXT    NOT NULL,
        timestamp_policy    TEXT    NOT NULL CHECK (timestamp_policy IN ('preserve_exact', 'preserve_date_only', 'current_time_only', 'unsupported')),
        created_at          INTEGER NOT NULL CHECK (created_at > 0),
        expires_at          INTEGER NOT NULL CHECK (expires_at > created_at),
        item_count          INTEGER NOT NULL CHECK (item_count > 0),
        plan_json           TEXT    NOT NULL
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_trophy_plan_context ON trophy_reconstruction_plans(context_hash, expires_at DESC)');
    db.run(`CREATE TRIGGER IF NOT EXISTS trophy_reconstruction_plans_no_update
      BEFORE UPDATE ON trophy_reconstruction_plans BEGIN
        SELECT RAISE(ABORT, 'trophy reconstruction plans are immutable');
      END`);
    db.run(`CREATE TRIGGER IF NOT EXISTS trophy_reconstruction_plans_no_delete
      BEFORE DELETE ON trophy_reconstruction_plans BEGIN
        SELECT RAISE(ABORT, 'trophy reconstruction plans are immutable');
      END`);
  },
};