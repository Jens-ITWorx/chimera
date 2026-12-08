'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const { CommandRegistry, setSessionExpertMode } = require('../core/command-registry');
const { mountedRoots, normalizeAllowedRoots, resolveAllowedPath } = require('../platform/data-paths');
const { readBuildInfo } = require('../platform/build-info');
const { hashFile } = require('../hashing');
const { createElfArsenalClient } = require('../services/elf-arsenal-client');
const { scanLocalLibraries } = require('../services/local-library-scanner');
const { createTransferService } = require('../services/transfer-service');
const { createConversionService } = require('../services/conversion-service');
const { createOperationsService } = require('../services/operations-service');
const { createEcosystemService } = require('../services/ecosystem-service');
const { createEcosystemIntelligenceService } = require('../services/ecosystem-intelligence-service');
const { createConsoleCapabilityGraphService } = require('../services/console-capability-graph-service');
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
const { createChimeraBeaconClient } = require('../services/chimera-beacon-client');
const { createEzRemoteServerClient, buildDownloadRequest, DEFAULT_DESTINATION_ROOTS } = require('../services/ezremote-server-client');
const { createConsoleProfileService } = require('../services/console-profile-service');
const { createCompanionWorkerService } = require('../services/companion-worker-service');
const { createAuditLogService } = require('../services/audit-log-service');
const { createPs5KlogService } = require('../services/ps5-klog-service');
const { createTotpService } = require('../security/totp');
const { createNotificationService } = require('../services/notification-service');
const { createSourceClassificationService } = require('../services/source-classification-service');
const { sanitizeOverride, annotateRegionalVariants } = require('../services/game-metadata-view');
const { assertReadOnlySql } = require('../security/read-only-sql');
const { registerFunctionalModules } = require('./register-functional-modules');
const registerBackporkGenerator = require('../ipc/backpork-gen');
const { notify: sendPs5Notification } = require('../../PSNotifyModule');
const { reconcileConsoleScan } = require('../services/console-scan-reconciler');
const { createCompatibilityProviderService, createSqliteCompatibilityRepository } = require('../services/compatibility-provider-service');
const { createCompatibilityGuidanceService } = require('../services/compatibility-guidance-service');
const { createMediaImportService } = require('../services/media-import-service');
const { createPs4PackageBackupService } = require('../services/ps4-package-backup-service');
const { createPs4PkgBuilderProvider } = require('../services/ps4-pkg-builder-provider');
const { createV3Repositories } = require('../services/v3-repositories');
const { registerPs4PackageManifest } = require('../services/ps4-package-registration-service');
const { createPs5NativePackageService } = require('../services/ps5-native-package-service');
const { A8_DISTINCT_CONTROL, A10_TRANSITION_CONTROL, createPs5NativePkgBuilderProvider } = require('../services/ps5-native-pkg-builder-provider');
const { registerPs5NativePackageManifest } = require('../services/ps5-native-package-registration-service');
const { comparePs5PackageSets } = require('../services/ps5-package-comparison-service');
const { createPs5UpstreamControlPackageService } = require('../services/ps5-upstream-control-package-service');
const { createPs5LaunchReferencePackageService } = require('../services/ps5-launch-reference-package-service');
const { createPs5ConsoleFtpProvider, createPs5ConsoleStagingService } = require('../services/ps5-console-staging-service');
const { createPs5FpkgReadinessService } = require('../services/ps5-fpkg-readiness-service');
const { createPs5UploadProfileProvider } = require('../services/ps5upload-profile-provider');
const { createPs5ProfileManagementService } = require('../services/ps5-profile-management-service');
const { createPs5UploadRuntimeService } = require('../services/ps5upload-runtime-service');
const { P15_SHELLUI_TRANSITION_DIAGNOSTIC, createPs5UploadPackageInstallerProvider } = require('../services/ps5upload-package-installer-provider');
const { P15_A10_RUNTIME_PROFILE } = require('../services/ps5-p15-a10-runtime-profile');
const { CONFIRMATIONS: P15_A10_CONFIRMATIONS, createP15A10RuntimeStageService } = require('../services/ps5-p15-a10-runtime-stage-service');
const { CONFIRMATION: P15_R2_CONFIRMATION, PPSA_ARTIFACT, TITLE_ID: P15_R2_TITLE_ID, A10_OBSERVER: P15_R2_OBSERVER, PRODUCTION_RUNTIME: P15_R2_PRODUCTION_RUNTIME } = require('../services/ps5-p15-r2-qualification');
const { createP15R2InstalledContentVerifier } = require('../services/ps5-p15-r2-installed-content-verifier');
const { createP15R2QualificationService } = require('../services/ps5-p15-r2-qualification-service');
const { classifyPs5FpkgKstuffRuntimeObservation } = require('../services/ps5-fpkg-kstuff-runtime-identity');
const { createEtaHenDpiV2PackageInstaller } = require('../services/etahen-dpi-v2-package-installer');
const { createPs5NativePackageInstallService } = require('../services/ps5-native-package-install-service');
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
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Een JSON-object is vereist.');
  return value;
}

const SUPPORTED_PINNED_CARDS = new Set([
  'payload-update', 'payload-mgr', 'psnotify', 'xavatar-convert', 'xavatar-library',
  'transfers', 'games', 'cheats', 'media', 'system-view', 'backups', 'dash-savemgr',
]);

function normalizePinnedCards(value, { strict = false } = {}) {
  if (!Array.isArray(value)) {
    if (strict) throw new Error('Dashboardfavorieten moeten als lijst worden opgeslagen.');
    return [];
  }
  return [...new Set(value.map(item => String(item || '')).filter(item => SUPPORTED_PINNED_CARDS.has(item)))];
}

function createRegistry({ db, ftp, settings, secrets, paths, logger, capabilities, broadcast, appRoot }) {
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
  const compatibilityGuidance = createCompatibilityGuidanceService({ compatibility: {
    merge: input => createCompatibilityProviderService({ repository: createSqliteCompatibilityRepository({ db }), providers: [] }).merge(input),
  } });
  const defaultGameRoots = ['/games/ps4', '/games/ps5'];
  const configuredBackupPaths = () => {
    const stored = settings.get('backupPaths', null);
    return Array.isArray(stored) && stored.filter(Boolean).length ? stored.filter(Boolean) : defaultGameRoots;
  };
  const allowedRoots = () => {
    const stored = settings.get('allowedRoots', null);
    const roots = Array.isArray(stored) ? [...stored] : [];
    for (const root of mountedRoots(paths.root)) roots.push(root);
    for (const root of defaultGameRoots) if (fs.existsSync(root)) roots.push(root);
    return normalizeAllowedRoots(roots.length ? roots : null, paths.root);
  };
  const ps4PackageOutputRoot = resolveAllowedPath(String(settings.get('ps4.packageOutputPath', path.join(paths.backups, 'ps4-packages'))), allowedRoots(), { fallbackRoot: paths.root });
  const currentPs4PackageBuilder = () => createPs4PkgBuilderProvider({ toolRoot: settings.get('ps4.packageBuilderPath', ''), allowedWorkRoots: [ps4PackageOutputRoot], allowedSourceRoots: allowedRoots() });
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
  const ps5NativePackageOutputRoot = resolveAllowedPath(String(settings.get('ps5.nativePackageOutputPath', path.join(paths.backups, 'ps5-native-packages'))), allowedRoots(), { fallbackRoot: paths.root });
  const ps5NativePackageBuilderRoot = () => String(settings.get('ps5.nativePackageBuilderPath', '') || '/opt/chimera-prospero-bridge');
  const currentPs5NativePackageBuilder = () => createPs5NativePkgBuilderProvider({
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
    allowedRoots: () => [...allowedRoots(), ps5NativePackageOutputRoot],
    outputRoot: ps5NativePackageOutputRoot,
    stateFile: path.join(paths.config, 'ps5-native-package-jobs.json'),
    provider: ps5NativePackageBuilder,
    registrar: async manifest => registerPs5NativePackageManifest({ db, outputRoot: ps5NativePackageOutputRoot, manifest }),
  });
  registry.ps5NativePackages = ps5NativePackages;
  const ps5ProfileRuntime = createPs5UploadRuntimeService({
    enginePath: settings.get('ps5.profileEnginePath', '/payloads/ps5upload/5.4.19/ps5upload-engine-static'),
    payloadPath: settings.get('ps5.profilePayloadPath', '/payloads/ps5upload/5.4.19/ps5upload.elf'),
    dpiPath: settings.get('ps5.profileDpiPath', '/payloads/ps5upload/5.4.19/ezremote-dpi.elf'),
    consoleHost: () => settings.get('ftp.host', ''),
    logger,
  });
  registry.ps5ProfileRuntime = ps5ProfileRuntime;
  const ps5P15A10Runtime = createPs5UploadRuntimeService({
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
  const currentPs5NativePackageInstaller = (input = {}) => {
    const titleId = String(input?.titleId || '').toUpperCase();
    const diagnosticLane = titleId === A10_TRANSITION_CONTROL.titleId || titleId === P15_R2_TITLE_ID;
    const runtime = diagnosticLane ? ps5P15A10Runtime : ps5ProfileRuntime;
    return createPs5UploadPackageInstallerProvider({
    engineOrigin: settings.get('ps5.profileEngineOrigin', 'http://127.0.0.1:19113'),
    consoleHost: settings.get('ftp.host', ''),
    packageRoot: ps5NativePackageOutputRoot,
    getEtaHenConfig: () => ecosystem.getEtaHenConfig(),
    getRuntimeIdentity: () => runtime.runtimeIdentity(),
    launchDiagnostic: diagnosticLane ? P15_SHELLUI_TRANSITION_DIAGNOSTIC : null,
    dpiV2Installer: createEtaHenDpiV2PackageInstaller({
      consoleHost: settings.get('ftp.host', ''), packageRoot: ps5NativePackageOutputRoot,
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
  const ps5NativePackageInstaller = Object.freeze({
    probe: input => currentPs5NativePackageInstaller().probe(input),
    preflight: input => currentPs5NativePackageInstaller().preflight(input),
    preflightInstall: input => currentPs5NativePackageInstaller().preflightInstall(input),
    start: input => currentPs5NativePackageInstaller().start(input),
    install: input => currentPs5NativePackageInstaller().install(input),
    fallback: input => currentPs5NativePackageInstaller().fallback(input),
    status: input => currentPs5NativePackageInstaller().status(input),
    installStatus: input => currentPs5NativePackageInstaller().installStatus(input),
    cancel: input => currentPs5NativePackageInstaller().cancel(input),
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
  const ps5NativePackageInstalls = createPs5NativePackageInstallService({
    provider: ps5NativePackageInstaller,
    stager: async ({ component, onProgress }) => {
      const localPath = component.metadata?.absolutePath;
      const contentId = String(component.contentId || component.metadata?.contentId?.value || '');
      if (!localPath || !/^[A-Za-z0-9_-]{1,64}$/.test(contentId)) throw Object.assign(new Error('De PS5 .pkg-stagingidentiteit is ongeldig.'), { code: 'PS5_PKG_STAGING_IDENTITY' });
      const sourceStat = fs.statSync(localPath);
      if (!sourceStat.isFile() || sourceStat.size !== Number(component.size) || await hashFile(localPath) !== component.sha256) throw Object.assign(new Error('De PS5 .pkg-bron wijzigde vóór staging.'), { code: 'PS5_FPKG_ARTIFACT_HASH_DRIFT' });
      const stagedPath = `/user/data/ps5upload/pkg_library/${contentId}.pkg`;
      await ftp.uploadFile(localPath, stagedPath, progress => onProgress?.({ transferred: Number(progress.bytesOverall || progress.bytes || 0), total: Number(progress.size || component.size || 0), percent: Number(progress.size || component.size || 0) > 0 ? Math.min(100, Math.floor((Number(progress.bytesOverall || progress.bytes || 0) / Number(progress.size || component.size)) * 100)) : 0 }));
      const postStat = fs.statSync(localPath);
      if (!postStat.isFile() || postStat.size !== Number(component.size) || await hashFile(localPath) !== component.sha256) throw Object.assign(new Error('De PS5 .pkg-bron wijzigde tijdens staging; installatie wordt niet gestart.'), { code: 'PS5_FPKG_ARTIFACT_HASH_DRIFT' });
      return { stagedPath, sourceDeleted: false };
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
    provider: createPs5ConsoleFtpProvider(ftp),
    readinessService: ps5FpkgReadiness,
  });
  registry.ps5ConsoleStaging = ps5ConsoleStaging;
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
  const consoleProfiles = createConsoleProfileService({ settings, secrets });
  const etahenLinkInventory = createEtahenLinkInventoryService({ db });
  registry.etahenLinkInventory = etahenLinkInventory;
  const functional = registerFunctionalModules({ register, db, ftp, settings, secrets, paths, logger, broadcast, appRoot });
  let scanInFlight = null;
  let scanState = { running: false, lastStarted: null, lastCompleted: null, lastError: null, result: null };
  const runLocalLibraryScan = ({ refreshSizes = false, origin = 'manual' } = {}) => {
    if (scanInFlight) return scanInFlight;
    scanState = { ...scanState, running: true, lastStarted: Date.now(), lastError: null };
    broadcast('local:scan:started', { origin, refreshSizes });
    scanInFlight = (async () => {
      const roots = configuredBackupPaths().map(root => {
        try { return resolveAllowedPath(String(root), allowedRoots(), { fallbackRoot: paths.root }); }
        catch (error) {
          logger.warn('[LocalLibrary] Niet-gekoppelde bibliotheek overgeslagen', { root, error: error.message });
          return null;
        }
      }).filter(Boolean);
      if (!roots.length) {
        const result = { success: true, total: 0, added: 0, skippedWithoutGameId: 0, roots: [], found: [], warning: 'Geen gekoppelde gamebibliotheken beschikbaar.' };
        scanState = { running: false, lastStarted: scanState.lastStarted, lastCompleted: Date.now(), lastError: null, result };
        broadcast('local:scan:complete', { ...result, origin });
        return result;
      }
      const result = await scanLocalLibraries({ roots, db, logger, cacheDir: paths.cache, refreshSizes });
      functional.metadata.queue(result.found || []);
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
  const transfer = createTransferService({
    ftp,
    broadcast,
    logger,
    getCredentials: () => ({
      host: String(settings.get('ftp.host', '') || ''),
      port: Number(settings.get('ftp.port', 21)) || 21,
      user: String(settings.get('ftp.user', '') || ''),
      password: String(consoleProfiles.getSecret('ftpPassword') || ''),
    }),
    storageFile: path.join(paths.config, 'transfer-queue.json'),
  });
  const ezRemote = createEzRemoteServerClient({ settings });
  const ecosystem = createEcosystemService({
    db, ftp, settings, secrets, paths, logger, broadcast,
  });
  const notificationService = createNotificationService({ settings, secrets });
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
  const payloadRuntime = createPayloadRuntimeService({
    settings,
    payloadManager: functional.payloadManager,
    elfArsenal,
    beaconClient,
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
  const capabilityGraph = consoleProfiles?.list && ecosystem?.overview && intelligence?.componentInventory
    ? createConsoleCapabilityGraphService({ consoleProfiles, ecosystem, intelligence, ezRemote, remotePlay, companionWorkers, hostCapabilities: capabilities })
    : Object.freeze({ capture: async () => ({ generatedAt: Date.now(), profile: null, features: [], unavailable: true, reason: 'capability-providers-unavailable' }) });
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
  const operations = createOperationsService({
    db,
    ftp,
    settings,
    paths,
    logger,
    capabilities,
    version: require('../../package.json').version,
    broadcast,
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
      'library-scan': async () => {
        const scan = await runLocalLibraryScan({ origin: 'scheduled' });
        const metadataQueued = await functional.metadata.queueDue({ limit: 100 });
        return { ...scan, metadataQueued };
      },
      'metadata-refresh': () => functional.metadata.queueDue({ limit: 100 }),
      'game-update-refresh': async () => {
        const result = await gameUpdates.refreshDiscoveries({ limit: 100 });
        if (result.available) await notificationService.emit('game-update-available', {
          title: 'Official game updates checked',
          message: `${result.available}/${result.total} official Sony manifests are available; no packages were downloaded.`,
          severity: 'info',
          dedupeKey: `${result.available}:${result.total}`,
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
    };
  };
  const prometheusMetrics = async () => {
    const value = await monitoringSnapshot();
    const boolean = input => input ? 1 : 0;
    return [
      '# HELP chimera_up Chimera application availability.', '# TYPE chimera_up gauge', 'chimera_up 1',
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
  const defaults = () => ({
    ftpHost: settings.get('ftp.host', ''),
    ftpPort: settings.get('ftp.port', '21'),
    ftpPorts: settings.get('ftp.ports', ['1337', '2121', '21']),
    ftpUser: settings.get('ftp.user', ''),
    ftpPass: '',
    ftpPassConfigured: Boolean(consoleProfiles.getSecret('ftpPassword')),
    backupPath: settings.get('backupPath', null) || configuredBackupPaths()[0],
    backupPaths: configuredBackupPaths(),
    accentColor: settings.get('accentColor', '#CBBAFF'),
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
    svResolution: settings.get('sv.resolution', ''),
    svVideoDevice: settings.get('sv.videoDevice', ''),
    svAudioDevice: settings.get('sv.audioDevice', ''),
    svGifFps: settings.get('sv.gifFps', '10'),
    svVidQuality: settings.get('sv.vidQuality', '8000000'),
    svHotkeys: settings.get('sv.hotkeys', { mute: 'm', gif: 'g', video: 'v', fullscreen: 'f', popout: 'p' }),
    svAutoLoad: settings.get('sv.autoLoad', false),
    y2jbZipUrl: settings.get('y2jb.zipUrl', ''),
    y2jbFtpPath: settings.get('y2jb.ftpPath', '/data/'),
    webUiEnabled: true,
    webUiPort: Number(process.env.PORT || 6967),
    webUiPublicOrigin: process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '',
    hashConcurrency: settings.get('hash.concurrency', 4),
    gameConversionMode: settings.get('conv.mode', 'pfs'),
    ps4PackageBuilderPath: settings.get('ps4.packageBuilderPath', ''),
    ps4PackageOutputPath: ps4PackageOutputRoot,
    ps5NativePackageBuilderPath: ps5NativePackageBuilderRoot(),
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
        svResolution: 'sv.resolution', svVideoDevice: 'sv.videoDevice', svAudioDevice: 'sv.audioDevice',
        svGifFps: 'sv.gifFps', svVidQuality: 'sv.vidQuality', svHotkeys: 'sv.hotkeys', svAutoLoad: 'sv.autoLoad',
        y2jbZipUrl: 'y2jb.zipUrl', y2jbFtpPath: 'y2jb.ftpPath',
        gameConversionMode: 'conv.mode', convOutputDir: 'conv.outputDir', convTempDir: 'conv.tempDir', convFtpUpload: 'conv.ftpUpload',
        ps4PackageBuilderPath: 'ps4.packageBuilderPath', ps4PackageOutputPath: 'ps4.packageOutputPath',
        ps5NativePackageBuilderPath: 'ps5.nativePackageBuilderPath', ps5NativePackageOutputPath: 'ps5.nativePackageOutputPath',
        ps5NativePackageCompressionWorkers: 'ps5.nativePackageCompressionWorkers', ps5NativePackageFastStoreMinBytes: 'ps5.nativePackageFastStoreMinBytes',
        convDeleteAfter: 'conv.deleteAfter', convPsNotifyEnabled: 'conv.psNotify.enabled',
        convPsNotifyOnGameQueued: 'conv.psNotify.onGameQueued', convPsNotifyOnBatchQueued: 'conv.psNotify.onBatchQueued',
        convPsNotifyOnCopyStart: 'conv.psNotify.onCopyStart', convPsNotifyOnConvertStart: 'conv.psNotify.onConvertStart',
        convPsNotifyOnJobDone: 'conv.psNotify.onJobDone',
        bpgenOutputDir: 'bpgen.outputDir', bpgenFakelibBaseDir: 'bpgen.fakelibBaseDir',
        bpgenFakelibDir: 'bpgen.fakelibDir', bpgenSdkPair: 'bpgen.sdkPair', bpgenFirmwareLabel: 'bpgen.firmwareLabel',
      };
      for (const [key, storeKey] of Object.entries(keys)) {
        if (input[key] === undefined) continue;
        if (key === 'gameConversionMode' && !['pfs', 'ffpfsc'].includes(input[key])) throw new Error('Docker ondersteunt Raw Dumps en FFPFSC; FFPKG/ExFAT vereisen Windows.');
        if (key === 'interfaceDensity' && !['comfortable', 'compact'].includes(input[key])) throw new Error('Ongeldige interfacedichtheid.');
        if (key === 'ps4PackageOutputPath') input[key] = resolveAllowedPath(String(input[key] || ''), allowedRoots(), { fallbackRoot: paths.root });
        if (key === 'ps4PackageBuilderPath') {
          input[key] = resolveAllowedPath(String(input[key] || ''), allowedRoots(), { fallbackRoot: paths.root });
          if (!fs.statSync(input[key]).isDirectory()) throw new Error('De PS4-builderlocatie moet een bestaande map zijn.');
        }
        if (key === 'ps5NativePackageOutputPath') input[key] = resolveAllowedPath(String(input[key] || ''), allowedRoots(), { fallbackRoot: paths.root });
        if (key === 'ps5NativePackageCompressionWorkers') {
          const workers = Number(input[key]);
          if (!Number.isInteger(workers)) throw new Error('Ongeldig PS5-native compressor-workercount.');
          if (workers <= 0) input[key] = 0;
          else input[key] = Math.min(8, workers);
        }
        if (key === 'ps5NativePackageFastStoreMinBytes') {
          const minBytes = Number(input[key]);
          if (!Number.isInteger(minBytes)) throw new Error('Ongeldige PS5-native fast-store minimumbestandsgrootte.');
          input[key] = minBytes <= 0 ? 0 : minBytes;
        }
        if (key === 'ps5NativePackageBuilderPath') {
          input[key] = resolveAllowedPath(String(input[key] || ''), allowedRoots(), { fallbackRoot: paths.root });
          if (!fs.statSync(input[key]).isDirectory()) throw new Error('De PS5-packagebridgelocatie moet een bestaande map zijn.');
        }
        settings.set(storeKey, key === 'pinnedCards' ? normalizePinnedCards(input[key], { strict: true }) : input[key]);
      }
      if (input.ftpPass !== undefined) consoleProfiles.setSecret('ftpPassword', input.ftpPass);
      if (input.discordWebhookUrl !== undefined) secrets.set('discord.webhookUrl', input.discordWebhookUrl);
      if (Object.keys(input).some(key => ['ftpHost', 'ftpPort', 'ftpPorts', 'ftpUser', 'payloadManagerPort', 'ezRemoteServerPort', 'savemgrPort', 'elfArsenalPort', 'psnotifyPort'].includes(key))) consoleProfiles.syncActiveFromLegacy();
      return true;
    },
  });

  register({
    name: 'capabilities:get', classification: 'read-only', handler: () => capabilities,
  });

  register({ name: 'console-profiles:list', classification: 'read-only', handler: () => consoleProfiles.list() });
  register({ name: 'console:identity', classification: 'read-only', handler: () => consoleProfiles.identity() });
  register({ name: 'etahen-link:inventory:status', classification: 'read-only', handler: () => etahenLinkInventory.status() });
  register({ name: 'console-profiles:comparison', classification: 'read-only', handler: () => consoleProfiles.comparison() });
  register({ name: 'console-profiles:save', classification: 'sensitive', validate: asObject, handler: input => consoleProfiles.save(input) });
  register({
    name: 'console-profiles:activate', classification: 'sensitive', validate: asObject,
    handler: async input => {
      consoleProfiles.syncActiveFromLegacy();
      if (ftp.isConnected()) await ftp.disconnect();
      const result = consoleProfiles.activate(input.id);
      broadcast('console-profile:changed', { activeId: result.activeId, automaticConnectionStarted: false });
      return result;
    },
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
      const beacon = await beaconClient.probe().catch(() => null);
      const backups = db.listBackups();
      return consoleProfiles.storageTopology({ roots: mountedRoots(paths.root).filter(root => fs.existsSync(root)), games: backups, telemetry: beacon?.telemetry || null });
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
    if (!Array.isArray(input) || input.length > 100) throw new Error('Een batch moet 1–100 conversies bevatten.');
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
    dialog: { showOpenDialog: async () => { throw new Error('Geef in de browser een gekoppeld serverpad op.'); } },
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
    if (!input.dir) throw new Error('Geef een gekoppelde Fakelib-servermap op.');
    const dir = resolveAllowedPath(String(input.dir), allowedRoots(), { fallbackRoot: paths.root });
    fs.mkdirSync(dir, { recursive: true });
    return runBpgen('bpgen:fakelib-set-basedir', { dir });
  } });
  register({ name: 'bpgen:fakelib-extract', classification: 'mutating', validate: asObject, handler: input => {
    const pair = Number(input.sdkPair);
    if (!Number.isInteger(pair) || pair < 1 || pair > 999) throw new Error('Ongeldig SDK-paar.');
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
    if (input.firmwareLabel && (!/^[a-z0-9._-]{1,64}$/i.test(input.firmwareLabel) || input.firmwareLabel.includes('..'))) throw new Error('Ongeldig firmwarelabel.');
    return runBpgen('bpgen:run', { ...input, outputDir, fakelibDir });
  } });
  register({
    name: 'webui:status', classification: 'read-only',
    handler: () => ({ running: true, port: Number(process.env.PORT || 6967), publicOrigin: process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '', localOnly: false }),
  });

  register({
    name: 'ftp:connect', classification: 'sensitive', input: 'FtpCredentials', validate: asObject,
    handler: async input => {
      const host = String(input.host || settings.get('ftp.host', '')).trim();
      if (!host || host.length > 253) throw new Error('Een geldig PS5-adres is vereist.');
      const ports = Array.isArray(input.ports) && input.ports.length ? input.ports : [input.port || settings.get('ftp.port', '21')];
      const user = String(input.user ?? settings.get('ftp.user', ''));
      const password = input.password || consoleProfiles.getSecret('ftpPassword');
      const failures = [];
      for (const rawPort of ports.slice(0, 8)) {
        const port = Number(rawPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
        try {
          await ftp.connect({ host, port, user, password });
          settings.set('ftp.host', host);
          settings.set('ftp.port', String(port));
          settings.set('ftp.ports', ports.map(String));
          settings.set('ftp.user', user);
          if (input.password) consoleProfiles.setSecret('ftpPassword', input.password);
          consoleProfiles.syncActiveFromLegacy();
          return { success: true, port };
        } catch (error) { failures.push(`${port}: ${error.code || error.message}`); }
      }
      throw new Error(`FTP-verbinding mislukt (${failures.join(', ') || 'geen geldige poort'}).`);
    },
  });
  register({ name: 'ftp:disconnect', classification: 'mutating', handler: async () => { await ftp.disconnect(); return { success: true }; } });
  register({ name: 'ftp:status', classification: 'read-only', handler: () => ({ connected: ftp.isConnected() }) });
  const performConsoleScan = async scanRoots => {
    const scanResult = await ftp.scanGames(progress => broadcast('ftp:progress', progress), scanRoots);
    const reconciliation = reconcileConsoleScan(db, scanResult, { consoleProfileId: consoleProfiles?.activeId?.() || 'legacy-console' });
    if (!reconciliation.applied) logger.warn(`[server-ftp] Scan reconcile skipped: ${reconciliation.reason}`);
    functional.metadata.queue(scanResult.games.map(game => game.game_id));
    return scanResult;
  };
  const runConsoleScan = async () => {
    const custom = (settings.get('remoteGamePaths', []) || []).map(item => item.path).filter(Boolean);
    return performConsoleScan(custom);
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
    const games = annotateRegionalVariants(db.listGames(input || {}))
      .map(game => ({ ...game, shadow_mount: operations.shadowMountForGame(game.game_id) }));
    functional.metadata.queue(games.map(game => game.game_id));
    return games;
  } });
  register({ name: 'library:titles:list', classification: 'read-only', handler: input => {
    const packet = db.listLibraryTitles(input || {});
    packet.items = annotateRegionalVariants(packet.items)
      .map(title => {
        const titleId = String(title.game_id || title.externalTitleId || title.gameId || '').toUpperCase();
        return { ...title, media: /^(?:CUSA|PPSA)\d{5}$/.test(titleId) ? mediaImports.list(titleId).items : [], shadow_mount: operations.shadowMountForGame(title.game_id) };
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
  register({ name: 'storage:inventory:list', classification: 'read-only', handler: input => {
    const { createStorageInventoryService } = require('../services/storage-inventory-service');
    return createStorageInventoryService({ db }).list(input || {});
  } });
  register({ name: 'storage:inventory:label', classification: 'mutating', validate: asObject, handler: input => {
    const { createStorageInventoryService } = require('../services/storage-inventory-service');
    return createStorageInventoryService({ db }).setFriendlyLabel(input);
  } });
  register({ name: 'storage:locator:list', classification: 'read-only', handler: input => {
    const { createStorageInventoryService } = require('../services/storage-inventory-service');
    return createStorageInventoryService({ db }).locateTitles(input || {});
  } });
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
    return createInstallDestinationService({ inventory: createStorageInventoryService({ db }), compatibility: compatibilityGuidance }).listDestinations(input || {});
  } });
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
    if (!packageSet) throw Object.assign(new Error('Packagevariant niet gevonden.'), { code: 'RECIPE_PACKAGE_SET' });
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
    if (!packageSet || packageSet.platform !== 'ps4') throw Object.assign(new Error('PS4 packageset niet gevonden.'), { code: 'PS4_RESTORE_PACKAGE_SET' });
    require('../services/ps4-pkg-installer-adapter').validateOrder(packageSet.components);
    const packageStatus = await operations.packageStatus();
    return { packageSet, orderedComponents: packageSet.components, installer: packageStatus.services.find(item => item.id === 'etahen-dpi') || null, confirmation: 'INSTALL PS4 PACKAGES', installed: false, postScanRequired: true };
  } });
  register({ name: 'ps4-packages:restore', classification: 'destructive', confirmation: 'INSTALL PS4 PACKAGES', validate: asObject, handler: async input => {
    const packageSet = createV3Repositories(db).packageSets.listByTitle(input.titleId).find(item => item.id === Number(input.packageSetId));
    if (!packageSet || packageSet.platform !== 'ps4') throw Object.assign(new Error('PS4 packageset niet gevonden.'), { code: 'PS4_RESTORE_PACKAGE_SET' });
    require('../services/ps4-pkg-installer-adapter').validateOrder(packageSet.components);
    const origin = String(process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '');
    const handoffs = [];
    for (const component of packageSet.components) {
      const filePath = component.metadata?.absolutePath;
      if (!filePath) throw Object.assign(new Error(`Lokaal PKG-pad ontbreekt voor ${component.componentId}.`), { code: 'PS4_RESTORE_ARTIFACT_PATH' });
      const exposed = await ps4PackageBackups.expose({ filePath, sha256: component.sha256, size: component.size, origin });
      const result = await operations.installPackageUrl({ url: exposed.url });
      handoffs.push({ componentId: component.componentId, type: component.type, sha256: component.sha256, handoffAccepted: result.handoffAccepted === true, installed: false, postScanRequired: true, expiresAt: exposed.expiresAt });
    }
    logger.audit('ps4-package-restore-handoff', { packageSetId: packageSet.id, titleId: input.titleId, components: handoffs.map(item => ({ componentId: item.componentId, sha256: item.sha256 })) });
    return { status: 'awaiting_post_scan', installed: false, postScanRequired: true, handoffs };
  } });
  register({ name: 'ps4-packages:restore-verify', classification: 'mutating', validate: asObject, handler: async input => {
    await runConsoleScan();
    const row = db.runQuery(`SELECT ci.install_state,ci.installed_version,ci.last_seen_at AS observed_at FROM console_installs ci JOIN titles t ON t.id=ci.title_id WHERE t.platform='ps4' AND t.title_id='${String(input.titleId || '').toUpperCase().replace(/'/g, "''")}' ORDER BY ci.last_seen_at DESC LIMIT 1`)[0];
    return row?.install_state === 'observed' ? { verified: true, installed: true, source: 'post-install-console-scan', evidence: row } : { verified: false, installed: false, source: 'post-install-console-scan', reason: 'console-install-not-observed' };
  } });
  register({ name: 'ps5-native-packages:builder-status', classification: 'read-only', handler: () => ps5NativePackageBuilder.probe() });
  register({ name: 'ps5-native-packages:inspect-backup', classification: 'read-only', validate: asObject, handler: input => ps5NativePackages.inspectBackup(input) });
  register({ name: 'ps5-native-packages:inspect-package', classification: 'read-only', validate: asObject, handler: input => ps5NativePackages.inspectPackage(input.filePath) });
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
    if (control.status !== 'ready' || !packageSet || packageSet.manifest?.controlProfile !== 'upstream-stock-9084c0e') throw Object.assign(new Error('De gepinde upstream control-PKG is niet gereed.'), { code: 'PS5_CONTROL_NOT_READY' });
    const operation = await ps5NativePackageInstalls.start({ packageSet, titleId: control.externalTitleId });
    logger.audit('ps5-upstream-control-install-started', { operationId: operation.id, packageSetId: packageSet.id, sha256: control.sha256, installed: false });
    return { ...operation, operationId: operation.id, controlProfile: packageSet.manifest.controlProfile, installed: false, postScanRequired: true };
  } });
  register({ name: 'ps5-native-packages:control-restore-verify', classification: 'mutating', validate: asObject, handler: async input => {
    if (!input.operationId) throw Object.assign(new Error('Een control-installatie-ID is vereist voor de onafhankelijke post-scan.'), { code: 'PS5_CONTROL_POST_SCAN_OPERATION' });
    const operation = ps5NativePackageInstalls.get(input.operationId);
    if (operation.status !== 'awaiting_post_scan' || operation.titleId !== 'PPSA99099') throw Object.assign(new Error('De upstream control-installatie is niet gereed voor de onafhankelijke post-scan.'), { code: 'PS5_CONTROL_POST_SCAN_STATE' });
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
    if (reference.status !== 'ready' || !packageSet || packageSet.manifest?.launchReferenceProfile !== 'websrv-launcher-1afd476') throw Object.assign(new Error('De gepinde websrv-launchreferentie is niet gereed.'), { code: 'PS5_LAUNCH_REFERENCE_NOT_READY' });
    const operation = await ps5NativePackageInstalls.start({ packageSet, titleId: reference.externalTitleId });
    logger.audit('ps5-launch-reference-install-started', { operationId: operation.id, packageSetId: packageSet.id, sha256: reference.sha256, installed: false, launchVerified: false });
    return { ...operation, operationId: operation.id, launchReferenceProfile: packageSet.manifest.launchReferenceProfile, installed: false, launchVerified: false, postScanRequired: true };
  } });
  register({ name: 'ps5-native-packages:launch-reference-restore-verify', classification: 'mutating', validate: asObject, handler: async input => {
    if (!input.operationId) throw Object.assign(new Error('Een launchreferentie-installatie-ID is vereist voor de onafhankelijke post-scan.'), { code: 'PS5_LAUNCH_REFERENCE_POST_SCAN_OPERATION' });
    const operation = ps5NativePackageInstalls.get(input.operationId);
    if (operation.status !== 'awaiting_post_scan' || operation.titleId !== 'FAKE00000') throw Object.assign(new Error('De launchreferentie-installatie is niet gereed voor de onafhankelijke post-scan.'), { code: 'PS5_LAUNCH_REFERENCE_POST_SCAN_STATE' });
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
  register({ name: 'ps5-native-packages:get', classification: 'read-only', validate: asObject, handler: input => ps5NativePackages.get(input.id) });
  register({ name: 'ps5-native-packages:run', classification: 'mutating', validate: asObject, handler: input => ps5NativePackages.start(input.id) });
  register({ name: 'ps5-native-packages:resume', classification: 'mutating', validate: asObject, handler: input => ps5NativePackages.resume(input.id) });
  register({ name: 'ps5-console-staging:probe', classification: 'read-only', handler: () => ps5ConsoleStaging.probe() });
  register({ name: 'ps5-console-staging:discover', classification: 'read-only', validate: asObject, handler: input => ps5ConsoleStaging.discover(input) });
  register({ name: 'ps5-console-staging:create', classification: 'mutating', validate: asObject, handler: input => ps5ConsoleStaging.create(input) });
  register({ name: 'ps5-console-staging:list', classification: 'read-only', handler: () => ps5ConsoleStaging.list() });
  register({ name: 'ps5-console-staging:get', classification: 'read-only', validate: asObject, handler: input => ps5ConsoleStaging.get(input.id) });
  register({ name: 'ps5-console-staging:run', classification: 'mutating', validate: asObject, handler: input => ps5ConsoleStaging.run(input.id) });
  register({ name: 'ps5-console-staging:resume', classification: 'mutating', validate: asObject, handler: input => ps5ConsoleStaging.resume(input.id) });
  register({ name: 'ps5-profile:inspect', classification: 'read-only', handler: () => ps5Profiles.inspect() });
  register({ name: 'ps5-profile:runtime-status', classification: 'read-only', handler: () => ps5ProfileRuntime.status() });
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
  register({ name: 'ps5-native-packages:restore-plan', classification: 'read-only', validate: asObject, handler: async input => {
    const packageSet = createV3Repositories(db).packageSets.listByTitle(input.titleId).find(item => item.id === Number(input.packageSetId));
    if (!packageSet || packageSet.platform !== 'ps5' || packageSet.manifest?.packageFormat?.container !== 'FIH') throw Object.assign(new Error('Geverifieerde PS5 FIH-packageset niet gevonden.'), { code: 'PS5_RESTORE_PACKAGE_SET' });
    if (['chimera-a8-distinct-control-v1', A8_DISTINCT_CONTROL.controlProfile, A10_TRANSITION_CONTROL.controlProfile].includes(packageSet.manifest?.controlProfile)) throw Object.assign(new Error('Deze Chimera-control vereist de afzonderlijke target-absent installatiegate.'), { code: 'PS5_A8_CONTROL_INSTALL_GATE_REQUIRED' });
    const orderedComponents = [...packageSet.components].sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    const readiness = await ps5NativePackageInstaller.preflightInstall({ components: orderedComponents });
    return { packageSet, orderedComponents, installer: readiness.engine, readiness, confirmation: 'INSTALL PS5 DEBUG PACKAGE', installed: false, postScanRequired: true, experimental: true };
  } });
  register({ name: 'ps5-native-packages:restore', classification: 'destructive', confirmation: 'INSTALL PS5 DEBUG PACKAGE', validate: asObject, handler: async input => {
    const packageSet = createV3Repositories(db).packageSets.listByTitle(input.titleId).find(item => item.id === Number(input.packageSetId));
    if (!packageSet || packageSet.platform !== 'ps5' || packageSet.manifest?.packageFormat?.container !== 'FIH') throw Object.assign(new Error('Geverifieerde PS5 FIH-packageset niet gevonden.'), { code: 'PS5_RESTORE_PACKAGE_SET' });
    if (['chimera-a8-distinct-control-v1', A8_DISTINCT_CONTROL.controlProfile, A10_TRANSITION_CONTROL.controlProfile].includes(packageSet.manifest?.controlProfile)) throw Object.assign(new Error('Deze Chimera-control vereist de afzonderlijke target-absent installatiegate.'), { code: 'PS5_A8_CONTROL_INSTALL_GATE_REQUIRED' });
    const operation = await ps5NativePackageInstalls.start({ packageSet, titleId: packageSet.manifest?.title?.titleId || packageSet.components[0]?.metadata?.titleId?.value });
    logger.audit('ps5-native-package-install-started', { operationId: operation.id, packageSetId: packageSet.id, titleId: input.titleId, components: operation.components.map(item => ({ componentId: item.componentId, sha256: item.sha256 })) });
    return { ...operation, operationId: operation.id, experimental: true };
  } });
  register({ name: 'ps5-native-packages:restore-status', classification: 'read-only', validate: asObject, handler: input => ps5NativePackageInstalls.get(input.operationId) });
  register({ name: 'ps5-native-packages:restore-list', classification: 'read-only', handler: () => ps5NativePackageInstalls.list() });
  register({ name: 'ps5-native-packages:a8-control-candidates', classification: 'read-only', handler: () => ps5FpkgControlCandidates.listCached() });
  register({ name: 'ps5-native-packages:restore-cancel', classification: 'destructive', confirmation: 'CANCEL PS5 PACKAGE INSTALL', validate: asObject, handler: input => ps5NativePackageInstalls.cancel(input.operationId) });
  register({ name: 'ps5-native-packages:restore-verify', classification: 'mutating', validate: asObject, handler: async input => {
    const pendingOperation = input.operationId ? ps5NativePackageInstalls.get(input.operationId) : null;
    if (pendingOperation && (pendingOperation.status !== 'awaiting_post_scan' || pendingOperation.titleId !== String(input.titleId || '').toUpperCase())) throw Object.assign(new Error('De PS5 .pkg-installatie is nog niet gereed voor de onafhankelijke post-scan.'), { code: 'PS5_PKG_POST_SCAN_STATE' });
    await runConsoleScan();
    const row = db.runQuery(`SELECT ci.install_state,ci.installed_version,ci.last_seen_at AS observed_at FROM console_installs ci JOIN titles t ON t.id=ci.title_id WHERE t.platform='ps5' AND t.title_id='${String(input.titleId || '').toUpperCase().replace(/'/g, "''")}' ORDER BY ci.last_seen_at DESC LIMIT 1`)[0];
    if (row?.install_state === 'observed' && (!pendingOperation || Number(row.observed_at || 0) >= Number(pendingOperation.providerCompletedAt || 0))) {
      const operation = input.operationId ? ps5NativePackageInstalls.markPostScan(input.operationId, { source: 'post-install-console-scan', ...row }) : null;
      return { verified: true, installed: true, launchVerified: false, productionRestorable: false, nextAction: 'launch-qualification-required', source: 'post-install-console-scan', evidence: row, operation };
    }
    return { verified: false, installed: false, launchVerified: false, productionRestorable: false, source: 'post-install-console-scan', reason: 'console-install-not-observed' };
  } });
  register({ name: 'ps5-native-packages:restore-launch-plan', classification: 'read-only', validate: asObject, handler: input => {
    const operation = ps5NativePackageInstalls.get(input.operationId);
    if (operation.titleId === P15_R2_TITLE_ID) throw Object.assign(new Error('PPSA99099 vereist de afzonderlijke P15-R2 integriteits-, runtime-, observer- en foregroundgate.'), { code: 'P15_R2_GATE_REQUIRED' });
    if (operation.status !== 'installed_observed') throw Object.assign(new Error('De PS5 restore is niet gereed voor launch qualification.'), { code: 'PS5_FPKG_LAUNCH_STATE' });
    return { operationId: operation.id, titleId: operation.titleId, packageSetId: operation.packageSetId, packageIdentitySha256: operation.packageIdentitySha256, confirmation: `LAUNCH VERIFY ${operation.titleId}`, launchVerified: false, productionRestorable: false };
  } });
  register({ name: 'ps5-native-packages:restore-launch', classification: 'destructive', confirmation: input => `LAUNCH VERIFY ${ps5NativePackageInstalls.get(input?.operationId).titleId}`, validate: asObject, handler: async input => {
    if (ps5NativePackageInstalls.get(input?.operationId).titleId === P15_R2_TITLE_ID) throw Object.assign(new Error('PPSA99099 mag uitsluitend via de P15-R2 one-run gate worden gestart.'), { code: 'P15_R2_GATE_REQUIRED' });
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
      throw Object.assign(new Error('Een exacte PS5-operation-ID is vereist.'), { code: 'PS5_FPKG_LAUNCH_EVIDENCE_INPUT' });
    }
    return ps5NativePackageInstalls.retainedLaunchEvidence(input.operationId);
  } });
  register({ name: 'local:scan-status', classification: 'read-only', handler: () => scanState });
  register({ name: 'db:backups:list', classification: 'read-only', handler: input => db.listBackups(input || null) });
  register({ name: 'db:firmware:labels', classification: 'read-only', handler: () => db.listFirmwareLabels() });
  register({ name: 'db:backups:upsert', classification: 'mutating', validate: asObject, handler: input => {
    const gameId = String(input.game_id || '').toUpperCase();
    if (!/^(CUSA|PPSA)\d{5}$/.test(gameId)) throw new Error('Een geldige CUSA- of PPSA-ID is vereist.');
    const backupPath = resolveAllowedPath(String(input.backup_path || ''), allowedRoots(), { fallbackRoot: paths.root });
    const stat = fs.statSync(backupPath);
    db.upsertGameMinimal(gameId);
    db.upsertBackup({ game_id: gameId, backup_path: backupPath, size: stat.isFile() ? stat.size : 0, backup_type: stat.isDirectory() ? 'folder' : (path.extname(backupPath).slice(1) || 'file'), source: 'local' });
    return { success: true };
  } });
  register({ name: 'local:scan-backups', classification: 'mutating', validate: asObject, handler: input => runLocalLibraryScan({ refreshSizes: input.refreshSizes !== false, origin: 'manual' }) });
  register({ name: 'library:evidence:override', classification: 'mutating', validate: asObject, handler: input => db.recordSemanticEvidence(input) });
  register({ name: 'library:evidence:list', classification: 'read-only', validate: asObject, handler: input => db.listSemanticEvidence(input) });
  register({ name: 'library:legacy-diagnostics', classification: 'read-only', handler: () => db.getLegacySemanticDiagnostics() });
  register({
    name: 'db:query', classification: 'read-only', validate: asObject,
    handler: input => {
      const sql = String(input.sql || '').trim();
      if (!/^(select|pragma|with\s)/i.test(sql) || /;\s*\S/.test(sql)) throw new Error('Alleen één read-only SELECT, WITH of PRAGMA is toegestaan.');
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
    if (!['games', 'backups', 'game_hashes'].includes(table)) throw new Error('Ongeldige exporttabel.');
    return cacheDownload(db.exportCsv(table), `chimera_${table}_${Date.now()}.csv`);
  } });

  const ensureFtp = () => {
    if (!ftp.isConnected() && !ftp.hasCredentials()) throw new Error('Maak eerst verbinding met de PS5 via FTP.');
  };
  const gameId = value => {
    const id = String(value || '').trim().toUpperCase();
    if (!/^(CUSA|PPSA)\d{5}$/.test(id)) throw new Error('Een geldige CUSA- of PPSA-ID is vereist.');
    return id;
  };
  const remotePath = value => {
    const remote = path.posix.normalize(String(value || '').trim().replace(/\\/g, '/'));
    if (!remote.startsWith('/') || remote.includes('\0') || remote === '/') throw new Error('Een geldig absoluut PS5-pad is vereist.');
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
    const startAt = fs.existsSync(destination) ? fs.statSync(destination).size : 0;
    await client.downloadFile(source, destination, info => { throwIfCancelled(); progress({ ...info, bytesOverall: startAt + Number(info.bytesOverall || info.bytes || 0) }); }, startAt);
    const stat = await fs.promises.stat(destination);
    db.upsertBackup({ game_id: id, backup_path: destination, size: stat.size, backup_type: path.extname(destination).slice(1) || 'bestand' });
    return { localPath: destination };
  });
  transfer.registerExecutor('ftp-download-folder', descriptor => async ({ client, progress, throwIfCancelled }) => {
    const id = gameId(descriptor.gameId);
    const source = remotePath(descriptor.source);
    const destination = resolveAllowedPath(String(descriptor.destination || ''), allowedRoots(), { fallbackRoot: paths.root });
    fs.mkdirSync(destination, { recursive: true });
    await client.downloadDirectory(source, destination, info => { throwIfCancelled(); progress(info); });
    db.upsertBackup({ game_id: id, backup_path: destination, size: await directorySize(destination), backup_type: 'folder' });
    return { localPath: destination };
  });
  transfer.registerExecutor('ftp-upload-path', descriptor => async ({ client, progress, throwIfCancelled }) => {
    const source = resolveAllowedPath(String(descriptor.source || ''), allowedRoots(), { fallbackRoot: paths.root });
    const destination = remotePath(descriptor.destination);
    const stat = fs.statSync(source);
    const onProgress = info => { throwIfCancelled(); progress(info); };
    if (stat.isDirectory()) await client.uploadDirectory(source, destination, onProgress);
    else await client.uploadFile(source, destination, onProgress);
    if (descriptor.gameId) {
      const id = gameId(descriptor.gameId);
      if (descriptor.porkFolderName) db.setGamePorked(id, String(descriptor.porkFolderName).slice(0, 255));
      if (descriptor.porkFolderName || descriptor.storeFtpPath) {
        db.updateGame(id, { ftp_path: destination });
      }
    }
    return { success: true, remotePath: destination };
  });
  transfer.registerExecutor('ezremote-download', descriptor => async ({ progress }) => {
    const source = ecosystem.listRemoteSources().find(item => item.id === String(descriptor.sourceId || ''));
    if (!source || source.enabled === false) throw new Error('De opgeslagen ezRemote-bron bestaat niet meer of is uitgeschakeld.');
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
  const queueTransfer = (type, options, runner) => {
    ensureFtp();
    const queued = transfer.enqueue(type, options, runner);
    queued.promise.catch(error => logger.warn(`[Transfer] ${options.label} gestopt: ${error.message}`));
    return queued;
  };

  register({ name: 'transfer:state', classification: 'read-only', handler: () => transfer.state() });
  register({ name: 'transfer:pause', classification: 'mutating', handler: () => { transfer.pause(); return { success: true }; } });
  register({ name: 'transfer:resume', classification: 'mutating', handler: () => { transfer.resume(); return { success: true }; } });
  register({ name: 'transfer:cancel', classification: 'mutating', validate: asObject, handler: input => ({ success: transfer.cancel(input.id) }) });
  register({ name: 'transfer:clear-done', classification: 'mutating', handler: () => { transfer.clearDone(); return { success: true }; } });
  register({ name: 'transfer:set-concurrent', classification: 'mutating', validate: asObject, handler: input => ({ success: true, maxConcurrent: transfer.setConcurrent(input.n) }) });
  register({ name: 'transfer:retry', classification: 'mutating', validate: asObject, handler: input => ({ success: transfer.retry(input.id) }) });
  register({ name: 'transfer:set-policy', classification: 'sensitive', validate: asObject, handler: input => ({ success: true, policy: transfer.setPolicy(input) }) });

  register({ name: 'ezremote:status', classification: 'read-only', handler: () => ezRemote.probe() });
  register({ name: 'ezremote:downloads', classification: 'read-only', handler: () => ezRemote.downloads() });
  register({
    name: 'ezremote:download', classification: 'mutating', input: 'EzRemoteDownload', validate: asObject,
    handler: input => {
      const sourceId = String(input.sourceId || '');
      const source = ecosystem.listRemoteSources().find(item => item.id === sourceId);
      if (!source || source.enabled === false) throw new Error('Kies een actieve opgeslagen remote bron.');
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

  register({ name: 'ftp:find-game', classification: 'read-only', validate: asObject, handler: async input => {
    ensureFtp();
    const id = gameId(input.game_id);
    const stored = db.getGame(id)?.ftp_path;
    if (stored) return stored;
    const custom = (settings.get('remoteGamePaths', []) || []).map(item => item.path).filter(Boolean);
    for (const rawRoot of (custom.length ? custom : ['/mnt/sandbox/pfsmnt/', '/user/app/', '/mnt/data/app/'])) {
      const root = String(rawRoot).replace(/\/+$/, '') + '/';
      try {
        const match = (await ftp.listDir(root)).find(entry => entry.isDir && String(entry.name).toUpperCase().startsWith(id));
        if (match) return `${root}${match.name}`;
      } catch (error) { logger.info(`[FTP] ${root} overslaan: ${error.message}`); }
    }
    return null;
  } });
  register({ name: 'ftp:delete-game', classification: 'destructive', confirmation: 'VERWIJDER VAN PS5', validate: asObject, handler: async input => {
    ensureFtp();
    const id = gameId(input.game_id);
    const game = db.getGame(id);
    if (!game?.ftp_path) throw new Error('Voor dit spel is geen PS5-pad opgeslagen.');
    await ftp.removeDir(remotePath(game.ftp_path));
    db.markConsoleInstallAbsent(id, game.ftp_path);
    db.updateGame(id, { ftp_path: '' });
    return { success: true };
  } });
  register({ name: 'ftp:download', classification: 'mutating', validate: asObject, handler: input => {
    const id = gameId(input.game_id);
    const source = remotePath(input.remotePath);
    const destination = path.join(transferBackupRoot(), id, path.posix.basename(source));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const { jobId } = queueTransfer('download', { label: `Download ${id}/${path.basename(destination)}`, gameId: id, localPath: destination, remotePath: source, idempotencyKey: `ftp-download:${id}:${source}:${destination}`, provenance: 'ftp:download', descriptor: { kind: 'ftp-download-file', gameId: id, source, destination } }, async ({ client, progress, throwIfCancelled }) => {
      const startAt = fs.existsSync(destination) ? fs.statSync(destination).size : 0;
      await client.downloadFile(source, destination, info => { throwIfCancelled(); progress({ ...info, bytesOverall: startAt + Number(info.bytesOverall || info.bytes || 0) }); }, startAt);
      const stat = await fs.promises.stat(destination);
      db.upsertBackup({ game_id: id, backup_path: destination, size: stat.size, backup_type: path.extname(destination).slice(1) || 'bestand' });
      return { localPath: destination };
    });
    return { success: true, jobId };
  } });
  register({ name: 'ftp:download-folder', classification: 'mutating', validate: asObject, handler: input => {
    const id = gameId(input.game_id);
    const game = db.getGame(id);
    if (!game?.ftp_path) throw new Error('Voor dit spel is geen PS5-pad opgeslagen. Voer eerst een scan uit.');
    const source = remotePath(game.ftp_path);
    const destination = path.join(transferBackupRoot(), path.posix.basename(source));
    const { jobId } = queueTransfer('download-folder', { label: `Backup ${id} ← PS5`, gameId: id, localPath: destination, remotePath: source, idempotencyKey: `ftp-download-folder:${id}:${source}:${destination}`, provenance: 'ftp:download-folder', descriptor: { kind: 'ftp-download-folder', gameId: id, source, destination } }, async ({ client, progress, throwIfCancelled }) => {
      fs.mkdirSync(destination, { recursive: true });
      await client.downloadDirectory(source, destination, info => { throwIfCancelled(); progress(info); });
      db.upsertBackup({ game_id: id, backup_path: destination, size: await directorySize(destination), backup_type: 'folder' });
      return { localPath: destination };
    });
    return { success: true, jobId };
  } });
  register({ name: 'ftp:upload', classification: 'mutating', validate: asObject, handler: input => {
    const source = resolveAllowedPath(String(input.localPath || ''), allowedRoots(), { fallbackRoot: paths.root });
    const destination = remotePath(input.remotePath);
    const stat = fs.statSync(source);
    const { jobId } = queueTransfer('upload', { label: `Upload ${path.basename(source)}`, localPath: source, remotePath: destination, idempotencyKey: `ftp-upload:${source}:${destination}`, provenance: 'ftp:upload', descriptor: { kind: 'ftp-upload-path', source, destination } }, async ({ client, progress, throwIfCancelled }) => {
      const onProgress = info => { throwIfCancelled(); progress(info); };
      if (stat.isDirectory()) await client.uploadDirectory(source, destination, onProgress);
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
    if (!fs.statSync(folder).isDirectory()) throw new Error('De Backpork-locatie is geen map.');
    const found = [];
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
        } catch (error) { logger.warn(`[Backporks] ${entry.name} overslaan: ${error.message}`); }
      }
      const keep = new Set(found);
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
    if (!source) throw new Error(`Geen Backpork-map voor ${id} gevonden in ${sourceRoot}.`);
    const destination = remotePath(db.getGame(id)?.ftp_path || `/mnt/sandbox/pfsmnt/${id}-app0`);
    return queueTransfer('pork', { label: `Pork ${id} (${folderName})`, gameId: id, localPath: source, remotePath: destination, idempotencyKey: `ftp-pork:${id}:${source}:${destination}`, provenance: 'backporks:pork', descriptor: { kind: 'ftp-upload-path', source, destination, gameId: id, porkFolderName: folderName } }, async ({ client, progress, throwIfCancelled }) => {
      await client.uploadDirectory(source, destination, info => { throwIfCancelled(); progress(info); });
      db.setGamePorked(id, folderName);
      db.updateGame(id, { ftp_path: destination });
      return { success: true, remotePath: destination };
    });
  };

  register({ name: 'backporks:list', classification: 'read-only', handler: () => db.listBackporkFolders() });
  register({ name: 'backporks:add', classification: 'mutating', validate: asObject, handler: async input => {
    const folder = resolveAllowedPath(String(input.path || ''), allowedRoots(), { fallbackRoot: paths.root });
    const name = String(input.name || path.basename(folder)).trim();
    if (!name) throw new Error('Geef de firmwaremap een naam.');
    db.addBackporkFolder(name, folder);
    const found = await scanBackporkFolder(folder, name);
    return { success: true, count: found.length };
  } });
  register({ name: 'backporks:add-root', classification: 'mutating', validate: asObject, handler: async input => {
    const root = resolveAllowedPath(String(input.rootPath || '/game-backups'), allowedRoots(), { fallbackRoot: paths.root });
    const folders = (await fs.promises.readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory() && isFirmwareFolder(entry.name));
    if (!folders.length) throw new Error('Geen firmwaremappen gevonden; verwacht bijvoorbeeld 4.xx, 7.xx of 11.50.0.');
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
    if (!/^\d+\.\d+\.\d+$/.test(name)) throw new Error('Firmwareversie moet het formaat x.x.x volgen.');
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
    if (!folder) throw new Error('Backpork-map niet gevonden.');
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
      destination = createInstallDestinationService({ inventory: createStorageInventoryService({ db }) })
        .resolveForExecution({ volumeId: input.destinationVolumeId, requiredBytes, titleId: id }).suggestedRemotePath;
    } else if (input.expertRawPath === true) {
      destination = remotePath(input.remotePath);
    } else {
      throw new Error('Select a semantic destination volume. Raw paths require Expert mode.');
    }
    const queued = queueTransfer('upload', { label: `Install ${path.basename(source)}`, gameId: id, localPath: source, remotePath: destination, idempotencyKey: `ftp-install:${id}:${source}:${destination}`, provenance: 'ftp:install-pfs', descriptor: { kind: 'ftp-upload-path', source, destination, gameId: id, storeFtpPath: true } }, async ({ client, progress, throwIfCancelled }) => {
      const onProgress = info => { throwIfCancelled(); progress(info); };
      if (stat.isDirectory()) await client.uploadDirectory(source, destination, onProgress);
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
  const collectHashFiles = root => {
    const files = [];
    const pending = [root];
    while (pending.length) {
      const current = pending.pop();
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) pending.push(full);
        else if (entry.isFile()) files.push(full);
        if (files.length > 100000) throw new Error('Map bevat te veel bestanden om veilig in één keer te hashen.');
      }
    }
    return files;
  };
  const computeHashes = async (rawPath, id, event = 'hash:progress') => {
    const source = resolveAllowedPath(String(rawPath || ''), allowedRoots(), { fallbackRoot: paths.root });
    const stat = fs.statSync(source);
    const files = stat.isDirectory() ? collectHashFiles(source) : [source];
    const sizes = files.map(file => fs.statSync(file).size);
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
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Ongeldige SHA-256-hash.');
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
  register({ name: 'hash:import-community', classification: 'mutating', maxBodyBytes: 16 * 1024 * 1024, validate: asObject, handler: input => {
    const buffer = Buffer.isBuffer(input.data) ? input.data : (input.data?.type === 'Buffer' ? Buffer.from(input.data.data) : null);
    if (!buffer || buffer.length > 10 * 1024 * 1024) throw new Error('Selecteer een geldige community-hashlijst (maximaal 10 MB).');
    const parsed = JSON.parse(buffer.toString('utf8'));
    if (!Array.isArray(parsed.hashes) || parsed.hashes.some(item => !/^[a-f0-9]{64}$/i.test(String(item.file_hash || '')))) throw new Error('Ongeldig formaat; verwacht { hashes: [...] } met SHA-256-hashes.');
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
    if (!fs.statSync(folder).isDirectory()) throw new Error('PFS-bibliotheekpad is geen map.');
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
  register({ name: 'pfsripper:export-copy', classification: 'mutating', validate: asObject, handler: input => {
    const source = resolveAllowedPath(String(input.path || ''), allowedRoots(), { fallbackRoot: paths.root });
    if (!fs.statSync(source).isFile()) throw new Error('PFS-bron is geen bestand.');
    const exportRoot = resolveAllowedPath('/export', allowedRoots(), { fallbackRoot: paths.root });
    const destination = path.join(exportRoot, path.basename(source));
    fs.copyFileSync(source, destination);
    return { ok: true, dest: destination };
  } });
  register({ name: 'pfsripper:export-ftp', classification: 'mutating', validate: asObject, handler: async input => {
    if (!ftp.isConnected() && !ftp.hasCredentials()) throw new Error('Maak eerst verbinding met de PS5 via FTP.');
    const source = resolveAllowedPath(String(input.path || ''), allowedRoots(), { fallbackRoot: paths.root });
    if (!fs.statSync(source).isFile()) throw new Error('PFS-bron is geen bestand.');
    const remoteDir = String(input.remoteDir || '/data').replace(/\/+$/, '');
    const remotePath = `${remoteDir}/${path.basename(source)}`;
    await ftp.uploadFile(source, remotePath, progress => broadcast('transfer:job-update', { label: path.basename(source), direction: 'upload', ...progress }));
    return { ok: true, remotePath };
  } });
  register({ name: 'pfsripper:reveal', classification: 'read-only', validate: asObject, handler: input => ({ ok: true, path: resolveAllowedPath(String(input.path || ''), allowedRoots(), { fallbackRoot: paths.root }) }) });
  const psnotifyHistory = () => settings.get('psnotify.history', []) || [];
  const sendNotification = async ({ message, subMessage = '' }) => {
    const host = String(settings.get('ftp.host', '') || '').trim();
    if (!host) throw new Error('Configureer eerst het IP-adres van je PS5.');
    const text = String(message || '').trim();
    const detail = String(subMessage || '').trim();
    if (!text || text.length > 512 || detail.length > 512) throw new Error('Notificaties moeten 1–512 tekens lang zijn.');
    const port = Number(settings.get('psnotify.port', 6969));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Ongeldige PSNotify-poort.');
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
    if (!ftp.isConnected() && !ftp.hasCredentials()) throw new Error('Maak eerst verbinding met de PS5 via FTP.');
    const localPath = path.join(appRoot, 'build', 'garlic', 'customPSNotify.js');
    if (!fs.existsSync(localPath)) throw new Error('customPSNotify.js ontbreekt in de build.');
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
    if (!remote.startsWith('/') || remote.includes('..') || /[\0\r\n]/.test(remote)) throw new Error('Ongeldig ELF Arsenal-pad.');
    return remote;
  };
  register({ name: 'ea:download', classification: 'read-only', validate: asObject, handler: async input => {
    const remote = validEaPath(input.path);
    const response = await elfArsenal.request(`/api/fs/download?path=${q(remote)}`, { timeoutMs: 5 * 60 * 1000, expectJson: false });
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > 64 * 1024 * 1024) throw new Error('ELF Arsenal-download is groter dan 64 MB.');
    return cacheDownload(buffer, String(input.filename || path.basename(remote) || 'elf-arsenal-download.bin'));
  } });
  register({ name: 'ea:upload', classification: 'sensitive', maxBodyBytes: 72 * 1024 * 1024, validate: asObject, handler: async input => {
    const remote = validEaPath(input.remotePath);
    const buffer = Buffer.isBuffer(input.data) ? input.data : (input.data?.type === 'Buffer' ? Buffer.from(input.data.data) : null);
    if (!buffer || !buffer.length || buffer.length > 48 * 1024 * 1024) throw new Error('Selecteer een bestand van maximaal 48 MB.');
    await elfArsenal.request(`/api/fs/upload?path=${q(remote)}`, { method: 'POST', body: buffer, timeoutMs: 5 * 60 * 1000, expectJson: false });
    return { ok: true, remotePath: remote, bytes: buffer.length };
  } });

  // Chimera Hub: a safe control plane for official PS4/PS5 ecosystem tools.
  register({ name: 'ecosystem:overview', classification: 'read-only', handler: () => ecosystem.overview() });
  register({ name: 'ecosystem:services', classification: 'read-only', handler: () => ecosystem.serviceStatus() });
  register({ name: 'ecosystem:components:list', classification: 'read-only', handler: () => ecosystem.listComponents() });
  register({ name: 'ecosystem:components:refresh', classification: 'mutating', validate: input => input == null ? {} : asObject(input), handler: input => ecosystem.refreshComponents(input) });
  register({ name: 'ecosystem:inventory', classification: 'read-only', handler: () => intelligence.componentInventory() });
  register({ name: 'ecosystem:capability-graph', classification: 'read-only', handler: () => capabilityGraph.capture() });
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
  register({ name: 'ecosystem:payload-runtime:install', classification: 'sensitive', validate: asObject, handler: input => payloadRuntime.installUpdate(input) });
  const beaconArtifact = async () => {
    const localPath = path.join(appRoot, 'build', 'payloads', 'chimera-beacon.elf');
    const built = fs.existsSync(localPath) && fs.statSync(localPath).isFile() && fs.statSync(localPath).size > 0;
    const originValue = String(process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '').replace(/\/$/, '');
    const publicUrl = built && /^https:\/\/[^/]+$/i.test(originValue) ? `${originValue}/payloads/chimera-beacon.elf` : '';
    return {
      built, version: '0.2.0', filename: 'chimera-beacon.elf', bytes: built ? fs.statSync(localPath).size : 0,
      sha256: built ? await hashFile(localPath) : null, publicUrl,
      source: 'payloads/chimera-beacon', port: 9234, protocol: 'CHIMERA_DISCOVER/2 + legacy detection /1',
      capabilities: ['identity', 'temperature', 'uptime', 'memory', 'volumes', 'errors'],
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
  register({ name: 'ecosystem:health:latest', classification: 'read-only', handler: () => ({ report: intelligence.latestHealth(), options: intelligence.healthOptions() }) });
  register({ name: 'ecosystem:health:run', classification: 'mutating', validate: input => input == null ? {} : asObject(input), handler: input => intelligence.runHealth({ persist: true, notify: Boolean(input.notify) }) });
  register({ name: 'ecosystem:health:history', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => intelligence.healthHistory(input) });
  register({ name: 'ecosystem:health:acknowledge', classification: 'mutating', validate: asObject, handler: input => intelligence.acknowledgeAlert(input) });
  register({ name: 'ecosystem:health:options', classification: 'sensitive', validate: asObject, handler: input => intelligence.setHealthOptions(input) });
  register({ name: 'ecosystem:activity', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => intelligence.activityHistory(input) });
  register({ name: 'ecosystem:websrv:discover', classification: 'read-only', handler: () => intelligence.discoverWebsrv() });
  register({ name: 'ecosystem:websrv:files', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => ecosystem.websrvFsList(input) });
  register({ name: 'ecosystem:websrv:download', classification: 'read-only', validate: asObject, handler: input => ecosystem.websrvFsDownload(input) });
  register({ name: 'ecosystem:websrv:smb', classification: 'read-only', validate: asObject, handler: input => ecosystem.websrvSmbList(input) });
  register({ name: 'ecosystem:websrv:smb-download', classification: 'read-only', validate: asObject, handler: input => ecosystem.websrvSmbDownload(input) });
  register({ name: 'ecosystem:live-session', classification: 'read-only', handler: () => liveSession.query() });
  register({ name: 'remote-play:status', classification: 'read-only', handler: () => remotePlay.status() });
  register({ name: 'remote-play:companion', classification: 'read-only', handler: () => remotePlay.companion() });
  register({ name: 'remote-play:profile-export', classification: 'read-only', handler: () => cacheDownload(remotePlay.exportProfile(), 'chimera-remote-play-profile.json') });
  register({ name: 'remote-play:profile-save', classification: 'sensitive', validate: asObject, handler: input => remotePlay.saveProfile(input) });
  register({ name: 'remote-play:discover', classification: 'read-only', handler: () => remotePlay.discover() });
  register({ name: 'remote-play:wake', classification: 'destructive', confirmation: 'WEK PS5', validate: asObject, handler: () => remotePlay.wake() });
  register({ name: 'remote-play:start', classification: 'destructive', confirmation: 'START REMOTE PLAY', validate: asObject, handler: input => remotePlay.startSession(input) });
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
  register({ name: 'ecosystem:linux-lab', classification: 'read-only', handler: () => ecosystem.linuxLab() });

  register({ name: 'ecosystem:sources:list', classification: 'read-only', handler: () => ecosystem.listRemoteSources() });
  register({ name: 'ecosystem:sources:save', classification: 'sensitive', validate: asObject, handler: input => { const result = ecosystem.saveRemoteSource(input); intelligence.recordActivity('sources', 'Remote bron opgeslagen', String(input.label || input.host || '').slice(0, 160)); return result; } });
  register({ name: 'ecosystem:sources:remove', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => { const result = ecosystem.removeRemoteSource(input); intelligence.recordActivity('sources', 'Remote bron verwijderd', '', { sourceId: String(input.id || '') }); return result; } });
  register({ name: 'ecosystem:sources:test', classification: 'read-only', validate: asObject, handler: input => ecosystem.testRemoteSource(input) });
  register({ name: 'ecosystem:sources:webuis', classification: 'read-only', handler: () => ecosystem.remoteWebUis() });

  register({ name: 'ecosystem:plugins:list', classification: 'read-only', handler: () => ecosystem.listPlugins() });
  register({ name: 'ecosystem:plugins:scan', classification: 'mutating', handler: () => ecosystem.scanPlugins() });
  register({ name: 'ecosystem:plugins:inspect', classification: 'read-only', validate: asObject, handler: input => ecosystem.inspectPlugin(input) });
  register({ name: 'ecosystem:plugins:toggle', classification: 'destructive', confirmation: 'WIJZIG PLUGIN', validate: asObject, handler: async input => { const result = await ecosystem.togglePlugin(input); intelligence.recordActivity('plugins', input.enabled ? 'Plugin ingeschakeld' : 'Plugin uitgeschakeld', '', { pluginId: String(input.id || '') }); return result; } });
  register({ name: 'ecosystem:plugins:install', classification: 'destructive', confirmation: 'INSTALL PLUGIN', maxBodyBytes: 72 * 1024 * 1024, validate: asObject, handler: async input => {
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
  register({ name: 'ecosystem:saves:download', classification: 'read-only', validate: asObject, handler: input => ecosystem.downloadSaveSnapshot(input) });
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
  register({ name: 'ecosystem:timeline:import', classification: 'read-only', handler: () => ecosystem.importConsoleLogs() });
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
      if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error('Recovery-archief bestaat niet of is geen bestand.');
      if (path.extname(source).toLowerCase() !== '.zip') throw new Error('Recovery-import vereist een .zip-archief.');
      const stat = fs.statSync(source);
      if (stat.size > 256 * 1024 * 1024) throw new Error('Recovery-archief is groter dan 256 MB.');
      return operations.importSnapshot(fs.readFileSync(source));
    },
  });
  register({ name: 'recovery:export', classification: 'read-only', validate: asObject, handler: async input => cacheDownload(await operations.exportSnapshot(String(input.id || '')), `chimera-recovery-${String(input.id || 'snapshot')}.zip`) });
  register({ name: 'recovery:restore', classification: 'destructive', confirmation: 'HERSTEL', validate: asObject, handler: input => operations.restoreSnapshot({ id: String(input.id || ''), restoreRemote: input.restoreRemote !== false }) });
  register({ name: 'recovery:delete', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => ({ ok: operations.deleteSnapshot(String(input.id || '')) }) });

  register({ name: 'storage:audit', classification: 'mutating', handler: () => operations.auditStorage() });
  register({ name: 'storage:status', classification: 'read-only', handler: () => operations.latestStorageAudit() });
  register({ name: 'compatibility:get', classification: 'read-only', handler: () => operations.getProfile() });
  register({ name: 'compatibility:set', classification: 'sensitive', validate: asObject, handler: input => operations.setProfile(input) });
  register({ name: 'compatibility:guidance', classification: 'read-only', validate: asObject, handler: input => compatibilityGuidance.evaluate(input) });

  register({ name: 'shadowmount:status', classification: 'read-only', handler: () => operations.shadowMountStatus() });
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
  register({ name: 'game-updates:cancel', classification: 'mutating', validate: asObject, handler: input => gameUpdates.cancelJob(input) });
  register({ name: 'game-updates:stage', classification: 'sensitive', validate: asObject, handler: input => gameUpdates.stageToConsole(input) });
  register({ name: 'game-updates:https-handoff', classification: 'sensitive', validate: asObject, handler: input => gameUpdates.preparePackageHandoff(input) });
  register({ name: 'game-updates:delete', classification: 'destructive', confirmation: 'VERWIJDER', validate: asObject, handler: input => gameUpdates.deleteJob(input) });

  register({ name: 'diagnostics:summary', classification: 'read-only', handler: () => operations.diagnosticsSummary() });
  register({ name: 'diagnostics:logs', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => operations.diagnosticsLogs(input.limit) });
  register({ name: 'diagnostics:export', classification: 'read-only', handler: async () => cacheDownload(await operations.exportDiagnostics(), `chimera-diagnostics-${new Date().toISOString().slice(0, 10)}.zip`) });

  register({ name: 'audit:query', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => auditLogs.query(input) });
  register({ name: 'audit:health', classification: 'read-only', handler: () => auditLogs.health() });
  register({ name: 'audit:export', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => cacheDownload(auditLogs.exportAudit(input), `chimera-audit-${new Date().toISOString().slice(0, 10)}.json`) });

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
    if (!data?.meta?.code || !data?.meta?.name || !data.strings || typeof data.strings !== 'object' || Array.isArray(data.strings)) throw new Error('Ongeldig taalbestand.');
    return data;
  };
  register({
    name: 'lang:list', classification: 'read-only',
    handler: () => {
      const byCode = new Map();
      for (const name of languageFiles(bundledLanguageDir)) {
        const data = readLanguage(path.join(bundledLanguageDir, name));
        byCode.set(data.meta.code, { code: data.meta.code, name: data.meta.name, source: 'bundled' });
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
      if (typeof code !== 'string' || !/^[a-z]{2,8}(-[A-Za-z]{2,4})?$/.test(code)) throw new Error('Ongeldige taalcode.');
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
    if (!buffer || !buffer.length || buffer.length > 1024 * 1024) throw new Error('Selecteer een taalbestand van maximaal 1 MB.');
    const data = JSON.parse(buffer.toString('utf8'));
    if (!data?.meta?.code || !/^[a-z]{2,8}(?:-[A-Za-z]{2,4})?$/.test(data.meta.code)) throw new Error('Het taalbestand bevat geen geldige meta.code.');
    if (!data?.meta?.name || typeof data.meta.name !== 'string' || !data.strings || typeof data.strings !== 'object' || Array.isArray(data.strings)) throw new Error('Het taalbestand mist meta.name of strings.');
    fs.writeFileSync(path.join(importedLanguageDir, `${data.meta.code}.json`), JSON.stringify(data, null, 2), { mode: 0o640 });
    return { ok: true, code: data.meta.code, name: data.meta.name };
  } });

  registry.maintenance = {
    scanLibraries: options => runLocalLibraryScan({ ...options, origin: options?.origin || 'scheduled' }),
    refreshMetadata: options => functional.metadata.queueDue(options),
    syncPayloads: options => functional.payloadCatalog.sync(options || {}),
    seedPayloadSources: () => functional.payloadCatalog.seed(),
    startOperations: () => operations.start(),
    stopOperations: () => { operations.stop(); ecosystem.stop(); ps5Klog.stop('server-stop'); },
    status: () => ({ scan: scanState, metadata: functional.metadata.status(), payloads: functional.payloadCatalog.snapshot(), health: intelligence.latestHealth(), operations: operations.status() }),
  };
  registry.remotePlay = { prefix: '/api/remote-play-worker/v1', handleWorkerRequest: (pathname, body) => remotePlay.handleWorkerRequest(pathname, body) };
  registry.gameUpdates = { resolvePackageHandoff: pathname => gameUpdates.resolvePackageHandoff(pathname) };
  return registry;
}

module.exports = { createRegistry };
