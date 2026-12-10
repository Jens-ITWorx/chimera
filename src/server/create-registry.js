'use strict';
const { copyOutputFile } = require('../core/output-file');
const { L } = require('../core/localized-message');
const { createPrimaryAutoloadObserver, readBuildIdentity } = require('../services/fixed-runtime-evidence');
const { createPs5UploadBootEvidenceObserver, createPs5UploadLoaderInspector, listYouTubeBootTitles } = require('../services/ps5upload-boot-evidence');
const { createGarlicOperationCoordinator } = require('../services/garlic-operation-coordinator');

const { registerNativeHomebrewCommands } = require('./register-native-homebrew-commands');
const { createCompanionPairingService } = require('../services/companion-pairing-service');
const { createCompanionActionsService, ps5InstallTvJobs, ps5PackageTvJobs } = require('../services/companion-actions-service');
const { createPs5ConsolePackageChainService } = require('../services/ps5-console-package-chain-service');
const { createCompanionCoverRenderer, ICON_SIZE } = require('../services/companion-cover-renderer');
const { guardedGameFolder } = require('../core/console-delete-guard');
const upstreamRegister = require('../services/upstream-register');
const { createProsperoStoreCatalogService } = require('../services/prospero-store-catalog-service');
const { createConsoleIconCache } = require('../services/console-icon-cache');

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const { CommandRegistry, setSessionExpertMode } = require('../core/command-registry');
const { mountedRoots, distinctStorageRoots, normalizeAllowedRoots, resolveAllowedPath } = require('../platform/data-paths');
const { registerSettingsCommands } = require('./register-settings-commands');
const { registerTransferCommands } = require('./register-transfer-commands');
const { readBuildInfo } = require('../platform/build-info');
const { hashFile } = require('../hashing');
const { sampledVerificationApplies } = require('../services/remote-package-digest');
const { createPs5PackageStager } = require('../services/ps5-package-stager');
const { resumableDownload } = require('../core/resumable-download');
const { createElfArsenalClient } = require('../services/elf-arsenal-client');
const { scanLocalLibraries } = require('../services/local-library-scanner');
const { createLibraryTitleFolderService } = require('../services/library-title-folders-service');
const { createLibraryScrubService } = require('../services/library-scrub-service');
const { createTransferService } = require('../services/transfer-service');
const { createTransferSpaceService } = require('../services/transfer-space-service');
// Not offered until the translation is complete. An imported language file is always the user's choice.
const HIDDEN_BUNDLED_LANGUAGES = new Set(['fr']);
const { locationRank } = require('../services/console-location');
const { createConsoleConnectionService, sameFtpTarget } = require('../services/console-connection-service');
const { createVerifiedBackupService } = require('../services/verified-backup-service');
const { createConversionService } = require('../services/conversion-service');
const { createOperationsService } = require('../services/operations-service');
const { createEcosystemService } = require('../services/ecosystem-service');
const { createEcosystemIntelligenceService } = require('../services/ecosystem-intelligence-service');
const { createUpstreamBindingRegistryService } = require('../services/upstream-binding-registry-service');
const { createUnifiedAutoloaderService } = require('../services/unified-autoloader-service');
const { createWebsrvDiscoveryService } = require('../services/websrv-discovery-service');
const { createRemotePlayIntelligenceService } = require('../services/remote-play-intelligence-service');
const { createShadps4LibraryService } = require('../services/shadps4-library-service');
const { createPlatformArtifactStagingService } = require('../services/platform-artifact-staging-service');
const { createPlatformOperationService } = require('../services/platform-operation-service');
const { createShadps4LaunchAdapterService } = require('../services/shadps4-launch-adapter-service');
const { createPlatformControlCenterService } = require('../services/platform-control-center-service');
const { createGameUpdateService } = require('../services/game-update-service');
const { createPs5DebugReadonlyClient } = require('../services/ps5debug-readonly-client');
const { createRemotePlayService } = require('../services/remote-play-service');
const { createBackupReplicationService } = require('../services/backup-replication-service');
const { createPayloadRuntimeService } = require('../services/payload-runtime-service');
const { createPayloadUpdateRecovery } = require('../services/payload-update-recovery');
const { createPublishedPayloadCatalog } = require('../services/published-payload-catalog');
const { createChimeraBeaconClient } = require('../services/chimera-beacon-client');
const { createEzRemoteServerClient, buildDownloadRequest, DEFAULT_DESTINATION_ROOTS } = require('../services/ezremote-server-client');
const { createConsoleProfileService } = require('../services/console-profile-service');
const { createCompanionWorkerService } = require('../services/companion-worker-service');
const { registerPs5Control } = require('./register-ps5-control');
const { createActivityModel } = require('../services/activity-model');
const { createAuditLogService } = require('../services/audit-log-service');
const { createPs5KlogService } = require('../services/ps5-klog-service');
const { createTotpService } = require('../security/totp');
const { createNotificationService } = require('../services/notification-service');
const { createSourceClassificationService } = require('../services/source-classification-service');
const { sanitizeOverride, annotateRegionalVariants } = require('../services/game-metadata-view');
const { assertReadOnlySql } = require('../security/read-only-sql');
const { registerFunctionalModules } = require('./register-functional-modules');
const { registerCommunityPlatform } = require('./register-community-platform');
const { registerPs5TrophyModule } = require('./register-ps5-trophies');
const registerBackporkGenerator = require('../ipc/backpork-gen');
const { notify: sendPs5Notification } = require('../../PSNotifyModule');
const { reconcileConsoleScan } = require('../services/console-scan-reconciler');
const { readFormatStamps, applyFormatStamps } = require('../services/ps5-extended-storage-identity');
const { createCompatibilityProviderService, createSqliteCompatibilityRepository } = require('../services/compatibility-provider-service');
const { createCompatibilityGuidanceService } = require('../services/compatibility-guidance-service');
const { createMediaImportService } = require('../services/media-import-service');
const { createPs4PackageBackupService } = require('../services/ps4-package-backup-service');
const { createPs4PkgBuilderProvider } = require('../services/ps4-pkg-builder-provider');
const { createV3Repositories } = require('../services/v3-repositories');
const { registerPs4PackageManifest } = require('../services/ps4-package-registration-service');
const { createPs5NativePackageService } = require('../services/ps5-native-package-service');
const { createPs5FolderConversionService } = require('../services/ps5-folder-conversion-service');
const { createFakelibStore } = require('../services/ps5-fakelib-store');
const { A8_DISTINCT_CONTROL, A10_TRANSITION_CONTROL, createPs5NativePkgBuilderProvider } = require('../services/ps5-native-pkg-builder-provider');
const { createPs5PlaintextFpkgBuilderProvider } = require('../services/ps5-plaintext-fpkg-builder-provider');
const { createPs5FpkgConsoleReadinessService } = require('../services/ps5-fpkg-console-readiness');
const PS5_FPKG_BUILDERS = Object.freeze(['libprospero', 'ps5upload-plaintext']);
const { registerPs5NativePackageManifest, registerPs5NativePackageManifestAsync } = require('../services/ps5-native-package-registration-service');
const { normalizePs5BuilderManifest } = require('../services/ps5-builder-provenance');
const { comparePs5PackageSets } = require('../services/ps5-package-comparison-service');
const { createPs5UpstreamControlPackageService } = require('../services/ps5-upstream-control-package-service');
const { createPs5LaunchReferencePackageService } = require('../services/ps5-launch-reference-package-service');
const { createPs5ConsoleFtpProvider, createPs5ConsoleStagingService } = require('../services/ps5-console-staging-service');
const { createPs5FpkgReadinessService } = require('../services/ps5-fpkg-readiness-service');
const { createPs5UploadProfileProvider } = require('../services/ps5upload-profile-provider');
const { createPs5ProfileManagementService } = require('../services/ps5-profile-management-service');
const { createPs5UploadRuntimeService } = require('../services/ps5upload-runtime-service');
const { createPs5UploadV12Engine, PS5UPLOAD_V12 } = require('../services/ps5upload-v12-engine');
const { createPs5UploadV12PackageStager } = require('../services/ps5-package-stager-v12');
const { createPs5UploadV12InstallProvider } = require('../services/ps5upload-v12-install-provider');
const { P15_SHELLUI_TRANSITION_DIAGNOSTIC, createPs5UploadPackageInstallerProvider } = require('../services/ps5upload-package-installer-provider');
const { createShadowMountControlService } = require('../services/shadowmount-control-service');
const { P15_A10_RUNTIME_PROFILE } = require('../services/ps5-p15-a10-runtime-profile');
const { CONFIRMATIONS: P15_A10_CONFIRMATIONS, createP15A10RuntimeStageService } = require('../services/ps5-p15-a10-runtime-stage-service');
const { CONFIRMATION: P15_R2_CONFIRMATION, PPSA_ARTIFACT, TITLE_ID: P15_R2_TITLE_ID, A10_OBSERVER: P15_R2_OBSERVER, PRODUCTION_RUNTIME: P15_R2_PRODUCTION_RUNTIME } = require('../services/ps5-p15-r2-qualification');
const { createP15R2InstalledContentVerifier } = require('../services/ps5-p15-r2-installed-content-verifier');
const { createP15R2QualificationService } = require('../services/ps5-p15-r2-qualification-service');
const { classifyPs5FpkgKstuffRuntimeObservation } = require('../services/ps5-fpkg-kstuff-runtime-identity');
const { createEtaHenDpiV2PackageInstaller } = require('../services/etahen-dpi-v2-package-installer');
const { createPs5PkgManagerClient } = require('../services/ps5-pkg-manager-client');
const { createPs5NativePackageInstallService } = require('../services/ps5-native-package-install-service');
const { createPs5InstallTargetObserver } = require('../services/ps5-install-target-evidence');
const { createPs5FpkgControlCandidateService } = require('../services/ps5-fpkg-control-candidate-service');
const { createPs5FpkgDistinctControlPackageService } = require('../services/ps5-fpkg-distinct-control-package-service');
const { assessPs5FpkgControlMetadata } = require('../services/ps5-fpkg-control-metadata-assessment');
const { CONFIRMATION: A8_CONTROL_INSTALL_CONFIRMATION, REQUIRED_SCAN_ROOTS: A8_CONTROL_INSTALL_ROOTS, createPs5FpkgDistinctControlInstallGate } = require('../services/ps5-fpkg-distinct-control-install-gate');
const { createEtahenLinkInventoryService } = require('../services/etahen-link-inventory-service');

const XAVATAR_COMPANION = Object.freeze({
  name: "Lapy's Avatar Changer",
  titleId: 'LAPY20016',
  contentId: 'ED1234-LAPY20016_00-0000000000000000',
  version: '1.00',
  size: 64_552_960,
  sha256: '32515b8253a027bbe65b95f574fb1484020bb0d65d6d0f6e418cb73ab739f2b3',
  sourceUrl: 'https://pkg-zone.com/details/LAPY20016',
  downloadUrl: 'https://pkg-zone.com/download/ps5/LAPY20016/1.00',
});

function asObject(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(L('A JSON object is required.', 'Een JSON-object is vereist.'));
  return value;
}

const SUPPORTED_PINNED_CARDS = new Set([
  'payload-update', 'payload-mgr', 'psnotify', 'xavatar-convert', 'xavatar-library',
  'transfers', 'games', 'cheats', 'media', 'backups', 'dash-savemgr',
]);

function normalizePinnedCards(value, { strict = false } = {}) {
  if (!Array.isArray(value)) {
    if (strict) throw new Error(L('Dashboard favorites must be stored as a list.', 'Dashboardfavorieten moeten als lijst worden opgeslagen.'));
    return [];
  }
  return [...new Set(value.map(item => String(item || '')).filter(item => SUPPORTED_PINNED_CARDS.has(item)))];
}

function createRegistry({ db, ftp, settings, secrets, paths, logger, capabilities, broadcast, appRoot, storageObserver }) {
  let ps5PackageOrganization = null;
  const storedPinnedCards = settings.get('pinnedCards', []);
  const pinnedCards = normalizePinnedCards(storedPinnedCards);
  if (JSON.stringify(pinnedCards) !== JSON.stringify(storedPinnedCards)) settings.set('pinnedCards', pinnedCards);
  const registry = new CommandRegistry({
    platform: 'server',
    audit: event => logger.audit('command', {
      ...event,
      consoleProfileId: consoleProfiles?.activeId?.() || null,
    }),
  });

  const register = definition => registry.register(definition);
  const mediaImports = createMediaImportService({ root: path.join(paths.root, 'media-imports'), db });
  registry.mediaImports = mediaImports;
  const compatibilityEvidence = createCompatibilityProviderService({ repository: createSqliteCompatibilityRepository({ db }), providers: [] });
  const compatibilityGuidance = createCompatibilityGuidanceService({ compatibility: compatibilityEvidence });
  const defaultGameRoots = ['/games/ps4', '/games/ps5', '/games/ps5-releases', '/games/ps4-releases'].filter(root => !root.endsWith('-releases') || fs.existsSync(root));
  const configuredBackupPaths = () => {
    const stored = settings.get('backupPaths', null);
    return distinctStorageRoots(Array.isArray(stored) && stored.filter(Boolean).length ? stored.filter(Boolean) : defaultGameRoots);
  };
  const allowedRoots = () => {
    const stored = settings.get('allowedRoots', null);
    const roots = Array.isArray(stored) ? [...stored] : [];
    for (const root of mountedRoots(paths.root)) roots.push(root);
    for (const root of defaultGameRoots) if (fs.existsSync(root)) roots.push(root);
    return normalizeAllowedRoots(roots.length ? roots : null, paths.root);
  };
  const ps4PackageOutputRoot = resolveAllowedPath(String(settings.get('ps4.packageOutputPath', path.join(paths.backups, 'ps4-packages'))), allowedRoots(), { fallbackRoot: paths.root });
  const currentPs4PackageBuilder = () => createPs4PkgBuilderProvider({ toolRoot: settings.get('ps4.packageBuilderPath', ''), expectedSha256: settings.get('ps4.packageBuilderSha256', null), allowedWorkRoots: [ps4PackageOutputRoot], allowedSourceRoots: allowedRoots() });
  const ps4PackageBuilder = Object.freeze({
    probe: input => currentPs4PackageBuilder().probe(input),
    build: input => currentPs4PackageBuilder().build(input),
  });
  const registerPs4PackageSet = async manifest => {
    return registerPs4PackageManifest({ db, outputRoot: ps4PackageOutputRoot, manifest });
  };
  const ps4PackageBackups = createPs4PackageBackupService({
    allowedRoots: () => [...allowedRoots(), ps4PackageOutputRoot],
    outputRoot: ps4PackageOutputRoot,
    stateFile: path.join(paths.config, 'ps4-package-jobs.json'),
    provider: ps4PackageBuilder,
    registrar: registerPs4PackageSet,
  });
  registry.ps4PackageBackups = ps4PackageBackups;
  // Packages checked once (right after the build, at registration) are not read again for every
  // install after a restart, unless the file changed. The PS5-side check after upload stays.
  require('../hashing').configureHashStore({ stateFile: path.join(paths.config, 'file-digests.json') });
  const hostStorageReservations=require('../services/storage-reservation-service').createStorageReservationService({stateFile:path.join(paths.config,'storage-reservations.json'),reconcileOwner:record=>ps5NativePackages.inspectCapacityOwner(record)});
  registry.storageReservations = hostStorageReservations;
  const ps5NativePackageOutputRoot = resolveAllowedPath(String(settings.get('ps5.nativePackageOutputPath', path.join(paths.backups, 'ps5-native-packages'))), allowedRoots(), { fallbackRoot: paths.root });
  const ps5NativePackageBuilderRoot = () => String(settings.get('ps5.nativePackageBuilderPath', '') || '/opt/chimera-prospero-bridge');
  const ps5FpkgBuilderKind = () => (PS5_FPKG_BUILDERS.includes(settings.get('ps5.fpkgBuilder', 'libprospero')) ? settings.get('ps5.fpkgBuilder', 'libprospero') : 'libprospero');
  const ps5PlaintextFpkgBuilderRoot = () => String(settings.get('ps5.plaintextFpkgBuilderPath', '') || '/opt/chimera-fpkg-cli');
  // The plaintext builder (owner decision 2026-10-22) is opt-in; LibProsperoPkg stays the default.
  const currentPs5NativePackageBuilder = () => ps5FpkgBuilderKind() === 'ps5upload-plaintext'
    ? createPs5PlaintextFpkgBuilderProvider({ toolRoot: ps5PlaintextFpkgBuilderRoot(), allowedWorkRoots: [ps5NativePackageOutputRoot], allowedSourceRoots: allowedRoots() })
    : createPs5NativePkgBuilderProvider({
    toolRoot: ps5NativePackageBuilderRoot(),
    allowedWorkRoots: [ps5NativePackageOutputRoot],
    allowedSourceRoots: allowedRoots(),
  });
  const ps5NativePackageBuilder = Object.freeze({
    probe: input => currentPs5NativePackageBuilder().probe(input),
    inspectBackup: input => currentPs5NativePackageBuilder().inspectBackup(input),
    build: input => currentPs5NativePackageBuilder().build(input),
    buildDistinctControl: input => currentPs5NativePackageBuilder().buildDistinctControl(input),
    inspectPackage: input => currentPs5NativePackageBuilder().inspectPackage(input),
    validatePackage: input => currentPs5NativePackageBuilder().validatePackage(input),
  });
  const ps5NativePackages = createPs5NativePackageService({
    capacityReservations:hostStorageReservations,
    allowedRoots: () => [...allowedRoots(), ps5NativePackageOutputRoot],
    outputRoot: ps5NativePackageOutputRoot,
    stateFile: path.join(paths.config, 'ps5-native-package-jobs.json'),
    packageSetActive: id => createV3Repositories(db).packageSets.listCatalog().some(set => set.id === Number(id)),
    artifactAvailable: filename => ps5PackageOrganization?.assertArtifactAvailable(filename),
    provider: ps5NativePackageBuilder,
    importProvider: () => createPs5NativePkgBuilderProvider({ toolRoot: ps5NativePackageBuilderRoot(), allowedWorkRoots: [ps5NativePackageOutputRoot], allowedSourceRoots: allowedRoots() }),
    registrar: async (manifest, job) => {
      manifest = normalizePs5BuilderManifest(manifest);
      const published = job?.sourceSelection ? await ps5FolderConversion.publish(job, manifest) : null;
      published?.assertCurrent();
      const registration = await registerPs5NativePackageManifestAsync({ db, outputRoot: published?.root || (job?.importInPlace && job.importRoot) || ps5NativePackageOutputRoot, manifest: published?.manifest || manifest, storage: published?.storage });
      const cleanup = published ? await ps5FolderConversion.finalize(job, manifest, published) : null;
      // A job resumed during start-up may finish before the notification service exists; never let that fail the registration.
      try { notificationService.emit('conversion-finished', { title: 'A .pkg is ready', message: `${String(manifest?.title?.titleId || 'A game')} has a new .pkg in the library. Installing is a separate step.`, severity: 'info', dedupeKey: String(job?.id || manifest?.title?.titleId || '') }).catch(error => logger.warn(`[notifications] ${error.message}`)); } catch (_) { /* notifications are optional */ }
      return { ...registration, ...(published ? { cleanup, folderOutput: published.relativePath, publishedArtifacts: published.manifest.components.map(({ id, absolutePath, sha256, size }) => ({ id, absolutePath, sha256, size })) } : {}) };
    },
  });
  registry.ps5NativePackages = ps5NativePackages;
  const ps5FakelibStore = createFakelibStore({ root: path.join(paths.config, 'ps5-fakelib'), allowedRoots });
  const ps5FolderConversion = createPs5FolderConversionService({ keepTrophyFiles: (titleId, applicationPath) => registry.ps5Trophies?.keepTrophyFiles(titleId, applicationPath), capacityReservations:hostStorageReservations, targetFirmware: () => currentPackageTargetFirmware(), fakelibSource: () => { const imported = ps5FakelibStore.activePath(); if (imported) return imported; const dir = String(settings.get('bpgen.fakelibDir', '') || ''); if (!dir) return null; try { return resolveAllowedPath(dir, allowedRoots(), { fallbackRoot: paths.root }); } catch (_) { return null; } }, listTitles: filter => db.listLibraryTitles(filter), allowedRoots, packages: ps5NativePackages, archiveStateRoot: path.join(paths.config, 'ps5-archive-preparations') });
  // A folder check that a restart or deploy interrupted starts again by itself: it only reads the
  // local folder. Only checks younger than a day, and only when no newer job exists for that source.
  setImmediate(() => {
    if(ps5NativePackages.stateStatus().recoveryRequired){logger.warn('[ps5-folder] Package job history requires explicit recovery; automatic analysis was not started.');return;}
    const all = ps5NativePackages.list();
    for (const job of all.filter(item => item.phase === 'analysis_interrupted' && Date.now() - Number(item.createdAt || 0) < 24 * 60 * 60 * 1000 && item.sourceSelection?.copyId)) {
      const newer = all.some(other => other.id !== job.id && Number(other.createdAt) > Number(job.createdAt) && other.sourceSelection?.sourceKey === job.sourceSelection.sourceKey);
      if (newer) continue;
      ps5FolderConversion.prepare({ titleId: job.titleId, ...job.sourceSelection })
        .then(() => logger.info('[ps5-folder] Interrupted folder check started again', { titleId: job.titleId }))
        .catch(error => logger.warn(`[ps5-folder] Folder check could not start again: ${error.message}`));
    }
  });
  const ps5PkgManager = createPs5PkgManagerClient({
    consoleHost: () => settings.get('ftp.host', ''),
  });
  registry.ps5PkgManager = ps5PkgManager;
  const ps5ProfileRuntime = createPs5UploadRuntimeService({
    observeBootExecution: createPs5UploadBootEvidenceObserver({ftp,tmpRoot:paths.tmp||paths.cache,
      getContext:()=>({...consoleProfiles.context(),host:settings.get('ftp.host',''),ftpPort:Number(ftp.connectionIdentity?.()?.port||settings.get('ftp.port',21)),connectionRevision:ftp.connectionRevision?.()})}),
    payloadReceiptFile: path.join(paths.config, 'ps5upload-production-loader-receipt.json'),
    enginePath: settings.get('ps5.profileEnginePath', '/payloads/ps5upload/5.4.19/ps5upload-engine-static'),
    payloadPath: settings.get('ps5.profilePayloadPath', '/payloads/ps5upload/5.4.19/ps5upload.elf'),
    dpiPath: settings.get('ps5.profileDpiPath', '/payloads/ps5upload/5.4.19/ezremote-dpi.elf'),
    consoleHost: () => settings.get('ftp.host', ''),
    logger,
  });
  registry.ps5ProfileRuntime = ps5ProfileRuntime;
  const inspectPs5UploadLoader=createPs5UploadLoaderInspector({ftp,tmpRoot:paths.tmp||paths.cache,
    listTitles:()=>listYouTubeBootTitles(db),
    getContext:()=>({...consoleProfiles.context(),host:settings.get('ftp.host',''),ftpPort:Number(ftp.connectionIdentity?.()?.port||settings.get('ftp.port',21)),connectionRevision:ftp.connectionRevision?.()})});
  const ps5P15A10Runtime = createPs5UploadRuntimeService({
    payloadReceiptFile: path.join(paths.config, 'ps5upload-a10-loader-receipt.json'),
    enginePath: P15_A10_RUNTIME_PROFILE.engine.path,
    payloadPath: P15_A10_RUNTIME_PROFILE.payload.path,
    dpiPath: settings.get('ps5.profileDpiPath', '/payloads/ps5upload/5.4.19/ezremote-dpi.elf'),
    expectedEngineSha256: P15_A10_RUNTIME_PROFILE.engine.sha256,
    expectedPayloadSha256: P15_A10_RUNTIME_PROFILE.payload.sha256,
    diagnostic: {
      identity: P15_A10_RUNTIME_PROFILE.identity,
      baseRevision: P15_A10_RUNTIME_PROFILE.baseRevision,
      observationSchema: P15_A10_RUNTIME_PROFILE.observationSchema,
      sourceSha256: P15_A10_RUNTIME_PROFILE.sourceSha256,
      diffSha256: P15_A10_RUNTIME_PROFILE.diffSha256,
    },
    consoleHost: () => settings.get('ftp.host', ''),
    logger,
  });
  const ps5P15A10RuntimeStage = createP15A10RuntimeStageService({
    productionRuntime: ps5ProfileRuntime,
    diagnosticRuntime: ps5P15A10Runtime,
  });
  registry.ps5P15A10Runtime = ps5P15A10Runtime;
  registry.ps5P15A10RuntimeStage = ps5P15A10RuntimeStage;
  const ps5PackageRegistrationObserver = createShadowMountControlService({
    getContext: () => ({ ...consoleProfiles.context(), host: settings.get('ftp.host', ''), shadowMountPort: Number(settings.get('shadowmount.port', 10101)) }),
    journalRoot: path.join(paths.root || paths.cache, 'shadowmount-audit'),
  });
  const currentPackageTargetFirmware = () => {
    const profiles = consoleProfiles.list();
    return require('../services/ps5-package-firmware').selectPackageTargetFirmware(profiles,
      settings.get(`operations.firmwareObserved.${profiles.activeId || 'legacy-console'}`, null),
      settings.get('operations.compatibility', {})?.firmware || null);
  };
  const currentPs5NativePackageInstaller = (input = {}) => {
    const titleId = String(input?.titleId || '').toUpperCase();
    const diagnosticLane = titleId === A10_TRANSITION_CONTROL.titleId || titleId === P15_R2_TITLE_ID;
    const runtime = diagnosticLane ? ps5P15A10Runtime : ps5ProfileRuntime;
    return createPs5UploadPackageInstallerProvider({
    engineOrigin: settings.get('ps5.profileEngineOrigin', 'http://127.0.0.1:19113'),
    consoleHost: settings.get('ftp.host', ''),
    packageRoot: ps5NativePackageOutputRoot,
    allowedPackageRoots: allowedRoots,
    firmwareProvider: currentPackageTargetFirmware,
    getEtaHenConfig: () => ecosystem.getEtaHenConfig(),
    getRuntimeIdentity: () => runtime.runtimeIdentity(),
    getRegistrationEvidence: input => ps5PackageRegistrationObserver.registrationEvidence(input),
    launchDiagnostic: diagnosticLane ? P15_SHELLUI_TRANSITION_DIAGNOSTIC : null,
    dpiV2Installer: createEtaHenDpiV2PackageInstaller({
      consoleHost: settings.get('ftp.host', ''), packageRoot: ps5NativePackageOutputRoot,
      allowedPackageRoots: allowedRoots,
      createPackageHandoff: artifact => ps5NativePackages.expose({
        filePath: artifact.filePath, sha256: artifact.sha256, size: artifact.size,
        origin: process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '',
        ttlMs: 60 * 60 * 1000,
      }),
    }),
    ensureDpi: () => runtime.ensureDpi(),
    restorePayload: () => runtime.startPayload(),
    });
  };
  // With the v12 transport the installation also runs through v12: its helper replaces a running
  // 5.4.19 helper on the console (2026-11-15 live), so a v12 upload cannot be installed by 5.4.19.
  // Switch the transport only while no installation is running.
  const v12Transport = () => settings.get('ps5.packageTransport', 'ftp') === 'ps5upload-v12';
  const ps5V12InstallProvider = () => createPs5UploadV12InstallProvider({
    engine: ps5UploadV12Engine,
    inspectComponent: (component, onProgress) => currentPs5NativePackageInstaller().inspectComponent(component, onProgress),
    consoleHost: () => settings.get('ftp.host', ''),
  });
  const installRoute = () => (v12Transport() ? ps5V12InstallProvider() : currentPs5NativePackageInstaller());
  const ps5NativePackageInstaller = Object.freeze({
    probe: input => currentPs5NativePackageInstaller().probe(input),
    preflight: input => installRoute().preflight(input),
    preflightInstall: input => installRoute().preflightInstall(input),
    start: input => installRoute().start(input),
    install: input => installRoute().install(input),
    fallback: input => currentPs5NativePackageInstaller().fallback(input),
    status: input => installRoute().status(input),
    installStatus: input => installRoute().installStatus(input),
    cancel: input => installRoute().cancel(input),
    preflightLaunch: input => currentPs5NativePackageInstaller(input).preflightLaunch(input),
    registerIfRequired: input => currentPs5NativePackageInstaller(input).registerIfRequired(input),
    launch: input => currentPs5NativePackageInstaller(input).launch(input),
    observeLaunch: input => currentPs5NativePackageInstaller(input).observeLaunch(input),
    observeRuntime: input => currentPs5NativePackageInstaller(input).observeRuntime(),
  });
  const ps5UpstreamControlPackage = createPs5UpstreamControlPackageService({
    outputRoot: ps5NativePackageOutputRoot,
    stateFile: path.join(paths.config, 'ps5-upstream-control-package.json'),
    inspectPackage: filePath => ps5NativePackages.inspectPackage(filePath),
    registrar: manifest => registerPs5NativePackageManifest({ db, outputRoot: ps5NativePackageOutputRoot, manifest, source: 'official-upstream-fixture', variantKey: 'upstream-stock-control', label: 'LibProsperoPKG upstream stock control' }),
  });
  registry.ps5UpstreamControlPackage = ps5UpstreamControlPackage;
  const ps5Klog = createPs5KlogService({ settings, paths, logger, broadcast });
  const ps5P15R2Qualification = createP15R2QualificationService({
    stateFile: path.join(paths.config, 'ps5-p15-r2-qualification.json'),
    evidenceProvider: {
      collect: async () => {
        const safely = async (operation, fallback) => {
          try { return await operation(); }
          catch (error) { return { ...fallback, acquisitionError: String(error?.code || error?.message || 'unavailable').slice(0, 160) }; }
        };
        const klogIdentityPromise = safely(
          () => ps5Klog.captureIdentity({ durationSeconds: 8 }),
          { endpoint: { port: 9081, protocol: 'tcp-readonly' }, readOnly: true, connected: false, exact: false },
        );
        const packageSet = createV3Repositories(db).packageSets.listCatalog()
          .find(item => String(item.title?.externalTitleId || '').toUpperCase() === P15_R2_TITLE_ID
            && item.components?.some(component => String(component.sha256 || '').toLowerCase() === PPSA_ARTIFACT.sha256));
        const controlComponent = packageSet?.components?.find(component => String(component.sha256 || '').toLowerCase() === PPSA_ARTIFACT.sha256) || null;
        const hostArtifact = await ps5UpstreamControlPackage.status();
        const sourceManifestExact = hostArtifact.currentArtifactVerified === true && Boolean(controlComponent && (() => {
          const component = controlComponent;
          const metadata = component.metadata || {};
          return String(component.sha256 || '').toLowerCase() === PPSA_ARTIFACT.sha256
            && Number(component.size) === PPSA_ARTIFACT.size
            && String(metadata.titleId?.value || metadata.titleId || '').toUpperCase() === P15_R2_TITLE_ID;
        })());
        const consoleProvider = createPs5ConsoleFtpProvider(ftp);
        const installedPromise = safely(() => createP15R2InstalledContentVerifier({
          provider: consoleProvider, tempRoot: paths.tmp,
          expected: {
            version: PPSA_ARTIFACT.version,
            installGeometry: hostArtifact.currentArtifactVerified === true ? hostArtifact.geometry : undefined,
            installedAppPkgSize: Number(settings.get('ps5.p15R2InstalledAppPkgSize', 0)) || undefined,
            sourceManifestEbootPresent: sourceManifestExact,
          },
        }).verify(), { status: 'unproven', evidence: {} });
        const [installed, productionIdentity, observerIdentity, runtimeStageStatus, runtimeObservation, klogIdentity] = await Promise.all([
          installedPromise,
          safely(() => ps5ProfileRuntime.runtimeIdentity(), { status: 'unproven', lane: 'production' }),
          safely(() => ps5P15A10Runtime.runtimeIdentity(), { status: 'unproven', lane: 'diagnostic' }),
          safely(() => ps5P15A10RuntimeStage.status(), { transitionEvidence: null }),
          safely(() => currentPs5NativePackageInstaller({ titleId: P15_R2_TITLE_ID }).observeRuntime(), {
            inventoryComplete: false, shellUiPid: null, runningBigAppId: null,
            applicationProcesses: [], kstuffProcesses: [], syslog: { text: '' },
          }),
          klogIdentityPromise,
        ]);
        const kstuffIdentity = classifyPs5FpkgKstuffRuntimeObservation(runtimeObservation);
        const build = readBuildInfo();
        const deploymentExact = /^[a-f0-9]{40}$/i.test(String(build.revision || ''))
          && /^[a-f0-9]{40}$/i.test(String(build.tree || ''))
          && /^[a-f0-9]{64}$/i.test(String(build.treeDigest || ''));
        const transitionEvidence = runtimeStageStatus.transitionEvidence;
        const currentProductionExact = productionIdentity.status === 'exact' && productionIdentity.lane === 'production';
        const transitionedProductionExact = transitionEvidence?.valid === true
          && transitionEvidence.profileIdentity === P15_A10_RUNTIME_PROFILE.identity
          && transitionEvidence.production?.identity?.schema === 'chimera.ps5upload-runtime-identity.v1'
          && transitionEvidence.production.identity.status === 'exact'
          && transitionEvidence.production.identity.lane === 'production'
          && transitionEvidence.production.identity.mutationAllowed === true
          && transitionEvidence.diagnostic?.identity?.status === 'exact'
          && transitionEvidence.diagnostic.identity.lane === 'diagnostic'
          && transitionEvidence.diagnostic.identity.expected?.diagnostic?.identity === P15_A10_RUNTIME_PROFILE.identity;
        const productionExact = currentProductionExact || transitionedProductionExact;
        const effectiveProductionIdentity = currentProductionExact ? productionIdentity : transitionEvidence?.production?.identity || productionIdentity;
        const observerExact = observerIdentity.status === 'exact' && observerIdentity.lane === 'diagnostic';
        const shellUiExact = Number.isSafeInteger(Number(runtimeObservation.shellUiPid)) && Number(runtimeObservation.shellUiPid) > 0;
        const bigAppId = Number(runtimeObservation.runningBigAppId);
        const bigAppObserved = Number.isSafeInteger(bigAppId) && bigAppId >= -1;
        const processExact = runtimeObservation.inventoryComplete === true;
        const applications = Array.isArray(runtimeObservation.applicationProcesses) ? runtimeObservation.applicationProcesses : [];
        const foregroundClean = processExact && shellUiExact && (bigAppId === -1 || bigAppId === 0) && applications.length === 0;
        const matrixRow = (gate, pass, reason) => ({ gate, result: pass ? 'PASS' : 'FAIL', reason: pass ? null : reason });
        const preflightMatrix = [
          matrixRow('production deployment', deploymentExact, 'deployment_identity_unproven'),
          matrixRow('firmware', klogIdentity.exact === true, 'fresh_firmware_identity_unproven'),
          matrixRow('host PPSA artifact', hostArtifact.currentArtifactVerified === true, 'host_artifact_unproven'),
          matrixRow('installed PPSA', installed.status === 'installed_complete', installed.acquisitionError || 'installed_content_unproven'),
          matrixRow('production PS5Upload', productionExact, productionIdentity.acquisitionError || 'production_runtime_unproven'),
          matrixRow('A10 observer runtime', observerExact, observerIdentity.acquisitionError || 'a10_observer_runtime_unproven'),
          matrixRow('kstuff', kstuffIdentity.status === 'exact', !kstuffIdentity.observed.processInventoryComplete
            ? 'kstuff_process_inventory_unavailable'
            : kstuffIdentity.status === 'ambiguous' ? 'kstuff_ambiguous' : kstuffIdentity.evidenceContract.reason),
          matrixRow('ShellUI observer', observerExact && shellUiExact, 'shellui_observer_unproven'),
          matrixRow('BigApp observer', observerExact && bigAppObserved, 'bigapp_observer_unproven'),
          matrixRow('process observer', observerExact && processExact, 'process_observer_unproven'),
          matrixRow('klog observer', klogIdentity.exact === true && klogIdentity.endpoint?.port === 9081 && klogIdentity.readOnly === true, klogIdentity.acquisitionError || 'fresh_tcp_9081_identity_unproven'),
          matrixRow('foreground clean', foregroundClean, 'foreground_not_clean'),
        ];
        return {
          repository: {
            commit: build.revision,
            tree: build.tree,
            workingTreeDigest: build.treeDigest,
          },
          firmware: klogIdentity.exact === true ? klogIdentity.normalizedFirmware : '',
          installedContent: installed.evidence,
          runtime: {
            ps5uploadRevision: P15_R2_OBSERVER.baseRevision,
            engineSha256: observerIdentity.engine?.observedSha256,
            payloadSha256: observerIdentity.payload?.observedSha256,
            identityExact: observerIdentity.status === 'exact' && observerIdentity.lane === 'diagnostic',
            production: {
              expectedRevision: P15_R2_PRODUCTION_RUNTIME.revision,
              status: effectiveProductionIdentity.status,
              lane: effectiveProductionIdentity.lane,
              identityExact: productionExact,
              evidenceSource: currentProductionExact ? 'current-runtime' : transitionedProductionExact ? 'controlled-transition' : null,
            },
            kstuffRevision: kstuffIdentity.status === 'exact' ? kstuffIdentity.expected.revision : null,
            kstuffIdentityExact: kstuffIdentity.status === 'exact',
            kstuffStatus: kstuffIdentity.status,
          },
          observer: { ...P15_R2_OBSERVER, identityExact: observerExact },
          foreground: {
            inventoryComplete: runtimeObservation.inventoryComplete === true,
            shellUiPid: runtimeObservation.shellUiPid,
            runningBigAppId: runtimeObservation.runningBigAppId,
            applicationProcesses: applications,
          },
          preflightMatrix,
          evidenceSummary: {
            deployment: { commit: build.revision, tree: build.tree, treeDigest: build.treeDigest, exact: deploymentExact },
            firmware: klogIdentity,
            hostArtifact: {
              historicallyRegistered: hostArtifact.historicalRegistration?.status === 'registered',
              currentArtifactAvailable: hostArtifact.currentArtifactAvailable,
              currentArtifactVerified: hostArtifact.currentArtifactVerified,
              size: hostArtifact.size || null,
              sha256: hostArtifact.sha256 || null,
            },
            installed: { status: installed.status, ...(installed.evidence || {}), acquisitionError: installed.acquisitionError || null },
            productionRuntime: {
              status: effectiveProductionIdentity.status,
              lane: effectiveProductionIdentity.lane,
              acquisitionError: productionIdentity.acquisitionError || null,
              evidenceSource: currentProductionExact ? 'current-runtime' : transitionedProductionExact ? 'controlled-transition' : null,
              transitionEvidence: transitionedProductionExact ? transitionEvidence : null,
            },
            diagnosticRuntime: { status: observerIdentity.status, lane: observerIdentity.lane, acquisitionError: observerIdentity.acquisitionError || null },
            kstuff: {
              status: kstuffIdentity.status,
              expected: kstuffIdentity.expected,
              observed: kstuffIdentity.observed,
              evidenceContract: kstuffIdentity.evidenceContract,
            },
            observer: { shellUiPid: runtimeObservation.shellUiPid, runningBigAppId: runtimeObservation.runningBigAppId, inventoryComplete: processExact, applicationProcesses: applications },
            foreground: { clean: foregroundClean },
          },
        };
      },
    },
    launchProvider: {
      launch: async ({ titleId, operationId }) => {
        const response = await currentPs5NativePackageInstaller({ titleId }).launch({ titleId, operationId });
        const transition = response?.diagnostic?.applicationTransition || {};
        return {
          launchEvidence: {
            lncAccepted: response?.accepted === true,
            preRunningBigAppId: transition.preRunningBigAppId,
            samples: (transition.samples || []).map(sample => ({
              observedAfterMs: sample.observedAfterMs,
              runningBigAppId: sample.runningBigAppId,
              processInventoryComplete: sample.processInventoryComplete === true,
              targetPid: sample.targetPid,
              targetTitleId: sample.targetPid ? titleId : null,
            })),
          },
        };
      },
    },
  });
  registry.ps5P15R2Qualification = ps5P15R2Qualification;
  const ps5FtpPackageStager = createPs5PackageStager({ ftp });
  // Resumable AVA1 transfers through the PS5Upload v12 engine, only when the owner selected them
  // ('ps5.packageTransport' = 'ps5upload-v12'). FTP stays the default route.
  const ps5UploadV12Engine = createPs5UploadV12Engine({
    enginePath: settings.get('ps5.v12EnginePath', PS5UPLOAD_V12.enginePath),
    dataDir: path.join(paths.config, 'ps5upload-v12'),
    consoleHost: () => settings.get('ftp.host', ''),
    logger,
  });
  registry.ps5UploadV12Engine = ps5UploadV12Engine;
  const ps5V12PackageStager = createPs5UploadV12PackageStager({ engine: ps5UploadV12Engine, hashFile });
  const ps5StagingTransport = () => settings.get('ps5.packageTransport', 'ftp') === 'ps5upload-v12' ? 'ps5upload-v12' : 'ftp';
  const ps5PackageStager = input => (input.stagingTransport === 'ps5upload-v12' ? ps5V12PackageStager : ps5FtpPackageStager)(input);
  const consoleProfiles = createConsoleProfileService({ settings, secrets });
  const ps5NativePackageInstalls = createPs5NativePackageInstallService({
    provider: ps5NativePackageInstaller,
    scanTarget: createPs5InstallTargetObserver({ ftp, scanConsole: (roots, onProgress) => scanConsoleOwned(roots, consoleProfiles.context(), false, onProgress) }),
    onPreparationProgress: progress => broadcast('ps5-native-packages:preparation-progress', progress),
    getContext: () => ({ ...consoleProfiles.context(), host: settings.get('ftp.host', ''), ftpPort: Number(settings.get('ftp.port', 21)), connectionRevision: ftp.connectionRevision?.(), engineOrigin: settings.get('ps5.profileEngineOrigin', 'http://127.0.0.1:19113') }),
    serializeConsole: runConsoleTransport,
    stager: ps5PackageStager,
    resolveQueuedPackage: (titleId, packageSetId, componentIds) => readPs5RestorePackageSet({ titleId, packageSetId, componentIds }),
    queueConnectionReady: context => {
      const endpoint = ftp.connectionIdentity?.();
      return ftp.isConnected() && Boolean(context?.host && endpoint?.host)
        && endpoint.host.toLowerCase() === context.host.toLowerCase() && Number(endpoint.port) === context.ftpPort;
    },
    getStagingTransport: ps5StagingTransport,
    removeStagedArtifact: require('../services/ps5-package-staging-cleanup').createPs5PackageStagingRemover(ftp),
    verifyStagedArtifact: async ({ component, stagedPath, onProgress }) => {
      onProgress?.({ phase: 'remote_verification', transferred: 0, total: Number(component.size), percent: null });
      // Large packages: a sampled byte comparison with the local package instead of reading every byte
      // back (owner decision 2026-11-13). Any problem with it falls back to the full readback below.
      const size = Number(component.size), localPath = String(component.metadata?.absolutePath || '');
      if (typeof ftp.sampleRemoteFile === 'function' && sampledVerificationApplies(size) && localPath) {
        try {
          if (await hashFile(localPath) === component.sha256) {
            const sampled = await ftp.sampleRemoteFile(stagedPath, { localPath, expectedSize: size, onProgress: progress => onProgress?.({ phase: 'remote_verification', transferred: progress.bytes, total: progress.total, percent: progress.total ? Math.floor(progress.bytes / progress.total * 100) : null }) });
            if (sampled.algorithm === 'sampled-compare' && sampled.size === size) return { ...sampled, sha256: component.sha256 };
          }
        } catch (error) { logger.warn(`[ps5-install] sampled package check fell back to a full readback: ${error.code || error.message}`); }
      }
      if (typeof ftp.hashRemoteFile !== 'function') throw Object.assign(new Error(L('Full staged-package byte verification is unavailable.', 'Volledige bytecontrole van het gestagede pakket is niet beschikbaar.')), { code: 'PS5_PKG_STAGED_VERIFIER_REQUIRED' });
      const proof = await ftp.hashRemoteFile(stagedPath, { expectedSize: Number(component.size), onProgress: progress => onProgress?.({ phase: 'remote_verification', transferred: progress.bytes, total: progress.total, percent: progress.total ? Math.floor(progress.bytes / progress.total * 100) : null }) });
      if (proof.algorithm !== 'sha256' || proof.sha256 !== component.sha256 || proof.size !== Number(component.size)) throw Object.assign(new Error(L('The remote package differs from the approved bytes; installation was not submitted.', 'Het remote pakket verschilt van de goedgekeurde bytes; installatie werd niet aangevraagd.')), { code: 'PS5_PKG_STAGED_HASH_MISMATCH' });
      return proof;
    },
    stateFile: path.join(paths.config, 'ps5-native-package-installs.json'),
    logger,
  });
  registry.ps5NativePackageInstalls = ps5NativePackageInstalls;
  const ps5FpkgControlCandidates = createPs5FpkgControlCandidateService({
    db,
    listOperations: () => ps5NativePackageInstalls.list(),
  });
  registry.ps5FpkgControlCandidates = ps5FpkgControlCandidates;
  const ps5FpkgDistinctControlPackage = createPs5FpkgDistinctControlPackageService({
    outputRoot: ps5NativePackageOutputRoot,
    stateFile: path.join(paths.config, 'ps5-fpkg-a9-canonical-control-package.json'),
    selectedArtifactPath: path.join(__dirname, '..', '..', 'assets', 'ps5-controls', 'a9', A8_DISTINCT_CONTROL.selectedArtifact.filename),
    builder: ps5NativePackageBuilder,
    assessMetadata: sourcePath => assessPs5FpkgControlMetadata({
      sourcePath,
      expected: { titleId: A8_DISTINCT_CONTROL.titleId, contentId: A8_DISTINCT_CONTROL.contentId },
    }),
    registrar: manifest => registerPs5NativePackageManifest({ db, outputRoot: ps5NativePackageOutputRoot, manifest, source: 'chimera-frozen-control-distribution', variantKey: 'chimera-a9-canonical-control', label: A8_DISTINCT_CONTROL.title }),
  });
  registry.ps5FpkgDistinctControlPackage = ps5FpkgDistinctControlPackage;
  const ps5A10TransitionControlPackage = createPs5FpkgDistinctControlPackageService({
    outputRoot: ps5NativePackageOutputRoot,
    stateFile: path.join(paths.config, 'ps5-fpkg-a10-transition-control-package.json'),
    selectedArtifactPath: path.join(__dirname, '..', '..', 'assets', 'ps5-controls', 'a10', A10_TRANSITION_CONTROL.selectedArtifact.filename),
    builder: ps5NativePackageBuilder,
    descriptor: A10_TRANSITION_CONTROL,
    assessMetadata: sourcePath => assessPs5FpkgControlMetadata({
      sourcePath,
      expected: { titleId: A10_TRANSITION_CONTROL.titleId, contentId: A10_TRANSITION_CONTROL.contentId },
    }),
    registrar: manifest => registerPs5NativePackageManifest({ db, outputRoot: ps5NativePackageOutputRoot, manifest, source: 'chimera-frozen-control-distribution', variantKey: 'chimera-a10-transition-control', label: A10_TRANSITION_CONTROL.title }),
  });
  registry.ps5A10TransitionControlPackage = ps5A10TransitionControlPackage;
  const ps5LaunchReferencePackage = createPs5LaunchReferencePackageService({
    outputRoot: ps5NativePackageOutputRoot,
    stateFile: path.join(paths.config, 'ps5-launch-reference-package.json'),
    inspectPackage: filePath => ps5NativePackages.inspectPackage(filePath),
    registrar: manifest => registerPs5NativePackageManifest({ db, outputRoot: ps5NativePackageOutputRoot, manifest, source: 'official-upstream-release-artifact', variantKey: 'websrv-launch-reference', label: 'websrv Homebrew Launcher launch reference' }),
  });
  registry.ps5LaunchReferencePackage = ps5LaunchReferencePackage;
  const ps5ConsoleStagingRoot = resolveAllowedPath(String(settings.get('ps5.consoleStagingPath', path.join(paths.backups, 'ps5-console-staging'))), allowedRoots(), { fallbackRoot: paths.root });
  const ps5FpkgReadiness = createPs5FpkgReadinessService({ allowedRoots: [ps5ConsoleStagingRoot, ...allowedRoots()] });
  registry.ps5FpkgReadiness = ps5FpkgReadiness;
  const ps5ConsoleStaging = createPs5ConsoleStagingService({
    stagingRoot: ps5ConsoleStagingRoot,
    stateFile: path.join(paths.config, 'ps5-console-staging-jobs.json'),
    provider: createPs5ConsoleFtpProvider(ftp, { profileContext: () => consoleProfiles.context() }),
    readinessService: ps5FpkgReadiness,
  });
  registry.ps5ConsoleStaging = ps5ConsoleStaging;
  const ps5ConsolePackageChain = createPs5ConsolePackageChainService({
    staging: ps5ConsoleStaging, packages: ps5NativePackages,
    assertTitleAvailable: titleId => ps5PackageOrganization?.assertTitleAvailable(titleId),
    titleName: titleId => { const game = db.getGame(titleId); return game?.prospero_name || game?.name || game?.title || ''; },
    audit: event => logger.audit('ps5-console-package', event),
  });
  registry.ps5ConsolePackageChain = ps5ConsolePackageChain;
  const ps5ProfileProvider = Object.freeze({
    probe: async () => {
      try { return await createPs5UploadProfileProvider({ engineOrigin: settings.get('ps5.profileEngineOrigin', 'http://127.0.0.1:19113'), consoleHost: settings.get('ftp.host', ''), sharedRoot: path.join(paths.tmp, 'ps5-profile-shared') }).probe(); }
      catch (error) { return { available: false, reason: error.code || 'configuration-invalid', capabilities: {} }; }
    },
    listUsers: input => createPs5UploadProfileProvider({ engineOrigin: settings.get('ps5.profileEngineOrigin', 'http://127.0.0.1:19113'), consoleHost: settings.get('ftp.host', ''), sharedRoot: path.join(paths.tmp, 'ps5-profile-shared') }).listUsers(input),
    currentAvatar: input => createPs5UploadProfileProvider({ engineOrigin: settings.get('ps5.profileEngineOrigin', 'http://127.0.0.1:19113'), consoleHost: settings.get('ftp.host', ''), sharedRoot: path.join(paths.tmp, 'ps5-profile-shared') }).currentAvatar(input),
    renameUser: input => createPs5UploadProfileProvider({ engineOrigin: settings.get('ps5.profileEngineOrigin', 'http://127.0.0.1:19113'), consoleHost: settings.get('ftp.host', ''), sharedRoot: path.join(paths.tmp, 'ps5-profile-shared') }).renameUser(input),
    applyAvatar: input => createPs5UploadProfileProvider({ engineOrigin: settings.get('ps5.profileEngineOrigin', 'http://127.0.0.1:19113'), consoleHost: settings.get('ftp.host', ''), sharedRoot: path.join(paths.tmp, 'ps5-profile-shared') }).applyAvatar(input),
  });
  const ps5Profiles = createPs5ProfileManagementService({
    provider: ps5ProfileProvider,
    stateFile: path.join(paths.config, 'ps5-profile-operations.json'),
    recoveryRoot: path.join(paths.backups, 'ps5-profile-recovery'),
  });
  registry.ps5Profiles = ps5Profiles;
  const elfArsenal = createElfArsenalClient({ settings });
  const ps5StorageObserver = storageObserver || require('../services/ps5-storage-observation').createPs5StorageObserver({
    getContext:() => ({...consoleProfiles.context(),host:String(settings.get('ftp.host','')),ftpRevision:ftp.connectionRevision?.(),connection:ftp.connectionIdentity?.()}) });
  let consoleTransportQueue = Promise.resolve();
  function runConsoleTransport(action) {
    const result = consoleTransportQueue.then(action);
    // Only drain the queue tail; each caller still receives its own rejection.
    consoleTransportQueue = result.catch(() => {});
    return result;
  }
  const etahenLinkInventory = createEtahenLinkInventoryService({ db });
  db.setActiveConsoleProfileProvider?.(() => consoleProfiles.activeId());
  // Opt-in task "console-rescan": the existing read-only console scan, on its interval and as soon as
  // the PS5 becomes reachable again, never during a transfer or another scan
  // (src/core/console-rescan-policy.js). It starts nothing on the PS5.
  let consoleRescanRunning = false;
  const consoleRescanDecision = ({ consoleOnline, ignoreInterval = false }) => {
    const { shouldRescanConsole } = require('../core/console-rescan-policy');
    const task = operations.status().tasks.find(item => item.id === 'console-rescan');
    return shouldRescanConsole({
      enabled: task?.enabled === true,
      minHours: ignoreInterval ? 1 : (Number(task?.intervalMinutes) || 360) / 60,
      lastScanAt: Number(task?.latestRun?.started_at) || 0,
      consoleOnline,
      transferActive: (() => { try { return Number(transfer.state().activeCount || 0) > 0; } catch (_) { return false; } })(),
      scanRunning: consoleRescanRunning,
    });
  };
  const runConsoleRescanTask = async () => {
    const decision = consoleRescanDecision({ consoleOnline: consoleConnection.status().state === 'online', ignoreInterval: true });
    if (!decision.run && decision.reason !== 'recent') return { skipped: decision.reason };
    consoleRescanRunning = true;
    try { const scan = await runConsoleScan(); return { found: Array.isArray(scan?.games) ? scan.games.length : null }; }
    finally { consoleRescanRunning = false; }
  };
  const maybeRescanConsole = ({ reason = 'console-online', ignoreInterval = false } = {}) => {
    if (!consoleRescanDecision({ consoleOnline: true, ignoreInterval }).run) return;
    operations.runTask('console-rescan', reason).catch(error => logger.warn(`[console-rescan] ${error.message}`));
  };
  // "PS5 back online" after it was offline (not on the first connection after a start).
  let consoleWasOffline = false;
  let checkCompanionApp = () => {};
  const connectionBroadcast = (channel, payload) => {
    broadcast(channel, payload);
    if (channel !== 'ftp:connection') return;
    if (payload?.state === 'online') {
      ps5NativePackageInstalls.wakeQueue();
      checkCompanionApp(true);
    }
    if (payload?.state === 'online') void ps5NativePackageInstalls.releaseStagedCopies()
      .catch(error => logger.warn(`[ps5-install] staging cleanup: ${error.code || error.message}`));
    if (payload?.state === 'offline') consoleWasOffline = true;
    else if (payload?.state === 'online' && consoleWasOffline) {
      consoleWasOffline = false;
      maybeRescanConsole();
      notificationService.emit('console-back-online', { title: 'PS5 is reachable again', message: 'Chimera is connected to your PS5 again.', severity: 'info', dedupeKey: 'console-back-online' })
        .catch(error => logger.warn(`[notifications] ${error.message}`));
    }
  };
  const consoleConnection = createConsoleConnectionService({
    ftp, logger, broadcast: connectionBroadcast, serialize: runConsoleTransport,
    pausedStore: { get: () => settings.get('ftp.userDisconnected', false), set: value => settings.set('ftp.userDisconnected', value) },
    getTarget() {
      const target = consoleProfiles.ftpTarget();
      return { ...target, enabled: settings.get('autoConnect', true) !== false,
        onConnected: port => consoleProfiles.recordFtpPort(target.context, port) };
    },
  });
  registry.etahenLinkInventory = etahenLinkInventory;
  const garlicCoordinator = createGarlicOperationCoordinator({ getContext: () => ({ ...consoleProfiles.context(), host: settings.get('ftp.host', ''), port: settings.get('savemgr.port', 8082), connectionRevision: ftp.connectionRevision?.() }), serializeConsole: runConsoleTransport });
  const functional = registerFunctionalModules({ register, db, ftp, settings, secrets, paths, logger, broadcast, appRoot, garlicCoordinator, activeProfileId: () => consoleProfiles.activeId() });
  const ps5Trophies = registerPs5TrophyModule({ register, ftp, settings, paths, payloadManager: functional.payloadManager, appRoot, consoleProfiles, runConsoleTransport, historyLibrary: functional.trophyHistoryLibrary,
    listTitles: typeof db.listLibraryTitles === 'function' ? filter => db.listLibraryTitles(filter) : null, allowedRoots });
  registry.ps5Trophies = ps5Trophies;
  registry.nativeTrophyCatalog = functional.nativeTrophyCatalog;
  let scanInFlight = null;
  let namingAfterScan = false;
  let libraryTitleFolders = null;
  let scanState = { running: false, lastStarted: null, lastCompleted: null, lastError: null, result: null };
  const runLocalLibraryScan = ({ refreshSizes = false, origin = 'manual' } = {}) => {
    if (scanInFlight) return scanInFlight;
    scanState = { ...scanState, running: true, lastStarted: Date.now(), lastError: null };
    broadcast('local:scan:started', { origin, refreshSizes });
    scanInFlight = (async () => {
      const rejectedRoots = [];
      const roots = configuredBackupPaths().map(root => {
        try { return resolveAllowedPath(String(root), allowedRoots(), { fallbackRoot: paths.root }); }
        catch (error) {
          rejectedRoots.push({ root: String(root), coverage_state: 'inaccessible', error_code: error.code || 'ROOT_UNAVAILABLE' });
          logger.warn('[LocalLibrary] Niet-gekoppelde bibliotheek overgeslagen', { root, error: error.message });
          return null;
        }
      }).filter(Boolean);
      if (!roots.length) {
        const result = { success: false, coverage: 'not_scanned', total: 0, added: 0, skippedWithoutGameId: 0, roots: [], found: [], scan_root_coverage: rejectedRoots, warning: 'No readable game libraries are available.' };
        scanState = { running: false, lastStarted: scanState.lastStarted, lastCompleted: Date.now(), lastError: null, result };
        broadcast('local:scan:complete', { ...result, origin });
        return result;
      }
      const result = await scanLocalLibraries({ roots, db, logger, cacheDir: paths.cache, refreshSizes, packageVaultRoot: ps5NativePackageOutputRoot });
      if (rejectedRoots.length) { result.scan_root_coverage.push(...rejectedRoots); result.success = false; result.coverage = 'partial'; }
      functional.metadata.queue(result.found || []);
      // This synchronous pass owns the scan slot and runs after the scanner releases its roots.
      if (libraryTitleFolders && settings.get('library.titleFolders.auto', true) !== false) {
        namingAfterScan = true;
        try {
          const named = libraryTitleFolders.autoName({ coverage: result.scan_root_coverage }).results.filter(item => item.applied);
          if (named.length) { result.titleFoldersNamed = named.length; broadcast('library:title-folders-changed', { named: named.length, origin: 'automatic' }); }
        } catch (error) { logger.warn('[TitleFolders] automatic naming skipped', { error: error.code || error.message }); }
        finally { namingAfterScan = false; }
      }
      scanState = { running: false, lastStarted: scanState.lastStarted, lastCompleted: Date.now(), lastError: null, result };
      broadcast('local:scan:complete', { ...result, origin });
      return result;
    })().catch(error => {
      scanState = { ...scanState, running: false, lastCompleted: Date.now(), lastError: error.message };
      broadcast('local:scan:error', { origin, error: error.message });
      throw error;
    }).finally(() => { scanInFlight = null; });
    return scanInFlight;
  };
  const transferSpace = createTransferSpaceService({ db, activeProfile: () => consoleProfiles.activeId() });
  const verifiedBackups = createVerifiedBackupService({ db, logger });
  // One limiter per transfer, shared by all its connections (src/core/bandwidth-limit.js); the limit
  // comes from the transfer policy and 0 means none.
  const bandwidthHooks = () => {
    const mbps = Number(transfer.state().policy?.maxMbps) || 0;
    return mbps > 0 ? { limiter: require('../core/bandwidth-limit').createBandwidthLimiter({ bytesPerSecond: (mbps * 1_000_000) / 8 }) } : {};
  };
  const captureBackup = ({ client, createWorkerClient, progress, throwIfCancelled, id, source, backupRoot }) => verifiedBackups.capture({
    client, gameId: id, title: db.getGame(id)?.title || '', source, backupRoot,
    assertSpace: ({ neededBytes }) => transferSpace.assertLocalFits(backupRoot, neededBytes),
    onProgress: info => progress(info), throwIfCancelled,
    // A few files at once over extra connections; each file still over one. 1 turns it off.
    downloadHooks: (() => {
      const connections = Math.max(1, Math.min(4, Number(settings.get('transfer.parallelDownloads', 2)) || 1));
      return { ...(connections > 1 && createWorkerClient ? { fileConcurrency: connections, _createWorkerClient: createWorkerClient } : {}), ...bandwidthHooks() };
    })(),
  });
  const localSpaceCheck = target => ({ onPlan: ({ neededBytes }) => transferSpace.assertLocalFits(target, neededBytes) });
  // Runs after the console work is finished, so a title without a row must not fail that work.
  const saveConsoleLocation = (id, location) => {
    db.ensureMetadataGame(id);
    if (db.getGame(id)) db.updateGame(id, { ftp_path: location });
    else logger.warn(`[FTP] Location for ${id} not saved: no catalogued title.`);
  };
  const transfer = createTransferService({
    ftp,
    broadcast,
    logger,
    getConsoleTarget: () => consoleProfiles.ftpTarget(),
    currentConsoleProfile: () => consoleProfiles.activeId(),
    storageFile: path.join(paths.config, 'transfer-queue.json'),
  });
  const ezRemote = createEzRemoteServerClient({ settings });
  const ecosystem = createEcosystemService({
    db, ftp, settings, secrets, paths, logger, broadcast,
    getConsoleContext: () => ({ ...consoleProfiles.context(), connectionRevision: ftp.connectionRevision?.() }), serializeConsole: runConsoleTransport, garlicCoordinator,
  });
  const notificationService = createNotificationService({ settings, secrets });
  // Console volumes below 10% free (the same threshold as local roots), from the storage observation.
  // The install result only after the console scan: confirmed or not seen on the PS5.
  const notifyInstallResult = (titleId, confirmed) => notificationService.emit('install-result', confirmed
    ? { title: 'Installed on the PS5', message: `${titleId} is now seen on your PS5.`, severity: 'info', dedupeKey: `${titleId}:ok` }
    : { title: 'Install not confirmed', message: `${titleId} was not found on your PS5 after the install. Check it in Chimera.`, severity: 'warning', dedupeKey: `${titleId}:missing` })
    .catch(error => logger.warn(`[notifications] ${error.message}`));
  // The newest storage observation of this console, for the scan roots below.
  let latestStorageObservation = null;
  // An external drive swapped at the same slot keeps its mount source; its size tells the mounts apart.
  // When a storage read shows other drives than the last scan saw, the library is re-read (at most hourly).
  const mountKey = observation => JSON.stringify((observation?.volumes || []).filter(volume => /^\/mnt\/(?:ext|usb)\d{1,2}$/.test(volume.mountPath))
    .map(volume => [volume.mountPath, volume.mountFrom, volume.filesystem, volume.totalBytes]));
  let scannedMounts = null;
  const notifyConsoleStorage = (observation, { scanning = false } = {}) => {
    if (!observation?.available) return;
    latestStorageObservation = { profileId: consoleProfiles.activeId(), observation };
    const mounts = consoleProfiles.activeId() + '|' + mountKey(observation);
    if (scanning) scannedMounts = mounts;
    else if (scannedMounts !== null && scannedMounts !== mounts) { scannedMounts = mounts; maybeRescanConsole({ reason: 'storage-changed', ignoreInterval: true }); }
    const low = (observation.volumes || []).filter(volume => !volume.placeholder && !volume.sourceImage && Number(volume.totalBytes) > 0 && Number(volume.freeBytes) / Number(volume.totalBytes) < 0.1);
    if (!low.length) return;
    notificationService.emit('console-low-storage', { title: 'PS5 storage is almost full', message: `${low.length} PS5 storage volume(s) have less than 10% free space.`, severity: 'warning', dedupeKey: low.map(volume => volume.mountPath).sort().join('|') })
      .catch(error => logger.warn(`[notifications] ${error.message}`));
  };
  const sourceClassification = createSourceClassificationService({ roots: allowedRoots, settings, paths });
  const intelligence = createEcosystemIntelligenceService({
    base: ecosystem, db, ftp, settings, secrets, paths, logger, broadcast,
    payloadCatalog: functional.payloadCatalog, payloadManager: functional.payloadManager, capabilities, notificationService,
  });
  const beaconClient = createChimeraBeaconClient({
    settings,
    pairingKeyProvider: () => consoleProfiles.getSecret('sentinelPairingKey'),
    pairingKeySetter: value => consoleProfiles.setSecret('sentinelPairingKey', value),
  });
  // Every successful Beacon reading leaves the console-reported firmware with its time and profile, so
  // the install route no longer depends on a typed value (src/core/firmware-evidence.js). A higher
  // firmware than last time is logged as a system update.
  const beaconProbe = typeof beaconClient.probe === 'function' ? beaconClient.probe.bind(beaconClient) : null;
  if (beaconProbe) beaconClient.probe = async (...args) => {
    const result = await beaconProbe(...args);
    const reported = result?.online && result.telemetry?.firmware;
    const { normalizeFirmware, firmwareChange } = require('../core/firmware-evidence');
    if (reported && normalizeFirmware(reported)) {
      const key = `operations.firmwareObserved.${consoleProfiles.activeId() || 'legacy-console'}`;
      const previous = settings.get(key, null);
      const change = firmwareChange(previous?.firmware, reported);
      if (change) logger.info('[firmware] PS5 firmware changed', change);
      settings.set(key, { firmware: normalizeFirmware(reported), observedAt: Date.now(), source: 'beacon' });
    }
    return result;
  };
  const payloadRuntime = createPayloadRuntimeService({
    settings,
    payloadManager: functional.payloadManager,
    elfArsenal,
    beaconClient,
    readPublishedCatalog: createPublishedPayloadCatalog().read,
    updateRecovery: createPayloadUpdateRecovery({ ftp, tmpRoot: paths.tmp || paths.cache,
      recoveryRoot: path.join(paths.backups, 'payload-updates'),
      getContext: () => ({ ...consoleProfiles.context(), host: settings.get('ftp.host', ''), ftpPort: Number(ftp.connectionIdentity?.()?.port || settings.get('ftp.port', 21)), connectionRevision: ftp.connectionRevision?.() }) }),
    getContext: () => ({ ...consoleProfiles.context(), endpoint: ftp.connectionIdentity?.(), connectionRevision: ftp.connectionRevision?.() }),
    primaryAutoloadObserver: createPrimaryAutoloadObserver({ ftp, tmpRoot: paths.tmp || paths.cache,
      getContext: () => ({ ...consoleProfiles.context(), host: settings.get('ftp.host', ''), ftpPort: Number(ftp.connectionIdentity?.()?.port || settings.get('ftp.port', 21)), connectionRevision: ftp.connectionRevision?.() }) }),
  });
  const gameUpdates = createGameUpdateService({ db, ftp, paths, settings, logger, broadcast });
  const liveSession = createPs5DebugReadonlyClient({ settings, db });
  const remotePlay = createRemotePlayService({ settings, secrets, consoleProfiles });
  const backupReplication = createBackupReplicationService({ paths, settings, logger, broadcast });
  const companionWorkers = createCompanionWorkerService({ settings, secrets });
  const totp = createTotpService({ settings, secrets });
  const upstreamBindings = createUpstreamBindingRegistryService({ settings, cacheFile: path.join(paths.cache, 'upstream-bindings.json') });
  const unifiedAutoloader = createUnifiedAutoloaderService({ settings });
  const websrvDiscovery = createWebsrvDiscoveryService({ hostProvider: () => settings.get('ftp.host', '') });
  const remotePlayIntelligence = createRemotePlayIntelligenceService({ remotePlay });
  const shadps4Library = createShadps4LibraryService({ settings, allowedRoots, cacheFile: path.join(paths.cache, 'shadps4-library-index.json') });
  const platformArtifacts = createPlatformArtifactStagingService({ settings, allowedRoots, autoloader: unifiedAutoloader });
  const shadps4Launch = createShadps4LaunchAdapterService({ settings, allowedRoots, library: shadps4Library });
  const platformOperations = createPlatformOperationService({
    settings,
    broadcast,
    operations: {
      'bindings-refresh': () => upstreamBindings.refresh(),
      'shadps4-scan': () => shadps4Library.scan(),
      'artifact-inspect': input => platformArtifacts.inspect(input),
      'autoloader-stage': input => platformArtifacts.stageAutoloader(input),
    },
  });
  const platformControl = createPlatformControlCenterService({
    bindings: upstreamBindings,
    autoloader: unifiedAutoloader,
    artifacts: platformArtifacts,
    shadps4: shadps4Library,
    remotePlayIntelligence,
    operations: platformOperations,
  });
  const communityPlatform = registerCommunityPlatform({
    register, settings, db, consoleProfiles, ecosystem, intelligence, ezRemote, remotePlay, companionWorkers,
    hostCapabilities: capabilities, ps5PkgManager, ps5NativePackageBuilder, ps5NativePackageInstaller,
    ps5NativePackages, ps5NativePackageOutputRoot, paths, runConsoleTransport,
    getConsoleContext: () => ({ ...consoleProfiles.context(), connectionRevision: ftp.connectionRevision?.() }),
  });
  registry.communityPlatform = communityPlatform;
  const q = encodeURIComponent;
  const cacheDownload = (content, filename) => {
    const directory = path.join(paths.cache, 'downloads');
    fs.mkdirSync(directory, { recursive: true });
    const safe = path.basename(String(filename || 'download.bin')).replace(/[\0\r\n]/g, '_');
    const stored = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safe}`;
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    fs.writeFileSync(path.join(directory, stored), buffer);
    return { ok: true, filename: safe, size: buffer.length, downloadUrl: `/pork-cache/downloads/${encodeURIComponent(stored)}` };
  };
  // Set once the native homebrew commands are registered further down; tasks run only after start-up.
  let nativeHomebrewModules = null;
  // Night check of verified library copies (src/services/library-scrub-service.js).
  const runLibraryScrub = () => createLibraryScrubService({ db, settings, hashFile, notify: input => notificationService.emit('integrity-findings', input) }).run();
  const operations = createOperationsService({
    db,
    ftp,
    settings,
    paths,
    logger,
    capabilities,
    version: require('../../package.json').version,
    broadcast,
    isTransferActive: () => { try { return Number(transfer.state().activeCount || 0) > 0; } catch (_) { return false; } },
    isConsoleOnline: () => { try { return consoleConnection.status().state !== 'offline'; } catch (_) { return true; } },
    saveHelperVerified: () => { try { return ecosystem.listSaveVault().length > 0; } catch (_) { return false; } },
    onTaskEvent: async event => {
      if (event.status === 'failed') {
        await notificationService.emit('task-failure', {
          title: `Automation failed: ${event.taskId}`,
          message: String(event.error || 'Unknown task failure'),
          severity: 'warning',
          dedupeKey: event.taskId,
        });
        if (event.taskId === 'save-vault') await notificationService.emit('stale-save-protection', {
          title: 'Save Vault protection needs attention',
          message: String(event.error || 'The scheduled Save Vault snapshot failed.'),
          severity: 'warning',
          dedupeKey: 'save-vault-failure',
        });
        return;
      }
      if (event.taskId !== 'storage-audit') return;
      const summary = event.result?.summary || {};
      const findingCount = Number(summary.missingBackups || 0) + Number(summary.partialFiles || 0) + Number(summary.orphanGameFolders || 0);
      if (findingCount) await notificationService.emit('integrity-findings', {
        title: 'Storage integrity findings',
        message: `${findingCount} item(s) require review in the latest storage audit.`,
        severity: 'warning',
        dedupeKey: String(findingCount),
      });
      const lowRoots = (event.result?.roots || []).filter(root => Number(root.totalBytes) > 0 && Number(root.availableBytes) / Number(root.totalBytes) < 0.1);
      if (lowRoots.length) await notificationService.emit('low-storage', {
        title: 'Low storage capacity',
        message: `${lowRoots.length} configured root(s) have less than 10% available capacity.`,
        severity: 'warning',
        dedupeKey: lowRoots.map(root => root.path).sort().join('|'),
      });
    },
    localRoots: () => configuredBackupPaths().map(root => {
      try { return resolveAllowedPath(String(root), allowedRoots(), { fallbackRoot: paths.root }); }
      catch (_) { return null; }
    }).filter(Boolean),
    taskRunners: {
      'library-scrub': () => runLibraryScrub(),
      'emulator-save-vault': () => nativeHomebrewModules ? nativeHomebrewModules.snapshotAllEmulatorSaves() : { skipped: 'not-ready' },
      'console-rescan': () => runConsoleRescanTask(),
      // Read-only: the trophy list of every PS5 game on the console, one after another, kept for
      // the Trophies page and the TV. Never during a transfer.
      'housekeeping': async () => {
        const removed = { downloads: 0, workspaces: 0 };
        // A download is a one-time handover to the browser; after a day it is gone.
        const downloads = path.join(paths.cache, 'downloads');
        let names = [];
        try { names = await fs.promises.readdir(downloads); } catch (_) { names = []; }
        for (const name of names) {
          const file = path.join(downloads, name);
          try {
            const stat = await fs.promises.lstat(file);
            if (stat.isFile() && Date.now() - stat.mtimeMs > 24 * 60 * 60 * 1000) { await fs.promises.unlink(file); removed.downloads += 1; }
          } catch (_) { /* tried again at the next run */ }
        }
        removed.workspaces = ps5NativePackages.releaseAbandonedWorkspaces().released;
        return removed;
      },
      'trophy-refresh': async () => {
        if ((() => { try { return Number(transfer.state().activeCount || 0) > 0; } catch (_) { return false; } })()) return { skipped: 'transfer-active' };
        const context = { session: { id: 'system:trophy-refresh', expertMode: false }, requestIp: null };
        const titles = ((await registry.invoke('trophy:installed-titles', {}, context))?.items || []).filter(item => /^PPS[AB]\d{5}$/.test(String(item.titleId || ''))).slice(0, 60);
        let read = 0; let failed = 0;
        for (const item of titles) {
          try { const catalog = await registry.invoke('trophy:ps5-catalog', { titleId: item.titleId }, context); if (catalog?.available !== false) read += 1; else failed += 1; }
          catch (_) { failed += 1; if (consoleConnection.status().state !== 'online') break; }
        }
        return { titles: titles.length, read, failed };
      },
      // Read-only on the library; never while a transfer runs, because both read the same disks.
      'trophy-set-prepare': () => {
        if ((() => { try { return Number(transfer.state().activeCount || 0) > 0; } catch (_) { return false; } })()) return { skipped: 'transfer-active' };
        return registry.ps5Trophies?.prepareSets ? registry.ps5Trophies.prepareSets() : { skipped: 'not-ready' };
      },
      'library-scan': async () => {
        const scan = await runLocalLibraryScan({ origin: 'scheduled' });
        const metadataQueued = await functional.metadata.queueDue({ limit: 100 });
        return { ...scan, metadataQueued };
      },
      'metadata-refresh': () => functional.metadata.queueDue({ limit: 100 }),
      'game-update-refresh': async () => {
        const result = await gameUpdates.refreshDiscoveries({ limit: 100 });
        // Tell the owner about games that really have a newer official version, not about manifests.
        const updates = gameUpdates.catalog().games.filter(game => game.updateAvailable);
        if (updates.length) await notificationService.emit('game-update-available', {
          title: 'Game updates available',
          message: `${updates.length} game${updates.length === 1 ? ' has' : 's have'} a newer official version: ${updates.slice(0, 3).map(game => game.title).join(', ')}${updates.length > 3 ? ', …' : ''}. Nothing was downloaded.`,
          severity: 'info',
          dedupeKey: updates.map(game => `${game.gameId}:${game.version || ''}`).sort().join('|').slice(0, 500),
        }).catch(error => logger.warn('[Notifications] Game-update rule failed', { error: error.message }));
        return result;
      },
      'payload-sync': () => functional.payloadCatalog.sync({}),
      'ecosystem-refresh': async () => {
        const [components, consolePayloads] = await Promise.all([
          ecosystem.refreshComponents({ force: true }),
          intelligence.refreshConsolePayloads(),
        ]);
        const inventory = intelligence.componentInventory();
        if (inventory.stats?.updates) await notificationService.emit('payload-update-available', {
          title: 'Payload and component updates available',
          message: `${inventory.stats.updates} managed component update(s) are ready for review; nothing was staged or executed.`,
          severity: 'info',
          dedupeKey: inventory.components.filter(item => item.state === 'update-available').map(item => `${item.id}:${item.latestVersion}`).sort().join('|'),
        }).catch(error => logger.warn('[Notifications] Component-update rule failed', { error: error.message }));
        return { components, consolePayloads };
      },
      'cheat-sync': async () => {
        const ecosystemCheats = await ecosystem.syncCheatsV2();
        const legacy = await functional.cheatsSync();
        return {
          ecosystem: { syncedAt: ecosystemCheats.syncedAt, total: ecosystemCheats.total, errors: ecosystemCheats.errors },
          legacy,
        };
      },
      'ecosystem-health': () => intelligence.runHealth({ persist: true, notify: true }),
      'save-vault': () => ecosystem.snapshotAllSaves(),
      'backup-replication': () => backupReplication.replicate({ includeGameBackups: false, label: 'Geplande Chimera-replicatie' }),
      'backup-restore-drill': () => {
        const snapshot = backupReplication.list().find(item => !item.invalid && item.verifiedAt);
        if (!snapshot) throw new Error('No verified replication snapshot is available for a restore drill.');
        return backupReplication.restoreDrill({ id: snapshot.id });
      },
    },
  });
  const auditLogs = createAuditLogService({ logger });
  const monitoringSnapshot = async () => {
    const stats = db.getStats();
    const memory = process.memoryUsage();
    const automation = operations.status();
    const replication = backupReplication.status();
    const transferState = transfer.state();
    const commandMetrics = registry.metrics();
    const transport = registry.transportMetrics?.() || {};
    return {
      generatedAt: Date.now(),
      uptimeSeconds: Math.round(process.uptime()),
      memory: { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal, externalBytes: memory.external },
      library: stats,
      ftpConnected: ftp.isConnected(),
      automation: {
        schedulerRunning: automation.running,
        tasksRunning: (automation.tasks || []).filter(item => item.running).length,
        tasksEnabled: (automation.tasks || []).filter(item => item.enabled).length,
        recentFailures: (automation.recentRuns || []).filter(item => item.status === 'failed').length,
      },
      replication: { available: replication.available, writable: replication.writable, running: replication.running, snapshots: replication.snapshots.length },
      api: commandMetrics,
      scans: {
        running: scanState.running,
        lastDurationMs: scanState.lastStarted && scanState.lastCompleted
          ? Math.max(0, scanState.lastCompleted - scanState.lastStarted)
          : null,
      },
      transfers: transferState.throughput24h,
      transport,
      persistence: db.persistenceMetrics?.() || null,
    };
  };
  const prometheusMetrics = async () => {
    const value = await monitoringSnapshot();
    const boolean = input => input ? 1 : 0;
    return [
      '# HELP chimera_up Chimera application availability.', '# TYPE chimera_up gauge', 'chimera_up 1',
      ...['exports', 'writes'].flatMap(kind => [
        `# TYPE chimera_database_${kind}_total counter`, `chimera_database_${kind}_total ${Number(value.persistence?.[kind]?.count || 0)}`,
        `# TYPE chimera_database_${kind}_failures_total counter`, `chimera_database_${kind}_failures_total ${Number(value.persistence?.[kind]?.failures || 0)}`,
        `# TYPE chimera_database_${kind}_duration_ms gauge`, `chimera_database_${kind}_duration_ms ${Number(value.persistence?.[kind]?.lastMs || 0)}`,
      ]),
      '# HELP chimera_uptime_seconds Chimera process uptime.', '# TYPE chimera_uptime_seconds gauge', `chimera_uptime_seconds ${value.uptimeSeconds}`,
      '# HELP chimera_process_memory_bytes Process memory usage by kind.', '# TYPE chimera_process_memory_bytes gauge',
      `chimera_process_memory_bytes{kind="rss"} ${value.memory.rssBytes}`,
      `chimera_process_memory_bytes{kind="heap_used"} ${value.memory.heapUsedBytes}`,
      `chimera_process_memory_bytes{kind="heap_total"} ${value.memory.heapTotalBytes}`,
      `chimera_process_memory_bytes{kind="external"} ${value.memory.externalBytes}`,
      '# HELP chimera_library_games Number of games in the Chimera library.', '# TYPE chimera_library_games gauge', `chimera_library_games ${Number(value.library.totalGames || 0)}`,
      '# HELP chimera_library_backups Number of registered local game backups.', '# TYPE chimera_library_backups gauge', `chimera_library_backups ${Number(value.library.totalBackups || 0)}`,
      '# HELP chimera_ftp_connected Whether Chimera currently has an FTP session.', '# TYPE chimera_ftp_connected gauge', `chimera_ftp_connected ${boolean(value.ftpConnected)}`,
      '# HELP chimera_automation_recent_failures Failed runs in the retained recent window.', '# TYPE chimera_automation_recent_failures gauge', `chimera_automation_recent_failures ${value.automation.recentFailures}`,
      '# HELP chimera_replication_available Whether the secondary backup target is mounted.', '# TYPE chimera_replication_available gauge', `chimera_replication_available ${boolean(value.replication.available)}`,
      '# HELP chimera_replication_snapshots Number of secondary backup snapshots.', '# TYPE chimera_replication_snapshots gauge', `chimera_replication_snapshots ${value.replication.snapshots}`,
      '# HELP chimera_api_duration_ms Command handler latency in milliseconds.', '# TYPE chimera_api_duration_ms gauge',
      `chimera_api_duration_ms{quantile="average"} ${value.api.averageDurationMs}`,
      `chimera_api_duration_ms{quantile="p95"} ${value.api.p95DurationMs}`,
      '# HELP chimera_api_failures_total Failed command handlers since process start.', '# TYPE chimera_api_failures_total counter', `chimera_api_failures_total ${value.api.failures}`,
      '# HELP chimera_library_scan_duration_ms Duration of the last local library scan.', '# TYPE chimera_library_scan_duration_ms gauge', `chimera_library_scan_duration_ms ${Number(value.scans.lastDurationMs || 0)}`,
      '# HELP chimera_transfer_bytes_24h Bytes completed by retained transfer jobs in the last 24 hours.', '# TYPE chimera_transfer_bytes_24h gauge', `chimera_transfer_bytes_24h ${Number(value.transfers.bytes || 0)}`,
      '# HELP chimera_transfer_average_bytes_per_second_24h Average throughput of retained completed jobs.', '# TYPE chimera_transfer_average_bytes_per_second_24h gauge', `chimera_transfer_average_bytes_per_second_24h ${Number(value.transfers.averageBytesPerSecond || 0)}`,
      '# HELP chimera_static_cache_hit_ratio Static cache revalidation hit ratio.', '# TYPE chimera_static_cache_hit_ratio gauge', `chimera_static_cache_hit_ratio ${Number(value.transport.staticCacheHitRatio || 0)}`,
      '# HELP chimera_websocket_disconnects_total WebSocket disconnects since process start.', '# TYPE chimera_websocket_disconnects_total counter', `chimera_websocket_disconnects_total ${Number(value.transport.wsDisconnects || 0)}`,
      '',
    ].join('\n');
  };
  registerSettingsCommands(register, {
    asObject, settings, secrets, consoleProfiles, paths, allowedRoots, defaultGameRoots,
    configuredBackupPaths, normalizePinnedCards, ps4PackageOutputRoot, ps5NativePackageBuilderRoot,
    ps5FpkgBuilderKind, ps5NativePackageOutputRoot, PS5_FPKG_BUILDERS, runConsoleTransport,
    consoleConnection, transfer, ftp,
  });

  register({
    name: 'capabilities:get', classification: 'read-only', handler: () => capabilities,
  });

  register({ name: 'console-profiles:list', classification: 'read-only', handler: () => consoleProfiles.list() });
  register({ name: 'console:identity', classification: 'read-only', handler: () => consoleProfiles.identity() });
  register({ name: 'etahen-link:inventory:status', classification: 'read-only', handler: () => etahenLinkInventory.status() });
  register({ name: 'console-profiles:comparison', classification: 'read-only', handler: () => consoleProfiles.comparison() });
  register({ name: 'console-profiles:save', classification: 'sensitive', validate: asObject, handler: input => runConsoleTransport(async () => {
    if (input.makeActive || input.id === consoleProfiles.activeId()) { consoleConnection.pause(); transfer.cancelActive(); }
    if ((input.makeActive || input.id === consoleProfiles.activeId()) && ftp.isConnected()) await ftp.disconnect();
    return consoleProfiles.save(input);
  }) });
  register({
    name: 'console-profiles:activate', classification: 'sensitive', validate: asObject,
    handler: input => runConsoleTransport(async () => {
      consoleProfiles.syncActiveFromLegacy();
      // A switch leaves the selected console disconnected until the user connects.
      consoleConnection.pause();
      transfer.cancelActive();
      if (ftp.isConnected()) await ftp.disconnect();
      const result = consoleProfiles.activate(input.id);
      broadcast('console-profile:changed', { activeId: result.activeId, automaticConnectionStarted: false });
      return result;
    }),
  });
  register({ name: 'console-profiles:remove', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => consoleProfiles.remove(input.id) });
  register({ name: 'companion-workers:list', classification: 'read-only', handler: () => companionWorkers.list() });
  register({ name: 'companion-workers:save', classification: 'sensitive', validate: asObject, handler: input => companionWorkers.save(input) });
  register({ name: 'companion-workers:remove', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => companionWorkers.remove(input.id) });
  register({
    name: 'companion-workers:pair', classification: 'sensitive', validate: asObject,
    handler: input => {
      if (input.confirmation !== `PAIR WORKER ${input.id}`) throw new Error(`Typ exact: PAIR WORKER ${input.id}`);
      return companionWorkers.pair(input.id, { rotate: input.rotate === true });
    },
  });
  register({ name: 'companion-workers:capabilities', classification: 'read-only', validate: asObject, handler: input => companionWorkers.capabilities(input.id) });
  register({
    name: 'companion-workers:submit', classification: 'sensitive', validate: asObject,
    handler: input => {
      if (input.confirmation !== `RUN WORKER ${input.type}`) throw new Error(`Typ exact: RUN WORKER ${input.type}`);
      return companionWorkers.submit(input.id, input);
    },
  });
  register({ name: 'auth:totp:status', classification: 'read-only', handler: () => totp.status() });
  register({ name: 'auth:totp:begin', classification: 'sensitive', handler: (_input, context) => totp.begin({ account: context?.session?.username }) });
  register({ name: 'auth:totp:confirm', classification: 'sensitive', validate: asObject, handler: input => totp.confirm(input) });
  register({ name: 'auth:totp:disable', classification: 'destructive', confirmation: 'UITSCHAKELEN', validate: asObject, handler: input => totp.disable(input) });
  register({ name: 'notifications:generic:status', classification: 'read-only', handler: () => notificationService.status() });
  register({ name: 'notifications:generic:save', classification: 'sensitive', validate: asObject, handler: input => notificationService.save(input) });
  register({ name: 'notifications:generic:test', classification: 'sensitive', handler: () => notificationService.test() });
  register({ name: 'notifications:generic:preview', classification: 'read-only', validate: asObject, handler: input => notificationService.preview(input.rule) });
  register({ name: 'automation:sources:analyze', classification: 'read-only', handler: () => sourceClassification.analyze() });
  register({ name: 'automation:protection:eligibility', classification: 'read-only', handler: () => {
    const automation = operations.status();
    const replication = backupReplication.status();
    const task = id => automation.tasks?.find(item => item.id === id) || null;
    return {
      checkedAt: Date.now(),
      saveVault: { task: task('save-vault'), eligible: Boolean(settings.get('ftp.host', '') && Number(settings.get('savemgr.port', 8082))), restoreAutomatic: false },
      replication: { task: task('backup-replication'), ...replication, restoreToPs5Automatic: false },
      restoreDrill: { task: task('backup-restore-drill'), localOnly: true },
    };
  } });
  register({
    name: 'console:storage-topology', classification: 'read-only', handler: async () => {
      const observation = await runConsoleTransport(async () => {
        const value = await ps5StorageObserver.capture(); consoleProfiles.assertContext(value.context);
        if (value.available) require('../services/ps5-storage-observation').persistStorageObservation(db,value,consoleProfiles.activeId());
        notifyConsoleStorage(value);
        return value;
      });
      consoleProfiles.assertContext(observation.context);
      const backups = db.listBackups();
      const base = consoleProfiles.storageTopology({ roots: mountedRoots(paths.root).filter(root => fs.existsSync(root)), games: backups });
      const inventory = require('../services/storage-inventory-service').createStorageInventoryService({db}).list({scope:'console'});
      return {...base,provenance:{...base.provenance,console:observation.available ? 'ps5upload-readonly-storage' : 'last-known'},
        storageObservation:{available:observation.available,observedAt:observation.observedAt,reason:observation.reason || null,completeCoverage:false},
        actions:{nativeInstallDestination:false,registeredGameMove:false},
        volumes:[...base.volumes.filter(v=>v.scope==='server'),...inventory.devices.filter(d=>d.consoleProfileId===consoleProfiles.activeId()).flatMap(d=>d.volumes.map(v=>({
          id:String(v.id),scope:'console',kind:d.deviceType,label:d.displayName,mountpoint:v.mountPath,filesystem:v.filesystem,totalBytes:v.capacityBytes,freeBytes:v.freeBytes,
          readOnly:v.capabilities.readOnly,source:d.identity.source,status:!observation.available ? 'unknown' : d.availabilityState==='available' && v.availabilityState==='available' ? 'available' : d.availabilityState,
          identityKind:d.identity.source?.split(':').at(-1) || 'unknown',lastSeenAt:d.lastSeenAt}))) ]};
    },
  });

  const conversion = createConversionService({
    settings,
    paths,
    ftp,
    broadcast,
    logger,
    resolvePath: value => resolveAllowedPath(String(value || ''), allowedRoots(), { fallbackRoot: paths.root }),
  });
  register({ name: 'conv:tool-info', classification: 'read-only', handler: () => ({ toolAvailable: false, supported: false, native: false, reason: 'UFS2Tool/FFPKG vereist Windows. Gebruik op Unraid de native FFPFSC-modus.' }) });
  register({ name: 'conv:exfat-tool-info', classification: 'read-only', handler: () => ({ toolAvailable: false, supported: false, native: false, reason: 'OSFMount/ExFAT vereist Windows. Gebruik op Unraid de native FFPFSC-modus.' }) });
  register({ name: 'conv:queue:add', classification: 'mutating', validate: asObject, handler: input => conversion.add(input) });
  register({ name: 'conv:queue:add-batch', classification: 'mutating', validate: input => {
    if (!Array.isArray(input) || input.length > 100) throw new Error(L('A batch must contain 1–100 conversions.', 'Een batch moet 1–100 conversies bevatten.'));
    return input;
  }, handler: input => conversion.addBatch(input) });
  register({ name: 'conv:queue:list', classification: 'read-only', handler: () => conversion.list() });
  register({ name: 'conv:queue:is-paused', classification: 'read-only', handler: () => conversion.isPaused() });
  register({ name: 'conv:queue:start', classification: 'mutating', handler: () => conversion.start() });
  register({ name: 'conv:queue:cancel', classification: 'mutating', validate: asObject, handler: input => conversion.cancel(input.id) });
  register({ name: 'conv:queue:clear-done', classification: 'mutating', handler: () => conversion.clearDone() });
  register({ name: 'conv:queue:retry', classification: 'mutating', validate: asObject, handler: input => conversion.retry(input.id) });
  register({ name: 'conv:queue:cleanup-temp', classification: 'mutating', handler: () => conversion.cleanupTemp() });

  // Reuse the cross-platform Backpork processor and worker in Docker. Only
  // server paths that pass the mounted-volume allowlist reach the legacy core.
  const bpgenHandlers = new Map();
  registerBackporkGenerator({ handle: (name, handler) => bpgenHandlers.set(name, handler) }, {
    win: { webContents: { send: (channel, payload) => broadcast(channel, payload) } },
    db,
    log: logger,
    path,
    fs,
    dialog: { showOpenDialog: async () => { throw new Error(L('In the browser, enter a mounted server path.', 'Geef in de browser een gekoppeld serverpad op.')); } },
    app: { getPath: () => paths.root },
    store: settings,
  });
  const runBpgen = (name, input) => bpgenHandlers.get(name)(null, input);
  register({ name: 'bpgen:sdk-pairs', classification: 'read-only', handler: () => runBpgen('bpgen:sdk-pairs') });
  register({ name: 'bpgen:list-missing', classification: 'read-only', validate: asObject, handler: input => runBpgen('bpgen:list-missing', input) });
  register({ name: 'bpgen:list-all-with-local', classification: 'read-only', handler: () => runBpgen('bpgen:list-all-with-local') });
  register({ name: 'bpgen:cancel', classification: 'mutating', handler: () => runBpgen('bpgen:cancel') });
  register({ name: 'bpgen:fakelib-scan', classification: 'read-only', handler: () => {
    const base = String(settings.get('bpgen.fakelibBaseDir', '') || '');
    if (!base) return { baseDir: '', pairs: [] };
    try { resolveAllowedPath(base, allowedRoots(), { fallbackRoot: paths.root }); }
    catch (_) { return { baseDir: '', pairs: [] }; }
    return runBpgen('bpgen:fakelib-scan');
  } });
  register({ name: 'bpgen:fakelib-set-basedir', classification: 'mutating', validate: asObject, handler: input => {
    if (!input.dir) throw new Error(L('Enter a mounted Fakelib server folder.', 'Geef een gekoppelde Fakelib-servermap op.'));
    const dir = resolveAllowedPath(String(input.dir), allowedRoots(), { fallbackRoot: paths.root });
    fs.mkdirSync(dir, { recursive: true });
    return runBpgen('bpgen:fakelib-set-basedir', { dir });
  } });
  register({ name: 'bpgen:fakelib-extract', classification: 'mutating', validate: asObject, handler: input => {
    const pair = Number(input.sdkPair);
    if (!Number.isInteger(pair) || pair < 1 || pair > 999) throw new Error(L('Invalid SDK pair.', 'Ongeldig SDK-paar.'));
    const baseDir = resolveAllowedPath(String(input.baseDir || settings.get('bpgen.fakelibBaseDir', '')), allowedRoots(), { fallbackRoot: paths.root });
    const pupPath = resolveAllowedPath(String(input.pupPath || ''), allowedRoots(), { fallbackRoot: paths.root });
    return runBpgen('bpgen:fakelib-extract', { ...input, sdkPair: pair, baseDir, pupPath });
  } });
  register({ name: 'bpgen:run', classification: 'mutating', validate: asObject, handler: input => {
    const outputDir = resolveAllowedPath(String(input.outputDir || settings.get('bpgen.outputDir', '')), allowedRoots(), { fallbackRoot: paths.root });
    fs.mkdirSync(outputDir, { recursive: true });
    const fakelibDir = input.fakelibDir
      ? resolveAllowedPath(String(input.fakelibDir), allowedRoots(), { fallbackRoot: paths.root })
      : null;
    if (input.firmwareLabel && (!/^[a-z0-9._-]{1,64}$/i.test(input.firmwareLabel) || input.firmwareLabel.includes('..'))) throw new Error(L('Invalid firmware label.', 'Ongeldig firmwarelabel.'));
    return runBpgen('bpgen:run', { ...input, outputDir, fakelibDir });
  } });
  register({
    name: 'webui:status', classification: 'read-only',
    handler: () => ({ running: true, port: Number(process.env.PORT || 6967), publicOrigin: process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '', localOnly: false }),
  });

  register({
    name: 'ftp:connect', classification: 'sensitive', input: 'FtpCredentials', validate: asObject,
    handler: async input => {
      const context = input.consoleProfileContext || consoleProfiles.context();
      return runConsoleTransport(async () => {
      consoleProfiles.assertContext(context);
      const target = consoleProfiles.ftpTarget();
      const host = String(input.host || target.host).trim();
      if (!host || host.length > 253) throw new Error(L('A valid PS5 address is required.', 'Een geldig PS5-adres is vereist.'));
      const ports = Array.isArray(input.ports) && input.ports.length ? input.ports : input.port ? [input.port] : target.ports;
      const user = String(input.user ?? target.user);
      const password = input.password === undefined ? (host === target.host ? target.password : '') : String(input.password ?? '');
      const assertTargetCurrent = () => {
        consoleProfiles.assertContext(context);
        if (!sameFtpTarget(target, consoleProfiles.ftpTarget())) {
          throw Object.assign(new Error(L('The console connection settings changed.', 'De consoleverbindingsgegevens zijn gewijzigd.')), { code: 'CONSOLE_PROFILE_CONTEXT_STALE' });
        }
      };
      const failures = [];
      let validPorts = ports.slice(0, 8).map(Number).filter(port => Number.isInteger(port) && port >= 1 && port <= 65535);
      if (typeof ftp.probePort === 'function' && validPorts.length) {
        const open = await Promise.all(validPorts.map(port => ftp.probePort(host, port)));
        assertTargetCurrent();
        validPorts = validPorts.filter((_port, index) => open[index]);
        if (!open.includes(true)) {
          const error = new Error(L(`Your PS5 is not reachable at ${host}. Check that it is on and that the FTP payload is running.`, `Je PS5 is niet bereikbaar op ${host}. Controleer of hij aanstaat en de FTP-payload draait.`));
          error.code = 'UNAVAILABLE';
          error.statusCode = 503;
          throw error;
        }
      }
      for (const port of validPorts) {
        try {
          await ftp.connect({ host, port, user, password });
          try { assertTargetCurrent(); }
          catch (error) { await ftp.disconnect(); throw error; }
          settings.set('ftp.host', host);
          settings.set('ftp.port', String(port));
          settings.set('ftp.ports', ports.map(String));
          settings.set('ftp.user', user);
          if (input.password !== undefined || host !== target.host) consoleProfiles.setSecret('ftpPassword', password);
          consoleProfiles.syncActiveFromLegacy();
          consoleConnection.resume();
          return { success: true, port };
        } catch (error) { if (error.code === 'CONSOLE_PROFILE_CONTEXT_STALE') throw error; failures.push(String(port)); }
      }
      throw new Error(L(`${host} answers, but Chimera could not open an FTP connection. Check the port and the FTP payload on your PS5 (${failures.join(', ') || 'no valid port'}).`, `${host} antwoordt, maar Chimera kon geen FTP-verbinding openen. Controleer de poort en de FTP-payload op je PS5 (${failures.join(', ') || 'geen geldige poort'}).`));
      });
    },
  });
  register({ name: 'ftp:disconnect', classification: 'mutating', handler: () => runConsoleTransport(async () => { consoleConnection.pause(); transfer.cancelActive(); await ftp.disconnect(); return { success: true }; }) });
  register({ name: 'ftp:status', classification: 'read-only', handler: () => ({ connected: ftp.isConnected(), state: consoleConnection.status().state }) });
  const consoleIcons = typeof ftp.readConsoleIcon === 'function' ? createConsoleIconCache({ db, ftp, cacheDir: paths.cache, logger }) : null;
  // The installation service already owns runConsoleTransport; do not reacquire it here.
  const scanConsoleOwned = async (scanRoots, context, enrich = true, onPreparationProgress) => {
    consoleProfiles.assertContext(context);
    const storageBefore = await ps5StorageObserver.capture();
    notifyConsoleStorage(storageBefore, { scanning: true });
    consoleProfiles.assertContext(context);
    // Extended SSDs share a slot and an enclosure serial; their format stamp tells them apart. It is read
    // before and after the listing, so a drive swapped mid-scan never lends its games to another drive.
    const listEntries = typeof ftp.listEntryFacts === 'function' ? ftp.listEntryFacts : null;
    const stampsBefore = await readFormatStamps(listEntries, storageBefore);
    consoleProfiles.assertContext(context);
    const rawScan = await ftp.scanGames(progress => { broadcast('ftp:progress', progress); onPreparationProgress?.({ phase: 'consoleScan', items: progress.current }); }, scanRoots, { onRootProgress: progress => onPreparationProgress?.({ phase: 'consoleScan', ...progress }) });
    consoleProfiles.assertContext(context);
    const stampsAfter = await readFormatStamps(listEntries, storageBefore);
    consoleProfiles.assertContext(context);
    const scanResult = applyFormatStamps(await ps5StorageObserver.enrichScan(rawScan,storageBefore), { before: stampsBefore, after: stampsAfter });
    consoleProfiles.assertContext(context);
    const reconciliation = reconcileConsoleScan(db, scanResult, { consoleProfileId: context.id || 'legacy-console' });
    if (!reconciliation.applied) logger.warn(`[server-ftp] Scan reconcile skipped: ${reconciliation.reason}`);
    if (enrich) functional.metadata.queue(scanResult.games.map(game => game.game_id));
    // Console icons fill in while online metadata is missing; this runs after the scan returns.
    if (enrich && reconciliation.applied && consoleIcons) await consoleIcons.cacheTitles(scanResult.games.map(game => game.game_id))
      .catch(error => logger.warn(`[server-ftp] Console icons skipped: ${error.message}`));
    return scanResult;
  };
  const performConsoleScan = scanRoots => {
    const context = consoleProfiles.context();
    return runConsoleTransport(() => scanConsoleOwned(scanRoots, context));
  };
  const runConsoleScan = async () => {
    const custom = (settings.get('remoteGamePaths', []) || []).map(item => item.path).filter(Boolean);
    if (custom.length) return performConsoleScan(custom);
    // Without own paths: the fixed roots plus <volume>/user/app for every extended or USB storage the
    // PS5 reported (src/core/console-scan-roots.js). A root that is not there is only inaccessible.
    const observed = latestStorageObservation?.profileId === consoleProfiles.activeId() ? latestStorageObservation.observation : null;
    const roots = require('../core/console-scan-roots').deriveScanRoots(observed);
    return performConsoleScan(roots.some(item => item.source === 'observed-volume') ? roots.map(item => item.root) : []);
  };
  const ps5FpkgDistinctControlInstallGate = createPs5FpkgDistinctControlInstallGate({
    controlStatus: () => ps5FpkgDistinctControlPackage.status(),
    resolvePackageSet: packageSetId => createV3Repositories(db).packageSets.listCatalog()
      .find(item => item.id === Number(packageSetId)) || null,
    scanConsole: () => performConsoleScan(A8_CONTROL_INSTALL_ROOTS),
    startInstall: input => ps5NativePackageInstalls.start(input),
  });
  registry.ps5FpkgDistinctControlInstallGate = ps5FpkgDistinctControlInstallGate;
  const ps5A10TransitionControlInstallGate = createPs5FpkgDistinctControlInstallGate({
    controlStatus: () => ps5A10TransitionControlPackage.status(),
    resolvePackageSet: packageSetId => createV3Repositories(db).packageSets.listCatalog()
      .find(item => item.id === Number(packageSetId)) || null,
    scanConsole: () => performConsoleScan(A8_CONTROL_INSTALL_ROOTS),
    startInstall: input => ps5NativePackageInstalls.start(input),
    descriptor: A10_TRANSITION_CONTROL,
  });
  registry.ps5A10TransitionControlInstallGate = ps5A10TransitionControlInstallGate;
  register({
    name: 'ftp:scan', classification: 'mutating',
    handler: runConsoleScan,
  });
  register({ name: 'ftp:list-dir', classification: 'read-only', validate: asObject, handler: input => ftp.listDir(input.path || '/') });

  register({ name: 'db:games:list', classification: 'read-only', handler: input => {
    const targetFirmware = currentPackageTargetFirmware();
    const games = annotateRegionalVariants(db.listGames(input || {}))
      .map(game => ({ ...game, firmware: require('../services/library-firmware-tracker').assessTitleFirmware(game,targetFirmware), shadow_mount: operations.shadowMountForGame(game.game_id) }));
    functional.metadata.queue(games.map(game => game.game_id));
    return games;
  } });
  register({ name: 'library:titles:list', classification: 'read-only', handler: input => {
    const packet = db.listLibraryTitles(input || {});
    const targetFirmware = currentPackageTargetFirmware();
    packet.items = annotateRegionalVariants(packet.items)
      .map(title => {
        const titleId = String(title.game_id || title.externalTitleId || title.gameId || '').toUpperCase();
        return { ...title, firmware: require('../services/library-firmware-tracker').assessTitleFirmware(title,targetFirmware), media: /^(?:CUSA|PPSA)\d{5}$/.test(titleId) ? mediaImports.list(titleId).items : [], shadow_mount: operations.shadowMountForGame(title.game_id) };
      });
    functional.metadata.queue(packet.items.map(title => title.game_id));
    return packet;
  } });
  register({ name: 'db:stats', classification: 'read-only', handler: () => db.getStats() });
  register({ name: 'games:catalog-health', classification: 'read-only', handler: () => ({
    ...(typeof db.getGameCatalogHealth === 'function' ? db.getGameCatalogHealth() : {}),
    scan: scanState,
    metadataQueue: functional.metadata.status(),
  }) });
  register({name:'storage:reservations:list',classification:'read-only',handler:input=>hostStorageReservations.list(input||{})});
  register({name:'storage:reservations:reconcile-plan',classification:'read-only',validate:asObject,handler:input=>hostStorageReservations.planReconciliation(input)});
  register({name:'storage:reservations:reconcile',classification:'destructive',validate:asObject,confirmation:input=>'RECONCILE STORAGE '+String(input.id||''),handler:input=>hostStorageReservations.applyReconciliation(input)});
  register({ name: 'storage:inventory:list', classification: 'read-only', handler: input => {
    const { createStorageInventoryService } = require('../services/storage-inventory-service');
    return createStorageInventoryService({ db }).list(input || {});
  } });
  register({name:'storage:inventory:refresh',classification:'read-only',validate:input=>input==null?{}:asObject(input),handler:input=>require('../services/storage-inventory-service').createStorageInventoryService({db}).refresh(input)});
  register({name:'storage:inventory:history',classification:'read-only',validate:asObject,handler:input=>require('../services/storage-inventory-service').createStorageInventoryService({db}).history(input)});
  register({ name: 'storage:inventory:label', classification: 'mutating', validate: asObject, handler: input => {
    const { createStorageInventoryService } = require('../services/storage-inventory-service');
    return createStorageInventoryService({ db }).setFriendlyLabel(input);
  } });
  register({ name: 'storage:locator:list', classification: 'read-only', handler: input => {
    const { createStorageInventoryService } = require('../services/storage-inventory-service');
    return createStorageInventoryService({ db }).locateTitles(input || {});
  } });
  const ps5DrivesService = () => {
    const { createStorageInventoryService } = require('../services/storage-inventory-service');
    const { createPs5DrivesService } = require('../services/ps5-drives-service');
    return createPs5DrivesService({ storageInventory: createStorageInventoryService({ db }), getConsoleContext: () => consoleProfiles.context() });
  };
  register({ name: 'storage:drives:overview', classification: 'read-only', handler: () => ps5DrivesService().overview() });
  register({ name: 'storage:drives:forget', classification: 'mutating', validate: asObject, handler: input => ps5DrivesService().forgetDrive(input) });
  register({ name: 'storage:drives:rename', classification: 'mutating', validate: asObject, handler: input => ps5DrivesService().renameDrive(input) });
  const guidedMoves = require('../services/guided-game-move-service').createGuidedGameMoveService({ db });
  register({ name: 'guided-move:list', classification: 'read-only', handler: input => guidedMoves.list(input || {}) });
  register({ name: 'guided-move:create', classification: 'mutating', validate: asObject, handler: input => guidedMoves.create(input) });
  register({ name: 'guided-move:cancel', classification: 'mutating', validate: asObject, handler: input => guidedMoves.cancel(input.id) });
  register({ name: 'guided-move:reconcile', classification: 'mutating', validate: asObject, handler: input => guidedMoves.reconcile(input.id) });
  const gameMoveAdapter = require('../services/game-move-adapter-service').createGameMoveAdapterService();
  register({ name: 'game-move:capabilities', classification: 'read-only', handler: () => gameMoveAdapter.probe() });
  register({ name: 'install:destinations:list', classification: 'read-only', handler: input => {
    const { createStorageInventoryService } = require('../services/storage-inventory-service');
    const { createInstallDestinationService } = require('../services/install-destination-service');
    return createInstallDestinationService({ inventory: createStorageInventoryService({ db }), compatibility: compatibilityGuidance,consoleProfileId:consoleProfiles.activeId() }).listDestinations(input || {});
  } });
  register({name:'install:destinations:refresh',classification:'read-only',validate:input=>input==null?{}:asObject(input),handler:async input=>{
    const expected=consoleProfiles.context();return runConsoleTransport(async()=>{consoleProfiles.assertContext(expected);const observation=await ps5StorageObserver.capture();consoleProfiles.assertContext(expected);consoleProfiles.assertContext(observation.context);if(observation.available)require('../services/ps5-storage-observation').persistStorageObservation(db,observation,consoleProfiles.activeId());else require('../services/storage-inventory-service').createStorageInventoryService({db}).markProfileUnknown({consoleProfileId:consoleProfiles.activeId(),observedAt:observation.observedAt});notifyConsoleStorage(observation);const inventory=require('../services/storage-inventory-service').createStorageInventoryService({db}),selector=require('../services/install-destination-service').createInstallDestinationService({inventory,compatibility:compatibilityGuidance,consoleProfileId:consoleProfiles.activeId()});return {...selector.listDestinations(input),consoleProfileContext:expected,refresh:{available:observation.available===true,observedAt:observation.observedAt||null,reason:observation.reason||null,consoleWrites:0}};});
  }});
  register({name:'ps5-native-packages:vault-status',classification:'read-only',handler:()=>ps5NativePackages.vaultLocationStatus({configuredRoot:String(settings.get('ps5.nativePackageOutputPath',path.join(paths.backups,'ps5-native-packages')))||path.join(paths.backups,'ps5-native-packages')})});

  register({ name: 'package-recipes:list', classification: 'read-only', validate: asObject, handler: input => {
    const packageSets = require('../services/v3-repositories').createV3Repositories(db).packageSets.listByTitle(input.titleId);
    const recipes = require('../services/install-recipe-repository').createInstallRecipeRepository({ db }).listByTitle(input.titleId);
    return { packageSets, recipes };
  } });
  register({ name: 'package-catalog:list', classification: 'read-only', handler: () => {
    const packageSets = require('../services/v3-repositories').createV3Repositories(db).packageSets.listCatalog();
    const recipeRepository = require('../services/install-recipe-repository').createInstallRecipeRepository({ db });
    const recipesByTitle = new Map();
    for (const set of packageSets) if (!recipesByTitle.has(set.titleId)) recipesByTitle.set(set.titleId, recipeRepository.listByTitle(set.titleId));
    const sets = packageSets.map(set => ({ ...set, recipes: (recipesByTitle.get(set.titleId) || []).filter(recipe => recipe.packageSetId === set.id) }));
    return {
      generatedAt: Date.now(), sets,
      stats: { titles: new Set(sets.map(set => set.titleId)).size, sets: sets.length, components: sets.reduce((sum, set) => sum + set.components.length, 0), recipes: sets.reduce((sum, set) => sum + set.recipes.length, 0) },
      semantics: { inventoryOnly: true, installedInferred: false, serviceDiagnosticsIncluded: false },
    };
  } });
  register({ name: 'package-recipes:save', classification: 'mutating', validate: asObject, handler: input => {
    const packageSets = require('../services/v3-repositories').createV3Repositories(db).packageSets.listByTitle(input.titleId);
    const packageSet = packageSets.find(item => item.id === Number(input.packageSetId));
    if (!packageSet) throw Object.assign(new Error(L('Package variant not found.', 'Packagevariant niet gevonden.')), { code: 'RECIPE_PACKAGE_SET' });
    return require('../services/install-recipe-repository').createInstallRecipeRepository({ db }).saveVersion({ packageSet, recipeKey: input.recipeKey, label: input.label, notes: input.notes, steps: input.steps, expectedVersion: input.expectedVersion });
  } });
  register({ name: 'ps4-packages:builder-status', classification: 'read-only', handler: () => ps4PackageBuilder.probe() });
  register({ name: 'ps4-packages:inspect', classification: 'read-only', validate: asObject, handler: input => ps4PackageBackups.inspect(input) });
  register({ name: 'ps4-packages:create', classification: 'mutating', validate: asObject, handler: input => ps4PackageBackups.create(input) });
  register({ name: 'ps4-packages:list', classification: 'read-only', handler: () => ps4PackageBackups.list() });
  register({ name: 'ps4-packages:get', classification: 'read-only', validate: asObject, handler: input => ps4PackageBackups.get(input.id) });
  register({ name: 'ps4-packages:run', classification: 'mutating', validate: asObject, handler: input => ps4PackageBackups.run(input.id) });
  register({ name: 'ps4-packages:resume', classification: 'mutating', validate: asObject, handler: input => ps4PackageBackups.resume(input.id) });
  register({ name: 'ps4-packages:restore-plan', classification: 'read-only', validate: asObject, handler: async input => {
    const packageSet = createV3Repositories(db).packageSets.listByTitle(input.titleId).find(item => item.id === Number(input.packageSetId));
    if (!packageSet || packageSet.platform !== 'ps4') throw Object.assign(new Error(L('PS4 package set not found.', 'PS4 packageset niet gevonden.')), { code: 'PS4_RESTORE_PACKAGE_SET' });
    require('../services/ps4-pkg-installer-adapter').validateOrder(packageSet.components);
    const packageStatus = await operations.packageStatus();
    return { packageSet, orderedComponents: packageSet.components, installer: packageStatus.services.find(item => item.id === 'etahen-dpi') || null, confirmation: 'INSTALL PS4 PACKAGES', installed: false, postScanRequired: true };
  } });
  register({ name: 'ps4-packages:restore', classification: 'destructive', confirmation: 'INSTALL PS4 PACKAGES', validate: asObject, handler: async input => {
    const packageSet = createV3Repositories(db).packageSets.listByTitle(input.titleId).find(item => item.id === Number(input.packageSetId));
    if (!packageSet || packageSet.platform !== 'ps4') throw Object.assign(new Error(L('PS4 package set not found.', 'PS4 packageset niet gevonden.')), { code: 'PS4_RESTORE_PACKAGE_SET' });
    require('../services/ps4-pkg-installer-adapter').validateOrder(packageSet.components);
    const origin = String(process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '');
    const handoffs = [];
    for (const component of packageSet.components) {
      const filePath = component.metadata?.absolutePath;
      if (!filePath) throw Object.assign(new Error(L(`Local PKG path is missing for ${component.componentId}.`, `Lokaal PKG-pad ontbreekt voor ${component.componentId}.`)), { code: 'PS4_RESTORE_ARTIFACT_PATH' });
      const exposed = await ps4PackageBackups.expose({ filePath, sha256: component.sha256, size: component.size, origin });
      const result = await operations.installPackageUrl({ url: exposed.url });
      handoffs.push({ componentId: component.componentId, type: component.type, sha256: component.sha256, handoffAccepted: result.handoffAccepted === true, installed: false, postScanRequired: true, expiresAt: exposed.expiresAt });
    }
    logger.audit('ps4-package-restore-handoff', { packageSetId: packageSet.id, titleId: input.titleId, components: handoffs.map(item => ({ componentId: item.componentId, sha256: item.sha256 })) });
    return { status: 'awaiting_post_scan', installed: false, postScanRequired: true, handoffs };
  } });
  register({ name: 'ps4-packages:restore-verify', classification: 'mutating', validate: asObject, handler: async input => {
    await runConsoleScan();
    const row = db.runQuery(`SELECT ci.install_state,ci.installed_version,ci.last_seen_at AS observed_at FROM console_installs ci JOIN titles t ON t.id=ci.title_id WHERE t.platform='ps4' AND t.title_id='${String(input.titleId || '').toUpperCase().replace(/'/g, "''")}' AND ci.console_profile_id='${String(consoleProfiles.activeId() || 'legacy-console').replace(/'/g, "''")}' ORDER BY ci.last_seen_at DESC LIMIT 1`)[0];
    return row?.install_state === 'observed' ? { verified: true, installed: true, source: 'post-install-console-scan', evidence: row } : { verified: false, installed: false, source: 'post-install-console-scan', reason: 'console-install-not-observed' };
  } });
  register({ name: 'ps5-native-packages:builder-status', classification: 'read-only', handler: () => ps5NativePackageBuilder.probe() });
  register({ name: 'ps5-native-packages:folder-sources', classification: 'read-only', validate: asObject, handler: input => ps5FolderConversion.sources(input) });
  register({ name: 'ps5-native-packages:folder-prepare', classification: 'mutating', validate: asObject, handler: input => { ps5PackageOrganization?.assertTitleAvailable(input.titleId); return ps5FolderConversion.prepare(input); } });
  register({ name: 'ps5-native-packages:folder-start', classification: 'mutating', validate: asObject, handler: input => { ps5PackageOrganization?.assertTitleAvailable(input.titleId); return ps5FolderConversion.start(input); } });
  register({ name: 'ps5-native-packages:folder-convert', classification: 'mutating', validate: asObject, handler: input => { ps5PackageOrganization?.assertTitleAvailable(input.titleId); return ps5FolderConversion.convert(input); } });
  register({ name: 'ps5-native-packages:folder-organize', classification: 'mutating', validate: asObject, handler: input => { ps5PackageOrganization?.assertTitleAvailable(input.titleId); return ps5FolderConversion.organize(input); } });
  register({ name: 'ps5-native-packages:folder-make-backport', classification: 'mutating', validate: asObject, handler: input => { ps5PackageOrganization?.assertTitleAvailable(input.titleId); return ps5FolderConversion.makeBackport(input); } });
  register({ name: 'ps5-native-packages:folder-backport-build', classification: 'mutating', validate: asObject, handler: input => { ps5PackageOrganization?.assertTitleAvailable(input.titleId); return ps5FolderConversion.backportBuild(input); } });
  register({ name: 'ps5-fakelib:list', classification: 'read-only', handler: () => ps5FakelibStore.list() });
  register({ name: 'ps5-fakelib:import', classification: 'mutating', validate: asObject, handler: input => ps5FakelibStore.importSet({ sourcePath: input.sourcePath, label: input.label }) });
  register({ name: 'ps5-fakelib:select', classification: 'mutating', validate: asObject, handler: input => ps5FakelibStore.select(String(input.id || '')) });
  register({ name: 'ps5-native-packages:folder-cancel', classification: 'mutating', validate: asObject, handler: input => ps5FolderConversion.cancel(input) });
  register({ name: 'ps5-native-packages:download', classification: 'read-only', validate: asObject, handler: input => ps5NativePackages.download(input) });
  register({ name: 'ps5-native-packages:inspect-backup', classification: 'read-only', validate: asObject, handler: input => ps5NativePackages.inspectBackup(input) });
  register({ name: 'ps5-native-packages:inspect-package', classification: 'read-only', validate: asObject, handler: input => ps5NativePackages.inspectPackage(input.filePath) });
  const pendingPackageImports = require('./pending-requests').createPendingRequests({ waitMs: 2_000, keepMs: 48 * 60 * 60_000, limit: 4,
    fail: reason => Object.assign(new Error(reason === 'limit'
      ? L('Too many package checks are running.', 'Er lopen te veel pakketcontroles.')
      : L('This package check belongs to a different selection.', 'Deze pakketcontrole hoort bij een andere selectie.')), { code: 'PS5_PKG_IMPORT_REQUEST' }) });
  register({ name: 'ps5-native-packages:import-package', classification: 'mutating', validate: asObject, handler: (input, context) => {
    if (input.requestId === undefined) return importPs5Package(input);
    const binding = JSON.stringify([context?.session?.id, input.filePath, input.expectedTitleId, input.expectedSha256, input.version]);
    return pendingPackageImports.run(input.requestId, binding, report => importPs5Package(input, report));
  } });
  async function importPs5Package(input, report) {
    const result = await ps5NativePackages.importPackage(input, report);
    logger.audit('ps5-native-package-imported', {
      jobId: result.id,
      packageSetId: result.registration?.packageSetId || null,
      titleId: result.titleId,
      contentId: result.contentId,
      sha256: result.sha256,
      installed: false,
      launchVerified: false,
      productionRestorable: false,
    });
    return result;
  }
  register({ name: 'ps5-native-packages:control-status', classification: 'read-only', handler: () => ps5UpstreamControlPackage.status() });
  register({ name: 'ps5-native-packages:a8-distinct-control-status', classification: 'read-only', handler: () => ps5FpkgDistinctControlPackage.status() });
  register({ name: 'ps5-native-packages:a8-distinct-control-prepare', classification: 'mutating', handler: () => ps5FpkgDistinctControlPackage.prepareSelectedAndRegister() });
  register({ name: 'ps5-native-packages:a8-distinct-control-install-plan', classification: 'mutating', handler: (_input, context) => ps5FpkgDistinctControlInstallGate.plan(context.session?.id) });
  register({ name: 'ps5-native-packages:a8-distinct-control-install', classification: 'destructive', confirmation: A8_CONTROL_INSTALL_CONFIRMATION, validate: asObject, handler: async (input, context) => {
    const result = await ps5FpkgDistinctControlInstallGate.start(input, context.session?.id);
    logger.audit('ps5-a8-distinct-control-install-started', {
      operationId: result.operationId, packageSetId: result.packageSetId, titleId: A8_DISTINCT_CONTROL.titleId,
      planDigest: result.planDigest, installed: false, automaticRetry: false,
    });
    return result;
  } });
  register({ name: 'ps5-native-packages:a10-transition-control-status', classification: 'read-only', handler: () => ps5A10TransitionControlPackage.status() });
  register({ name: 'ps5-native-packages:a10-transition-control-prepare', classification: 'mutating', handler: () => ps5A10TransitionControlPackage.prepareSelectedAndRegister() });
  register({ name: 'ps5-native-packages:a10-transition-control-install-plan', classification: 'mutating', handler: (_input, context) => ps5A10TransitionControlInstallGate.plan(context.session?.id) });
  register({ name: 'ps5-native-packages:a10-transition-control-install', classification: 'destructive', confirmation: A10_TRANSITION_CONTROL.confirmation, validate: asObject, handler: async (input, context) => {
    const result = await ps5A10TransitionControlInstallGate.start(input, context.session?.id);
    logger.audit('ps5-a10-transition-control-install-started', {
      operationId: result.operationId, packageSetId: result.packageSetId, titleId: A10_TRANSITION_CONTROL.titleId,
      planDigest: result.planDigest, installed: false, automaticRetry: false,
    });
    return result;
  } });
  register({ name: 'ps5-native-packages:control-import', classification: 'mutating', handler: () => ps5UpstreamControlPackage.importPackage() });
  register({ name: 'ps5-native-packages:control-restore', classification: 'destructive', confirmation: 'INSTALL PS5 UPSTREAM CONTROL PACKAGE', handler: async () => {
    const control = await ps5UpstreamControlPackage.status();
    const packageSet = createV3Repositories(db).packageSets.listByTitle(control.titleId).find(item => item.id === Number(control.packageSetId));
    if (control.status !== 'ready' || !packageSet || packageSet.manifest?.controlProfile !== 'upstream-stock-9084c0e') throw Object.assign(new Error(L('The pinned upstream control PKG is not ready.', 'De gepinde upstream control-PKG is niet gereed.')), { code: 'PS5_CONTROL_NOT_READY' });
    const operation = await ps5NativePackageInstalls.start({ packageSet, titleId: control.externalTitleId });
    logger.audit('ps5-upstream-control-install-started', { operationId: operation.id, packageSetId: packageSet.id, sha256: control.sha256, installed: false });
    return { ...operation, operationId: operation.id, controlProfile: packageSet.manifest.controlProfile, installed: false, postScanRequired: true };
  } });
  register({ name: 'ps5-native-packages:control-restore-verify', classification: 'mutating', validate: asObject, handler: async input => {
    if (!input.operationId) throw Object.assign(new Error(L('A control installation ID is required for the independent post-scan.', 'Een control-installatie-ID is vereist voor de onafhankelijke post-scan.')), { code: 'PS5_CONTROL_POST_SCAN_OPERATION' });
    const operation = ps5NativePackageInstalls.get(input.operationId);
    if (operation.status !== 'awaiting_post_scan' || operation.titleId !== 'PPSA99099') throw Object.assign(new Error(L('The upstream control installation is not ready for the independent post-scan.', 'De upstream control-installatie is niet gereed voor de onafhankelijke post-scan.')), { code: 'PS5_CONTROL_POST_SCAN_STATE' });
    await runConsoleScan();
    const row = db.runQuery("SELECT ci.install_state,ci.installed_version,ci.last_seen_at AS observed_at FROM console_installs ci JOIN titles t ON t.id=ci.title_id WHERE t.platform='ps5' AND t.title_id='PPSA99099' ORDER BY ci.last_seen_at DESC LIMIT 1")[0];
    if (row?.install_state === 'observed' && Number(row.observed_at || 0) >= Number(operation.providerCompletedAt || 0)) {
      const completed = ps5NativePackageInstalls.markPostScan(input.operationId, { source: 'post-install-console-scan', ...row });
      await ps5UpstreamControlPackage.recordInstallEvidence({ operationId: input.operationId, source: 'post-install-console-scan', ...row });
      logger.audit('ps5-upstream-control-install-proven', { operationId: input.operationId, titleId: 'PPSA99099', observedAt: row.observed_at, installed: true });
      return { verified: true, installed: true, source: 'post-install-console-scan', evidence: row, operation: completed };
    }
    logger.audit('ps5-upstream-control-install-not-observed', { operationId: input.operationId, titleId: 'PPSA99099', installed: false });
    return { verified: false, installed: false, source: 'post-install-console-scan', reason: 'console-install-not-observed' };
  } });
  register({ name: 'ps5-native-packages:launch-reference-status', classification: 'read-only', handler: () => ps5LaunchReferencePackage.status() });
  register({ name: 'ps5-native-packages:launch-reference-import', classification: 'mutating', handler: () => ps5LaunchReferencePackage.importPackage() });
  register({ name: 'ps5-native-packages:launch-reference-restore', classification: 'destructive', confirmation: 'INSTALL PS5 LAUNCH REFERENCE', handler: async () => {
    const reference = ps5LaunchReferencePackage.status();
    const packageSet = createV3Repositories(db).packageSets.listByTitle(reference.titleId).find(item => item.id === Number(reference.packageSetId));
    if (reference.status !== 'ready' || !packageSet || packageSet.manifest?.launchReferenceProfile !== 'websrv-launcher-1afd476') throw Object.assign(new Error(L('The pinned websrv launch reference is not ready.', 'De gepinde websrv-launchreferentie is niet gereed.')), { code: 'PS5_LAUNCH_REFERENCE_NOT_READY' });
    const operation = await ps5NativePackageInstalls.start({ packageSet, titleId: reference.externalTitleId });
    logger.audit('ps5-launch-reference-install-started', { operationId: operation.id, packageSetId: packageSet.id, sha256: reference.sha256, installed: false, launchVerified: false });
    return { ...operation, operationId: operation.id, launchReferenceProfile: packageSet.manifest.launchReferenceProfile, installed: false, launchVerified: false, postScanRequired: true };
  } });
  register({ name: 'ps5-native-packages:launch-reference-restore-verify', classification: 'mutating', validate: asObject, handler: async input => {
    if (!input.operationId) throw Object.assign(new Error(L('A launch reference installation ID is required for the independent post-scan.', 'Een launchreferentie-installatie-ID is vereist voor de onafhankelijke post-scan.')), { code: 'PS5_LAUNCH_REFERENCE_POST_SCAN_OPERATION' });
    const operation = ps5NativePackageInstalls.get(input.operationId);
    if (operation.status !== 'awaiting_post_scan' || operation.titleId !== 'FAKE00000') throw Object.assign(new Error(L('The launch reference installation is not ready for the independent post-scan.', 'De launchreferentie-installatie is niet gereed voor de onafhankelijke post-scan.')), { code: 'PS5_LAUNCH_REFERENCE_POST_SCAN_STATE' });
    await runConsoleScan();
    const row = db.runQuery("SELECT ci.install_state,ci.installed_version,ci.last_seen_at AS observed_at FROM console_installs ci JOIN titles t ON t.id=ci.title_id WHERE t.platform='ps5' AND t.title_id='FAKE00000' ORDER BY ci.last_seen_at DESC LIMIT 1")[0];
    if (row?.install_state === 'observed' && Number(row.observed_at || 0) >= Number(operation.providerCompletedAt || 0)) {
      const completed = ps5NativePackageInstalls.markPostScan(input.operationId, { source: 'post-install-console-scan', ...row });
      ps5LaunchReferencePackage.recordInstallEvidence({ operationId: input.operationId, source: 'post-install-console-scan', ...row });
      logger.audit('ps5-launch-reference-install-proven', { operationId: input.operationId, titleId: 'FAKE00000', observedAt: row.observed_at, installed: true, launchVerified: false });
      return { verified: true, installed: true, launchVerified: false, nextAction: 'manual-launch-required', source: 'post-install-console-scan', evidence: row, operation: completed };
    }
    logger.audit('ps5-launch-reference-install-not-observed', { operationId: input.operationId, titleId: 'FAKE00000', installed: false, launchVerified: false });
    return { verified: false, installed: false, launchVerified: false, nextAction: 'repeat-post-scan', source: 'post-install-console-scan', reason: 'console-install-not-observed' };
  } });
  register({ name: 'ps5-native-packages:compare', classification: 'read-only', validate: asObject, handler: input => {
    const sets = createV3Repositories(db).packageSets.listByTitle(input.titleId);
    return comparePs5PackageSets({ candidate: sets.find(item => item.id === Number(input.candidatePackageSetId)), reference: sets.find(item => item.id === Number(input.referencePackageSetId)), operations: ps5NativePackageInstalls.list(), inspectPackage: filePath => ps5NativePackages.inspectPackage(filePath) });
  } });
  register({ name: 'ps5-native-packages:create', classification: 'mutating', validate: asObject, handler: input => ps5NativePackages.create(input) });
  register({ name: 'ps5-native-packages:list', classification: 'read-only', handler: () => ps5NativePackages.list() });
  register({name:'ps5-native-packages:history',classification:'read-only',validate:input=>input==null?{}:asObject(input),handler:input=>ps5NativePackages.history(input)});
  register({name:'ps5-native-packages:cancel-job',classification:'mutating',validate:asObject,handler:input=>ps5NativePackages.cancelJob(input.id)});
  register({name:'ps5-native-packages:archive-job',classification:'mutating',validate:asObject,handler:input=>ps5NativePackages.archiveJob(input.id,input.archived)});
  register({name:'ps5-native-packages:state-status',classification:'read-only',handler:()=>ps5NativePackages.stateStatus()});
  register({name:'ps5-native-packages:state-reload',classification:'mutating',handler:()=>ps5NativePackages.reload()});
  register({name:'ps5-native-packages:state-recovery-plan',classification:'read-only',handler:()=>ps5NativePackages.stateRecoveryPlan()});
  register({name:'ps5-native-packages:state-recover',classification:'destructive',validate:asObject,confirmation:()=>ps5NativePackages.stateRecoveryPlan().requiredConfirmation,handler:input=>ps5NativePackages.restoreJobState(input)});
  const ps5PackageCleanup = require('../services/ps5-package-cleanup-service').createPs5PackageCleanupService({ db,
    outputRoot: ps5NativePackageOutputRoot, allowedRoots, assertAvailable: titleId => ps5PackageOrganization?.assertTitleAvailable(titleId), operations: () => ps5NativePackageInstalls.list(),
    jobs: () => [...ps5NativePackages.list(), ...ps5ConsoleStaging.list({ summary: false })], handoffs: () => ps5NativePackages.handoffReferences() });
  ps5PackageOrganization = require('../services/ps5-package-organization-service').createPs5PackageOrganizationService({ db,
    cleanupRecovery: titleId => ps5PackageCleanup.latest(titleId),
    stateRoot: path.join(paths.config, 'package-organization'), outputRoot: ps5NativePackageOutputRoot, allowedRoots,
    jobs: () => [...ps5NativePackages.list(), ...ps5ConsoleStaging.list({ summary: false })], operations: () => ps5NativePackageInstalls.list(), reservations: () => ps5NativePackageInstalls.artifactReservations(),
    handoffs: () => ps5NativePackages.handoffReferences(), relocatePublishedArtifacts: (moves, direction) => ps5NativePackages.relocatePublishedArtifacts(moves, direction),
    audit: (event, details) => logger.audit(event, details) });
  registry.ps5PackageOrganization = ps5PackageOrganization;
  register({ name: 'ps5-native-packages:organization-plan', classification: 'mutating', validate: asObject, handler: input => ps5PackageOrganization.plan(input) });
  register({ name: 'ps5-native-packages:organization-status', classification: 'read-only', validate: asObject, handler: input => ps5PackageOrganization.status(input.id) });
  register({ name: 'ps5-native-packages:organization-latest', classification: 'read-only', validate: asObject, handler: input => ps5PackageOrganization.latest(input) });
  register({ name: 'ps5-native-packages:organization-apply', classification: 'destructive', confirmation: input => ps5PackageOrganization.status(input.id).confirmation, validate: asObject, handler: input => ps5PackageOrganization.apply(input) });
  register({ name: 'ps5-native-packages:organization-undo', classification: 'destructive', confirmation: input => ps5PackageOrganization.status(input.id).rollbackConfirmation, validate: asObject, handler: input => ps5PackageOrganization.undo(input) });
  // Renames a game folder only while nothing reads or writes library files: no PS5 install in
  // flight, no package job running, no transfer active and no library scan.
  const ACTIVE_INSTALL = new Set(['pending', 'queued', 'preparing', 'staging', 'installing', 'awaiting_post_scan', 'launch_preflight_pending', 'launch_test_pending', 'launching']);
  // Package jobs that are executing block every rename. A job that waits for the owner (for
  // example registration_pending) only holds the folders its paths point into, so a later resume
  // still finds its files.
  const RUNNING_PACKAGE_JOB = new Set(['queued', 'source_validating', 'analyzing', 'building', 'verifying', 'package_validating']);
  const SETTLED_PACKAGE_JOB = new Set(['artifact_registered', 'failed', 'package_blocked', 'cancelled', 'unavailable']);
  const jobPaths = job => [job.sourcePath, job.outputPath, job.importRoot, ...(job.manifest?.components || []).map(item => item.absolutePath), ...(job.registration?.publishedArtifacts || []).map(item => item.absolutePath)].filter(Boolean).map(String);
  const within = (entry, file) => { const relative = path.relative(entry, file); return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)); };
  const libraryBusy = entry => {
    if (entry) {
      const holder = ps5NativePackages.list().find(job => !SETTLED_PACKAGE_JOB.has(job.status) && jobPaths(job).some(file => within(entry, file)));
      return holder ? 'package-job-waiting' : null;
    }
    if (scanInFlight && !namingAfterScan) return 'library-scan';
    if (ps5NativePackageInstalls.list().some(item => ACTIVE_INSTALL.has(item.status))) return 'ps5-install';
    if (ps5NativePackages.list().some(job => RUNNING_PACKAGE_JOB.has(job.status))) return 'package-job';
    const transfers = transfer.state();
    if (transfers.activeCount || transfers.queuedCount) return 'transfer';
    return null;
  };
  libraryTitleFolders = createLibraryTitleFolderService({
    db, logger, stateRoot: path.join(paths.config, 'title-folders'), busy: libraryBusy,
    roots: () => configuredBackupPaths().map(root => { try { return resolveAllowedPath(String(root), allowedRoots(), { fallbackRoot: paths.root }); } catch { return null; } }).filter(Boolean),
    relocatePublishedArtifacts: (moves, direction) => ps5NativePackages.relocatePublishedArtifacts(moves, direction, { rewriteSettled: true }),
    audit: (event, details) => logger.audit(event, details),
  });
  registry.libraryTitleFolders = libraryTitleFolders;
  register({ name: 'library:title-folders-plan', classification: 'read-only', validate: asObject, handler: () => libraryTitleFolders.plan() });
  register({ name: 'library:title-folders-apply', classification: 'mutating', validate: asObject, handler: input => { const result = libraryTitleFolders.apply({ items: input.items, origin: 'owner' }); if (result.results.some(item => item.applied)) broadcast('library:title-folders-changed', { origin: 'owner' }); return result; } });
  register({ name: 'library:title-folders-undo', classification: 'mutating', validate: asObject, handler: input => libraryTitleFolders.undo({ id: input.id }) });
  register({ name: 'library:title-folders-history', classification: 'read-only', validate: asObject, handler: () => libraryTitleFolders.history() });
  register({ name: 'ps5-native-packages:cleanup', classification: 'mutating', validate: asObject, handler: input => {
    const { action, ...payload } = input;
    if (!['plan', 'apply', 'restore', 'latest'].includes(action)) throw new TypeError('Invalid package cleanup action.');
    return ps5PackageCleanup[action](action === 'latest' ? payload.titleId : payload);
  } });
  register({ name: 'ps5-native-packages:get', classification: 'read-only', validate: asObject, handler: input => ps5NativePackages.get(input.id) });
  register({ name: 'ps5-native-packages:run', classification: 'mutating', validate: asObject, handler: input => { ps5PackageOrganization?.assertTitleAvailable(ps5NativePackages.get(input.id).titleId); return ps5NativePackages.start(input.id); } });
  register({ name: 'ps5-native-packages:resume', classification: 'mutating', validate: asObject, handler: input => { ps5PackageOrganization?.assertTitleAvailable(ps5NativePackages.get(input.id).titleId); return ps5NativePackages.resume(input.id); } });
  register({ name: 'ps5-console-staging:probe', classification: 'read-only', handler: () => ps5ConsoleStaging.probe() });
  register({ name: 'ps5-console-staging:discover', classification: 'read-only', validate: asObject, handler: input => ps5ConsoleStaging.discover(input) });
  register({ name: 'ps5-console-staging:create', classification: 'mutating', validate: asObject, handler: input => ps5ConsoleStaging.create(input) });
  register({ name: 'ps5-console-staging:list', classification: 'read-only', handler: () => ps5ConsoleStaging.list({ summary: true }) });
  register({ name: 'ps5-console-staging:get', classification: 'read-only', validate: asObject, handler: input => ps5ConsoleStaging.get(input.id) });
  register({ name: 'ps5-console-staging:run', classification: 'mutating', validate: asObject, handler: input => ps5ConsoleStaging.run(input.id) });
  // One command for the whole way from a running game to a registered package. Reads the PS5 only.
  register({ name: 'ps5-console-package:preview', classification: 'read-only', validate: asObject, handler: input => ps5ConsolePackageChain.preview(input) });
  register({ name: 'ps5-console-package:start', classification: 'mutating', validate: asObject, handler: input => ps5ConsolePackageChain.start(input) });
  register({ name: 'ps5-console-package:list', classification: 'read-only', handler: () => ps5ConsolePackageChain.list() });
  register({ name: 'ps5-console-staging:resume', classification: 'mutating', validate: asObject, handler: input => ps5ConsoleStaging.resume(input.id) });
  register({ name: 'ps5-profile:inspect', classification: 'read-only', handler: () => ps5Profiles.inspect() });
  register({ name: 'ps5-profile:runtime-status', classification: 'read-only', handler: () => ps5ProfileRuntime.status() });
  register({ name: 'ps5-profile:boot-inspect', classification: 'read-only', permission:'expert', handler: inspectPs5UploadLoader });
  register({ name: 'ps5-profile:runtime-preflight', classification: 'read-only', handler: () => ps5ProfileRuntime.preflight() });
  register({ name: 'ps5-profile:start-payload', classification: 'destructive', confirmation: 'START PS5 PROFILE PAYLOAD', handler: () => ps5ProfileRuntime.startPayload() });
  register({ name: 'ps5-p15-a10:runtime-status', classification: 'read-only', handler: () => ps5P15A10RuntimeStage.status() });
  register({ name: 'ps5-p15-a10:runtime-plan', classification: 'mutating', handler: (_input, context) => ps5P15A10RuntimeStage.plan(context.session?.id) });
  register({ name: 'ps5-p15-a10:runtime-stage', classification: 'destructive', confirmation: P15_A10_CONFIRMATIONS.stage, validate: asObject, handler: (input, context) => ps5P15A10RuntimeStage.stage(input, context.session?.id) });
  register({ name: 'ps5-p15-a10:payload-start', classification: 'destructive', confirmation: P15_A10_CONFIRMATIONS.payload, validate: asObject, handler: input => ps5P15A10RuntimeStage.startPayload(input) });
  register({ name: 'ps5-p15-a10:runtime-restore', classification: 'destructive', confirmation: P15_A10_CONFIRMATIONS.restore, validate: asObject, handler: input => ps5P15A10RuntimeStage.restore(input) });
  register({ name: 'ps5-p15-r2:status', classification: 'read-only', handler: () => ps5P15R2Qualification.status() });
  register({ name: 'ps5-p15-r2:preflight', classification: 'read-only', handler: () => ps5P15R2Qualification.preflight() });
  register({ name: 'ps5-p15-r2:qualify', classification: 'mutating', handler: () => ps5P15R2Qualification.qualify() });
  register({ name: 'ps5-p15-r2:launch', classification: 'destructive', confirmation: P15_R2_CONFIRMATION, validate: asObject, handler: input => ps5P15R2Qualification.launch(input) });
  register({ name: 'ps5-profile:current-avatar', classification: 'read-only', validate: asObject, handler: input => ps5Profiles.currentAvatar(input) });
  register({ name: 'ps5-profile:list-operations', classification: 'read-only', handler: () => ps5Profiles.listOperations() });
  register({ name: 'ps5-profile:prepare-rename', classification: 'sensitive', validate: asObject, handler: input => ps5Profiles.prepareRename(input) });
  register({ name: 'ps5-profile:prepare-avatar', classification: 'sensitive', maxBodyBytes: 12 * 1024 * 1024, validate: asObject, handler: input => ps5Profiles.prepareAvatar(input) });
  register({ name: 'ps5-profile:apply', classification: 'destructive', confirmation: input => ps5Profiles.get(input?.id).confirmation, validate: asObject, handler: input => ps5Profiles.apply(input) });
  register({ name: 'ps5-profile:rollback', classification: 'destructive', confirmation: input => ps5Profiles.get(input?.id).rollbackConfirmation, validate: asObject, handler: input => ps5Profiles.rollback(input) });
  // 2026-11-12 live (LEGO 2K Drive, 8.52 GB): reading a large package takes minutes, longer than the
  // public proxy keeps one HTTP request open (~100 s, then 504). A browser request with a requestId
  // therefore waits at most RESTORE_PLAN_WAIT_MS and gets { pending: true }; asking again with the same
  // requestId and the same selection joins the same check. Every gate inside the plan stays unchanged.
  const pendingRestorePlans = require('./pending-requests').createPendingRequests({ fail: reason => Object.assign(new Error(reason === 'limit'
    ? L('Too many installation checks are running.', 'Er lopen te veel installatiecontroles.')
    : L('This installation check request is invalid or belongs to another package selection.', 'Deze aanvraag voor een installatiecontrole is ongeldig of hoort bij een andere pakketselectie.')), { code: reason === 'limit' ? 'PS5_PKG_PLAN_LIMIT' : 'PS5_RESTORE_PLAN_REQUEST' }) });
  register({ name: 'ps5-native-packages:restore-plan', classification: 'read-only', validate: asObject, handler: async input => {
    if (input.requestId === undefined) return buildPs5RestorePlan(input);
    const binding = JSON.stringify([String(input.titleId), Number(input.packageSetId), Array.isArray(input.componentIds) ? input.componentIds.map(String) : null, input.deferIfBusy === true]);
    return pendingRestorePlans.run(input.requestId, binding, () => buildPs5RestorePlan(input));
  } });
  function readPs5RestorePackageSet(input) {
    let resolvedTitleId = input.titleId;
    if (/^[A-Z]{4}\d{5}$/i.test(String(resolvedTitleId || '').trim())) {
      const row = db.runQuery(`SELECT id FROM titles WHERE UPPER(title_id) = '${String(resolvedTitleId).trim().toUpperCase()}' LIMIT 1`)[0];
      if (row?.id != null) resolvedTitleId = row.id;
    }
    let packageSet = createV3Repositories(db).packageSets.listByTitle(resolvedTitleId).find(item => item.id === Number(input.packageSetId));
    if (!packageSet || packageSet.platform !== 'ps5' || packageSet.manifest?.packageFormat?.container !== 'FIH') throw Object.assign(new Error(L('Verified PS5 FIH package set not found.', 'Geverifieerde PS5 FIH-packageset niet gevonden.')), { code: 'PS5_RESTORE_PACKAGE_SET' });
    if (['chimera-a8-distinct-control-v1', A8_DISTINCT_CONTROL.controlProfile, A10_TRANSITION_CONTROL.controlProfile].includes(packageSet.manifest?.controlProfile)) throw Object.assign(new Error(L('This Chimera control requires the separate target-absent installation gate.', 'Deze Chimera-control vereist de afzonderlijke target-absent installatiegate.')), { code: 'PS5_A8_CONTROL_INSTALL_GATE_REQUIRED' });
    packageSet = require('../services/ps5-package-component-selection').selectRegisteredComponents(packageSet, input.componentIds);
    ps5PackageOrganization.assertPackageAvailable(packageSet.id);
    for (const component of packageSet.components) if (component.metadata?.absolutePath) ps5PackageOrganization.assertArtifactAvailable(component.metadata.absolutePath);
    return packageSet;
  }
  async function buildPs5RestorePlan(input) {
    const packageSet = readPs5RestorePackageSet(input);
    const orderedComponents = [...packageSet.components].sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    const approved = await ps5NativePackageInstalls.plan({ packageSet, titleId: packageSet.manifest?.title?.titleId || packageSet.components[0]?.metadata?.titleId?.value, requestId: input.requestId, deferIfBusy: input.deferIfBusy === true });
    const readiness = approved.readiness;
    return { ...approved, packageSet, componentIds: orderedComponents.map(item => item.componentId), orderedComponents, installer: readiness?.engine, readiness, confirmation: 'INSTALL PS5 DEBUG PACKAGE', installed: false, postScanRequired: true, experimental: true };
  }
  register({ name: 'ps5-native-packages:restore', classification: 'destructive', confirmation: 'INSTALL PS5 DEBUG PACKAGE', validate: asObject, handler: async input => {
    const packageSet = readPs5RestorePackageSet(input);
    if (!input.planToken) throw Object.assign(new Error(L('A reviewed installation plan is required.', 'Een gecontroleerd installatieplan is vereist.')), { code: 'PS5_PKG_PLAN_REQUIRED' });
    const operation = ps5NativePackageInstalls.enqueue({ packageSet, planToken: input.planToken, titleId: packageSet.manifest?.title?.titleId || packageSet.components[0]?.metadata?.titleId?.value });
    logger.audit('ps5-native-package-install-queued', { operationId: operation.id, packageSetId: packageSet.id, titleId: input.titleId, components: operation.components.map(item => ({ componentId: item.componentId, sha256: item.sha256 })) });
    return { ...operation, operationId: operation.id, experimental: true };
  } });
  register({ name: 'ps5-native-packages:restore-status', classification: 'read-only', validate: asObject, handler: input => ps5NativePackageInstalls.get(input.operationId) });
  register({name:'ps5-native-packages:restore-reconcile',classification:'mutating',validate:asObject,handler:input=>ps5NativePackageInstalls.reconcile(input.operationId)});
  register({ name: 'ps5-native-packages:restore-list', classification: 'read-only', handler: () => ps5NativePackageInstalls.list() });
  register({ name: 'ps5-native-packages:a8-control-candidates', classification: 'read-only', handler: () => ps5FpkgControlCandidates.listCached() });
  register({ name: 'ps5-native-packages:restore-cancel', classification: 'destructive', confirmation: 'CANCEL PS5 PACKAGE INSTALL', validate: asObject, handler: input => ps5NativePackageInstalls.cancel(input.operationId) });
  // The independent post-install console scan. The Install window runs it; when nobody has the window
  // open (minimised, closed tab), the background check below runs the very same scan (2026-11-11).
  const postScanInFlight = new Map();
  const verifyInstalledOperation = operationId => {
    if (postScanInFlight.has(operationId)) return postScanInFlight.get(operationId);
    const run = verifyInstalledOperationOnce(operationId).finally(() => postScanInFlight.delete(operationId));
    postScanInFlight.set(operationId, run);
    return run;
  };
  async function verifyInstalledOperationOnce(operationId) {
    try {
      const operation = await ps5NativePackageInstalls.verifyPostScan(operationId);
      notifyInstallResult(operation.titleId,true);
      ps5NativePackageInstalls.wakeQueue();
      return { verified: true, installed: true, launchVerified: false, productionRestorable: false, nextAction: 'launch-qualification-required', source: 'post-install-console-scan', evidence: operation.evidence, operation };
    } catch (error) {
      if (error.code !== 'PS5_PKG_POST_SCAN_NOT_OBSERVED') throw error;
      return { verified: false, installed: false, launchVerified: false, productionRestorable: false, source: 'post-install-console-scan', reason: 'console-install-not-observed' };
    }
  }
  register({ name: 'ps5-native-packages:restore-verify', classification: 'mutating', validate: asObject, handler: async input => {
    const pending = ps5NativePackageInstalls.get(input.operationId);
    if (pending.titleId !== String(input.titleId || '').toUpperCase()) throw Object.assign(new Error(L('Select this installation’s exact title.', 'Selecteer de exacte titel van deze installatie.')), { code: 'PS5_PKG_POST_SCAN_STATE' });
    return verifyInstalledOperation(input.operationId);
  } });
  // Independent post-install console check runs automatically in the background without requiring
  // the user to open the game modal or launch the title. Retries only while FTP is connected so
  // temporary disconnects never burn retries or leave Step 5 stuck indefinitely.
  const postScanAttempts = new Map();
  const backgroundPostScan = setInterval(() => {
    ps5NativePackageInstalls.wakeQueue();
    if (!ftp.isConnected()) return;
    let operations = [];
    try { operations = ps5NativePackageInstalls.list(); } catch (_) { return; }
    for (const operation of operations) {
      if (operation.status !== 'awaiting_post_scan') { postScanAttempts.delete(operation.id); continue; }
      if (postScanInFlight.has(operation.id)) continue;
      const age = Date.now() - Number(operation.updatedAt || 0);
      if (age < 5_000 || age > 24 * 60 * 60 * 1000) continue;
      const attempts = postScanAttempts.get(operation.id);
      const retryDelayMs = (attempts?.count || 0) < 10 ? 20_000 : 60_000;
      if (attempts && (attempts.count >= 40 || Date.now() - attempts.at < retryDelayMs)) continue;
      postScanAttempts.set(operation.id, { count: (attempts?.count || 0) + 1, at: Date.now() });
      verifyInstalledOperation(operation.id).catch(error => logger.warn?.('[PS5 install] Background console check failed', { operationId: operation.id, error: error.message }));
    }
  }, 10_000);
  backgroundPostScan.unref?.();
  register({ name: 'ps5-native-packages:restore-launch-plan', classification: 'read-only', validate: asObject, handler: input => {
    const operation = ps5NativePackageInstalls.get(input.operationId);
    if (operation.titleId === P15_R2_TITLE_ID) throw Object.assign(new Error(L('PPSA99099 requires the separate P15-R2 integrity, runtime, observer and foreground gate.', 'PPSA99099 vereist de afzonderlijke P15-R2 integriteits-, runtime-, observer- en foregroundgate.')), { code: 'P15_R2_GATE_REQUIRED' });
    if (operation.status !== 'installed_observed') throw Object.assign(new Error(L('The PS5 restore is not ready for launch qualification.', 'De PS5 restore is niet gereed voor launch qualification.')), { code: 'PS5_FPKG_LAUNCH_STATE' });
    return { operationId: operation.id, titleId: operation.titleId, packageSetId: operation.packageSetId, packageIdentitySha256: operation.packageIdentitySha256, confirmation: `LAUNCH VERIFY ${operation.titleId}`, launchVerified: false, productionRestorable: false };
  } });
  register({ name: 'ps5-native-packages:restore-launch', classification: 'destructive', confirmation: input => `LAUNCH VERIFY ${ps5NativePackageInstalls.get(input?.operationId).titleId}`, validate: asObject, handler: async input => {
    if (ps5NativePackageInstalls.get(input?.operationId).titleId === P15_R2_TITLE_ID) throw Object.assign(new Error(L('PPSA99099 may only be started through the P15-R2 one-run gate.', 'PPSA99099 mag uitsluitend via de P15-R2 one-run gate worden gestart.')), { code: 'P15_R2_GATE_REQUIRED' });
    const operation = await ps5NativePackageInstalls.startLaunchQualification(input.operationId, { confirmation: input.confirmation });
    logger.audit('ps5-fpkg-launch-requested', { operationId: operation.id, packageSetId: operation.packageSetId, titleId: operation.titleId, packageIdentitySha256: operation.packageIdentitySha256, launchVerified: false, productionRestorable: false });
    return operation;
  } });
  register({ name: 'ps5-native-packages:restore-launch-status', classification: 'mutating', validate: asObject, handler: async input => {
    const operation = await ps5NativePackageInstalls.pollLaunchQualification(input.operationId);
    logger.audit('ps5-fpkg-launch-observed', { operationId: operation.id, titleId: operation.titleId, status: operation.status, launchVerified: operation.launchVerified === true, productionRestorable: operation.productionRestorable === true, errorCode: operation.error?.code || null });
    return operation;
  } });
  register({ name: 'ps5-native-packages:retained-launch-evidence', classification: 'read-only', validate: asObject, handler: input => {
    if (Object.keys(input).some(key => key !== 'operationId') || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(input.operationId || ''))) {
      throw Object.assign(new Error(L('An exact PS5 operation ID is required.', 'Een exacte PS5-operation-ID is vereist.')), { code: 'PS5_FPKG_LAUNCH_EVIDENCE_INPUT' });
    }
    return ps5NativePackageInstalls.retainedLaunchEvidence(input.operationId);
  } });
  register({ name: 'local:scan-status', classification: 'read-only', handler: () => scanState });
  register({ name: 'db:backups:list', classification: 'read-only', handler: input => db.listBackups(input || null) });
  register({ name: 'db:firmware:labels', classification: 'read-only', handler: () => db.listFirmwareLabels() });
  register({ name: 'db:backups:upsert', classification: 'mutating', validate: asObject, handler: input => {
    const gameId = String(input.game_id || '').toUpperCase();
    if (!/^(CUSA|PPSA)\d{5}$/.test(gameId)) throw new Error(L('A valid CUSA or PPSA ID is required.', 'Een geldige CUSA- of PPSA-ID is vereist.'));
    const backupPath = resolveAllowedPath(String(input.backup_path || ''), allowedRoots(), { fallbackRoot: paths.root });
    const stat = fs.statSync(backupPath);
    db.upsertGameMinimal(gameId);
    db.upsertBackup({ game_id: gameId, backup_path: backupPath, size: stat.isFile() ? stat.size : 0, backup_type: stat.isDirectory() ? 'folder' : (path.extname(backupPath).slice(1) || 'file'), source: 'local' });
    return { success: true };
  } });
  register({ name: 'local:scan-backups', classification: 'mutating', validate: asObject, handler: input => runLocalLibraryScan({ refreshSizes: input.refreshSizes === true ? true : input.refreshSizes === false ? false : 'changed', origin: 'manual' }) });
  register({ name: 'library:evidence:override', classification: 'mutating', validate: asObject, handler: input => db.recordSemanticEvidence(input) });
  register({ name: 'library:evidence:list', classification: 'read-only', validate: asObject, handler: input => db.listSemanticEvidence(input) });
  register({ name: 'library:legacy-diagnostics', classification: 'read-only', handler: () => db.getLegacySemanticDiagnostics() });
  register({
    name: 'db:query', classification: 'read-only', validate: asObject,
    handler: input => {
      const sql = String(input.sql || '').trim();
      if (!/^(select|pragma|with\s)/i.test(sql) || /;\s*\S/.test(sql)) throw new Error(L('Only a single read-only SELECT, WITH or PRAGMA is allowed.', 'Alleen één read-only SELECT, WITH of PRAGMA is toegestaan.'));
      return db.runQuery(assertReadOnlySql(sql));
    },
  });
  register({
    name: 'db:games:update', classification: 'mutating', validate: asObject,
    handler: input => { db.updateGame(String(input.game_id || ''), asObject(input.fields)); return { success: true }; },
  });
  register({
    name: 'games:metadata-override', classification: 'mutating', validate: asObject,
    handler: input => {
      const id = String(input.game_id || '').trim().toUpperCase();
      if (!/^(CUSA|PPSA)\d{5}$/.test(id) || !db.getGame(id)) throw new Error('Onbekende game-ID.');
      const override = sanitizeOverride(input.fields, { strict: true });
      db.updateGame(id, { metadata_override: Object.keys(override).length ? JSON.stringify(override) : null });
      return { success: true, game_id: id, fields: Object.keys(override) };
    },
  });
  register({
    name: 'db:backups:delete', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject,
    handler: input => { db.deleteBackup(Number(input.id)); return { success: true }; },
  });
  register({ name: 'db:clear', classification: 'destructive', confirmation: 'WIS DATABASE', validate: asObject, handler: () => { db.clearAll(); return { success: true }; } });
  register({ name: 'db:clear-selective', classification: 'destructive', confirmation: 'WIS SELECTIE', validate: asObject, handler: input => { db.clearSelective(input); return { success: true }; } });
  register({ name: 'db:delete-rows', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => ({ deleted: db.deleteRows(String(input.table || ''), Array.isArray(input.ids) ? input.ids.map(Number).filter(Number.isInteger) : []) }) });
  register({ name: 'db:clear-hashes', classification: 'destructive', confirmation: 'WIS HASHES', validate: asObject, handler: () => { db.clearHashes(); return { success: true }; } });
  register({ name: 'db:export:sql', classification: 'read-only', handler: () => cacheDownload(db.exportSql(), `chimera_${Date.now()}.sql`) });
  register({ name: 'db:export:csv', classification: 'read-only', validate: asObject, handler: input => {
    const table = String(input.table || '');
    if (!['games', 'backups', 'game_hashes'].includes(table)) throw new Error(L('Invalid export table.', 'Ongeldige exporttabel.'));
    return cacheDownload(db.exportCsv(table), `chimera_${table}_${Date.now()}.csv`);
  } });

  const ensureFtp = () => {
    if (!ftp.isConnected() && !ftp.hasCredentials()) throw new Error(L('Connect to the PS5 via FTP first.', 'Maak eerst verbinding met de PS5 via FTP.'));
  };
  const ps5FpkgConsoleReadiness = createPs5FpkgConsoleReadinessService({
    ftp, ensureFtp, temporaryRoot: paths.tmp,
    getContext: () => ({ ...consoleProfiles.context(), host: settings.get('ftp.host', ''), ftpPort: Number(settings.get('ftp.port', 21)), connectionRevision: ftp.connectionRevision?.() }),
    // The firmware entered under Jailbreak setup counts too, so the owner never types it twice.
    firmwareProvider: () => { const state = consoleProfiles.list(); return state.profiles.find(item => item.id === state.activeId)?.components?.firmware || settings.get('operations.compatibility', {})?.firmware || ''; },
  });
  register({ name: 'ps5-fpkg:console-readiness', classification: 'read-only', handler: () => ps5FpkgConsoleReadiness.check() });
  const gameId = value => {
    const id = String(value || '').trim().toUpperCase();
    if (!/^(CUSA|PPSA)\d{5}$/.test(id)) throw new Error(L('A valid CUSA or PPSA ID is required.', 'Een geldige CUSA- of PPSA-ID is vereist.'));
    return id;
  };
  const remotePath = value => {
    const remote = path.posix.normalize(String(value || '').trim().replace(/\\/g, '/'));
    if (!remote.startsWith('/') || remote.includes('\0') || remote === '/') throw new Error(L('A valid absolute PS5 path is required.', 'Een geldig absoluut PS5-pad is vereist.'));
    return remote;
  };
  const directorySize = async root => {
    let total = 0;
    const pending = [root];
    while (pending.length) {
      const current = pending.pop();
      for (const entry of await fs.promises.readdir(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) pending.push(full);
        else if (entry.isFile()) total += (await fs.promises.stat(full)).size;
      }
    }
    return total;
  };
  const transferBackupRoot = () => {
    const configured = String(settings.get('transfer.backupPath', '') || '').trim();
    const preferred = configured || (fs.existsSync('/game-backups') ? '/game-backups' : paths.backups);
    const root = resolveAllowedPath(preferred, allowedRoots(), { fallbackRoot: paths.root });
    fs.mkdirSync(root, { recursive: true });
    return root;
  };

  transfer.registerExecutor('ftp-download-file', descriptor => async ({ client, progress, throwIfCancelled }) => {
    const id = gameId(descriptor.gameId);
    const source = remotePath(descriptor.source);
    const destination = resolveAllowedPath(String(descriptor.destination || ''), allowedRoots(), { fallbackRoot: paths.root });
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const { size } = await resumableDownload({ client, source, destination, onProgress: info => { throwIfCancelled(); progress(info); }, hooks: localSpaceCheck(destination) });
    db.upsertBackup({ game_id: id, backup_path: destination, size, backup_type: path.extname(destination).slice(1) || 'bestand' });
    return { localPath: destination };
  });
  // Folder uploads use a few FTP connections at once; each file still goes over one connection, since
  // console FTP servers close a file on STOR. 1 turns it off; the default is deliberately modest.
  const uploadHooks = createWorkerClient => {
    const connections = Math.max(1, Math.min(4, Number(settings.get('transfer.parallelUploads', 2)) || 1));
    return { ...(connections > 1 && createWorkerClient ? { fileConcurrency: connections, _createWorkerClient: createWorkerClient } : {}), ...bandwidthHooks() };
  };
  transfer.registerExecutor('ftp-download-folder', descriptor => async ({ client, createWorkerClient, progress, throwIfCancelled }) => {
    const id = gameId(descriptor.gameId);
    const source = remotePath(descriptor.source);
    const destination = resolveAllowedPath(String(descriptor.destination || ''), allowedRoots(), { fallbackRoot: paths.root });
    return captureBackup({ client, createWorkerClient, progress, throwIfCancelled, id, source, backupRoot: path.dirname(destination) });
  });
  transfer.registerExecutor('ftp-upload-path', descriptor => async ({ client, createWorkerClient, progress, throwIfCancelled }) => {
    const source = resolveAllowedPath(String(descriptor.source || ''), allowedRoots(), { fallbackRoot: paths.root });
    const destination = remotePath(descriptor.destination);
    const stat = fs.statSync(source);
    const onProgress = info => { throwIfCancelled(); progress(info); };
    if (stat.isDirectory()) await client.uploadDirectory(source, destination, onProgress, uploadHooks(createWorkerClient));
    else await client.uploadFile(source, destination, onProgress);
    if (descriptor.gameId) {
      const id = gameId(descriptor.gameId);
      if (descriptor.porkFolderName) db.setGamePorked(id, String(descriptor.porkFolderName).slice(0, 255));
      if (descriptor.porkFolderName || descriptor.storeFtpPath) saveConsoleLocation(id, destination);
    }
    return { success: true, remotePath: destination };
  });
  transfer.registerExecutor('ezremote-download', descriptor => async ({ progress }) => {
    const source = ecosystem.listRemoteSources().find(item => item.id === String(descriptor.sourceId || ''));
    if (!source || source.enabled === false) throw new Error(L('The saved ezRemote source no longer exists or is disabled.', 'De opgeslagen ezRemote-bron bestaat niet meer of is uitgeschakeld.'));
    const destinationRoots = settings.get('ezremote.destinationRoots', DEFAULT_DESTINATION_ROOTS);
    const input = {
      source,
      sourcePath: descriptor.sourcePath,
      destinationPath: descriptor.destinationPath,
      size: descriptor.size,
      id: descriptor.requestId,
      password: secrets.get(`ecosystem.remoteSource.${source.id}`) || '',
      destinationRoots: Array.isArray(destinationRoots) ? destinationRoots : DEFAULT_DESTINATION_ROOTS,
    };
    const ensured = await ezRemote.ensureDownload(input);
    if (ensured.completed) {
      progress({ bytesOverall: ensured.download.transferred, size: ensured.download.size, file: ensured.path });
      return ensured.download;
    }
    return ezRemote.waitFor(ensured.path, { progress });
  });
  // Refuses a copy that cannot fit before it is queued; an unknown amount of space becomes a notice on the job.
  const consoleSpaceNotice = (type, options) => {
    if (!['upload', 'pork'].includes(type) || !options.localPath || !options.remotePath) return null;
    const bytes = transferSpace.localPathBytes(options.localPath);
    return bytes === null ? transferSpace.unmeasured() : transferSpace.checkConsole(options.remotePath, bytes);
  };
  const queueTransfer = (type, options, runner) => {
    ensureFtp();
    const consoleContext = consoleProfiles.context();
    const queued = transfer.enqueue(type, { ...options, consoleProfileId: consoleContext.id, consoleContext, notice: consoleSpaceNotice(type, options) }, runner);
    queued.promise.catch(error => logger.warn(`[Transfer] ${options.label} gestopt: ${error.message}`));
    return queued;
  };

  registerTransferCommands(register, { transfer, asObject });

  register({ name: 'ezremote:status', classification: 'read-only', handler: () => ezRemote.probe() });
  register({ name: 'ezremote:downloads', classification: 'read-only', handler: () => ezRemote.downloads() });
  register({
    name: 'ezremote:download', classification: 'mutating', input: 'EzRemoteDownload', validate: asObject,
    handler: input => {
      const sourceId = String(input.sourceId || '');
      const source = ecosystem.listRemoteSources().find(item => item.id === sourceId);
      if (!source || source.enabled === false) throw new Error(L('Choose an active saved remote source.', 'Kies een actieve opgeslagen remote bron.'));
      const requestId = Date.now() * 1_000 + Math.floor(Math.random() * 1_000);
      const destinationRoots = settings.get('ezremote.destinationRoots', DEFAULT_DESTINATION_ROOTS);
      const validated = buildDownloadRequest({
        source, sourcePath: input.sourcePath, destinationPath: input.destinationPath,
        size: Math.max(0, Number(input.size) || 0), id: requestId,
        destinationRoots: Array.isArray(destinationRoots) ? destinationRoots : DEFAULT_DESTINATION_ROOTS,
      });
      if (String(input.confirmation || '') !== `DOWNLOAD ${validated.dest_path}`) throw new Error(`Typ exact: DOWNLOAD ${validated.dest_path}`);
      const descriptor = {
        kind: 'ezremote-download', sourceId,
        sourcePath: String(input.sourcePath || ''), destinationPath: validated.dest_path,
        size: validated.size, requestId,
      };
      const queued = transfer.enqueue('ezremote-download', {
        label: `ezRemote · ${source.label}`,
        consoleId: String(settings.get('ftp.host', '') || 'default'),
        remotePath: descriptor.destinationPath,
        descriptor,
        cancellable: false,
        maxAttempts: 1,
        idempotencyKey: `ezremote:${sourceId}:${descriptor.sourcePath}:${descriptor.destinationPath}`,
        provenance: `remote-source:${sourceId}`,
      });
      queued.promise.catch(error => logger.warn(`[ezRemote] Downloadtaak gestopt: ${error.message}`));
      return { success: true, jobId: queued.jobId, deduplicated: queued.deduplicated, cancellable: false };
    },
  });

  // What a scan knows first; for a game no scan has seen, look on the console itself.
  const findConsoleLocation = async id => {
    const stored = db.getConsoleLocation(id);
    if (stored) return stored;
    const custom = (settings.get('remoteGamePaths', []) || []).map(item => item.path).filter(Boolean);
    for (const rawRoot of (custom.length ? custom : ftp.DEFAULT_SCAN_PATHS || [])) {
      const root = String(rawRoot).replace(/\/+$/, '') + '/';
      try {
        const matches = (await ftp.listDir(root))
          .filter(entry => entry.isDir && String(entry.name).toUpperCase().startsWith(id))
          .map(entry => ({ name: entry.name, rank: locationRank(id, entry.name) }))
          .filter(entry => entry.rank !== null)
          .sort((a, b) => a.rank - b.rank);
        if (matches.length) return `${root}${matches[0].name}`;
      } catch (error) { logger.info(`[FTP] ${root} overslaan: ${error.message}`); }
    }
    return null;
  };
  register({ name: 'ftp:find-game', classification: 'read-only', validate: asObject, handler: async input => {
    ensureFtp();
    return findConsoleLocation(gameId(input.game_id));
  } });
  register({ name: 'ftp:delete-game', classification: 'destructive', confirmation: 'VERWIJDER VAN PS5', validate: asObject, handler: async input => {
    ensureFtp();
    const id = gameId(input.game_id);
    const location = db.getConsoleLocation(id);
    if (!location) throw new Error(L('No PS5 path is saved for this game.', 'Voor dit spel is geen PS5-pad opgeslagen.'));
    await ftp.removeDir(guardedGameFolder(remotePath(location), id));
    db.markConsoleInstallAbsent(id, location);
    saveConsoleLocation(id, '');
    return { success: true };
  } });
  register({ name: 'ftp:download', classification: 'mutating', validate: asObject, handler: input => {
    const id = gameId(input.game_id);
    const source = remotePath(input.remotePath);
    const destination = path.join(transferBackupRoot(), id, path.posix.basename(source));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const { jobId } = queueTransfer('download', { label: `Download ${id}/${path.basename(destination)}`, gameId: id, localPath: destination, remotePath: source, idempotencyKey: `ftp-download:${id}:${source}:${destination}`, provenance: 'ftp:download', descriptor: { kind: 'ftp-download-file', gameId: id, source, destination } }, async ({ client, progress, throwIfCancelled }) => {
      const { size } = await resumableDownload({ client, source, destination, onProgress: info => { throwIfCancelled(); progress(info); }, hooks: localSpaceCheck(destination) });
      db.upsertBackup({ game_id: id, backup_path: destination, size, backup_type: path.extname(destination).slice(1) || 'bestand' });
      return { localPath: destination };
    });
    return { success: true, jobId };
  } });
  register({ name: 'ftp:download-folder', classification: 'mutating', validate: asObject, handler: async input => {
    const id = gameId(input.game_id);
    const location = await findConsoleLocation(id);
    if (!location) throw new Error(L('No PS5 path is saved for this game. Run a scan first.', 'Voor dit spel is geen PS5-pad opgeslagen. Voer eerst een scan uit.'));
    const source = remotePath(location);
    const destination = path.join(transferBackupRoot(), path.posix.basename(source));
    const { jobId } = queueTransfer('download-folder', { label: `Backup ${id} ← PS5`, gameId: id, localPath: destination, remotePath: source, idempotencyKey: `ftp-download-folder:${id}:${source}:${destination}`, provenance: 'ftp:download-folder', descriptor: { kind: 'ftp-download-folder', gameId: id, source, destination } }, async ({ client, createWorkerClient, progress, throwIfCancelled }) => {
      return captureBackup({ client, createWorkerClient, progress, throwIfCancelled, id, source, backupRoot: path.dirname(destination) });
    });
    return { success: true, jobId };
  } });
  register({ name: 'ftp:upload', classification: 'mutating', validate: asObject, handler: input => {
    const source = resolveAllowedPath(String(input.localPath || ''), allowedRoots(), { fallbackRoot: paths.root });
    const destination = remotePath(input.remotePath);
    const stat = fs.statSync(source);
    const { jobId } = queueTransfer('upload', { label: `Upload ${path.basename(source)}`, localPath: source, remotePath: destination, idempotencyKey: `ftp-upload:${source}:${destination}`, provenance: 'ftp:upload', descriptor: { kind: 'ftp-upload-path', source, destination } }, async ({ client, createWorkerClient, progress, throwIfCancelled }) => {
      const onProgress = info => { throwIfCancelled(); progress(info); };
      if (stat.isDirectory()) await client.uploadDirectory(source, destination, onProgress, uploadHooks(createWorkerClient));
      else await client.uploadFile(source, destination, onProgress);
      return { success: true, remotePath: destination };
    });
    return { success: true, jobId };
  } });

  const isFirmwareFolder = name => /^\d+(?:\.(?:\d+|xx)){1,2}$/i.test(String(name || '').trim());
  const isWithin = (candidate, root) => {
    const relative = path.relative(root, candidate);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
  };
  const scanBackporkFolder = async (rawFolder, rawName) => {
    const folder = resolveAllowedPath(String(rawFolder || ''), allowedRoots(), { fallbackRoot: paths.root });
    const name = String(rawName || path.basename(folder)).trim();
    if (!fs.statSync(folder).isDirectory()) throw new Error(L('The Backpork location is not a folder.', 'De Backpork-locatie is geen map.'));
    const found = [];
    const skipped = [];
    db.beginBulkUpdate();
    try {
      for (const entry of await fs.promises.readdir(folder, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const match = entry.name.match(/(CUSA|PPSA)\d{5}/i);
        if (!match) continue;
        const id = match[0].toUpperCase();
        const gameFolder = path.join(folder, entry.name);
        try {
          db.upsertGameMinimal(id);
          db.setGameFirmwareLabel(id, name);
          db.upsertBackup({ game_id: id, backup_path: gameFolder, size: await directorySize(gameFolder), backup_type: 'folder', source: 'backpork' });
          found.push(id);
        } catch (error) { skipped.push(id); logger.warn(`[Backporks] ${entry.name} overslaan: ${error.message}`); }
      }
      // A folder that failed this scan still exists: keep its label instead of pruning it.
      const keep = new Set([...found, ...skipped]);
      db.pruneGameFirmwareForFolder(name, keep);
      for (const backup of db.listBackups()) {
        if (backup.source === 'backpork' && isWithin(backup.backup_path, folder) && !fs.existsSync(backup.backup_path)) db.deleteBackup(backup.id);
      }
      db.syncBackedUpFlags();
      db.pruneOrphanScanGames();
    } finally { db.endBulkUpdate(); }
    functional.metadata.queue(found);
    return found;
  };
  const findBackporkGameFolder = (folder, id) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.toUpperCase().includes(id)) return path.join(folder, entry.name);
    }
    return null;
  };
  const queuePork = ({ id, folderName, folderPath }) => {
    const sourceRoot = resolveAllowedPath(String(folderPath || ''), allowedRoots(), { fallbackRoot: paths.root });
    const source = findBackporkGameFolder(sourceRoot, id);
    if (!source) throw new Error(L(`No Backpork folder for ${id} found in ${sourceRoot}.`, `Geen Backpork-map voor ${id} gevonden in ${sourceRoot}.`));
    const destination = remotePath(db.getConsoleLocation(id) || `/mnt/sandbox/pfsmnt/${id}-app0`);
    return queueTransfer('pork', { label: `Pork ${id} (${folderName})`, gameId: id, localPath: source, remotePath: destination, idempotencyKey: `ftp-pork:${id}:${source}:${destination}`, provenance: 'backporks:pork', descriptor: { kind: 'ftp-upload-path', source, destination, gameId: id, porkFolderName: folderName } }, async ({ client, createWorkerClient, progress, throwIfCancelled }) => {
      await client.uploadDirectory(source, destination, info => { throwIfCancelled(); progress(info); }, uploadHooks(createWorkerClient));
      db.setGamePorked(id, folderName);
      saveConsoleLocation(id, destination);
      return { success: true, remotePath: destination };
    });
  };

  register({ name: 'backporks:list', classification: 'read-only', handler: () => db.listBackporkFolders() });
  register({ name: 'backporks:add', classification: 'mutating', validate: asObject, handler: async input => {
    const folder = resolveAllowedPath(String(input.path || ''), allowedRoots(), { fallbackRoot: paths.root });
    const name = String(input.name || path.basename(folder)).trim();
    if (!name) throw new Error(L('Give the firmware folder a name.', 'Geef de firmwaremap een naam.'));
    db.addBackporkFolder(name, folder);
    const found = await scanBackporkFolder(folder, name);
    return { success: true, count: found.length };
  } });
  register({ name: 'backporks:add-root', classification: 'mutating', validate: asObject, handler: async input => {
    const root = resolveAllowedPath(String(input.rootPath || '/game-backups'), allowedRoots(), { fallbackRoot: paths.root });
    const folders = (await fs.promises.readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && isFirmwareFolder(entry.name));
    if (!folders.length) throw new Error(L('No firmware folders found; expected for example 4.xx, 7.xx or 11.50.0.', 'Geen firmwaremappen gevonden; verwacht bijvoorbeeld 4.xx, 7.xx of 11.50.0.'));
    let count = 0;
    for (const entry of folders) {
      const folder = path.join(root, entry.name);
      db.addBackporkFolder(entry.name, folder);
      count += (await scanBackporkFolder(folder, entry.name)).length;
    }
    broadcast('backporks:scan:complete', { folders: folders.length, count });
    return { success: true, folders: folders.length, count };
  } });
  register({ name: 'backporks:create-folder', classification: 'mutating', validate: asObject, handler: input => {
    const name = String(input.name || '').trim();
    if (!/^\d+\.\d+\.\d+$/.test(name)) throw new Error(L('Firmware version must use the format x.x.x.', 'Firmwareversie moet het formaat x.x.x volgen.'));
    const parent = resolveAllowedPath(String(input.parentPath || '/game-backups'), allowedRoots(), { fallbackRoot: paths.root });
    const folder = resolveAllowedPath(path.join(parent, name), allowedRoots(), { fallbackRoot: paths.root });
    fs.mkdirSync(folder, { recursive: true });
    db.addBackporkFolder(name, folder);
    return { success: true, path: folder };
  } });
  register({ name: 'backporks:remove', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => {
    const id = Number(input.id);
    const folder = db.listBackporkFolders().find(item => item.id === id);
    db.removeBackporkFolder(id);
    if (folder) {
      for (const backup of db.listBackups()) if (backup.source === 'backpork' && isWithin(backup.backup_path, folder.path)) db.deleteBackup(backup.id);
      db.syncBackedUpFlags();
      db.pruneOrphanScanGames();
    }
    return { success: true };
  } });
  register({ name: 'backporks:scan', classification: 'mutating', validate: asObject, handler: async input => {
    const folder = db.listBackporkFolders().find(item => item.id === Number(input.id));
    if (!folder) throw new Error(L('Backpork folder not found.', 'Backpork-map niet gevonden.'));
    const found = await scanBackporkFolder(folder.path, folder.name);
    return { success: true, count: found.length };
  } });
  register({ name: 'backporks:scan-all', classification: 'mutating', handler: async () => {
    const folders = db.listBackporkFolders();
    const allFound = [];
    for (const folder of folders) if (fs.existsSync(folder.path)) allFound.push(...await scanBackporkFolder(folder.path, folder.name));
    const result = { success: true, folders: folders.length, count: allFound.length, uniqueGames: new Set(allFound).size };
    broadcast('backporks:scan:complete', result);
    return result;
  } });
  register({ name: 'backporks:games', classification: 'read-only', validate: asObject, handler: input => db.listGamesForFolder(String(input.folder || '')) });
  register({ name: 'backporks:entries', classification: 'read-only', validate: asObject, handler: input => db.getGameBackporkEntries(gameId(input.game_id)) });
  register({ name: 'backporks:pork', classification: 'mutating', validate: asObject, handler: input => {
    const queued = queuePork({ id: gameId(input.game_id), folderName: String(input.folder_name || ''), folderPath: input.folder_path });
    return { success: true, jobId: queued.jobId };
  } });
  register({ name: 'ftp:install-pfs', classification: 'mutating', validate: asObject, handler: async input => {
    const id = gameId(input.game_id);
    const source = resolveAllowedPath(String(input.localPath || ''), allowedRoots(), { fallbackRoot: paths.root });
    const stat = fs.statSync(source);
    const requiredBytes = stat.isDirectory() ? await directorySize(source) : stat.size;
    let destination;
    if (input.destinationVolumeId != null && input.destinationVolumeId !== '') {
      const { createStorageInventoryService } = require('../services/storage-inventory-service');
      const { createInstallDestinationService } = require('../services/install-destination-service');
      destination = createInstallDestinationService({ inventory: createStorageInventoryService({ db }),consoleProfileId:consoleProfiles.activeId() })
        .resolveForExecution({ volumeId: input.destinationVolumeId, requiredBytes, titleId: id }).suggestedRemotePath;
    } else if (input.expertRawPath === true) {
      destination = remotePath(input.remotePath);
    } else {
      throw new Error('Select a semantic destination volume. Raw paths require Expert mode.');
    }
    const queued = queueTransfer('upload', { label: `Install ${path.basename(source)}`, gameId: id, localPath: source, remotePath: destination, idempotencyKey: `ftp-install:${id}:${source}:${destination}`, provenance: 'ftp:install-pfs', descriptor: { kind: 'ftp-upload-path', source, destination, gameId: id, storeFtpPath: true } }, async ({ client, createWorkerClient, progress, throwIfCancelled }) => {
      const onProgress = info => { throwIfCancelled(); progress(info); };
      if (stat.isDirectory()) await client.uploadDirectory(source, destination, onProgress, uploadHooks(createWorkerClient));
      else await client.uploadFile(source, destination, onProgress);
      return { success: true, remotePath: destination };
    });
    if (input.pork) queued.promise.then(() => {
      const pork = asObject(input.pork);
      const next = queuePork({ id, folderName: String(pork.folder_name || ''), folderPath: pork.folder_path });
      next.promise.catch(() => {});
    }).catch(() => {});
    return { success: true, jobId: queued.jobId, remotePath: destination, destinationVolumeId: input.destinationVolumeId || null };
  } });
  register({ name: 'app:is-admin', classification: 'read-only', handler: () => false });

  const communityHashFile = path.join(paths.config || paths.root, 'community-hashes.json');
  const communityHashes = () => {
    const bundled = path.join(appRoot, 'data', 'game_hashes.json');
    const source = fs.existsSync(communityHashFile) ? communityHashFile : bundled;
    try {
      const parsed = JSON.parse(fs.readFileSync(source, 'utf8'));
      const hashes = Array.isArray(parsed.hashes) ? parsed.hashes.filter(item => /^[a-f0-9]{64}$/i.test(String(item.file_hash || ''))) : [];
      return { meta: { version: parsed.version || 1, updated: parsed.updated || null, source: source === communityHashFile ? 'imported' : 'bundled' }, hashes };
    } catch (error) {
      logger.warn(`[Hashes] Communitylijst kon niet worden geladen: ${error.message}`);
      return { meta: { version: 1, updated: null, source: 'none' }, hashes: [] };
    }
  };
  // Asynchronous: a game folder on the array can hold tens of thousands of files, and listing them
  // with blocking calls stopped the server before the first byte was hashed.
  const collectHashFiles = async root => {
    const files = [];
    const pending = [root];
    while (pending.length) {
      const current = pending.pop();
      for (const entry of await fs.promises.readdir(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) pending.push(full);
        else if (entry.isFile()) files.push(full);
        if (files.length > 100000) throw new Error(L('The folder contains too many files to hash safely in one go.', 'Map bevat te veel bestanden om veilig in één keer te hashen.'));
      }
    }
    return files;
  };
  const computeHashes = async (rawPath, id, event = 'hash:progress') => {
    const source = resolveAllowedPath(String(rawPath || ''), allowedRoots(), { fallbackRoot: paths.root });
    const stat = fs.statSync(source);
    const files = stat.isDirectory() ? await collectHashFiles(source) : [source];
    const sizes = [];
    for (const file of files) sizes.push((await fs.promises.stat(file)).size);
    const totalBytes = sizes.reduce((sum, size) => sum + size, 0);
    const progressByFile = new Array(files.length).fill(0);
    const hashes = new Array(files.length);
    let globalBytes = 0;
    let next = 0;
    const concurrency = Math.max(1, Math.min(Number(settings.get('hash.concurrency', 4)) || 4, files.length || 1, 8));
    const worker = async () => {
      while (next < files.length) {
        const index = next++;
        hashes[index] = await hashFile(files[index], ({ bytesRead }) => {
          globalBytes += bytesRead - progressByFile[index];
          progressByFile[index] = bytesRead;
          broadcast(event, { gameId: id, file: files[index], filesTotal: files.length, percent: Math.min(99, Math.round((globalBytes / (totalBytes || 1)) * 100)) });
        });
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    broadcast(event, { gameId: id, filesTotal: files.length, percent: 100 });
    return files.map((file, index) => ({ backup_path: file, file_hash: hashes[index], file_size: sizes[index] }));
  };

  register({ name: 'hash:status', classification: 'read-only', validate: asObject, handler: input => {
    const id = gameId(input.game_id);
    const localHashes = db.getGameHashes(id);
    const community = communityHashes().hashes;
    const byHash = new Map(community.map(item => [String(item.file_hash).toLowerCase(), item]));
    const forGame = community.filter(item => String(item.game_id || '').toUpperCase() === id);
    const communityMatches = localHashes.filter(item => byHash.has(String(item.file_hash).toLowerCase())).map(item => ({ ...item, communityEntry: byHash.get(String(item.file_hash).toLowerCase()) }));
    return { localHashes, communityMatches, communityMismatch: forGame.length > 0 && localHashes.length > 0 && communityMatches.length === 0 };
  } });
  register({ name: 'hash:compute', classification: 'mutating', validate: asObject, handler: input => computeHashes(input.backup_path, gameId(input.game_id)) .then(hashes => ({ hashes })) });
  register({ name: 'hash:add', classification: 'mutating', validate: asObject, handler: input => {
    const id = gameId(input.game_id);
    const source = resolveAllowedPath(String(input.backup_path || ''), allowedRoots(), { fallbackRoot: paths.root });
    const digest = String(input.file_hash || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error(L('Invalid SHA-256 hash.', 'Ongeldige SHA-256-hash.'));
    const hashType = input.hash_type === 'backpork' ? 'backpork' : 'game';
    const firmwareLabel = hashType === 'backpork' ? db.getBackporkFirmwareLabel(source) : null;
    db.addGameHash({ game_id: id, file_hash: digest, file_size: Number(input.file_size) || fs.statSync(source).size, backup_path: source, hash_type: hashType, firmware_label: firmwareLabel, verified: input.verified === false ? 0 : 1 });
    const communityMatch = communityHashes().hashes.find(item => String(item.file_hash).toLowerCase() === digest) || null;
    return { success: true, communityMatch };
  } });
  register({ name: 'hash:export', classification: 'read-only', handler: () => cacheDownload(JSON.stringify({ version: 1, updated: new Date().toISOString().slice(0, 10), hashes: db.exportAllHashes() }, null, 2), `chimera_hashes_${Date.now()}.json`) });
  register({ name: 'hash:bulk', classification: 'mutating', validate: asObject, handler: async input => {
    const sourceType = ['local', 'backpork'].includes(input.source) ? input.source : 'all';
    const backups = db.listBackups().filter(item => sourceType === 'all' || item.source === sourceType);
    const results = [];
    let totalFilesHashed = 0;
    let totalBytesHashed = 0;
    for (let index = 0; index < backups.length; index++) {
      const backup = backups[index];
      try {
        const hashes = await computeHashes(backup.backup_path, backup.game_id, 'hash:bulk:progress');
        const hashType = backup.source === 'backpork' ? 'backpork' : 'game';
        for (const item of hashes) {
          db.addGameHash({ game_id: backup.game_id, ...item, hash_type: hashType, firmware_label: hashType === 'backpork' ? db.getBackporkFirmwareLabel(item.backup_path) : null, verified: 1 });
          totalBytesHashed += item.file_size;
        }
        totalFilesHashed += hashes.length;
        results.push({ game_id: backup.game_id, ok: true, count: hashes.length });
      } catch (error) {
        results.push({ game_id: backup.game_id, ok: false, error: error.message });
      }
      broadcast('hash:bulk:progress', { phase: 'backup-done', done: index + 1, total: backups.length, percent: Math.round(((index + 1) / (backups.length || 1)) * 100), gameId: backup.game_id, totalFilesHashed, totalBytesHashed });
    }
    return { results, total: backups.length, totalFilesHashed, totalBytesHashed };
  } });
  register({ name: 'hash:import-community', classification: 'mutating', stagedUploadMaxBytes: 10 * 1024 * 1024, validate: asObject, handler: input => {
    const buffer = Buffer.isBuffer(input.data) ? input.data : (input.data?.type === 'Buffer' ? Buffer.from(input.data.data) : null);
    if (!buffer || buffer.length > 10 * 1024 * 1024) throw new Error(L('Select a valid community hash list (up to 10 MB).', 'Selecteer een geldige community-hashlijst (maximaal 10 MB).'));
    const parsed = JSON.parse(buffer.toString('utf8'));
    if (!Array.isArray(parsed.hashes) || parsed.hashes.some(item => !/^[a-f0-9]{64}$/i.test(String(item.file_hash || '')))) throw new Error(L('Invalid format; expected { hashes: [...] } with SHA-256 hashes.', 'Ongeldig formaat; verwacht { hashes: [...] } met SHA-256-hashes.'));
    fs.mkdirSync(path.dirname(communityHashFile), { recursive: true });
    fs.writeFileSync(communityHashFile, JSON.stringify({ version: parsed.version || 1, updated: parsed.updated || new Date().toISOString().slice(0, 10), hashes: parsed.hashes }, null, 2));
    return { count: parsed.hashes.length, version: parsed.version || 1, updated: parsed.updated || null };
  } });
  register({ name: 'hash:community-info', classification: 'read-only', handler: () => {
    const community = communityHashes();
    return { ...community.meta, count: community.hashes.length, localCount: db.getHashCount() };
  } });
  register({ name: 'hash:game-summary', classification: 'read-only', handler: () => {
    const community = communityHashes().hashes;
    const known = new Map(community.map(item => [String(item.file_hash).toLowerCase(), item]));
    const knownGames = new Set(community.map(item => String(item.game_id || '').toUpperCase()).filter(Boolean));
    const grouped = new Map();
    for (const item of db.getAllGameHashes()) {
      const key = `${item.game_id}|${item.hash_type || 'game'}|${item.firmware_label || ''}`;
      const row = grouped.get(key) || { game_id: item.game_id, hash_type: item.hash_type || 'game', firmware_label: item.firmware_label || null, hash_count: 0, community_matches: 0, community_mismatch: false };
      row.hash_count += 1;
      if (known.has(String(item.file_hash).toLowerCase())) row.community_matches += 1;
      grouped.set(key, row);
    }
    for (const row of grouped.values()) row.community_mismatch = knownGames.has(row.game_id) && row.hash_count > 0 && row.community_matches === 0;
    return [...grouped.values()];
  } });
  register({ name: 'payload:sources:list', classification: 'read-only', handler: () => db.listPayloadSources() });
  register({ name: 'payload:list-local', classification: 'read-only', handler: () => {
    const root = path.resolve(String(settings.get('payload.localPath', '/payloads') || '/payloads'));
    if (!fs.existsSync(root)) return [];
    const sources = db.listPayloadSources();
    const byName = new Map(sources.flatMap(source => db.getPayloadFiles(source.id)).map(file => [file.asset_name, file]));
    return fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isFile() && /\.(bin|elf|js)$/i.test(entry.name)).map(entry => {
      const localPath = path.join(root, entry.name);
      const file = byName.get(entry.name);
      return { name: entry.name, local_path: localPath, size: fs.statSync(localPath).size, local_hash: file?.local_hash || null, remote_hash: file?.remote_hash || null, version: file?.version || null, source_id: file?.source_id || null, db_id: file?.id || null };
    });
  } });
  register({ name: 'cheats:stats', classification: 'read-only', handler: () => db.getCheatStats() });
  register({ name: 'cheats:all', classification: 'read-only', handler: () => db.listAllCheatsGrouped() });
  register({ name: 'cheats:unmatched', classification: 'read-only', handler: () => db.getUnmatchedCheats() });
  register({ name: 'cheats:for-game', classification: 'read-only', validate: asObject, handler: input => db.getCheatFiles(String(input.cusa_id || '')) });
  register({ name: 'cheats:search', classification: 'read-only', validate: asObject, handler: input => db.searchCheats(String(input.query || '')) });
  const pfsExtensions = new Set(['.ffpkg', '.ffpfsc', '.pkg', '.exfat', '.img', '.iso', '.bin']);
  const pfsFolders = () => {
    const stored = settings.get('pfsripper.folders', []) || [];
    return stored.length ? stored : (fs.existsSync('/import') ? ['/import'] : []);
  };
  const parsePfsName = name => {
    const id = String(name).match(/(PPSA|CUSA)(\d{5})(?!\d)/i);
    const explicit = String(name).match(/\bv(\d+\.\d{2,})\b/i);
    const appVersion = String(name).match(/[-_.]A(\d{2})(\d{2})\b/i);
    return { gameId: id ? `${id[1].toUpperCase()}${id[2]}` : '', version: explicit ? explicit[1] : (appVersion ? `${Number(appVersion[1])}.${appVersion[2]}` : '') };
  };
  const scanPfsFolder = (dir, output, depth = 0) => {
    if (depth > 8 || output.length >= 10000) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) scanPfsFolder(full, output, depth + 1);
      else if (entry.isFile() && pfsExtensions.has(path.extname(entry.name).toLowerCase())) {
        const stat = fs.statSync(full);
        output.push({ file: entry.name, path: full, folder: dir, ext: path.extname(entry.name).slice(1).toLowerCase(), size: stat.size, mtime: stat.mtimeMs, ...parsePfsName(entry.name) });
      }
    }
  };
  register({ name: 'pfsripper:folders:list', classification: 'read-only', handler: pfsFolders });
  register({ name: 'pfsripper:folders:add', classification: 'mutating', validate: asObject, handler: input => {
    const folder = resolveAllowedPath(String(input.folder || '/import'), allowedRoots(), { fallbackRoot: paths.root });
    if (!fs.statSync(folder).isDirectory()) throw new Error(L('PFS library path is not a folder.', 'PFS-bibliotheekpad is geen map.'));
    const folders = [...new Set([...pfsFolders(), folder])];
    settings.set('pfsripper.folders', folders);
    return folders;
  } });
  register({ name: 'pfsripper:folders:remove', classification: 'mutating', validate: asObject, handler: input => {
    const folders = pfsFolders().filter(folder => folder !== String(input.folder || ''));
    settings.set('pfsripper.folders', folders);
    return folders;
  } });
  register({ name: 'pfsripper:scan', classification: 'read-only', handler: () => {
    const output = [];
    for (const raw of pfsFolders()) {
      try {
        const folder = resolveAllowedPath(String(raw), allowedRoots(), { fallbackRoot: paths.root });
        if (fs.statSync(folder).isDirectory()) scanPfsFolder(folder, output);
      } catch (error) { logger.warn('[PFS Ripper] Map overslaan', { folder: raw, error: error.message }); }
    }
    return output.sort((a, b) => (a.gameId || a.file).localeCompare(b.gameId || b.file));
  } });
  register({ name: 'pfsripper:export-copy', classification: 'mutating', validate: asObject, handler: async input => {
    const source = resolveAllowedPath(String(input.path || ''), allowedRoots(), { fallbackRoot: paths.root });
    if (!fs.statSync(source).isFile()) throw new Error(L('PFS source is not a file.', 'PFS-bron is geen bestand.'));
    const exportRoot = resolveAllowedPath('/export', allowedRoots(), { fallbackRoot: paths.root });
    const destination = path.join(exportRoot, path.basename(source));
    try { await copyOutputFile(source, destination); }
    catch (error) {
      if (error.code === 'OUTPUT_ATOMIC_UNSUPPORTED')
        throw Object.assign(new Error(L('The export volume must support safe publication with hard links.', 'Het exportvolume moet veilig publiceren met harde links ondersteunen.')), { statusCode: 409, code: error.code });
      if (error.code !== 'EEXIST') throw error;
      throw Object.assign(new Error(L('An image with this name already exists in the export folder.', 'In de exportmap staat al een image met deze naam.')), { statusCode: 409 });
    }
    return { ok: true, dest: destination };
  } });
  register({ name: 'pfsripper:export-ftp', classification: 'mutating', validate: asObject, handler: async input => {
    if (!ftp.isConnected() && !ftp.hasCredentials()) throw new Error(L('Connect to the PS5 via FTP first.', 'Maak eerst verbinding met de PS5 via FTP.'));
    const source = resolveAllowedPath(String(input.path || ''), allowedRoots(), { fallbackRoot: paths.root });
    if (!fs.statSync(source).isFile()) throw new Error(L('PFS source is not a file.', 'PFS-bron is geen bestand.'));
    const remoteDir = String(input.remoteDir || '/data').replace(/\/+$/, '');
    const remotePath = `${remoteDir}/${path.basename(source)}`;
    await ftp.uploadFile(source, remotePath, progress => broadcast('transfer:job-update', { label: path.basename(source), direction: 'upload', ...progress }));
    return { ok: true, remotePath };
  } });
  register({ name: 'pfsripper:reveal', classification: 'read-only', validate: asObject, handler: input => ({ ok: true, path: resolveAllowedPath(String(input.path || ''), allowedRoots(), { fallbackRoot: paths.root }) }) });
  const psnotifyHistory = () => settings.get('psnotify.history', []) || [];
  const sendNotification = async ({ message, subMessage = '' }) => {
    const host = String(settings.get('ftp.host', '') || '').trim();
    if (!host) throw new Error(L('Configure your PS5\'s IP address first.', 'Configureer eerst het IP-adres van je PS5.'));
    const text = String(message || '').trim();
    const detail = String(subMessage || '').trim();
    if (!text || text.length > 512 || detail.length > 512) throw new Error(L('Notifications must be 1–512 characters long.', 'Notificaties moeten 1–512 tekens lang zijn.'));
    const port = Number(settings.get('psnotify.port', 6969));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(L('Invalid PSNotify port.', 'Ongeldige PSNotify-poort.'));
    let ok = false;
    try { await sendPs5Notification(host, text, { subMessage: detail, port, timeout: 5000 }); ok = true; }
    finally {
      const history = [...psnotifyHistory(), { ts: new Date().toISOString(), message: text, subMessage: detail, ok }].slice(-100);
      settings.set('psnotify.history', history);
    }
    return { ok: true };
  };
  register({ name: 'psnotify:history', classification: 'read-only', handler: psnotifyHistory });
  register({ name: 'psnotify:send', classification: 'sensitive', validate: asObject, handler: sendNotification });
  register({ name: 'psnotify:test', classification: 'sensitive', handler: () => sendNotification({ message: 'Chimera Test', subMessage: 'PSNotify werkt.' }) });
  register({ name: 'psnotify:pushPayload', classification: 'mutating', handler: async () => {
    if (!ftp.isConnected() && !ftp.hasCredentials()) throw new Error(L('Connect to the PS5 via FTP first.', 'Maak eerst verbinding met de PS5 via FTP.'));
    const localPath = path.join(appRoot, 'build', 'garlic', 'customPSNotify.js');
    if (!fs.existsSync(localPath)) throw new Error(L('customPSNotify.js is missing from the build.', 'customPSNotify.js ontbreekt in de build.'));
    const remotePath = `${String(settings.get('payload.remotePath', '/data/payloads/') || '/data/payloads/').replace(/\/+$/, '')}/customPSNotify.js`;
    await ftp.uploadFile(localPath, remotePath, progress => broadcast('transfer:job-update', { label: 'customPSNotify.js', direction: 'upload', ...progress }));
    return { ok: true, remotePath };
  } });

  register({ name: 'xavatar:companion', classification: 'read-only', handler: async () => {
    const status = await operations.packageStatus().catch(error => ({ error: error.message, services: [] }));
    const dpi = status.services?.find(service => service.id === 'etahen-dpi');
    return {
      ...XAVATAR_COMPANION,
      installerReady: dpi?.reachable === true,
      installerError: dpi?.reachable ? null : 'etaHEN Direct Package Installer is offline or the console profile is not configured.',
    };
  } });
  register({ name: 'xavatar:install-companion', classification: 'destructive', confirmation: 'INSTALL XAVATAR', validate: asObject, handler: async () => {
    const result = await operations.installPackageUrl({ url: XAVATAR_COMPANION.downloadUrl });
    return { ...result, companion: XAVATAR_COMPANION };
  } });

  register({ name: 'ea:embed-url', classification: 'read-only', handler: async () => {
    const result = await elfArsenal.probe();
    return result.connected ? { ...result, directUrl: result.url, url: '/ps5-proxy/elf-arsenal/' } : result;
  } });
  register({ name: 'ea:version', classification: 'read-only', handler: () => elfArsenal.probe() });
  register({ name: 'ea:list', classification: 'read-only', validate: asObject, handler: input => elfArsenal.request(`/api/fs/list?path=${q(String(input.path || '/'))}`).then(elfArsenal.normalizeEntries) });
  register({ name: 'ea:stat', classification: 'read-only', validate: asObject, handler: input => elfArsenal.request(`/api/fs/stat?path=${q(String(input.path || '/'))}`) });
  register({ name: 'ea:usb', classification: 'read-only', handler: () => elfArsenal.request('/api/fs/usb') });
  register({ name: 'ea:job-status', classification: 'read-only', handler: () => elfArsenal.request('/api/fs/job/status').catch(() => ({ busy: false })) });
  register({ name: 'ea:mkdir', classification: 'mutating', validate: asObject, handler: input => elfArsenal.request(`/api/fs/mkdir?path=${q(String(input.path || ''))}`) });
  register({ name: 'ea:rename', classification: 'mutating', validate: asObject, handler: input => elfArsenal.request(`/api/fs/rename?src=${q(String(input.src || ''))}&dst=${q(String(input.dst || ''))}`) });
  register({ name: 'ea:copy', classification: 'mutating', validate: asObject, handler: input => elfArsenal.request(`/api/fs/copy?src=${q(String(input.src || ''))}&dst=${q(String(input.dst || ''))}`) });
  register({ name: 'ea:move', classification: 'mutating', validate: asObject, handler: input => elfArsenal.request(`/api/fs/move?src=${q(String(input.src || ''))}&dst=${q(String(input.dst || ''))}`) });
  register({ name: 'ea:job-cancel', classification: 'mutating', handler: () => elfArsenal.request('/api/fs/job/cancel').then(() => ({ ok: true })) });
  register({ name: 'ea:delete', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => elfArsenal.request(`/api/fs/delete?path=${q(String(input.path || ''))}${input.recursive === false ? '' : '&recursive=1'}`) });
  register({ name: 'ea:launch', classification: 'sensitive', validate: asObject, handler: input => {
    const params = new URLSearchParams({ pipe: '1', daemon: input.daemon ? '1' : '0', path: String(input.path || '') });
    if (input.args) params.set('args', Array.isArray(input.args) ? input.args.join(' ') : String(input.args));
    return elfArsenal.request(`/hbldr?${params}`, { timeoutMs: 30000, expectJson: false }).then(() => ({ ok: true }));
  } });
  const validEaPath = value => {
    const remote = String(value || '');
    if (!remote.startsWith('/') || remote.includes('..') || /[\0\r\n]/.test(remote)) throw new Error(L('Invalid ELF Arsenal path.', 'Ongeldig ELF Arsenal-pad.'));
    return remote;
  };
  register({ name: 'ea:download', classification: 'mutating', validate: asObject, handler: async input => {
    const remote = validEaPath(input.path);
    const response = await elfArsenal.request(`/api/fs/download?path=${q(remote)}`, { timeoutMs: 5 * 60 * 1000, expectJson: false });
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > 64 * 1024 * 1024) throw new Error(L('ELF Arsenal download is larger than 64 MB.', 'ELF Arsenal-download is groter dan 64 MB.'));
    return cacheDownload(buffer, String(input.filename || path.basename(remote) || 'elf-arsenal-download.bin'));
  } });
  register({ name: 'ea:upload', classification: 'sensitive', stagedUploadMaxBytes: 48 * 1024 * 1024, validate: asObject, handler: async input => {
    const remote = validEaPath(input.remotePath);
    const buffer = Buffer.isBuffer(input.data) ? input.data : (input.data?.type === 'Buffer' ? Buffer.from(input.data.data) : null);
    if (!buffer || !buffer.length || buffer.length > 48 * 1024 * 1024) throw new Error(L('Select a file of up to 48 MB.', 'Selecteer een bestand van maximaal 48 MB.'));
    await elfArsenal.request(`/api/fs/upload?path=${q(remote)}`, { method: 'POST', body: buffer, timeoutMs: 5 * 60 * 1000, expectJson: false });
    return { ok: true, remotePath: remote, bytes: buffer.length };
  } });

  // Chimera Hub: a safe control plane for official PS4/PS5 ecosystem tools.
  nativeHomebrewModules = registerNativeHomebrewCommands(register, { ecosystem, ftp, settings, paths, consoleProfiles, db, runConsoleTransport, queueTransfer, checkConsoleSpace: transferSpace.checkConsole, logger, appRoot,
    // The ROM library is the owner's own folder; it must sit inside the allowed roots.
    romSourceRoot: () => { try { return resolveAllowedPath(String(settings.get('roms.sourceRoot', '/media/Games/roms')), allowedRoots(), { fallbackRoot: paths.root }); } catch (_) { return ''; } },
    romSourceSet: value => {
      const resolved = resolveAllowedPath(String(value || ''), allowedRoots(), { fallbackRoot: paths.root });
      if (!fs.statSync(resolved).isDirectory()) throw new Error(L('Choose a folder.', 'Kies een map.'));
      settings.set('roms.sourceRoot', resolved);
      return { success: true, root: resolved };
    },
    discoverRunning: async () => { const found = await remotePlay.discover(); return { known: found?.state === 'ready', titleId: String(found?.console?.runningAppTitleId || '') }; } });
  register({ name: 'ecosystem:overview', classification: 'read-only', handler: () => ecosystem.overview() });
  register({ name: 'ecosystem:services', classification: 'read-only', handler: () => ecosystem.serviceStatus() });
  register({ name: 'ecosystem:components:list', classification: 'read-only', handler: () => ecosystem.listComponents() });
  register({ name: 'ecosystem:components:refresh', classification: 'mutating', validate: input => input == null ? {} : asObject(input), handler: input => ecosystem.refreshComponents(input) });
  register({ name: 'ecosystem:inventory', classification: 'read-only', handler: () => intelligence.componentInventory() });
  register({ name: 'platform:bindings:list', classification: 'read-only', handler: () => upstreamBindings.list() });
  register({ name: 'platform:bindings:refresh', classification: 'mutating', handler: () => upstreamBindings.refresh() });
  register({ name: 'platform:bindings:review', classification: 'sensitive', validate: asObject, handler: input => upstreamBindings.review(input) });
  register({ name: 'platform:autoloader:list', classification: 'read-only', handler: () => unifiedAutoloader.list() });
  register({ name: 'platform:autoloader:save', classification: 'sensitive', validate: asObject, handler: input => unifiedAutoloader.save(input) });
  register({ name: 'platform:autoloader:remove', classification: 'sensitive', validate: asObject, handler: input => unifiedAutoloader.remove(input) });
  register({ name: 'platform:autoloader:preview', classification: 'read-only', validate: asObject, handler: input => unifiedAutoloader.preview(input) });
  register({ name: 'platform:autoloader:recovery', classification: 'read-only', validate: asObject, handler: input => unifiedAutoloader.recovery(input) });
  register({ name: 'platform:websrv:discover', classification: 'read-only', handler: () => websrvDiscovery.discover() });
  register({ name: 'platform:remote-play:intelligence', classification: 'read-only', handler: () => remotePlayIntelligence.snapshot() });
  register({ name: 'platform:shadps4:roots', classification: 'read-only', handler: () => shadps4Library.roots() });
  register({ name: 'platform:shadps4:select', classification: 'sensitive', validate: asObject, handler: input => shadps4Library.select(input) });
  register({ name: 'platform:shadps4:scan', classification: 'read-only', handler: () => shadps4Library.scan() });
  register({ name: 'platform:shadps4:cached', classification: 'read-only', handler: () => shadps4Library.cached() });
  register({ name: 'platform:shadps4:launch-roots', classification: 'read-only', handler: () => shadps4Launch.roots() });
  register({ name: 'platform:shadps4:launch-configure', classification: 'sensitive', validate: asObject, handler: input => shadps4Launch.configure(input) });
  register({ name: 'platform:shadps4:launch-probe', classification: 'read-only', handler: () => shadps4Launch.probe() });
  register({ name: 'platform:shadps4:launch-plan', classification: 'sensitive', validate: asObject, handler: input => shadps4Launch.plan(input) });
  register({ name: 'platform:shadps4:launch', classification: 'sensitive', validate: asObject, handler: input => shadps4Launch.launch(input) });
  register({ name: 'platform:artifacts:roots', classification: 'read-only', handler: () => platformArtifacts.roots() });
  register({ name: 'platform:artifacts:list', classification: 'read-only', handler: () => platformArtifacts.list() });
  register({ name: 'platform:artifacts:inspect', classification: 'mutating', validate: asObject, handler: input => platformArtifacts.inspect(input) });
  register({ name: 'platform:artifacts:review', classification: 'sensitive', validate: asObject, handler: input => platformArtifacts.review(input) });
  register({ name: 'platform:artifacts:stage-autoloader', classification: 'sensitive', validate: asObject, handler: input => platformArtifacts.stageAutoloader(input) });
  register({ name: 'platform:operations:types', classification: 'read-only', handler: () => platformOperations.types() });
  register({ name: 'platform:operations:start', classification: 'mutating', validate: asObject, handler: input => platformOperations.start(input) });
  register({ name: 'platform:operations:list', classification: 'read-only', handler: () => platformOperations.list() });
  register({ name: 'platform:operations:get', classification: 'read-only', validate: asObject, handler: input => platformOperations.get(input) });
  register({ name: 'platform:contracts', classification: 'read-only', handler: () => platformControl.contracts() });
  register({ name: 'platform:notifications', classification: 'read-only', handler: () => platformControl.notifications() });
  register({ name: 'platform:search', classification: 'read-only', validate: asObject, handler: input => platformControl.search(input) });
  register({ name: 'ecosystem:console-payloads', classification: 'read-only', handler: () => intelligence.consolePayloadSnapshot() });
  register({ name: 'ecosystem:payload-runtime:watchdog', classification: 'read-only', handler: () => payloadRuntime.watchdog() });
  register({ name: 'ecosystem:payload-runtime:updates', classification: 'read-only', handler: () => payloadRuntime.updatePlan() });
  register({ name: 'ecosystem:payload-runtime:refresh', classification: 'mutating', handler: () => payloadRuntime.refreshRepositories() });
  register({ name: 'ecosystem:payload-runtime:install', classification: 'sensitive', validate: asObject, handler: input => {
    const context = consoleProfiles.context();
    return runConsoleTransport(() => { consoleProfiles.assertContext(context); return payloadRuntime.installUpdate(input); });
  } });
  register({ name: 'ecosystem:payload-runtime:recovery-capture', classification: 'read-only', validate: asObject, handler: input => runConsoleTransport(() => payloadRuntime.captureRecovery(input)) });
  register({ name: 'ecosystem:payload-runtime:recovery-plan', classification: 'read-only', validate: asObject, handler: input => runConsoleTransport(() => payloadRuntime.planRecovery(input)) });
  register({ name: 'ecosystem:payload-runtime:recovery-restore', classification: 'destructive', confirmation: 'RESTORE PAYLOAD BACKUP', validate: asObject, handler: input => runConsoleTransport(() => payloadRuntime.restoreRecovery(input)) });
  const beaconArtifact = async () => {
    const localPath = path.join(appRoot, 'build', 'payloads', 'chimera-beacon.elf');
    const built = fs.existsSync(localPath) && fs.statSync(localPath).isFile() && fs.statSync(localPath).size > 0;
    const originValue = String(process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '').replace(/\/$/, '');
    const publicUrl = built && /^https:\/\/[^/]+$/i.test(originValue) ? `${originValue}/payloads/chimera-beacon.elf` : '';
    const sha256 = built ? await hashFile(localPath) : null;
    const identity = built ? readBuildIdentity(localPath, sha256) : null;
    return {
      built, version: identity?.version || 'unknown', sourceVersion: '0.2.1', identityVerified: Boolean(identity), filename: 'chimera-beacon.elf', bytes: built ? fs.statSync(localPath).size : 0,
      sha256, publicUrl: identity ? publicUrl : '',
      source: 'payloads/chimera-beacon', port: 9234, protocol: 'CHIMERA_DISCOVER/2 + legacy detection /1',
      capabilities: identity ? ['identity', 'temperature', 'uptime', 'memory', 'volumes', 'errors', ...(identity.version === '0.2.1' ? ['boot'] : [])] : [],
      guardrails: { readOnly: true, fixedPathStatOnly: true, filesystemWrites: false, persistence: false, commandExecution: false, serialNumber: false, automaticDeploy: false, automaticLaunch: false },
    };
  };
  register({ name: 'chimera-beacon:status', classification: 'read-only', handler: () => beaconClient.probe() });
  register({ name: 'chimera-beacon:artifact', classification: 'read-only', handler: () => beaconArtifact() });
  register({
    name: 'chimera-sentinel:pair', classification: 'sensitive', validate: asObject,
    handler: input => {
      if (input.confirmation !== 'PAIR SENTINEL') throw new Error('Typ exact: PAIR SENTINEL');
      return beaconClient.pair({ rotate: input.rotate === true });
    },
  });
  register({ name: 'ecosystem:payload-manager:repository', classification: 'read-only', permission: 'public', handler: async () => {
    const repository = intelligence.payloadManagerRepository();
    const artifact = await beaconArtifact();
    if (artifact.built && artifact.publicUrl && artifact.sha256) repository.payloads.unshift({
      name: 'Chimera Beacon', filename: artifact.filename, url: artifact.publicUrl, version: `v${artifact.version}`,
      category: 'Chimera', description: 'Gepairde read-only PS5-telemetrie met HMAC, begrensde vaste velden en legacy Beacon-detectie; geen writes of command execution.', checksum: artifact.sha256,
    });
    return repository;
  } });
  register({ name: 'ecosystem:updates:plan', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => intelligence.updatePlan(input) });
  register({ name: 'ecosystem:updates:refresh', classification: 'mutating', handler: () => intelligence.refreshUpdates() });
  register({ name: 'ecosystem:updates:prepare', classification: 'mutating', validate: asObject, handler: input => intelligence.prepareUpdate(input) });
  register({ name: 'ecosystem:updates:track-version', classification: 'sensitive', validate: asObject, handler: input => intelligence.setComponentVersion(input) });
  register({ name: 'ecosystem:updates:follow-automatic', classification: 'sensitive', validate: asObject, handler: input => intelligence.followAutomatic(input) });
  register({ name: 'session:expert-mode', classification: 'sensitive', permission: 'authenticated', validate: asObject, handler: (input, context) => setSessionExpertMode(input, context) });
  register({ name: 'ecosystem:supply-chain:policy', classification: 'read-only', handler: () => intelligence.supplyChainPolicy() });
  register({ name: 'ecosystem:supply-chain:policy-save', classification: 'sensitive', validate: asObject, handler: input => intelligence.setSupplyChainPolicy(input) });
  register({ name: 'ecosystem:supply-chain:audit', classification: 'mutating', handler: () => intelligence.supplyChainAudit() });
  register({ name: 'ecosystem:health:latest', classification: 'read-only', handler: () => ({ report: intelligence.latestHealth(), options: intelligence.healthOptions(), recovery: ps5Trophies.unlock.recoverySummary() }) });
  register({ name: 'ecosystem:health:run', classification: 'mutating', validate: input => input == null ? {} : asObject(input), handler: input => intelligence.runHealth({ persist: true, notify: Boolean(input.notify) }) });
  register({ name: 'ecosystem:health:history', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => intelligence.healthHistory(input) });
  register({ name: 'ecosystem:health:acknowledge', classification: 'mutating', validate: asObject, handler: input => intelligence.acknowledgeAlert(input) });
  register({ name: 'ecosystem:health:options', classification: 'sensitive', validate: asObject, handler: input => intelligence.setHealthOptions(input) });
  register({ name: 'ecosystem:activity', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => intelligence.activityHistory(input) });
  register({ name: 'ecosystem:websrv:discover', classification: 'read-only', handler: () => intelligence.discoverWebsrv() });
  register({ name: 'ecosystem:websrv:files', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => ecosystem.websrvFsList(input) });
  register({ name: 'ecosystem:websrv:download', classification: 'mutating', validate: asObject, handler: input => ecosystem.websrvFsDownload(input) });
  register({ name: 'ecosystem:websrv:smb', classification: 'read-only', validate: asObject, handler: input => ecosystem.websrvSmbList(input) });
  register({ name: 'ecosystem:websrv:smb-download', classification: 'mutating', validate: asObject, handler: input => ecosystem.websrvSmbDownload(input) });
  register({ name: 'ecosystem:live-session', classification: 'read-only', handler: () => liveSession.query() });
  register({ name: 'remote-play:status', classification: 'read-only', handler: () => remotePlay.status() });
  register({ name: 'remote-play:companion', classification: 'read-only', handler: () => remotePlay.companion() });
  register({ name: 'remote-play:profile-export', classification: 'read-only', handler: () => cacheDownload(remotePlay.exportProfile(), 'chimera-remote-play-profile.json') });
  register({ name: 'remote-play:profile-save', classification: 'sensitive', validate: asObject, handler: input => remotePlay.saveProfile(input) });
  register({ name: 'remote-play:discover', classification: 'read-only', handler: () => remotePlay.discover() });
  register({ name: 'remote-play:wake', classification: 'destructive', confirmation: 'WEK PS5', validate: asObject, handler: input => remotePlay.wake({ targetId: input.targetId ?? null }) });
  register({ name: 'remote-play:start', classification: 'destructive', confirmation: 'START REMOTE PLAY', validate: asObject, handler: input => remotePlay.startSession({ ...input, targetId: input.targetId ?? null }) });
  register({ name: 'remote-play:worker-action', classification: 'sensitive', validate: asObject, handler: input => remotePlay.workerAction(input) });
  register({ name: 'remote-play:worker-remove', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => remotePlay.removeWorker(input.workerId) });
  register({
    name: 'remote-play:worker-package', classification: 'sensitive', validate: asObject,
    handler: async input => {
      const directory = path.join(appRoot, 'remote-play-worker');
      const templates = new Map();
      for (const filename of ['worker.js', 'install.ps1', 'uninstall.ps1', 'Start worker.cmd', 'README.txt']) {
        templates.set(filename, fs.readFileSync(path.join(directory, filename)));
      }
      const pairing = remotePlay.pairWorker(input);
      try {
        const zip = new JSZip();
        for (const [filename, contents] of templates) zip.file(filename, contents);
        zip.file('pairing.json', JSON.stringify(pairing.config, null, 2) + '\n');
        const bundle = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
        return cacheDownload(bundle, `chimera-remote-play-worker-${pairing.worker.id}.zip`);
      } catch (error) {
        try { remotePlay.removeWorker(pairing.worker.id); } catch (_) {}
        throw error;
      }
    },
  });

  register({ name: 'ecosystem:etahen:get', classification: 'read-only', handler: () => ecosystem.getEtaHenConfig() });
  register({ name: 'ecosystem:etahen:preview', classification: 'read-only', validate: asObject, handler: input => ecosystem.previewEtaHen(input) });
  register({ name: 'ecosystem:etahen:apply', classification: 'destructive', confirmation: 'PAS ETAHEN TOE', validate: asObject, handler: async input => { const result = await ecosystem.applyEtaHen(input); intelligence.recordActivity('etahen', 'etaHEN-configuratie toegepast', `${result.changed || 0} instelling(en) gewijzigd.`, { snapshotId: result.snapshotId || null }); return result; } });
  register({ name: 'ecosystem:etahen:history', classification: 'read-only', handler: () => ecosystem.etaHistory() });
  register({ name: 'ecosystem:etahen:restore', classification: 'destructive', confirmation: 'HERSTEL', validate: asObject, handler: input => ecosystem.restoreEtaHen(input) });

  register({ name: 'ecosystem:homebrew:list', classification: 'read-only', handler: () => ecosystem.listHomebrew() });
  register({ name: 'ecosystem:homebrew:scan', classification: 'mutating', handler: () => ecosystem.scanHomebrew() });
  register({ name: 'ecosystem:homebrew:launch', classification: 'destructive', confirmation: 'START HOMEBREW', validate: asObject, handler: async input => { const result = await ecosystem.launchHomebrew(input); intelligence.recordActivity('homebrew', `${result.item?.name || 'Homebrew'} gestart`, 'Startopdracht via websrv verzonden.'); return result; } });
  register({ name: 'ecosystem:pacbrew:catalog', classification: 'read-only', handler: () => ecosystem.pacbrewCatalog({ force: false }) });
  register({ name: 'ecosystem:pacbrew:refresh', classification: 'mutating', handler: () => ecosystem.pacbrewCatalog({ force: true }) });
  register({ name: 'ecosystem:pacbrew:package', classification: 'read-only', validate: asObject, handler: input => ecosystem.pacbrewPackage(input) });
  const prosperoStore = createProsperoStoreCatalogService({ cacheFile: path.join(paths.cache, 'prospero-store-catalog.json') });
  register({ name: 'ecosystem:prospero-store:catalog', classification: 'read-only', handler: () => prosperoStore.catalog() });
  register({ name: 'ecosystem:prospero-store:refresh', classification: 'mutating', handler: () => prosperoStore.refresh() });
  register({ name: 'ecosystem:prospero-store:app', classification: 'read-only', validate: asObject, handler: input => prosperoStore.app(input) });
  register({ name: 'ecosystem:linux-lab', classification: 'read-only', handler: () => ecosystem.linuxLab() });

  register({ name: 'ecosystem:sources:list', classification: 'read-only', handler: () => ecosystem.listRemoteSources() });
  register({ name: 'ecosystem:sources:save', classification: 'sensitive', validate: asObject, handler: input => { const result = ecosystem.saveRemoteSource(input); intelligence.recordActivity('sources', 'Remote bron opgeslagen', String(input.label || input.host || '').slice(0, 160)); return result; } });
  register({ name: 'ecosystem:sources:remove', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => { const result = ecosystem.removeRemoteSource(input); intelligence.recordActivity('sources', 'Remote bron verwijderd', '', { sourceId: String(input.id || '') }); return result; } });
  register({ name: 'ecosystem:sources:test', classification: 'mutating', validate: asObject, handler: input => ecosystem.testRemoteSource(input) });
  register({ name: 'ecosystem:sources:webuis', classification: 'read-only', handler: () => ecosystem.remoteWebUis() });

  register({ name: 'ecosystem:plugins:list', classification: 'read-only', handler: () => ecosystem.listPlugins() });
  register({ name: 'ecosystem:plugins:scan', classification: 'mutating', handler: () => ecosystem.scanPlugins() });
  register({ name: 'ecosystem:plugins:inspect', classification: 'read-only', validate: asObject, handler: input => ecosystem.inspectPlugin(input) });
  register({ name: 'ecosystem:plugins:toggle', classification: 'destructive', confirmation: 'WIJZIG PLUGIN', validate: asObject, handler: async input => { const result = await ecosystem.togglePlugin(input); intelligence.recordActivity('plugins', input.enabled ? 'Plugin ingeschakeld' : 'Plugin uitgeschakeld', '', { pluginId: String(input.id || '') }); return result; } });
  register({ name: 'ecosystem:plugins:install', classification: 'destructive', confirmation: 'INSTALL PLUGIN', stagedUploadMaxBytes: 64 * 1024 * 1024, validate: asObject, handler: async input => {
    const result = await ecosystem.installPlugin(input);
    intelligence.recordActivity('plugins', 'Plugin installed', result.path, { sha256: result.sha256 });
    return result;
  } });

  register({ name: 'ecosystem:cheats:list', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => ecosystem.cheatIndex(input) });
  register({ name: 'ecosystem:cheats:sync', classification: 'mutating', handler: () => ecosystem.syncCheatsV2() });
  register({ name: 'ecosystem:cheats:deploy', classification: 'destructive', confirmation: 'INSTALLEER CHEAT', validate: asObject, handler: async input => { const result = await ecosystem.deployCheat(input); intelligence.recordActivity('cheats', 'Cheat of patch geïnstalleerd', result.deployment?.remotePath || '', { gameId: result.deployment?.gameId || null }); return result; } });

  register({ name: 'ecosystem:saves:remote', classification: 'read-only', handler: () => ecosystem.listRemoteSaves() });
  register({ name: 'ecosystem:saves:list', classification: 'read-only', handler: () => ecosystem.listSaveVault() });
  register({ name: 'ecosystem:saves:snapshot', classification: 'mutating', validate: asObject, handler: async input => { const result = await ecosystem.snapshotSaveTitle(input); intelligence.recordActivity('save-vault', `Savebackup ${result.titleId}`, `${result.bytes} bytes veilig opgeslagen.`, { snapshotId: result.id }); return result; } });
  register({ name: 'ecosystem:saves:snapshot-all', classification: 'sensitive', handler: async () => { const result = await ecosystem.snapshotAllSaves(); intelligence.recordActivity('save-vault', 'Volledige saveronde afgerond', `${result.succeeded}/${result.total} snapshots geslaagd.`, { succeeded: result.succeeded, failed: result.failed }); return result; } });
  register({ name: 'ecosystem:saves:download', classification: 'mutating', validate: asObject, handler: input => ecosystem.downloadSaveSnapshot(input) });
  register({ name: 'ecosystem:saves:delete', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => ecosystem.deleteSaveSnapshot(input) });
  register({ name: 'ecosystem:saves:restore-capabilities', classification: 'read-only', handler: () => ecosystem.saveRestoreCapabilities() });
  register({ name: 'ecosystem:saves:verify', classification: 'read-only', validate: asObject, handler: input => ecosystem.verifySaveSnapshot(input) });
  register({ name: 'ecosystem:saves:restore-plan', classification: 'read-only', validate: asObject, handler: input => ecosystem.planSaveRestore(input) });
  register({
    name: 'ecosystem:saves:restore', classification: 'destructive', confirmation: 'HERSTEL', validate: asObject,
    handler: async input => {
      const result = await ecosystem.executeSaveRestore(input);
      intelligence.recordActivity('save-vault', `${result.titleId} hersteld`, `${result.verifiedEntries} savebestand(en) bytegelijk geverifieerd.`, { preRestoreSnapshotId: result.preRestoreSnapshot?.id || null, postRestoreSnapshotId: result.postRestoreSnapshot?.id || null });
      return result;
    },
  });

  register({ name: 'ecosystem:timeline:status', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => ecosystem.timelineStatus(input) });
  register({ name: 'ecosystem:timeline:configure', classification: 'sensitive', validate: asObject, handler: input => ecosystem.configureTimeline(input) });
  register({ name: 'ecosystem:timeline:export', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => cacheDownload(ecosystem.exportTimeline(input), `chimera-console-timeline-${new Date().toISOString().slice(0, 10)}.json`) });
  register({ name: 'ecosystem:timeline:start', classification: 'mutating', validate: input => input == null ? {} : asObject(input), handler: input => ecosystem.startTimeline(input) });
  register({ name: 'ecosystem:timeline:stop', classification: 'mutating', handler: () => ecosystem.stopTimeline() });
  register({ name: 'ecosystem:timeline:import', classification: 'mutating', handler: () => ecosystem.importConsoleLogs() });
  register({ name: 'ecosystem:itemzflow:status', classification: 'read-only', handler: () => ecosystem.itemzflowStatus() });

  register({ name: 'operations:status', classification: 'read-only', handler: () => operations.status() });
  register({ name: 'operations:runs', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => operations.listRuns(input.limit) });
  register({ name: 'operations:task:configure', classification: 'sensitive', validate: asObject, handler: input => operations.configureTask(input) });
  register({ name: 'operations:task:run', classification: 'mutating', validate: asObject, handler: input => operations.runTask(String(input.taskId || ''), 'manual') });
  register({ name: 'backup-replication:status', classification: 'read-only', handler: () => backupReplication.status() });
  register({ name: 'backup-replication:list', classification: 'read-only', handler: () => backupReplication.list() });
  register({ name: 'backup-replication:run', classification: 'sensitive', validate: input => input == null ? {} : asObject(input), handler: input => backupReplication.replicate(input) });
  register({ name: 'backup-replication:verify', classification: 'read-only', validate: asObject, handler: input => backupReplication.verify(input) });
  register({ name: 'backup-replication:restore-drill', classification: 'mutating', validate: asObject, handler: input => backupReplication.restoreDrill(input) });
  register({ name: 'backup-replication:retention-preview', classification: 'read-only', handler: () => backupReplication.retentionPreview() });
  register({ name: 'backup-replication:retention-configure', classification: 'sensitive', validate: asObject, handler: input => backupReplication.configureRetention(input) });
  register({ name: 'monitoring:snapshot', classification: 'read-only', handler: monitoringSnapshot });
  register({ name: 'monitoring:prometheus', classification: 'read-only', permission: 'public', handler: prometheusMetrics });
  register({ name: 'monitoring:token-status', classification: 'read-only', handler: () => ({ configured: secrets.has('monitoring.token'), endpoint: '/metrics' }) });
  register({ name: 'monitoring:token-rotate', classification: 'sensitive', handler: () => {
    const token = crypto.randomBytes(32).toString('base64url');
    secrets.set('monitoring.token', token);
    logger.audit('monitoring-token-rotated', {});
    return { token, endpoint: '/metrics', notice: 'Dit token wordt slechts één keer getoond.' };
  } });

  register({ name: 'recovery:list', classification: 'read-only', handler: () => operations.listSnapshots() });
  register({ name: 'recovery:create', classification: 'mutating', validate: input => input == null ? {} : asObject(input), handler: input => operations.createSnapshot({ label: input.label, includeRemote: input.includeRemote !== false }) });
  register({ name: 'recovery:verify', classification: 'read-only', validate: asObject, handler: input => operations.verifySnapshot(String(input.id || '')) });
  register({
    name: 'recovery:import', classification: 'mutating', validate: asObject,
    handler: async input => {
      const source = resolveAllowedPath(String(input.path || ''), allowedRoots(), { fallbackRoot: paths.root });
      if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error(L('Recovery archive does not exist or is not a file.', 'Recovery-archief bestaat niet of is geen bestand.'));
      if (path.extname(source).toLowerCase() !== '.zip') throw new Error(L('Recovery import requires a .zip archive.', 'Recovery-import vereist een .zip-archief.'));
      const stat = fs.statSync(source);
      if (stat.size > 256 * 1024 * 1024) throw new Error(L('Recovery archive is larger than 256 MB.', 'Recovery-archief is groter dan 256 MB.'));
      return operations.importSnapshot(fs.readFileSync(source));
    },
  });
  register({ name: 'recovery:export', classification: 'read-only', validate: asObject, handler: async input => cacheDownload(await operations.exportSnapshot(String(input.id || '')), `chimera-recovery-${String(input.id || 'snapshot')}.zip`) });
  register({ name: 'recovery:restore', classification: 'destructive', confirmation: 'HERSTEL', validate: asObject, handler: input => operations.restoreSnapshot({
    id: String(input.id || ''), restoreRemote: input.restoreRemote !== false,
    parts: Array.isArray(input.parts) ? input.parts.filter(part => ['database', 'settings'].includes(part)) : undefined,
    remoteIds: Array.isArray(input.remoteIds) ? input.remoteIds.map(String) : null,
  }) });
  register({ name: 'recovery:restore-preview', classification: 'read-only', validate: asObject, handler: input => operations.previewRestore({ id: String(input.id || '') }) });
  register({ name: 'recovery:delete', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => ({ ok: operations.deleteSnapshot(String(input.id || '')) }) });

  register({ name: 'storage:audit', classification: 'mutating', handler: () => operations.auditStorage() });
  register({ name: 'storage:status', classification: 'read-only', handler: () => operations.latestStorageAudit() });
  register({ name: 'compatibility:get', classification: 'read-only', handler: () => operations.getProfile() });
  register({ name: 'compatibility:set', classification: 'sensitive', validate: asObject, handler: input => operations.setProfile(input) });
  register({ name: 'compatibility:guidance', classification: 'read-only', validate: asObject, handler: input => compatibilityGuidance.evaluate(input) });
  register({ name: 'compatibility:history', classification: 'read-only', validate: asObject, handler: input => compatibilityEvidence.history(input) });
  register({ name: 'compatibility:diff', classification: 'read-only', validate: asObject, handler: input => compatibilityEvidence.diff(input) });
  register({ name: 'compatibility:decision', classification: 'read-only', validate: asObject, handler: input => compatibilityGuidance.exportDecision(input) });

  register({ name: 'shadowmount:api-read', classification: 'read-only', handler: input => operations.shadowMountApiRead(input?.operation) });
  register({ name: 'shadowmount:status', classification: 'read-only', handler: (input = {}) => operations.shadowMountStatusCached(input?.maxAgeMs) });
  register({ name: 'shadowmount:proposal', classification: 'read-only', handler: () => operations.shadowMountProposal() });
  register({ name: 'shadowmount:preflight', classification: 'read-only', validate: asObject, handler: input => operations.shadowMountPreflight(input.config) });
  register({ name: 'shadowmount:save', classification: 'sensitive', validate: asObject, handler: input => operations.saveShadowMount(input) });
  register({ name: 'shadowmount:logs', classification: 'read-only', handler: () => operations.shadowMountLogs() });

  register({ name: 'packages:status', classification: 'read-only', handler: () => operations.packageStatus() });
  register({ name: 'packages:list', classification: 'read-only', handler: () => operations.listPackages() });
  register({ name: 'packages:progress', classification: 'read-only', handler: () => operations.packageProgress() });
  register({ name: 'packages:install-url', classification: 'sensitive', validate: asObject, handler: input => operations.installPackageUrl(input) });

  register({ name: 'game-updates:catalog', classification: 'read-only', handler: () => gameUpdates.catalog() });
  register({ name: 'game-updates:manifest:discover', classification: 'read-only', validate: asObject, handler: input => gameUpdates.discoverManifest(input) });
  register({ name: 'game-updates:manifest:auto-inspect', classification: 'read-only', validate: asObject, handler: input => gameUpdates.inspectAutomatic(input) });
  register({ name: 'game-updates:manifest:refresh-all', classification: 'mutating', validate: input => input == null ? {} : asObject(input), handler: input => gameUpdates.refreshDiscoveries(input) });
  register({ name: 'game-updates:manifest:inspect', classification: 'read-only', validate: asObject, handler: input => gameUpdates.inspectManifest(input) });
  register({ name: 'game-updates:download', classification: 'sensitive', validate: asObject, handler: input => gameUpdates.queueDownload(input) });
  register({ name: 'game-updates:jobs', classification: 'read-only', handler: () => gameUpdates.listJobs() });
  // CH-1934: one read model of all running work for the Action Center and the Transfers page.
  const activity = createActivityModel({ transfer, ps5Packages: ps5NativePackages, ps5Installs: ps5NativePackageInstalls, ps4Packages: ps4PackageBackups, gameUpdates, patchdl: functional.patchdl, operations,
    loadDismissed: () => settings.get('activity.dismissed', []), saveDismissed: keys => settings.set('activity.dismissed', keys),
    titleName: id => { const game = db.getGame(id); return game ? game.prospero_name || game.title || null : null; },
    titleIcon: id => { const game = db.getGame(id); const url = String(game?.prospero_icon_url || ''); return /^(?:https:\/\/|\/pork-cache\/)[^\s"'<>]+$/.test(url) ? url : null; } });
  register({ name: 'activity:list', classification: 'read-only', handler: () => activity.list() });
  register({ name: 'activity:clear-history', classification: 'mutating', handler: () => activity.clearHistory() });
  register({ name: 'game-updates:cancel', classification: 'mutating', validate: asObject, handler: input => gameUpdates.cancelJob(input) });
  register({ name: 'game-updates:stage', classification: 'sensitive', validate: asObject, handler: input => gameUpdates.stageToConsole(input) });
  register({ name: 'game-updates:https-handoff', classification: 'sensitive', validate: asObject, handler: input => gameUpdates.preparePackageHandoff(input) });
  register({ name: 'game-updates:delete', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => gameUpdates.deleteJob(input) });

  register({ name: 'diagnostics:summary', classification: 'read-only', handler: () => operations.diagnosticsSummary() });
  register({ name: 'diagnostics:logs', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => operations.diagnosticsLogs(input.limit) });
  register({ name: 'diagnostics:bug-report-preview', classification: 'read-only', handler: () => operations.bugReportPreview() });
  register({ name: 'diagnostics:export', classification: 'read-only', handler: async () => cacheDownload(await operations.exportDiagnostics(), `chimera-diagnostics-${new Date().toISOString().slice(0, 10)}.zip`) });

  register({ name: 'audit:query', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => auditLogs.query(input) });
  register({ name: 'audit:health', classification: 'read-only', handler: () => auditLogs.health() });
  register({ name: 'audit:export', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: async input => {
    const result = await auditLogs.exportToFile({directory:path.join(paths.cache,'downloads'),input});
    return {ok:true,filename:'chimera-audit-'+new Date().toISOString().slice(0,10)+'.json',size:result.size,coverage:result.coverage,downloadUrl:'/pork-cache/downloads/'+encodeURIComponent(result.stored)};
  } });

  register({ name: 'klog:status', classification: 'read-only', handler: () => ps5Klog.status() });
  register({ name: 'klog:start', classification: 'mutating', validate: input => input == null ? {} : asObject(input), handler: input => ps5Klog.start(input) });
  register({ name: 'klog:stop', classification: 'mutating', handler: () => ps5Klog.stop('manual') });
  register({ name: 'klog:query', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => ps5Klog.query(input) });
  register({ name: 'klog:export', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => cacheDownload(ps5Klog.exportLogs(input), `chimera-ps5-klog-${new Date().toISOString().slice(0, 10)}.json`) });

  const bundledLanguageDir = path.join(appRoot, 'build', 'lang');
  const importedLanguageDir = path.join(paths.config, 'lang');
  fs.mkdirSync(importedLanguageDir, { recursive: true });
  const languageFiles = directory => fs.existsSync(directory)
    ? fs.readdirSync(directory).filter(name => /^[a-z]{2,8}(?:-[A-Za-z]{2,4})?\.json$/.test(name))
    : [];
  const readLanguage = file => {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data?.meta?.code || !data?.meta?.name || !data.strings || typeof data.strings !== 'object' || Array.isArray(data.strings)) throw new Error(L('Invalid language file.', 'Ongeldig taalbestand.'));
    return data;
  };
  register({
    name: 'lang:list', classification: 'read-only',
    handler: () => {
      const byCode = new Map();
      for (const name of languageFiles(bundledLanguageDir)) {
        const data = readLanguage(path.join(bundledLanguageDir, name));
        if (!HIDDEN_BUNDLED_LANGUAGES.has(data.meta.code)) byCode.set(data.meta.code, { code: data.meta.code, name: data.meta.name, source: 'bundled' });
      }
      for (const name of languageFiles(importedLanguageDir)) {
        const data = readLanguage(path.join(importedLanguageDir, name));
        byCode.set(data.meta.code, { code: data.meta.code, name: data.meta.name, source: 'imported' });
      }
      return [...byCode.values()].sort((a, b) => a.name.localeCompare(b.name));
    },
  });
  register({
    name: 'lang:load', classification: 'read-only',
    validate: code => {
      if (typeof code !== 'string' || !/^[a-z]{2,8}(-[A-Za-z]{2,4})?$/.test(code)) throw new Error(L('Invalid language code.', 'Ongeldige taalcode.'));
      return code;
    },
    handler: code => {
      const imported = path.join(importedLanguageDir, `${code}.json`);
      const bundled = path.join(bundledLanguageDir, `${code}.json`);
      const fallback = path.join(bundledLanguageDir, 'en.json');
      const english = readLanguage(fallback);
      const requested = fs.existsSync(imported) ? imported : bundled;
      if (!fs.existsSync(requested) || requested === fallback) return english;
      const translated = readLanguage(requested);
      return { ...translated, strings: { ...english.strings, ...translated.strings } };
    },
  });
  register({ name: 'lang:export-base', classification: 'read-only', handler: () => cacheDownload(fs.readFileSync(path.join(bundledLanguageDir, 'en.json')), 'chimera-language-template.json') });
  register({ name: 'lang:import', classification: 'mutating', maxBodyBytes: 2 * 1024 * 1024, validate: asObject, handler: input => {
    const buffer = Buffer.isBuffer(input.data) ? input.data : (input.data?.type === 'Buffer' ? Buffer.from(input.data.data) : null);
    if (!buffer || !buffer.length || buffer.length > 1024 * 1024) throw new Error(L('Select a language file of up to 1 MB.', 'Selecteer een taalbestand van maximaal 1 MB.'));
    const data = JSON.parse(buffer.toString('utf8'));
    if (!data?.meta?.code || !/^[a-z]{2,8}(?:-[A-Za-z]{2,4})?$/.test(data.meta.code)) throw new Error(L('The language file has no valid meta.code.', 'Het taalbestand bevat geen geldige meta.code.'));
    if (!data?.meta?.name || typeof data.meta.name !== 'string' || !data.strings || typeof data.strings !== 'object' || Array.isArray(data.strings)) throw new Error(L('The language file is missing meta.name or strings.', 'Het taalbestand mist meta.name of strings.'));
    fs.writeFileSync(path.join(importedLanguageDir, `${data.meta.code}.json`), JSON.stringify(data, null, 2), { mode: 0o640 });
    return { ok: true, code: data.meta.code, name: data.meta.name };
  } });

  registry.maintenance = {
    async connectInitialFtp() {
      if (!settings.get('autoConnect', true)) return { connected: false, reason: 'disabled' };
      if (settings.get('ftp.userDisconnected', false) === true) return { connected: false, reason: 'user-disconnected' };
      if (!consoleProfiles.ftpTarget().host) return { connected: false, reason: 'host-missing' };
      await consoleConnection.tick();
      const status = consoleConnection.status();
      return ftp.isConnected() ? { connected: true, host: status.host, port: status.port }
        : { connected: false, reason: 'unreachable' };
    },
    scanLibraries: options => runLocalLibraryScan({ ...options, origin: options?.origin || 'scheduled' }),
    refreshMetadata: options => functional.metadata.queueDue(options),
    syncPayloads: options => functional.payloadCatalog.sync(options || {}),
    seedPayloadSources: () => functional.payloadCatalog.seed(),
    startOperations: () => { consoleConnection.start(); operations.start(); },
    stopOperations: () => { consoleConnection.stop(); operations.stop(); ecosystem.stop(); ps5Klog.stop('server-stop'); },
    status: () => ({ scan: scanState, metadata: functional.metadata.status(), payloads: functional.payloadCatalog.snapshot(), health: intelligence.latestHealth(), operations: operations.status() }),
  };
  registry.remotePlay = { prefix: '/api/remote-play-worker/v1', handleWorkerRequest: (pathname, body) => remotePlay.handleWorkerRequest(pathname, body) };
  // PS5 control by a Claude session (owner decisions B1–B6, 2026-11-15).
  registerPs5Control({ register, registry, settings, secrets, paths, logger, remotePlay, ftp });
  // The PS5 companion app reads a short, read-only summary; it cannot run commands (CH-1958).
  // Owner decision 2026-11-06: the paired app may also plan and confirm installs on the TV.
  const companionCovers = createCompanionCoverRenderer();
  // PatchDL work on the PS5, in the shape of the TV's Activity list. "done" is downloaded and handed to
  // the PS5 installer; the next console scan decides whether the game is updated.
  const patchDlTvJobs = () => (functional.patchdl?.listJobs() || []).map(job => {
    const name = (db.getGame(job.titleId)?.prospero_name || job.name || job.titleId).slice(0, 40);
    const status = { queued: 'queued', active: 'active', downloading: 'active', paused: 'queued', done: 'done' }[job.state] || 'error';
    return { id: `patchdl-${job.titleId}`, type: 'patchdl', gameId: job.titleId, status, progress: { percent: job.progress || 0 }, retryable: false,
      label: `Update ${name}`, labelNl: `Update ${name}`, completedAt: status === 'done' || status === 'error' ? job.observedAt || null : null,
      notice: status === 'done' ? 'Downloaded. A console scan confirms installation.' : '', noticeNl: status === 'done' ? 'Gedownload. Een consolescan bevestigt de installatie.' : '',
      error: status === 'error' ? 'PatchDL stopped this update.' : null, waitingForConsole: false };
  });
  const companionTitleName = titleId => { const game = db.getGame(titleId); return game?.prospero_name || game?.name || game?.title || ''; };
  const companionActivityJobs = () => [
    ...(transfer.state().jobs || []),
    ...ps5InstallTvJobs(ps5NativePackageInstalls.list(), companionTitleName),
    ...ps5PackageTvJobs(ps5NativePackages.list(), companionTitleName),
    ...ps5ConsolePackageChain.jobs(),
    ...patchDlTvJobs(),
  ];
  const companionActions = createCompanionActionsService({
    invoke: (name, input, context) => registry.invoke(name, input, context),
    confirmationReceiptsFile: path.join(paths.config, 'companion-confirmation-receipts.json'),
    // Work the TV started is told on the PS5 when it ends, through PS Notify, unless that is turned off.
    notify: input => (settings.get('psnotify.enabled', true) === false ? Promise.resolve() : sendNotification(input)),
    claudeMode: () => settings.get('ps5Control.mode', 'off'),
    listTitles: filter => db.listLibraryTitles(filter),
    // Chimera's own number for a game, which the package commands ask for.
    titleKey: titleId => (/^(?:PPS[AB]|CUSA)\d{5}$/.test(String(titleId)) ? Number(db.runQuery(`SELECT id FROM titles WHERE UPPER(title_id) = '${String(titleId)}' LIMIT 1`)[0]?.id) || null : null),
    activeProfile: () => consoleProfiles.activeId(),
    // Only artwork Chimera already keeps in its own cache; nothing is fetched for the TV.
    coverFile: url => {
      const prefix = '/pork-cache/';
      if (!String(url).startsWith(prefix)) return null;
      let relative; try { relative = decodeURIComponent(String(url).slice(prefix.length).split('?')[0]); } catch { return null; }
      const root = path.resolve(paths.cache); const file = path.resolve(root, relative);
      if (!file.startsWith(root + path.sep)) return null;
      try { const info = fs.lstatSync(file); return info.isFile() && !info.isSymbolicLink() && info.size <= 20 * 1024 * 1024 ? file : null; } catch { return null; }
    },
    renderCover: file => companionCovers.render(file),
    titleArt: titleId => { const game = db.getGame(titleId); return game?.prospero_cover_url || game?.prospero_icon_url || ''; },
    transferJobs: companionActivityJobs,
    titleName: companionTitleName,
    renderIcon: file => companionCovers.render(file, { width: ICON_SIZE, height: ICON_SIZE }),
    // The icon an installed app carries itself, copied from the PS5 at most once a day. Reading only.
    appIconFile: async titleId => {
      if (!/^PPSA\d{5}$/.test(String(titleId)) || !ftp.isConnected()) return null;
      const directory = path.join(paths.cache, 'companion-icons'); const file = path.join(directory, `${titleId}.png`);
      try { if (Date.now() - fs.statSync(file).mtimeMs < 24 * 60 * 60 * 1000) return file; } catch { /* not kept yet */ }
      fs.mkdirSync(directory, { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      try {
        await ftp.downloadFile(`/data/homebrew/${titleId}/sce_sys/icon0.png`, temporary);
        if (fs.statSync(temporary).size > 8 * 1024 * 1024) return null;
        fs.renameSync(temporary, file);
        return file;
      } catch { return null; } finally { fs.rmSync(temporary, { force: true }); }
    },
    consoleRevision: () => JSON.stringify(consoleProfiles.context()),
    installOperations: () => ps5NativePackageInstalls.list(),
    scannedPackageFor: title => {
      const candidates = require('../renderer/title-workspace').packageActions(title, []).packages.filter(item => item.copyId && item.scannedFih);
      if (candidates.length !== 1) return null;
      const item = candidates[0];
      const stat = fs.statSync(item.path, { throwIfNoEntry: false });
      return stat?.isFile() ? { copyId: item.copyId, path: item.path, version: item.version || '', size: stat.size, modified: stat.mtimeMs } : null;
    },
    importScannedPackage: (file, expectedTitleId, report) => importPs5Package({ filePath: file.path, expectedTitleId, version: file.version }, report),
    packageSetFor: titleId => {
      const usable = createV3Repositories(db).packageSets.listByTitle(titleId).filter(item => item.platform === 'ps5' && item.manifest?.packageFormat?.container === 'FIH'
        && !['chimera-a8-distinct-control-v1', A8_DISTINCT_CONTROL.controlProfile, A10_TRANSITION_CONTROL.controlProfile].includes(item.manifest?.controlProfile));
      // A set that installs the base game, with the newest base version; the database id only breaks a tie.
      const { comparePsVersions } = require('../core/version-compare');
      const baseOf = set => (set.manifest?.components || []).find(component => ['base', 'app', 'game'].includes(String(component?.type || '').toLowerCase()));
      // A set whose package file is gone cannot be installed, whatever the database still says.
      const onDisk = set => (set.components || set.manifest?.components || []).every(component => { const file = component?.metadata?.absolutePath; if (!file) return true; try { return fs.existsSync(file); } catch { return false; } });
      const candidates = usable.filter(set => (baseOf(set) || !(set.manifest?.components || []).some(component => /^(?:update|patch)$/i.test(String(component?.type || '')))) && onDisk(set));
      const order = (a, b) => (comparePsVersions(baseOf(a)?.version, baseOf(b)?.version) ?? 0) || Number(a.id) - Number(b.id);
      return candidates.length ? candidates.reduce((best, set) => (order(set, best) > 0 ? set : best)).id : null;
    },
    audit: event => logger.info('Companionactie', event),
  });
  const companionAppCheck = { at: 0, busy: false, update: false };
  checkCompanionApp = (force = false) => {
    if (companionAppCheck.busy || !force) return;
    companionAppCheck.busy = true;
    registry.invoke('companion:app-status', {}, { session: { id: 'system:companion-app', expertMode: false }, requestIp: null })
      .then(state => { companionAppCheck.update = state?.state === 'differs'; companionAppCheck.at = state?.state === 'current' || state?.state === 'differs' ? Date.now() : 0; }, () => {})
      .finally(() => { companionAppCheck.busy = false; });
  };
  const companion = createCompanionPairingService({
    actions: companionActions,
    stateRoot: path.join(paths.root || paths.cache, 'companion'),
    consoleAddress: () => settings.get('ftp.host', ''),
    otherConsoleAddresses: () => (consoleProfiles.list().profiles || []).filter(profile => !profile.active && profile.host && profile.host !== 'unknown').map(profile => profile.host),
    statusProvider: () => {
      const jobs = companionActivityJobs();
      const running = jobs.filter(job => ['queued', 'active', 'retrying'].includes(job.status));
      // Whether a newer build of this app is ready: reading the app folder goes to the PS5, so the
      // answer is refreshed in the background at most every ten minutes, never while the TV waits.
      if (Date.now() - companionAppCheck.at > 10 * 60 * 1000 && !companionAppCheck.busy) {
        companionAppCheck.busy = true;
        registry.invoke('companion:app-status', {}, { session: { id: 'system:companion-app', expertMode: false }, requestIp: null })
          .then(state => { companionAppCheck.update = state?.state === 'differs'; }, () => {})
          .finally(() => { companionAppCheck.at = Date.now(); companionAppCheck.busy = false; });
      }
      return {
        chimera: { online: true },
        console: { connected: ftp.isConnected() },
        app: { update: companionAppCheck.update },
        transfers: { running: running.length, items: running.slice(0, 5).map(job => ({ label: job.label, status: job.status, percent: Number(job.progress?.percent) || 0 })) },
      };
    },
  });
  const companionWorkWatch = setInterval(() => { companionActions.checkFinished().catch(error => logger.warn?.('[Companion] Telling finished work failed', { error: error.message })); }, 15_000);
  companionWorkWatch.unref?.();
  register({ name: 'companion:list', classification: 'read-only', handler: () => companion.list() });
  register({ name: 'ecosystem:upstream-register', classification: 'read-only', handler: () => upstreamRegister.snapshot() });
  register({ name: 'companion:approve', classification: 'sensitive', validate: asObject, handler: input => companion.approve(input) });
  register({ name: 'companion:revoke', classification: 'sensitive', validate: asObject, handler: input => companion.revoke(input) });
  registry.companion = { prefix: companion.prefix, handleRequest: request => companion.handleRequest(request), fromConsole: address => companion.fromConsole(address), consoleStatus: () => companion.consoleStatus() };
  registry.gameUpdates = { resolvePackageHandoff: pathname => gameUpdates.resolvePackageHandoff(pathname) };
  return registry;
}

module.exports = { createRegistry };
