'use strict';

(function exposeNavigationContract(root, factory) {
  const contract = factory();
  if (typeof module === 'object' && module.exports) module.exports = contract;
  else root.ChimeraNavigationContract = contract;
})(typeof globalThis !== 'undefined' ? globalThis : this, function buildNavigationContract() {
  // One menu item per task. A route with `view` is not in the menu: it is a tab on the page of the
  // route it names, so related screens stay together. `short` is the tab name.
  const groups = [
    {
      id: 'home', label: 'Home', icon: 'home', defaultRoute: 'home',
      routes: [
        { id: 'home', label: 'Overview', description: 'Your games, your PS5 and what to do next.', page: 'dashboard', keywords: ['dashboard', 'start'] },
      ],
    },
    {
      id: 'library', label: 'Games', icon: 'library', defaultRoute: 'library/games',
      routes: [
        { id: 'library/games', label: 'My games', description: 'All your games with covers and details.', page: 'games', keywords: ['titles', 'roms', 'covers', 'library', 'scan'] },
        { id: 'library/updates', label: 'Updates', short: 'Games', description: 'Updates for your games and your homebrew.', page: 'ecosystem', tab: 'game-updates', keywords: ['patches', 'upgrade'] },
        { id: 'library/homebrew-updates', view: 'library/updates', label: 'Homebrew updates', short: 'Homebrew', description: 'Keep payloads and tools up to date, with a check first.', page: 'ecosystem', tab: 'updates', keywords: ['upgrade', 'watchdog', 'payloads'] },
        { id: 'library/cheats', label: 'Cheats', description: 'Find and manage cheats and patches for your games.', page: 'ecosystem', tab: 'cheats', keywords: ['goldhen', 'patches'] },
        { id: 'library/media', label: 'Screenshots & video', description: 'Screenshots and video clips from your PS5.', page: 'media', keywords: ['screenshots', 'video', 'media'] },
      ],
    },
    {
      id: 'trophies', label: 'Trophies', icon: 'trophy', defaultRoute: 'trophies/library',
      routes: [
        { id: 'trophies/library', label: 'My trophies', short: 'Trophies', description: 'Your games and the trophies you earned.', page: 'trophies', section: 'library', keywords: ['trophy', 'earned', 'locked'] },
        { id: 'trophies/history', label: 'Import', description: 'Import your PSN trophies to compare. Read-only.', page: 'trophies', section: 'history', keywords: ['trophy', 'psn', 'import', 'snapshot', 'history', 'evidence'] },
      ],
    },
    {
      id: 'console', label: 'PS5', icon: 'console', defaultRoute: 'console/status',
      routes: [
        { id: 'console/status', label: 'Status & power', short: 'Status', description: 'Connection, status and power of your PS5.', page: 'ecosystem', tab: 'overview', keywords: ['health', 'overview', 'console', 'shutdown', 'reboot'] },
        { id: 'console/storage', label: 'Drives & storage', short: 'Drives', description: 'Internal, M.2 and external USB drives, disk usage and installed games.', page: 'ecosystem', tab: 'drives', keywords: ['drives', 'storage', 'usb', 'external', 'm2', 'move', 'disk'] },
        { id: 'console/power', view: 'console/status', label: 'Power & disc', short: 'Power', description: 'Turn off, restart, rest mode or eject. Asks first.', page: 'jailbreak', focus: 'power', keywords: ['shutdown', 'reboot', 'eject', 'system actions'], risk: 'confirm' },
        { id: 'console/live', view: 'console/status', label: 'Live details', short: 'Live', description: 'Live details from your PS5, like temperature.', page: 'ecosystem', tab: 'live', keywords: ['runtime', 'temperature'], expert: true },
        { id: 'console/remote-play', label: 'Remote Play', description: 'Find and wake your PS5, then play it on this computer.', page: 'ecosystem', tab: 'remote-play', keywords: ['chiaki', 'stream', 'controller', 'wake'] },
        { id: 'console/notifications', label: 'Send a message', description: 'Show a message on your PS5 screen.', page: 'psnotify', keywords: ['notify', 'toast', 'notifications'] },
        { id: 'console/avatar', label: 'Avatar', description: 'Change and upload profile pictures.', page: 'xavatar', keywords: ['profile', 'image', 'xavatar'] },
      ],
    },
    {
      id: 'payloads', label: 'Homebrew', icon: 'payload', defaultRoute: 'payloads/homebrew',
      routes: [
        { id: 'payloads/homebrew', label: 'Apps', description: 'Homebrew apps for your PS5.', page: 'ecosystem', tab: 'homebrew', keywords: ['apps', 'homebrew', 'pacbrew'] },
        { id: 'payloads/roms', view: 'payloads/homebrew', label: 'ROMs', description: 'Browse your ROM library and copy games to the PS5.', page: 'ecosystem', tab: 'roms', keywords: ['roms', 'emulators'] },
        { id: 'payloads/installed', label: 'Payloads', short: 'Send', description: 'Send payloads to your PS5 and manage your collection.', page: 'jailbreak', focus: 'payloads', keywords: ['sender', 'elf', 'bin', 'payload manager'] },
        { id: 'payloads/elf-arsenal', view: 'payloads/installed', label: 'ELF Arsenal', description: 'Manage ELF files and send them to your PS5.', page: 'elf-arsenal', keywords: ['payload', 'sender'], expert: true },
        { id: 'payloads/boot', label: 'Startup', description: 'What starts with your PS5, plus boot USBs and discs.', page: 'jailbreak', focus: 'boot', keywords: ['y2jb', 'bdjb', 'autoload', 'boot'] },
        { id: 'payloads/setup', label: 'Setup', short: 'Jailbreak', description: 'Your PS5 firmware and which jailbreak works with it.', page: 'operations', panel: 'compatibility', keywords: ['firmware', 'etahen', 'kstuff', 'compatibility', 'jailbreak'] },
        { id: 'payloads/etahen', view: 'payloads/setup', label: 'etaHEN', description: 'Settings for etaHEN, the PS5 homebrew enabler.', page: 'ecosystem', tab: 'etahen', keywords: ['hen'] },
        { id: 'payloads/plugins', view: 'payloads/setup', label: 'Plugins', description: 'Plugins and where they come from.', page: 'ecosystem', tab: 'plugins', keywords: ['extensions'] },
        { id: 'payloads/garlic', label: 'GarlicSaves', description: 'Install and manage the optional GarlicSaves helper.', page: 'garlic', keywords: ['garlic', 'community', 'worker', 'saves'] },
      ],
    },
    {
      id: 'protection', label: 'Backups', icon: 'shield', defaultRoute: 'protection/saves',
      routes: [
        { id: 'protection/saves', label: 'Saves', description: 'Back up and restore your save files.', page: 'ecosystem', tab: 'saves', keywords: ['saves', 'restore', 'save vault'] },
        { id: 'protection/save-browser', view: 'protection/saves', label: 'Save browser', description: 'Browse the saves on your PS5 through the Local Save Manager.', page: 'savemgr', keywords: ['local save manager'], expert: true },
        { id: 'protection/recovery', label: 'Restore points', short: 'Restore points', description: 'Make a restore point and roll back if needed.', page: 'operations', panel: 'recovery', keywords: ['snapshot', 'restore', 'recovery vault'], risk: 'confirm' },
        { id: 'protection/replication', view: 'protection/recovery', label: 'Second backup copy', short: 'Second copy', description: 'Copy backups to a second place and check them.', page: 'operations', panel: 'reliability', focus: 'replication', keywords: ['3-2-1', 'copy', 'replication'] },
        { id: 'protection/integrity', label: 'Check backup files', description: 'Look for broken or leftover files. Changes nothing.', page: 'operations', panel: 'storage', keywords: ['storage', 'audit', 'integrity'] },
      ],
    },
    {
      id: 'settings', label: 'Settings', icon: 'settings', defaultRoute: 'settings/general',
      routes: [
        { id: 'settings/general', label: 'General', description: 'Language, folders and your PS5 connection.', page: 'settings', keywords: ['configuration', 'ftp', 'ip', 'address', 'password', 'port', 'language', 'connect'] },
        { id: 'settings/automation', label: 'Automation', description: 'Maintenance tasks that run on a schedule.', page: 'operations', panel: 'automation', keywords: ['scheduler', 'tasks'] },
        { id: 'settings/sources', label: 'Download sources', short: 'Sources', description: 'Where downloads come from and which you trust.', page: 'ecosystem', tab: 'sources', keywords: ['https', 'checksum', 'trust'] },
        { id: 'settings/catalog', view: 'settings/sources', label: 'Component catalog', short: 'Components', description: 'PS5 projects Chimera follows, with their releases.', page: 'ecosystem', tab: 'components', keywords: ['projects', 'releases'], expert: true },
        { id: 'settings/security', label: 'Security', description: 'Signed-in devices and your password.', page: 'operations', panel: 'reliability', focus: 'security', keywords: ['sessions', 'password', 'ps5 app', 'pair', 'companion'] },
      ],
    },
    {
      id: 'tools', label: 'Advanced', icon: 'tools', defaultRoute: 'tools/packages',
      routes: [
        { id: 'tools/packages', label: 'Packages & backports', short: 'Packages', description: 'Package files, versions and recipes.', page: 'packages', keywords: ['pkg', 'sets', 'components', 'recipes'], expert: true },
        { id: 'tools/copies', view: 'tools/packages', label: 'Stored copies', short: 'Copies', description: 'Every stored game copy with its drive, path, hash and last check.', page: 'backups', keywords: ['backup', 'back up', 'copy', 'hash', 'drive'], expert: true },
        { id: 'tools/backports', view: 'tools/packages', label: 'Backports', description: 'Build and check backported game images for your firmware.', page: 'backporks', keywords: ['image', 'firmware', 'backpork'], expert: true },
        { id: 'tools/files', label: 'PS5 files', description: 'Browse the files on your PS5.', page: 'ecosystem', tab: 'files', keywords: ['ftp', 'browser'], expert: true },
        { id: 'tools/mounts', label: 'Mounts', description: 'ShadowMount folders, with a restore point first.', page: 'operations', panel: 'shadowmount', keywords: ['shadowmount', 'folders'], expert: true },
        { id: 'tools/logs', label: 'Logs', short: 'Activity', description: 'Every change Chimera made, and whether it worked.', page: 'operations', panel: 'audit', keywords: ['log', 'history', 'security', 'audit'], expert: true },
        { id: 'tools/timeline', view: 'tools/logs', label: 'Timeline', description: 'Recent activity of Chimera and your PS5.', page: 'ecosystem', tab: 'timeline', keywords: ['events', 'log'], expert: true },
        { id: 'tools/itemzflow', view: 'tools/logs', label: 'Itemzflow', description: 'Itemzflow status and link.', page: 'ecosystem', tab: 'itemzflow', keywords: ['itemz'], expert: true },
        { id: 'tools/database', label: 'Database', description: 'The Chimera database and file hashes.', page: 'database', keywords: ['sqlite', 'hash'], expert: true },
        { id: 'tools/diagnostics', label: 'Diagnostics', description: 'Checks and a support file without personal data.', page: 'operations', panel: 'diagnostics', keywords: ['support', 'logs'], expert: true },
        { id: 'tools/package-services', view: 'tools/diagnostics', label: 'Package services', description: 'DPI, Void and raw package service checks.', page: 'operations', panel: 'packages', keywords: ['dpi', 'voidpkg', 'handoff'], expert: true },
        { id: 'tools/monitoring', view: 'tools/diagnostics', label: 'Monitoring', description: 'Health metrics and the Prometheus token.', page: 'operations', panel: 'reliability', focus: 'monitoring', keywords: ['metrics', 'prometheus'], expert: true },
        { id: 'tools/pfs', label: 'Extraction', description: 'Extract files from PFS images.', page: 'pfs-ripper', keywords: ['extract', 'pfs'], expert: true },
        // Opened from the Transfers button in the top bar, on every screen; no menu item.
        { id: 'tools/transfers', view: 'none', label: 'Transfers', description: 'Uploads and downloads, running and finished.', page: 'transfers', keywords: ['upload', 'download', 'ftp'] },
      ],
    },
  ];

  const legacyAliases = {
    dashboard: 'home', games: 'library/games', media: 'library/media', cheats: 'library/cheats',
    backporks: 'tools/backports', backups: 'library/games', trophies: 'trophies/library', 'protection/trophies': 'trophies/library', garlic: 'payloads/garlic',
    'trophies/unlock': 'trophies/library', 'trophies/progression': 'trophies/library',
    savemgr: 'protection/save-browser', jailbreak: 'payloads/installed', psnotify: 'console/notifications',
    xavatar: 'console/avatar',
    ps5: 'console/status', homebrew: 'payloads/homebrew',
    // Capture video was removed (CH-1931); old links land on the PS5 status page.
    'system-view': 'console/status', 'console/system-view': 'console/status',
    transfers: 'tools/transfers', database: 'tools/database', 'elf-arsenal': 'payloads/elf-arsenal',
    'pfs-ripper': 'tools/pfs', ecosystem: 'console/status', operations: 'settings/automation', settings: 'settings/general',
    // Route names before the CH-1903 regrouping. Game backups merged into My games (owner decision 2026-11-06).
    'protection/backups': 'library/games',
    'payloads/updates': 'library/homebrew-updates', 'console/profile': 'payloads/setup', 'console/etahen': 'payloads/etahen',
    'protection/save-service': 'payloads/garlic', 'library/packages': 'tools/packages', 'protection/images': 'tools/backports',
    'library/mounts': 'tools/mounts', 'console/files': 'tools/files', 'protection/audit': 'tools/logs',
    'settings/monitoring': 'tools/monitoring', 'payloads/catalog': 'settings/catalog',
  };

  const routes = groups.flatMap(group => group.routes.map(route => Object.freeze({ ...route, group: group.id })));
  const desktopBridge = {
    'library/updates': ['gameUpdatesCatalog', 'gameUpdatesJobs'],
    'library/homebrew-updates': ['ecosystemInventory', 'ecosystemUpdatePlan', 'ecosystemSupplyPolicy', 'chimeraBeaconArtifact'],
    'library/cheats': ['ecosystemCheats'],
    'console/live': ['ecosystemLiveSession'],
    'console/storage': ['nativeCmd'],
    'console/remote-play': ['remotePlayDiscover', 'remotePlayStatus', 'remotePlayCompanion'],
    'payloads/roms': ['nativeCmd'],
    'payloads/etahen': ['ecosystemEtaHenGet', 'ecosystemEtaHenHistory'],
    'payloads/plugins': ['ecosystemPlugins', 'ecosystemComponents'],
    'protection/saves': ['ecosystemSaveVault', 'ecosystemSaveRestoreCapabilities'],
    'settings/sources': ['ecosystemSources', 'ezRemoteStatus'],
    'tools/files': ['ecosystemSources'],
    'tools/timeline': ['ecosystemTimeline'],
    'tools/itemzflow': ['ecosystemItemzflowStatus'],
  };
  function requiresServer(route, bridge) {
    return bridge?.isWebMode !== true && Object.hasOwn(desktopBridge, route.id)
      && desktopBridge[route.id].some(name => typeof bridge?.[name] !== 'function');
  }
  return Object.freeze({
    version: 2,
    defaultRoute: 'home',
    groups: Object.freeze(groups.map(group => Object.freeze({ ...group, routes: Object.freeze(group.routes) }))),
    routes: Object.freeze(routes),
    requiresServer,
    legacyAliases: Object.freeze(legacyAliases),
  });
});
