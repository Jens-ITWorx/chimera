'use strict';

const { createConsoleCapabilityGraphService } = require('../services/console-capability-graph-service');
const { createCommunityRuntimeProvidersService } = require('../services/community-runtime-providers-service');
const { createPackageInstallerRouterService } = require('../services/package-installer-router-service');
const { createEtaHenDpiV2PackageInstaller } = require('../services/etahen-dpi-v2-package-installer');
const { createStorageInventoryService } = require('../services/storage-inventory-service');
const { createAppDumperService } = require('../services/app-dumper-service');
const { createHearBridgeService } = require('../services/hearbridge-service');
const path = require('node:path');
const { resolveFpkgScenePipeline } = require('../services/ps5-fpkg-scene-pipeline');
const { RELEASES, UPSTREAM_OBSERVED_AT, UPSTREAM_OBSERVATIONS, FIRMWARE_ADVISORIES, resolveCommunityCapabilities } = require('../services/community-capability-registry');
const {
  FPKG_LAUNCH_REFERENCE,
  PKG_MANAGER_REFERENCE,
  PHU_TROPHY_REFERENCE,
  assessFpkgCommunityReference,
  assessPkgManagerReference,
  assessPhuTrophyReference,
} = require('../services/ps5-community-capability-profile');

function asObject(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('A JSON object is required.');
  return value;
}

function createDpiV2({ settings, packageRoot, ps5NativePackages }) {
  const current = () => createEtaHenDpiV2PackageInstaller({
    consoleHost: settings.get('ftp.host', ''),
    packageRoot,
    createPackageHandoff: artifact => ps5NativePackages.expose({
      filePath: artifact.filePath,
      sha256: artifact.sha256,
      size: artifact.size,
      origin: process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '',
      ttlMs: 60 * 60 * 1000,
    }),
  });
  return Object.freeze({
    probe: () => current().probe(),
    inspect: input => current().inspect(input),
    install: input => current().install(input),
  });
}

function topologyPacket(storageInventory) {
  const packet = storageInventory.list({});
  const items = Array.isArray(packet?.devices)
    ? packet.devices.flatMap(device => {
        const volumes = Array.isArray(device.volumes) && device.volumes.length ? device.volumes : [null];
        return volumes.map(volume => ({
          deviceId: device.id,
          deviceType: device.deviceType,
          label: device.displayName || device.friendlyLabel || device.stableFingerprint,
          availabilityState: device.availabilityState,
          scope: device.scope,
          ...(volume || {}),
          mountPath: volume?.mountPath || null,
        }));
      })
    : Array.isArray(packet?.items) ? packet.items
      : Array.isArray(packet?.volumes) ? packet.volumes
        : Array.isArray(packet) ? packet : [];
  const classify = item => {
    const text = `${item.kind || ''} ${item.type || ''} ${item.deviceType || ''} ${item.label || ''} ${item.path || ''} ${item.mountPath || ''}`.toLowerCase();
    if (/m\.2|nvme/.test(text)) return 'm2';
    if (/usb|external/.test(text)) return 'usb';
    if (/nfs|smb|network|remote/.test(text)) return 'network';
    if (/server|unraid|backup/.test(text)) return 'server';
    return 'internal';
  };
  const normalized = items.map(item => ({ ...item, topologyClass: classify(item) }));
  return {
    generatedAt: Date.now(),
    items: normalized,
    counts: Object.fromEntries(['internal', 'm2', 'usb', 'network', 'server'].map(kind => [kind, normalized.filter(item => item.topologyClass === kind).length])),
    semantics: { inventoryOnly: true, moveInferred: false, mountedInferred: false },
  };
}

function registerCommunityPlatform({
  register,
  settings,
  db,
  consoleProfiles,
  ecosystem,
  intelligence,
  ezRemote,
  remotePlay,
  companionWorkers,
  hostCapabilities = {},
  ps5PkgManager,
  ps5NativePackageBuilder,
  ps5NativePackageInstaller,
  ps5NativePackages,
  ps5NativePackageOutputRoot,
  paths = {},
  getConsoleContext = () => consoleProfiles.context(),
  runConsoleTransport = action => action(),
} = {}) {
  if (typeof register !== 'function') throw new TypeError('Command registration is required.');

  const communityProviders = createCommunityRuntimeProvidersService({
    consoleHost: () => settings.get('ftp.host', ''),
  });
  const dpiV2 = createDpiV2({ settings, packageRoot: ps5NativePackageOutputRoot, ps5NativePackages });
  const packageRouter = createPackageInstallerRouterService({
    pkgManager: ps5PkgManager,
    dpiV2,
    ps5Upload: ps5NativePackageInstaller,
  });
  const storageInventory = createStorageInventoryService({ db });
  const toolContext = () => ({ ...getConsoleContext(), host: settings.get('ftp.host', '') });
  const appDumper = createAppDumperService({ getContext: toolContext, endpointProvider: () => communityProviders.probeAppDumper(), journalRoot: path.join(paths.root || paths.cache || process.cwd(), 'homebrew-action-audit'), serializeConsole: runConsoleTransport });
  const hearBridge = createHearBridgeService({ getContext: () => ({ ...toolContext(), port: Number(settings.get('hearbridge.port', 8090)) }), serializeConsole: runConsoleTransport });
  const capabilityGraph = createConsoleCapabilityGraphService({
    consoleProfiles,
    ecosystem,
    intelligence,
    ezRemote,
    remotePlay,
    companionWorkers,
    communityProviders,
    packageRouter,
    storageInventory,
    hostCapabilities,
  });

  register({ name: 'ecosystem:capability-graph', classification: 'read-only', handler: () => capabilityGraph.capture() });
  register({ name: 'community:release-matrix', classification: 'read-only', handler: () => ({
    schema: 'chimera.community-release-matrix.v1',
    observedAt: '2026-09-28',
    releases: RELEASES,
    upstreamObservedAt: UPSTREAM_OBSERVED_AT,
    upstreamObservations: UPSTREAM_OBSERVATIONS,
    firmwareAdvisories: FIRMWARE_ADVISORIES,
    automaticMutationEligible: false,
  }) });
  register({ name: 'community:runtime-providers', classification: 'read-only', handler: () => communityProviders.status() });
  register({ name: 'packages:installer-router:plan', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: input => packageRouter.plan(input) });
  register({ name: 'ps5:app-dumper:status', classification: 'read-only', handler: () => communityProviders.probeAppDumper() });
  register({ name: 'ps5:app-dumper:inventory', classification: 'read-only', handler: () => appDumper.inventory() });
  register({ name: 'ps5:app-dumper:show-code', classification: 'sensitive', handler: () => appDumper.showCode() });
  register({ name: 'ps5:app-dumper:pair', classification: 'sensitive', maxBodyBytes: 1024, validate: asObject, handler: input => appDumper.pair(input) });
  register({ name: 'ps5:app-dumper:execute', classification: 'destructive', validate: asObject, confirmation: input => appDumper.requiredConfirmation(input?.planId), handler: input => appDumper.execute(input) });
  register({ name: 'hearbridge:status', classification: 'read-only', handler: () => hearBridge.status() });
  register({ name: 'hearbridge:devices', classification: 'read-only', handler: () => hearBridge.devices() });
  register({ name: 'hearbridge:control', classification: 'mutating', validate: asObject, handler: input => hearBridge.control(input) });
  register({ name: 'ps5:app-dumper:plan', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: async input => {
    if (input.action) return appDumper.plan(input);
    const provider = await communityProviders.probeAppDumper();
    const titleId = String(input.titleId || '').trim().toUpperCase();
    const validTitleId = !titleId || /^PPS[AB]\d{5}$/.test(titleId);
    return {
      schema: 'chimera.ps5-app-dumper-plan.v1',
      generatedAt: Date.now(),
      titleId: titleId || null,
      provider,
      firmwareThrough: RELEASES.appDumper.firmwareThrough,
      capabilities: RELEASES.appDumper.capabilities,
      prerequisites: {
        nativePs5Title: validTitleId,
        providerIdentityVerified: provider.identityVerified === true,
        explicitUserAction: true,
        outputVerificationRequired: true,
      },
      executable: false,
      reason: !validTitleId ? 'invalid-native-title-id'
        : provider.identityVerified !== true ? 'provider-not-identified'
          : 'paired-selection-plan-required',
      nextStep: provider.identityVerified === true
        ? 'Read the App Dumper inventory, pair with its TV code and review an exact output plan.'
        : 'Start the reviewed App Dumper payload and refresh provider evidence.',
    };
  } });
  register({ name: 'platform:file-providers', classification: 'read-only', handler: async () => {
    const packet = await communityProviders.status();
    return { checkedAt: packet.checkedAt, providers: [packet.providers.webFileManager, packet.providers.bfPilot], activeProvider: packet.files.activeProvider, mutationEligible: false, reason: packet.files.reason };
  } });
  register({ name: 'platform:save-provider', classification: 'read-only', handler: async () => {
    const [runtime, capabilities] = await Promise.all([communityProviders.status(), ecosystem.saveRestoreCapabilities()]);
    return {
      checkedAt: runtime.checkedAt,
      provider: runtime.providers.garlic,
      capabilities,
      provenanceConflict: runtime.saves.provenanceConflict,
      mutationEligible: false,
      existingProtectedRestoreEligible: capabilities.automatedRestore === true,
      reason: capabilities.automatedRestore ? 'existing-protected-restore-contract-ready-community-expansion-gated' : runtime.saves.reason,
    };
  } });
  register({ name: 'storage:topology', classification: 'read-only', handler: () => topologyPacket(storageInventory) });
  register({ name: 'platform:account-capabilities', classification: 'read-only', handler: () => {
    const inventory = intelligence.componentInventory();
    const byId = id => (inventory.components || []).find(item => item.id === id) || null;
    return {
      schema: 'chimera.account-capabilities.v1',
      generatedAt: Date.now(),
      // Owner request 2026-11-16: Chimera places OffAct and LinkDev v0.4.2 and starts them
      // through websrv from the Claude control card. The account change is made by the owner in OffAct on
      // the TV; Chimera does not write the registry and cannot undo that change.
      diagnosticsOnly: false,
      mutationEligible: false,
      offlineActivation: { provider: byId('offact'), capability: 'offline-account-activation', mutationEligible: false, chimeraRoute: 'place-and-launch', ownerActsOnConsole: true },
      remotePlayPairing: { provider: byId('linkdev'), capability: 'remote-play-device-linking', mutationEligible: false, chimeraRoute: 'place-and-launch', ownerActsOnConsole: true },
      safety: {
        chimeraWritesRegistry: false,
        registryBackup: 'none',
        undo: 'not-available-in-chimera',
        accountIdentityChosenBy: 'owner-on-console',
        automaticActivation: false,
      },
    };
  } });

  register({ name: 'ps5-community:references', classification: 'read-only', handler: () => ({
    fpkg: FPKG_LAUNCH_REFERENCE,
    pkgManager: PKG_MANAGER_REFERENCE,
    trophies: PHU_TROPHY_REFERENCE,
    releases: RELEASES,
    trust: {
      automaticMutationEligible: false,
      note: 'Community evidence informs compatibility only; live mutation still requires Chimera local proof gates.',
    },
  }) });
  register({ name: 'ps5-community:capabilities', classification: 'read-only', validate: input => input == null ? {} : asObject(input), handler: async input => {
    const builder = await ps5NativePackageBuilder.probe();
    const pkgManager = await ps5PkgManager.status();
    const firmware = String(input.firmware || '').trim();
    const inventory = intelligence.componentInventory();
    return {
      ...resolveCommunityCapabilities({ firmware, components: inventory.components || [] }),
      firmwareEvidenceSource: firmware ? 'caller-supplied-advisory' : 'unknown',
      fpkg: assessFpkgCommunityReference({ firmware, builderProbe: builder }),
      fpkgPipeline: resolveFpkgScenePipeline({ firmware }),
      pkgManager: {
        ...assessPkgManagerReference({ version: pkgManager.version, binaryIdentityVerified: pkgManager.binaryIdentityVerified === true }),
        observed: pkgManager,
      },
      trophies: assessPhuTrophyReference({ firmware }),
      runtimeProviders: await communityProviders.status(),
      installerRouter: await packageRouter.plan({ platform: 'PS5' }),
      automaticMutationEligible: false,
    };
  } });
  register({ name: 'ps5-pkg-manager:status', classification: 'read-only', handler: () => ps5PkgManager.status() });

  return Object.freeze({
    capabilityGraph,
    communityProviders,
    packageRouter,
    storageInventory,
    dpiV2,
    appDumper,
    hearBridge,
  });
}

module.exports = { registerCommunityPlatform, topologyPacket };
