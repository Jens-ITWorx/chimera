'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createNativeHomebrewBundleService } = require('../services/native-homebrew-bundle-service');
const { createNativeHomebrewInstallService, CONFIRMATION: INSTALL_CONFIRMATION, ROLLBACK_CONFIRMATION } = require('../services/native-homebrew-install-service');
const { COMPANION_RECIPE, createCompanionAppBundle, createCompanionAppInstallService } = require('../services/companion-app-install-service');
const { createShadowMountInventoryService } = require('../services/shadowmount-inventory-service');
const { createShadowMountControlService } = require('../services/shadowmount-control-service');
const { createProsperoEdenService } = require('../services/prosperoeden-service');
const { createProsperoEdenRawSaveService } = require('../services/prosperoeden-raw-save-service');
const { createEmulatorSaveService } = require('../services/emulator-save-service');
const { createStorageInventoryService } = require('../services/storage-inventory-service');
const { createRomLibraryService } = require('../services/rom-library-service');

const ROM_CONFIG_CONFIRMATION = 'CHANGE EMULATOR SETTINGS';

function registerNativeHomebrewCommands(register, { ecosystem, ftp, settings, paths, consoleProfiles, db, fetchImpl, runConsoleTransport = action => action(), queueTransfer = null, checkConsoleSpace = () => null, logger = null, appRoot = '', romSourceRoot = () => '', romSourceSet = null, discoverRunning = undefined }) {
  const getContext = () => ({ consoleContext:consoleProfiles.context?.(),ftpConnection:ftp.connectionIdentity?.(),connectionRevision:ftp.connectionRevision?.(),host: String(settings.get('ftp.host', '')), profileId: consoleProfiles.activeId() || '', ftpPort: Number(settings.get('ftp.port', 21)),
    websrvPort: Number(settings.get('websrv.port', 8080)), shadowMountPort: Number(settings.get('shadowmount.port', 10101)) });
  const volumeProvider = () => createStorageInventoryService({ db }).list({ scope: 'console' }).devices
    .filter(device => consoleProfiles.activeId() && device.consoleProfileId === consoleProfiles.activeId())
    .flatMap(device => device.volumes.map(volume => ({ ...volume, label: device.displayName, deviceId: device.id, consoleProfileId: device.consoleProfileId,
      stableFingerprint: device.stableFingerprint, deviceAvailability: device.availabilityState, deviceIdentityEvidence: device.identity,
      volumeIdentityEvidence: [volume.capacityEvidence, volume.capabilityEvidence].find(evidence => evidence?.source && Number(evidence.observedAt) > 0 && Number(evidence.observedAt) === Number(device.identity?.observedAt)) || null })));
  const bundles = createNativeHomebrewBundleService({ base: ecosystem, cacheRoot: path.join(paths.cache, 'native-homebrew'), fetchImpl });
  const shadowMount = createShadowMountInventoryService({ getContext, cacheRoot: path.join(paths.cache, 'shadowmount-inventory'), fetchImpl });
  const shadowMountControl = createShadowMountControlService({ getContext, journalRoot: path.join(paths.root || paths.cache, 'shadowmount-audit'), fetchImpl });
  const nativeInstall = createNativeHomebrewInstallService({ bundles, ftp, getContext, queueTransfer, checkSpace: checkConsoleSpace, shadowMount, stateRoot: path.join(paths.root || paths.cache, 'native-install'), tmpRoot: paths.tmp, logger });
  // The Chimera app for the PS5 ships inside this Chimera and goes through the same install route.
  const companionBundle = createCompanionAppBundle({ appDirectory: path.join(appRoot || paths.root || paths.cache, 'build', 'companion', COMPANION_RECIPE.titleId), address: () => settings.get('companion.serverAddress', '') });
  const companionApp = createCompanionAppInstallService({ bundle: companionBundle, settings, suggestedAddress: () => process.env.CHIMERA_COMPANION_ADDRESS || '',
    install: createNativeHomebrewInstallService({ bundles: companionBundle, recipes: [COMPANION_RECIPE], ftp, getContext, queueTransfer, checkSpace: checkConsoleSpace, shadowMount, stateRoot: path.join(paths.root || paths.cache, 'companion-app-install'), tmpRoot: paths.tmp, logger }) });
  const eden = createProsperoEdenService({ ftp, tmpRoot: paths.tmp, getContext, volumeProvider, shadowMount, fetchImpl });
  const saves = createProsperoEdenRawSaveService({ ftp, tmpRoot: paths.tmp, getContext, cacheRoot: path.join(paths.cache, 'prosperoeden-raw-saves') });
  const sessionContext = () => ({ ...getContext(), consoleContext: consoleProfiles.context?.(), connectionRevision: ftp.connectionRevision?.() });
  const emulatorSaves = createEmulatorSaveService({ ftp, tmpRoot: paths.tmp, getContext: sessionContext, volumeProvider, cacheRoot: path.join(paths.cache, 'emulator-saves') });
  const roms = createRomLibraryService({ ftp, getContext, sourceRoot: romSourceRoot, volumeProvider, queueTransfer, discoverRunning, stateRoot: path.join(paths.root || paths.cache, 'roms'), tmpRoot: paths.tmp, logger });
  const readConsole = action => {
    const expected = JSON.stringify(sessionContext());
    return runConsoleTransport(async () => {
      const assertCurrent = () => { if (expected !== JSON.stringify(sessionContext())) throw new Error('Console context changed; refresh the save selection'); };
      assertCurrent(); const result = await action(); assertCurrent(); return result;
    });
  };
  const object = input => { if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an object'); return input; };
  const hashFile = async filePath => { const hash = crypto.createHash('sha256'); for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk); return hash.digest('hex'); };
  const publishDownload = async pending => {
    const artifact = await pending;
    const directory = path.join(paths.cache, 'downloads'); fs.mkdirSync(directory, { recursive: true });
    const digest = await hashFile(artifact.filePath);
    const storedName = digest + '-' + path.basename(artifact.filename), destination = path.join(directory, storedName);
    if (fs.existsSync(destination)) {
      const existing = fs.lstatSync(destination);
      if (!existing.isFile() || existing.isSymbolicLink() || existing.size !== fs.statSync(artifact.filePath).size || await hashFile(destination) !== digest) throw new Error('Download cache integrity check failed');
    } else fs.copyFileSync(artifact.filePath, destination, fs.constants.COPYFILE_EXCL);
    return { ok: true, filename: artifact.filename, size: fs.statSync(destination).size, downloadUrl: '/pork-cache/downloads/' + encodeURIComponent(storedName) };
  };
  register({ name: 'ecosystem:components:channel', classification: 'sensitive', validate: object, handler: input => ecosystem.setReleaseChannel(input) });
  register({ name: 'ecosystem:native-bundles:list', classification: 'read-only', handler: () => bundles.catalog() });
  register({ name: 'ecosystem:native-bundles:plan', classification: 'mutating', validate: object, handler: input => bundles.plan(input) });
  register({ name: 'ecosystem:native-bundles:stage', classification: 'mutating', validate: object, handler: input => bundles.stage(input) });
  register({ name: 'ecosystem:native-bundles:download', classification: 'read-only', validate: object, handler: input => publishDownload(bundles.download(input)) });
  register({ name: 'ecosystem:native-bundles:app-status', classification: 'read-only', handler: () => nativeInstall.status() });
  register({ name: 'ecosystem:native-bundles:app-plan', classification: 'mutating', validate: object, handler: input => nativeInstall.plan(input) });
  register({ name: 'ecosystem:native-bundles:app-start', classification: 'destructive', confirmation: INSTALL_CONFIRMATION, validate: object, handler: input => nativeInstall.start(input) });
  register({ name: 'ecosystem:native-bundles:app-undo', classification: 'destructive', confirmation: ROLLBACK_CONFIRMATION, validate: object, handler: input => nativeInstall.rollback(input) });
  register({ name: 'companion:app-status', classification: 'read-only', handler: () => companionApp.status() });
  register({ name: 'companion:app-address', classification: 'sensitive', validate: object, handler: input => companionApp.saveAddress(input) });
  register({ name: 'companion:app-plan', classification: 'mutating', handler: () => companionApp.plan() });
  register({ name: 'companion:app-install', classification: 'destructive', confirmation: INSTALL_CONFIRMATION, validate: object, handler: input => companionApp.start(input) });
  register({ name: 'companion:app-undo', classification: 'destructive', confirmation: ROLLBACK_CONFIRMATION, handler: () => companionApp.undo() });
  register({ name: 'ecosystem:shadowmount:inventory', classification: 'read-only', handler: () => shadowMount.cached() });
  register({ name: 'ecosystem:shadowmount:refresh', classification: 'read-only', handler: () => shadowMount.refresh() });
  register({ name: 'ecosystem:shadowmount:sources', classification: 'read-only', handler: () => shadowMountControl.sources() });
  register({ name: 'ecosystem:shadowmount:register-plan', classification: 'read-only', validate: object, handler: input => shadowMountControl.planRegistration(input) });
  register({ name: 'ecosystem:shadowmount:register', classification: 'destructive', validate: object,
    confirmation: input => shadowMountControl.requiredConfirmation(input?.planId) || 'PLAN REQUIRED', handler: input => shadowMountControl.register(input) });
  register({ name: 'ecosystem:shadowmount:unregister', classification: 'destructive', validate: object,
    confirmation: input => `UNREGISTER ${path.posix.basename(String(input?.sourcePath || ''))}`, handler: input => shadowMountControl.unregister(input) });
  register({ name: 'ecosystem:shadowmount:launch-evidence', classification: 'read-only', validate: object, handler: input => shadowMountControl.launchEvidence(input) });
  register({ name: 'ecosystem:prosperoeden:status', classification: 'read-only', handler: () => eden.status() });
  register({ name: 'ecosystem:prosperoeden:volumes', classification: 'read-only', handler: () => eden.volumes() });
  register({ name: 'ecosystem:prosperoeden:browse', classification: 'read-only', validate: object, handler: input => eden.browse(input) });
  register({ name: 'ecosystem:prosperoeden:launch-plan', classification: 'mutating', validate: object, handler: input => eden.planLaunch(input) });
  register({ name: 'ecosystem:prosperoeden:launch', classification: 'destructive', confirmation: 'START PROSPEROEDEN', validate: object, handler: input => eden.launch(input) });
  register({ name: 'ecosystem:prosperoeden:saves:inventory', classification: 'read-only', handler: () => readConsole(() => saves.inventory()) });
  register({ name: 'ecosystem:prosperoeden:saves:list', classification: 'read-only', handler: () => saves.list() });
  register({ name: 'ecosystem:prosperoeden:saves:snapshot', classification: 'mutating', validate: object, handler: input => readConsole(() => saves.snapshot(input)) });
  register({ name: 'ecosystem:prosperoeden:saves:download', classification: 'read-only', validate: object, handler: input => publishDownload(saves.download(input)) });
  // ROMs: the owner's library on the server, copied to the PS5 folder an emulator reads (decided 2026-11-19).
  register({ name: 'roms:library', classification: 'read-only', handler: () => roms.library() });
  register({ name: 'roms:source-set', classification: 'sensitive', validate: object, handler: input => { if (!romSourceSet) throw new Error('Unavailable'); return romSourceSet(input.root); } });
  register({ name: 'roms:games', classification: 'read-only', validate: object, handler: input => roms.games(String(input.system || '')) });
  register({ name: 'roms:targets', classification: 'read-only', validate: object, handler: input => {
    const system = String(input.system || '');
    return input.serverOnly === true
      ? roms.targets(system, { serverOnly: true, emulator: String(input.emulator || '') })
      : readConsole(() => roms.targets(system));
  } });
  register({ name: 'roms:present', classification: 'read-only', validate: object, handler: input => readConsole(() => roms.present(input)) });
  register({ name: 'roms:recompilations', classification: 'read-only', handler: () => readConsole(() => roms.recompilations()) });
  register({ name: 'roms:copy', classification: 'mutating', validate: object, handler: input => readConsole(() => roms.copy(input)) });
  register({ name: 'roms:config-plan', classification: 'read-only', validate: object, handler: input => readConsole(() => roms.planConfig(input)) });
  register({ name: 'roms:config-apply', classification: 'destructive', confirmation: ROM_CONFIG_CONFIRMATION, validate: object, handler: input => readConsole(() => roms.applyConfig(input)) });
  register({ name: 'ecosystem:emulator-saves:inventory', classification: 'read-only', handler: () => readConsole(() => emulatorSaves.inventory()) });
  register({ name: 'ecosystem:emulator-saves:list', classification: 'read-only', handler: () => {
    const current = emulatorSaves.list(), legacy = saves.list();
    return { ...current, items: [...current.items, ...legacy.items.map(item => ({ ...item, legacy: true }))], errors: [...current.errors, ...(legacy.errors || [])], complete: current.complete && legacy.coverage?.complete !== false };
  } });
  register({ name: 'ecosystem:emulator-saves:snapshot', classification: 'mutating', validate: object, handler: input => readConsole(() => emulatorSaves.snapshot(input)) });
  register({ name: 'ecosystem:emulator-saves:download', classification: 'read-only', validate: object, handler: input => publishDownload(input.legacy === true ? saves.download(input) : emulatorSaves.download(input)) });
  register({ name: 'ecosystem:emulator-saves:restore-plan', classification: 'read-only', handler: () => emulatorSaves.restorePlan() });
  // Nightly task "emulator-save-vault" (opt-in): one read-only snapshot of every emulator save Chimera
  // can identify; rotation keeps the newest distinct copies per profile and title.
  const snapshotAllEmulatorSaves = () => readConsole(async () => {
    const found = await emulatorSaves.inventory();
    const results = [];
    for (const source of found.sources || []) {
      for (const entry of source.entries || []) {
        try { await emulatorSaves.snapshot({ selectionId: entry.selectionId, expectedContext: found.context }); results.push({ titleId: entry.titleId, ok: true }); }
        catch (error) { results.push({ titleId: entry.titleId, ok: false, error: String(error.message).slice(0, 200) }); }
      }
    }
    return { total: results.length, succeeded: results.filter(item => item.ok).length, failed: results.filter(item => !item.ok).length };
  });
  return { roms, companionApp, bundles, shadowMount, shadowMountControl, eden, saves, emulatorSaves, snapshotAllEmulatorSaves };
}

module.exports = { registerNativeHomebrewCommands, ROM_CONFIG_CONFIRMATION };
