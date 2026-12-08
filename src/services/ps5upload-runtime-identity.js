'use strict';

const SHA256 = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;
const LANES = new Set(['production', 'diagnostic']);

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function text(value) { return String(value || '').trim(); }
function hash(value) {
  const normalized = text(value).toLowerCase();
  return SHA256.test(normalized) ? normalized : null;
}
function revision(value) {
  const normalized = text(value).toLowerCase();
  return REVISION.test(normalized) ? normalized : null;
}
function observedArtifact(value = {}) {
  return Object.freeze({
    version: text(value.version),
    revision: revision(value.revision),
    sha256: hash(value.sha256),
    evidence: text(value.evidence),
    diagnosticIdentity: text(value.diagnosticIdentity) || null,
  });
}
function discrepancy(code, expected, observed) { return Object.freeze({ code, expected: expected || null, observed: observed || null }); }

function classifyPs5UploadRuntimeIdentity(input = {}) {
  const lane = LANES.has(input.lane) ? input.lane : 'production';
  const expectedInput = input.expected && typeof input.expected === 'object' ? input.expected : {};
  const observedInput = input.observed && typeof input.observed === 'object' ? input.observed : {};
  const expected = Object.freeze({
    version: text(expectedInput.version),
    revision: revision(expectedInput.revision),
    engineSha256: hash(expectedInput.engineSha256),
    payloadSha256: hash(expectedInput.payloadSha256),
    dpiSha256: hash(expectedInput.dpiSha256),
    diagnostic: expectedInput.diagnostic && typeof expectedInput.diagnostic === 'object' ? Object.freeze({
      identity: text(expectedInput.diagnostic.identity),
      baseRevision: revision(expectedInput.diagnostic.baseRevision),
      sourceSha256: hash(expectedInput.diagnostic.sourceSha256),
      diffSha256: hash(expectedInput.diagnostic.diffSha256),
    }) : null,
  });
  const engine = observedArtifact(observedInput.engine);
  const payload = observedArtifact(observedInput.payload);
  const dpiActive = observedInput.dpi?.active === true;
  const dpi = dpiActive ? observedArtifact(observedInput.dpi) : Object.freeze({ active: false });
  const discrepancies = [];

  const expectedComplete = Boolean(expected.version && expected.revision && expected.engineSha256 && expected.payloadSha256);
  const observedComplete = Boolean(engine.sha256 && payload.sha256 && engine.evidence && payload.evidence);
  let diagnosticComplete = true;
  if (lane === 'diagnostic') {
    diagnosticComplete = Boolean(
      expected.diagnostic?.identity
      && expected.diagnostic.baseRevision === expected.revision
      && expected.diagnostic.sourceSha256
      && expected.diagnostic.diffSha256
      && engine.diagnosticIdentity === expected.diagnostic.identity
      && payload.diagnosticIdentity === expected.diagnostic.identity
    );
  } else if (expected.diagnostic || engine.diagnosticIdentity || payload.diagnosticIdentity) {
    diagnosticComplete = false;
  }

  if (engine.sha256 === expected.engineSha256 && engine.version && engine.version !== expected.version) discrepancies.push(discrepancy('engine-version-label-mismatch', expected.version, engine.version));
  if (payload.sha256 === expected.payloadSha256 && payload.version && payload.version !== expected.version) discrepancies.push(discrepancy('payload-version-label-mismatch', expected.version, payload.version));
  if (engine.sha256 === expected.engineSha256 && engine.revision && engine.revision !== expected.revision) discrepancies.push(discrepancy('engine-revision-label-mismatch', expected.revision, engine.revision));
  if (payload.sha256 === expected.payloadSha256 && payload.revision && payload.revision !== expected.revision) discrepancies.push(discrepancy('payload-revision-label-mismatch', expected.revision, payload.revision));

  let status;
  if (!expectedComplete || !observedComplete || !diagnosticComplete || (dpiActive && (!expected.dpiSha256 || !dpi.sha256 || !dpi.evidence))) {
    status = 'unproven';
  } else if (engine.sha256 === expected.engineSha256 && payload.sha256 === expected.payloadSha256 && (!dpiActive || dpi.sha256 === expected.dpiSha256)) {
    status = 'exact';
  } else {
    const engineVersion = engine.version;
    const payloadVersion = payload.version;
    const versionsSplit = Boolean(engineVersion && payloadVersion && engineVersion !== payloadVersion);
    const expectedMatchesSplit = (engine.sha256 === expected.engineSha256) !== (payload.sha256 === expected.payloadSha256);
    status = versionsSplit || expectedMatchesSplit ? 'split' : 'stale';
  }

  return Object.freeze({
    schema: 'chimera.ps5upload-runtime-identity.v1',
    lane,
    status,
    mutationAllowed: status === 'exact',
    expected,
    engine: Object.freeze({
      version: engine.version || null,
      revision: engine.revision,
      expectedSha256: expected.engineSha256,
      observedSha256: engine.sha256,
      evidence: engine.evidence || null,
      diagnosticIdentity: engine.diagnosticIdentity,
    }),
    payload: Object.freeze({
      version: payload.version || null,
      revision: payload.revision,
      expectedSha256: expected.payloadSha256,
      observedSha256: payload.sha256,
      evidence: payload.evidence || null,
      diagnosticIdentity: payload.diagnosticIdentity,
    }),
    dpi: dpiActive ? Object.freeze({
      active: true,
      version: dpi.version || null,
      revision: dpi.revision,
      expectedSha256: expected.dpiSha256,
      observedSha256: dpi.sha256,
      evidence: dpi.evidence || null,
    }) : Object.freeze({ active: false, expectedSha256: expected.dpiSha256 }),
    discrepancies: Object.freeze(discrepancies),
  });
}

function assertMutationRuntimeIdentity(identity) {
  const status = text(identity?.status).toLowerCase();
  if (identity?.mutationAllowed === true && status === 'exact') return identity;
  const suffix = ['split', 'stale', 'unproven'].includes(status) ? status.toUpperCase() : 'UNPROVEN';
  throw failure('PS5Upload-mutatie geblokkeerd: engine- en payloadbytes vormen geen exact geattesteerde runtime.', `PS5_FPKG_RUNTIME_IDENTITY_${suffix}`, identity || null);
}

module.exports = { classifyPs5UploadRuntimeIdentity, assertMutationRuntimeIdentity };
