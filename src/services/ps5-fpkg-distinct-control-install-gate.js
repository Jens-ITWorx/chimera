'use strict';

const crypto = require('node:crypto');
const { A8_DISTINCT_CONTROL } = require('./ps5-native-pkg-builder-provider');

const PLAN_SCHEMA = A8_DISTINCT_CONTROL.planSchema;
const CONFIRMATION = A8_DISTINCT_CONTROL.confirmation;
const REQUIRED_SCAN_ROOTS = Object.freeze(['/user/app/', '/mnt/data/app/']);
const SHA256 = /^[a-f0-9]{64}$/;
const SCAN_CLOCK_SKEW_MS = 5_000;
const MAX_SCAN_DURATION_MS = 300_000;

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function digest(value) { return crypto.createHash('sha256').update(stable(value)).digest('hex'); }
function normalizeRoot(value) { const root = String(value || '').replace(/\\/g, '/').replace(/\/+$/, ''); return root ? `${root}/` : ''; }
function actorDigest(value) {
  const actor = String(value || '');
  if (!actor || actor.length > 160) throw failure('Een geldige aangemelde sessie is vereist voor de A8-controlpreflight.', 'PS5_A8_CONTROL_INSTALL_ACTOR_REQUIRED');
  return digest({ actor });
}

function createPs5FpkgDistinctControlInstallGate({
  controlStatus,
  resolvePackageSet,
  scanConsole,
  startInstall,
  descriptor = A8_DISTINCT_CONTROL,
  now = Date.now,
  ttlMs = 120_000,
} = {}) {
  if (typeof controlStatus !== 'function' || typeof resolvePackageSet !== 'function'
      || typeof scanConsole !== 'function' || typeof startInstall !== 'function') {
    throw new TypeError('De A8-controlinstallatiegate vereist status-, packageset-, scan- en installadapters.');
  }
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 30_000 || ttlMs > 300_000) throw new TypeError('De A8-controlplan-TTL moet tussen 30 en 300 seconden liggen.');
  const planSchema = descriptor.planSchema || PLAN_SCHEMA;
  const confirmation = descriptor.confirmation || CONFIRMATION;
  let currentPlan = null;
  let planning = false;

  function assertControl() {
    const control = controlStatus();
    if (!control || control.status !== 'ready' || control.artifactVerified !== true
        || control.artifactSelection !== 'frozen-distribution-artifact'
        || control.titleId !== descriptor.titleId || control.contentId !== descriptor.contentId
        || !Number.isSafeInteger(Number(control.packageSetId)) || Number(control.packageSetId) < 1) {
      throw failure('Het bevroren distinct-controlartifact is niet exact geregistreerd en gereed.', 'PS5_A8_CONTROL_NOT_READY');
    }
    if (control.sha256 !== descriptor.selectedArtifact?.sha256
        || Number(control.size) !== Number(descriptor.selectedArtifact?.size)
        || control.installed !== false || control.launchVerified !== false || control.productionRestorable !== false) {
      throw failure('Het geregistreerde distinct-controlartifact wijkt af van de bevroren selectie.', 'PS5_A8_CONTROL_ARTIFACT_DRIFT');
    }
    return control;
  }

  function assertPackageSet(control) {
    const packageSet = resolvePackageSet(control.packageSetId);
    const manifest = packageSet?.manifest || {};
    const immutable = manifest.evidence?.immutableArtifact || {};
    const components = Array.isArray(packageSet?.components) ? packageSet.components : [];
    const component = components[0];
    if (!packageSet || Number(packageSet.id) !== Number(control.packageSetId) || packageSet.platform !== 'ps5'
        || manifest.controlProfile !== descriptor.controlProfile
        || manifest.title?.platform !== 'ps5' || manifest.title?.titleId !== descriptor.titleId
        || manifest.packageFormat?.container !== 'FIH' || manifest.packageFormat?.licenseFree !== true
        || manifest.packageFormat?.debug !== true || manifest.packageFormat?.retail !== false
        || immutable.sha256 !== control.sha256 || Number(immutable.size) !== Number(control.size)
        || immutable.rebuildSubstitutionAllowed !== false || components.length !== 1
        || component?.type !== 'base' || component.contentId !== descriptor.contentId
        || component.adapterHint !== descriptor.adapterHint
        || component.metadata?.absolutePath !== control.absolutePath
        || component.sha256 !== control.sha256 || Number(component.size) !== Number(control.size)
        || !SHA256.test(String(component.sha256 || ''))) {
      throw failure('De geregistreerde distinct-controlpackageset wijkt af van de bevroren identiteit.', 'PS5_A8_CONTROL_PACKAGE_SET_DRIFT');
    }
    return packageSet;
  }

  function qualifyScan(scan, { requestStartedAt, receivedAt }) {
    const coverage = Array.isArray(scan?.root_coverage) ? scan.root_coverage : [];
    const games = Array.isArray(scan?.games) ? scan.games : [];
    if (!coverage.length || coverage.length > 32 || games.length > 20_000
        || coverage.some(row => {
          if (!row || String(row.coverage_state || '').toLowerCase() !== 'complete') return true;
          const namespaceState = String(row.namespace_state || 'present').toLowerCase();
          const evidence = String(row.coverage_evidence || 'direct-root-listing').toLowerCase();
          const root = normalizeRoot(row.root);
          const evidenceRoot = normalizeRoot(row.evidence_root);
          const missingSegment = String(row.missing_segment || '');
          const ancestorProven = evidence === 'complete-ancestor-listing'
            && evidenceRoot && /^[^/\\]{1,128}$/.test(missingSegment)
            && root.startsWith(`${evidenceRoot}${missingSegment}/`);
          return !['present', 'absent'].includes(namespaceState)
            || (namespaceState === 'absent' && evidence !== 'complete-parent-listing' && !ancestorProven);
        })) {
      throw failure('De verse consolescan dekt niet iedere aangevraagde installatieroot volledig.', 'PS5_A8_CONTROL_SCAN_INCOMPLETE');
    }
    const normalizedRoots = coverage.map(row => normalizeRoot(row.root));
    if (normalizedRoots.some(root => !root) || new Set(normalizedRoots).size !== normalizedRoots.length
        || REQUIRED_SCAN_ROOTS.some(required => !normalizedRoots.includes(required))) {
      throw failure('De verse consolescan dekt de canonieke interne en externe PS5-installatieroots niet exact.', 'PS5_A8_CONTROL_SCAN_SCOPE');
    }
    if (games.some(game => String(game?.game_id || '').trim().toUpperCase() === descriptor.titleId)) {
      throw failure(`${descriptor.titleId} is al aanwezig; de distinct-title control moet target-absent blijven.`, 'PS5_A8_CONTROL_TARGET_PRESENT');
    }
    const startedAt = Date.parse(String(scan.started_at || ''));
    const completedAt = Date.parse(String(scan.completed_at || ''));
    if (!String(scan.scan_id || '').slice(0, 128) || !Number.isFinite(startedAt) || !Number.isFinite(completedAt)) {
      throw failure('De verse consolescan mist een geldige identiteit of voltooiingstijd.', 'PS5_A8_CONTROL_SCAN_INCOMPLETE');
    }
    if (startedAt < requestStartedAt - SCAN_CLOCK_SKEW_MS || completedAt < startedAt
        || completedAt - startedAt > MAX_SCAN_DURATION_MS || completedAt > receivedAt + SCAN_CLOCK_SKEW_MS) {
      throw failure('De consolescan valt buiten het verse, geordende preflightvenster.', 'PS5_A8_CONTROL_SCAN_STALE');
    }
    return {
      scanId: String(scan.scan_id).slice(0, 128),
      startedAt, completedAt,
      roots: coverage.map(row => ({
        root: String(row.root || '').slice(0, 512),
        coverageState: 'complete',
        namespaceState: String(row.namespace_state || 'present').toLowerCase(),
        coverageEvidence: String(row.coverage_evidence || 'direct-root-listing').toLowerCase(),
        evidenceRoot: row.evidence_root ? normalizeRoot(row.evidence_root) : null,
        missingSegment: row.missing_segment ? String(row.missing_segment).slice(0, 128) : null,
        observedCount: Math.max(0, Number(row.observed_count || row.observed_games || 0)),
      })),
      observedTitleCount: games.length,
    };
  }

  async function plan(actorId) {
    if (planning) throw failure('Een andere A8-controlpreflight is nog actief.', 'PS5_A8_CONTROL_INSTALL_PLAN_BUSY');
    if (currentPlan && Number(now()) < currentPlan.publicPlan.expiresAt) throw failure('Er bestaat al een geldige eenmalige A8-controlpreflight.', 'PS5_A8_CONTROL_INSTALL_PLAN_BUSY');
    const boundActorDigest = actorDigest(actorId);
    currentPlan = null;
    planning = true;
    const requestStartedAt = Number(now());
    try {
      const control = assertControl();
      assertPackageSet(control);
      const scan = qualifyScan(await scanConsole(), { requestStartedAt, receivedAt: Number(now()) });
      const createdAt = Number(now());
      const body = {
      schema: planSchema,
      nonce: crypto.randomUUID(),
      createdAt,
      expiresAt: createdAt + ttlMs,
      titleId: descriptor.titleId,
      contentId: descriptor.contentId,
      packageSetId: Number(control.packageSetId),
      artifactSha256: control.sha256,
      artifactSize: Number(control.size),
      scan,
      targetAbsent: true,
      coverageComplete: true,
      grantsInstall: false,
      installed: false,
      launchVerified: false,
      productionRestorable: false,
      confirmation,
      };
      const publicPlan = deepFreeze({ ...body, planDigest: digest(body) });
      currentPlan = { publicPlan, actorDigest: boundActorDigest };
      return publicPlan;
    } finally { planning = false; }
  }

  async function start(input = {}, actorId) {
    if (planning) throw failure('De A8-controlpreflight is nog actief.', 'PS5_A8_CONTROL_INSTALL_PLAN_BUSY');
    if (!currentPlan) throw failure('Maak eerst een verse target-absent A8-controlpreflight.', 'PS5_A8_CONTROL_INSTALL_PLAN_REQUIRED');
    const plan = currentPlan.publicPlan;
    if (actorDigest(actorId) !== currentPlan.actorDigest) throw failure('De A8-controlinstallatie moet door dezelfde aangemelde sessie worden gestart.', 'PS5_A8_CONTROL_INSTALL_ACTOR_MISMATCH');
    if (Number(now()) >= plan.expiresAt) {
      currentPlan = null;
      throw failure('De A8-controlinstallatiepreflight is verlopen.', 'PS5_A8_CONTROL_INSTALL_PLAN_EXPIRED');
    }
    if (String(input.planDigest || '') !== plan.planDigest) {
      throw failure('De A8-controlinstallatiepreflight komt niet overeen.', 'PS5_A8_CONTROL_INSTALL_PLAN_MISMATCH');
    }
    if (String(input.confirmation || '') !== confirmation) {
      throw failure(`Exacte bevestiging vereist: ${confirmation}`, 'PS5_A8_CONTROL_INSTALL_CONFIRMATION');
    }
    const control = assertControl();
    const packageSet = assertPackageSet(control);
    if (plan.packageSetId !== Number(control.packageSetId)
        || plan.artifactSha256 !== control.sha256 || plan.artifactSize !== Number(control.size)) {
      throw failure('De A8-controlpackageset wijzigde na de preflight.', 'PS5_A8_CONTROL_INSTALL_PLAN_MISMATCH');
    }
    const consumedPlan = plan;
    currentPlan = null;
    const operation = await startInstall({
      packageSet,
      titleId: descriptor.titleId,
      preflightEvidence: {
        schema: planSchema,
        planDigest: consumedPlan.planDigest,
        titleId: consumedPlan.titleId,
        artifactSha256: consumedPlan.artifactSha256,
        targetAbsent: true,
        coverageComplete: true,
        scan: {
          scanId: consumedPlan.scan.scanId,
          completedAt: consumedPlan.scan.completedAt,
          rootCount: consumedPlan.scan.roots.length,
          coverageDigest: digest(consumedPlan.scan.roots),
        },
      },
    });
    return deepFreeze({
      ...operation,
      operationId: operation.id,
      planDigest: consumedPlan.planDigest,
      targetAbsentPreflight: { scanId: consumedPlan.scan.scanId, completedAt: consumedPlan.scan.completedAt },
      installed: false,
      postScanRequired: true,
      launchVerified: false,
      productionRestorable: false,
      automaticRetry: false,
    });
  }

  return Object.freeze({ plan, start, confirmation });
}

module.exports = { CONFIRMATION, PLAN_SCHEMA, REQUIRED_SCAN_ROOTS, createPs5FpkgDistinctControlInstallGate };
