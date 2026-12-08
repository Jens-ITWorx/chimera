'use strict';

module.exports = {
  version: 3,
  description: 'Create v3 core entities for titles, copies, installs, devices, volumes and scan runs',
  up(db) {
    db.run(`
      CREATE TABLE IF NOT EXISTS titles (
        id                     INTEGER PRIMARY KEY AUTOINCREMENT,
        platform               TEXT    NOT NULL DEFAULT 'unknown',
        title_id               TEXT    DEFAULT NULL,
        content_id             TEXT    DEFAULT NULL,
        np_communication_id    TEXT    DEFAULT NULL,
        name                   TEXT    NOT NULL DEFAULT '',
        sort_name              TEXT    NOT NULL DEFAULT '',
        region                 TEXT    DEFAULT NULL,
        metadata_json          TEXT    DEFAULT NULL,
        metadata_source        TEXT    DEFAULT NULL,
        metadata_seen_at       INTEGER DEFAULT NULL,
        created_at             TEXT    DEFAULT (datetime('now')),
        updated_at             TEXT    DEFAULT (datetime('now')),
        UNIQUE (platform, title_id, content_id)
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS title_aliases (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        title_id      INTEGER NOT NULL,
        alias_type    TEXT    NOT NULL DEFAULT 'alternate_id',
        alias_value   TEXT    NOT NULL,
        confidence    TEXT    DEFAULT NULL,
        provenance    TEXT    DEFAULT NULL,
        created_at    TEXT    DEFAULT (datetime('now')),
        FOREIGN KEY (title_id) REFERENCES titles(id) ON DELETE CASCADE
      )
    `);
    db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_title_aliases_unique ON title_aliases(title_id, alias_type, alias_value)');

    db.run(`
      CREATE TABLE IF NOT EXISTS storage_devices (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        scope               TEXT    NOT NULL DEFAULT 'server',
        console_profile_id   TEXT    DEFAULT NULL,
        stable_fingerprint  TEXT    NOT NULL,
        display_name        TEXT    DEFAULT '',
        device_type         TEXT    NOT NULL DEFAULT 'unknown',
        serial_hash         TEXT    DEFAULT NULL,
        last_seen_at        INTEGER DEFAULT NULL,
        availability_state  TEXT    NOT NULL DEFAULT 'unknown',
        metadata_json       TEXT    DEFAULT NULL,
        created_at          TEXT    DEFAULT (datetime('now')),
        updated_at          TEXT    DEFAULT (datetime('now')),
        UNIQUE (scope, stable_fingerprint)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_storage_devices_fingerprint ON storage_devices(stable_fingerprint)');

    db.run(`
      CREATE TABLE IF NOT EXISTS storage_volumes (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id          INTEGER NOT NULL,
        stable_volume_key  TEXT    NOT NULL,
        mount_path         TEXT    DEFAULT NULL,
        capacity_bytes     INTEGER DEFAULT NULL,
        free_bytes         INTEGER DEFAULT NULL,
        space_seen_at      INTEGER DEFAULT NULL,
        can_play           INTEGER DEFAULT 0,
        can_install        INTEGER DEFAULT 0,
        can_copy           INTEGER DEFAULT 0,
        can_mount          INTEGER DEFAULT 0,
        read_only          INTEGER DEFAULT 0,
        filesystem         TEXT    DEFAULT NULL,
        availability_state TEXT    NOT NULL DEFAULT 'unknown',
        metadata_json      TEXT    DEFAULT NULL,
        created_at         TEXT    DEFAULT (datetime('now')),
        updated_at         TEXT    DEFAULT (datetime('now')),
        FOREIGN KEY (device_id) REFERENCES storage_devices(id) ON DELETE CASCADE,
        UNIQUE (device_id, stable_volume_key)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_storage_volumes_device ON storage_volumes(device_id)');

    db.run(`
      CREATE TABLE IF NOT EXISTS scan_runs (
        id                     INTEGER PRIMARY KEY AUTOINCREMENT,
        provider               TEXT    NOT NULL DEFAULT 'local',
        console_profile_id      TEXT    DEFAULT NULL,
        started_at             INTEGER NOT NULL,
        completed_at           INTEGER DEFAULT NULL,
        outcome                TEXT    DEFAULT 'running',
        requested_scope_json    TEXT    DEFAULT NULL,
        observed_count         INTEGER DEFAULT 0,
        error_summary          TEXT    DEFAULT NULL,
        provider_version       TEXT    DEFAULT NULL
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_scan_runs_started ON scan_runs(started_at DESC)');

    db.run(`
      CREATE TABLE IF NOT EXISTS local_copies (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        title_id          INTEGER NOT NULL,
        volume_id         INTEGER NOT NULL,
        relative_path     TEXT    NOT NULL,
        copy_type         TEXT    NOT NULL DEFAULT 'folder',
        base_version      TEXT    DEFAULT NULL,
        version_source    TEXT    DEFAULT NULL,
        size_bytes        INTEGER DEFAULT NULL,
        inventory_hash    TEXT    DEFAULT NULL,
        hash_algorithm    TEXT    DEFAULT NULL,
        hash_state        TEXT    DEFAULT NULL,
        integrity_state   TEXT    DEFAULT NULL,
        last_verified_at  INTEGER DEFAULT NULL,
        scan_run_id       INTEGER DEFAULT NULL,
        last_seen_at      INTEGER DEFAULT NULL,
        availability_state TEXT   DEFAULT 'unknown',
        manifest_id       TEXT    DEFAULT NULL,
        created_at        TEXT    DEFAULT (datetime('now')),
        updated_at        TEXT    DEFAULT (datetime('now')),
        FOREIGN KEY (title_id)  REFERENCES titles(id) ON DELETE CASCADE,
        FOREIGN KEY (volume_id) REFERENCES storage_volumes(id) ON DELETE CASCADE,
        FOREIGN KEY (scan_run_id) REFERENCES scan_runs(id) ON DELETE SET NULL,
        UNIQUE (title_id, volume_id, copy_type, relative_path)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_local_copies_title_last_seen ON local_copies(title_id, last_seen_at DESC)');
    db.run('CREATE INDEX IF NOT EXISTS idx_local_copies_volume_last_seen ON local_copies(volume_id, last_seen_at DESC)');

    db.run(`
      CREATE TABLE IF NOT EXISTS version_evidence (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        subject_type      TEXT    NOT NULL,
        subject_id        INTEGER NOT NULL,
        semantic_version  TEXT    DEFAULT NULL,
        raw_version       TEXT    DEFAULT NULL,
        version_source    TEXT    DEFAULT NULL,
        observed_at       INTEGER DEFAULT NULL,
        confidence        TEXT    DEFAULT 'low',
        compatible_context TEXT   DEFAULT NULL,
        evidence_json     TEXT    DEFAULT NULL
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_version_evidence_subject ON version_evidence(subject_type, subject_id)');

    db.run(`
      CREATE TABLE IF NOT EXISTS console_installs (
        id                      INTEGER PRIMARY KEY AUTOINCREMENT,
        title_id                INTEGER NOT NULL,
        console_profile_id       TEXT    NOT NULL,
        volume_id               INTEGER NOT NULL,
        remote_location_key      TEXT    NOT NULL,
        installed_version       TEXT    DEFAULT NULL,
        install_state           TEXT    NOT NULL DEFAULT 'unknown',
        mount_state             TEXT    DEFAULT NULL,
        format                  TEXT    DEFAULT NULL,
        first_seen_at           INTEGER DEFAULT NULL,
        last_seen_at            INTEGER DEFAULT NULL,
        last_confirmed_scan_run_id INTEGER DEFAULT NULL,
        version_evidence_id      INTEGER DEFAULT NULL,
        created_at              TEXT    DEFAULT (datetime('now')),
        updated_at              TEXT    DEFAULT (datetime('now')),
        FOREIGN KEY (title_id) REFERENCES titles(id) ON DELETE CASCADE,
        FOREIGN KEY (volume_id) REFERENCES storage_volumes(id) ON DELETE CASCADE,
        FOREIGN KEY (last_confirmed_scan_run_id) REFERENCES scan_runs(id) ON DELETE SET NULL,
        FOREIGN KEY (version_evidence_id) REFERENCES version_evidence(id) ON DELETE SET NULL,
        UNIQUE (title_id, console_profile_id, volume_id, remote_location_key)
      )
    `);
    db.run('CREATE INDEX IF NOT EXISTS idx_console_installs_title_profile ON console_installs(title_id, console_profile_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_console_installs_volume_last_seen ON console_installs(volume_id, last_seen_at DESC)');
    db.run('CREATE INDEX IF NOT EXISTS idx_console_installs_state ON console_installs(install_state)');

    db.run(`
      CREATE TABLE IF NOT EXISTS scan_root_coverage (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        scan_run_id    INTEGER NOT NULL,
        root_key       TEXT    NOT NULL,
        volume_id      INTEGER DEFAULT NULL,
        coverage_state TEXT    NOT NULL DEFAULT 'unknown',
        observed_count INTEGER DEFAULT 0,
        error_code     TEXT    DEFAULT NULL,
        updated_at     TEXT    DEFAULT (datetime('now')),
        FOREIGN KEY (scan_run_id) REFERENCES scan_runs(id) ON DELETE CASCADE,
        FOREIGN KEY (volume_id) REFERENCES storage_volumes(id) ON DELETE SET NULL,
        UNIQUE (scan_run_id, root_key, volume_id)
      )
      `);
    db.run('CREATE INDEX IF NOT EXISTS idx_scan_root_coverage_run_state ON scan_root_coverage(scan_run_id, coverage_state)');

    db.run(`
      CREATE VIEW IF NOT EXISTS v_title_availability AS
      SELECT
        t.id AS title_id,
        t.platform,
        t.title_id AS external_title_id,
        t.name,
        COALESCE(lc.copy_count, 0) AS local_copy_count,
        COALESCE(ci.install_count, 0) AS console_install_count,
        COALESCE(ci.confirmed_count, 0) AS confirmed_install_count,
        COALESCE(ci.stale_count, 0) AS stale_install_count,
        COALESCE(ci.absent_count, 0) AS absent_install_count,
        COALESCE(ci.unavailable_count, 0) AS device_unavailable_install_count,
        COALESCE(ld.missing_device_count, 0) AS missing_device_count,
        CASE
          WHEN COALESCE(ci.confirmed_count, 0) > 0 THEN 'installed'
          WHEN COALESCE(ci.stale_count, 0) > 0 THEN 'stale'
          WHEN COALESCE(ci.absent_count, 0) > 0 THEN 'absent'
          WHEN COALESCE(ci.unavailable_count, 0) > 0 THEN 'device_unavailable'
          WHEN COALESCE(ci.install_count, 0) > 0 THEN 'unknown_install_state'
          WHEN COALESCE(lc.copy_count, 0) > 0 THEN 'copy_only'
          ELSE 'unknown'
        END AS derived_state
      FROM titles t
      LEFT JOIN (
        SELECT
          local_copies.title_id,
          COUNT(*) AS copy_count
        FROM local_copies
        GROUP BY local_copies.title_id
      ) lc ON lc.title_id = t.id
      LEFT JOIN (
        SELECT
          console_installs.title_id,
          COUNT(*) AS install_count,
          SUM(CASE WHEN install_state = 'observed' THEN 1 ELSE 0 END) AS confirmed_count,
          SUM(CASE WHEN install_state = 'stale' THEN 1 ELSE 0 END) AS stale_count,
          SUM(CASE WHEN install_state = 'absent' THEN 1 ELSE 0 END) AS absent_count,
          SUM(CASE WHEN install_state = 'device_unavailable' THEN 1 ELSE 0 END) AS unavailable_count
        FROM console_installs
        GROUP BY console_installs.title_id
      ) ci ON ci.title_id = t.id
      LEFT JOIN (
        SELECT
          console_installs.title_id,
          SUM(CASE WHEN storage_devices.availability_state = 'unavailable' THEN 1 ELSE 0 END) AS missing_device_count
        FROM console_installs
        INNER JOIN storage_volumes ON storage_volumes.id = console_installs.volume_id
        INNER JOIN storage_devices ON storage_devices.id = storage_volumes.device_id
        GROUP BY console_installs.title_id
      ) ld ON ld.title_id = t.id;
    `);

    db.run(`
      CREATE VIEW IF NOT EXISTS v_title_install_summary AS
      SELECT
        titles.id AS title_id,
        titles.title_id AS external_title_id,
        console_installs.id AS console_install_id,
        console_installs.console_profile_id,
        console_installs.volume_id,
        storage_volumes.stable_volume_key,
        storage_devices.id AS device_id,
        storage_devices.stable_fingerprint AS device_fingerprint,
        console_installs.remote_location_key,
        console_installs.installed_version,
        console_installs.install_state,
        console_installs.mount_state,
        console_installs.format,
        console_installs.first_seen_at,
        console_installs.last_seen_at,
        CASE WHEN console_installs.install_state = 'observed' THEN 1 ELSE 0 END AS is_confirmed_install
      FROM console_installs
      JOIN titles ON titles.id = console_installs.title_id
      JOIN storage_volumes ON storage_volumes.id = console_installs.volume_id
      JOIN storage_devices ON storage_devices.id = storage_volumes.device_id;
    `);

    db.run(`
      CREATE VIEW IF NOT EXISTS v_title_update_status AS
      SELECT
        titles.id AS title_id,
        titles.title_id AS external_title_id,
        (
          SELECT console_installs.installed_version
          FROM console_installs
          WHERE console_installs.title_id = titles.id
            AND console_installs.install_state = 'observed'
          ORDER BY COALESCE(console_installs.last_seen_at, 0) DESC, console_installs.id DESC
          LIMIT 1
        ) AS confirmed_installed_version,
        (
          SELECT console_installs.last_seen_at
          FROM console_installs
          WHERE console_installs.title_id = titles.id
            AND console_installs.install_state = 'observed'
          ORDER BY COALESCE(console_installs.last_seen_at, 0) DESC, console_installs.id DESC
          LIMIT 1
        ) AS confirmed_installed_seen_at,
        (
          SELECT COUNT(*)
          FROM console_installs ci
          WHERE ci.title_id = titles.id
            AND ci.install_state = 'observed'
        ) AS confirmed_install_count
      FROM titles;
    `);

    db.run(`
      CREATE VIEW IF NOT EXISTS v_protection_health AS
      SELECT
        titles.id AS title_id,
        titles.title_id AS external_title_id,
        COALESCE(cp.local_copy_count, 0) AS local_copy_count,
        COALESCE(cp.distinct_copy_device_count, 0) AS distinct_copy_device_count,
        CASE WHEN COALESCE(cp.distinct_copy_device_count, 0) >= 2 THEN 1 ELSE 0 END AS protection_healthy
      FROM titles
      LEFT JOIN (
        SELECT
          local_copies.title_id,
          COUNT(*) AS local_copy_count,
          COUNT(DISTINCT storage_volumes.device_id) AS distinct_copy_device_count
        FROM local_copies
        JOIN storage_volumes ON storage_volumes.id = local_copies.volume_id
        GROUP BY local_copies.title_id
      ) cp ON cp.title_id = titles.id;
    `);
  },
};
