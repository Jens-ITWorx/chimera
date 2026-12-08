'use strict';

const SCHEMA = 'ps5upload.shellui-launch-observation.v1';
const IDENTITY = 'chimera-p15-shellui-observe-v1';
const BASE_REVISION = 'ec0e5c4e95520f2dc26c226a909dc5a95e385f41';
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TITLE_ID = /^[A-Z]{4}\d{5}$/;
const HEX32 = /^0x[0-9a-f]{8}$/;
const HEX64 = /^0x[0-9a-f]{16}$/;
const PATHS = new Set(['shellui_rpc', 'lnc_param', 'lnc_null', 'system_service']);
const BRANCHES = new Set(['accepted', 'soft_dispatch', 'retry_positive', 'terminal_positive', 'fallback_pre_dispatch', 'fallback_negative', 'fallback_continue', 'fallback_accepted', 'fallback_failed']);
const PROVIDER_RESULTS = new Map([
  ['accepted', true],
  ['accepted_or_soft_dispatched', true],
  ['fallback_accepted', true],
  ['sony_rejected', false],
  ['launch_service_unavailable', false],
  ['all_strategies_failed', false],
]);
const TOP_KEYS = new Set(['schema', 'diagnostic_identity', 'base_revision', 'operation_id', 'title_id', 'shellui', 'foreground_user_present', 'attempts', 'internal_retry_occurred', 'retry_delay_ms', 'terminal_attempt_index', 'terminal_wrapper_rc', 'terminal_wrapper_hex', 'provider_normalized_result', 'provider_accepted']);
const SHELLUI_KEYS = new Set(['pid_before', 'pid_after', 'same_process', 'init_rc', 'ready']);
const ATTEMPT_KEYS = new Set(['index', 'path', 'call_entered', 'dispatched', 'sony_return_observed', 'raw_rax_u64_hex', 'raw_low32_hex', 'raw_signed32', 'timed_out', 'tracee_lost', 'wrapper_rc', 'wrapper_hex', 'branch_taken']);

function failure(message, code = 'PS5_FPKG_DIAGNOSTIC_RESPONSE_INVALID', details = null) {
  return Object.assign(new Error(message), { code, details });
}
function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure(`Ongeldig diagnostisch veld: ${field}.`);
  return value;
}
function exactKeys(value, allowed, field) {
  const unexpected = Object.keys(value).filter(key => !allowed.has(key));
  if (unexpected.length) throw failure(`Niet-toegestane diagnostische velden in ${field}.`, 'PS5_FPKG_DIAGNOSTIC_RESPONSE_INVALID', { field, unexpected });
}
function boolean(value, field) {
  if (typeof value !== 'boolean') throw failure(`Diagnostisch veld ${field} moet boolean zijn.`);
  return value;
}
function int32(value, field) {
  if (!Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff) throw failure(`Diagnostisch veld ${field} moet signed int32 zijn.`);
  return value;
}
function uint32Hex(value) { return `0x${(value >>> 0).toString(16).padStart(8, '0')}`; }
function normalizedHex32(value, field) {
  const hex = String(value || '').toLowerCase();
  if (!HEX32.test(hex)) throw failure(`Diagnostisch veld ${field} moet exact uint32-hex zijn.`);
  return hex;
}
function normalizedHex64(value, field) {
  const hex = String(value || '').toLowerCase();
  if (!HEX64.test(hex)) throw failure(`Diagnostisch veld ${field} moet exact uint64-hex zijn.`);
  return hex;
}

function normalizeAttempt(value, expectedIndex) {
  const input = object(value, `attempts[${expectedIndex - 1}]`);
  exactKeys(input, ATTEMPT_KEYS, `attempts[${expectedIndex - 1}]`);
  if (input.index !== expectedIndex) throw failure('Diagnostische attemptvolgorde is niet aaneengesloten.');
  const path = String(input.path || '');
  if (!PATHS.has(path)) throw failure('Diagnostische attempt heeft een onbekend pad.');
  const callEntered = boolean(input.call_entered, 'call_entered');
  const dispatched = boolean(input.dispatched, 'dispatched');
  const sonyReturnObserved = boolean(input.sony_return_observed, 'sony_return_observed');
  const timedOut = boolean(input.timed_out, 'timed_out');
  const traceeLost = boolean(input.tracee_lost, 'tracee_lost');
  const wrapperRc = int32(input.wrapper_rc, 'wrapper_rc');
  const wrapperHex = normalizedHex32(input.wrapper_hex, 'wrapper_hex');
  if (wrapperHex !== uint32Hex(wrapperRc)) throw failure('Wrapper signed/hex-paar is inconsistent.');
  const branchTaken = String(input.branch_taken || '');
  if (!BRANCHES.has(branchTaken)) throw failure('Diagnostische attempt heeft een onbekende branch.');
  let rawRaxU64Hex = null; let rawLow32Hex = null; let rawSigned32 = null;
  if (sonyReturnObserved) {
    rawLow32Hex = normalizedHex32(input.raw_low32_hex, 'raw_low32_hex');
    rawSigned32 = int32(input.raw_signed32, 'raw_signed32');
    if (rawLow32Hex !== uint32Hex(rawSigned32)) throw failure('Sony signed/hex-paar is inconsistent.');
    if (path === 'shellui_rpc') {
      rawRaxU64Hex = normalizedHex64(input.raw_rax_u64_hex, 'raw_rax_u64_hex');
      if (`0x${rawRaxU64Hex.slice(-8)}` !== rawLow32Hex) throw failure('Sony RAX en low32 zijn inconsistent.');
    } else if (input.raw_rax_u64_hex != null) {
      throw failure('Directe fallback mag geen niet-waargenomen RAX claimen.');
    }
  } else if (input.raw_rax_u64_hex != null || input.raw_low32_hex != null || input.raw_signed32 != null) {
    throw failure('Onbekende Sony-return mag geen ruwe waarde bevatten.');
  }
  if (path === 'shellui_rpc' && dispatched && !callEntered) throw failure('ShellUI dispatch vereist een ingevoerde RPC-call.');
  if (path !== 'shellui_rpc' && (timedOut || traceeLost || dispatched)) throw failure('Directe fallback mag geen ptrace-status claimen.');
  if (path === 'shellui_rpc') {
    const exactBranch = branchTaken === 'accepted'
      ? callEntered && dispatched && sonyReturnObserved && wrapperRc === 0
      : branchTaken === 'soft_dispatch'
        ? callEntered && dispatched && !sonyReturnObserved && !timedOut && !traceeLost && wrapperRc === -2
        : branchTaken === 'retry_positive' || branchTaken === 'terminal_positive'
          ? callEntered && dispatched && sonyReturnObserved && wrapperRc > 0
          : branchTaken === 'fallback_pre_dispatch'
            ? wrapperRc === -1 && (!dispatched || timedOut || traceeLost)
            : branchTaken === 'fallback_negative'
              ? callEntered && dispatched && sonyReturnObserved && wrapperRc < -2
              : false;
    if (!exactBranch || (sonyReturnObserved && wrapperRc !== rawSigned32)) throw failure('ShellUI-attempt en genomen branch zijn inconsistent.');
  } else {
    const exactBranch = callEntered && sonyReturnObserved && wrapperRc === rawSigned32
      && (branchTaken === (wrapperRc === 0 ? 'fallback_accepted' : 'fallback_continue')
        || (wrapperRc !== 0 && branchTaken === 'fallback_failed'));
    if (!exactBranch) throw failure('Directe fallback-attempt en genomen branch zijn inconsistent.');
  }
  return { index: expectedIndex, path, callEntered, dispatched, sonyReturnObserved, rawRaxU64Hex, rawLow32Hex, rawSigned32, timedOut, traceeLost, wrapperRc, wrapperHex, branchTaken };
}

function validateAttemptSequence(attempts, internalRetryOccurred) {
  const paths = attempts.map(attempt => attempt.path);
  const shellUiCount = paths.filter(path => path === 'shellui_rpc').length;
  if (shellUiCount > 2 || paths.slice(0, shellUiCount).some(path => path !== 'shellui_rpc')) throw failure('Diagnostische attemptvolgorde wijkt af van de vaste launchketen.');
  const directPaths = paths.slice(shellUiCount);
  const expectedDirect = ['lnc_param', 'lnc_null', 'system_service'];
  if (directPaths.some((path, index) => path !== expectedDirect[index])) throw failure('Directe fallbackvolgorde wijkt af van de vaste launchketen.');
  const retryShape = shellUiCount === 2 && attempts[0].branchTaken === 'retry_positive';
  if (internalRetryOccurred !== retryShape || attempts.some((attempt, index) => attempt.branchTaken === 'retry_positive' && index !== 0)) throw failure('Diagnostische interne retryvolgorde is inconsistent.');
  if (attempts.some((attempt, index) => attempt.branchTaken === 'terminal_positive' && index !== 1)) throw failure('Terminale positieve Sony-return staat op een ongeldige attempt.');
  if (attempts.slice(0, -1).some(attempt => ['accepted', 'soft_dispatch', 'terminal_positive', 'fallback_accepted', 'fallback_failed'].includes(attempt.branchTaken))) throw failure('Een terminale launchbranch mag niet door latere attempts worden gevolgd.');
}

function normalizeShellUiLaunchObservation(value, { expectedIdentity = IDENTITY, operationId, titleId } = {}) {
  const input = object(value, 'launchObservation');
  exactKeys(input, TOP_KEYS, 'launchObservation');
  if (input.schema !== SCHEMA) throw failure('Onbekend diagnostisch launchschema.');
  if (String(input.diagnostic_identity || '') !== expectedIdentity || expectedIdentity !== IDENTITY) throw failure('Diagnostische runtime-identiteit komt niet overeen.', 'PS5_FPKG_DIAGNOSTIC_IDENTITY');
  if (input.base_revision !== BASE_REVISION) throw failure('Diagnostische upstreambasis komt niet overeen.', 'PS5_FPKG_DIAGNOSTIC_IDENTITY');
  const actualOperationId = String(input.operation_id || '').toLowerCase();
  const expectedOperationId = String(operationId || '').toLowerCase();
  const actualTitleId = String(input.title_id || '').toUpperCase();
  const expectedTitleId = String(titleId || '').toUpperCase();
  if (!OPERATION_ID.test(actualOperationId) || actualOperationId !== expectedOperationId || !TITLE_ID.test(actualTitleId) || actualTitleId !== expectedTitleId) throw failure('Diagnostische launchresponse hoort niet bij deze operatie of titel.', 'PS5_FPKG_DIAGNOSTIC_CORRELATION');
  const shellUiInput = object(input.shellui, 'shellui');
  exactKeys(shellUiInput, SHELLUI_KEYS, 'shellui');
  const pidBefore = Number(shellUiInput.pid_before); const pidAfter = Number(shellUiInput.pid_after);
  if (![pidBefore, pidAfter].every(pid => Number.isSafeInteger(pid) && pid >= 0)) throw failure('Diagnostische ShellUI-PID is ongeldig.');
  const sameProcess = boolean(shellUiInput.same_process, 'shellui.same_process');
  if (sameProcess !== (pidBefore > 0 && pidBefore === pidAfter)) throw failure('Diagnostische ShellUI-PID-continuïteit is inconsistent.');
  const initRc = int32(shellUiInput.init_rc, 'shellui.init_rc');
  const ready = boolean(shellUiInput.ready, 'shellui.ready');
  const attemptsInput = Array.isArray(input.attempts) ? input.attempts : null;
  if (!attemptsInput || attemptsInput.length > 5) throw failure('Diagnostische attemptlijst is ongeldig.');
  const attempts = attemptsInput.map((attempt, index) => normalizeAttempt(attempt, index + 1));
  const internalRetryOccurred = boolean(input.internal_retry_occurred, 'internal_retry_occurred');
  const retryDelayMs = Number(input.retry_delay_ms);
  if (!Number.isSafeInteger(retryDelayMs) || ![0, 250].includes(retryDelayMs) || internalRetryOccurred !== (retryDelayMs === 250)) throw failure('Diagnostische retry-evidence is inconsistent.');
  validateAttemptSequence(attempts, internalRetryOccurred);
  const terminalAttemptIndex = Number(input.terminal_attempt_index);
  if (!Number.isSafeInteger(terminalAttemptIndex) || terminalAttemptIndex !== attempts.length) throw failure('Diagnostische terminale attempt is ongeldig.');
  const terminalWrapperRc = int32(input.terminal_wrapper_rc, 'terminal_wrapper_rc');
  const terminalWrapperHex = normalizedHex32(input.terminal_wrapper_hex, 'terminal_wrapper_hex');
  if (terminalWrapperHex !== uint32Hex(terminalWrapperRc)) throw failure('Terminale wrapper signed/hex-evidence is inconsistent.');
  if (terminalAttemptIndex > 0 && attempts[terminalAttemptIndex - 1].wrapperRc !== terminalWrapperRc) throw failure('Terminale wrapper verwijst niet naar de terminale attempt.');
  const providerNormalizedResult = String(input.provider_normalized_result || '');
  if (!PROVIDER_RESULTS.has(providerNormalizedResult)) throw failure('Providerresultaat is ongeldig.');
  const providerAccepted = boolean(input.provider_accepted, 'provider_accepted');
  if (providerAccepted !== PROVIDER_RESULTS.get(providerNormalizedResult)) throw failure('Providerresultaat en acceptatiestatus zijn inconsistent.');
  const terminalBranch = attempts.at(-1)?.branchTaken || null;
  const providerShape = providerNormalizedResult === 'accepted' ? terminalBranch === 'accepted'
    : providerNormalizedResult === 'accepted_or_soft_dispatched' ? terminalBranch === 'soft_dispatch'
      : providerNormalizedResult === 'fallback_accepted' ? terminalBranch === 'fallback_accepted'
        : providerNormalizedResult === 'sony_rejected' ? terminalBranch === 'terminal_positive'
          : providerNormalizedResult === 'all_strategies_failed' ? terminalBranch === 'fallback_failed'
            : attempts.length === 0 || ['fallback_pre_dispatch', 'fallback_negative'].includes(terminalBranch);
  if (!providerShape) throw failure('Providerresultaat en terminale branch zijn inconsistent.');
  return {
    schema: SCHEMA, diagnosticIdentity: IDENTITY, baseRevision: BASE_REVISION,
    operationId: actualOperationId, titleId: actualTitleId,
    shellUi: { pidBefore, pidAfter, sameProcess, initRc, ready },
    foregroundUserPresent: boolean(input.foreground_user_present, 'foreground_user_present'),
    attempts, internalRetryOccurred, retryDelayMs, terminalAttemptIndex, terminalWrapperRc, terminalWrapperHex,
    providerNormalizedResult, providerAccepted,
  };
}

module.exports = { SCHEMA, IDENTITY, BASE_REVISION, normalizeShellUiLaunchObservation };
