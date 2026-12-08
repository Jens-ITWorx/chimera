'use strict';

module.exports = {
  version: 9,
  description: 'Create package sets, components, variants and dependency edges',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS package_sets (
        id                       INTEGER PRIMARY KEY AUTOINCREMENT,
        title_id                 INTEGER NOT NULL,
        set_key                  TEXT    NOT NULL,
        label                    TEXT    NOT NULL DEFAULT '',
        variant_key              TEXT    NOT NULL DEFAULT 'default',
        parent_set_id            INTEGER DEFAULT NULL,
        platform                 TEXT    NOT NULL DEFAULT 'unknown',
        region                   TEXT    DEFAULT NULL,
        source                   TEXT    NOT NULL DEFAULT 'manual',
        observed_at              INTEGER NOT NULL,
        confidence               TEXT    NOT NULL DEFAULT 'low' CHECK (confidence IN ('low', 'medium', 'high', 'verified')),
        manifest_schema_version  INTEGER DEFAULT NULL,
        manifest_sha256          TEXT    DEFAULT NULL,
        manifest_json            TEXT    DEFAULT NULL,
        provenance_json          TEXT    NOT NULL DEFAULT '[]',
        created_at               TEXT    DEFAULT (datetime('now')),
        updated_at               TEXT    DEFAULT (datetime('now')),
        FOREIGN KEY (title_id) REFERENCES titles(id) ON DELETE CASCADE,
        FOREIGN KEY (parent_set_id) REFERENCES package_sets(id) ON DELETE SET NULL,
        UNIQUE (title_id, set_key)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_package_sets_title_variant ON package_sets(title_id, variant_key)');
    db.run('CREATE INDEX IF NOT EXISTS idx_package_sets_manifest_hash ON package_sets(manifest_sha256)');

    db.run(`
      CREATE TABLE IF NOT EXISTS package_components (
        id                       INTEGER PRIMARY KEY AUTOINCREMENT,
        package_set_id           INTEGER NOT NULL,
        component_key            TEXT    NOT NULL,
        component_type           TEXT    NOT NULL CHECK (component_type IN ('base', 'update', 'dlc', 'unlocker', 'auxiliary', 'patch_bundle', 'apr_ampr', 'image', 'dump', 'dump_folder', 'metadata')),
        variant_key              TEXT    DEFAULT NULL,
        variant_of_component_id  INTEGER DEFAULT NULL,
        artifact_id              TEXT    DEFAULT NULL,
        original_relative_path   TEXT    NOT NULL,
        normalized_relative_path TEXT    NOT NULL,
        size_bytes               INTEGER NOT NULL CHECK (size_bytes >= 0),
        sha256                   TEXT    NOT NULL CHECK (length(sha256) = 64),
        version                  TEXT    DEFAULT NULL,
        content_id               TEXT    DEFAULT NULL,
        region                   TEXT    DEFAULT NULL,
        required                 INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0, 1)),
        order_index              INTEGER DEFAULT NULL CHECK (order_index IS NULL OR order_index > 0),
        adapter_hint             TEXT    DEFAULT NULL,
        provenance_json          TEXT    NOT NULL DEFAULT '[]',
        metadata_json            TEXT    NOT NULL DEFAULT '{}',
        created_at               TEXT    DEFAULT (datetime('now')),
        FOREIGN KEY (package_set_id) REFERENCES package_sets(id) ON DELETE CASCADE,
        FOREIGN KEY (variant_of_component_id) REFERENCES package_components(id) ON DELETE SET NULL,
        UNIQUE (package_set_id, component_key)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_package_components_set_order ON package_components(package_set_id, order_index, id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_package_components_hash ON package_components(sha256)');
    db.run('CREATE INDEX IF NOT EXISTS idx_package_components_content_version ON package_components(content_id, version)');

    db.run(`
      CREATE TABLE IF NOT EXISTS package_component_dependencies (
        package_set_id           INTEGER NOT NULL,
        component_id             INTEGER NOT NULL,
        depends_on_component_id  INTEGER NOT NULL,
        dependency_kind          TEXT    NOT NULL DEFAULT 'requires' CHECK (dependency_kind IN ('requires', 'after', 'optional')),
        created_at               TEXT    DEFAULT (datetime('now')),
        PRIMARY KEY (component_id, depends_on_component_id, dependency_kind),
        FOREIGN KEY (package_set_id) REFERENCES package_sets(id) ON DELETE CASCADE,
        FOREIGN KEY (component_id) REFERENCES package_components(id) ON DELETE CASCADE,
        FOREIGN KEY (depends_on_component_id) REFERENCES package_components(id) ON DELETE CASCADE,
        CHECK (component_id != depends_on_component_id)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_package_dependencies_set ON package_component_dependencies(package_set_id, component_id)');
  },
};
