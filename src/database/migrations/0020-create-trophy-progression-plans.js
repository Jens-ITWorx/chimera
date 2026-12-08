'use strict';

module.exports = {
  version: 20,
  description: 'Create immutable synthetic trophy progression plans',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS trophy_progression_plans (
        id                 TEXT    PRIMARY KEY,
        plan_sha256        TEXT    NOT NULL UNIQUE CHECK (length(plan_sha256) = 64),
        mode               TEXT    NOT NULL CHECK (mode IN ('synthetic_unlock', 'timestamp_edit')),
        catalog_key        TEXT    NOT NULL,
        catalog_sha256     TEXT    NOT NULL CHECK (length(catalog_sha256) = 64),
        created_at         INTEGER NOT NULL CHECK (created_at > 0),
        item_count         INTEGER NOT NULL CHECK (item_count > 0 AND item_count <= 128),
        plan_json          TEXT    NOT NULL
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_trophy_progression_created ON trophy_progression_plans(created_at DESC, id)');
    db.run(`CREATE TRIGGER IF NOT EXISTS trophy_progression_plans_no_update
      BEFORE UPDATE ON trophy_progression_plans BEGIN
        SELECT RAISE(ABORT, 'trophy progression plans are immutable');
      END`);
    db.run(`CREATE TRIGGER IF NOT EXISTS trophy_progression_plans_no_delete
      BEFORE DELETE ON trophy_progression_plans BEGIN
        SELECT RAISE(ABORT, 'trophy progression plans are immutable');
      END`);
  },
};
