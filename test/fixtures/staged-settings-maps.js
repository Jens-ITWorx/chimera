'use strict';

function stagedSettingsMaps(values, secretValues) {
  const staged = structuredClone(values);
  const stagedSecrets = structuredClone(secretValues);
  const replace = (draft, target) => {
    target.clear();
    for (const [key, value] of draft) target.set(key, value);
  };
  return {
    settings: { get: (key, fallback) => staged.has(key) ? staged.get(key) : fallback, set: (key, value) => staged.set(key, value) },
    secrets: { has: key => stagedSecrets.has(key), get: key => stagedSecrets.get(key) || '', set: (key, value) => value ? stagedSecrets.set(key, value) : stagedSecrets.delete(key) },
    commit() { replace(staged, values); replace(stagedSecrets, secretValues); },
  };
}

module.exports = { stagedSettingsMaps };
