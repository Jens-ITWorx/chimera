'use strict';

(function exposeLibraryModel(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.chimeraLibraryModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function createLibraryModel() {
  function items(response) {
    if (Array.isArray(response)) return response;
    return Array.isArray(response?.items) ? response.items : [];
  }
  function isInstalled(title) { return Number(title?.availability?.confirmedInstallCount || 0) > 0; }
  function hasLocalCopy(title) { return Number(title?.protection?.localCopyCount || title?.availability?.localCopyCount || 0) > 0; }
  function needsProtection(title) { return isInstalled(title) && !hasLocalCopy(title); }

  function journey(title, { total, hasPackage = false, canCreate = false, missingDrive = false, operation, connected } = {}) {
    if (!title) return { phase: Number(total) > 0 ? 'library' : 'empty', next: 'library' };
    const installs = Array.isArray(title.consoleInstalls) ? title.consoleInstalls : [];
    if (isInstalled(title)) {
      const dates = installs.filter(item => item.installState === 'observed').map(item => Number(item.versionObservedAt || item.lastObservedAt || 0));
      return { phase: 'installed', next: 'details', observedAt: Math.max(0, ...dates) || null };
    }
    const progress = {
      __proto__: null,
      queued: 'queued', copied: 'copied', staged: 'staged', staging: 'staged', installing: 'staged', awaiting_post_scan: 'staged',
    };
    const phase = progress[operation?.status] || installs.map(item => progress[item.installState]).find(Boolean);
    if (phase) return { phase, next: 'details' };
    if (hasPackage) return { phase: 'package', next: 'install', blocker: connected === false ? 'consoleOffline' : null };
    if (missingDrive && !canCreate) return { phase: 'drive', next: 'details' };
    if (hasLocalCopy(title) || canCreate) return { phase: 'local', next: canCreate ? 'build' : 'details' };
    return { phase: 'source', next: 'details' };
  }
  return Object.freeze({ items, isInstalled, hasLocalCopy, needsProtection, journey });
});
