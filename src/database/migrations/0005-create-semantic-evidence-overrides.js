'use strict';
module.exports = { version: 5, description: 'Create expiring manual semantic evidence overrides', up(db) {
  db.run(`CREATE TABLE IF NOT EXISTS semantic_evidence_overrides (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title_id INTEGER NOT NULL,
    evidence_kind TEXT NOT NULL, evidence_value TEXT NOT NULL, reason TEXT NOT NULL,
    expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
    created_by TEXT NOT NULL DEFAULT 'local-user', revoked_at INTEGER DEFAULT NULL,
    FOREIGN KEY (title_id) REFERENCES titles(id) ON DELETE CASCADE)`);
  db.run('CREATE INDEX IF NOT EXISTS idx_semantic_overrides_title_kind_expiry ON semantic_evidence_overrides(title_id, evidence_kind, expires_at)');
} };
