'use strict';

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function titleId(set) { return String(set?.manifest?.title?.titleId || set?.components?.[0]?.metadata?.titleId?.value || '').toUpperCase(); }
function componentKey(component) { return `${String(component?.type || '')}:${String(component?.componentId || component?.id || component?.type || '')}`; }
function componentView(component, inspectPackage) {
  const view = {
    componentId: String(component?.componentId || component?.id || component?.type || ''),
    type: String(component?.type || ''),
    sha256: String(component?.sha256 || '').toLowerCase(),
    size: Number(component?.size || 0),
    version: String(component?.version || component?.metadata?.version?.value || ''),
    contentId: String(component?.contentId || component?.metadata?.contentId?.value || ''),
    container: String(component?.metadata?.container?.value || ''),
  };
  const absolutePath = component?.metadata?.absolutePath;
  if (absolutePath && typeof inspectPackage === 'function') {
    const inspected = inspectPackage(absolutePath); const validation = inspected?.validation || {};
    view.structure = {
      format: inspected?.format || null,
      validationLevel: validation.validationLevel || null,
      structurallyValid: validation.structurallyValid === true,
      contentId: validation.contentId || null,
      entryCount: Number(validation.entryCount || 0),
      geometry: validation.geometry || null,
      imageKey: validation.imageKey || null,
      routeCompatibility: validation.routeCompatibility || { status: 'unproven', basis: 'mailbox-route-not-established' },
      installTrust: validation.installTrust || { status: 'unproven', basis: 'structural-only' },
    };
  } else view.structure = null;
  return view;
}
function operationEvidence(packageSetId, operations) {
  const matches = (operations || []).filter(item => Number(item.packageSetId) === Number(packageSetId)).sort((a, b) => Number(b.updatedAt || b.completedAt || 0) - Number(a.updatedAt || a.completedAt || 0));
  const proven = matches.find(item => item.status === 'completed' && item.installed === true && item.evidence?.source === 'post-install-console-scan');
  if (proven) return { status: 'post-scan-proven', installable: true, operationId: proven.id, evidenceSource: proven.evidence.source, observedAt: Number(proven.evidence.observed_at || proven.evidence.observedAt || 0) || null };
  const rejected = matches.find(item => item.status === 'blocked' && item.error?.code === 'PS5_PKG_INSTALL_REJECTED' && item.error?.terminalReason === 'sony-appinst-rejected');
  if (rejected) return { status: 'appinst-rejected', installable: false, operationId: rejected.id, terminalReason: rejected.error.terminalReason, appInstError: Number(rejected.error.appInstError || 0) >>> 0, route: rejected.error.route || null };
  return { status: 'unproven', installable: false, operationId: matches[0]?.id || null, evidenceSource: null };
}

function comparePs5PackageSets({ candidate, reference, operations = [], inspectPackage } = {}) {
  const candidateTitleId = titleId(candidate); const referenceTitleId = titleId(reference);
  const valid = set => set?.platform === 'ps5' && set?.manifest?.packageFormat?.container === 'FIH' && set.manifest.packageFormat.debug === true && Array.isArray(set.components) && set.components.length > 0;
  if (!valid(candidate) || !valid(reference) || !candidateTitleId || candidateTitleId !== referenceTitleId) throw failure('PS5 packagevergelijking vereist twee debug-FIH sets van exact dezelfde titel.', 'PS5_PKG_COMPARISON_SCOPE', { candidateTitleId, referenceTitleId });
  const candidateComponents = new Map(candidate.components.map(item => [componentKey(item), componentView(item, inspectPackage)]));
  const referenceComponents = new Map(reference.components.map(item => [componentKey(item), componentView(item, inspectPackage)]));
  const differences = [];
  for (const key of [...new Set([...candidateComponents.keys(), ...referenceComponents.keys()])].sort()) {
    const left = candidateComponents.get(key); const right = referenceComponents.get(key);
    if (!left || !right) { differences.push({ component: key, kind: left ? 'added' : 'missing', fields: ['component'], candidate: left || null, reference: right || null }); continue; }
    const fields = ['sha256', 'size', 'version', 'contentId', 'container'].filter(field => left[field] !== right[field]);
    if (JSON.stringify(left.structure) !== JSON.stringify(right.structure)) fields.push('structure');
    if (fields.length) differences.push({ component: key, kind: 'changed', fields, candidate: left, reference: right });
  }
  const candidateTrust = operationEvidence(candidate.id, operations); const referenceTrust = operationEvidence(reference.id, operations);
  const sameArtifacts = differences.length === 0;
  const verdict = sameArtifacts ? 'no-material-difference' : referenceTrust.status === 'post-scan-proven' ? 'material-difference-from-proven-reference' : 'material-difference-unproven-reference';
  return {
    titleId: candidateTitleId,
    candidate: { packageSetId: Number(candidate.id), label: candidate.label || null, components: [...candidateComponents.values()] },
    reference: { packageSetId: Number(reference.id), label: reference.label || null, components: [...referenceComponents.values()] },
    identity: { sameArtifacts, comparedComponents: new Set([...candidateComponents.keys(), ...referenceComponents.keys()]).size },
    differences,
    candidateTrust,
    referenceTrust,
    verdict,
    installAuthorized: false,
    nextAction: sameArtifacts ? 'do-not-retry-identical-artifact' : referenceTrust.installable ? 'review-signing-differences' : 'obtain-post-scan-proven-reference',
  };
}

module.exports = { comparePs5PackageSets };
