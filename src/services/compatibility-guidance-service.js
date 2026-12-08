'use strict';

const STATES = new Set(['compatible', 'incompatible', 'workaround', 'conflict', 'unknown']);

function createCompatibilityGuidanceService({ compatibility, policy = {} } = {}) {
  if (!compatibility || typeof compatibility.merge !== 'function') throw new TypeError('Compatibility evidence service is required.');
  const blockHighConfidenceCritical = policy.blockHighConfidenceCritical !== false;
  function evaluate(context = {}) {
    const merged = compatibility.merge(context);
    const findings = Array.isArray(merged.findings) ? merged.findings : [];
    const conflicts = Array.isArray(merged.conflicts) ? merged.conflicts : [];
    const blockingFindings = blockHighConfidenceCritical ? findings.filter(item => !item.conflictGroup && item.state === 'incompatible' && item.severity === 'critical' && item.confidence === 'high') : [];
    let state = 'unknown';
    if (conflicts.length) state = 'conflict';
    else if (findings.some(item => item.state === 'incompatible')) state = 'incompatible';
    else if (findings.some(item => item.state === 'workaround')) state = 'workaround';
    else if (findings.some(item => item.state === 'compatible')) state = 'compatible';
    if (!STATES.has(state)) state = 'unknown';
    return Object.freeze({
      state, blocking: blockingFindings.length > 0,
      rationale: findings.map(item => ({ key: item.key, state: item.state, severity: item.severity, explanation: item.explanation, confidence: item.confidence, providerId: item.providerId, revision: item.revision, sourceUrl: item.sourceUrl, evidenceSha256: item.evidenceSha256, fetchedAt: item.fetchedAt, conflictGroup: item.conflictGroup || null })),
      workarounds: findings.filter(item => item.state === 'workaround').map(item => ({ explanation: item.explanation, providerId: item.providerId, revision: item.revision })),
      conflicts, unknownReason: findings.length ? null : 'no-applicable-evidence', resolvedAutomatically: false,
    });
  }
  return Object.freeze({ evaluate });
}

module.exports = { createCompatibilityGuidanceService };
