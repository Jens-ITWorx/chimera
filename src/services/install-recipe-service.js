'use strict';

const crypto = require('crypto');

const RECIPE_KEYS = new Set(['schemaVersion', 'recipeVersion', 'packageSetId', 'steps', 'notes']);
const STEP_KEYS = new Set(['id', 'componentId', 'action', 'required', 'dependsOn', 'destinationCapabilities', 'orderHint']);
const ACTIONS = new Set(['install-package', 'copy-folder', 'apply-patch-staging', 'attach-artwork', 'verify']);
const CAPABILITIES = new Set(['canInstall', 'canCopy', 'canMount', 'canRead', 'stagingPatch']);
const ACTION_CAPABILITIES = Object.freeze({ 'install-package': ['canInstall'], 'copy-folder': ['canCopy'], 'apply-patch-staging': ['canCopy', 'stagingPatch'], 'attach-artwork': ['canCopy'], verify: ['canRead'] });
const TYPE_ACTIONS = Object.freeze({ base: ['install-package', 'verify'], update: ['install-package', 'verify'], dlc: ['install-package', 'verify'], unlocker: ['install-package', 'verify'], auxiliary: ['copy-folder', 'verify'], patch_bundle: ['apply-patch-staging', 'verify'], apr_ampr: ['apply-patch-staging', 'verify'], image: ['attach-artwork', 'verify'], dump: ['copy-folder', 'verify'], dump_folder: ['copy-folder', 'verify'], metadata: ['copy-folder', 'verify'] });
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TITLE_ID = /(?:CUSA|PPSA)\d{5}/i;

function recipeError(message, code, details = {}) { return Object.assign(new Error(message), { code, details }); }
function plainObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function exactKeys(value, allowed, label) {
  if (!plainObject(value)) throw recipeError(`${label} moet een object zijn.`, 'RECIPE_SCHEMA');
  const unknown = Object.keys(value).filter(key => !allowed.has(key));
  if (unknown.length) throw recipeError(`${label} bevat niet-toegestane velden: ${unknown.join(', ')}.`, 'RECIPE_SCHEMA', { unknown });
}
function uniqueStrings(values, allowed, label) {
  if (!Array.isArray(values) || values.length > 10000 || values.some(value => typeof value !== 'string' || !value || (allowed && !allowed.has(value))) || new Set(values).size !== values.length) throw recipeError(`${label} is ongeldig.`, 'RECIPE_SCHEMA');
  return [...values];
}
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (plainObject(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function deepFreeze(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const child of Object.values(value)) deepFreeze(child); } return value; }
function evidenceValue(value) { return plainObject(value) && Object.hasOwn(value, 'value') ? value.value : value; }
function componentTitleId(component) {
  const values = [component.contentId, component.metadata?.contentId, component.metadata?.titleId].map(evidenceValue).filter(value => typeof value === 'string');
  for (const value of values) { const match = value.match(TITLE_ID); if (match) return match[0].toUpperCase(); }
  return null;
}
function compareVersions(left, right) {
  const a = String(left || '').split(/[._-]/).map(value => Number(value));
  const b = String(right || '').split(/[._-]/).map(value => Number(value));
  if (a.some(Number.isNaN) || b.some(Number.isNaN)) return null;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) { const difference = (a[index] || 0) - (b[index] || 0); if (difference) return Math.sign(difference); }
  return 0;
}

function normalizeRecipe(recipe, packageSet) {
  exactKeys(recipe, RECIPE_KEYS, 'Recipe');
  if (recipe.schemaVersion !== 1 || !Number.isSafeInteger(recipe.recipeVersion) || recipe.recipeVersion < 1 || !Number.isSafeInteger(recipe.packageSetId) || recipe.packageSetId < 1 || recipe.packageSetId !== packageSet.id || typeof recipe.notes !== 'string' || recipe.notes.length > 10000 || !Array.isArray(recipe.steps) || !recipe.steps.length || recipe.steps.length > 10000) throw recipeError('Recipe voldoet niet aan schema v1.', 'RECIPE_SCHEMA');
  const stepIds = new Set(); const componentIds = new Set();
  const steps = recipe.steps.map((step, index) => {
    exactKeys(step, STEP_KEYS, `Stap ${index + 1}`);
    if (!ID_PATTERN.test(step.id || '') || stepIds.has(step.id) || typeof step.componentId !== 'string' || !step.componentId || step.componentId.length > 160 || componentIds.has(step.componentId) || !ACTIONS.has(step.action) || typeof step.required !== 'boolean' || (step.orderHint != null && (!Number.isSafeInteger(step.orderHint) || step.orderHint < 1))) throw recipeError(`Stap ${index + 1} is ongeldig of dubbel.`, 'RECIPE_SCHEMA');
    stepIds.add(step.id); componentIds.add(step.componentId);
    return { id: step.id, componentId: step.componentId, action: step.action, required: step.required, dependsOn: uniqueStrings(step.dependsOn, null, 'dependsOn'), destinationCapabilities: uniqueStrings(step.destinationCapabilities, CAPABILITIES, 'destinationCapabilities'), orderHint: step.orderHint || index + 1 };
  });
  return { schemaVersion: 1, recipeVersion: recipe.recipeVersion, packageSetId: recipe.packageSetId, notes: recipe.notes, steps };
}

function validateCompatibility(packageSet, steps, context) {
  const components = new Map(packageSet.components.map(component => [component.componentId, component]));
  const selected = steps.map(step => components.get(step.componentId));
  if (selected.some(component => !component)) throw recipeError('Recipe verwijst naar een ontbrekend packagecomponent.', 'RECIPE_COMPONENT_MISSING');
  for (const component of packageSet.components.filter(item => item.required)) {
    const step = steps.find(item => item.componentId === component.componentId);
    if (!step || !step.required) throw recipeError(`Vereist component ontbreekt of is optioneel: ${component.componentId}.`, 'RECIPE_REQUIRED_COMPONENT');
  }
  for (const step of steps) {
    const component = components.get(step.componentId);
    if (!TYPE_ACTIONS[component.type]?.includes(step.action)) throw recipeError(`Actie ${step.action} past niet bij ${component.type}.`, 'RECIPE_ACTION_MISMATCH');
    const requiredCapabilities = new Set([...ACTION_CAPABILITIES[step.action], ...step.destinationCapabilities]);
    for (const capability of requiredCapabilities) if (context.destinationCapabilities?.[capability] !== true) throw recipeError(`Bestemming mist capability ${capability}.`, 'RECIPE_DESTINATION_CAPABILITY', { capability, stepId: step.id });
    const componentPlatform = component.metadata?.platform;
    if (componentPlatform && packageSet.platform !== 'unknown' && componentPlatform !== packageSet.platform) throw recipeError('Componentplatform past niet bij de package set.', 'RECIPE_PLATFORM_MISMATCH');
    if (component.region && packageSet.region && component.region !== packageSet.region) throw recipeError('Componentregio past niet bij de package set.', 'RECIPE_REGION_MISMATCH');
  }
  const titleIds = new Set(selected.map(componentTitleId).filter(Boolean));
  if (titleIds.size > 1) throw recipeError('Base/update/DLC content IDs verwijzen naar verschillende titels.', 'RECIPE_CONTENT_MISMATCH', { titleIds: [...titleIds] });
  const base = selected.find(component => ['base', 'dump', 'dump_folder'].includes(component.type));
  if (selected.some(component => ['update', 'dlc', 'unlocker'].includes(component.type)) && !base) throw recipeError('Update/DLC/unlocker vereist een base- of dumpcomponent.', 'RECIPE_BASE_MISSING');
  for (const update of selected.filter(component => component.type === 'update')) {
    const comparison = compareVersions(update.version, base?.version);
    if (comparison !== null && comparison < 0) throw recipeError('Updateversie is ouder dan de baseversie.', 'RECIPE_VERSION_MISMATCH');
  }
  return components;
}

function orderSteps(recipe, packageSet, components) {
  const byId = new Map(recipe.steps.map(step => [step.id, step]));
  const byComponent = new Map(recipe.steps.map(step => [step.componentId, step]));
  const dependencies = new Map(recipe.steps.map(step => [step.id, new Set()]));
  for (const step of recipe.steps) for (const dependency of step.dependsOn) {
    if (!byId.has(dependency) || dependency === step.id) throw recipeError(`Stapdependency ontbreekt of verwijst naar zichzelf: ${dependency}.`, 'RECIPE_DEPENDENCY_MISSING');
    dependencies.get(step.id).add(dependency);
  }
  for (const edge of packageSet.dependencies || []) {
    const step = byComponent.get(edge.componentId); const dependency = byComponent.get(edge.dependsOnComponentId);
    if (!step) continue;
    if (!dependency && edge.kind !== 'optional') throw recipeError(`Vereiste componentdependency ontbreekt: ${edge.dependsOnComponentId}.`, 'RECIPE_DEPENDENCY_MISSING');
    if (dependency) dependencies.get(step.id).add(dependency.id);
  }
  for (const step of recipe.steps.filter(item => ['update', 'dlc', 'unlocker'].includes(components.get(item.componentId).type))) {
    const base = recipe.steps.find(item => ['base', 'dump', 'dump_folder'].includes(components.get(item.componentId).type));
    if (base) dependencies.get(step.id).add(base.id);
  }
  const followers = new Map(recipe.steps.map(step => [step.id, []]));
  for (const [stepId, required] of dependencies) for (const dependency of required) followers.get(dependency).push(stepId);
  const compare = (left, right) => left.orderHint - right.orderHint || left.id.localeCompare(right.id);
  const ready = recipe.steps.filter(step => dependencies.get(step.id).size === 0).sort(compare);
  const ordered = [];
  while (ready.length) {
    const step = ready.shift(); ordered.push(step);
    for (const follower of followers.get(step.id).sort()) { dependencies.get(follower).delete(step.id); if (!dependencies.get(follower).size) { ready.push(byId.get(follower)); ready.sort(compare); } }
  }
  if (ordered.length !== recipe.steps.length) throw recipeError('Recipe bevat een cyclische dependency.', 'RECIPE_CYCLE');
  return ordered.map((step, index) => ({ ...step, order: index + 1 }));
}

function validateRecipe(recipe, packageSet, context = {}) {
  if (!plainObject(packageSet) || !Number.isSafeInteger(packageSet.id) || !Array.isArray(packageSet.components) || !packageSet.components.length) throw recipeError('Package set is ongeldig.', 'RECIPE_PACKAGE_SET');
  const normalized = normalizeRecipe(recipe, packageSet);
  const components = validateCompatibility(packageSet, normalized.steps, context);
  return { ...normalized, orderedSteps: orderSteps(normalized, packageSet, components), validatedAt: Number.isFinite(context.now) ? Math.trunc(context.now) : Date.now(), validation: { compatible: true, arbitraryExecution: false, destinationCapabilities: { ...(context.destinationCapabilities || {}) } } };
}

function createInstallRecipeService({ now = () => Date.now() } = {}) {
  function validate(recipe, packageSet, context = {}) { return validateRecipe(recipe, packageSet, { ...context, now: now() }); }
  function freezeForJob(jobId, recipe, packageSet, context = {}) {
    if (typeof jobId !== 'string' || !ID_PATTERN.test(jobId)) throw recipeError('Job-ID is ongeldig.', 'RECIPE_JOB');
    if (context.expectedRecipeVersion != null && context.expectedRecipeVersion !== recipe.recipeVersion) throw recipeError('Recipeversie wijzigde voor het starten van de job.', 'RECIPE_VERSION_CHANGED');
    const validated = validate(recipe, packageSet, context);
    const canonical = { schemaVersion: validated.schemaVersion, recipeVersion: validated.recipeVersion, packageSetId: validated.packageSetId, notes: validated.notes, orderedSteps: validated.orderedSteps, validation: validated.validation };
    return deepFreeze({ jobId, state: 'frozen', frozenAt: now(), recipeVersion: validated.recipeVersion, recipeSha256: crypto.createHash('sha256').update(stableJson(canonical)).digest('hex'), recipe: canonical });
  }
  return Object.freeze({ freezeForJob, validate });
}

module.exports = { compareVersions, createInstallRecipeService, validateRecipe };
