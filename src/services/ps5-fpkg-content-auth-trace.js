'use strict';

const SHA256 = /^[a-f0-9]{64}$/;
const REVISION = /^[a-f0-9]{40}$/;
const TITLE_ID = /^[A-Z]{4}\d{5}$/;
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const METRIC_KEYS = Object.freeze([
  'nmountArmed', 'nmountTrap', 'nmountEmulated', 'mailboxFpkg',
  'verifySuperBlockMailbox', 'verifySuperBlockEmulated',
  'fakeKeyDerivationCalls', 'fakeKeyDerivationSuccesses', 'fakeKeyDerivationFailures', 'fakeKeyRegisters',
  'cryptoRequests', 'cryptoRequestsEmulated', 'cryptoRequestsFallback', 'cryptoRequestsFailed',
  'cryptoHmacMessages', 'cryptoXtsMessages', 'cryptoOtherMessages', 'cryptoEmulatedMessages',
  'rejectXtsNonFake', 'rejectHmacNonFake', 'rejectHmacBadShape', 'rejectOtherMessage',
  'requestNoEmulation', 'requestFpuEnterFail',
]);

const LINE_FIELDS = Object.freeze({
  core: Object.freeze({ mailbox_fpkg: 'mailboxFpkg' }),
  fakekeys: Object.freeze({ reg: 'fakeKeyRegisters', derive: 'fakeKeyDerivationCalls', derive_ok: 'fakeKeyDerivationSuccesses', derive_fail: 'fakeKeyDerivationFailures' }),
  crypto: Object.freeze({ req: 'cryptoRequests', emu: 'cryptoRequestsEmulated', fallback: 'cryptoRequestsFallback', fail: 'cryptoRequestsFailed', hmac_msg: 'cryptoHmacMessages', xts_msg: 'cryptoXtsMessages', other_msg: 'cryptoOtherMessages', emu_msg: 'cryptoEmulatedMessages' }),
  fpkg: Object.freeze({ verify: 'verifySuperBlockMailbox', verify_emu: 'verifySuperBlockEmulated' }),
  fpkg_rejects: Object.freeze({ xts_non_fake: 'rejectXtsNonFake', hmac_non_fake: 'rejectHmacNonFake', hmac_shape: 'rejectHmacBadShape', other: 'rejectOtherMessage', no_emu: 'requestNoEmulation', fpu_fail: 'requestFpuEnterFail' }),
});
const NMOUNT_FIELDS = Object.freeze({ armed: 'nmountArmed', trap: 'nmountTrap', emu: 'nmountEmulated' });
const SEMANTIC_SNAPSHOT_SCHEMA = 'chimera.p15-a6-semantic-metrics.v1';

function failure(message, code, details = null) { return Object.assign(new Error(message), { code, details }); }
function normalizedHash(value) { const result = String(value || '').trim().toLowerCase(); return SHA256.test(result) ? result : null; }
function normalizedRevision(value) { const result = String(value || '').trim().toLowerCase(); return REVISION.test(result) ? result : null; }
function counter(value) {
  if (value == null || value === '') return null;
  const result = Number(value);
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}
function emptyMetrics() { return Object.fromEntries(METRIC_KEYS.map(key => [key, null])); }
function normalizeMetrics(value = {}) {
  const normalized = emptyMetrics();
  for (const key of METRIC_KEYS) normalized[key] = counter(value?.[key]);
  return Object.freeze(normalized);
}
function rejectUnsafeLine(lineNumber, reason) {
  throw failure(
    'Kstuff-metricsnapshot bevat niet-toegestane output.',
    'PS5_FPKG_CONTENT_AUTH_TRACE_UNSAFE_LINE',
    Object.freeze({ lineNumber, reason }),
  );
}
function parseStrictFields(fields, mapping, metrics, lineNumber) {
  const matches = [...String(fields).matchAll(/(?:^|\s)([a-z][a-z0-9_]*)=(\d+)(?=\s|$)/gi)];
  if (matches.length !== Object.keys(mapping).length || matches.map(match => match[0]).join('').trim() !== String(fields).trim()) {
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

function parseKstuffSemanticSnapshot(raw, { sequence, sampledAt, runtimeFingerprint } = {}) {
  const metrics = emptyMetrics();
  const expectedSequence = counter(sequence);
  const expectedSampledAt = counter(sampledAt);
  if (expectedSequence == null || expectedSampledAt == null) {
    throw failure('Kstuff-metricsnapshot mist een geldige sample-identiteit.', 'PS5_FPKG_CONTENT_AUTH_TRACE_INVALID');
  }
  const seen = new Set();
  const lines = String(raw || '').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index];
    const lineNumber = index + 1;
    if (rawLine.includes('\0')) rejectUnsafeLine(lineNumber, 'nul-byte');
    const line = rawLine.trim();
    if (!line) continue;
    if (line === `schema=${SEMANTIC_SNAPSHOT_SCHEMA}`) {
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
    const syscallMatch = line.match(/^syscall\[nmount\]\s+(.+)$/);
    if (syscallMatch) {
      if (seen.has('syscall[nmount]')) rejectUnsafeLine(lineNumber, 'duplicate-line');
      parseStrictFields(syscallMatch[1], NMOUNT_FIELDS, metrics, lineNumber);
      seen.add('syscall[nmount]');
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
  const required = ['schema', 'status', 'sample', ...Object.keys(LINE_FIELDS), 'syscall[nmount]'];
  if (required.some(name => !seen.has(name))) rejectUnsafeLine(0, 'missing-line');
  const fingerprint = normalizedHash(runtimeFingerprint);
  if (!fingerprint) throw failure('Kstuff-metricsnapshot mist een exacte runtimefingerprint.', 'PS5_FPKG_CONTENT_AUTH_TRACE_RUNTIME_DRIFT');
  return Object.freeze({
    schema: 'chimera.ps5-fpkg-kstuff-semantic-snapshot.v1',
    sequence: expectedSequence,
    sampledAt: expectedSampledAt,
    runtimeFingerprint: fingerprint,
    metrics: Object.freeze(metrics),
  });
}

function eventTimestamp(line) {
  const match = String(line).match(/\b(20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\b/);
  return match ? match[1] : null;
}
function event({ rawEvent, subsystem, category, timestamp = null, causalStatus = 'unknown', result = null }) {
  return Object.freeze({ rawEvent, subsystem, timestamp, normalizedCategory: category, category, causalStatus, result });
}

function classifyPs5FpkgSyslogEvidence(raw, titleId) {
  const title = String(titleId || '').trim().toUpperCase();
  if (!TITLE_ID.test(title)) throw failure('Ongeldige title-ID voor content-authenticatiebewijs.', 'PS5_FPKG_CONTENT_AUTH_TRACE_INVALID');
  const events = [];
  for (const line of String(raw || '').replace(/\0/g, '').split(/\r?\n/)) {
    const timestamp = eventTimestamp(line);
    if (/0x8041013d/i.test(line)) events.push(event({ rawEvent: '0x8041013d', subsystem: 'network', category: 'connection_refused', timestamp }));
    const verifyImage = line.match(/verifyImage(?:\([^)]*\))?[^\r\n]*?(?:ret(?:urned)?|result|=)\s*(-?\d+)/i);
    if (verifyImage) events.push(event({ rawEvent: `verifyImage result ${verifyImage[1]}`, subsystem: 'content-authentication', category: 'verify_image', timestamp, causalStatus: 'correlated', result: Number(verifyImage[1]) }));
    if (/\bEICV\b/i.test(line)) events.push(event({ rawEvent: 'EICV', subsystem: 'pfs-integrity', category: 'eicv', timestamp, causalStatus: 'correlated' }));
    if (/0x80020060/i.test(line) || /PfsMountGameData_PPR[^\r\n]*(?:ret|=)/i.test(line)) events.push(event({ rawEvent: 'PFS mount 0x80020060', subsystem: 'pfs-mount', category: 'pfs_mount_failed', timestamp, causalStatus: 'correlated', result: '0x80020060' }));
    if (new RegExp(`LaunchFlowError\\.${title}(?:[^A-Z0-9]|$)`, 'i').test(line)) events.push(event({ rawEvent: `LaunchFlowError.${title}`, subsystem: 'ShellUI', category: 'launch_flow_error', timestamp, causalStatus: 'correlated' }));
  }
  const authEvent = events.find(item => ['verify_image', 'eicv', 'pfs_mount_failed'].includes(item.category));
  const firstContentAuthFailure = authEvent ? Object.freeze({
    stage: authEvent.category === 'verify_image' ? 'verifyImage' : (authEvent.category === 'eicv' ? 'PFS integrity' : 'PFS mount'),
    code: authEvent.category === 'verify_image' ? 'PS5_FPKG_VERIFY_IMAGE_FAILED' : (authEvent.category === 'eicv' ? 'PS5_FPKG_EICV_FAILED' : 'PS5_FPKG_PFS_MOUNT_FAILED'),
  }) : null;
  return Object.freeze({ schema: 'chimera.ps5-fpkg-syslog-evidence.v1', events: Object.freeze(events), firstContentAuthFailure });
}

function normalizeRuntime(value = {}) {
  const runtime = Object.freeze({
    product: String(value.product || '').trim(),
    version: String(value.version || '').trim(),
    revision: normalizedRevision(value.revision),
    payloadSha256: normalizedHash(value.payloadSha256),
    loaderSha256: normalizedHash(value.loaderSha256),
    observabilityProfile: String(value.observabilityProfile || '').trim(),
    identityStatus: String(value.identityStatus || '').trim().toLowerCase(),
    traceEligible: value.traceEligible === true,
    firmware: String(value.firmware || '').trim(),
    fingerprint: normalizedHash(value.fingerprint),
  });
  if (runtime.identityStatus !== 'exact' || runtime.traceEligible !== true || !runtime.product || !runtime.version || !runtime.revision || !runtime.payloadSha256 || !runtime.loaderSha256 || !runtime.observabilityProfile || !runtime.fingerprint) {
    throw failure('Content-authenticatiebewijs vereist exact geattesteerde kstuff/fPKG-runtimebytes.', 'PS5_FPKG_KSTUFF_RUNTIME_IDENTITY_UNPROVEN', runtime);
  }
  return runtime;
}
function normalizeSnapshot(value, runtimeFingerprint) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fingerprint = normalizedHash(value.runtimeFingerprint);
  if (fingerprint !== runtimeFingerprint) throw failure('Kstuff-metricsnapshot wijkt af van de geattesteerde runtime.', 'PS5_FPKG_CONTENT_AUTH_TRACE_RUNTIME_DRIFT');
  return Object.freeze({
    sequence: counter(value.sequence), sampledAt: counter(value.sampledAt), runtimeFingerprint: fingerprint,
    metrics: normalizeMetrics(value.metrics),
  });
}
function metricDelta(pre, post) {
  const delta = emptyMetrics();
  let reset = false;
  for (const key of METRIC_KEYS) {
    const before = pre?.metrics?.[key]; const after = post?.metrics?.[key];
    if (before == null || after == null || after < before) {
      delta[key] = null;
      if (before != null && after != null && after < before) reset = true;
    } else delta[key] = after - before;
  }
  return { delta: Object.freeze(delta), continuity: reset ? 'counter-reset-or-drift' : 'continuous' };
}
function changed(value) { return value == null ? null : value > 0; }
function anyPositive(values) { return values.some(value => value != null && value > 0); }

function classifyFirstStage({ verifyImage, verifySuperBlock, fakeKey, crypto, pfs, delta }) {
  if (verifyImage.reached === true && changed(delta.nmountArmed) === true && verifySuperBlock.reached === false) return { stage: 'verify_superblock_mailbox_not_reached', decisionCase: 'A' };
  if (verifySuperBlock.reached === true && fakeKey.derivationAttempted === true && fakeKey.derivationSucceeded === false) return { stage: 'fake_key_derivation_failed', decisionCase: 'B' };
  if (fakeKey.derivationSucceeded === true && fakeKey.encryptionHandleValid === true && fakeKey.signingHandleValid === true && (anyPositive(Object.values(crypto.rejections)) || crypto.fallback > 0)) return { stage: 'crypto_request_rejected_or_not_emulated', decisionCase: 'C' };
  if (crypto.emulated > 0 && crypto.failed > 0) return { stage: 'crypto_emulation_failed', decisionCase: 'D' };
  if (crypto.emulated > 0 && crypto.failed === 0 && pfs.eicv === true) return { stage: 'pfs_integrity_failed_after_crypto_emulation', decisionCase: 'E' };
  return { stage: 'unknown', decisionCase: null };
}

function createPs5FpkgContentAuthTrace(input = {}) {
  const operationId = String(input.operationId || '').trim().toLowerCase();
  const titleId = String(input.titleId || '').trim().toUpperCase();
  if (!OPERATION_ID.test(operationId) || !TITLE_ID.test(titleId)) throw failure('Content-authenticatietrace mist exacte operatie- of titelidentiteit.', 'PS5_FPKG_CONTENT_AUTH_TRACE_INVALID');
  const runtime = normalizeRuntime(input.runtime);
  const pre = normalizeSnapshot(input.pre, runtime.fingerprint);
  const post = normalizeSnapshot(input.post, runtime.fingerprint);
  const interrupted = input.interrupted === true;
  if (!pre || (!post && !interrupted)) throw failure('Content-authenticatietrace vereist pre- en postmetrics.', 'PS5_FPKG_CONTENT_AUTH_TRACE_INCOMPLETE');
  if (pre?.sequence != null && post?.sequence != null && post.sequence <= pre.sequence) throw failure('Content-authenticatiemetrics zijn stale of verkeerd geordend.', 'PS5_FPKG_CONTENT_AUTH_TRACE_STALE');
  const syslog = classifyPs5FpkgSyslogEvidence(input.syslog, titleId);
  const { delta, continuity } = post ? metricDelta(pre, post) : { delta: Object.freeze(emptyMetrics()), continuity: 'interrupted' };
  const verifyImageEvent = syslog.events.find(item => item.category === 'verify_image');
  const verifyImage = Object.freeze({ reached: verifyImageEvent ? true : null, result: verifyImageEvent?.result ?? null });
  const verifySuperBlock = Object.freeze({ reached: changed(delta.verifySuperBlockMailbox), emulated: changed(delta.verifySuperBlockEmulated) });
  const derivationAttempted = changed(delta.fakeKeyDerivationCalls);
  const derivationSucceeded = delta.fakeKeyDerivationSuccesses == null ? null : delta.fakeKeyDerivationSuccesses > 0;
  const handlesValid = derivationSucceeded === true && delta.fakeKeyRegisters != null ? delta.fakeKeyRegisters >= 2 : (derivationAttempted === true && derivationSucceeded === false ? false : null);
  const fakeKey = Object.freeze({ derivationAttempted, derivationSucceeded, encryptionHandleValid: handlesValid, signingHandleValid: handlesValid });
  const crypto = Object.freeze({
    requests: delta.cryptoRequests, hmac: delta.cryptoHmacMessages, xts: delta.cryptoXtsMessages, other: delta.cryptoOtherMessages,
    emulated: delta.cryptoRequestsEmulated, emulatedMessages: delta.cryptoEmulatedMessages,
    failed: delta.cryptoRequestsFailed, fallback: delta.cryptoRequestsFallback,
    rejections: Object.freeze({
      xtsNonFake: delta.rejectXtsNonFake, hmacNonFake: delta.rejectHmacNonFake,
      hmacBadShape: delta.rejectHmacBadShape, otherMessage: delta.rejectOtherMessage,
      noEmulation: delta.requestNoEmulation, fpuEnterFailed: delta.requestFpuEnterFail,
    }),
  });
  const pfs = Object.freeze({
    eicv: syslog.events.some(item => item.category === 'eicv') ? true : null,
    mountResult: syslog.events.some(item => item.category === 'pfs_mount_failed') ? '0x80020060' : null,
  });
  const outcomeUnknown = interrupted || continuity !== 'continuous';
  const classification = outcomeUnknown ? { stage: 'unknown', decisionCase: null } : classifyFirstStage({ verifyImage, verifySuperBlock, fakeKey, crypto, pfs, delta });
  return Object.freeze({
    schema: 'chimera.ps5-fpkg-content-auth-trace.v1', operationId, titleId,
    status: outcomeUnknown ? 'outcome_unknown' : 'observed', runtime,
    launchRequests: 1, metricContinuity: continuity, delta,
    networkEvents: Object.freeze(syslog.events.filter(item => item.subsystem === 'network')),
    verifyImage, verifySuperBlock, fakeKey, crypto, pfs,
    firstFailedStage: classification.stage, decisionCase: classification.decisionCase,
    productionRestorable: false,
  });
}

module.exports = {
  METRIC_KEYS,
  classifyPs5FpkgSyslogEvidence,
  createPs5FpkgContentAuthTrace,
  parseKstuffSemanticSnapshot,
};
