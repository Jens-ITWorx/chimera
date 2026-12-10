'use strict';

const path = require('node:path');
const { L } = require('../core/localized-message');
const { classifyLibraryTitle } = require('./library-title-classification');

function classifyDriveKind(device, volume) {
  const text = `${device?.deviceType || ''} ${device?.displayName || ''} ${volume?.mountPath || ''} ${volume?.stableVolumeKey || ''}`.toLowerCase();
  if (/m\.2|nvme|\/mnt\/ext1|\/mnt\/ssd/.test(text)) return 'm2';
  if (/usb|external|\/mnt\/usb|\/mnt\/ext0/.test(text)) return 'usb';
  if (/nfs|smb|network|remote/.test(text)) return 'network';
  return 'internal';
}

// Older scans stored installs as `legacy:/user/app/PPSA…` on a device without
// a console profile. Return the plain console path.
function installPath(remoteLocationKey) {
  return String(remoteLocationKey || '').replace(/\\/g, '/').replace(/^legacy:/, '').trim();
}

function isNativeAppDbLocation(remotePath) {
  const normalized = String(remotePath || '').replace(/\\/g, '/').trim().toLowerCase();
  if (!normalized) return true;
  if (/^(?:app\.db|native|system|ps5-app):/.test(normalized)) return true;
  if (/(?:^|\/)user\/app(?:\/|$)/.test(normalized)) return true;
  return false;
}

function safeFolderTarget(mountPath, sourcePath) {
  const root = String(mountPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const src = String(sourcePath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (!root || !root.startsWith('/')) return null;
  const base = path.posix.basename(src);
  if (!base || base === '.' || base === '..' || base.includes('/') || base.includes('\0')) return null;
  const sub = /(?:^|\/)games\/[^/]+$/i.test(src) ? 'games' : '';
  return sub ? `${root}/${sub}/${base}` : `${root}/${base}`;
}

function createPs5DrivesService({ storageInventory, ftp = null, queueTransfer = null, getConsoleContext = () => null, now = () => Date.now() } = {}) {
  if (!storageInventory || typeof storageInventory.list !== 'function') {
    throw new Error('storageInventory is required for PS5 drives service.');
  }

  const failure = (code, english, dutch) => Object.assign(new Error(L(english, dutch)), { code });
  const selectedContext = () => {
    const context = getConsoleContext();
    if (!context?.id) throw failure('DRIVE_PROFILE_REQUIRED', 'Select a console profile first.', 'Selecteer eerst een consoleprofiel.');
    return { id: String(context.id), revision: Number(context.revision) || 0 };
  };
  const sameContext = expected => {
    const current = selectedContext();
    return current.id === expected.id && current.revision === expected.revision;
  };
  function profileDevices(context) {
    return (storageInventory.list({ scope: 'console' }).devices || []).filter(device =>
      device.scope === 'console' && (device.consoleProfileId === context.id || (context.id === 'legacy-console' && device.consoleProfileId == null)));
  }
  function assertDevice(deviceId) {
    if (!profileDevices(selectedContext()).some(device => device.id === Number(deviceId))) {
      throw failure('DRIVE_PROFILE_MISMATCH', 'This drive does not belong to the selected console.', 'Deze schijf hoort niet bij de geselecteerde console.');
    }
  }

  function overview() {
    const context = selectedContext();
    const inventory = { devices: profileDevices(context) };
    const located = storageInventory.locateTitles({});
    const localBackupTitleIds = new Set(
      (located.records || [])
        .filter(r => r.locationKind === 'local-copy' && r.copyAvailabilityState === 'available')
        .map(r => String(r.titleId || '').toUpperCase()),
    );
    const profileVolumeIds = new Set((inventory.devices || []).flatMap(device => (device.volumes || []).map(volume => Number(volume.id))));
    const consoleInstallsByVolume = new Map();
    // Installs this console reported on a volume of an older device record that
    // has no console profile (the internal SSD, early external scans).
    const unassignedInstalls = [];
    for (const rec of located.records || []) {
      if (rec.locationKind !== 'console-install' || rec.consoleProfileId !== context.id) continue;
      // Console scans record a present install as 'observed' ('installed' only in older fixtures).
      if (rec.installState !== 'observed' && rec.installState !== 'installed') continue;
      const cls = classifyLibraryTitle({ title_id: rec.titleId, name: rec.titleName, ftp_path: rec.relativePath });
      if (cls.kind !== 'game') continue;
      const vid = Number(rec.volumeId);
      if (!profileVolumeIds.has(vid)) { unassignedInstalls.push(rec); continue; }
      if (!consoleInstallsByVolume.has(vid)) consoleInstallsByVolume.set(vid, []);
      consoleInstallsByVolume.get(vid).push(rec);
    }

    // A USB drive named after its raw serial reads better by its size.
    const driveLabel = (device, capacityBytes) => {
      const name = device.friendlyLabel || device.displayName || device.stableFingerprint;
      if (device.friendlyLabel || !/^USB · [0-9A-Z]{10,}$/i.test(String(name))) return name;
      const size = capacityBytes > 0 ? ` · ${capacityBytes >= 1e12 ? (capacityBytes / 1e12).toFixed(1) + ' TB' : Math.round(capacityBytes / 1e9) + ' GB'}` : '';
      return L('USB drive', 'USB-schijf') + size;
    };

    const toGame = (rec, connected) => {
      const nativeAppDb = isNativeAppDbLocation(rec.relativePath);
      const hasServerBackup = localBackupTitleIds.has(String(rec.titleId || '').toUpperCase());
      return {
        titleId: rec.titleId,
        name: rec.titleName || rec.titleId,
        installedVersion: rec.installedVersion || null,
        installState: rec.installState || 'unknown',
        remotePath: rec.relativePath || null,
        lastSeenAt: rec.lastSeenAt || null,
        isNativeAppDb: nativeAppDb,
        hasServerBackup,
        moveMode: !connected ? 'offline' : nativeAppDb ? 'reinstall-or-ps5-settings' : 'ftp-folder-move',
      };
    };

    const drives = [];
    for (const device of inventory.devices || []) {
      const volumes = Array.isArray(device.volumes) && device.volumes.length ? device.volumes : [null];
      for (const volume of volumes) {
        const connected = device.availabilityState === 'available' && volume?.availabilityState === 'available';
        const disconnected = device.availabilityState === 'unavailable' && (!volume || volume.availabilityState === 'unavailable');
        const capacityBytes = volume?.capacityBytes ?? volume?.lastKnownCapacity?.capacityBytes ?? null;
        const freeBytes = volume?.freeBytes ?? volume?.lastKnownCapacity?.freeBytes ?? null;
        const usedBytes = capacityBytes != null && freeBytes != null && capacityBytes >= freeBytes ? capacityBytes - freeBytes : null;
        const percentUsed = capacityBytes > 0 && usedBytes != null ? Math.round((usedBytes / capacityBytes) * 100) : null;
        const kind = classifyDriveKind(device, volume);
        const rawGames = volume ? (consoleInstallsByVolume.get(Number(volume.id)) || []) : [];
        const games = rawGames.map(rec => toGame(rec, connected));
        drives.push({
          deviceId: device.id,
          volumeId: volume ? volume.id : null,
          stableFingerprint: device.stableFingerprint,
          label: driveLabel(device, capacityBytes),
          friendlyLabel: device.friendlyLabel || null,
          deviceType: device.deviceType || 'unknown',
          kind,
          mountPath: volume?.mountPath || null,
          filesystem: volume?.filesystem || null,
          connected,
          availabilityState: connected ? 'available' : disconnected ? 'unavailable' : 'unknown',
          lastSeenAt: device.lastSeenAt || volume?.capacityEvidence?.observedAt || null,
          capacityBytes,
          freeBytes,
          usedBytes,
          percentUsed,
          canForget: disconnected && (device.volumes || []).every(v => v.availabilityState === 'unavailable'),
          gameCount: games.length,
          games,
        });
      }
    }

    // An external SSD seen before format-stamp identities existed shows up a
    // second time as a disconnected drive with the same mount and size. It is the
    // same disk: leave the old record out.
    const visible = drives.filter(drive => drive.connected || !drives.some(other =>
      other.connected && other.kind === drive.kind && other.mountPath && other.mountPath === drive.mountPath &&
      other.capacityBytes != null && other.capacityBytes === drive.capacityBytes));
    drives.length = 0;
    drives.push(...visible);

    // Place unassigned installs on the connected drive mounted at their path, or
    // on the internal SSD for /user/app. Sandbox mounts are not storage.
    let internal = null;
    for (const rec of unassignedInstalls) {
      const remote = installPath(rec.relativePath);
      const host = drives.find(drive => drive.connected && drive.mountPath && remote.startsWith(String(drive.mountPath).replace(/\/+$/, '') + '/'));
      let target = host;
      if (!target && /^\/user\/app\//i.test(remote)) {
        if (!internal) {
          const connected = rec.deviceAvailabilityState === 'available' && rec.volumeAvailabilityState === 'available';
          internal = {
            deviceId: null,
            volumeId: Number(rec.volumeId),
            stableFingerprint: rec.stableFingerprint || null,
            label: L('PS5 internal storage', 'Interne PS5-opslag'),
            friendlyLabel: null,
            deviceType: 'internal',
            kind: 'internal',
            mountPath: null,
            filesystem: null,
            connected,
            availabilityState: connected ? 'available' : 'unknown',
            lastSeenAt: rec.deviceLastSeenAt || null,
            capacityBytes: null,
            freeBytes: null,
            usedBytes: null,
            percentUsed: null,
            canForget: false,
            gameCount: 0,
            games: [],
          };
          drives.push(internal);
        }
        target = internal;
      }
      if (!target || target.games.some(game => game.titleId === rec.titleId)) continue;
      target.games.push(toGame(rec, target.connected));
      target.gameCount = target.games.length;
    }

    const kindOrder = { internal: 0, m2: 1, usb: 2, network: 3 };
    drives.sort((a, b) => {
      if (a.connected !== b.connected) return a.connected ? -1 : 1;
      if (a.connected) return (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9) || a.label.localeCompare(b.label);
      return Number(b.lastSeenAt || 0) - Number(a.lastSeenAt || 0) || a.label.localeCompare(b.label);
    });

    const connectedCount = drives.filter(d => d.connected).length;
    const historicalCount = drives.filter(d => d.availabilityState === 'unavailable').length;
    const unknownCount = drives.length - connectedCount - historicalCount;
    return {
      generatedAt: now(),
      consoleProfileId: context.id,
      consoleProfileRevision: context.revision,
      connectedCount,
      historicalCount,
      unknownCount,
      canMoveGames: typeof queueTransfer === 'function',
      drives,
    };
  }

  function forgetDrive({ deviceId } = {}) {
    assertDevice(deviceId);
    return storageInventory.forgetDevice({ deviceId });
  }

  function renameDrive({ deviceId, label } = {}) {
    assertDevice(deviceId);
    return storageInventory.setFriendlyLabel({ deviceId, label });
  }

  async function moveGame({ titleId, sourceVolumeId, targetVolumeId } = {}) {
    const context = selectedContext();
    const id = String(titleId || '').trim().toUpperCase();
    const srcVid = Number(sourceVolumeId);
    const dstVid = Number(targetVolumeId);
    if (!id) throw Object.assign(new Error(L('Select a game to move.', 'Selecteer een game om te verplaatsen.')), { code: 'DRIVE_MOVE_INPUT' });
    if (!Number.isInteger(srcVid) || srcVid < 1 || !Number.isInteger(dstVid) || dstVid < 1) {
      throw Object.assign(new Error(L('Select both a source and destination drive.', 'Selecteer zowel een bron- als doelschijf.')), { code: 'DRIVE_MOVE_INPUT' });
    }
    if (srcVid === dstVid) {
      throw Object.assign(new Error(L('The game is already on this drive.', 'Deze game staat al op deze schijf.')), { code: 'DRIVE_MOVE_SAME' });
    }
    const state = overview();
    const source = state.drives.find(d => d.volumeId === srcVid);
    const target = state.drives.find(d => d.volumeId === dstVid);
    if (!source || !target) throw Object.assign(new Error(L('One of the selected drives no longer exists.', 'Een van de geselecteerde schijven bestaat niet meer.')), { code: 'DRIVE_MOVE_UNKNOWN' });
    if (!source.connected || !target.connected) {
      throw Object.assign(new Error(L('Both drives must be connected to the PS5 to move a game.', 'Beide schijven moeten op de PS5 aangesloten zijn om een game te verplaatsen.')), { code: 'DRIVE_MOVE_OFFLINE' });
    }
    const game = source.games.find(g => g.titleId === id);
    if (!game) throw Object.assign(new Error(L('This game is not registered on the selected source drive.', 'Deze game staat niet geregistreerd op de gekozen bronschijf.')), { code: 'DRIVE_MOVE_NOT_FOUND' });

    if (game.isNativeAppDb) {
      return {
        ok: false,
        code: 'NATIVE_APPDB_MOVE_UNSUPPORTED',
        mode: 'reinstall-or-ps5-settings',
        titleId: id,
        titleName: game.name,
        targetLabel: target.label,
        targetVolumeId: dstVid,
        hasServerBackup: game.hasServerBackup,
        message: game.hasServerBackup
          ? L(
            `PS5 system games cannot be moved via raw FTP without breaking app.db. Move "${game.name}" in PS5 Settings → Storage, or reinstall it to ${target.label} from your Chimera backup.`,
            `PS5-systeemgames kunnen niet via ruwe FTP verplaatst worden zonder app.db te beschadigen. Verplaats "${game.name}" via PS5 Instellingen → Opslag, of installeer ze opnieuw op ${target.label} vanuit je Chimera-backup.`,
          )
          : L(
            `PS5 system games cannot be moved via raw FTP without breaking app.db. Move "${game.name}" in PS5 Settings → Storage.`,
            `PS5-systeemgames kunnen niet via ruwe FTP verplaatst worden zonder app.db te beschadigen. Verplaats "${game.name}" via PS5 Instellingen → Opslag.`,
          ),
      };
    }

    const sourcePath = String(game.remotePath || '');
    const sourceRoot = String(source.mountPath || '').replace(/\/+$/, '');
    const safePath = value => typeof value === 'string' && value.startsWith('/') && !/[\\\0\r\n]/.test(value) && !value.split('/').some(part => part === '.' || part === '..');
    // Only observed folder-game paths beneath the selected source volume are eligible.
    if (!safePath(sourcePath) || !safePath(sourceRoot) || sourceRoot === '/' || !sourcePath.startsWith(sourceRoot + '/') || !safePath(target.mountPath)) {
      throw failure('DRIVE_MOVE_PATH', 'The recorded game path does not match the selected drives.', 'Het geregistreerde gamepad komt niet overeen met de geselecteerde schijven.');
    }
    const destPath = safeFolderTarget(target.mountPath, sourcePath);
    if (!destPath || !safePath(destPath) || destPath === sourcePath || !destPath.startsWith(String(target.mountPath).replace(/\/+$/, '') + '/')) {
      throw Object.assign(new Error(L('Could not compute a safe destination folder on the target drive.', 'Kon geen veilige doelmap bepalen op de doelschijf.')), { code: 'DRIVE_MOVE_PATH' });
    }
    if (!ftp || typeof ftp.isConnected !== 'function' || !ftp.isConnected()) {
      throw Object.assign(new Error(L('Connect to your PS5 via FTP before moving a folder game.', 'Verbind eerst via FTP met je PS5 om een mapgame te verplaatsen.')), { code: 'DRIVE_MOVE_FTP_OFFLINE' });
    }
    if (typeof queueTransfer !== 'function') {
      throw failure('DRIVE_MOVE_QUEUE_REQUIRED', 'A transfer queue is required for this move.', 'Voor deze verplaatsing is een transferwachtrij nodig.');
    }
    const identity = item => JSON.stringify([item.volumeId, item.deviceId, item.stableFingerprint, item.mountPath]);
    const sourceIdentity = identity(source), targetIdentity = identity(target);
    const assertMoveCurrent = () => {
      if (!sameContext(context)) throw failure('DRIVE_PROFILE_MISMATCH', 'The selected console changed. Review the move again.', 'De geselecteerde console is gewijzigd. Controleer de verplaatsing opnieuw.');
      const current = overview();
      const from = current.drives.find(drive => drive.volumeId === srcVid);
      const to = current.drives.find(drive => drive.volumeId === dstVid);
      if (!from?.connected || !to?.connected || identity(from) !== sourceIdentity || identity(to) !== targetIdentity ||
          !from.games.some(item => item.titleId === id && item.remotePath === sourcePath && !item.isNativeAppDb)) {
        throw failure('DRIVE_MOVE_CHANGED', 'The recorded source or destination changed. Review the move again.', 'De geregistreerde bron of bestemming is gewijzigd. Controleer de verplaatsing opnieuw.');
      }
    };
    const queued = queueTransfer('move', {
      label: `${game.name} → ${target.label}`, gameId: id, remotePath: destPath,
      // Rename is not idempotent and has no durable executor. Do not replay an uncertain move.
      maxAttempts: 1, cancellable: false,
      idempotencyKey: JSON.stringify(['drive-move', context.id, srcVid, dstVid, id]),
    }, async ({ client, throwIfCancelled = () => {} }) => {
      const activeClient = client || ftp;
      if (typeof activeClient.renameRemote !== 'function' || typeof activeClient.listEntries !== 'function') {
        throw failure('DRIVE_MOVE_UNSUPPORTED', 'The active FTP client cannot verify and move folders.', 'De actieve FTP-client kan mappen niet controleren en verplaatsen.');
      }
      const inspect = async remotePath => {
        const entries = await activeClient.listEntries(path.posix.dirname(remotePath));
        if (!Array.isArray(entries)) throw failure('DRIVE_MOVE_LIST', 'Could not verify the remote folder.', 'Kon de map op de console niet controleren.');
        return entries.find(entry => entry.name === path.posix.basename(remotePath));
      };
      throwIfCancelled(); assertMoveCurrent();
      const before = await inspect(sourcePath);
      if (!before?.isDirectory || await inspect(destPath)) {
        throw failure('DRIVE_MOVE_COLLISION', 'The source folder is missing or the destination already exists. Nothing was moved.', 'De bronmap ontbreekt of de bestemming bestaat al. Er is niets verplaatst.');
      }
      throwIfCancelled(); assertMoveCurrent();
      // A lost reply after rename can also mean it succeeded. Never replay it.
      try {
        await activeClient.renameRemote(sourcePath, destPath);
        if (!sameContext(context) || await inspect(sourcePath) || !(await inspect(destPath))?.isDirectory) throw new Error('Move post-check incomplete');
      } catch {
        throw failure('DRIVE_MOVE_OUTCOME_UNKNOWN', 'Move outcome is uncertain. Scan both drives before retrying.', 'Het resultaat is onzeker. Scan beide schijven voordat je opnieuw probeert.');
      }
      return { state: 'moved', from: sourcePath, to: destPath };
    });
    return { ok: true, mode: 'ftp-folder-move', queued: true, jobId: queued?.jobId || null, titleId: id, from: sourcePath, to: destPath, targetLabel: target.label };
  }

  return Object.freeze({ overview, forgetDrive, renameDrive, moveGame });
}

module.exports = { createPs5DrivesService, classifyDriveKind, isNativeAppDbLocation, safeFolderTarget, installPath };
