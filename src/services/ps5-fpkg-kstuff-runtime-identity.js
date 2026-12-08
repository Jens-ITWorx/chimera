'use strict';

const SHA256 = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;

const P15_R4_KSTUFF_RUNTIME = Object.freeze({
  product: 'EchoStretch/kstuff-lite',
  version: '1.10',
  revision: '3b2ab4a16ba43c8ab38daf7ec83cc297014e0e47',
  firmware: '9.60',
  loaderSha256: '31716863903a887b51785d3dfd2f6ac3980cae1fa2ea0dff73c98d701ae8c5cf',
  payloadSha256: 'ef0705222975cba8f6f953810a014eba29c48c2f6e61147082327e40fce69b86',
  readerSha256: '64ee055db7044407baeba45b5ce6213fbebd451d9346e27e50a12ee3dd45f0a6',
  autoloadManifestSha256: 'f9f5670aaffb9b8dcf457abcfd28ba2fa614c7deca89855dbc7597ff7695481a',
  observabilityProfile: 'chimera-p15-a7-route-selection-v1',
  semanticOnly: true,
});

function text(value) { return String(value || '').trim(); }
function hash(value) { const normalized = text(value).toLowerCase(); return SHA256.test(normalized) ? normalized : null; }
function revision(value) { const normalized = text(value).toLowerCase(); return REVISION.test(normalized) ? normalized : null; }

function classifyPs5FpkgKstuffRuntimeIdentity(input = {}) {
  const expectedInput = input.expected && typeof input.expected === 'object' ? input.expected : {};
  const observedInput = input.observed && typeof input.observed === 'object' ? input.observed : {};
  const transitionInput = observedInput.loadTransition && typeof observedInput.loadTransition === 'object' ? observedInput.loadTransition : {};
  const processInventoryComplete = observedInput.processInventoryComplete === true
    && Array.isArray(observedInput.processes);
  const processes = (processInventoryComplete ? observedInput.processes : [])
    .map(process => ({ pid: Number(process?.pid), name: text(process?.name || process?.comm) }))
    .filter(process => Number.isSafeInteger(process.pid) && process.pid > 0 && /kstuff/i.test(process.name))
    .sort((left, right) => left.pid - right.pid);
  const expected = Object.freeze({
    product: text(expectedInput.product),
    version: text(expectedInput.version),
    revision: revision(expectedInput.revision),
    firmware: text(expectedInput.firmware),
    loaderSha256: hash(expectedInput.loaderSha256),
    payloadSha256: hash(expectedInput.payloadSha256),
    readerSha256: hash(expectedInput.readerSha256),
    autoloadManifestSha256: hash(expectedInput.autoloadManifestSha256),
    observabilityProfile: text(expectedInput.observabilityProfile),
    semanticOnly: expectedInput.semanticOnly === true,
  });
  const observed = Object.freeze({
    loaderSha256: hash(observedInput.loaderSha256),
    payloadSha256: hash(observedInput.payloadSha256),
    readerSha256: hash(observedInput.readerSha256),
    processInventoryComplete,
    processes: Object.freeze(processes.map(process => Object.freeze(process))),
    loadTransition: Object.freeze({
      autoloadManifestSha256: hash(transitionInput.autoloadManifestSha256),
      loaderExecuted: transitionInput.loaderExecuted === true,
      payloadProcessObserved: transitionInput.payloadProcessObserved === true,
      readerExecutedAfterPayload: transitionInput.readerExecutedAfterPayload === true,
    }),
  });
  const expectedComplete = Boolean(
    expected.product && expected.version && expected.revision && expected.firmware
    && expected.loaderSha256 && expected.payloadSha256 && expected.readerSha256
    && expected.autoloadManifestSha256 && expected.observabilityProfile
  );
  const observedComplete = Boolean(
    observed.loaderSha256 && observed.payloadSha256 && observed.readerSha256
    && observed.loadTransition.autoloadManifestSha256
    && observed.loadTransition.loaderExecuted
    && observed.loadTransition.payloadProcessObserved
    && observed.loadTransition.readerExecutedAfterPayload
  );
  const hashesMatch = expectedComplete && observedComplete
    && expected.loaderSha256 === observed.loaderSha256
    && expected.payloadSha256 === observed.payloadSha256
    && expected.readerSha256 === observed.readerSha256
    && expected.autoloadManifestSha256 === observed.loadTransition.autoloadManifestSha256;
  const processAmbiguous = processInventoryComplete && processes.length > 1;
  const processUnproven = !processInventoryComplete || processes.length !== 1;
  const status = processAmbiguous ? 'ambiguous'
    : !expectedComplete || !observedComplete || processUnproven ? 'unproven'
    : (hashesMatch ? 'exact' : 'mismatch');
  return Object.freeze({
    schema: 'chimera.ps5-fpkg-kstuff-runtime-identity.v1',
    status,
    traceEligible: status === 'exact' && expected.semanticOnly,
    ineligibleReason: status === 'exact' && !expected.semanticOnly ? 'observability-profile-exceeds-semantic-boundary' : null,
    expected,
    observed,
    productionRestorable: false,
  });
}

function classifyPs5FpkgKstuffRuntimeObservation(runtimeObservation = {}) {
  const inventoryComplete = runtimeObservation.inventoryComplete === true
    && Array.isArray(runtimeObservation.kstuffProcesses);
  const processes = Array.isArray(runtimeObservation.kstuffProcesses) ? runtimeObservation.kstuffProcesses : [];
  // The reviewed A7 reader emits semantic counters, not a current-boot,
  // PID-bound execution receipt. Free-text syslog and hashes of files at rest
  // cannot supply that missing contract, even when their strings match.
  const identity = classifyPs5FpkgKstuffRuntimeIdentity({
    expected: P15_R4_KSTUFF_RUNTIME,
    observed: {
      processInventoryComplete: inventoryComplete,
      processes,
      loadTransition: { payloadProcessObserved: inventoryComplete && processes.length > 0 },
    },
  });
  return Object.freeze({
    ...identity,
    evidenceContract: Object.freeze({
      status: 'unavailable',
      reason: 'kstuff_current_boot_execution_receipt_unavailable',
      source: 'ps5upload-runtime-process-inventory',
      cleanRuntimeRequired: identity.status === 'ambiguous',
    }),
  });
}

module.exports = { P15_R4_KSTUFF_RUNTIME, classifyPs5FpkgKstuffRuntimeIdentity, classifyPs5FpkgKstuffRuntimeObservation };
