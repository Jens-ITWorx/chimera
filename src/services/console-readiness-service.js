'use strict';
const { L } = require('../core/localized-message');

// Every helper Chimera can reach on a console. An open port proves that a service answers, not that
// a feature works, so each feature below also states how far it has been proven.
function consoleHelperDefinitions(settings) {
  const port = (key, fallback) => Number(settings.get(key, fallback)) || fallback;
  return [
    { id: 'ftp', name: L('FTP server', 'FTP-server'), port: port('ftp.port', 1337), section: 'Backups & media', hint: L('Start the FTP server in etaHEN, or choose another FTP port.', 'Start de FTP-server in etaHEN, of kies een andere FTP-poort.') },
    { id: 'ftp-payload', name: L('FTP payload', 'FTP-payload'), port: 2121, section: 'Backups & media', hint: L('Start ftpsrv if you use the separate FTP payload.', 'Start ftpsrv als je de losse FTP-payload gebruikt.') },
    { id: 'elf-loader', name: 'ELF Loader', port: port('payload.senderPort', 9021), section: 'Payload Sender', hint: L('Start the bin/ELF loader of your exploit host.', 'Start de bin/ELF-loader van je exploit host.') },
    { id: 'payload-manager', name: 'Payload Manager', port: port('payloadManager.port', 8084), section: 'Payload Manager', hint: L('Start itsPLK PS5 Payload Manager on the console.', 'Start itsPLK PS5 Payload Manager op de console.') },
    { id: 'pkg-manager', name: 'PS5 PKG Manager', port: 8844, section: 'Packages', hint: L('Start itsPLK PS5 PKG Manager. Chimera only reads its capabilities through this port.', 'Start itsPLK PS5 PKG Manager. Chimera leest via deze poort alleen de mogelijkheden uit.') },
    { id: 'pkg-manager-stream', name: L('PKG Manager stream service', 'PKG Manager-streamservice'), port: 18841, section: 'Packages', hint: L('The package stream service is not reachable. An open port only proves that the service answers.', 'De package-streamservice is niet bereikbaar. Een open poort bewijst alleen dat de service antwoordt.') },
    { id: 'pkg-manager-direct', name: 'PKG Manager Direct Install', port: 18842, section: 'Packages', hint: L('Direct Install is not active or not reachable. An open port only proves that the service answers.', 'Direct Install is niet actief of niet bereikbaar. Een open poort bewijst alleen dat de service antwoordt.') },
    { id: 'save-manager', name: 'Local Save Manager', port: port('savemgr.port', 8082), section: 'Saves', hint: L('Start the Local Save Manager payload.', 'Start de Local Save Manager-payload.') },
    { id: 'elf-arsenal', name: 'ELF Arsenal', port: port('elfArsenal.port', 6969), section: 'ELF Arsenal', hint: L('Start the ELF Arsenal server payload.', 'Start de ELF Arsenal-serverpayload.') },
    { id: 'websrv', name: 'websrv', port: 8080, section: 'Homebrew Hub', hint: L('Install and start websrv through Payload Manager.', 'Installeer en start websrv via Payload Manager.') },
    { id: 'dpi', name: 'etaHEN DPI', port: 9090, section: 'Packages', hint: L('Turn on DPI in the etaHEN Toolbox or configuration.', 'Schakel DPI in via de etaHEN Toolbox of configuratie.') },
    { id: 'dpi-v2', name: 'etaHEN DPI V2', port: 12800, section: 'Packages', hint: L('Turn on DPI V2 in the etaHEN Toolbox or configuration.', 'Schakel DPI V2 in via de etaHEN Toolbox of configuratie.') },
    { id: 'etahen-klog', name: 'etaHEN klog', port: 9081, section: 'Console log', hint: L('Turn on Klog in the etaHEN profile.', 'Schakel Klog in via het etaHEN-profiel.') },
    { id: 'klogsrv', name: 'Kernel Log Server', port: 3232, section: 'Console log', hint: L('Start klogsrv from Payload Manager.', 'Start klogsrv vanuit Payload Manager.') },
    { id: 'system-state', name: 'System State Manager', port: 9112, section: 'System', hint: L('Start or deploy the System State Manager payload.', 'Start of implementeer de System State Manager-payload.') },
    { id: 'ps5upload', name: 'ps5upload', port: 9114, section: 'Packages', hint: L('Start the ps5upload payload on the console.', 'Start de ps5upload-payload op de console.') },
  ];
}

// The one list of what each feature needs. Each entry in `needs` is a set of alternatives: any one
// of them is enough. Proof is kept apart for reading the console and for changing it, because a
// feature can read safely long before its changes are proven. Each proof names the firmware it was
// seen on: 'confirmed' and 'partial' cite a check on a real console;
// 'unproven' has none and names no firmware. Raise a level only with evidence.
const SEEN = (level, source) => Object.freeze({ level, firmware: '9.60', source });
const UNPROVEN = Object.freeze({ level: 'unproven', firmware: null, source: null });
const FTP = ['ftp', 'ftp-payload'];
const CONSOLE_FEATURES = Object.freeze({
  console: { needs: [], read: SEEN('confirmed', 'Hardware check: read-only matrix, FTP and klog on 9.600.004') },
  'library-scan': { needs: [FTP], read: SEEN('confirmed', 'Hardware check: console library scans') },
  'backup-from-console': { needs: [FTP], read: UNPROVEN },
  'remove-from-console': { needs: [FTP], change: UNPROVEN },
  'copy-folder-to-console': { needs: [FTP], change: UNPROVEN },
  'install-ps5': { needs: [FTP, ['ps5upload']], change: SEEN('partial', 'Hardware check: CH-1602 package install runs') },
  'install-ps4': { needs: [['dpi', 'dpi-v2']], change: UNPROVEN },
  saves: { needs: [['save-manager']], read: SEEN('confirmed', 'Hardware check: Garlic 1.14 read-only save inventory'), change: UNPROVEN },
  'payload-library': { needs: [['payload-manager']], read: SEEN('confirmed', 'Hardware check: Payload Manager inventory'), change: SEEN('confirmed', 'Hardware check: Garlic 1.14 update through Payload Manager') },
  'payload-send': { needs: [['elf-loader']], change: SEEN('partial', 'Hardware check: ELF loader sends') },
  'elf-arsenal': { needs: [['elf-arsenal']], read: UNPROVEN, change: UNPROVEN },
  notifications: { needs: [['elf-arsenal']], change: UNPROVEN },
  avatars: { needs: [FTP], read: UNPROVEN, change: UNPROVEN },
  profiles: { needs: [FTP, ['ps5upload']], read: UNPROVEN, change: UNPROVEN },
  'stage-to-console': { needs: [FTP], change: UNPROVEN },
  'homebrew-hub': { needs: [['websrv']], read: UNPROVEN },
  'console-log': { needs: [['etahen-klog', 'klogsrv']], read: SEEN('confirmed', 'Hardware check: klog TCP 9081 on 9.600.004') },
  power: { needs: [['system-state']], change: UNPROVEN },
  'package-manager': { needs: [['pkg-manager']], read: UNPROVEN },
});
const RANK = { unproven: 0, partial: 1, confirmed: 2 };
// The overall level of a feature is the weakest of what it does.
const overallProof = definition => [definition.read, definition.change].filter(Boolean)
  .reduce((weakest, proof) => (RANK[proof.level] < RANK[weakest] ? proof.level : weakest), 'confirmed');

// Answers "can this feature run right now?" for screens. It is advice for the interface only: every
// gate still does its own fresh check before it acts.
function createConsoleReadinessService({ settings, probePort, now = () => Date.now(), cacheMs = 3_000 }) {
  let cached = null;

  async function observe({ fresh = false } = {}) {
    const host = String(settings.get('ftp.host', '') || '').trim();
    if (!host) return { host: '', checkedAt: now(), helpers: new Map() };
    if (!fresh && cached && cached.host === host && now() - cached.checkedAt < cacheMs) return cached;
    const helpers = await Promise.all(consoleHelperDefinitions(settings).map(async helper => ({ ...helper, ...(await probePort(helper.port)) })));
    cached = { host, checkedAt: now(), helpers: new Map(helpers.map(helper => [helper.id, helper])) };
    return cached;
  }

  function answer(feature, observation) {
    const definition = CONSOLE_FEATURES[feature];
    if (!definition) throw Object.assign(new Error(`Unknown console feature: ${feature}`), { code: 'UNKNOWN_CONSOLE_FEATURE' });
    const { host, checkedAt, helpers } = observation;
    const base = { feature, proof: overallProof(definition), proofs: { read: definition.read || null, change: definition.change || null }, checkedAt, missing: [] };
    if (!host) {
      return { ...base, state: 'not_configured', ready: false, fix: L('Enter the address of your PS5 in Settings.', 'Vul het adres van je PS5 in bij Instellingen.') };
    }
    if (![...helpers.values()].some(helper => helper.online)) {
      return { ...base, state: 'offline', ready: false, fix: L(`Chimera looks for it at ${host}. Check that it is on and on the same network.`, `Chimera zoekt hem op ${host}. Controleer of hij aanstaat en op hetzelfde netwerk zit.`) };
    }
    const missing = definition.needs
      .filter(alternatives => !alternatives.some(id => helpers.get(id)?.online))
      .map(alternatives => {
        const helper = helpers.get(alternatives[0]);
        return { helper: helper.id, name: helper.name, port: helper.port, fix: helper.hint };
      });
    if (missing.length) return { ...base, state: 'helper_missing', ready: false, missing, fix: missing[0].fix };
    return { ...base, state: 'ready', ready: true, fix: null };
  }

  async function consoleReadiness(feature, options) {
    return answer(feature, await observe(options));
  }

  async function all(options) {
    const observation = await observe(options);
    return Object.keys(CONSOLE_FEATURES).map(feature => answer(feature, observation));
  }

  // The service overview reads the same probes as the features.
  async function helperMatrix(options) {
    const { host, checkedAt, helpers } = await observe(options);
    const services = [...helpers.values()];
    return { host, checkedAt, online: services.filter(service => service.online).length, total: services.length, services };
  }

  return { consoleReadiness, all, helperMatrix };
}

module.exports = { CONSOLE_FEATURES, consoleHelperDefinitions, createConsoleReadinessService };
