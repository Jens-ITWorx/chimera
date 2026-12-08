'use strict';

const crypto = require('crypto');

function evidenceValue(value) {
  if (value && typeof value === 'object' && 'value' in value) return String(value.value || '').trim();
  return String(value || '').trim();
}

function compareVersions(left, right) {
  const a = String(left || '').split('.').map(part => Number(part) || 0);
  const b = String(right || '').split('.').map(part => Number(part) || 0);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) - (b[index] || 0);
  }
  return String(left || '').localeCompare(String(right || ''));
}

function expectedFromJob(job) {
  const components = new Map((job.packageSet?.components || []).map(component => [component.componentId, component]));
  const groups = new Map();
  for (const step of job.recipeSnapshot?.recipe?.orderedSteps || []) {
    const component = components.get(step.componentId);
    if (!component) continue;
    const titleId = evidenceValue(component.metadata?.titleId || component.titleId).toUpperCase();
    if (!/^(?:CUSA|PPSA)[0-9]{5}$/.test(titleId)) continue;
    const type = String(component.type || '').toLowerCase();
    const version = evidenceValue(component.version);
    const group = groups.get(titleId) || { titleId, versions: { base: [], update: [] }, components: [] };
    group.components.push({ componentId: component.componentId, type, required: step.required !== false, version: version || null });
    if (version && (type === 'base' || type === 'update')) group.versions[type].push(version);
    groups.set(titleId, group);
  }
  return [...groups.values()].sort((a, b) => a.titleId.localeCompare(b.titleId)).map(group => {
    const candidates = group.versions.update.length ? group.versions.update : group.versions.base;
    candidates.sort(compareVersions);
    return { titleId: group.titleId, expectedVersion: candidates.at(-1) || null, components: group.components };
  });
}

function stableDigest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function createPostInstallVerificationService({ scanner } = {}) {
  if (!scanner?.query) throw new TypeError('A read-only recipe-specific scan query adapter is required.');

  async function verify({ job, target = job?.target } = {}) {
    if (!job?.id || !job.recipeSnapshot?.recipeSha256) throw new Error('A frozen install job is required for reconciliation.');
    const expected = expectedFromJob(job);
    if (!expected.length) throw new Error('The recipe contains no verifiable title evidence.');
    const query = Object.freeze({
      jobId: job.id,
      recipeSha256: job.recipeSnapshot.recipeSha256,
      consoleProfileId: String(target?.consoleProfileId || ''),
      volumeId: String(target?.volumeId || ''),
      titles: expected.map(item => ({ titleId: item.titleId, version: item.expectedVersion })),
    });
    const scan = await scanner.query(query);
    const base = {
      query,
      expected,
      scan: scan && typeof scan === 'object' ? scan : null,
      scanRunId: scan?.scanRunId ?? null,
      completedAt: scan?.completedAt ?? null,
    };
    if (scan?.available !== true || scan?.coverageComplete !== true || !Array.isArray(scan?.installs)) {
      const result = { ...base, verified: false, outcome: 'scan_unavailable', installState: 'needs_attention', mismatches: [{ kind: 'scan_unavailable', expected: { consoleProfileId: query.consoleProfileId, volumeId: query.volumeId }, observed: scan?.reason || null }] };
      return { ...result, evidenceDigest: stableDigest(result) };
    }

    const observedInstalls = scan.installs.map(row => ({
      titleId: String(row.titleId || '').toUpperCase(),
      version: evidenceValue(row.version) || null,
      volumeId: String(row.volumeId || ''),
      installState: String(row.installState || '').toLowerCase(),
      location: row.location || null,
      evidence: row.evidence || null,
    }));
    const mismatches = [];
    const matches = [];
    for (const item of expected) {
      const titleRows = observedInstalls.filter(row => row.titleId === item.titleId && ['observed', 'confirmed', 'installed'].includes(row.installState));
      if (!titleRows.length) {
        mismatches.push({ kind: 'missing', titleId: item.titleId, expected: { version: item.expectedVersion, volumeId: query.volumeId }, observed: observedInstalls.filter(row => row.titleId === item.titleId) });
        continue;
      }
      const versionRows = item.expectedVersion == null ? titleRows : titleRows.filter(row => row.version === item.expectedVersion);
      if (!versionRows.length) {
        mismatches.push({ kind: 'wrong_version', titleId: item.titleId, expected: item.expectedVersion, observed: titleRows.map(row => ({ version: row.version, volumeId: row.volumeId, evidence: row.evidence })) });
        continue;
      }
      const volumeRows = versionRows.filter(row => row.volumeId === query.volumeId);
      if (!volumeRows.length) {
        mismatches.push({ kind: 'wrong_volume', titleId: item.titleId, expected: query.volumeId, observed: versionRows.map(row => ({ volumeId: row.volumeId, location: row.location, evidence: row.evidence })) });
        continue;
      }
      matches.push({ expected: item, observed: volumeRows[0] });
    }

    if (mismatches.length) {
      const result = { ...base, verified: false, outcome: 'mismatch', installState: 'needs_attention', mismatches, matches };
      return { ...result, evidenceDigest: stableDigest(result) };
    }
    const result = { ...base, verified: true, outcome: 'confirmed', installState: 'installed', mismatches: [], matches };
    return { ...result, evidenceDigest: stableDigest(result) };
  }

  return Object.freeze({ verify });
}

module.exports = { createPostInstallVerificationService, expectedFromJob, compareVersions };
