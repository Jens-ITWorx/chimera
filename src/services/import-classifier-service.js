'use strict';
const { L } = require('../core/localized-message');

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { parseSfo, readLocalMetadata } = require('./local-library-scanner');
const { validatePs5FihFile } = require('./ps5-fih-validator');

const TITLE_ID = /^(?:CUSA|PPSA)\d{5}$/;
const TITLE_ID_SEARCH = /(?:CUSA|PPSA)\d{5}/ig;
const CONTENT_ID_SEARCH = /[A-Z]{2}\d{4}-(?:CUSA|PPSA)\d{5}_00-[A-Z0-9]{16}/ig;
const VERSION_SEARCH = /(?:^|[^0-9])v?(\d{1,3}\.\d{1,3}(?:\.\d{1,3})?)(?:[^0-9]|$)/i;
const CONFIDENCE = Object.freeze({ low: 1, medium: 2, high: 3, verified: 4 });
const COMPONENT_TYPES = new Set(['base', 'update', 'dlc', 'unlocker', 'auxiliary', 'patch_bundle', 'apr_ampr', 'dump_folder', 'image', 'metadata']);
const TYPE_ORDER = Object.freeze({ base: 10, update: 20, dlc: 30, unlocker: 40, auxiliary: 50, patch_bundle: 60, apr_ampr: 70, dump_folder: 10, image: 90, metadata: 100 });

function classifierError(message, statusCode = 400, code = 'CLASSIFIER_INVALID') {
  return Object.assign(new Error(message), { statusCode, code });
}

function field(value, source, confidence, observedAt) {
  const normalized = value == null || value === '' ? null : String(value).trim();
  return { value: normalized, source: String(source || 'unknown'), confidence: CONFIDENCE[confidence] ? confidence : 'low', observedAt };
}

function normalizeTitleId(value) {
  const normalized = String(value || '').trim().toUpperCase();
  return TITLE_ID.test(normalized) ? normalized : null;
}

function idFromContentId(value) {
  return String(value || '').toUpperCase().match(/(?:CUSA|PPSA)\d{5}/)?.[0] || null;
}

function categoryType(value) {
  const category = String(value || '').trim().toLowerCase();
  if (['base', 'game', 'gd', 'full'].includes(category)) return 'base';
  if (['update', 'patch', 'gp'].includes(category)) return 'update';
  if (['dlc', 'addon', 'add-on', 'ac'].includes(category)) return 'dlc';
  if (['unlocker', 'license'].includes(category)) return 'unlocker';
  if (['patch_bundle', 'patch-bundle'].includes(category)) return 'patch_bundle';
  if (['apr', 'ampr', 'apr_ampr'].includes(category)) return 'apr_ampr';
  return null;
}

function heuristicType(relativePath) {
  const name = String(relativePath || '').toLowerCase();
  if (/\b(?:update|patch|backport)\b/.test(name)) return 'update';
  if (/\b(?:dlc|addon|add-on)\b/.test(name)) return 'dlc';
  if (/\b(?:unlocker|license)\b/.test(name)) return 'unlocker';
  if (/\b(?:apr|ampr)\b/.test(name)) return 'apr_ampr';
  if (/\b(?:base|game)\b/.test(name)) return 'base';
  return 'auxiliary';
}

function defaultPackageInspector(filename, relativePath, observedAt) {
  const signatureFd = fs.openSync(filename, 'r');
  const signature = Buffer.alloc(4);
  try { fs.readSync(signatureFd, signature, 0, 4, 0); } finally { fs.closeSync(signatureFd); }
  if (signature.toString('hex') === '7f464948') {
    const validation = validatePs5FihFile(filename);
    // Native controls may have valid declared metadata without being retail imports.
    const metadata = validation.structurallyValid && validation.metadata?.status === 'consistent'
      && /^PPSA\d{5}$/.test(validation.metadata.titleId) ? validation.metadata : null;
    const evidence = value => field(value, 'ps5-fih-cnt-param-json', metadata ? 'high' : 'low', observedAt);
    return { titleId: evidence(metadata?.titleId), contentId: evidence(metadata?.contentId), version: evidence(metadata?.version),
      componentType: evidence(metadata?.componentType), reviewRequired: !metadata, candidates: { titleIds: metadata ? [metadata.titleId] : [], contentIds: metadata ? [metadata.contentId] : [] } };
  }
  const stat = fs.statSync(filename);
  const length = Math.min(stat.size, 16 * 1024 * 1024);
  const descriptor = fs.openSync(filename, 'r');
  const buffer = Buffer.alloc(length);
  try { fs.readSync(descriptor, buffer, 0, length, 0); } finally { fs.closeSync(descriptor); }
  const header = buffer.toString('latin1');
  const contentIds = [...new Set((header.match(CONTENT_ID_SEARCH) || []).map(value => value.toUpperCase()))];
  const headerIds = [...new Set((header.match(TITLE_ID_SEARCH) || []).map(value => value.toUpperCase()))];
  const filenameIds = [...new Set((String(relativePath).match(TITLE_ID_SEARCH) || []).map(value => value.toUpperCase()))];
  const titleId = contentIds.length === 1 ? idFromContentId(contentIds[0]) : headerIds.length === 1 ? headerIds[0] : filenameIds.length === 1 ? filenameIds[0] : null;
  const source = contentIds.length === 1 ? 'pkg-content-id' : headerIds.length === 1 ? 'pkg-header-scan' : filenameIds.length === 1 ? 'filename-heuristic' : 'unknown';
  const confidence = contentIds.length === 1 ? 'high' : headerIds.length === 1 ? 'medium' : 'low';
  const version = String(relativePath).match(VERSION_SEARCH)?.[1] || null;
  return {
    titleId: field(titleId, source, confidence, observedAt),
    contentId: field(contentIds.length === 1 ? contentIds[0] : null, contentIds.length === 1 ? 'pkg-content-id' : 'unknown', contentIds.length === 1 ? 'high' : 'low', observedAt),
    version: field(version, version ? 'filename-heuristic' : 'unknown', 'low', observedAt),
    componentType: field(heuristicType(relativePath), 'filename-heuristic', 'low', observedAt),
    candidates: { titleIds: [...new Set([...headerIds, ...filenameIds])], contentIds },
  };
}

async function sha256File(filename) {
  const digest = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filename)) digest.update(chunk);
  return digest.digest('hex');
}

function createImportClassifierService({ stagingStore, packageInspector = defaultPackageInspector, now = () => Date.now(), limits = {} }) {
  if (!stagingStore || typeof stagingStore.openForInspection !== 'function' || typeof stagingStore.saveClassification !== 'function') throw new TypeError('A classification-capable stagingStore is required');
  const maxFiles = Number(limits.maxFiles || 10000);
  const maxDepth = Number(limits.maxDepth || 32);

  function walk(root, knownPaths) {
    const files = [];
    const directories = [{ folder: root, relative: '', depth: 0 }];
    while (directories.length) {
      const current = directories.shift();
      if (current.depth > maxDepth) throw classifierError('Importstructuur is te diep.', 413, 'CLASSIFIER_LIMIT');
      for (const entry of fs.readdirSync(current.folder, { withFileTypes: true })) {
        if (!current.relative && entry.name === '.chimera') continue;
        const relativePath = [current.relative, entry.name].filter(Boolean).join('/');
        const fullPath = path.join(current.folder, entry.name);
        const stat = fs.lstatSync(fullPath);
        if (stat.isSymbolicLink()) throw classifierError(L('Links are not allowed in classification staging.', 'Links zijn niet toegestaan in classificatiestaging.'), 422, 'CLASSIFIER_LINK');
        if (stat.isDirectory()) directories.push({ folder: fullPath, relative: relativePath, depth: current.depth + 1 });
        else if (stat.isFile() && (knownPaths.has(relativePath) || !/^\.inspection\/[^/]+\/extraction\.json$/.test(relativePath))) files.push({ relativePath, fullPath, size: stat.size });
        if (files.length > maxFiles) throw classifierError(L('Import contains too many files to classify safely.', 'Import bevat te veel bestanden om veilig te classificeren.'), 413, 'CLASSIFIER_LIMIT');
      }
    }
    return files;
  }

  function evidenceValue(value, fallbackSource, fallbackConfidence, observedAt) {
    if (value && typeof value === 'object' && Object.hasOwn(value, 'value')) return field(value.value, value.source || fallbackSource, value.confidence || fallbackConfidence, value.observedAt || observedAt);
    return field(value, fallbackSource, fallbackConfidence, observedAt);
  }

  async function classify(jobId, owner) {
    const staging = stagingStore.openForInspection(jobId, owner);
    const observedAt = now();
    const knownHashes = new Map(staging.components.map(component => [component.relativePath, component.sha256]));
    const files = walk(staging.payloadPath, knownHashes);
    const relativeFiles = new Set(files.map(file => file.relativePath));
    let folderName = '';
    const components = [];
    const notes = [];
    const issues = [];

    for (const item of files) {
      const extension = path.extname(item.relativePath).toLowerCase();
      const componentId = crypto.createHash('sha256').update(item.relativePath).digest('hex').slice(0, 24);
      const sha256 = knownHashes.get(item.relativePath) || await sha256File(item.fullPath);
      if (extension === '.pkg') {
        const inspected = await packageInspector(item.fullPath, item.relativePath, observedAt);
        if (inspected.reviewRequired === true) issues.push({ code: 'package-metadata-review-required', severity: 'review', componentId,
          message: L('PS5 FIH metadata requires review.', 'PS5 FIH-metadata vereist controle.') });
        const titleId = evidenceValue(inspected.titleId, inspected.source || 'package-inspector', inspected.confidence || 'medium', observedAt);
        const contentId = evidenceValue(inspected.contentId, inspected.source || 'package-inspector', inspected.confidence || 'medium', observedAt);
        const version = evidenceValue(inspected.version, inspected.source || 'package-inspector', inspected.confidence || 'medium', observedAt);
        const suggestedType = categoryType(inspected.category || inspected.componentType?.value || inspected.componentType) || heuristicType(item.relativePath);
        const componentType = evidenceValue(suggestedType, categoryType(inspected.category || inspected.componentType?.value || inspected.componentType) ? (inspected.componentType?.source || inspected.source || 'package-inspector') : 'filename-heuristic', categoryType(inspected.category || inspected.componentType?.value || inspected.componentType) ? (inspected.componentType?.confidence || inspected.confidence || 'medium') : 'low', observedAt);
        const normalizedId = normalizeTitleId(titleId.value);
        if (titleId.value && !normalizedId) issues.push({ code: 'invalid-title-id', severity: 'error', componentId, message: 'Package title ID is invalid.' });
        const contentTitleId = idFromContentId(contentId.value);
        if (normalizedId && contentTitleId && normalizedId !== contentTitleId) issues.push({ code: 'content-title-mismatch', severity: 'error', componentId, message: 'Content ID and title ID do not match.' });
        if ((inspected.candidates?.titleIds || []).length > 1) issues.push({ code: 'ambiguous-title-id', severity: 'error', componentId, message: 'Multiple title IDs were observed.' });
        if ([...new Set(inspected.candidates?.versions || [])].length > 1) issues.push({ code: 'ambiguous-version', severity: 'review', componentId, message: 'Multiple package versions were observed.' });
        if (['base', 'update'].includes(componentType.value) && (!version.value || CONFIDENCE[version.confidence] < CONFIDENCE.medium)) issues.push({ code: 'version-review-required', severity: 'review', componentId, message: 'Base/update version requires stronger evidence.' });
        components.push({ id: componentId, relativePath: item.relativePath, size: item.size, sha256, type: componentType, titleId, contentId, version, platform: normalizedId?.startsWith('CUSA') ? 'ps4' : normalizedId?.startsWith('PPSA') ? 'ps5' : 'unknown', validated: false, provenance: [{ source: titleId.source, confidence: titleId.confidence, observedAt }, { source: 'staging-sha256', confidence: 'verified', observedAt }] });
        continue;
      }
      if (/(?:^|\/)sce_sys\/param\.json$/.test(item.relativePath)) {
        const prefix = item.relativePath.slice(0, -'sce_sys/param.json'.length);
        if (relativeFiles.has(prefix + 'eboot.bin')) {
          const metadata = await readLocalMetadata(path.dirname(path.dirname(item.fullPath)), true, true);
          const titleId = normalizeTitleId(metadata?.game_id);
          if (titleId?.startsWith('PPSA') && metadata.param_path === item.fullPath) {
            const source = 'param-json';
            folderName = metadata.title;
            components.push({ id: componentId, relativePath: item.relativePath, size: item.size, sha256, type: field('dump_folder', source, 'high', observedAt),
              titleId: field(titleId, source, 'high', observedAt), contentId: field(metadata.content_id, source, 'high', observedAt),
              version: field(metadata.version, source, 'high', observedAt), platform: 'ps5', validated: false,
              provenance: [{ source, confidence: 'high', observedAt }, { source: 'staging-sha256', confidence: 'verified', observedAt }] });
            continue;
          }
        }
      }
      if (path.basename(item.relativePath).toLowerCase() === 'param.sfo') {
        const metadata = parseSfo(fs.readFileSync(item.fullPath));
        const titleIdValue = normalizeTitleId(metadata.game_id);
        const dumpPath = item.relativePath.replace(/(?:^|\/)sce_sys\/param\.sfo$/i, '').replace(/(?:^|\/)param\.sfo$/i, '') || '.';
        components.push({ id: componentId, relativePath: dumpPath, size: item.size, sha256, type: field('dump_folder', 'param-sfo', 'high', observedAt), titleId: field(titleIdValue, 'param-sfo', titleIdValue ? 'high' : 'low', observedAt), contentId: field(metadata.content_id, 'param-sfo', metadata.content_id ? 'high' : 'low', observedAt), version: field(metadata.version, 'param-sfo', metadata.version ? 'high' : 'low', observedAt), platform: titleIdValue?.startsWith('CUSA') ? 'ps4' : titleIdValue?.startsWith('PPSA') ? 'ps5' : 'unknown', validated: false, provenance: [{ source: 'param-sfo', confidence: 'high', observedAt }, { source: 'staging-sha256', confidence: 'verified', observedAt }] });
        continue;
      }
      if (['.txt', '.md', '.nfo'].includes(extension)) notes.push({ relativePath: item.relativePath, size: item.size, sha256, provenance: 'uploaded', execution: 'never' });
      const type = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm'].includes(extension) ? 'image' : /(?:patch|backport)/i.test(item.relativePath) ? 'patch_bundle' : /(?:apr|ampr)/i.test(item.relativePath) ? 'apr_ampr' : 'auxiliary';
      components.push({ id: componentId, relativePath: item.relativePath, size: item.size, sha256, type: field(type, 'extension-or-path-heuristic', 'low', observedAt), titleId: field(null, 'unknown', 'low', observedAt), contentId: field(null, 'unknown', 'low', observedAt), version: field(null, 'unknown', 'low', observedAt), platform: 'unknown', validated: type === 'image', provenance: [{ source: 'staging-sha256', confidence: 'verified', observedAt }] });
    }

    const observedIds = [...new Set(components.map(component => normalizeTitleId(component.titleId.value)).filter(Boolean))];
    const strongIds = [...new Set(components.filter(component => CONFIDENCE[component.titleId.confidence] >= CONFIDENCE.medium).map(component => normalizeTitleId(component.titleId.value)).filter(Boolean))];
    const canonicalTitleId = strongIds.length === 1 ? strongIds[0] : null;
    if (strongIds.length > 1) issues.push({ code: 'multiple-title-ids', severity: 'error', message: `Import contains multiple title IDs: ${strongIds.join(', ')}.` });
    if (!canonicalTitleId) issues.push({ code: strongIds.length ? 'ambiguous-title' : 'title-review-required', severity: 'review', message: 'A title ID must be confirmed from stronger evidence.' });
    const bases = components.filter(component => ['base', 'dump_folder'].includes(component.type.value));
    if (bases.length !== 1) issues.push({ code: bases.length ? 'multiple-base-components' : 'base-missing', severity: 'review', message: 'Exactly one base or dump component must be confirmed.' });
    for (const component of components) {
      const id = normalizeTitleId(component.titleId.value);
      const identityRequired = ['base', 'update', 'dlc', 'dump_folder'].includes(component.type.value);
      const confidenceSufficient = CONFIDENCE[component.titleId.confidence] >= CONFIDENCE.medium && CONFIDENCE[component.type.confidence] >= CONFIDENCE.medium;
      component.validated = component.validated || Boolean(identityRequired && canonicalTitleId && id === canonicalTitleId && confidenceSufficient && !issues.some(issue => issue.componentId === component.id && ['error', 'review'].includes(issue.severity)));
      if (identityRequired && canonicalTitleId && id && id !== canonicalTitleId) issues.push({ code: 'component-title-mismatch', severity: 'error', componentId: component.id, message: `${component.relativePath} belongs to ${id}, not ${canonicalTitleId}.` });
      if (identityRequired && !component.validated) issues.push({ code: 'component-review-required', severity: 'review', componentId: component.id, message: `${component.relativePath} requires identity/type review.` });
    }
    const installOrder = components.filter(component => component.validated && ['base', 'update', 'dlc', 'unlocker', 'auxiliary', 'patch_bundle', 'apr_ampr', 'dump_folder'].includes(component.type.value))
      .sort((left, right) => (TYPE_ORDER[left.type.value] || 999) - (TYPE_ORDER[right.type.value] || 999) || String(left.version.value || '').localeCompare(String(right.version.value || ''), undefined, { numeric: true }) || left.relativePath.localeCompare(right.relativePath))
      .map((component, index) => ({ order: index + 1, componentId: component.id, componentType: component.type.value, action: 'proposal-only' }));
    const needsReview = issues.length > 0 || components.some(component => ['base', 'update', 'dlc', 'dump_folder'].includes(component.type.value) && !component.validated);
    const classification = {
      schema: 1,
      jobId,
      status: needsReview ? 'review-required' : 'classified',
      classifiedAt: observedAt,
      title: { ...(folderName && bases.length === 1 ? { name: field(folderName, 'param-json', 'high', observedAt) } : {}), id: field(canonicalTitleId, strongIds.length === 1 ? 'component-consensus' : 'review-required', strongIds.length === 1 ? 'high' : 'low', observedAt), platform: canonicalTitleId?.startsWith('CUSA') ? 'ps4' : canonicalTitleId?.startsWith('PPSA') ? 'ps5' : 'unknown', observedIds },
      components,
      issues,
      notes,
      recipeProposal: { schema: 1, execution: 'disabled-until-validated', installOrder, arbitraryCommands: [], notesExecutable: false },
    };
    return stagingStore.saveClassification(jobId, owner, classification);
  }

  return Object.freeze({ classify, get: (jobId, owner) => stagingStore.getClassification(jobId, owner) });
}

module.exports = { COMPONENT_TYPES, createImportClassifierService, defaultPackageInspector, heuristicType, normalizeTitleId };
