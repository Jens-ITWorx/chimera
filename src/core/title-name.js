'use strict';

// A PS4 patch installed before its base game shows up on the PS5 as "Patch
// Installer". For a real game ID that name is a placeholder, not the title.
const PLACEHOLDER_TITLE_NAMES = Object.freeze(['patch installer']);

// U+FFFD is what a ™ or ® becomes when a name was decoded with the wrong charset.
function cleanTitleName(name) {
  return String(name ?? '').replace(/�/g, '').replace(/\s{2,}/g, ' ').trim();
}

function isPlaceholderTitleName(name, titleId = '') {
  const normalized = cleanTitleName(name).replace(/[™®©]/g, '').trim().toLowerCase();
  return !normalized || PLACEHOLDER_TITLE_NAMES.includes(normalized) || (Boolean(titleId) && normalized === String(titleId).trim().toLowerCase());
}

module.exports = { PLACEHOLDER_TITLE_NAMES, cleanTitleName, isPlaceholderTitleName };
