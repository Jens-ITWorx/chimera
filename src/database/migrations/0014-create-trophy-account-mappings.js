'use strict';

module.exports = {
  version: 14,
  description: 'Create explicit revocable trophy account mappings',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS trophy_account_mappings (
        id                 TEXT    PRIMARY KEY,
        psn_account_id     TEXT    NOT NULL,
        local_profile_id   TEXT    NOT NULL,
        created_at         INTEGER NOT NULL CHECK (created_at > 0),
        revoked_at         INTEGER,
        revision           INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
        mapping_hash       TEXT    NOT NULL CHECK (length(mapping_hash) = 64),
        provenance_json    TEXT    NOT NULL,
        revocation_reason  TEXT
      )
    `);
    db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_trophy_mapping_active_psn ON trophy_account_mappings(psn_account_id) WHERE revoked_at IS NULL');
    db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_trophy_mapping_active_local ON trophy_account_mappings(local_profile_id) WHERE revoked_at IS NULL');
    db.run('CREATE INDEX IF NOT EXISTS idx_trophy_mapping_history ON trophy_account_mappings(psn_account_id, local_profile_id, created_at DESC)');
  },
};