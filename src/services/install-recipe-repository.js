'use strict';

const crypto = require('crypto');
const { createInstallRecipeService } = require('./install-recipe-service');

const KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ALL_CAPABILITIES = Object.freeze({ canInstall: true, canCopy: true, canMount: true, canRead: true, stagingPatch: true });
function integer(value) { const parsed = Number(value); return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0; }
function text(value, max = 10000) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }
function parse(value, fallback) { try { return JSON.parse(value); } catch (_) { return fallback; } }
function publicRecipe(row) {
  if (!row) return null;
  return { id: integer(row.id), packageSetId: integer(row.package_set_id), recipeKey: row.recipe_key, version: integer(row.version), schemaVersion: integer(row.schema_version), label: row.label, notes: row.notes, state: row.state, recipeSha256: row.recipe_sha256, recipe: parse(row.recipe_json, null), validation: parse(row.validation_json, {}), createdAt: Number(row.created_at) };
}

function createInstallRecipeRepository({ db, validator = createInstallRecipeService(), now = () => Date.now() }) {
  if (!db?.runQuery || !db?.runMutatingSqlWithParams || !db?.runInTransaction) throw new TypeError('Database adapter is required');
  function listByTitle(titleId) {
    const id = integer(titleId); if (!id) return [];
    return db.runQuery(`SELECT install_recipes.* FROM install_recipes JOIN package_sets ON package_sets.id=install_recipes.package_set_id WHERE package_sets.title_id=${id} ORDER BY install_recipes.package_set_id, install_recipes.recipe_key, install_recipes.version DESC`).map(publicRecipe);
  }
  function latest(packageSetId, recipeKey) {
    const escaped = recipeKey.replace(/'/g, "''");
    return publicRecipe(db.runQuery(`SELECT * FROM install_recipes WHERE package_set_id=${integer(packageSetId)} AND recipe_key='${escaped}' ORDER BY version DESC LIMIT 1`)[0]);
  }
  function saveVersion({ packageSet, recipeKey, label, notes, steps, expectedVersion = 0 }) {
    if (!packageSet?.id || !KEY.test(recipeKey || '')) throw Object.assign(new Error('Kies een geldige packagevariant en recipe key.'), { code: 'RECIPE_EDITOR_INPUT' });
    const previous = latest(packageSet.id, recipeKey);
    const actualVersion = previous?.version || 0;
    if (Number(expectedVersion || 0) !== actualVersion) throw Object.assign(new Error(`Recipe is gewijzigd. Verwacht v${expectedVersion || 0}, huidig v${actualVersion}. Herlaad voor je opnieuw opslaat.`), { code: 'RECIPE_VERSION_CONFLICT', currentVersion: actualVersion });
    const version = actualVersion + 1;
    const recipe = { schemaVersion: 1, recipeVersion: version, packageSetId: packageSet.id, notes: text(notes), steps };
    const validated = validator.validate(recipe, packageSet, { destinationCapabilities: ALL_CAPABILITIES });
    const stored = { ...recipe, steps: validated.orderedSteps.map(({ order, ...step }) => step) };
    const recipeJson = JSON.stringify(stored);
    const recipeSha256 = crypto.createHash('sha256').update(recipeJson).digest('hex');
    return db.runInTransaction(() => {
      db.runMutatingSqlWithParams('INSERT INTO install_recipes (package_set_id,recipe_key,version,schema_version,label,notes,state,recipe_sha256,recipe_json,validation_json,created_at) VALUES (@packageSetId,@recipeKey,@version,1,@label,@notes,\'draft\',@recipeSha256,@recipeJson,@validationJson,@createdAt)', { packageSetId: packageSet.id, recipeKey, version, label: text(label, 120), notes: text(notes), recipeSha256, recipeJson, validationJson: JSON.stringify(validated.validation), createdAt: now() });
      const recipeId = integer(db.runQuery('SELECT last_insert_rowid() AS id')[0]?.id);
      for (const step of validated.orderedSteps) db.runMutatingSqlWithParams('INSERT INTO install_recipe_steps (recipe_id,step_key,component_key,action,required,order_index,depends_on_json,destination_caps_json) VALUES (@recipeId,@stepKey,@componentKey,@action,@required,@orderIndex,@dependsOn,@capabilities)', { recipeId, stepKey: step.id, componentKey: step.componentId, action: step.action, required: step.required ? 1 : 0, orderIndex: step.order, dependsOn: JSON.stringify(step.dependsOn), capabilities: JSON.stringify(step.destinationCapabilities) });
      return publicRecipe(db.runQuery(`SELECT * FROM install_recipes WHERE id=${recipeId}`)[0]);
    });
  }
  return Object.freeze({ latest, listByTitle, saveVersion });
}

module.exports = { createInstallRecipeRepository, publicRecipe };
