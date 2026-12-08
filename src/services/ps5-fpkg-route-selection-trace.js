'use strict';

const SHA256 = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;
const TITLE_ID = /^[A-Z]{4}\d{5}$/;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SNAPSHOT_SCHEMA = 'chimera.p15-a7-route-selection-metrics.v1';

const METRIC_KEYS = Object.freeze([
  'nmountDispatch', 'nmountTrap', 'nmountEmulated',
  'debugRegisterArmAttempts', 'debugRegisterReadFailures',
  'debugRegisterPcbPointerFailures', 'debugRegisterPcbStateFailures',
  'debugRegisterStackPushFailures', 'debugRegisterPcbSetFailures',
  'debugRegisterWriteFailures', 'debugRegisterArmSuccesses',
  'debugRegisterRollbackRestoreFailures', 'debugRegisterFinishSuccesses',
  'debugRegisterFinishRestoreFailures',
  'mailboxTotal', 'mailboxFself', 'mailboxFpkg', 'mailboxNpdrm', 'mailboxUnhandled',
  'verifySuperBlockMailbox', 'verifySuperBlockEmulated',
]);

const LINE_FIELDS = Object.freeze({
  route: Object.freeze({
    nmount_dispatch: 'nmountDispatch', nmount_trap: 'nmountTrap', nmount_emu: 'nmountEmulated',
  }),
  dbgarm: Object.freeze({
    attempt: 'debugRegisterArmAttempts', read_fail: 'debugRegisterReadFailures',
    pcb_ptr_fail: 'debugRegisterPcbPointerFailures', pcb_state_fail: 'debugRegisterPcbStateFailures',
    stack_fail: 'debugRegisterStackPushFailures', pcb_set_fail: 'debugRegisterPcbSetFailures',
    write_fail: 'debugRegisterWriteFailures', armed: 'debugRegisterArmSuccesses',
    rollback_restore_fail: 'debugRegisterRollbackRestoreFailures', finish: 'debugRegisterFinishSuccesses',
    finish_restore_fail: 'debugRegisterFinishRestoreFailures',
  }),
  mailbox: Object.freeze({
    total: 'mailboxTotal', fself: 'mailboxFself', fpkg: 'mailboxFpkg',
    npdrm: 'mailboxNpdrm', unhandled: 'mailboxUnhandled',
  }),
  fpkg: Object.freeze({ verify: 'verifySuperBlockMailbox', verify_emu: 'verifySuperBlockEmulated' }),
});

const ARM_FAILURES = Object.freeze([
  ['debugRegisterReadFailures', 'debug_register_read_failed'],
  ['debugRegisterPcbPointerFailures', 'debug_register_pcb_pointer_failed'],
  ['debugRegisterPcbStateFailures', 'debug_register_pcb_state_failed'],
  ['debugRegisterStackPushFailures', 'debug_register_stack_push_failed'],
  ['debugRegisterPcbSetFailures', 'debug_register_pcb_set_failed'],
  ['debugRegisterWriteFailures', 'debug_register_write_failed'],
]);

function failure(message, code, details = null) {
  return Object.assign(new Error(message), { code, details });
}

function hash(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return SHA256.test(normalized) ? normalized : null;
}

function revision(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return REVISION.test(normalized) ? normalized : null;
}

function counter(value) {
  if (value == null || value === '') return null;
  const normalized = Number(value);
  return Number.isSafeInteger(normalized) && normalized >= 0 ? normalized : null;
}

function emptyMetrics() {
  return Object.fromEntries(METRIC_KEYS.map(key => [key, null]));
}

function normalizeMetrics(value = {}) {
  const result = emptyMetrics();
  for (const key of METRIC_KEYS) result[key] = counter(value?.[key]);
  return Object.freeze(result);
}

function rejectUnsafeLine(lineNumber, reason) {
  throw failure(
    'Kstuff-route-selectiesnapshot bevat niet-toegestane output.',
    'PS5_FPKG_ROUTE_SELECTION_TRACE_UNSAFE_LINE',
    Object.freeze({ lineNumber, reason }),
  );
}

function parseStrictFields(raw, mapping, metrics, lineNumber) {
  const fields = String(raw || '');
  const matches = [...fields.matchAll(/(?:^|\s)([a-z][a-z0-9_]*)=(\d+)(?=\s|$)/gi)];
  if (matches.length !== Object.keys(mapping).length || matches.map(match => match[0]).join('').trim() !== fields.trim()) {
    rejectUnsafeLine(lineNumber, 'field-shape');
  }
  const seen = new Set();
  for (const match of matches) {
    const name = String(match[1]).toLowerCase();
    if (!mapping[name]) rejectUnsafeLine(lineNumber, 'unknown-field');
    if (seen.has(name)) rejectUnsafeLine(lineNumber, 'duplicate-field');
    seen.add(name);
    metrics[mapping[name]] = counter(match[2]);
  }
  if (seen.size !== Object.keys(mapping).length) rejectUnsafeLine(lineNumber, 'missing-field');
}

function parseKstuffRouteSelectionSnapshot(raw, { sequence, sampledAt, runtimeFingerprint } = {}) {
  const expectedSequence = counter(sequence);
  const expectedSampledAt = counter(sampledAt);
  if (expectedSequence == null || expectedSampledAt == null) {
    throw failure('Route-selectiesnapshot mist een geldige sample-identiteit.', 'PS5_FPKG_ROUTE_SELECTION_TRACE_INVALID');
  }
  const metrics = emptyMetrics();
  const seen = new Set();
  const lines = String(raw || '').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    const lineNumber = index + 1;
    if (rawLine.includes('\0')) rejectUnsafeLine(lineNumber, 'nul-byte');
    const line = rawLine.trim();
    if (!line) continue;
    if (line === `schema=${SNAPSHOT_SCHEMA}`) {
      if (seen.has('schema')) rejectUnsafeLine(lineNumber, 'duplicate-line');
      seen.add('schema');
      continue;
    }
    if (line === 'status=attached') {
      if (seen.has('status')) rejectUnsafeLine(lineNumber, 'duplicate-line');
      seen.add('status');
      continue;
    }
    const sampleMatch = line.match(/^sample=(\d+)$/);
    if (sampleMatch) {
      if (seen.has('sample')) rejectUnsafeLine(lineNumber, 'duplicate-line');
      if (counter(sampleMatch[1]) !== expectedSequence) rejectUnsafeLine(lineNumber, 'sample-mismatch');
      seen.add('sample');
      continue;
    }
    const metricMatch = line.match(/^([a-z][a-z0-9_]*)\s+(.+)$/);
    const prefix = metricMatch?.[1]?.toLowerCase();
    if (prefix && LINE_FIELDS[prefix]) {
      if (seen.has(prefix)) rejectUnsafeLine(lineNumber, 'duplicate-line');
      parseStrictFields(metricMatch[2], LINE_FIELDS[prefix], metrics, lineNumber);
      seen.add(prefix);
      continue;
    }
    rejectUnsafeLine(lineNumber, 'unknown-line');
  }
  const required = ['schema', 'status', 'sample', ...Object.keys(LINE_FIELDS)];
  if (required.some(name => !seen.has(name))) rejectUnsafeLine(0, 'missing-line');
  const fingerprint = hash(runtimeFingerprint);
  if (!fingerprint) throw failure('Route-selectiesnapshot mist een exacte runtimefingerprint.', 'PS5_FPKG_ROUTE_SELECTION_TRACE_RUNTIME_DRIFT');
  return Object.freeze({
    schema: 'chimera.ps5-fpkg-route-selection-snapshot.v1',
    sequence: expectedSequence,
    sampledAt: expectedSampledAt,
    runtimeFingerprint: fingerprint,
    metrics: Object.freeze(metrics),
  });
}

function normalizeRuntime(value = {}) {
  const result = Object.freeze({
    product: String(value.product || '').trim(),
    version: String(value.version || '').trim(),
    revision: revision(value.revision),
    payloadSha256: hash(value.payloadSha256),
    loaderSha256: hash(value.loaderSha256),
    readerSha256: hash(value.readerSha256),
    observabilityProfile: String(value.observabilityProfile || '').trim(),
    identityStatus: String(value.identityStatus || '').trim().toLowerCase(),
    traceEligible: value.traceEligible === true,
    firmware: String(value.firmware || '').trim(),
    fingerprint: hash(value.fingerprint),
  });
  if (result.identityStatus !== 'exact' || result.traceEligible !== true || !result.product || !result.version
      || !result.revision || !result.payloadSha256 || !result.loaderSha256 || !result.readerSha256
      || !result.observabilityProfile || !result.fingerprint) {
    throw failure('Route-selectiebewijs vereist exact geattesteerde semantic-only runtimebytes.', 'PS5_FPKG_ROUTE_SELECTION_RUNTIME_UNPROVEN', result);
  }
  return result;
}

function normalizeSnapshot(value, runtimeFingerprint) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (hash(value.runtimeFingerprint) !== runtimeFingerprint) {
    throw failure('Route-selectiesnapshot wijkt af van de geattesteerde runtime.', 'PS5_FPKG_ROUTE_SELECTION_TRACE_RUNTIME_DRIFT');
  }
  return Object.freeze({
    sequence: counter(value.sequence),
    sampledAt: counter(value.sampledAt),
    runtimeFingerprint,
    metrics: normalizeMetrics(value.metrics),
  });
}

function metricDelta(pre, post) {
  const delta = emptyMetrics();
  let reset = false;
  for (const key of METRIC_KEYS) {
    const before = pre?.metrics?.[key];
    const after = post?.metrics?.[key];
    if (before == null || after == null || after < before) {
      delta[key] = null;
      if (before != null && after != null && after < before) reset = true;
    } else {
      delta[key] = after - before;
    }
  }
  return Object.freeze({ delta: Object.freeze(delta), continuity: reset ? 'counter-reset-or-drift' : 'continuous' });
}

function classify(delta) {
  const armFailures = ARM_FAILURES.filter(([key]) => delta[key] > 0);
  if (delta.nmountDispatch !== 1 || delta.debugRegisterArmAttempts !== 1) {
    return { outcomeUnknown: true, outcomeReason: 'launch_scope_ambiguous' };
  }
  if (armFailures.length > 1 || delta.debugRegisterArmSuccesses > 1
      || delta.debugRegisterFinishSuccesses > 1) {
    return { outcomeUnknown: true, outcomeReason: 'arming_outcome_ambiguous' };
  }
  if (delta.debugRegisterRollbackRestoreFailures > 0 || delta.debugRegisterFinishRestoreFailures > 0) {
    return { outcomeUnknown: true, outcomeReason: 'debug_register_restore_failed' };
  }
  if (armFailures.length === 1) {
    if (delta.debugRegisterArmSuccesses !== 0 || delta.debugRegisterFinishSuccesses !== 0) {
      return { outcomeUnknown: true, outcomeReason: 'arming_outcome_ambiguous' };
    }
    return {
      outcomeUnknown: false,
      firstFailedStage: armFailures[0][1],
      normalizedFailure: 'PS5_FPKG_DEBUG_REGISTER_ARM_FAILED',
    };
  }
  if (delta.debugRegisterArmSuccesses !== 1) {
    return { outcomeUnknown: true, outcomeReason: 'arming_outcome_missing' };
  }
  if (delta.debugRegisterFinishSuccesses !== 1) {
    return { outcomeUnknown: true, outcomeReason: 'debug_register_finalization_missing' };
  }
  if (delta.mailboxTotal === 0) {
    return {
      outcomeUnknown: false,
      firstFailedStage: 'mailbox_target_not_invoked_during_nmount',
      normalizedFailure: 'PS5_FPKG_MAILBOX_TARGET_NOT_REACHED',
    };
  }
  if (delta.mailboxFpkg === 0 && delta.mailboxUnhandled > 0) {
    return {
      outcomeUnknown: false,
      firstFailedStage: 'mailbox_route_unrecognized_for_fpkg',
      normalizedFailure: 'PS5_FPKG_MAILBOX_ROUTE_UNRECOGNIZED',
    };
  }
  if (delta.mailboxFpkg === 0) {
    return {
      outcomeUnknown: false,
      firstFailedStage: 'mailbox_route_not_fpkg',
      normalizedFailure: 'PS5_FPKG_MAILBOX_ROUTE_NOT_FPKG',
    };
  }
  if (delta.verifySuperBlockMailbox === 0) {
    return {
      outcomeUnknown: false,
      firstFailedStage: 'fpkg_mailbox_non_verify_superblock_route',
      normalizedFailure: 'PS5_FPKG_VERIFY_SUPERBLOCK_NOT_REACHED',
    };
  }
  return { outcomeUnknown: false, firstFailedStage: null, normalizedFailure: null };
}

function createPs5FpkgRouteSelectionTrace(input = {}) {
  const operationId = String(input.operationId || '').trim().toLowerCase();
  const titleId = String(input.titleId || '').trim().toUpperCase();
  if (!OPERATION_ID.test(operationId) || !TITLE_ID.test(titleId)) {
    throw failure('Route-selectietrace mist exacte operatie- of titelidentiteit.', 'PS5_FPKG_ROUTE_SELECTION_TRACE_INVALID');
  }
  const runtime = normalizeRuntime(input.runtime);
  const pre = normalizeSnapshot(input.pre, runtime.fingerprint);
  const post = normalizeSnapshot(input.post, runtime.fingerprint);
  const interrupted = input.interrupted === true;
  if (!pre || (!post && !interrupted)) {
    throw failure('Route-selectietrace vereist pre- en postmetrics.', 'PS5_FPKG_ROUTE_SELECTION_TRACE_INCOMPLETE');
  }
  if (pre?.sequence != null && post?.sequence != null && post.sequence <= pre.sequence) {
    throw failure('Route-selectiemetrics zijn stale of verkeerd geordend.', 'PS5_FPKG_ROUTE_SELECTION_TRACE_STALE');
  }
  const computed = post ? metricDelta(pre, post) : Object.freeze({ delta: Object.freeze(emptyMetrics()), continuity: 'interrupted' });
  let classification = interrupted
    ? { outcomeUnknown: true, outcomeReason: 'interrupted' }
    : classify(computed.delta);
  if (computed.continuity !== 'continuous') classification = { outcomeUnknown: true, outcomeReason: computed.continuity };
  if (counter(input.launchRequests) !== 1 || input.retryPerformed === true) {
    classification = { outcomeUnknown: true, outcomeReason: 'launch_ledger_invalid' };
  }
  const delta = computed.delta;
  const debugRegisterArmed = delta.debugRegisterArmSuccesses == null ? null : delta.debugRegisterArmSuccesses > 0;
  const mailboxTargetReached = delta.mailboxTotal == null ? null : delta.mailboxTotal > 0;
  const fpkgMailboxRecognized = delta.mailboxFpkg == null ? null : delta.mailboxFpkg > 0;
  const verifySuperBlockReached = delta.verifySuperBlockMailbox == null ? null : delta.verifySuperBlockMailbox > 0;
  const verifySuperBlockEmulated = delta.verifySuperBlockEmulated == null ? null : delta.verifySuperBlockEmulated > 0;
  const restoreFailure = (delta.debugRegisterRollbackRestoreFailures || 0) + (delta.debugRegisterFinishRestoreFailures || 0);
  const finishSuccess = delta.debugRegisterFinishSuccesses;
  const debugRegistersRestored = debugRegisterArmed === true
    ? (restoreFailure === 0 && finishSuccess === 1)
    : null;
  return Object.freeze({
    schema: 'chimera.ps5-fpkg-route-selection-trace.v1',
    operationId,
    titleId,
    status: classification.outcomeUnknown ? 'outcome_unknown' : 'observed',
    outcomeReason: classification.outcomeUnknown ? classification.outcomeReason : null,
    runtime,
    launchRequests: counter(input.launchRequests),
    retryPerformed: input.retryPerformed === true,
    metricContinuity: computed.continuity,
    delta,
    route: Object.freeze({
      nmountDispatched: delta.nmountDispatch === 1,
      debugRegisterArmed,
      mailboxTargetReached,
      fpkgMailboxRecognized,
      verifySuperBlockReached,
      verifySuperBlockEmulated,
    }),
    recovery: Object.freeze({
      debugRegistersRestored,
      rollbackRestoreFailures: delta.debugRegisterRollbackRestoreFailures,
      finishRestoreFailures: delta.debugRegisterFinishRestoreFailures,
    }),
    firstFailedStage: classification.outcomeUnknown ? 'unknown' : classification.firstFailedStage,
    normalizedFailure: classification.outcomeUnknown ? null : classification.normalizedFailure,
    productionRestorable: false,
  });
}

module.exports = {
  METRIC_KEYS,
  createPs5FpkgRouteSelectionTrace,
  parseKstuffRouteSelectionSnapshot,
};
