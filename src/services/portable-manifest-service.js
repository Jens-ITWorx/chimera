'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sanitizeRelativePath } = require('./import-upload-service');

const SHA256 = /^[0-9a-f]{64}$/;
const TITLE_ID = /^(?:CUSA|PPSA)\d{5}$/;
const TYPES = new Set(['base', 'update', 'dlc', 'unlocker', 'auxiliary', 'patch_bundle', 'apr_ampr', 'dump_folder', 'image', 'metadata']);
const TYPE_FOLDERS = Object.freeze({ base: 'base', dump_folder: 'base', update: 'updates', dlc: 'dlc', unlocker: 'dlc', auxiliary: 'auxiliary', patch_bundle: 'patches', apr_ampr: 'patches', image: 'media', metadata: 'metadata' });

function manifestError(message, code = 'MANIFEST_INVALID') {
  return Object.assign(new Error(message), { statusCode: 422, code });
}

function cleanSegment(value, fallback = 'Untitled') {
  const cleaned = String(value || '').normalize('NFKC').replace(/[<>:"/\\|?*\0-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').trim();
  return (cleaned || fallback).slice(0, 120).replace(/[ .]+$/g, '') || fallback;
}

function safeRelative(value) {
  try { return sanitizeRelativePath(value); }
  catch (_) { throw manifestError('Manifestpad is niet relatief of bevat traversal.', 'MANIFEST_PATH'); }
}

function suffixCollision(relativePath, seed) {
  const extension = path.posix.extname(relativePath);
  const base = extension ? relativePath.slice(0, -extension.length) : relativePath;
  const suffix = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 8);
  return `${base}~${suffix}${extension}`;
}

function componentTarget(component) {
  const type = component.type.value;
  const folder = TYPE_FOLDERS[type] || 'auxiliary';
  if (type === 'dump_folder') return folder;
  const filename = cleanSegment(path.posix.basename(component.relativePath), `${component.id}.bin`);
  if (type === 'update' && component.version.value) return `${folder}/v${cleanSegment(component.version.value, 'unknown')}/${filename}`;
  return `${folder}/${filename}`;
}

function previewNormalizedLayout(classification, options = {}) {
  const titleId = String(classification?.title?.id?.value || options.titleId || '').toUpperCase();
  const platform = titleId.startsWith('CUSA') ? 'ps4' : titleId.startsWith('PPSA') ? 'ps5' : String(classification?.title?.platform || 'unknown');
  const titleName = cleanSegment(options.titleName || classification?.title?.name?.value || titleId || 'Review Required');
  const rootFolder = platform === 'ps4' ? 'PS4-Games' : platform === 'ps5' ? 'PS5-Games' : 'Unclassified';
  const destination = `${rootFolder}/${titleName} [${TITLE_ID.test(titleId) ? titleId : 'REVIEW'}]`;
  const folderRoots = (classification?.components || []).filter(item => item.type.value === 'dump_folder' && item.type.source === 'param-json')
    .map(item => item.relativePath.slice(0, -'sce_sys/param.json'.length));
  const occupied = new Set();
  const components = [...(classification?.components || [])].sort((left, right) => left.relativePath.localeCompare(right.relativePath) || left.id.localeCompare(right.id)).map(component => {
    const root = folderRoots.find(prefix => component.relativePath.startsWith(prefix));
    let normalizedRelativePath = safeRelative(root === undefined ? componentTarget(component) : 'base/' + component.relativePath.slice(root.length));
    if (root !== undefined && occupied.has(normalizedRelativePath.toLowerCase())) throw manifestError(L('Game files have conflicting names.', 'Gamebestanden hebben conflicterende namen.'), 'MANIFEST_COLLISION');
    const key = normalizedRelativePath.toLocaleLowerCase('en-US');
    if (occupied.has(key)) normalizedRelativePath = suffixCollision(normalizedRelativePath, `${component.relativePath}:${component.sha256}`);
    let collisionKey = normalizedRelativePath.toLocaleLowerCase('en-US');
    let counter = 1;
    while (occupied.has(collisionKey)) {
      normalizedRelativePath = suffixCollision(componentTarget(component), `${component.relativePath}:${component.sha256}:${counter++}`);
      collisionKey = normalizedRelativePath.toLocaleLowerCase('en-US');
    }
    occupied.add(collisionKey);
    return { componentId: component.id, originalRelativePath: component.relativePath, normalizedRelativePath };
  });
  return { destination: safeRelative(destination), platform, titleId: TITLE_ID.test(titleId) ? titleId : null, titleName, components };
}

function validateEvidence(value) {
  return value && typeof value === 'object' && ['string', 'object'].includes(typeof value.value) && typeof value.source === 'string' && typeof value.confidence === 'string';
}

function validateManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object' || manifest.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (!manifest?.title || !TITLE_ID.test(String(manifest.title.titleId || ''))) errors.push('title.titleId is invalid');
  if (!['ps4', 'ps5'].includes(manifest?.title?.platform)) errors.push('title.platform is invalid');
  if (!Array.isArray(manifest?.components) || !manifest.components.length || manifest.components.length > 10000) errors.push('components must contain 1-10000 items');
  const ids = new Set();
  const paths = new Set();
  for (const component of manifest?.components || []) {
    if (!/^[0-9a-f]{24}$/.test(String(component.id || '')) || ids.has(component.id)) errors.push('component id is invalid or duplicated');
    ids.add(component.id);
    if (!TYPES.has(component.type)) errors.push(`component type is invalid: ${component.type}`);
    if (!Number.isSafeInteger(component.size) || component.size < 0) errors.push(`component size is invalid: ${component.id}`);
    if (!SHA256.test(String(component.sha256 || ''))) errors.push(`component hash is invalid: ${component.id}`);
    try { safeRelative(component.originalRelativePath); safeRelative(component.normalizedRelativePath); }
    catch (error) { errors.push(error.message); }
    const collision = String(component.normalizedRelativePath || '').toLocaleLowerCase('en-US');
    if (paths.has(collision)) errors.push(`normalized path collision: ${component.normalizedRelativePath}`);
    paths.add(collision);
    if (!Array.isArray(component.provenance) || !component.provenance.length) errors.push(`component provenance missing: ${component.id}`);
    if (!validateEvidence(component.titleId) || !validateEvidence(component.contentId) || !validateEvidence(component.version)) errors.push(`component evidence invalid: ${component.id}`);
  }
  const orderIds = new Set();
  for (const step of manifest?.recipe?.installOrder || []) {
    if (!ids.has(step.componentId) || orderIds.has(step.componentId) || step.action !== 'proposal-only') errors.push('recipe install order is invalid');
    orderIds.add(step.componentId);
  }
  if (typeof manifest?.recipe?.installNotes !== 'string' || manifest.recipe.installNotes.length > 10000) errors.push('recipe install notes are invalid');
  for (const [kind, allowed] of [['patches', ['patch_bundle', 'apr_ampr']], ['artwork', ['image']]]) {
    const selected = manifest?.recipe?.attachments?.[kind];
    if (!Array.isArray(selected) || selected.some(item => !ids.has(item.componentId) || !allowed.includes(item.type))) errors.push(`recipe ${kind} selection is invalid`);
  }
  if (manifest?.recipe?.notesExecutable !== false || (manifest?.recipe?.arbitraryCommands || []).length) errors.push('notes or arbitrary commands cannot be executable');
  if ((manifest?.notes || []).some(note => note.execution !== 'never' || !SHA256.test(String(note.sha256 || '')))) errors.push('notes must be non-executable and hashed');
  return { valid: errors.length === 0, errors };
}

function buildManifest(classification, options = {}, generatedAt = Date.now()) {
  if (!classification || classification.status !== 'classified' || !TITLE_ID.test(String(classification.title?.id?.value || ''))) throw manifestError('Classificatie moet volledig gevalideerd zijn.', 'MANIFEST_CLASSIFICATION');
  const preview = previewNormalizedLayout(classification, options);
  const layout = new Map(preview.components.map(item => [item.componentId, item]));
  const componentsById = new Map(classification.components.map(component => [component.id, component]));
  const proposedOrder = classification.recipeProposal.installOrder.map(item => item.componentId);
  const requestedOrder = Array.isArray(options.componentOrder) ? options.componentOrder.map(String) : proposedOrder;
  if (requestedOrder.length !== proposedOrder.length || new Set(requestedOrder).size !== requestedOrder.length || requestedOrder.some(id => !proposedOrder.includes(id))) throw manifestError('De componentvolgorde moet elk voorgesteld onderdeel exact eenmaal bevatten.', 'MANIFEST_ORDER');
  const proposalById = new Map(classification.recipeProposal.installOrder.map(item => [item.componentId, item]));
  const userNotes = String(options.installNotes || '').replace(/\0/g, '').trim();
  if (userNotes.length > 10000) throw manifestError('Installatienotities zijn te lang.', 'MANIFEST_NOTES');
  function selections(ids, allowedTypes, label) {
    const values = Array.isArray(ids) ? [...new Set(ids.map(String))] : [];
    if (values.some(id => !componentsById.has(id) || !allowedTypes.includes(componentsById.get(id).type.value))) throw manifestError(`Ongeldige ${label}-selectie.`, 'MANIFEST_SELECTION');
    return values.map(componentId => ({ componentId, type: componentsById.get(componentId).type.value }));
  }
  const attachments = {
    patches: selections(options.patchComponentIds, ['patch_bundle', 'apr_ampr'], 'patch/APR'),
    artwork: selections(options.artworkComponentIds, ['image'], 'artwork'),
  };
  const manifest = {
    schemaVersion: 1,
    createdAt: generatedAt,
    import: { jobId: String(classification.jobId || ''), source: 'managed-import', classificationStatus: classification.status },
    title: { platform: preview.platform, titleId: preview.titleId, name: preview.titleName, provenance: classification.title.id },
    destination: { relativePath: preview.destination, template: `${preview.platform === 'ps4' ? 'PS4-Games' : 'PS5-Games'}/<Title> [<TITLE_ID>]` },
    components: classification.components.map(component => ({
      id: component.id,
      type: component.type.value,
      required: ['base', 'dump_folder'].includes(component.type.value),
      originalRelativePath: component.relativePath,
      originalName: path.posix.basename(component.relativePath),
      normalizedRelativePath: layout.get(component.id).normalizedRelativePath,
      size: component.size,
      sha256: component.sha256,
      platform: component.platform,
      titleId: component.titleId,
      contentId: component.contentId,
      version: component.version,
      provenance: component.provenance.map(item => ({ ...item })),
    })),
    notes: classification.notes.map(note => ({ ...note, execution: 'never' })),
    recipe: {
      schema: 1,
      execution: 'disabled-until-validated',
      installOrder: requestedOrder.map((componentId, index) => ({ ...proposalById.get(componentId), order: index + 1 })),
      installNotes: userNotes,
      attachments,
      arbitraryCommands: [],
      notesExecutable: false,
    },
  };
  const validation = validateManifest(manifest);
  if (!validation.valid) throw manifestError(`Manifestvalidatie mislukt: ${validation.errors.join('; ')}`);
  return manifest;
}

function inventoryFromManifest(manifest) {
  const validation = validateManifest(manifest);
  if (!validation.valid) throw manifestError(`Manifestvalidatie mislukt: ${validation.errors.join('; ')}`);
  const versions = manifest.components.filter(component => ['base', 'update'].includes(component.type) && component.version.value).map(component => ({ type: component.type, ...component.version }));
  return {
    title: { platform: manifest.title.platform, titleId: manifest.title.titleId, name: manifest.title.name, metadataSource: 'portable-manifest', provenance: manifest.title.provenance },
    localCopy: { copyType: 'managed-folder', relativePath: manifest.destination.relativePath, evidenceSource: 'portable-manifest', componentCount: manifest.components.length, totalBytes: manifest.components.reduce((sum, component) => sum + component.size, 0), versions },
    packages: manifest.components.filter(component => ['base', 'update', 'dlc', 'unlocker'].includes(component.type)).map(component => ({ componentId: component.id, type: component.type, relativePath: component.normalizedRelativePath, sha256: component.sha256, titleId: component.titleId.value, contentId: component.contentId.value, version: component.version.value, provenance: component.provenance })),
    recipe: JSON.parse(JSON.stringify(manifest.recipe)),
  };
}

function createPortableManifestService({ stagingStore, now = () => Date.now() }) {
  if (!stagingStore || typeof stagingStore.getClassification !== 'function' || typeof stagingStore.openForInspection !== 'function' || typeof stagingStore.saveManifest !== 'function') throw new TypeError('A manifest-capable stagingStore is required');
  function preview(jobId, owner, options = {}) { return previewNormalizedLayout(stagingStore.getClassification(jobId, owner), options); }
  function create(jobId, owner, options = {}) {
    const classification = stagingStore.getClassification(jobId, owner);
    const staging = stagingStore.openForInspection(jobId, owner);
    const manifest = buildManifest(classification, options, now());
    const folder = path.join(staging.payloadPath, '.chimera');
    const target = path.join(folder, 'manifest.json');
    fs.mkdirSync(folder, { recursive: true, mode: 0o750 });
    const content = `${JSON.stringify(manifest, null, 2)}\n`;
    const temporary = `${target}.tmp-${crypto.randomUUID()}`;
    fs.writeFileSync(temporary, content, { mode: 0o600 });
    fs.renameSync(temporary, target);
    const sha256 = crypto.createHash('sha256').update(content).digest('hex');
    stagingStore.saveManifest(jobId, owner, manifest, sha256);
    return { manifest, sha256 };
  }
  return Object.freeze({ create, inventoryFromManifest, preview, validate: validateManifest });
}

module.exports = { buildManifest, cleanSegment, createPortableManifestService, inventoryFromManifest, previewNormalizedLayout, validateManifest };
