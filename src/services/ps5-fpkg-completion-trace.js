'use strict';

const SHA256 = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;
const TITLE_ID = /^[A-Z]{4}\d{5}$/;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SNAPSHOT_SCHEMA = 'chimera.p15-a8-completion-metrics.v1';
const MAX_SNAPSHOT_BYTES = 8192;

const METRIC_KEYS = Object.freeze([
  'nmountDispatch',
  'taggedArmAttempts', 'taggedReadFailures', 'taggedPcbPointerFailures',
  'taggedPcbStateFailures', 'taggedStackPushFailures', 'taggedPcbSetFailures',
  'taggedWriteFailures', 'taggedArmSuccesses', 'taggedRollbackRestoreFailures',
  'taggedFinishEntries', 'taggedFinishPeekFailures',
  'taggedFinishRestoreFailures', 'taggedFinishSuccesses',
  'mailboxTotal', 'mailboxFpkg', 'mailboxUnhandled',
  'verifySuperBlockMailbox', 'verifySuperBlockEmulated',
]);

const LINE_FIELDS = Object.freeze({
  route: Object.freeze({ nmount_dispatch: 'nmountDispatch' }),
  mailbox: Object.freeze({ total: 'mailboxTotal', fpkg: 'mailboxFpkg', unhandled: 'mailboxUnhandled' }),
  fpkg: Object.freeze({ verify: 'verifySuperBlockMailbox', verify_emu: 'verifySuperBlockEmulated' }),
});

const COMPLETION_FIELDS = Object.freeze({
  attempt: 'taggedArmAttempts', read_fail: 'taggedReadFailures',
  pcb_ptr_fail: 'taggedPcbPointerFailures', pcb_state_fail: 'taggedPcbStateFailures',
  stack_fail: 'taggedStackPushFailures', pcb_set_fail: 'taggedPcbSetFailures',
  write_fail: 'taggedWriteFailures', armed: 'taggedArmSuccesses',
  rollback_restore_fail: 'taggedRollbackRestoreFailures', finish_entry: 'taggedFinishEntries',
  finish_peek_fail: 'taggedFinishPeekFailures', finish_restore_fail: 'taggedFinishRestoreFailures',
  finish: 'taggedFinishSuccesses',
});

const ARM_FAILURES = Object.freeze([
  ['taggedReadFailures', 'debug_register_read_failed'],
  ['taggedPcbPointerFailures', 'debug_register_pcb_pointer_failed'],
  ['taggedPcbStateFailures', 'debug_register_pcb_state_failed'],
  ['taggedStackPushFailures', 'debug_register_stack_push_failed'],
  ['taggedPcbSetFailures', 'debug_register_pcb_set_failed'],
  ['taggedWriteFailures', 'debug_register_write_failed'],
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
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const normalized = Number(value);
  return Number.isSafeInteger(normalized) && normalized >= 0 ? normalized : null;
}

function emptyMetrics() {
  return Object.fromEntries(METRIC_KEYS.map(key => [key, null]));
}

function rejectUnsafeLine(lineNumber, reason) {
  throw failure('Kstuff-completionsnapshot bevat niet-toegestane output.', 'PS5_FPKG_COMPLETION_TRACE_UNSAFE_LINE',
    Object.freeze({ lineNumber, reason }));
}

function parseStrictFields(raw, mapping, metrics, lineNumber) {
  const fields = String(raw || '');
  const matches = [...fields.matchAll(/(?:^|\s)([a-z][a-z0-9_]*)=(\d+)(?=\s|$)/gi)];
  if (matches.length !== Object.keys(mapping).length || matches.map(match => match[0]).join('').trim() !== fields.trim()) {
    rejectUnsafeLine(lineNumber, 'field-shape');
  }
  const seen = new Set();
  for (const match of matches) {
    const name = match[1].toLowerCase();
    const value = counter(match[2]);
    if (!mapping[name]) rejectUnsafeLine(lineNumber, 'unknown-field');
    if (seen.has(name)) rejectUnsafeLine(lineNumber, 'duplicate-field');
    if (value == null) rejectUnsafeLine(lineNumber, 'counter-overflow');
    seen.add(name);
    metrics[mapping[name]] = value;
  }
  if (seen.size !== Object.keys(mapping).length) rejectUnsafeLine(lineNumber, 'missing-field');
}

function parseKstuffCompletionSnapshot(raw, { sequence, sampledAt, runtimeFingerprint } = {}) {
  const bytes = Buffer.byteLength(String(raw || ''), 'utf8');
  if (bytes === 0 || bytes > MAX_SNAPSHOT_BYTES) rejectUnsafeLine(0, 'size-bound');
  const expectedSequence = counter(sequence);
  const expectedSampledAt = counter(sampledAt);
  if (expectedSequence == null || expectedSampledAt == null) {
    throw failure('Completionsnapshot mist een geldige sample-identiteit.', 'PS5_FPKG_COMPLETION_TRACE_INVALID');
  }
  const metrics = emptyMetrics();
  const seen = new Set();
  const lines = String(raw).split(/\r?\n/);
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
      if (seen.has('sample') || counter(sampleMatch[1]) !== expectedSequence) rejectUnsafeLine(lineNumber, 'sample-mismatch');
      seen.add('sample');
      continue;
    }
    const completionMatch = line.match(/^completion tag=([a-z]+)\s+(.+)$/);
    if (completionMatch) {
      if (seen.has('completion')) rejectUnsafeLine(lineNumber, 'duplicate-line');
      if (completionMatch[1] !== 'nmount') rejectUnsafeLine(lineNumber, 'unknown-tag');
      parseStrictFields(completionMatch[2], COMPLETION_FIELDS, metrics, lineNumber);
      seen.add('completion');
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
  const required = ['schema', 'status', 'sample', 'route', 'completion', 'mailbox', 'fpkg'];
  if (required.some(name => !seen.has(name))) rejectUnsafeLine(0, 'missing-line');
  const fingerprint = hash(runtimeFingerprint);
  if (!fingerprint) throw failure('Completionsnapshot mist een exacte runtimefingerprint.', 'PS5_FPKG_COMPLETION_TRACE_RUNTIME_DRIFT');
  return Object.freeze({
    schema: 'chimera.ps5-fpkg-completion-snapshot.v1', sequence: expectedSequence,
    sampledAt: expectedSampledAt, runtimeFingerprint: fingerprint, metrics: Object.freeze(metrics),
  });
}

function normalizeRuntime(value = {}) {
  const result = Object.freeze({
    product: String(value.product || '').trim(), version: String(value.version || '').trim(),
    revision: revision(value.revision), payloadSha256: hash(value.payloadSha256),
    loaderSha256: hash(value.loaderSha256), readerSha256: hash(value.readerSha256),
    observabilityPatchSha256: hash(value.observabilityPatchSha256),
    observabilityProfile: String(value.observabilityProfile || '').trim(),
    identityStatus: String(value.identityStatus || '').trim().toLowerCase(),
    traceEligible: value.traceEligible === true, firmware: String(value.firmware || '').trim(),
    fingerprint: hash(value.fingerprint),
  });
  if (result.identityStatus !== 'exact' || result.traceEligible !== true || !result.product || !result.version
      || !result.revision || !result.payloadSha256 || !result.loaderSha256 || !result.readerSha256
      || !result.observabilityPatchSha256 || result.observabilityProfile !== 'chimera-p15-a8-call-bound-completion-v1'
      || !result.fingerprint) {
    throw failure('A8-completionbewijs vereist exact geattesteerde semantic-only runtimebytes.', 'PS5_FPKG_COMPLETION_RUNTIME_UNPROVEN');
  }
  return result;
}

function normalizeMetrics(value = {}) {
  const result = emptyMetrics();
  for (const key of METRIC_KEYS) {
    result[key] = counter(value?.[key]);
    if (result[key] == null) throw failure('A8-completionsnapshot mist een exacte counter.', 'PS5_FPKG_COMPLETION_TRACE_INVALID', { key });
  }
  return Object.freeze(result);
}

function normalizeSnapshot(value, runtimeFingerprint) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (hash(value.runtimeFingerprint) !== runtimeFingerprint) {
    throw failure('Completionsnapshot wijkt af van de geattesteerde runtime.', 'PS5_FPKG_COMPLETION_TRACE_RUNTIME_DRIFT');
  }
  const sequence = counter(value.sequence);
  const sampledAt = counter(value.sampledAt);
  if (sequence == null || sampledAt == null) throw failure('A8-completionsnapshot mist sample-identiteit.', 'PS5_FPKG_COMPLETION_TRACE_INVALID');
  return Object.freeze({ sequence, sampledAt, runtimeFingerprint, metrics: normalizeMetrics(value.metrics) });
}

function metricDelta(pre, post) {
  const delta = emptyMetrics();
  for (const key of METRIC_KEYS) {
    if (post.metrics[key] < pre.metrics[key]) return Object.freeze({ delta: Object.freeze(delta), continuity: 'counter-reset-or-drift' });
    delta[key] = post.metrics[key] - pre.metrics[key];
  }
  return Object.freeze({ delta: Object.freeze(delta), continuity: 'continuous' });
}

function equalMetrics(left, right) {
  return METRIC_KEYS.every(key => left.metrics[key] === right.metrics[key]);
}

function validateInvariants(delta) {
  const preArmFailures = ARM_FAILURES.reduce((sum, [key]) => sum + delta[key], 0);
  const terminal = delta.taggedFinishPeekFailures + delta.taggedFinishRestoreFailures + delta.taggedFinishSuccesses;
  if (delta.taggedArmAttempts !== preArmFailures + delta.taggedArmSuccesses) return 'arm_accounting_invariant_failed';
  if (delta.taggedRollbackRestoreFailures > delta.taggedWriteFailures) return 'rollback_accounting_invariant_failed';
  if (delta.taggedFinishEntries !== terminal) return 'finish_accounting_invariant_failed';
  if (terminal > delta.taggedArmSuccesses || delta.taggedFinishEntries > delta.taggedArmSuccesses) return 'finish_exceeds_arms';
  if (delta.mailboxFpkg + delta.mailboxUnhandled > delta.mailboxTotal) return 'mailbox_accounting_invariant_failed';
  if (delta.verifySuperBlockMailbox > delta.mailboxFpkg || delta.verifySuperBlockEmulated > delta.verifySuperBlockMailbox) {
    return 'fpkg_accounting_invariant_failed';
  }
  return null;
}

function classify(delta) {
  if (delta.nmountDispatch !== 1 || delta.taggedArmAttempts !== 1) return { unknown: true, reason: 'launch_scope_ambiguous' };
  const invariant = validateInvariants(delta);
  if (invariant) return { unknown: true, reason: invariant };
  const armFailures = ARM_FAILURES.filter(([key]) => delta[key] === 1);
  if (armFailures.length === 1) {
    if (delta.taggedRollbackRestoreFailures > 0) return { unknown: true, reason: 'debug_register_restore_failed' };
    return { firstFailedStage: armFailures[0][1], normalizedFailure: 'PS5_FPKG_DEBUG_REGISTER_ARM_FAILED' };
  }
  if (delta.taggedArmSuccesses !== 1 || delta.taggedFinishEntries === 0) return { unknown: true, reason: 'call_bound_finalization_missing' };
  if (delta.taggedFinishEntries !== 1) return { unknown: true, reason: 'call_bound_finalization_ambiguous' };
  const terminal = delta.taggedFinishPeekFailures + delta.taggedFinishRestoreFailures + delta.taggedFinishSuccesses;
  if (terminal !== 1) return { unknown: true, reason: 'call_bound_finalization_ambiguous' };
  if (delta.taggedFinishPeekFailures === 1) {
    return { firstFailedStage: 'debug_register_finish_stack_peek_failed', normalizedFailure: 'PS5_FPKG_DEBUG_REGISTER_FINISH_PEEK_FAILED' };
  }
  if (delta.taggedFinishRestoreFailures === 1) return { unknown: true, reason: 'debug_register_restore_failed' };
  if (delta.mailboxTotal === 0) return { firstFailedStage: 'mailbox_target_not_invoked_during_nmount', normalizedFailure: 'PS5_FPKG_MAILBOX_TARGET_NOT_REACHED' };
  if (delta.mailboxFpkg === 0) return { unknown: true, reason: 'mailbox_scope_ambiguous' };
  // Mailbox counters remain global in A8. Positive activity cannot be bound to
  // this nmount without a later source-bound mailbox schema.
  if (delta.mailboxFpkg > 0) return { unknown: true, reason: 'fpkg_mailbox_scope_ambiguous' };
  return { unknown: true, reason: 'mailbox_scope_ambiguous' };
}

function createPs5FpkgCompletionTrace(input = {}) {
  const operationId = String(input.operationId || '').trim().toLowerCase();
  const titleId = String(input.titleId || '').trim().toUpperCase();
  if (!OPERATION_ID.test(operationId) || !TITLE_ID.test(titleId)) throw failure('A8-trace mist exacte operatie- of titelidentiteit.', 'PS5_FPKG_COMPLETION_TRACE_INVALID');
  const runtime = normalizeRuntime(input.runtime);
  const pre = normalizeSnapshot(input.pre, runtime.fingerprint);
  const post = normalizeSnapshot(input.post, runtime.fingerprint);
  const settled = normalizeSnapshot(input.postStable, runtime.fingerprint);
  const settledConfirm = normalizeSnapshot(input.postStableConfirm, runtime.fingerprint);
  if (!pre || !post) throw failure('A8-trace vereist pre- en postmetrics.', 'PS5_FPKG_COMPLETION_TRACE_INCOMPLETE');
  if (post.sequence <= pre.sequence || (settled && settled.sequence <= post.sequence)
      || (settledConfirm && (!settled || settledConfirm.sequence <= settled.sequence))) {
    throw failure('A8-metrics zijn stale of verkeerd geordend.', 'PS5_FPKG_COMPLETION_TRACE_STALE');
  }
  const finalSnapshot = settled || post;
  const computed = metricDelta(pre, finalSnapshot);
  let classification = computed.continuity === 'continuous' ? classify(computed.delta) : { unknown: true, reason: computed.continuity };
  if (!settled || !settledConfirm || !equalMetrics(settled, settledConfirm)) {
    classification = { unknown: true, reason: 'post_arm_settlement_unproven' };
  }
  if (input.launchRequests !== 1 || input.retryPerformed !== false) classification = { unknown: true, reason: 'launch_ledger_invalid' };
  const delta = computed.delta;
  const terminal = delta.taggedFinishPeekFailures == null ? null
    : delta.taggedFinishPeekFailures + delta.taggedFinishRestoreFailures + delta.taggedFinishSuccesses;
  const unresolvedArms = terminal == null || delta.taggedArmSuccesses == null || terminal > delta.taggedArmSuccesses
    ? null : delta.taggedArmSuccesses - terminal;
  const restored = delta.taggedArmSuccesses === 1
    ? delta.taggedFinishSuccesses === 1 && delta.taggedFinishRestoreFailures === 0 && delta.taggedFinishPeekFailures === 0
    : null;
  return Object.freeze({
    schema: 'chimera.ps5-fpkg-completion-trace.v1', operationId, titleId,
    status: classification.unknown ? 'outcome_unknown' : 'observed',
    outcomeReason: classification.unknown ? classification.reason : null,
    runtime, launchRequests: input.launchRequests, retryPerformed: input.retryPerformed,
    metricContinuity: computed.continuity,
    postArmSettled: Boolean(settled && settledConfirm && equalMetrics(settled, settledConfirm)), delta,
    lifecycle: Object.freeze({ attribution: 'call-bound-nmount', terminalEvents: terminal, unresolvedArms }),
    route: Object.freeze({
      nmountDispatched: delta.nmountDispatch === 1, debugRegisterArmed: delta.taggedArmSuccesses === 1,
      mailboxTargetReached: delta.mailboxTotal > 0, fpkgMailboxRecognized: delta.mailboxFpkg > 0,
      verifySuperBlockReached: delta.verifySuperBlockMailbox > 0,
      verifySuperBlockEmulated: delta.verifySuperBlockEmulated > 0,
    }),
    recovery: Object.freeze({
      debugRegistersRestored: restored, rollbackRestoreFailures: delta.taggedRollbackRestoreFailures,
      finishPeekFailures: delta.taggedFinishPeekFailures, finishRestoreFailures: delta.taggedFinishRestoreFailures,
    }),
    firstFailedStage: classification.unknown ? 'unknown' : classification.firstFailedStage,
    normalizedFailure: classification.unknown ? null : classification.normalizedFailure,
    legacyA7InferenceAllowed: false, productionRestorable: false,
  });
}

module.exports = { MAX_SNAPSHOT_BYTES, METRIC_KEYS, createPs5FpkgCompletionTrace, parseKstuffCompletionSnapshot };
