'use strict';

(function bootstrapChimera() {
  const loaded = new Map();
  const preloaded = new Map();
  const featureModules = Object.freeze({
    games: ['modules/games.js', 'modules/game-source-scan.js', 'modules/ftpbrowser.js', 'modules/backpork-gen.js', 'modules/hash.js', 'modules/manage.js', 'modules/compatibility-guidance.js', 'modules/title-workspace.js', '../src/renderer/generated/recipe-editor.js', 'modules/install-destination.js', '../src/renderer/generated/ps5-console-capture.js', 'modules/cheats.js', 'modules/modal.js'],
    packages: ['modules/packages.js'],
    'ps5-package-controls': ['../src/renderer/generated/ps5-package-controls.js'],
    'ps5-install-progress': ['modules/ps5-install-progress.js'],
    'console-prerequisite': ['modules/console-prerequisite.js'],
    'game-metadata-editor': ['../src/renderer/generated/game-metadata-editor.js'],
    'package-organization': ['../src/renderer/package-organization.js'],
    backporks: ['modules/backporks.js', 'modules/backpork-gen.js', 'modules/ftpbrowser.js'],
    backups: ['modules/protection-model.js', 'modules/backups.js', 'modules/ftpbrowser.js'],
    trophies: ['../src/renderer/generated/trophy-library.js', '../src/renderer/generated/trophy-advanced.js', '../src/renderer/trophy-qualification.js', '../src/renderer/generated/trophies-page.js'],
    database: ['modules/database.js'],
    settings: ['modules/console-prerequisite.js', 'modules/payload.js', 'modules/settings.js'],
    'ftp-browser': ['modules/ftpbrowser.js'],
    jailbreak: ['modules/console-prerequisite.js', 'modules/payload.js', 'modules/y2jb-generator.js', 'modules/bdjb-generator.js', 'modules/system-state.js', 'modules/autoloader.js'],
    psnotify: ['modules/console-prerequisite.js', 'modules/psnotify.js'],
    xavatar: [{ src: '../src/xavatarElectronModule/renderer/xavatarRenderer.js', type: 'module' }, 'modules/console-prerequisite.js', 'modules/xavatar.js'],
    transfers: ['modules/transfers.js'],
    media: ['modules/media.js'],
    cheats: ['modules/console-prerequisite.js', 'modules/cheats.js'],
    garlic: ['modules/console-prerequisite.js', 'modules/cheats.js'],
    'elf-arsenal': ['modules/console-prerequisite.js', 'modules/elf-arsenal.js'],
    'pfs-ripper': ['modules/pfs-ripper.js'],
    savemgr: ['modules/console-prerequisite.js', 'modules/savemgr.js'],
    ecosystem: ['modules/console-prerequisite.js', 'modules/etahen-link-ux.js', 'modules/ecosystem.js', '../src/renderer/generated/native-homebrew.js', '../src/renderer/prospero-store.js', 'modules/homebrew-controls.js', '../src/renderer/generated/patchdl-updates.js'],
    operations: ['modules/operations.js'],
    'ps5-app': ['modules/ps5-app-indicator.js', 'modules/disabled-reasons.js', '../src/renderer/generated/claude-control-indicator.js'],
    'claude-control': ['../src/renderer/generated/claude-control.js'],
    roms: ['../src/renderer/generated/rom-library.js'],
    drives: ['../src/renderer/generated/ps5-drives.js'],
  });
  const coreModules = [
    'pork-web-shim.js',
    'pork-evidence-bridge.js',
    'modules/i18n.js',
    'modules/state.js',
    'modules/library-model.js',
    'modules/helpers.js',
    'modules/connection.js',
    'modules/navigation-routes.js',
    'modules/navigation.js',
    'modules/premium-illustrations.js?v=sol-ultra-1',
    'modules/library-events.js',
    'modules/init.js',
    'modules/pwa.js',
  ];

  // See app-server: ?b= caching.
  const build = document.querySelector?.('meta[name=chimera-asset-version]')?.content || '';
  const versioned = src => /^[A-Za-z0-9.-]+$/.test(build) ? `${src}${src.includes('?') ? '&' : '?'}b=${build}` : src;

  function descriptor(value) {
    return typeof value === 'string' ? { src: value, type: 'text/javascript' } : value;
  }

  function load(value) {
    const item = descriptor(value);
    if (loaded.has(item.src)) return loaded.get(item.src);
    const promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = versioned(item.src);
      script.type = item.type || 'text/javascript';
      script.dataset.chimeraModule = item.src;
      script.addEventListener('load', () => resolve(item.src), { once: true });
      script.addEventListener('error', () => {
        loaded.delete(item.src);
        preloaded.get(item.src)?.remove();
        preloaded.delete(item.src);
        reject(new Error(`Could not load ${item.src}.`));
      }, { once: true });
      document.head.appendChild(script);
    });
    loaded.set(item.src, promise);
    return promise;
  }

  async function loadSequence(items) {
    for (const value of items) {
      const item = descriptor(value);
      if (loaded.has(item.src) || preloaded.has(item.src)) continue;
      const link = document.createElement('link');
      link.rel = item.type === 'module' ? 'modulepreload' : 'preload';
      if (item.type !== 'module') link.as = 'script';
      link.href = versioned(item.src);
      link.addEventListener('error', () => { link.remove(); preloaded.delete(item.src); }, { once: true });
      preloaded.set(item.src, link);
      document.head.appendChild(link);
    }
    for (const item of items) await load(item);
  }

  window.ChimeraModuleLoader = Object.freeze({
    ensureForPage: page => loadSequence(featureModules[page] || []),
  });
  window.addEventListener?.('load', () => setTimeout(() => loadSequence(featureModules['ps5-app']).catch(() => {}), 1500), { once: true });

  loadSequence(coreModules).catch(error => {
    console.error('[bootstrap]', error);
    const status = document.getElementById('sb-msg');
    if (status) {
      status.textContent = `Chimera could not start: ${error.message}`;
      status.style.color = 'var(--red)';
    }
    document.body.dataset.bootstrapFailed = 'true';
  });
})();
