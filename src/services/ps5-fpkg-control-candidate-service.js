'use strict';

const crypto = require('node:crypto');
const { qualifyA8ControlOperation } = require('./ps5-fpkg-a8-control-qualification');

const TITLE_ID = /^[A-Z]{4}\d{5}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const STATE_ORDER = Object.freeze({
  qualified_full_fpkg_route: 0,
  installed_launch_qualification_required: 1,
  install_preflight_required: 2,
  installed_launch_evidence_rejected: 3,
});

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function digest(value) {
  return crypto.createHash('sha256').update(stable(value)).digest('hex');
}

function validTitle(value) {
  const result = String(value || '').trim().toUpperCase();
  return TITLE_ID.test(result) ? result : null;
}

function parseJson(value) {
  try {
    const parsed = JSON.parse(String(value || ''));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function operationTime(operation) {
  const value = Number(operation?.updatedAt || operation?.createdAt || 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function hasArtifactBoundInstallEvidence(operation, install) {
  const components = Array.isArray(operation?.components) ? operation.components : [];
  const installedObservedAt = Number(operation?.installedObservedAt);
  const cachedObservedAt = Number(install?.last_seen_at);
  return Number.isSafeInteger(Number(operation?.packageSetId)) && Number(operation.packageSetId) > 0
    && SHA256.test(String(operation?.packageIdentitySha256 || ''))
    && components.length > 0
    && components.every(component => String(component?.componentId || '').length > 0
      && SHA256.test(String(component?.sha256 || '').toLowerCase())
      && Number.isSafeInteger(Number(component?.size)) && Number(component.size) > 0)
    && operation.evidence && typeof operation.evidence === 'object' && !Array.isArray(operation.evidence)
    && Number.isSafeInteger(installedObservedAt) && installedObservedAt > 0
    && Number.isSafeInteger(cachedObservedAt) && cachedObservedAt > 0
    && installedObservedAt === cachedObservedAt;
}

function proveOperationArtifacts(operation, titleId) {
  const components = Array.isArray(operation?.components) ? operation.components : [];
  const artifacts = Array.isArray(operation?.launchEvidence?.runtime?.artifacts)
    ? operation.launchEvidence.runtime.artifacts : [];
  if (!SHA256.test(String(operation?.packageIdentitySha256 || ''))
      || !components.length || artifacts.length !== components.length
      || !operation.evidence || typeof operation.evidence !== 'object'
      || !Number.isSafeInteger(Number(operation.installedObservedAt)) || Number(operation.installedObservedAt) <= 0) {
    throw Object.assign(new Error('A8 control artifact evidence is incomplete.'), { code: 'P15_A8_CONTROL_ARTIFACT_EVIDENCE_MISMATCH' });
  }
  for (const component of components) {
    const hash = String(component.sha256 || '').toLowerCase();
    const match = artifacts.find(artifact => String(artifact.componentId) === String(component.componentId)
      && String(artifact.sha256 || '').toLowerCase() === hash
      && Number(artifact.size) === Number(component.size)
      && String(artifact.titleId || '').toUpperCase() === titleId);
    if (!SHA256.test(hash) || !match) {
      throw Object.assign(new Error('A8 control artifact evidence does not match the immutable component manifest.'), { code: 'P15_A8_CONTROL_ARTIFACT_EVIDENCE_MISMATCH' });
    }
  }
  return {
    fakePackage: true,
    artifactSha256: String(operation.packageIdentitySha256).toLowerCase(),
    installedEvidenceSha256: digest({
      titleId, installedObservedAt: Number(operation.installedObservedAt), evidence: operation.evidence,
    }),
  };
}

function installedRows(db) {
  const rows = db.runQuery(`
    SELECT t.title_id,t.name,ci.installed_version,ci.install_state,ci.format,ci.last_seen_at
    FROM console_installs ci
    JOIN titles t ON t.id=ci.title_id
    WHERE t.platform='ps5' AND ci.install_state='observed'
    ORDER BY ci.last_seen_at DESC,ci.id DESC
  `);
  const newest = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const titleId = validTitle(row.title_id);
    if (titleId && !newest.has(titleId)) newest.set(titleId, { ...row, titleId });
  }
  return newest;
}

function packageSetRows(db) {
  const rows = db.runQuery(`
    SELECT ps.id AS package_set_id,t.title_id,t.name,ps.platform,ps.manifest_json,
           pc.id AS component_id,pc.component_type,pc.size_bytes,pc.sha256,pc.metadata_json
    FROM package_sets ps
    JOIN titles t ON t.id=ps.title_id
    LEFT JOIN package_components pc ON pc.package_set_id=ps.id
    WHERE ps.platform='ps5'
    ORDER BY ps.updated_at DESC,ps.id DESC,pc.order_index ASC,pc.id ASC
  `);
  const sets = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = Number(row.package_set_id);
    const titleId = validTitle(row.title_id);
    if (!Number.isSafeInteger(id) || id <= 0 || !titleId) continue;
    if (!sets.has(id)) sets.set(id, {
      id, titleId, name: String(row.name || titleId).slice(0, 256),
      manifest: parseJson(row.manifest_json), components: [],
    });
    if (row.component_id != null) sets.get(id).components.push({
      id: Number(row.component_id), type: String(row.component_type || ''),
      size: Number(row.size_bytes), sha256: String(row.sha256 || '').toLowerCase(),
      metadata: parseJson(row.metadata_json),
    });
  }
  return [...sets.values()];
}

function createPs5FpkgControlCandidateService({ db, listOperations, now = Date.now } = {}) {
  if (!db || typeof db.runQuery !== 'function' || typeof listOperations !== 'function') {
    throw new TypeError('A8 cached control candidates require a database and operation reader.');
  }

  function listCached() {
    const generatedAt = Number(now());
    const installs = installedRows(db);
    const operations = (Array.isArray(listOperations()) ? listOperations() : [])
      .filter(operation => validTitle(operation?.titleId))
      .sort((left, right) => operationTime(right) - operationTime(left));
    const candidates = [];

    for (const install of installs.values()) {
      const operation = operations.find(item => validTitle(item.titleId) === install.titleId) || null;
      const base = {
        titleId: install.titleId,
        name: String(install.name || install.titleId).slice(0, 256),
        installed: true,
        installedVersion: String(install.installed_version || '').slice(0, 64) || null,
        installedEvidenceAt: Number.isSafeInteger(Number(install.last_seen_at)) ? Number(install.last_seen_at) : null,
        operationId: operation ? String(operation.id || '').slice(0, 128) || null : null,
        operationStatus: operation ? String(operation.status || '').slice(0, 64) || null : null,
        packageSetId: Number.isSafeInteger(Number(operation?.packageSetId)) ? Number(operation.packageSetId) : null,
        qualificationDigest: null,
      };
      if (!operation || !hasArtifactBoundInstallEvidence(operation, install)) {
        candidates.push({
          ...base, state: 'installed_launch_evidence_rejected',
          reasonCode: 'P15_A8_CONTROL_INSTALLED_ARTIFACT_IDENTITY_UNPROVEN',
          nextAction: 'select-distinct-title-or-establish-artifact-bound-install-evidence',
        });
        continue;
      }
      if (operation.status === 'installed_observed') {
        candidates.push({ ...base, state: 'installed_launch_qualification_required', reasonCode: 'P15_A8_CONTROL_LAUNCH_PROOF_REQUIRED', nextAction: 'separate-exact-confirmed-launch-qualification' });
        continue;
      }
      if (operation.status !== 'launch_verified') {
        candidates.push({ ...base, state: 'installed_launch_evidence_rejected', reasonCode: 'P15_A8_CONTROL_OPERATION_UNQUALIFIED', nextAction: 'select-another-installed-fpkg' });
        continue;
      }
      try {
        const qualification = qualifyA8ControlOperation({
          operation,
          sourceEvidenceSha256: digest(operation),
          packageClass: 'fpkg',
          packageEvidence: proveOperationArtifacts(operation, install.titleId),
        });
        candidates.push({
          ...base, state: 'qualified_full_fpkg_route', reasonCode: null,
          qualificationDigest: qualification.qualificationDigest,
          stableDurationMs: qualification.stableDurationMs,
          nextAction: 'eligible-for-a8-control-freeze',
        });
      } catch (error) {
        candidates.push({
          ...base, state: 'installed_launch_evidence_rejected',
          reasonCode: /^P15_A8_[A-Z0-9_]+$/.test(String(error?.code || '')) ? error.code : 'P15_A8_CONTROL_OPERATION_UNQUALIFIED',
          nextAction: 'select-another-installed-fpkg',
        });
      }
    }

    const represented = new Set(candidates.map(item => item.titleId));
    for (const set of packageSetRows(db)) {
      if (represented.has(set.titleId) || set.manifest?.packageFormat?.container !== 'FIH'
          || !set.components.length || !set.components.every(component =>
            Number.isSafeInteger(component.size) && component.size > 0
            && SHA256.test(component.sha256)
            && typeof component.metadata?.absolutePath === 'string' && component.metadata.absolutePath.length > 0)) continue;
      candidates.push({
        titleId: set.titleId, name: set.name, installed: false, installedVersion: null,
        installedEvidenceAt: null, operationId: null, operationStatus: null,
        packageSetId: set.id, qualificationDigest: null,
        state: 'install_preflight_required', reasonCode: 'P15_A8_CONTROL_NOT_INSTALLED',
        nextAction: 'read-only-install-preflight-then-separate-exact-confirmation',
      });
      represented.add(set.titleId);
    }

    candidates.sort((left, right) => (STATE_ORDER[left.state] ?? 99) - (STATE_ORDER[right.state] ?? 99)
      || left.titleId.localeCompare(right.titleId));
    const counts = {
      qualifiedFullRoute: candidates.filter(item => item.state === 'qualified_full_fpkg_route').length,
      installedNeedsQualification: candidates.filter(item => item.state === 'installed_launch_qualification_required').length,
      installPreflightRequired: candidates.filter(item => item.state === 'install_preflight_required').length,
      rejected: candidates.filter(item => item.state === 'installed_launch_evidence_rejected').length,
    };
    return deepFreeze({
      schema: 'chimera.p15-a8-control-candidates.v1', generatedAt,
      source: 'cached-only-no-console-scan', counts, candidates,
      consoleContacted: false, scanStarted: false, grantsLiveAction: false,
      installationAuthorized: false, launchAuthorized: false,
    });
  }

  return Object.freeze({ listCached });
}

module.exports = { createPs5FpkgControlCandidateService };
