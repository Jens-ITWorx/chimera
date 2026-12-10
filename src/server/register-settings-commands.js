'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { L } = require('../core/localized-message');
const { mountedRoots, resolveAllowedPath } = require('../platform/data-paths');
const { createConsoleProfileService } = require('../services/console-profile-service');
const { PATH_SETTING_KEYS, validateSettingsPaths } = require('./settings-path-policy');
const { prepareSettingsPatch } = require('../services/settings-patch-service');

const PS5_PACKAGE_TRANSPORTS = Object.freeze(['ftp', 'ps5upload-v12']);

function registerSettingsCommands(register, {
  asObject, settings, secrets, consoleProfiles, paths, allowedRoots, defaultGameRoots,
  configuredBackupPaths, normalizePinnedCards, ps4PackageOutputRoot, ps5NativePackageBuilderRoot,
  ps5FpkgBuilderKind, ps5NativePackageOutputRoot, PS5_FPKG_BUILDERS, runConsoleTransport,
  consoleConnection, transfer, ftp,
}) {
  const defaults = (profileView = consoleProfiles) => ({
    consoleProfileContext: profileView.context(),
    ftpHost: settings.get('ftp.host', ''),
    ftpPort: settings.get('ftp.port', '21'),
    ftpPorts: settings.get('ftp.ports', ['1337', '2121', '21']),
    ftpUser: settings.get('ftp.user', ''),
    ftpPass: '',
    ftpPassConfigured: Boolean(profileView.getSecret('ftpPassword')),
    backupPath: settings.get('backupPath', null) || configuredBackupPaths()[0],
    backupPaths: configuredBackupPaths(),
    accentColor: settings.get('accentColor', '#6AA8FF'),
    interfaceDensity: settings.get('interface.density', 'comfortable'),
    payloadLocalPath: settings.get('payload.localPath', '/payloads'),
    payloadRemotePath: settings.get('payload.remotePath', '/data/payloads/'),
    payloadManagerPort: settings.get('payloadManager.port', 8084),
    ezRemoteServerPort: settings.get('ezremote.serverPort', 6701),
    remoteGamePaths: settings.get('remoteGamePaths', []),
    mediaLocalPath: settings.get('mediaLocalPath', '/media'),
    mediaPsNotifyEnabled: settings.get('media.psNotify.enabled', true),
    mediaPsNotifyDiscordDownload: settings.get('media.psNotify.discordDownload', true),
    mediaPsNotifyDiscordConvert: settings.get('media.psNotify.discordConvert', true),
    mediaPsNotifyDiscordUpload: settings.get('media.psNotify.discordUpload', true),
    mediaPsNotifyDiscordDone: settings.get('media.psNotify.discordDone', true),
    mediaPsNotifyDiscordError: settings.get('media.psNotify.discordError', true),
    cheatsRemotePath: settings.get('cheats.remotePath', '/data/etaHEN/cheats/'),
    savemgrPort: settings.get('savemgr.port', 8082),
    discordWebhookUrl: '',
    discordWebhookConfigured: secrets.has('discord.webhookUrl'),
    pinnedCards: normalizePinnedCards(settings.get('pinnedCards', [])),
    autoConnect: settings.get('autoConnect', true),
    timeFormat: settings.get('timeFormat', '24h'),
    language: settings.get('language', 'en'),
    y2jbZipUrl: settings.get('y2jb.zipUrl', ''),
    y2jbFtpPath: settings.get('y2jb.ftpPath', '/data/'),
    webUiEnabled: true,
    webUiPort: Number(process.env.PORT || 6967),
    webUiPublicOrigin: process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '',
    hashConcurrency: settings.get('hash.concurrency', 4),
    gameConversionMode: settings.get('conv.mode', 'pfs'),
    ps4PackageBuilderSha256: settings.get('ps4.packageBuilderSha256', ''),
    ps4PackageBuilderPath: settings.get('ps4.packageBuilderPath', ''),
    ps4PackageOutputPath: ps4PackageOutputRoot,
    ps5NativePackageBuilderPath: ps5NativePackageBuilderRoot(),
    ps5FpkgBuilder: ps5FpkgBuilderKind(),
    ps5PackageTransport: PS5_PACKAGE_TRANSPORTS.includes(settings.get('ps5.packageTransport', 'ftp')) ? settings.get('ps5.packageTransport', 'ftp') : 'ftp',
    ps5NativePackageOutputPath: ps5NativePackageOutputRoot,
    ufs2ToolPath: '',
    exfatToolPath: '',
    osfmountPath: '',
    ufs2Method: 'makefs',
    convOutputDir: settings.get('conv.outputDir', fs.existsSync('/export') ? '/export' : path.join(paths.root, 'exports')),
    convTempDir: settings.get('conv.tempDir', paths.tmp),
    convFtpUpload: settings.get('conv.ftpUpload', false),
    convDeleteAfter: settings.get('conv.deleteAfter', false),
    convPsNotifyEnabled: settings.get('conv.psNotify.enabled', true),
    convPsNotifyOnGameQueued: settings.get('conv.psNotify.onGameQueued', true),
    convPsNotifyOnBatchQueued: settings.get('conv.psNotify.onBatchQueued', true),
    convPsNotifyOnCopyStart: settings.get('conv.psNotify.onCopyStart', true),
    convPsNotifyOnConvertStart: settings.get('conv.psNotify.onConvertStart', true),
    convPsNotifyOnJobDone: settings.get('conv.psNotify.onJobDone', true),
    bpgenOutputDir: settings.get('bpgen.outputDir', fs.existsSync('/export') ? '/export' : ''),
    bpgenFakelibBaseDir: settings.get('bpgen.fakelibBaseDir', ''),
    bpgenFakelibDir: settings.get('bpgen.fakelibDir', ''),
    bpgenSdkPair: settings.get('bpgen.sdkPair', ''),
    bpgenFirmwareLabel: settings.get('bpgen.firmwareLabel', ''),
    psnotifyEnabled: settings.get('psnotify.enabled', true),
    psnotifyPort: settings.get('psnotify.port', 6969),
    elfArsenalPort: settings.get('elfArsenal.port', 6969),
    allowedRoots: allowedRoots(),
  });

  register({
    name: 'settings:get', classification: 'read-only', output: 'SettingsView',
    handler: () => defaults(),
  });

  register({
    name: 'settings:set', classification: 'sensitive', input: 'SettingsPatch', validate: asObject,
    handler: input => {
      const expected = input.consoleProfileContext || consoleProfiles.storedContext();
      return runConsoleTransport(async () => {
      const patch = prepareSettingsPatch(settings, secrets);
      const draftProfiles = createConsoleProfileService({ settings: patch.settings, secrets: patch.secrets });
      const context = expected || draftProfiles.context();
      draftProfiles.assertContext(context);
      const keys = {
        ftpHost: 'ftp.host', ftpPort: 'ftp.port', ftpPorts: 'ftp.ports', ftpUser: 'ftp.user',
        backupPath: 'backupPath', backupPaths: 'backupPaths', accentColor: 'accentColor',
        interfaceDensity: 'interface.density',
        payloadLocalPath: 'payload.localPath', payloadRemotePath: 'payload.remotePath',
        payloadManagerPort: 'payloadManager.port', cheatsRemotePath: 'cheats.remotePath',
        ezRemoteServerPort: 'ezremote.serverPort',
        savemgrPort: 'savemgr.port',
        remoteGamePaths: 'remoteGamePaths', mediaLocalPath: 'mediaLocalPath', pinnedCards: 'pinnedCards',
        autoConnect: 'autoConnect', language: 'language', hashConcurrency: 'hash.concurrency',
        psnotifyEnabled: 'psnotify.enabled', psnotifyPort: 'psnotify.port', allowedRoots: 'allowedRoots',
        elfArsenalPort: 'elfArsenal.port',
        mediaPsNotifyEnabled: 'media.psNotify.enabled',
        mediaPsNotifyDiscordDownload: 'media.psNotify.discordDownload',
        mediaPsNotifyDiscordConvert: 'media.psNotify.discordConvert',
        mediaPsNotifyDiscordUpload: 'media.psNotify.discordUpload',
        mediaPsNotifyDiscordDone: 'media.psNotify.discordDone',
        mediaPsNotifyDiscordError: 'media.psNotify.discordError',
        timeFormat: 'timeFormat',
        y2jbZipUrl: 'y2jb.zipUrl', y2jbFtpPath: 'y2jb.ftpPath',
        gameConversionMode: 'conv.mode', convOutputDir: 'conv.outputDir', convTempDir: 'conv.tempDir', convFtpUpload: 'conv.ftpUpload',
        ps4PackageBuilderSha256: 'ps4.packageBuilderSha256', ps4PackageBuilderPath: 'ps4.packageBuilderPath', ps4PackageOutputPath: 'ps4.packageOutputPath',
        ps5NativePackageBuilderPath: 'ps5.nativePackageBuilderPath', ps5NativePackageOutputPath: 'ps5.nativePackageOutputPath', ps5FpkgBuilder: 'ps5.fpkgBuilder', ps5PackageTransport: 'ps5.packageTransport',
        ps5TrophyUdsContract: 'trophy.ps5.udsContract', ps5TrophyKstuffCompatibility: 'trophy.ps5.kstuffTrophyCompatibility',
        // trophy.ps5.adapterQualified is set only by a recorded hardware qualification (trophy:ps5-qualification:record).
        ps5TrophyPayloadSha256: 'trophy.ps5.payloadSha256',
        ps5NativePackageCompressionWorkers: 'ps5.nativePackageCompressionWorkers', ps5NativePackageFastStoreMinBytes: 'ps5.nativePackageFastStoreMinBytes',
        convDeleteAfter: 'conv.deleteAfter', convPsNotifyEnabled: 'conv.psNotify.enabled',
        convPsNotifyOnGameQueued: 'conv.psNotify.onGameQueued', convPsNotifyOnBatchQueued: 'conv.psNotify.onBatchQueued',
        convPsNotifyOnCopyStart: 'conv.psNotify.onCopyStart', convPsNotifyOnConvertStart: 'conv.psNotify.onConvertStart',
        convPsNotifyOnJobDone: 'conv.psNotify.onJobDone',
        bpgenOutputDir: 'bpgen.outputDir', bpgenFakelibBaseDir: 'bpgen.fakelibBaseDir',
        bpgenFakelibDir: 'bpgen.fakelibDir', bpgenSdkPair: 'bpgen.sdkPair', bpgenFirmwareLabel: 'bpgen.firmwareLabel',
      };
      // The settings page resends the effective values settings:get reports, defaults included.
      const effective = defaults(draftProfiles);
      const current = Object.fromEntries([...PATH_SETTING_KEYS, 'allowedRoots'].map(key => [key, effective[key] !== undefined ? effective[key] : settings.get(keys[key])]));
      input = validateSettingsPaths(input, {
        allowedRoots: allowedRoots(), current,
        permittedRoots: [...mountedRoots(paths.root), ...defaultGameRoots.filter(root => fs.existsSync(root))],
      });
      const previousPassword = draftProfiles.getSecret('ftpPassword');
      if (input.ftpHost !== undefined) {
        if (typeof input.ftpHost !== 'string' || input.ftpHost.length > 253 || /[\s\0/]/.test(input.ftpHost.trim())) {
          throw new Error(L('Invalid console address.', 'Ongeldig consoleadres.'));
        }
        input.ftpHost = input.ftpHost.trim();
      }
      if (input.ftpUser !== undefined && (typeof input.ftpUser !== 'string' || input.ftpUser.length > 128 || /[\0\r\n]/.test(input.ftpUser))) {
        throw new Error(L('Invalid FTP username.', 'Ongeldige FTP-gebruikersnaam.'));
      }
      if (input.ftpPorts !== undefined && (!Array.isArray(input.ftpPorts) || input.ftpPorts.length > 8)) {
        throw new Error(L('Enter up to eight FTP ports.', 'Geef maximaal acht FTP-poorten op.'));
      }
      for (const [key, storeKey] of Object.entries(keys)) {
        if (input[key] === undefined) continue;
        if (key === 'gameConversionMode' && !['pfs', 'ffpfsc'].includes(input[key])) throw new Error('Docker ondersteunt Raw Dumps en FFPFSC; FFPKG/ExFAT vereisen Windows.');
        if (key === 'interfaceDensity' && !['comfortable', 'compact'].includes(input[key])) throw new Error(L('Invalid interface density.', 'Ongeldige interfacedichtheid.'));
        if (key === 'ps4PackageBuilderSha256' && (typeof input[key] !== 'string' || !/^(?:[a-f0-9]{64})?$/.test(input[key]))) throw new Error('Invalid PS4 builder SHA-256.');
        if (key === 'ps4PackageOutputPath') input[key] = resolveAllowedPath(String(input[key] || ''), allowedRoots(), { fallbackRoot: paths.root });
        if (key === 'ps4PackageBuilderPath') {
          input[key] = resolveAllowedPath(String(input[key] || ''), allowedRoots(), { fallbackRoot: paths.root });
          if (!fs.statSync(input[key]).isDirectory()) throw new Error(L('The PS4 builder location must be an existing folder.', 'De PS4-builderlocatie moet een bestaande map zijn.'));
        }
        if (key === 'ps5NativePackageOutputPath') input[key] = resolveAllowedPath(String(input[key] || ''), allowedRoots(), { fallbackRoot: paths.root });
        if (key === 'ps5NativePackageCompressionWorkers') {
          const workers = Number(input[key]);
          if (!Number.isInteger(workers)) throw new Error(L('Invalid PS5 native compressor worker count.', 'Ongeldig PS5-native compressor-workercount.'));
          if (workers <= 0) input[key] = 0;
          else input[key] = Math.min(8, workers);
        }
        if (key === 'ps5NativePackageFastStoreMinBytes') {
          const minBytes = Number(input[key]);
          if (!Number.isInteger(minBytes)) throw new Error(L('Invalid PS5 native fast-store minimum file size.', 'Ongeldige PS5-native fast-store minimumbestandsgrootte.'));
          input[key] = minBytes <= 0 ? 0 : minBytes;
        }
        if (key === 'ps5FpkgBuilder' && !PS5_FPKG_BUILDERS.includes(input[key])) throw new Error('Onbekende PS5 fPKG-builder.');
        if (key === 'ps5PackageTransport' && !PS5_PACKAGE_TRANSPORTS.includes(input[key])) throw new Error(L('Unknown PS5 package transport.', 'Onbekende PS5-pakketoverdracht.'));
        if (key === 'ps5TrophyUdsContract' && !['', 'sonic-allfw-text-v1', 'elf-arsenal-text-v1', 'elf-arsenal-uds-sonic-root-v1'].includes(input[key])) throw new Error('Onbekend PS5 trophycontract.');
        if (key === 'ps5TrophyKstuffCompatibility' && !['', 'external-daemon-safe'].includes(input[key])) throw new Error(L('Invalid kstuff trophy compatibility.', 'Ongeldige kstuff-trophycompatibiliteit.'));
        if (key === 'ps5TrophyPayloadSha256' && !/^(?:[0-9a-f]{64})?$/.test(String(input[key]))) throw new Error(L('The payload hash must be a lowercase SHA-256.', 'De payloadhash moet een SHA-256 in kleine letters zijn.'));
        // Recording a hardware qualification is the owner's explicit act after a supervised test.
        if (key === 'ps5NativePackageBuilderPath') {
          input[key] = resolveAllowedPath(String(input[key] || ''), allowedRoots(), { fallbackRoot: paths.root });
          if (!fs.statSync(input[key]).isDirectory()) throw new Error(L('The PS5 package bridge location must be an existing folder.', 'De PS5-packagebridgelocatie moet een bestaande map zijn.'));
        }
        patch.settings.set(storeKey, key === 'pinnedCards' ? normalizePinnedCards(input[key], { strict: true }) : input[key]);
      }
      for (const key of ['ftpPass', 'discordWebhookUrl']) {
        const value = input[key];
        if (value != null && (typeof value !== 'string' || value.length > 4096 || value.includes('\0'))) {
          throw new Error(key === 'ftpPass'
            ? L('Invalid FTP password.', 'Ongeldig FTP-wachtwoord.')
            : L('Invalid Discord webhook.', 'Ongeldige Discord-webhook.'));
        }
      }
      if (input.ftpPass !== undefined) draftProfiles.setSecret('ftpPassword', input.ftpPass);
      if (input.discordWebhookUrl !== undefined) patch.secrets.set('discord.webhookUrl', input.discordWebhookUrl);
      if (Object.keys(input).some(key => ['ftpHost', 'ftpPort', 'ftpPorts', 'ftpUser', 'payloadManagerPort', 'ezRemoteServerPort', 'savemgrPort', 'elfArsenalPort', 'psnotifyPort'].includes(key))) draftProfiles.syncActiveFromLegacy();
      const transportChanged = ['ftpHost', 'ftpPort', 'ftpPorts', 'ftpUser'].some(key => input[key] !== undefined && JSON.stringify(input[key]) !== JSON.stringify(effective[key]))
        || (input.ftpPass !== undefined && input.ftpPass !== previousPassword);
      if (transportChanged) {
        const running = transfer.activeConsoleJobLabels();
        if (running.length && input.confirmCancelRunningJobs !== true) {
          const names = running.slice(0, 5).join(', ') + (running.length > 5 ? ` +${running.length - 5}` : '');
          throw Object.assign(new Error(L(`Saving these connection details stops what is running: ${names}. Stop it and save?`, `Deze verbindingsgegevens bewaren stopt wat nu loopt: ${names}. Stoppen en bewaren?`)), { code: 'CONNECTION_CHANGE_CANCELS_JOBS', statusCode: 409 });
        }
      }
      patch.commit();
      if (transportChanged) {
        consoleProfiles.assertContext(context);
        consoleConnection.pause();
        transfer.cancelActive();
        if (ftp.isConnected()) await ftp.disconnect();
      }
      return true;
      });
    },
  });
}

module.exports = { registerSettingsCommands };
