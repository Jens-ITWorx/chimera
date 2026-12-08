'use strict';

module.exports = {
  version: 8,
  description: 'Create durable guided game move plans with linked before and after evidence',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS guided_game_moves (
        id                    TEXT PRIMARY KEY,
        title_id              TEXT NOT NULL,
        source_volume_id      INTEGER NOT NULL,
        destination_volume_id INTEGER NOT NULL,
        required_bytes        INTEGER NOT NULL,
        status                TEXT NOT NULL DEFAULT 'planned',
        before_snapshot_json  TEXT NOT NULL,
        after_snapshot_json   TEXT DEFAULT NULL,
        diff_json             TEXT DEFAULT NULL,
        steps_json            TEXT NOT NULL,
        created_at            INTEGER NOT NULL,
        updated_at            INTEGER NOT NULL,
        cancelled_at          INTEGER DEFAULT NULL
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_guided_game_moves_title_status ON guided_game_moves(title_id, status, updated_at DESC)');
  },
};
