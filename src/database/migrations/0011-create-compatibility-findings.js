'use strict';

module.exports = {
  version: 11,
  description: 'Create bounded compatibility provider snapshots and findings',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS compatibility_provider_snapshots (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_id     TEXT    NOT NULL UNIQUE,
        revision        TEXT    NOT NULL,
        source_url      TEXT    NOT NULL,
        evidence_sha256 TEXT    NOT NULL CHECK (length(evidence_sha256) = 64),
        fetched_at      INTEGER NOT NULL CHECK (fetched_at > 0),
        schema_version  INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
        document_json   TEXT    NOT NULL
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_compatibility_snapshots_fetched ON compatibility_provider_snapshots(fetched_at DESC)');
    db.run(`
      CREATE TABLE IF NOT EXISTS compatibility_findings (
        id                    INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_snapshot_id  INTEGER NOT NULL,
        finding_key           TEXT    NOT NULL,
        title_id              TEXT    NOT NULL,
        state                 TEXT    NOT NULL CHECK (state IN ('compatible', 'incompatible', 'workaround', 'unknown')),
        severity              TEXT    NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
        confidence            TEXT    NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
        explanation           TEXT    NOT NULL,
        conflict_key          TEXT    NOT NULL,
        applicability_json    TEXT    NOT NULL,
        finding_json          TEXT    NOT NULL,
        FOREIGN KEY (provider_snapshot_id) REFERENCES compatibility_provider_snapshots(id) ON DELETE CASCADE,
        UNIQUE (provider_snapshot_id, finding_key)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_compatibility_findings_title ON compatibility_findings(title_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_compatibility_findings_conflict ON compatibility_findings(conflict_key)');
  },
};
