'use strict';

function rowsFrom(result) {
  if (!result || !result.length) return [];
  const set = result[0];
  const cols = set.columns || [];
  return set.values.map((valueRow) => {
    const row = {};
    cols.forEach((name, i) => {
      row[name] = valueRow[i];
    });
    return row;
  });
}

function scalar(result) {
  return result?.[0]?.values?.[0]?.[0] ?? null;
}

function quote(value) {
  if (value === null || value === undefined) return 'NULL';
  return `'${String(value).replace(/'/g, "''")}'`;
}

function platformFromGameId(gameId) {
  const id = String(gameId || '').toUpperCase();
  if (id.startsWith('CUSA')) return 'ps4';
  if (id.startsWith('PPSA')) return 'ps5';
  return 'unknown';
}

function copyTypeFromPath(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.pkg') || lower.endsWith('.zip') || lower.endsWith('.7z') || lower.endsWith('.rar')) return 'archive';
  if (lower.endsWith('.img') || lower.endsWith('.bin')) return 'image';
  return 'folder';
}

function normaliseLocationPath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/\/+/g, '/');
}

function deriveVolumeKey(filePath) {
  const normalized = normaliseLocationPath(filePath);
  const trimmed = normalized.replace(/^\/+/, '');
  const parts = trimmed.split('/').filter(Boolean);
  if (!parts.length) return 'legacy:unknown';
  return `legacy:${parts.slice(0, 2).join('/')}`;
}

function deriveDeviceFingerprint(filePath) {
  const normalized = normaliseLocationPath(filePath);
  const trimmed = normalized.replace(/^\/+/, '');
  const parts = trimmed.split('/').filter(Boolean);
  if (!parts.length) return 'legacy:unknown-device';
  return `legacy:${parts[0]}`;
}

function deriveRelativePath(filePath) {
  const normalized = normaliseLocationPath(filePath);
  const trimmed = normalized.replace(/^\/+/, '');
  const parts = trimmed.split('/').filter(Boolean);
  return parts.length > 1 ? parts.slice(1).join('/') : trimmed || 'legacy-root';
}

module.exports = {
  version: 4,
  description: 'Migrate legacy games/backups/version evidence into v3 title/location tables',
  up(database) {
    database.run(`
      CREATE TABLE IF NOT EXISTS migration_reports (
        migration_name TEXT PRIMARY KEY,
        created_at    TEXT    DEFAULT (datetime('now')),
        report_json   TEXT    NOT NULL
      )
    `);

    const gameRows = rowsFrom(database.exec(`
      SELECT id, title, game_id, content_id, version, size, installed, backed_up, ftp_path
      FROM games
      ORDER BY game_id, id
    `));
    const backupRows = rowsFrom(database.exec(`
      SELECT b.id, b.game_id, b.backup_path, g.title, g.version, g.content_id
      FROM backups b
      LEFT JOIN games g ON g.game_id = b.game_id
      ORDER BY b.id
    `));

    if (!gameRows.length && !backupRows.length) {
      database.run(`
        INSERT OR REPLACE INTO migration_reports (migration_name, report_json)
        VALUES ('legacy-to-v3', '${JSON.stringify({
          migration: '0004-migrate-legacy-games-to-v3',
          legacyGames: 0,
          legacyBackups: 0,
          titlesCreated: 0,
          localCopiesCreated: 0,
          consoleInstallsCreated: 0,
          legacyUnverifiedInstalls: [],
          ambiguousVersions: [],
        })}')
      `);
      return;
    }

    const titleCache = new Map();
    const deviceCache = new Map();
    const volumeCache = new Map();
    const versionBuckets = new Map();
    let titlesCreated = 0;
    let localCopiesCreated = 0;
    let consoleInstallsCreated = 0;
    const legacyUnverifiedInstalls = [];

    const getTitleId = (row) => {
      const gameId = row.game_id || '';
      if (titleCache.has(gameId)) return titleCache.get(gameId);

      const platform = platformFromGameId(gameId);
      const existing = scalar(database.exec(`
        SELECT id FROM titles
        WHERE platform = ${quote(platform)}
          AND title_id = ${quote(gameId)}
      `));
      if (existing) {
        titleCache.set(gameId, existing);
        return existing;
      }

      const contentId = row.content_id || '';
      database.run(`
        INSERT INTO titles (platform, title_id, content_id, name, sort_name, region, metadata_source)
        VALUES (
          ${quote(platform)},
          ${quote(gameId)},
          ${quote(contentId)},
          ${quote(row.title || row.title_id || gameId || 'Unknown Title')},
          ${quote(row.title || row.title_id || gameId || 'Unknown Title')},
          'unknown',
          'legacy'
        )
      `);
      const titleId = scalar(database.exec('SELECT last_insert_rowid() as id'));
      titleCache.set(gameId, titleId);
      titlesCreated += 1;
      return titleId;
    };

    const getDeviceId = (pathHint) => {
      const key = `server|${deriveDeviceFingerprint(pathHint)}`;
      if (deviceCache.has(key)) return deviceCache.get(key);

      const fingerprint = deriveDeviceFingerprint(pathHint);
      const existing = scalar(database.exec(`
        SELECT id FROM storage_devices
        WHERE scope = 'server'
          AND stable_fingerprint = ${quote(fingerprint)}
      `));
      if (existing) {
        deviceCache.set(key, existing);
        return existing;
      }

      database.run(`
        INSERT INTO storage_devices (scope, stable_fingerprint, display_name, device_type, availability_state)
        VALUES ('server', ${quote(fingerprint)}, ${quote(`Legacy ${fingerprint}`)}, 'server', 'available')
      `);
      const deviceId = scalar(database.exec('SELECT last_insert_rowid() as id'));
      deviceCache.set(key, deviceId);
      return deviceId;
    };

    const getVolumeId = (pathHint, deviceId) => {
      const volumeKey = deriveVolumeKey(pathHint);
      const cacheKey = `${deviceId}|${volumeKey}`;
      if (volumeCache.has(cacheKey)) return volumeCache.get(cacheKey);

      const existing = scalar(database.exec(`
        SELECT id FROM storage_volumes
        WHERE device_id = ${Number(deviceId)}
          AND stable_volume_key = ${quote(volumeKey)}
      `));
      if (existing) {
        volumeCache.set(cacheKey, existing);
        return existing;
      }

      database.run(`
        INSERT INTO storage_volumes (
          device_id,
          stable_volume_key,
          mount_path,
          can_copy,
          can_play,
          can_install,
          can_mount
        ) VALUES (
          ${Number(deviceId)},
          ${quote(volumeKey)},
          ${quote(`/${volumeKey}`)},
          1,
          1,
          1,
          1
        )
      `);
      const volumeId = scalar(database.exec('SELECT last_insert_rowid() as id'));
      volumeCache.set(cacheKey, volumeId);
      return volumeId;
    };

    const addVersionEvidence = (gameId, version) => {
      if (!version) return;
      const values = versionBuckets.get(gameId) || new Set();
      values.add(String(version));
      versionBuckets.set(gameId, values);
    };

    for (const game of gameRows) {
      addVersionEvidence(game.game_id, game.version);
      const titleId = getTitleId(game);
      if (Number(game.installed) === 1 && game.ftp_path) {
        const volumeId = getVolumeId(game.ftp_path, getDeviceId(game.ftp_path));
        const relativePath = deriveRelativePath(game.ftp_path);
        const remoteKey = `legacy:${normaliseLocationPath(game.ftp_path)}`;
        const installState = 'legacy-unverified';
        const alreadyInstalled = scalar(database.exec(`
          SELECT COUNT(*) AS c FROM console_installs
          WHERE title_id = ${Number(titleId)}
            AND console_profile_id = 'legacy-console'
            AND volume_id = ${Number(volumeId)}
            AND remote_location_key = ${quote(remoteKey)}
        `));
        if (alreadyInstalled) {
          continue;
        }
        database.run(`
          INSERT OR IGNORE INTO console_installs (
            title_id, console_profile_id, volume_id, remote_location_key, install_state,
            installed_version, first_seen_at, last_seen_at, created_at, updated_at
          ) VALUES (
            ${Number(titleId)},
            'legacy-console',
            ${Number(volumeId)},
            ${quote(remoteKey)},
            ${quote(installState)},
            NULL,
            ${Date.now()},
            ${Date.now()},
            datetime('now'),
            datetime('now')
          )
        `);
        consoleInstallsCreated += 1;
        legacyUnverifiedInstalls.push({
          title_id: game.game_id || '',
          title: game.title || '',
          path: remoteKey,
          state: installState,
        });
      }
    }

    for (const backup of backupRows) {
      const gameLike = {
        game_id: backup.game_id,
        content_id: backup.content_id || '',
        title: backup.title || backup.game_id || 'Unknown Title',
        version: backup.version,
      };
      const titleId = getTitleId(gameLike);
      const deviceId = getDeviceId(backup.backup_path);
      const volumeId = getVolumeId(backup.backup_path, deviceId);
      const relativePath = deriveRelativePath(backup.backup_path);
      const copyType = copyTypeFromPath(backup.backup_path);

      const before = scalar(database.exec(`
        SELECT COUNT(*) AS c FROM local_copies
        WHERE title_id = ${Number(titleId)}
          AND volume_id = ${Number(volumeId)}
          AND relative_path = ${quote(relativePath)}
          AND copy_type = ${quote(copyType)}
      `));
      if (before) {
        continue;
      }

      database.run(`
        INSERT INTO local_copies (
          title_id, volume_id, relative_path, copy_type, base_version, version_source,
          availability_state, last_seen_at, created_at, updated_at
        ) VALUES (
          ${Number(titleId)},
          ${Number(volumeId)},
          ${quote(relativePath)},
          ${quote(copyType)},
          ${quote(backup.version || '')},
          'legacy-game.version',
          'available',
          ${Date.now()},
          datetime('now'),
          datetime('now')
        )
      `);
      localCopiesCreated += 1;
    }

    const ambiguousVersions = [];
    for (const [gameId, versions] of versionBuckets.entries()) {
      const values = Array.from(versions.values()).filter((value) => value !== '');
      if (values.length > 1) {
        ambiguousVersions.push({ game_id: gameId, versions: values.sort() });
      }
    }

    database.run(`
      INSERT OR REPLACE INTO migration_reports (migration_name, report_json)
      VALUES (
        'legacy-to-v3',
        ${quote(JSON.stringify({
          migration: '0004-migrate-legacy-games-to-v3',
          legacyGames: gameRows.length,
          legacyBackups: backupRows.length,
          titlesCreated,
          localCopiesCreated,
          consoleInstallsCreated,
          legacyUnverifiedInstalls,
          ambiguousVersions,
        }))}
      )
    `);
  },
};
