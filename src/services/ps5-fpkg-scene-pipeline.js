'use strict';

const { compareFirmware, firmwareAdvisory } = require('./community-capability-registry');
const { RECORDS } = require('./upstream-register');

// Primary-source review of the PS5 fPKG backup/install pipeline (GitHub release API, tag commits,
// READMEs and docs/api.md). Each tool keeps the revision it was read at. Integration states:
//   integrated       Chimera calls it through an existing guarded adapter;
//   import           an external desktop tool whose finished FIH .pkg Chimera can import;
//   discovery-only   Chimera may detect it but never mutates through it;
//   blocked_external a usable interface exists but its contract or safety is not yet qualified.
// No row is live-qualified: that needs a fresh exact-title hardware run (see BLOCKERS.md).
const FPKG_SCENE_OBSERVED_AT = '2026-10-28';

const tool = (id, fields) => Object.freeze({
  id,
  source: `https://github.com/${fields.repository}/releases`,
  liveQualified: false,
  ...fields,
});

const STAGES = Object.freeze({
  dump: Object.freeze([
    tool('chimera-console-staging', {
      repository: 'jens/chimera', version: 'in-tree', revision: null, publishedAt: null,
      source: 'src/services/ps5-console-staging-service.js',
      firmware: 'Any firmware whose HEN exposes decrypted /mnt/sandbox/pfsmnt mounts over FTP',
      interface: 'FTP read of PPSAxxxxx-app0/patch0 mounts; resumable, per-file SHA-256, atomic publish',
      integration: 'integrated', route: 'ps5-console-staging:discover/create/run',
    }),
    tool('ps5-app-dumper', {
      repository: 'EchoStretch/ps5-app-dumper', version: 'v2.10', revision: 'a86754c41dab', publishedAt: '2026-10-03',
      firmware: '1.00-13.60 (upstream statement)',
      interface: 'Web UI on 8081 (next free port up to 8090); every change needs a 6-digit code shown on the TV; output only to USB or /data',
      integration: 'discovery-only', route: 'ps5:app-dumper:status',
      note: 'Dumps never leave the console over the network; Chimera can stage the resulting folder once it is reachable through FTP.',
    }),
  ]),
  build: Object.freeze([
    tool('libprosperopkg-bridge', {
      repository: 'SvenGDK/LibProsperoPkg', version: 'main', revision: '748eabf1b7d1', publishedAt: '2026-09-12',
      source: 'https://github.com/SvenGDK/LibProsperoPkg/commits/main',
      firmware: 'Not firmware-bound (host build); console acceptance depends on the HEN/kstuff runtime',
      interface: 'Revision-pinned clean bridge inside Chimera; builds finalized FIH .pkg from a verified staged folder',
      integration: 'integrated', route: 'ps5-native-packages:create/run',
    }),
    tool('ps5-ultrapack', {
      repository: 'knutwurst/ps5-ultrapack', version: 'v2.3.3', revision: '4bfe475f4039', publishedAt: '2026-10-28',
      firmware: 'Upstream: depends on the jailbreak, not on the builder',
      interface: 'Desktop app (macOS; Windows preview not yet console-tested upstream); builds .pkg and .ffpfsc from a dump',
      integration: 'import', route: 'ps5-native-packages:import-package',
      note: 'Successor of the ps5-ffpfsc-ultra launch reference. Only a finalized FIH .pkg is importable; .ffpfsc stays a mount image.',
    }),
    tool('ps5pkgtool', {
      repository: 'pearlxcore/PS5PKGTool', version: 'v1.3.0', revision: '39e05a144e53', publishedAt: '2026-10-11',
      firmware: 'Not firmware-bound (Windows desktop tool)',
      interface: 'Desktop app to convert, extract and inspect PS5 packages',
      integration: 'import', route: 'ps5-native-packages:import-package',
    }),
  ]),
  install: Object.freeze([
    tool('ps5upload', {
      repository: RECORDS.ps5Upload.repository, version: RECORDS.ps5Upload.reviewed.version, revision: RECORDS.ps5Upload.reviewed.revision,
      publishedAt: '2026-10-28', prerelease: true, runtimeVersion: RECORDS.ps5Upload.runtime.version,
      firmware: '1.00-14.10 (upstream statement; fake packages need kstuff/fpkg-enable)',
      interface: `Own transfer protocol; Chimera drives its pinned runtime ${RECORDS.ps5Upload.runtime.version}, and this row is the documentation that was read`,
      integration: 'integrated', route: 'ps5-native-packages:restore',
    }),
    tool('etahen-dpi-v2', {
      repository: 'etaHEN/etaHEN', version: '2.5B', revision: '5061a85312eb', publishedAt: '2025-12-25',
      firmware: 'Per etaHEN release; background installer needs DPI v2 on 5.50+',
      interface: 'DPI TCP 9090 URL handoff to a short-lived, hash-bound Chimera download link',
      integration: 'integrated', route: 'packages:installer-router (etahen-dpi-v2)',
    }),
    tool('ps5-pkg-manager', {
      repository: 'itsPLK/ps5-pkg-manager', version: 'v1.5.1', revision: '914311f945d1', publishedAt: '2026-10-10',
      firmware: 'Not stated upstream',
      interface: 'Web UI on 8844; read-only /api/version and /api/status used by Chimera; direct install wire contract not pinned',
      integration: 'discovery-only', route: 'ps5-pkg-manager:status',
    }),
    tool('shadowmountplus', {
      repository: RECORDS.shadowMountPlus.repository, version: RECORDS.shadowMountPlus.reviewed.version, revision: RECORDS.shadowMountPlus.reviewed.revision, publishedAt: '2026-10-28',
      firmware: 'Needs kstuff-lite 1.07 or newer',
      interface: 'HTTP JSON on 10101: POST /api/v1/packages/install {path} for a console-local .pkg, /packages/queue, /games/mount, /scan; 409 EBUSY when busy',
      integration: 'blocked_external', route: null,
      unauthenticatedApi: true, defaultBind: '0.0.0.0',
      note: 'docs/api.md states the API has no authentication and binds all interfaces unless api_bind_address=127.0.0.1. Install takes a console path, so it also needs a reviewed upload step. Chimera already uses its source-register routes for folder mounts (CH-1601).',
    }),
  ]),
});

// kstuff-lite v1.11 (tag 2026-09-20): firmware 1.00-13.60, fPKG support up to 11.40 plus an 11.60 fix.
const FPKG_RUNTIME = Object.freeze({
  repository: RECORDS.kstuffLite.repository, version: RECORDS.kstuffLite.reviewed.version, revision: RECORDS.kstuffLite.reviewed.revision,
  publishedAt: RECORDS.kstuffLite.upstream.date,
  firmwareThrough: RECORDS.kstuffLite.reviewed.firmwareThrough, fpkgReportedThrough: RECORDS.kstuffLite.reviewed.fpkgReportedThrough,
  source: RECORDS.kstuffLite.reviewed.source,
});

// Steps that still need a supervised run on the real console before they can be called working.
const LIVE_QUALIFICATION_GATES = Object.freeze([
  'capture-on-target-firmware',
  'install-chimera-built-fih-pkg',
  'launch-chimera-built-fih-pkg',
  'install-imported-external-fih-pkg',
  'shadowmountplus-install-contract',
  'ps5-pkg-manager-direct-install-contract',
]);

function runtimeCoverage(firmware) {
  if (compareFirmware(firmware, FPKG_RUNTIME.fpkgReportedThrough) === null) return 'firmware-unknown';
  if (compareFirmware(firmware, FPKG_RUNTIME.fpkgReportedThrough) <= 0) return 'fpkg-reported';
  if (compareFirmware(firmware, FPKG_RUNTIME.firmwareThrough) <= 0) return 'fpkg-not-reported';
  return 'no-public-runtime';
}

function resolveFpkgScenePipeline({ firmware = '' } = {}) {
  const coverage = runtimeCoverage(firmware);
  const advisory = firmwareAdvisory(firmware);
  const stage = (name, rows) => Object.freeze({
    stage: name,
    chimeraRoute: rows.find(row => row.integration === 'integrated')?.id || null,
    tools: rows,
  });
  return Object.freeze({
    schema: 'chimera.ps5-fpkg-scene-pipeline.v1',
    observedAt: FPKG_SCENE_OBSERVED_AT,
    firmware: firmware || null,
    firmwareAdvisory: advisory,
    runtime: Object.freeze({ ...FPKG_RUNTIME, coverage }),
    // Backup reads the console; install needs a runtime that reports fPKG support for this firmware.
    backupAvailable: advisory.status !== 'no-public-chain',
    installStatus: coverage === 'fpkg-reported' ? 'conditional' : coverage === 'firmware-unknown' ? 'conditional' : 'blocked_external',
    stages: Object.freeze([stage('dump', STAGES.dump), stage('build', STAGES.build), stage('install', STAGES.install)]),
    liveQualificationGates: LIVE_QUALIFICATION_GATES,
    automaticMutationEligible: false,
  });
}

module.exports = { FPKG_SCENE_OBSERVED_AT, FPKG_RUNTIME, LIVE_QUALIFICATION_GATES, STAGES, resolveFpkgScenePipeline };
