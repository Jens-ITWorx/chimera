'use strict';

let _ecosystemBuilt = false;
let _ecosystemLoaded = false;
let _ecosystemActiveTab = 'overview';
let _ecosystemEtaHash = null;
let _ecosystemEtaProposed = null;
let _ecosystemCheatTimer = null;
let _ecosystemCheatOffset = 0;
let _ecosystemCheatRequest = 0;
const ECOSYSTEM_CHEAT_PAGE_SIZE = 50;
let _timelineFilterTimer = null;
let _timelineRefreshTimer = null;
let _timelineLoadPromise = null;
let _timelineReloadPending = false;
let _timelineGeneration = 0;
let _timelineActionsPending = 0;
let _ecosystemSaveCapabilities = null;
let _gameUpdatePlan = null;
let _gameUpdateRefreshTimer = null;
let _websrvFsPath = '/';
let _websrvSmbPath = '';
let _pacbrewPacket = null;
let _itemzflowPacket = null;
let _remotePlayPacket = null;
let _remotePlayPollTimer = null;
let _remotePlayFailures = 0;
let _remotePlayRead = 0;
let _remotePlayPending = false;
let _ecosystemComponentsPacket = null;

function ecosystemDate(value) {
  if (!value) return window.t('common.notYet');
  try { return chimeraDateTime(value); } catch (_) { return 'Unknown'; }
}

function ecosystemBytes(value) {
  const bytes = Number(value || 0);
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let amount = bytes; let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit += 1; }
  return `${amount >= 10 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unit]}`;
}

function ecosystemOptional(name, ...args) {
  return typeof window.pork?.[name] === 'function' ? window.pork[name](...args) : Promise.resolve(null);
}

function ecosystemStatus(status, label = null) {
  const normalized = ['compatible', 'online', 'ok'].includes(status) ? 'compatible'
    : ['incompatible', 'offline', 'error'].includes(status) ? 'warning'
      : status || 'unknown';
  const text = label || ({ compatible: 'Compatible', warning: 'Warning', unknown: 'Unknown' }[normalized] || status || 'Unknown');
  return `<span class="operations-status operations-status-${escHtml(normalized)}">${escHtml(text)}</span>`;
}

function buildEcosystemPage() {
  if (_ecosystemBuilt) return;
  const page = $('page-ecosystem');
  page.innerHTML = `
<div class="page-header ecosystem-header">
<div><h1>Console status</h1><p class="page-subtitle">${et('overview.scope')}</p></div>
<div class="ecosystem-header-actions"><span id="ecosystem-health" class="operations-health" data-i18n="ecosystem.status.loading">Loading status…</span><button id="ecosystem-health-run" class="btn btn-accent" data-i18n="ecosystem.health.deepScan">Deep health scan</button><button id="ecosystem-refresh" class="btn btn-sm" data-i18n="common.refresh">Refresh</button></div>
</div>
<div class="ecosystem-tabs" role="tablist" aria-label="Console and platform sections">
${[
        ['overview', 'Command Center'], ['components', 'Components'], ['updates', 'Payload updates'], ['game-updates', 'Game updates'], ['etahen', 'Console profile'],
        ['live', 'Live Session'], ['remote-play', 'Remote Play'], ['files', 'Files'], ['homebrew', 'Homebrew'], ['sources', 'Sources'], ['plugins', 'Plugins'],
        ['cheats', 'Cheats & patches'], ['saves', 'Save Vault'], ['itemzflow', 'Itemzflow'], ['platform-lab', window.t('platformLab.tab')], ['timeline', 'Timeline'],
      ].map(([id, label], index) => `<button class="ecosystem-tab ${index ? '' : 'active'}" data-ecosystem-tab="${id}" role="tab" aria-selected="${index ? 'false' : 'true'}" tabindex="${index ? '-1' : '0'}">${label}</button>`).join('')}
</div>
<section class="ecosystem-panel active" data-ecosystem-panel="overview"><div id="ecosystem-overview"><p class="hint">Loading overview…</p></div><div id="etahen-link-root"></div></section>
<section class="ecosystem-panel" data-ecosystem-panel="components" hidden>
${_cardWide}Reviewed component sources</h3><p class="hint">${et('components.grouped')}</p></div><button id="ecosystem-components-refresh" class="btn btn-accent">Check upstreams</button></div>
<div class="ecosystem-filter-row ecosystem-component-filters"><input id="ecosystem-components-search" class="search-input" type="search" aria-label="Search components" data-i18n-aria-label="ecosystem.componentSearch" data-i18n-placeholder="ecosystem.componentSearch"><select id="ecosystem-components-platform" data-i18n-aria-label="ecosystem.componentPlatform" aria-label="Platform"><option value="all">All platforms</option><option value="ps5">PS5</option><option value="ps4-ps5">PS4 + PS5</option><option value="desktop-mobile">Desktop / mobile</option></select><select id="ecosystem-components-risk" data-i18n-aria-label="ecosystem.componentRisk" aria-label="Risk level"><option value="all">All risk levels</option><option value="normal">Normal</option><option value="advanced">Advanced</option><option value="expert">Expert</option></select></div>
<div id="ecosystem-components"><p class="hint">Loading components…</p></div>
</div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="updates" hidden>
${_cardWide}${et('u.runTitle')}</h3><p class="hint">${et('u.runText')}</p></div><div class="ecosystem-inline-actions"><button id="ecosystem-manager-refresh" class="btn btn-sm">${et('u.sources')}</button><button id="ecosystem-watchdog-refresh" class="btn btn-accent">${et('u.check')}</button></div></div><div id="ecosystem-watchdog"><p class="hint">${et('u.loading')}</p></div><div id="ecosystem-runtime-updates"></div></div>
${_cardWide}${et('u.planTitle')}</h3><p class="hint">${et('u.planText')}</p></div><button id="ecosystem-updates-refresh" class="btn btn-accent">${et('u.find')}</button></div>
<div class="ecosystem-repository-bridge chimera-expert-only"><div><strong>${et('u.pmTitle')}</strong><span>${et('u.pmText')}</span></div><input id="ecosystem-repository-url" readonly aria-label="Payload Manager repository URL"><button id="ecosystem-repository-copy" class="btn btn-sm">${et('u.copy')}</button><button id="ecosystem-payload-manager-open" class="btn btn-sm">${et('u.pmOpen')}</button></div>
<div id="ecosystem-update-summary"></div><div id="ecosystem-update-plan"><p class="hint">${et('u.loading')}</p></div>
</div>
<div class="chimera-expert-only">${_cardWide}${et('u.safeTitle')}</h3><p class="hint">${et('u.safeText')}</p></div><button id="ecosystem-supply-audit" class="btn btn-accent">${et('u.safeRun')}</button></div>
<form id="ecosystem-supply-policy" class="ecosystem-filter-row"><label class="ecosystem-check"><input id="ecosystem-supply-official" type="checkbox"> ${et('u.official')}</label><label class="ecosystem-check"><input id="ecosystem-supply-https" type="checkbox"> ${et('u.https')}</label><label class="ecosystem-check"><input id="ecosystem-supply-hash" type="checkbox"> ${et('u.sum')}</label><button class="btn btn-sm" type="submit">${et('u.save')}</button></form>
<div id="ecosystem-supply-report" class="ecosystem-plan-safety"><strong>${et('u.notChecked')}</strong><span>${et('u.never')}</span></div>
</div></div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="game-updates" hidden>
<div id="patchdl-root"></div>
<div class="ecosystem-two-column">
${_cardPlain}<div><h3 data-i18n="ecosystem.gameUpdates.title">Official Game Update Center</h3><p class="hint" data-i18n="ecosystem.gameUpdates.description">${et('gameUpdates.description')}</p></div></div>
<div id="game-updates-summary"><p class="hint" data-i18n="ecosystem.gameUpdates.loading">Loading update catalog…</p></div>
<form id="game-updates-manifest-form" class="ecosystem-source-form game-updates-primary-form">
<label><span data-i18n="ecosystem.gameUpdates.game">Game</span><select id="game-updates-game" required><option value="" data-i18n="ecosystem.gameUpdates.selectGame">Select a library game</option></select></label>
<button class="btn btn-accent" id="game-updates-auto-inspect" type="submit" data-i18n="ecosystem.gameUpdates.findOfficial">Find official update</button>
<button class="btn btn-sm" id="game-updates-scan-all" type="button" data-i18n="ecosystem.gameUpdates.checkLibrary">Check entire library</button>
<details class="ecosystem-raw-config chimera-expert-only">
<summary data-i18n="ecosystem.gameUpdates.advanced">Advanced · manual Sony manifest fallback</summary>
<label><span data-i18n="ecosystem.gameUpdates.manifest">Sony JSON manifest</span><input id="game-updates-manifest-url" type="url" placeholder="https://…playstation.net/…/update.json"></label>
<button class="btn btn-sm" id="game-updates-manual-inspect" type="button" data-i18n="ecosystem.gameUpdates.inspect">Inspect pasted manifest</button>
</details>
</form>
<div id="game-updates-plan" class="ecosystem-plan-safety"><strong data-i18n="ecosystem.gameUpdates.notInspected">No manifest inspected yet.</strong><span data-i18n="ecosystem.gameUpdates.inspectDetail">${window.t('ecosystem.gameUpdates.inspectDetail')}</span></div>
</div>
<div class="card"><div class="card-header ecosystem-card-header"><div><h3 data-i18n="ecosystem.gameUpdates.jobsTitle">Download and staging jobs</h3><p class="hint" data-i18n="ecosystem.gameUpdates.jobsDetail"></p></div><button id="game-updates-refresh" class="btn btn-sm" data-i18n="common.refresh">Refresh</button></div><div id="game-updates-jobs"><p class="hint" data-i18n="ecosystem.gameUpdates.jobsLoading">Loading jobs…</p></div></div>
</div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="etahen" hidden>
<div class="ecosystem-workflow-strip" aria-label="etaHEN configuration workflow">
<span class="active"><b>1</b><strong>Choose</strong><small>Preset or known setting</small></span>
<span><b>2</b><strong>Review</strong><small>Exact diff and risks</small></span>
<span><b>3</b><strong>Apply</strong><small>Backup, write and verify</small></span>
</div>
<div class="ecosystem-two-column">
${_cardWide}${escHtml(et('etahen.profileTitle'))}</h3><p class="hint">${et('etahen.scope')}</p></div><button id="ecosystem-etahen-reload" class="btn btn-sm">${escHtml(et('etahen.reload'))}</button></div>
<div class="form-row ecosystem-preset-row"><label>Preset<select id="ecosystem-etahen-preset"><option value="">No preset</option></select></label><button id="ecosystem-etahen-preview" class="btn">Preview</button><button id="ecosystem-etahen-apply" class="btn btn-accent" disabled>Apply safely</button></div>
<div id="ecosystem-etahen-fields" class="ecosystem-config-grid"><p class="hint">Connect through FTP first.</p></div>
<details class="ecosystem-raw-config chimera-expert-only"><summary id="ecosystem-etahen-raw-label">View raw config.ini</summary><textarea aria-labelledby="ecosystem-etahen-raw-label" id="ecosystem-etahen-raw" class="operations-code-editor" rows="16" spellcheck="false"></textarea></details>
</div>
${_cardPlain}<h3>${escHtml(et('etahen.changesTitle'))}</h3></div><div id="ecosystem-etahen-diff"><p class="hint">${escHtml(et('etahen.noPreview'))}</p></div><div id="ecosystem-etahen-history" class="ecosystem-history"></div></div>
</div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="live" hidden>
<div class="card ecosystem-live-card"><div class="card-header ecosystem-card-header"><div><span class="ecosystem-section-kicker">Console telemetry</span><h3>Live Session · strictly read-only</h3><p class="hint">${et('live.readOnly')}</p></div><button id="ecosystem-live-refresh" class="btn btn-accent">Read live status</button></div><div id="ecosystem-live-session"><div class="ecosystem-live-prerequisite"><span>1</span><div><strong>ps5debug-NG 1.3.0</strong><small>Required on PS5 port 744</small></div><span>2</span><div><strong>Read-only handshake</strong><small>Runs only when requested</small></div><span>3</span><div><strong>Session context</strong><small>Firmware and foreground title</small></div></div></div></div>
</section>
<section class="ecosystem-panel remote-play-page" data-ecosystem-panel="remote-play" hidden>
<div class="card remote-play-hero">
<div class="card-header ecosystem-card-header"><div><h3>Remote Play</h3><p class="hint" data-i18n="remotePlay.description">Play on your paired device with chiaki-ng.</p></div><div class="ecosystem-inline-actions"><button id="remote-play-discover" class="btn btn-sm" data-i18n="remotePlay.checkPs5">Check PS5</button><button id="remote-play-refresh" class="btn btn-sm" data-i18n="common.refresh">Refresh</button></div></div>
<div id="remote-play-readiness" class="remote-play-readiness"><p class="hint" data-i18n="remotePlay.readinessLoading">Loading readiness…</p></div>
<div id="remote-play-account-capabilities" class="ecosystem-plan-safety chimera-expert-only"><strong>${et('community.account.loading')}</strong></div>
<div class="remote-play-primary-actions"><button id="remote-play-start" class="btn btn-accent" type="button" disabled data-i18n="remotePlay.start">Start Remote Play</button><button id="remote-play-wake" class="btn" type="button" disabled data-i18n="remotePlay.wake">Wake PS5</button><span id="remote-play-start-hint" class="hint" role="status" data-i18n="remotePlay.preflightHint"></span></div>
</div>
<details id="remote-play-setup" class="ecosystem-raw-config remote-play-setup"><summary>${_rpT('setup.summary')}</summary>
<div class="ecosystem-two-column remote-play-columns">
<div class="card">
<div class="card-header"><div>${remotePlayStep(1, 'worker')}</div></div>
<form id="remote-play-worker-package-form" class="ecosystem-filter-row"><label><span data-i18n="remotePlay.worker.deviceName">Device name</span><input id="remote-play-worker-label" maxlength="80" value="Windows gaming-pc"></label><button class="btn btn-accent" type="submit" data-i18n="remotePlay.worker.download">Download worker package</button></form>
<div class="ecosystem-plan-safety"><strong data-i18n="remotePlay.install.title">Install in three steps</strong><span data-i18n="remotePlay.install.steps"></span><span data-i18n="remotePlay.install.token"></span></div>
<div id="remote-play-workers" class="remote-play-workers"><p class="hint" data-i18n="remotePlay.worker.loading">Loading workers…</p></div>
</div>
<div class="card">
<div class="card-header ecosystem-card-header"><div>${remotePlayStep(2, 'client')}</div><button id="remote-play-upstream" class="btn btn-sm" data-i18n="remotePlay.client.guide">Guide</button></div>
<div class="ecosystem-inline-actions"><button id="remote-play-diagnose" class="btn btn-sm" data-i18n="remotePlay.client.diagnose">Diagnose</button><button id="remote-play-open-client" class="btn btn-sm" data-i18n="remotePlay.client.open">Open / register client</button><button id="remote-play-install-client" class="btn btn-sm" data-i18n="remotePlay.client.install">Install chiaki-ng</button><button id="remote-play-update-client" class="btn btn-sm" data-i18n="remotePlay.client.update">Update chiaki-ng</button><button id="remote-play-stop" class="btn btn-danger btn-sm" data-i18n="remotePlay.client.stop">Stop session</button></div>
<div id="remote-play-companion"><p class="hint" data-i18n="remotePlay.client.loading">Loading client status…</p></div>
</div>
</div>
<div class="ecosystem-two-column remote-play-columns">
<div class="card">
<div class="card-header"><div>${remotePlayStep(3, 'profile')}</div></div>
<form id="remote-play-profile" class="ecosystem-source-form remote-play-profile-form">
<label><span data-i18n="remotePlay.profile.name">Profile name</span><input id="remote-play-nickname" maxlength="80" value="My PS5"></label>
<label><span data-i18n="remotePlay.profile.consoleName">chiaki-ng console name</span><input id="remote-play-client-nickname" maxlength="80" placeholder="for example PS5-313" data-i18n-placeholder="remotePlay.profile.consolePlaceholder"></label>
<label><span data-i18n="remotePlay.profile.worker">Local worker</span><select id="remote-play-worker"><option value="" data-i18n="remotePlay.worker.none">No worker yet</option></select></label>
<label><span data-i18n="remotePlay.profile.display">Display</span><select id="remote-play-display-mode"><option value="fullscreen" data-i18n="remotePlay.display.fullscreen">Fullscreen</option><option value="windowed" data-i18n="remotePlay.display.windowed">Windowed</option><option value="zoom">Zoom</option><option value="stretch" data-i18n="remotePlay.display.stretch">Stretch</option></select></label>
<label><span data-i18n="remotePlay.profile.wakeKey">Registration key for wake</span><input id="remote-play-key" type="password" maxlength="8" autocomplete="new-password" placeholder="Unchanged when blank" data-i18n-placeholder="settings.notifications.tokenPlaceholder"></label>
<button class="btn btn-accent" type="submit" data-i18n="remotePlay.profile.save">Save profile safely</button>
</form>
<div id="remote-play-status" class="ecosystem-plan-safety"><strong data-i18n="remotePlay.profile.loading">Loading profile…</strong></div>
</div>
</div>
</details>
<div class="ecosystem-two-column remote-play-columns chimera-expert-only">
<div class="card">
<div class="card-header ecosystem-card-header"><div><h3 data-i18n="remotePlay.sessions.title">Sessions & actions</h3><p class="hint" data-i18n="remotePlay.sessions.description"></p></div><button id="remote-play-profile-export" class="btn btn-sm" data-i18n="remotePlay.sessions.export">Download profile report</button></div>
<div id="remote-play-jobs"><p class="hint" data-i18n="remotePlay.sessions.empty">No Remote Play action has run yet.</p></div>
</div>
</div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="files" hidden>
<div id="ecosystem-file-provider-status" class="ecosystem-plan-safety"><strong>${et('community.files.loading')}</strong></div>
<div class="ecosystem-two-column">
${_cardWide}PS5 File Explorer</h3><p class="hint">${et('files.approved')}</p></div><button id="websrv-files-root" class="btn btn-sm">Safe roots</button></div><div id="websrv-files-path" class="ecosystem-plan-safety"></div><div id="websrv-files-list"><p class="hint">Loading files…</p></div></div>
${_cardPlain}<div><h3>SMB through PS5</h3><p class="hint">websrv only browses previously saved SMB sources; arbitrary hosts cannot be entered.</p></div></div><label>SMB source<select id="websrv-smb-source"><option value="">Choose a source</option></select></label><div id="websrv-smb-path" class="ecosystem-plan-safety"></div><div id="websrv-smb-list"><p class="hint">Choose a saved SMB source.</p></div></div>
</div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="homebrew" hidden>
${_cardWide}${et('apps.mine')}</h3><p class="hint">${et('apps.mineText')}</p></div><div class="ecosystem-inline-actions"><button id="ecosystem-websrv-discover" class="btn btn-sm chimera-expert-only">${et('apps.find')}</button><button id="ecosystem-homebrew-webui" class="btn btn-sm chimera-expert-only">${et('apps.web')}</button><button id="ecosystem-homebrew-scan" class="btn btn-accent">${et('u.check')}</button></div></div><div id="ecosystem-websrv-discovery" class="chimera-expert-only"></div><div id="ecosystem-homebrew" class="ecosystem-homebrew-grid"><p class="hint">${et('u.notChecked')}</p></div></div>
${window.ChimeraNativeHomebrew?.markup() || ''}
<details id="ecosystem-homebrew-store" class="ecosystem-raw-config chimera-expert-only"><summary>${et('organize.store')}</summary>
${window.ChimeraProsperoStore?.markup() || ''}
</details>
<details id="ecosystem-homebrew-tools-section" class="ecosystem-raw-config"><summary>${et('organize.tools')}</summary>
${window.ChimeraHomebrewTools?.markup() || ''}
</details>
<details id="ecosystem-homebrew-advanced" class="ecosystem-raw-config chimera-expert-only"><summary>${et('organize.advanced')}</summary>
<div id="ecosystem-community-homebrew-status" class="ecosystem-plan-safety"><strong>${et('community.homebrew.loading')}</strong></div>
<div class="card chimera-expert-only"><div class="card-header ecosystem-card-header"><div><h3>PacBrew Catalog</h3><p class="hint">${et('pacbrew.recipes')}</p></div><button id="ecosystem-pacbrew-refresh" class="btn btn-sm">Refresh upstream</button></div><div class="ecosystem-filter-row"><input id="ecosystem-pacbrew-search" class="search-input" aria-label="Search PacBrew" data-i18n-aria-label="ecosystem.pacbrewSearch" data-i18n-placeholder="ecosystem.pacbrewSearch"><select id="ecosystem-pacbrew-kind"><option value="all">All types</option><option value="application">Applications</option><option value="service">Services</option><option value="library">Libraries</option><option value="toolchain">Toolchain</option></select></div><div id="ecosystem-pacbrew-detail"></div><div id="ecosystem-pacbrew"><p class="hint">Open this tab to load the catalog.</p></div></div>
</details>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="roms" hidden>
<div id="ecosystem-homebrew-roms-body"></div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="drives" hidden>
<div id="ecosystem-ps5-drives-body"></div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="sources" hidden>
<div class="ecosystem-two-column">${_cardPlain}<div><h3>${et('sources.add')}</h3><p class="hint">${et('sources.addHint')}</p></div></div>
<form id="ecosystem-source-form" class="ecosystem-source-form">
<input id="ecosystem-source-id" type="hidden"><label>${et('sources.name')}<input id="ecosystem-source-label" maxlength="80" required placeholder="${et('sources.namePlaceholder')}"></label>
<label>${et('sources.protocol')}<select id="ecosystem-source-protocol">${[["smb","SMB (Windows, NAS)"],["nfs","NFS"],["sftp","SFTP"],["ftp","FTP"],["webdav","WebDAV"],["http","HTTP"],["https","HTTPS"]].map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label>
<label>${et('sources.host')}<input id="ecosystem-source-host" required placeholder="nas.local"></label><label>${et('sources.port')}<input id="ecosystem-source-port" type="number" min="1" max="65535" placeholder="445"></label>
<label>${et('sources.path')}<input id="ecosystem-source-path" value="/" placeholder="/games"></label><label>${et('sources.user')}<input id="ecosystem-source-user" autocomplete="username"></label>
<label>${et('sources.password')}<input id="ecosystem-source-password" type="password" autocomplete="new-password" placeholder="${et('sources.passwordPlaceholder')}"></label>
<button class="btn btn-accent" type="submit">${et('sources.save')}</button>
</form>
<p class="hint">${et('sources.passwordNote')}</p>
</div><div class="card"><div class="card-header ecosystem-card-header"><h3>${et('sources.list')}</h3><div class="ecosystem-inline-actions chimera-expert-only"><button id="ecosystem-ezremote-webui" class="btn btn-sm">${et('sources.openEzremote')}</button><button id="ecosystem-dpi-webui" class="btn btn-sm">${et('sources.openDpi')}</button></div></div><div id="ecosystem-sources"><p class="hint">${et('sources.loading')}</p></div></div></div>
<div class="chimera-expert-only">${_cardWide}${et('sources.send.title')}</h3><p class="hint">${et('sources.send.hint')}</p></div><button id="ezremote-refresh" class="btn btn-sm">${et('sources.send.refresh')}</button></div>
<div id="ezremote-status" class="ecosystem-plan-safety"><strong>${et('sources.send.checking')}</strong></div>
<form id="ezremote-download-form" class="ecosystem-source-form">
<label>${et('sources.send.source')}<select id="ezremote-source" required><option value="">${et('sources.send.choose')}</option></select></label>
<label>${et('sources.send.file')}<input id="ezremote-source-path" required maxlength="1024" placeholder="PS5/Game/game.pkg"></label>
<label>${et('sources.send.destination')}<input id="ezremote-destination" required maxlength="1024" value="/data/ezremote/game.pkg"></label>
<label>${et('sources.send.size')}<input id="ezremote-size" type="number" min="0" step="1" value="0"></label>
<button class="btn btn-accent" type="submit">${et('sources.send.submit')}</button>
</form>
<p class="hint">${et('sources.send.note')}</p>
<div id="ezremote-downloads"></div>
</div></div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="plugins" hidden>
<div class="ecosystem-two-column">
${_cardWide}${et('plugins.installed')}</h3><p class="hint">${et('plugins.installedHint')}</p></div><button id="ecosystem-plugins-scan" class="btn btn-accent">${escHtml(et('plugins.scan'))}</button></div><div id="ecosystem-plugins"><p class="hint">${escHtml(et('plugins.notScanned'))}</p></div></div>
${_cardPlain}<div><h3>${et('plugins.install')}</h3><p class="hint">${et('plugins.installHint')}</p></div></div>
<label>${et('plugins.where')}<select id="ecosystem-plugin-target"><option value="/data/etaHEN/plugins">${et('plugins.whereInternal')}</option>${Array.from({ length: 7 }, (_, index) => `<option value="/mnt/usb${index}/etaHEN/plugins">${et('plugins.whereUsb').replace('{n}', String(index + 1))}</option>`).join('')}</select></label>
<button id="ecosystem-plugin-install" class="btn" type="button">${escHtml(et('plugins.chooseInstall'))}</button>
<div class="ecosystem-plan-safety"><strong>Explicit and reversible</strong><span>An existing file with the same name is backed up first. Reload etaHEN or use Toolbox after installation.</span></div>
</div>
</div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="cheats" hidden>
${_cardWide}${et('cheats.title')}</h3><p class="hint">${et('cheats.hint')}</p></div><button id="ecosystem-cheats-sync" class="btn btn-accent">${et('cheats.sync')}</button></div>
<div class="ecosystem-filter-row"><input id="ecosystem-cheats-search" class="search-input" aria-label="${et('cheats.search')}" placeholder="${et('cheats.search')}…"><select id="ecosystem-cheats-platform" aria-label="Platform"><option value="all">PS4 + PS5</option><option value="ps4">PS4</option><option value="ps5">PS5</option></select><select id="ecosystem-cheats-kind" aria-label="Type"><option value="all">${et('cheats.kindAll')}</option><option value="cheat">Cheats</option><option value="patch">Patches</option></select><label class="ecosystem-check"><input id="ecosystem-cheats-installed" type="checkbox" checked> ${et('cheats.mine')}</label></div>
<div id="ecosystem-cheats"><p class="hint">${et('cheats.loading')}</p></div>
</div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="saves" hidden>
<div id="ecosystem-save-provider-status" class="ecosystem-plan-safety"><strong>${et('community.saves.loading')}</strong></div>
<div class="ecosystem-two-column">${_cardWide}PS5 saves</h3><p class="hint" data-i18n="ecosystem.saves.description"></p></div><div class="ecosystem-inline-actions"><button id="ecosystem-saves-refresh" class="btn btn-sm" data-i18n="ecosystem.saves.load">Load saves</button><button id="ecosystem-saves-all" class="btn btn-accent" data-i18n="ecosystem.saves.backupAll">Back up all</button></div></div><div id="ecosystem-remote-saves"><div class="operations-empty"><strong data-i18n="ecosystem.saves.notScanned">Console saves not scanned yet</strong><span data-i18n="ecosystem.saves.serviceRequired"></span></div></div></div>
${_cardPlain}<h3 data-i18n="ecosystem.saves.vaultTitle">${escHtml(et('saves.vaultTitle'))}</h3></div><div id="ecosystem-save-restore-safety" class="ecosystem-plan-safety"><strong>Loading restore safeguards…</strong></div><div id="ecosystem-save-vault"><p class="hint">Loading snapshots…</p></div></div></div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="itemzflow" hidden>
${_cardWide}Itemzflow Log & Job Center</h3><p class="hint">${et('itemzflow.scope')}</p></div><div class="ecosystem-inline-actions"><button id="itemzflow-homebrew-open" class="btn btn-sm">Open Homebrew</button><button id="itemzflow-refresh" class="btn btn-accent">Refresh all logs</button></div></div><div id="itemzflow-summary"><p class="hint">Loading Itemzflow status…</p></div><div class="ecosystem-filter-row"><label>Log<select id="itemzflow-log-select"><option value="all">All logs</option></select></label><label>Level<select id="itemzflow-level"><option value="all">All</option><option value="error">Errors</option><option value="warning">Warnings</option><option value="info">Info</option></select></label><label class="ecosystem-check"><input id="itemzflow-jobs-only" type="checkbox" checked> Jobs and signals only</label></div><div id="itemzflow-events" class="ecosystem-log"></div></div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="platform-lab" hidden>
<div class="card operations-warning-card"><strong data-i18n="platformLab.boundary.title">Review-first integration layer.</strong> <span data-i18n="platformLab.boundary.body">${window.t('platformLab.boundary.body')}</span></div>
<div class="card"><div class="card-header ecosystem-card-header"><div><h3 data-i18n="platformLab.bindings.title">Upstream binding registry</h3><p class="hint" data-i18n="platformLab.bindings.hint"></p></div><button id="platform-bindings-refresh" class="btn btn-accent" data-i18n="platformLab.bindings.refresh">Refresh metadata</button></div><div id="platform-bindings"><p class="hint" data-i18n="common.loading">Loading...</p></div></div>
<div class="ecosystem-two-column">
${_cardPlain}<h3 data-i18n="platformLab.autoloader.title">Unified autoloader planner</h3></div><p class="hint" data-i18n="platformLab.autoloader.hint">${window.t('platformLab.autoloader.hint')}</p><div class="ecosystem-filter-row"><select id="platform-autoloader-profile" aria-label="Autoloader profile"></select><button id="platform-autoloader-preview" class="btn btn-accent" data-i18n="platformLab.preview">Preview</button></div><div id="platform-autoloader-output"></div></div>
<div class="card"><div class="card-header ecosystem-card-header"><div><h3 data-i18n="platformLab.websrv.title">websrv topology</h3><p class="hint" data-i18n="platformLab.websrv.hint"></p></div><button id="platform-websrv-refresh" class="btn btn-sm" data-i18n="common.refresh">Refresh</button></div><div id="platform-websrv"><p class="hint" data-i18n="common.loading">Loading...</p></div></div>
</div>
<div class="ecosystem-two-column">
<div class="card"><div class="card-header ecosystem-card-header"><div><h3 data-i18n="platformLab.remote.title">chiaki-ng intelligence</h3><p class="hint" data-i18n="platformLab.remote.hint"></p></div><button id="platform-remote-refresh" class="btn btn-sm" data-i18n="common.refresh">Refresh</button></div><div id="platform-remote"><p class="hint" data-i18n="common.loading">Loading...</p></div></div>
${_cardPlain}<h3 data-i18n="platformLab.shadps4.title">shadPS4 library bridge</h3></div><p class="hint" data-i18n="platformLab.shadps4.hint">${window.t('platformLab.shadps4.hint')}</p><div class="ecosystem-filter-row"><select id="platform-shadps4-root" aria-label="shadPS4 library root"></select><button id="platform-shadps4-scan" class="btn btn-accent" data-i18n="platformLab.scan">Scan</button></div><div id="platform-shadps4"><p class="hint" data-i18n="common.loading">Loading...</p></div></div>
</div>
<div class="ecosystem-two-column">
${_cardPlain}<h3 data-i18n="platformLab.artifacts.title">Artifact evidence and staging</h3></div><p class="hint" data-i18n="platformLab.artifacts.hint">${window.t('platformLab.artifacts.hint')}</p><div class="ecosystem-filter-row"><select id="platform-artifact-root"></select><input id="platform-artifact-relative" maxlength="500" placeholder="payloads/websrv.elf"><button id="platform-artifact-inspect" class="btn" data-i18n="platformLab.inspect">Inspect</button></div><div id="platform-artifacts"></div><div class="ecosystem-filter-row"><select id="platform-stage-root"></select><button id="platform-autoloader-stage" class="btn btn-accent" data-i18n="platformLab.stage">Stage reviewed profile</button></div><div id="platform-stage-output"></div></div>
${_cardPlain}<h3 data-i18n="platformLab.profileEditor.title">Profile editor</h3></div><textarea id="platform-profile-json" class="ecosystem-log" rows="12" spellcheck="false"></textarea><div class="ecosystem-inline-actions"><button id="platform-profile-save" class="btn btn-accent" data-i18n="common.save">Save</button><button id="platform-profile-delete" class="btn" data-i18n="common.delete">Delete</button><button id="platform-profile-recovery" class="btn" data-i18n="platformLab.recovery">Recovery manifest</button></div><div id="platform-profile-output"></div></div>
</div>
<div class="ecosystem-two-column">
${_cardPlain}<h3 data-i18n="platformLab.contracts.title">External capability contracts</h3></div><div id="platform-contracts"></div></div>
${_cardPlain}<h3 data-i18n="platformLab.notifications.title">Recommendations and blockers</h3></div><div id="platform-notifications"></div></div>
</div>
<div class="ecosystem-two-column">
${_cardPlain}<h3 data-i18n="platformLab.launch.title">Fixed shadPS4 launcher</h3></div><p class="hint" data-i18n="platformLab.launch.hint">${window.t('platformLab.launch.hint')}</p><div class="ecosystem-filter-row"><select id="platform-shadps4-exe-root"></select><input id="platform-shadps4-exe-relative" maxlength="500" placeholder="shadps4/shadPS4.exe"><button id="platform-shadps4-configure" class="btn" data-i18n="platformLab.configure">Configure</button></div><div id="platform-shadps4-launch"></div></div>
${_cardPlain}<h3 data-i18n="platformLab.search.title">Platform search</h3></div><form id="platform-search-form" class="ecosystem-filter-row"><input id="platform-search-query" class="search-input" minlength="2" maxlength="120" placeholder="Search upstreams, profiles, artifacts and emulator copies"><button class="btn" type="submit" data-i18n="common.search">Search</button></form><div id="platform-search-results"></div><div class="card-header"><h3 data-i18n="platformLab.operations.title">Background operations</h3></div><div id="platform-operations"></div></div>
</div>
<div class="ecosystem-inline-actions"><button id="platform-lab-refresh" class="btn" data-i18n="platformLab.refreshAll">Refresh Platform Lab</button></div>
</section>
<section class="ecosystem-panel" data-ecosystem-panel="timeline" hidden>
${_cardWide}Console Timeline</h3><p class="hint">${et('logs.scope')}</p></div><div class="ecosystem-inline-actions"><input id="ecosystem-timeline-port" type="number" min="1" max="65535" value="9081" title="etaHEN: 9081, klogsrv: 3232"><button id="ecosystem-timeline-start" class="btn btn-accent">Connect</button><button id="ecosystem-timeline-stop" class="btn">Stop</button><button id="ecosystem-timeline-import" class="btn">Import logs</button></div></div><form id="ecosystem-timeline-options" class="ecosystem-filter-row"><label class="ecosystem-check"><input id="ecosystem-timeline-persist" type="checkbox"> Bounded persistent storage</label><label>Retention (days)<input id="ecosystem-timeline-retention" type="number" min="1" max="365" value="14"></label><label>Maximum events<input id="ecosystem-timeline-max" type="number" min="100" max="50000" value="5000"></label><button class="btn btn-sm" type="submit">Save policy</button><button id="ecosystem-timeline-export" class="btn btn-sm" type="button">Redacted export</button></form><div class="ecosystem-filter-row"><input id="ecosystem-timeline-search" class="search-input" maxlength="200" aria-label="Search console logs" data-i18n-aria-label="ecosystem.logSearch" data-i18n-placeholder="ecosystem.logSearch"><select id="ecosystem-timeline-level" data-i18n-aria-label="ecosystem.logs.level" aria-label="Log level"><option value="">All levels</option><option value="error">Errors</option><option value="warning">Warnings</option><option value="info">Info</option></select></div><div id="ecosystem-timeline-state"></div><div id="ecosystem-timeline-events" class="ecosystem-log"></div></div>
</section>`;
  bindEcosystemEvents();
  window.ChimeraLinkUx?.mount({ root: $('etahen-link-root'), loadStatus: () => window.pork.etahenLinkInventoryStatus(), translate: (key, fallback) => window.t?.(key, fallback) || fallback });
  _ecosystemBuilt = true;
}

async function ecosystemBusy(button, task) {
  const prior = button?.textContent;
  if (button) { button.disabled = true; button.textContent = window.t('common.loading'); }
  try { return await task(); }
  finally { if (button) { button.disabled = false; button.textContent = prior; } }
}

function ecosystemAction(id, task, duration) {
  $(id).addEventListener('click', event => ecosystemBusy(event.currentTarget, task).catch(error => toastError(error, duration)));
}

function localizedReadinessStep(step) {
  if (window.i18n?.current === 'nl') return step;
  const english = {
    profile: { label: 'Console profile', detail: step.state === 'ready' ? step.detail : 'IP address not configured' },
    transport: { label: 'File transport', detail: step.state === 'ready' ? 'FTP transport reachable' : 'etaHEN FTP or ftpsrv is required for files' },
    elfldr: { label: 'ELF Loader', detail: 'Foundation for Payload Manager and multiple homebrew services' },
    'payload-manager': { label: 'Payload Manager', detail: 'Catalog, imports and explicit payload launch' },
    websrv: { label: 'websrv', detail: 'Homebrew, filesystem and additional network services' },
    diagnostics: { label: 'Diagnostics', detail: 'Klog is optional and only needed during investigation' },
  };
  return { ...step, ...(english[step.id] || {}) };
}

function localizedEcosystemAlert(alert, field) {
  const fallback = alert?.[field] || '';
  const count = String(alert?.title || '').match(/\d+(?:\/\d+)?/)?.[0] || '';
  return window.tf?.(`navigation.alerts.${alert?.id}.${field}`, fallback, { count }) || fallback;
}

function localizedEcosystemError(value) {
  const parts = [...new Set(String(value || '').split(/\s+·\s+/).map(part => part.trim()).filter(Boolean))];
  const message = parts.join(' · ');
  if (window.i18n?.current === 'nl') return message;
  return message
    .replace(/Configureer eerst een geldig PS5-hostadres(?: in Instellingen)?\.?/gi, 'Configure a valid PS5 host in Settings first.') // i18n: normalize persisted server copy
    .replace(/Maak eerst verbinding met de PS5 via FTP\.?/gi, 'Connect to the PS5 through FTP first.') // i18n: normalize persisted server copy
    .replace(/Start ([^.]+) op de PS5\.?/gi, 'Start $1 on the PS5.');
}

function localizedEcosystemActivity(value) {
  const message = String(value || '');
  if (window.i18n?.current === 'nl') return message;
  return message
    .replace('Console Health wacht op configuratie', 'Console Health is waiting for configuration')
    .replace(/(\d+) aandachtspunt\(en\) gevonden\./, '$1 attention item(s) found.'); // i18n: normalize persisted activity copy.
}

const _cardWide = '<div class="card"><div class="card-header ecosystem-card-header"><div><h3>';
const _cardPlain = '<div class="card"><div class="card-header">';

function et(key, fallback) {
  return window.t?.(`ecosystem.${key}`, fallback) || fallback;
}
const _rpT = (key, values) => window.tf(`remotePlay.${key}`, key, values);

function remotePlayStep(number, key) {
  return `<h3>${number}. <span data-i18n="remotePlay.${key}.title">${escHtml(_rpT(key + '.title'))}</span></h3><p class="hint" data-i18n="remotePlay.${key}.description">${escHtml(_rpT(key + '.description'))}</p>`;
}

function renderCapabilityGraph(graph) {
  if (!graph?.features) return '';
  const groups = ['core', 'connected', 'planned'];
  return `<div class="card ecosystem-capability-card">
<div class="card-header ecosystem-card-header"><div><h3>${et('capabilities.title')}</h3><p class="hint">${et('capabilities.description')}</p></div>${ecosystemStatus(graph.summary?.blocked ? 'warning' : 'compatible', `${graph.summary?.available || 0}/${graph.summary?.total || 0} ${et('capabilities.available')}`)}</div>
<details class="ecosystem-raw-config"><summary>${et('capabilities.show')}</summary><div class="ecosystem-readiness-groups">${groups.map(group => `<section><h4>${escHtml(et(`capabilities.group.${group}`, group))}</h4><div class="ecosystem-update-list">${graph.features.filter(item => item.group === group).map(item => `<div class="ecosystem-service-row"><div><strong>${escHtml(et(`capabilities.feature.${item.id}`, item.id))}</strong><span>${escHtml(et(`capabilities.reason.${item.reasonCode}`, item.reasonCode))} · ${escHtml(et(`capabilities.mode.${item.mode}`, item.mode))}</span></div>${ecosystemStatus(item.status === 'available' ? 'compatible' : item.status === 'conditional' ? 'warning' : item.status === 'blocked' ? 'offline' : 'unknown', et(`capabilities.status.${item.status}`, item.status))}</div>`).join('')}</div></section>`).join('')}</div></details>
<p class="hint">${graph.freshness?.stale ? et('capabilities.stale') : et('capabilities.fresh')}</p>
</div>`;
}

// The PS5 version as the console reports it (09600004 = 9.60).
const reportedFirmware = value => (/^\d{8}$/.test(value || '') ? `${Number(value.slice(0, 2))}.${value.slice(2, 4)}` : value || '');
function preserveOverviewControls(overview) {
  const link = $('etahen-link-root');
  if (link && overview.contains(link)) overview.after(link);
  const scan = $('ecosystem-health-run');
  if (scan && overview.contains(scan)) $('ecosystem-health').after(scan);
  return { link, scan };
}

function renderEcosystemOverview(data, healthPacket = null, activity = [], healthHistory = [], capabilityGraph = null, remote = null, profile = null) {
  const overview = $('ecosystem-overview');
  const { link, scan } = preserveOverviewControls(overview);
  const services = data.services?.services || [];
  const online = services.filter(service => service.reachable).length;
  const report = healthPacket?.report || null;
  const healthAge = report ? Math.max(0, Date.now() - Number(report.generatedAt || 0)) : null;
  const healthStale = healthAge !== null && healthAge > 5 * 60 * 1000;
  const alerts = report?.alerts || [];
  // A loader that answers now beats an older health report.
  const openAlerts = alerts.filter(alert => !alert.acknowledged && !(alert.id === 'elfldr-offline' && services.some(service => service.port === 9021 && service.reachable)));
  const readiness = data.readiness || { state: 'not-configured', steps: [] };
  const readinessSteps = (readiness.steps || []).map(localizedReadinessStep);
  const readinessLabels = new Map(readinessSteps.map(step => [step.id, step.label]));
  const verdict = data.services?.error || (services.length && !online) ? 'offline' : readiness.state !== 'ready' || openAlerts.some(alert => alert.severity !== 'info') ? 'attention' : !report || healthStale ? 'unknown' : 'ready';
  const next = [...readinessSteps.filter(step => step.required && step.state !== 'ready').map(step => `<button type="button" class="btn btn-sm" data-route="${escHtml(step.route)}">${escHtml(step.label)}</button>`),
    ...openAlerts.filter(alert => alert.severity !== 'info' && alert.action).map(alert => window.chimeraHealthAction(alert, localizedEcosystemAlert(alert, 'title')))];
  // Unreachable: Connect only.
  if (verdict === 'offline') next.splice(0, next.length, `<button type="button" class="btn btn-sm btn-accent" data-route="settings/general">${et('o.connect')}</button>`);
  next.length = Math.min(next.length, 3);
  overview.innerHTML = `
<div class="card ecosystem-verdict" data-verdict="${verdict}"><div class="card-header"><div><h3>${et(`o.v.${verdict}`)}</h3><p class="hint">${et(`o.v.${verdict}Text`)}</p></div>${ecosystemStatus(verdict === 'ready' ? 'compatible' : verdict === 'offline' ? 'offline' : 'warning', et(`o.v.${verdict}Short`))}</div>${next.length ? `<div class="ecosystem-inline-actions">${next.join('')}</div>` : ''}</div>
<details id="ecosystem-status-details" class="ecosystem-raw-config ecosystem-status-details"><summary>${et('o.details')}${report?.score != null && verdict !== 'offline' && !healthStale ? ` · ${et('o.health')} ${escHtml(report.score)}/100` : ''}</summary>
<div class="card ecosystem-facts">${[
        // Network answer first, else the profile.
        reportedFirmware(remote?.lastDiscovery?.console?.systemVersion)
          ? [et('o.f.firmware'), reportedFirmware(remote.lastDiscovery.console.systemVersion), remote.lastDiscovery.checkedAt && et('o.f.discovery'), remote.lastDiscovery.checkedAt]
          : [et('o.f.firmware'), profile?.firmware ? `${profile.firmware} · ${et('o.f.profile')}` : et('o.f.unknown'), null, null],
        [et('o.f.running'), remote?.lastDiscovery?.console?.runningAppName || remote?.lastDiscovery?.console?.runningAppTitleId || et('o.f.nothing'), remote?.lastDiscovery?.checkedAt && et('o.f.discovery'), remote?.lastDiscovery?.checkedAt],
        [et('o.f.runtime'), services.filter(service => service.reachable).map(service => service.label).join(', ') || et('o.f.nothing'), data.services?.checkedAt && et('o.f.probe'), data.services?.checkedAt],
      ].map(([label, value, source, at]) => `<div class="ecosystem-service-row"><div><strong>${escHtml(label)}</strong><span>${escHtml(value)}${source ? ` · ${escHtml(source)} · ${ecosystemDate(at)}` : ''}</span></div></div>`).join('')}</div>
<div class="card ecosystem-readiness-card">
<div class="card-header"><div><h3>${et('o.title')}</h3><p class="hint">${et('o.text')}</p></div>${ecosystemStatus(readiness.state === 'ready' ? 'compatible' : readiness.state === 'attention' ? 'warning' : 'unknown', readiness.state === 'ready' ? et('o.ready') : readiness.state === 'attention' ? et('o.todo') : et('o.unset'))}</div>
<div class="ecosystem-readiness-groups">${[
        [et('o.core'), readinessSteps.filter(step => step.required)],
        [et('o.extra'), readinessSteps.filter(step => !step.required)],
      ].map(([label, steps]) => `<section><h4>${label}<span>${steps.filter(step => step.state === 'ready').length}/${steps.length}</span></h4><div class="ecosystem-readiness-flow">${steps.map((step, index) => `<button type="button" data-route="${escHtml(step.route)}" class="ecosystem-readiness-step ${escHtml(step.state)}" aria-label="${escHtml(step.label)}: ${escHtml(step.detail)}"><span class="ecosystem-readiness-step-dot" aria-hidden="true">${step.state === 'ready' ? '✓' : step.state === 'attention' ? '!' : '○'}</span><span><strong>${escHtml(step.label)}</strong><small>${escHtml(step.detail)}</small>${step.dependsOn?.length ? `<em>${et('u.needs')} ${step.dependsOn.map(id => escHtml(readinessLabels.get(id) || id)).join(', ')}</em>` : ''}</span></button>`).join('')}</div></section>`).join('')}</div>
</div>
<div id="ecosystem-capability-slot">${renderCapabilityGraph(capabilityGraph)}</div>
<div class="ecosystem-two-column">
${_cardPlain}<h3>${et('o.services')}</h3></div>${data.services?.error ? `<p class="operations-warning">${escHtml(localizedEcosystemError(data.services.error))}</p>` : services.map(service => `<div class="ecosystem-service-row"><span class="operations-service-dot ${service.reachable ? 'online' : ''}"></span><div><strong>${escHtml(service.label)}</strong><span><i class="chimera-expert-only">${et('o.port')} ${service.port}</i>${service.error && !/^E[A-Z]+$/.test(service.error) ? ` · ${escHtml(service.error)}` : ''}</span></div>${ecosystemStatus(service.reachable ? 'online' : 'offline', service.reachable ? (service.identified ? 'Online' : et('o.answers')) : 'Offline')}</div>`).join('')}</div>
<details class="card ecosystem-fold"><summary class="card-header"><h3>${et('o.safe')}</h3></summary><div class="ecosystem-safety"><p><strong>${et('o.never')}</strong><span>${et('o.safe1')}</span></p><p><strong>${et('o.src')}</strong><span>${et('o.safe2')}</span></p><p><strong>${et('o.noRemote')}</strong><span>${et('o.safe3')}</span></p></div></details>
</div>
<div class="ecosystem-two-column ecosystem-command-grid">
${_cardWide}${et('o.actions')}</h3><p class="hint">${report ? `${et('o.scanFrom')} ${ecosystemDate(report.generatedAt)}${healthStale ? ` · ${et('o.old')}` : ''} · ${openAlerts.length} open` : et('o.scanHint')}</p></div><label class="ecosystem-check"><input id="ecosystem-health-notifications" type="checkbox" ${healthPacket?.options?.notificationsEnabled ? 'checked' : ''} ${healthPacket?.options?.discordConfigured ? '' : 'disabled'}> ${et('o.discord')}</label></div>
<div id="ecosystem-health-alerts">${alerts.length ? alerts.map(alert => `<div class="ecosystem-alert ecosystem-alert-${escHtml(alert.severity)} ${alert.acknowledged ? 'acknowledged' : ''}" data-id="${escHtml(alert.id)}"><div><strong>${escHtml(localizedEcosystemAlert(alert, 'title'))}</strong><span>${escHtml(localizedEcosystemAlert(alert, 'detail'))}</span></div><div class="ecosystem-inline-actions">${ecosystemStatus(alert.severity === 'critical' ? 'error' : alert.severity === 'warning' ? 'warning' : 'unknown', alert.severity)}${alert.action ? window.chimeraHealthAction(alert, window.t('common.open')) : ''}${alert.acknowledged ? '<span class="hint">Read</span>' : '<button class="btn btn-sm ecosystem-alert-ack">Mark seen</button>'}</div></div>`).join('') : report && !healthStale ? `<div class="operations-empty-ok">✓ ${et('o.noIssues')}</div>` : `<p class="hint">${et('o.v.unknownText')}</p>`}</div>
</div>
<details class="card ecosystem-fold"><summary class="card-header"><h3>${et('o.trend')}</h3></summary>${healthHistory.some(item => item.score != null) ? `<div class="ecosystem-health-trend" aria-label="Console Health history">${healthHistory.filter(item => item.score != null).slice(0, 20).reverse().map(item => `<div title="${ecosystemDate(item.generatedAt)} · ${item.score}/100"><i style="height:${Math.max(3, Number(item.score) || 0)}%"></i><span>${escHtml(item.score)}</span></div>`).join('')}</div>` : '<p class="hint">The trend appears after multiple configured health scans.</p>'}<div class="ecosystem-activity">${activity.length ? activity.slice(0, 12).map(item => `<div class="ecosystem-activity-row"><time>${ecosystemDate(item.at)}</time><div><strong>${escHtml(localizedEcosystemActivity(item.title))}</strong><span>${escHtml(localizedEcosystemActivity(item.detail || item.type))}</span></div></div>`).join('') : '<p class="hint">No management activity recorded yet.</p>'}</div></details>
</div>
</details>`;
  if (link) $('ecosystem-status-details').append(link);
  if (scan && verdict === 'unknown') overview.querySelector('.ecosystem-verdict').append(scan);
  const health = $('ecosystem-health');
  health.textContent = et(`o.v.${verdict}Short`);
  health.className = `operations-health ${verdict === 'ready' ? 'healthy' : 'warning'}`;
}

async function loadEcosystemOverview() {
  if (!window.pork.ecosystemOverview) {
    const message = et('native.desktopPlanning');
    $('ecosystem-overview').innerHTML = `<p class="hint">${escHtml(message)}</p><button class="btn btn-accent" data-open-native-homebrew>${escHtml(et('native.title'))}</button>`;
    $('ecosystem-overview').querySelector('[data-open-native-homebrew]').addEventListener('click', () => navigateEcosystemTab('homebrew'));
    $('ecosystem-health').textContent = message; $('ecosystem-health-run').disabled = true; _ecosystemLoaded = true; return;
  }
  try {
    // Slow when the PS5 is off.
    const graph = ecosystemOptional('ecosystemCapabilityGraph').catch(() => null);
    const [data, healthPacket, activity, healthHistory, remote, compatibility] = await Promise.all([
      window.pork.ecosystemOverview(),
      ecosystemOptional('ecosystemHealthLatest').catch(() => null),
      ecosystemOptional('ecosystemActivity', 50).catch(() => null),
      ecosystemOptional('ecosystemHealthHistory', 30).catch(() => null),
      ecosystemOptional('remotePlayStatus').catch(() => null),
      ecosystemOptional('compatibilityGet').catch(() => null),
    ]);
    renderEcosystemOverview(data, healthPacket, activity ?? [], healthHistory ?? [], null, remote, compatibility?.profile || null);
    graph.then(value => { const slot = $('ecosystem-capability-slot'); if (slot) slot.innerHTML = renderCapabilityGraph(value); });
  } catch (error) {
    preserveOverviewControls($('ecosystem-overview'));
    const prerequisite = await consolePrerequisite(consolePrerequisiteHost($('ecosystem-overview'), 'ecosystem-overview-prerequisite'), 'console', { purpose: 'read' });
    $('ecosystem-overview').innerHTML = prerequisite && !prerequisite.ready ? '' : `<p class="operations-warning">${escHtml(plainTransportError(localizedEcosystemError(error.message)))}</p>`;
    $('ecosystem-health').textContent = et('o.v.offlineShort');
  }
  _ecosystemLoaded = true;
}

function ecosystemComponentGroup(component) {
  if (['experimental-os', 'expert', 'kernel'].includes(component.kind) || component.risk === 'expert') return 'Experimental & expert';
  if (['catalog', 'plugin', 'plugin-catalog', 'database'].includes(component.kind)) return 'Catalogs, plugins & data';
  if (['homebrew', 'native-emulator', 'native-store', 'emulator', 'toolchain', 'client-companion', 'download-tool', 'remote-play-helper', 'account-tool', 'diagnostic'].includes(component.kind)) return 'Applications & tools';
  return 'Core services';
}

function renderEcosystemComponents() {
  const result = _ecosystemComponentsPacket;
  if (!result) return;
  const query = String($('ecosystem-components-search')?.value || '').trim().toLowerCase();
  const platform = $('ecosystem-components-platform')?.value || 'all';
  const risk = $('ecosystem-components-risk')?.value || 'all';
  const filtered = result.components.filter(component => {
    const haystack = `${component.name} ${component.kind} ${component.platform} ${(component.dependencies || []).join(' ')}`.toLowerCase();
    return (!query || haystack.includes(query))
      && (platform === 'all' || component.platform === platform)
      && (risk === 'all' || component.risk === risk);
  });
  const groups = new Map();
  for (const component of filtered) {
    const group = ecosystemComponentGroup(component);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(component);
  }
  const counts = {
    visible: filtered.length,
    total: result.components.length,
    compatible: filtered.filter(component => component.compatibility?.status === 'compatible').length,
    attention: filtered.filter(component => component.compatibility?.status === 'incompatible' || component.risk === 'expert').length,
  };
  counts.sourceDependent = Math.max(0, counts.visible - counts.compatible - counts.attention);
  $('ecosystem-components').innerHTML = `
<div class="ecosystem-component-summary">
<div><strong>${counts.visible}/${counts.total}</strong><span>Visible components</span></div>
<div><strong>${counts.compatible}</strong><span>Compatible</span></div>
<div><strong>${counts.attention}</strong><span>Needs attention</span></div>
<div><strong>${counts.sourceDependent}</strong><span>Source-dependent</span></div>
<div><strong>${ecosystemDate(result.checkedAt)}</strong><span>Last upstream check</span></div>
</div>
${groups.size ? [...groups.entries()].map(([label, components]) => `<section class="ecosystem-component-group"><header><div><h4>${escHtml(label)}</h4><span>${components.length} component${components.length === 1 ? '' : 's'}</span></div></header><div class="ecosystem-component-list">${components.map(component => `
<article class="ecosystem-component ${component.risk === 'expert' ? 'expert' : ''}">
<div><strong>${escHtml(component.name)}</strong><span>${escHtml(component.kind)} · ${escHtml(component.platform)} · ${escHtml(component.trust)}</span></div>
<div><code>${escHtml(component.release?.tag || 'Unknown version')}</code><small>${escHtml(component.selectedReleaseChannel || '')} · ${escHtml(ecosystemDate(component.release?.publishedAt))}</small>${ecosystemStatus(component.compatibility?.status, component.compatibility?.status === 'incompatible' ? 'Incompatible' : component.compatibility?.status === 'compatible' ? 'Compatible' : 'Source-dependent')}</div>
<p>${escHtml([component.compatibility?.reason, component.registerNote].filter(Boolean).join(' '))}${component.dependencies?.length ? ` Depends on: ${component.dependencies.map(escHtml).join(', ')}.` : ''}</p>
<button class="btn btn-sm ecosystem-open-upstream" data-url="${escHtml(component.release?.url || component.upstream)}">Open upstream</button>
</article>`).join('')}</div></section>`).join('') : '<div class="operations-empty"><strong>No matching components</strong><span>Clear one or more filters to expand the catalog.</span></div>'}`;
}

async function loadEcosystemComponents() {
  _ecosystemComponentsPacket = await window.pork.ecosystemComponents();
  renderEcosystemComponents();
}

function ecosystemUpdateState(item) {
  const labels = { current: 'Up to date', ahead: 'PS5 is newer', 'version-different': 'Check yourself', 'update-available': 'Update', staged: 'Downloaded', 'installed-unknown': 'Version unknown', 'not-tracked': 'Not followed' };
  const status = ['current', 'ahead'].includes(item.state) ? 'compatible' : ['update-available', 'version-different'].includes(item.state) ? 'warning' : 'unknown';
  return ecosystemStatus(status, et(`u.state.${item.state}`, labels[item.state] || item.state));
}

function ecosystemEvidenceSummary(item) {
  if (!item.installedSource) return ` (${et('payloadEvidence.unavailable')})`;
  const confidence = item.installedSourceConfidence || 'unknown';
  const seenAt = item.installedSourceSeenAt ? ecosystemDate(item.installedSourceSeenAt) : et('payloadEvidence.unknownTime');
  return ` ${'\u00B7'} ${escHtml(et('payloadEvidence.source'))}: ${escHtml(item.installedSource)} ${'\u00B7'} ${escHtml(et('payloadEvidence.confidence'))}: ${escHtml(confidence)} ${'\u00B7'} ${escHtml(et('payloadEvidence.seen'))}: ${escHtml(seenAt)}`;
}

function ecosystemEvidenceConflictSummary(item) {
  if (!item.installedVersionConflicts?.length) return '';
  return ` ${'\u2014'} ${et('u.conflicts')} ${item.installedVersionConflicts.map(conflict => `${escHtml(conflict.version)} (${escHtml(conflict.sources.join(', '))})`).join(' ; ')}`;
}

const ecosystemBullet = '\u00B7';

function renderEcosystemUpdates(inventory, plan) {
  $('ecosystem-update-summary').innerHTML = `<div class="ecosystem-metrics">${[
    ['followed', 'Followed', inventory.stats.total], ['current', 'Up to date', inventory.stats.current], ['found', 'Found on PS5', inventory.stats.detected], ['ahead', 'PS5 is newer', inventory.stats.ahead], ['updates', 'Updates', inventory.stats.updates], ['blocked', 'Not possible yet', plan.blocked],
  ].map(([key, label, value]) => `<div class="operations-metric"><strong>${escHtml(value)}</strong><span>${escHtml(et(`u.metric.${key}`, label))}</span></div>`).join('')}</div>
<div class="ecosystem-plan-safety"><strong>${et('u.order')}</strong><span>${plan.steps.length ? plan.steps.map(step => step.component.name).join(' → ') : et('u.orderEmpty')}</span></div>`;
  const groups = [
    { id: 'ready', title: 'Ready to download', description: 'A newer version can be downloaded and checked.', items: inventory.components.filter(item => item.state === 'update-available') },
    { id: 'version', title: 'Version needed', description: 'Enter the version that is on your PS5 now.', items: inventory.components.filter(item => ['installed-unknown', 'not-tracked', 'staged'].includes(item.state)) },
    { id: 'review', title: 'Check yourself', description: 'Your PS5 has a newer or different version. Chimera will not change it.', items: inventory.components.filter(item => ['ahead', 'version-different'].includes(item.state)) },
    { id: 'current', title: 'Up to date', description: 'Your PS5 has the newest version.', items: inventory.components.filter(item => item.state === 'current') },
  ].map(group => ({ ...group, title: et(`u.group.${group.id}`, group.title), description: et(`u.group.${group.id}Text`, group.description) }));

  const renderRow = item => {
    const step = plan.steps.find(entry => entry.component.id === item.id);
    const blockers = item.preparation?.blockers || step?.blockers || [];
    const stageable = item.preparation?.allowed === true;
    const conflicts = ecosystemEvidenceConflictSummary(item);
    const unknown = et('u.unknown');
    const summaryLine = `${et('u.onPs5')} ${escHtml(item.installedVersion || unknown)}${ecosystemEvidenceSummary(item)} ${'\u00B7'} ${et('u.newest')} ${escHtml(item.latestVersion || unknown)} ${'\u00B7'} ${et('u.downloaded')} ${escHtml(item.stagedVersion || et('u.no'))}`;
    const details = `${conflicts}${conflicts && (item.dependencies?.length || step?.blockers?.length || item.compatibility?.reason) ? ' \u00B7 ' : ''}` +
      `${item.dependencies?.length ? `${et('u.needs')} ${item.dependencies.map(escHtml).join(', ')}` : ''}${conflicts && item.dependencies?.length ? '. ' : ''}` +
      `${blockers.length ? `${et('u.blockedBy')} ${blockers.map(escHtml).join(' ')}` : item.compatibility?.reason || ''}`;
    const actions = item.assets.length
      ? `<select class="ecosystem-asset-select" aria-label="Release asset">${item.assets.filter(asset => !asset.releaseMismatch).map(asset => `<option value="${escHtml(asset.name)}">${escHtml(asset.name)}${asset.verified ? ` ${ecosystemBullet} ${et('u.checked')}` : ''}${asset.downloaded ? ` ${ecosystemBullet} ${et('u.downloaded')}` : ''}</option>`).join('')}</select>${!stageable ? `<span class="hint">${escHtml(et('native.prepareBlocked'))}</span>` : `<button class="btn btn-sm btn-accent ecosystem-update-prepare">${et('u.prepare')}</button>`}`
      : `<span class="hint">${et('u.noFiles')}</span>`;
    const tracking = et(`payloadEvidence.mode.${item.trackingMode}`, item.trackingMode);
    const automaticButton = item.manualEvidence ? `<button class="btn btn-sm ecosystem-follow-automatic">${escHtml(et('payloadEvidence.followAutomatic'))}</button>` : '';
    const sourceAction = `<button class="btn btn-sm ecosystem-source-refresh">${escHtml(et('u.refreshSource'))}</button>${item.releaseEvidence?.retryAt ? `<span class="hint">${escHtml(et('u.sourceRetry'))} ${escHtml(chimeraDateTime(item.releaseEvidence.retryAt))}</span>` : ''}`;
    return `<article class="ecosystem-update-row ${item.risk === 'expert' ? 'expert' : ''}" data-id="${escHtml(item.id)}" data-release-tag="${escHtml(item.release?.tag || '')}" data-channel="${escHtml(item.selectedReleaseChannel || '')}"><div class="ecosystem-update-main"><div><strong>${escHtml(item.name)}</strong>${ecosystemUpdateState(item)}</div><span>${summaryLine}</span><small>${escHtml(tracking)}${details ? ` ${ecosystemBullet} ${details}` : ''}</small>${item.stagedVersion ? `<em class="hint">${state.connected ? et('u.installAbove') : et('u.connectToInstall')}</em>` : ''}</div><div class="ecosystem-update-controls">${window.ChimeraNativeHomebrew?.channelSelect(item, 'ecosystem-release-channel') || ''}<label>${escHtml(et('payloadEvidence.manualVersion'))}<input class="ecosystem-version-input" value="${escHtml(item.manualEvidence?.version || item.legacyManualVersion || '')}" title="${escHtml(item.legacyManualVersion ? et('native.legacyVersion') : '')}" placeholder="${escHtml(item.latestVersion || 'v1.0')}"></label><button class="btn btn-sm ecosystem-version-save">${escHtml(et('payloadEvidence.useManual'))}</button>${automaticButton}${sourceAction}${actions}</div></article>`;
  };
  $('ecosystem-update-plan').innerHTML = groups.map(group => `<details class="ecosystem-update-group ecosystem-update-group-${group.id}" ${group.id === 'ready' || (group.id === 'version' && group.items.length <= 8) ? 'open' : ''}>
<summary><div><h4>${escHtml(group.title)}</h4><span>${escHtml(group.description)}</span></div><b>${group.items.length}</b></summary>
${group.items.length ? `<div class="ecosystem-update-list">${group.items.map(renderRow).join('')}</div>` : `<p class="hint">${et('u.empty')}</p>`}
</details>`).join('');
}

async function loadEcosystemUpdates() {
  let packets;
  try {
    packets = await Promise.all([
      window.pork.ecosystemInventory(),
      window.pork.ecosystemUpdatePlan(),
      window.pork.ecosystemSupplyPolicy(),
      window.pork.chimeraBeaconArtifact(),
    ]);
  } catch (error) {
    $('ecosystem-update-plan').innerHTML = `<div class="operations-empty"><strong>${et('u.failed')}</strong><span>${escHtml(plainTransportError(error.message))}</span><button class="btn btn-sm" type="button" data-ecosystem-retry>${et('u.retry')}</button></div>`;
    return;
  }
  const [inventory, plan, policy, beaconArtifact] = packets;
  $('ecosystem-repository-url').value = `${window.location.origin}/payloads.json`;
  renderEcosystemUpdates(inventory, plan);
  $('ecosystem-supply-official').checked = policy.officialSourcesOnly;
  $('ecosystem-supply-https').checked = policy.requireHttps;
  $('ecosystem-supply-hash').checked = policy.requirePublishedHashForExecution;
  const prerequisite = await consolePrerequisite(consolePrerequisiteHost($('ecosystem-watchdog'), 'ecosystem-updates-prerequisite'), 'payload-library');
  if (prerequisite && !prerequisite.ready) {
    $('ecosystem-watchdog').innerHTML = '';
    $('ecosystem-runtime-updates').innerHTML = runtimeSafety(et('u.offSafe'), et('u.offText'));
    return;
  }
  // Wait for every probe before marking offline.
  const timeout = promise => {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The PS5 runtime check timed out.')), 25_000); }),
    ]).finally(() => clearTimeout(timer));
  };
  try {
    const [watchdog, runtimeUpdates] = await Promise.all([
      timeout(window.pork.ecosystemPayloadWatchdog()),
      timeout(window.pork.ecosystemPayloadUpdates()),
    ]);
    renderPayloadRuntime(watchdog, runtimeUpdates, beaconArtifact);
  } catch (error) {
    renderPayloadRuntimeUnavailable(plainTransportError(localizedEcosystemError(error.message)), et('u.helperTitle'));
  }
}

function runtimeSafety(title, text) {
  return `<div class="ecosystem-plan-safety"><strong>${title}</strong><span>${text}</span></div>`;
}

function renderPayloadRuntimeUnavailable(message, title = et('u.offTitle')) {
  $('ecosystem-watchdog').innerHTML = `<div class="operations-empty"><strong>${escHtml(title)}</strong><span>${escHtml(message)}</span><button class="btn btn-sm" data-route="settings/general" data-focus-target="s-host">${et('u.offAction')}</button></div>`;
  $('ecosystem-runtime-updates').innerHTML = runtimeSafety(et('u.offSafe'), et('u.offText'));
}

function renderPayloadRuntime(watchdog, updates, beaconArtifact) {
  $('ecosystem-watchdog').innerHTML = `<div class="ecosystem-metrics">${[
    ['library', watchdog.manager?.installed || 0], ['running', watchdog.stats?.running || 0], ['autoload', watchdog.stats?.autoloadOffline || 0], ['issues', watchdog.stats?.issues || 0], ['updates', updates.stats?.updates || 0],
  ].map(([key, value]) => `<div class="operations-metric"><strong>${escHtml(value)}</strong><span>${escHtml(et(`u.run.${key}`))}</span></div>`).join('')}</div>
<div class="ecosystem-update-list">${watchdog.services.map(service => `<div class="ecosystem-service-row"><div><strong>${escHtml(service.name)}</strong><span>${escHtml(service.filename || et('u.svc.noFile'))} · ${et('u.svc.port')} ${escHtml(service.port)}${service.installedVersion ? ` · ${et('u.svc.file')} ${escHtml(service.installedVersion)}` : ''}${service.runtimeVersion ? ` · ${et('u.svc.runtime')} ${escHtml(service.runtimeVersion)}` : ''}</span></div>${ecosystemStatus(service.running ? 'online' : service.state === 'autoload-offline' ? 'warning' : 'unknown', et(service.running ? 'u.run.running' : service.reachable ? 'u.reachable' : service.autoload ? 'u.run.autoload' : service.installed ? 'u.svc.installed' : 'u.svc.absent'))}</div>`).join('')}</div>
${watchdog.issues?.length ? `<div class="ecosystem-plan-safety"><strong>${et('u.attention')}</strong>${watchdog.issues.map(issue => `<span>${escHtml(issue.message)}</span>`).join('')}</div>` : `<div class="operations-empty-ok">✓ ${et('u.noIssues')}</div>`}`;
  const actionable = updates.candidates.filter(item => item.status === 'update-available');
  $('ecosystem-runtime-updates').innerHTML = `<div class="ecosystem-plan-safety chimera-expert-only"><strong>Chimera Sentinel ${escHtml(beaconArtifact.version)} · ${et(beaconArtifact.built ? 'sentinel.ready' : 'sentinel.notBuilt')}</strong><span>${escHtml(et('sentinel.telemetry').replace('{port}', beaconArtifact.port))}</span><span>${beaconArtifact.sha256 ? `SHA-256 ${escHtml(beaconArtifact.sha256)}` : et('sentinel.afterBuild')}</span><div class="ecosystem-inline-actions">${beaconArtifact.publicUrl ? `<a class="btn btn-sm" href="${escHtml(beaconArtifact.publicUrl)}">${et('sentinel.download')}</a>` : ''}<button class="btn btn-sm chimera-sentinel-pair">${et('sentinel.pair')}</button></div></div>${runtimeSafety(et('u.installTitle'), `${updates.stats.current} ${et('u.upToDate')} · ${updates.stats.review} ${et('u.toCheck')} · ${updates.stats.newer} ${et('u.newerOnPs5')}. ${et('u.installNote')}`)}${actionable.length ? `<div class="ecosystem-update-list">${actionable.map(item => `<article class="ecosystem-update-row" data-runtime-filename="${escHtml(item.latest.filename)}" data-runtime-source="${escHtml(item.latest.sourceId)}" data-runtime-context="${escHtml(JSON.stringify(updates.context))}"><div class="ecosystem-update-main"><strong>${escHtml(item.installed.name)}</strong><span>${escHtml(item.installed.version || 'unknown')} → ${escHtml(item.latest.version || 'unknown')} · ${escHtml(item.latest.sourceName)}</span><small>${escHtml(item.latest.description || '')}${item.installBlocker ? '<br>'+escHtml(item.installBlocker) : ''}</small></div><div class="ecosystem-update-controls"><button class="btn btn-sm btn-accent ecosystem-runtime-install" ${item.installable ? "" : "disabled"}>${et('u.install')}</button></div></article>`).join('')}</div>` : `<p class="hint">${et('u.noInstall')}</p>`}${updates.recommendations?.length ? `<h4>${et('u.extras')}</h4><div class="ecosystem-update-list">${updates.recommendations.map(item => `<div class="ecosystem-service-row"><div><strong>${escHtml(item.name)}</strong><span>${escHtml(item.version || 'unknown version')} · ${escHtml(item.risk)} · ${escHtml(item.reason)}</span></div>${ecosystemStatus(item.risk === 'expert' ? 'warning' : 'unknown', 'Via Payload Manager')}</div>`).join('')}</div>` : ''}`;
  $('ecosystem-runtime-updates').innerHTML += renderPayloadUpdateRecovery(updates.recovery, updates.candidates, updates.context);
}

function renderPayloadUpdateRecovery(packet, candidates = [], context = null) {
  const current = candidates.filter(i => i.status === 'current' && !i.installBlocker && i.latest?.filename === i.installed.filename && /\.(elf|bin)$/i.test(i.installed.filename));
  if (!current.length && !packet?.items?.length && !packet?.error) return '';
  packet ||= {};
  const header = runtimeSafety(escHtml(et('u.recoveryTitle')), escHtml(et('u.recoveryNote'))) + (packet.error ? `<p role="status">${escHtml(packet.error)}</p>` : '');
  const capture = current.length ? `<div class="ecosystem-filter-row"><select id="ecosystem-runtime-backup-file" aria-label="${et('u.recoverySelect')}">${current.map(i => `<option>${escHtml(i.installed.filename)}</option>`).join('')}</select><button class="btn btn-sm ecosystem-runtime-capture" data-context="${escHtml(JSON.stringify(context))}">${et('u.recoveryCapture')}</button></div>` : '';
  return header + capture + (packet.items || []).map(item => `<div class="ecosystem-service-row"><span>${escHtml(item.filename)} · ${escHtml(item.id.slice(0, 8))} · ${escHtml(et(item.state === 'rollback-readback-verified' ? 'u.recoveryRestored' : 'u.recoverySaved'))}</span><button class="btn btn-sm ecosystem-runtime-recovery" data-recovery-id="${escHtml(item.id)}">${escHtml(et('u.recoveryReview'))}</button></div>`).join('');
}

function etaPatchFromForm() {
  const patch = {};
  $('ecosystem-etahen-fields').querySelectorAll('[data-eta-key]').forEach(input => { patch[input.dataset.etaKey] = input.type === 'checkbox' ? (input.checked ? 1 : 0) : Number(input.value); });
  return patch;
}

function renderEtaDiff(result) {
  _ecosystemEtaProposed = result.proposed;
  $('ecosystem-etahen-diff').innerHTML = `${(result.warnings || []).map(warning => `<p class="operations-warning">⚠ ${escHtml(warning)}</p>`).join('')}${result.diff?.length ? result.diff.map(item => `<div class="ecosystem-diff-row ${item.risk}"><strong>${escHtml(item.label)}</strong><code>${escHtml(item.before ?? '—')} → ${escHtml(item.after ?? '—')}</code></div>`).join('') : '<div class="operations-empty-ok">✓ No changes.</div>'}`;
  $('ecosystem-etahen-apply').disabled = !result.diff?.length;
}

async function loadEtaHen() {
  const [config, history] = await Promise.all([window.pork.ecosystemEtaHenGet(), window.pork.ecosystemEtaHenHistory()]);
  _ecosystemEtaHash = config.hash;
  _ecosystemEtaProposed = null;
  $('ecosystem-etahen-raw').value = config.raw;
  const preset = $('ecosystem-etahen-preset');
  preset.innerHTML = '<option value="">No preset</option>' + Object.entries(config.presets || {}).map(([id, value]) => `<option value="${escHtml(id)}">${escHtml(window.t(`ecosystem.preset.${id}`, value.label))}</option>`).join('');
  $('ecosystem-etahen-fields').innerHTML = Object.entries(config.schema || {}).map(([key, definition]) => {
    const value = config.values?.[key] ?? '0';
    return `<label class="ecosystem-config-field ${definition.risk || ''}"><span>${escHtml(definition.label)}${definition.risk ? ` <small>${escHtml(definition.risk)}</small>` : ''}</span>${definition.type === 'bool' ? `<input type="checkbox" data-eta-key="${escHtml(key)}" ${String(value) === '1' ? 'checked' : ''}>` : `<input type="number" data-eta-key="${escHtml(key)}" min="${definition.min}" max="${definition.max}" value="${escHtml(value)}">`}</label>`;
  }).join('');
  $('ecosystem-etahen-history').innerHTML = history.length ? `<h4>Restore points</h4>${history.slice(0, 20).map(item => `<div class="ecosystem-history-row" data-id="${escHtml(item.id)}"><div><strong>${escHtml(item.label)}</strong><span>${ecosystemDate(item.createdAt)} · ${countOf(item.diff?.length || 0, 'change')}</span></div><button class="btn btn-sm ecosystem-etahen-restore">Restore</button></div>`).join('')}` : '<p class="hint">No configuration restore points yet.</p>';
  $('ecosystem-etahen-diff').innerHTML = '<p class="hint">Choose a preset or change known fields, then create a preview.</p>';
  $('ecosystem-etahen-apply').disabled = true;
}

function renderHomebrew(result) {
  const empty = 'homebrew.empty' + (globalThis.chimeraConsoleConnected ? 'Connected' : 'Offline');
  $('ecosystem-homebrew').innerHTML = result.items?.length ? (result.items.some(item => item.kind === 'native-app') ? `<p class="hint ecosystem-homebrew-note">${escHtml(et('homebrew.startOnPs5All'))}</p>` : '') + result.items.map(item => `<article class="ecosystem-homebrew-card" data-id="${escHtml(item.id)}">${item.iconUrl ? `<img src="${escHtml(item.iconUrl)}" alt="">` : '<div class="ecosystem-homebrew-placeholder">HB</div>'}<div><strong>${escHtml(item.name)}</strong><span>${escHtml(et(`apps.where.${item.location}`, item.location))}${item.kind === 'native-app' ? ' · ' + escHtml([et('homebrew.nativeApp'), item.version ? 'v' + item.version : ''].filter(Boolean).join(' · ')) + `<span class="chimera-expert-only"> · ${escHtml(item.titleId || '')}</span>` : `<span class="chimera-expert-only"> · ${escHtml(item.executable)}</span>`}${item.duplicate ? ` · ${escHtml(et('apps.duplicate'))}` : ''}</span><code class="chimera-expert-only">${escHtml(item.path)}</code></div>${item.kind === 'native-app' ? '' : `<button class="btn btn-sm btn-accent ecosystem-homebrew-launch" ${typeof window.pork.ecosystemHomebrewLaunch === 'function' ? '' : 'disabled'} title="${escHtml(typeof window.pork.ecosystemHomebrewLaunch === 'function' ? '' : et('native.serverOnly'))}">${escHtml(et('apps.launch'))}</button>`}</article>`).join('') : '<div class="operations-empty"><strong>' + escHtml(et(empty, '')) + '</strong><span>' + escHtml(et(empty + 'Hint', '')) + '</span></div>';
}

function renderPacbrew(packet) {
  _pacbrewPacket = packet;
  const query = String($('ecosystem-pacbrew-search').value || '').trim().toLowerCase();
  const kind = $('ecosystem-pacbrew-kind').value;
  const filtered = (packet.packages || []).filter(item => (!query || item.name.toLowerCase().includes(query)) && (kind === 'all' || item.kind === kind));
  const counts = Object.fromEntries(['application', 'service', 'library', 'toolchain'].map(type => [type, (packet.packages || []).filter(item => item.kind === type).length]));
  $('ecosystem-pacbrew').innerHTML = `
${packet.warning ? `<div class="operations-warning"><strong>${packet.stale ? 'Cached catalog' : 'Fallback transport active'}</strong><p>${escHtml(packet.warning)}</p></div>` : ''}
<div class="ecosystem-component-summary">
<div><strong>${filtered.length}/${packet.packages?.length || 0}</strong><span>Visible recipes</span></div>
<div><strong>${counts.application || 0}</strong><span>Applications</span></div>
<div><strong>${counts.library || 0}</strong><span>Libraries</span></div>
<div><strong>${counts.service || 0}</strong><span>Services</span></div>
</div>
<p class="hint">Release ${escHtml(packet.release?.tag || 'unknown')} · checked ${ecosystemDate(packet.checkedAt)} · ${escHtml(packet.transport || 'cached')} · recipes are never executed</p>
<div class="ecosystem-cheat-list">${filtered.slice(0, 500).map(item => `<article class="ecosystem-cheat-row" data-pacbrew-name="${escHtml(item.name)}"><div><strong>${escHtml(item.name)}</strong><span>${escHtml(item.kind)} · source ${escHtml(String(item.sourceSha || '').slice(0, 12))}</span></div><div class="ecosystem-inline-actions">${ecosystemStatus('unknown', 'Recipe only')}<button class="btn btn-sm ecosystem-pacbrew-inspect">Inspect metadata</button><button class="btn btn-sm ecosystem-open-upstream" data-url="${escHtml(item.upstream)}">Open recipe</button></div></article>`).join('')}</div>`;
}

function ecosystemNote(id, key, title, detail, safety) {
  const target = $(id);
  if (target) target.innerHTML = `<strong>${escHtml(window.t(`${key}.title`, title))}</strong><span>${escHtml(detail)}. ${escHtml(window.t(`${key}.safety`, safety))}</span>`;
  return target;
}

function renderCommunityHomebrewStatus(matrix, runtime, dumperPlan) {
  const releases = matrix?.releases || {};
  const tracked = [['etaHEN', 'etaHen'], ['websrv', 'websrv'], ['App Dumper', 'appDumper'], ['OnionHEN', 'onionHen'], ['Linux Loader', 'linuxLoader']]
    .map(([name, id]) => releases[id]?.latestReviewedVersion && `${name} ${releases[id].latestReviewedVersion}`).filter(Boolean);
  if (runtime?.providers?.appDumper?.identityVerified) tracked.push(et('community.homebrew.dumperDetected'));
  const target = ecosystemNote('ecosystem-community-homebrew-status', 'ecosystem.community.homebrew', 'Reviewed community stack', tracked.join(' · '),
    'Alternative HENs and mutation-capable tools are never co-loaded or started automatically.');
  const advisory = matrix?.firmwareAdvisories;
  if (target && advisory) target.innerHTML += `<span>${escHtml(et('community.firmwareAdvisory').replace('{through}', advisory.highestPublicChain).replace('{current}', advisory.currentSonyFirmware))}</span>`;
  if (target && dumperPlan) target.innerHTML += `<span>${escHtml(dumperPlan.provider?.identityVerified
    ? et('community.dumper.identified')
    : et('community.dumper.notDetected'))}</span>`;
}

function bindHomebrewLazySections() {
  const loaders = {
    'ecosystem-homebrew-store': () => window.ChimeraProsperoStore?.load(),
    'ecosystem-homebrew-advanced': () => Promise.all([
      window.pork.ecosystemPacbrewCatalog?.().then(renderPacbrew).catch(error => { $('ecosystem-pacbrew').textContent = plainTransportError(error.message); }),
      Promise.all([ecosystemOptional('communityReleaseMatrix'), ecosystemOptional('communityRuntimeProviders')]).then(([matrix, runtime]) => renderCommunityHomebrewStatus(matrix, runtime, null)),
    ]),
  };
  for (const [id, load] of Object.entries(loaders)) {
    const section = $(id); if (!section || section.dataset.lazyBound) continue;
    section.dataset.lazyBound = '1';
    section.addEventListener('toggle', async () => {
      if (!section.open || section.dataset.lazyLoaded || section.dataset.lazyLoading) return;
      section.dataset.lazyLoading = '1';
      try { await load(); section.dataset.lazyLoaded = '1'; }
      catch (error) { showToast(plainTransportError(error.message), 'error'); }
      finally { delete section.dataset.lazyLoading; }
    });
  }
}
async function loadHomebrewRoms() {
  await window.ChimeraModuleLoader.ensureForPage('roms');
  const library = window.ChimeraRomLibrary;
  if (!$('rom-library')) $('ecosystem-homebrew-roms-body').innerHTML = library.markup();
  library.bind();
  await library.load();
}
async function loadPs5Drives() {
  await window.ChimeraModuleLoader.ensureForPage('drives');
  const drives = window.ChimeraPs5Drives;
  if (!$('ps5-drives-root')) $('ecosystem-ps5-drives-body').innerHTML = drives.markup();
  drives.bind();
  await drives.load();
}
async function loadHomebrew() {
  window.ChimeraHomebrewTools?.bind();
  bindHomebrewLazySections();
  for (const [id, method] of [['ecosystem-websrv-discover', 'ecosystemWebsrvDiscover'], ['ecosystem-homebrew-webui', 'ecosystemSourceWebUis']]) {
    $(id).disabled = typeof window.pork[method] !== 'function';
    if ($(id).disabled) $(id).title = et('native.serverOnly');
  }
  await Promise.allSettled([
    window.pork.ecosystemHomebrewList?.().then(renderHomebrew).catch(error => { $('ecosystem-homebrew').textContent = plainTransportError(error.message); }),
  ]);
}

function renderWebsrvDiscovery(result) {
  const services = result.services || [];
  $('ecosystem-websrv-discovery').innerHTML = services.length ? `<div class="ecosystem-discovery"><strong>${countOf(services.length, 'mDNS service')} discovered by websrv</strong><div>${services.map(service => {
    const name = service.name || service.instance || service.hostname || service.host || et('unknownService');
    const detail = [service.type, service.address || service.host, service.port].filter(Boolean).join(' · ');
    return `<span><b>${escHtml(name)}</b>${detail ? ` ${escHtml(detail)}` : ''}</span>`;
  }).join('')}</div></div>` : '<p class="hint">websrv found no mDNS services on the PS5 network.</p>';
}

function renderSources(sources) {
  $('ecosystem-sources').innerHTML = sources.length ? sources.map(source => `<div class="ecosystem-source-row" data-id="${escHtml(source.id)}"><div><strong>${escHtml(source.label)}</strong><span>${escHtml(source.protocol.toUpperCase())} · ${escHtml(source.host)}:${source.port}${escHtml(source.path)} · ${escHtml(source.passwordConfigured ? et('sources.row.password') : et('sources.row.noPassword'))}</span></div><div class="ecosystem-inline-actions"><button class="btn btn-sm ecosystem-source-test">${escHtml(et('sources.row.test'))}</button><button class="btn btn-sm ecosystem-source-edit">${escHtml(et('sources.row.edit'))}</button><button class="btn btn-sm btn-danger ecosystem-source-delete">${escHtml(et('sources.row.remove'))}</button></div></div>`).join('') : `<p class="hint">${escHtml(et('sources.none'))}</p>`;
}

function renderEzRemote(packet) {
  consolePrerequisite(consolePrerequisiteHost($('ezremote-status'), 'ezremote-prerequisite'), 'console', { purpose: 'read' });
  $('ezremote-status').innerHTML = packet.reachable
    ? `<strong>${escHtml(et('sources.send.online'))}${packet.version ? ` · ${escHtml(packet.version)}` : ''}</strong><span>${escHtml(packet.host)}:${packet.port}</span>`
    : `<strong>${escHtml(et('ezremote.offline'))} ${escHtml(packet.host || 'PS5')}:${packet.port || 6701}</strong><span>${escHtml((!/ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH/.test(packet.error || '') && friendlyMessage(packet.error)) || et('ezremote.startHint'))}</span>`;
  const rows = packet.downloads || [];
  $('ezremote-downloads').innerHTML = rows.length ? `<div class="ecosystem-update-list">${rows.slice(0, 100).map(item => `<div class="ecosystem-service-row"><div><strong>${escHtml(item.path || et('sources.send.unknown'))}</strong><span>${ecosystemBytes(item.transferred)} / ${item.size ? ecosystemBytes(item.size) : '?'} · ${item.percent}%</span></div>${ecosystemStatus(item.state === 'success' ? 'online' : item.state === 'failed' ? 'offline' : 'warning', item.state)}</div>`).join('')}</div>` : `<p class="hint">${escHtml(et('sources.send.none'))}</p>`;
}

async function loadSources() {
  const [sources, status] = await Promise.all([window.pork.ecosystemSources(), window.pork.ezRemoteStatus()]);
  renderSources(sources);
  const select = $('ezremote-source'); const selected = select.value;
  select.innerHTML = `<option value="">${escHtml(et('sources.send.choose'))}</option>` + sources.filter(source => source.enabled !== false).map(source => `<option value="${escHtml(source.id)}">${escHtml(source.label)} · ${escHtml(source.protocol.toUpperCase())}</option>`).join('');
  if (sources.some(source => source.id === selected)) select.value = selected;
  renderEzRemote(status);
}

function renderPlugins(result, catalog = []) {
  const summary = `<div class="ecosystem-plan-safety"><strong>${result.items?.length || 0} plugins · ${(result.roots || []).length} available locations</strong><span>Last scan: ${result.scannedAt ? ecosystemDate(result.scannedAt) : 'not yet'}. ${result.skippedUnmountedUsbRoots || 0} unmounted USB locations were skipped without generating errors.</span></div>`;
  const installed = result.items?.length
    ? result.items.map(item => `<div class="ecosystem-plugin-row ${item.duplicate ? 'conflict' : ''}" data-id="${escHtml(item.id)}"><div><strong>${escHtml(item.name)}</strong><span>${escHtml(item.location)} · ${ecosystemBytes(item.size)}${item.duplicate ? ' · duplicate' : ''}${item.effective ? ' · highest active priority' : ''}</span><code>${escHtml(item.path)}</code></div><div class="ecosystem-inline-actions">${ecosystemStatus(item.enabled ? 'compatible' : 'unknown', item.enabled ? 'Enabled' : 'Disabled')}<button class="btn btn-sm ecosystem-plugin-inspect">Inspect</button><button class="btn btn-sm ecosystem-plugin-toggle">${item.enabled ? 'Disable' : 'Enable'}</button></div></div>`).join('')
    : '<div class="operations-empty"><strong>No installed plugins found</strong><span>Choose a reviewed source below or upload a local ELF/PRX through the guarded installer.</span></div>';
  const reviewed = catalog.length
    ? `<section class="ecosystem-component-group"><header><div><h4>Reviewed plugin sources</h4><span>Discovery only · installation remains explicit</span></div></header><div class="ecosystem-component-list">${catalog.map(item => `<article class="ecosystem-component ${item.risk === 'expert' ? 'expert' : ''}"><div><strong>${escHtml(item.name)}</strong><span>${escHtml(item.platform)} · ${escHtml(item.trust)} · ${escHtml(item.release?.tag || 'version unknown')}</span></div><p>${escHtml(item.compatibility?.reason || 'Review the upstream release before installing.')}</p><button class="btn btn-sm ecosystem-open-upstream" data-url="${escHtml(item.release?.url || item.upstream)}">Review upstream</button></article>`).join('')}</div></section>`
    : '<p class="hint">No reviewed plugin sources are present in the component catalog.</p>';
  $('ecosystem-plugins').innerHTML = `${summary}<h4>Installed plugins</h4>${installed}${reviewed}`;
}

async function loadPlugins() {
  const [plugins, components] = await Promise.all([
    window.pork.ecosystemPlugins(),
    window.pork.ecosystemComponents().catch(() => ({ components: [] })),
  ]);
  const catalog = (components.components || []).filter(item => /plugin/i.test(`${item.kind} ${item.name}`));
  renderPlugins(plugins, catalog);
}

function cheatPageButton(offset, direction) {
  return `<button class="btn btn-sm ecosystem-cheat-page" data-offset="${offset ?? ''}" ${offset == null ? 'disabled' : ''}>${escHtml(window.t('common.' + direction))}</button>`;
}

async function loadCheatsV2() {
  const gameContext = consumeGameWorkspaceContext('cheats');
  if (gameContext) { $('ecosystem-cheats-search').value = gameContext; _ecosystemCheatOffset = 0; }
  const request = ++_ecosystemCheatRequest;
  const filters = { query: $('ecosystem-cheats-search').value, platform: $('ecosystem-cheats-platform').value, kind: $('ecosystem-cheats-kind').value, installedOnly: $('ecosystem-cheats-installed').checked, limit: ECOSYSTEM_CHEAT_PAGE_SIZE, offset: _ecosystemCheatOffset };
  const result = await window.pork.ecosystemCheats(filters);
  if (request !== _ecosystemCheatRequest) return;
  _ecosystemCheatOffset = result.offset || 0;
  const first = result.total ? _ecosystemCheatOffset + 1 : 0;
  const last = _ecosystemCheatOffset + result.items.length;
  const c = key => et('cheats.' + key, '');
  const kinds = { exact: ['compatible', 'fitsVersion'], 'title-match': ['compatible', 'fitsGame'], 'version-unknown': ['unknown', 'versionUnknown'], 'version-mismatch': ['warning', 'otherVersion'] };
  const rank = item => (Object.keys(kinds).indexOf(item.compatibility) + 5) % 5;
  const cheatRow = item => {
    const [tone, label] = kinds[item.compatibility] || ['unknown', 'notLocal'];
    return `<div class="ecosystem-cheat-row ${item.conflict ? 'conflict' : ''}" data-key="${escHtml(item.key)}"${tone === 'warning' ? ' data-mismatch="1"' : ''}><div><span>${item.version ? c('madeFor').replace('{version}', escHtml(item.version)) : c('noVersion')}${item.installedVersion ? ` · ${c('yours').replace('{version}', escHtml(item.installedVersion))}` : ''}</span><small>${escHtml(item.kind)} · ${escHtml(item.format.toUpperCase())} · ${escHtml(item.sourceName)}</small></div><div class="ecosystem-inline-actions">${ecosystemStatus(tone, c(label))}<button class="btn btn-sm ecosystem-open-upstream" data-url="${escHtml(item.upstream)}">${c('source')}</button>${item.deployable ? `<button class="btn btn-sm btn-accent ecosystem-cheat-deploy">${c('install')}</button>` : `<span class="hint" title="${escHtml(item.note)}">${c('viewOnly')}</span>`}</div></div>`;
  };
  const games = new Map();
  for (const item of result.items) {
    const id = `${item.gameId || item.title}|${item.platform}`;
    games.set(id, [...(games.get(id) || []), item]);
  }
  const list = result.items.length
    ? `<div class="ecosystem-cheat-list">${[...games.values()].map(items => {
      const [best, ...others] = items.sort((a, b) => rank(a) - rank(b));
      return `<article class="ecosystem-cheat-game"><header><strong>${escHtml(best.installedTitle || best.title)}</strong><span>${escHtml(best.gameId || c('unlinked'))} · ${escHtml(best.platform.toUpperCase())}</span></header>${cheatRow(best)}${others.length ? `<details class="ecosystem-cheat-more"><summary>${c(others.length === 1 ? 'oneMore' : 'more').replace('{count}', others.length)}</summary>${others.map(cheatRow).join('')}</details>` : ''}</article>`;
    }).join('')}</div>`
    : (filters.installedOnly && !filters.query
      ? `<div class="operations-empty"><strong>${et('cheats.noneForMyGames')}</strong><span>${escHtml(et('cheats.myGamesFilterOn'))}</span><button class="btn btn-sm" data-cheats-show-all>${et('cheats.showAll')}</button></div>`
      : '<div class="operations-empty"><strong>No cheats or patches match</strong><span>Adjust the filters or synchronize the reviewed sources to refresh the catalog.</span></div>');
  const compatibility = result.compatibility || {};
  $('ecosystem-cheats').innerHTML = `<div class="ecosystem-page-summary"><p class="hint">${c('summary').replace(/{(.+?)}/g, (_, key) => ({ fit: Number(compatibility.exact || 0) + Number(compatibility.titleMatch || 0), other: Number(compatibility.versionMismatch || 0), first, last, total: result.total, when: escHtml(ecosystemDate(result.syncedAt)) })[key])}</p><div class="ecosystem-inline-actions">${cheatPageButton(result.previousOffset, 'previous')}${cheatPageButton(result.nextOffset, 'next')}</div></div>${(result.errors || []).map(error => `<p class="operations-warning">${escHtml(error.sourceId)}: ${escHtml(error.error)}</p>`).join('')}${list}`;
}

function renderRemoteSaves(result) {
  const groups = new Map();
  for (const save of result.saves || []) { const id = String(save.title_id || 'UNKNOWN'); if (!groups.has(id)) groups.set(id, { titleId: id, title: save.title_name || id, saves: [] }); groups.get(id).saves.push(save); }
  $('ecosystem-remote-saves').innerHTML = groups.size ? [...groups.values()].map(group => `<div class="ecosystem-save-row" data-title-id="${escHtml(group.titleId)}"><div><strong>${escHtml(group.title)}</strong><span>${escHtml(group.titleId)} · ${escHtml(group.saves.length === 1 ? et('saves.countOne') : window.tf('ecosystem.saves.countMany', '{count} saves', { count: group.saves.length }))} · ${group.saves.some(save => save.type === 'ps5') ? 'PS5' : 'PS4'}</span></div><button class="btn btn-sm btn-accent ecosystem-save-snapshot">${escHtml(et('saves.snapshot'))}</button></div>`).join('') : `<p class="hint">${escHtml(et('saves.none'))}</p>`;
}

async function loadSaveVault() {
  const gameContext = consumeGameWorkspaceContext('saves');
  // PS5 off: the page notice says so once.
  const ps5Off = globalThis.chimeraConsoleConnected === false;
  $('ecosystem-save-provider-status').hidden = ps5Off;
  for (const id of ['ecosystem-saves-refresh', 'ecosystem-saves-all']) if ($(id)) $(id).disabled = ps5Off;
  const notScanned = $('ecosystem-remote-saves')?.querySelector('[data-i18n^="ecosystem.saves.serviceRequired"],[data-i18n="ecosystem.saves.turnOnPs5"]');
  if (notScanned) { notScanned.dataset.i18n = ps5Off ? 'ecosystem.saves.turnOnPs5' : 'ecosystem.saves.serviceRequired'; notScanned.textContent = window.t(notScanned.dataset.i18n); }
  if (!ps5Off) ecosystemOptional('platformSaveProvider').then(value => {
    const provider = value?.provider;
    ecosystemNote('ecosystem-save-provider-status', 'ecosystem.community.saves', '', (provider?.identityVerified
      ? window.tf('ecosystem.community.saves.detected', '', { version: provider.reviewedVersion || '' })
      : et('community.saves.notDetected'))
      + (value?.provenanceConflict ? ' · ' + et('community.saves.provenance') : ''), '');
  }, () => {});
  // Restore checks the PS5 too; list first.
  const capabilitiesPromise = ps5Off ? Promise.resolve([{ status: 'fulfilled', value: { automatedRestore: false } }]) : Promise.allSettled([window.pork.ecosystemSaveRestoreCapabilities()]);
  const [vaultResult, gamesResult] = await Promise.allSettled([
    window.pork.ecosystemSaveVault(),
    window.pork.listGames({}),
  ]);
  const allSnapshots = vaultResult.status === 'fulfilled' && Array.isArray(vaultResult.value) ? vaultResult.value : [];
  const snapshots = gameContext ? allSnapshots.filter(item => item.titleId === gameContext) : allSnapshots;
  const gamesById = new Map((gamesResult.status === 'fulfilled' ? gamesResult.value : []).map(game => [game.game_id, game]));
  consolePrerequisite(consolePrerequisiteHost($('ecosystem-saves-all')?.closest('.card')?.querySelector('.card-header')?.nextElementSibling, 'ecosystem-saves-prerequisite'), 'saves', { buttons: [$('ecosystem-saves-all'), $('ecosystem-saves-refresh')], purpose: 'read' });
  const vaultFailure = vaultResult.status === 'rejected'
    ? `<div class="operations-warning"><strong>Local vault unavailable</strong><p>${escHtml(localizedEcosystemError(vaultResult.reason?.message || 'The local snapshot index could not be loaded.'))}</p></div>`
    : '';
  $('ecosystem-save-vault').innerHTML = `${vaultFailure}${gameContext ? `<div class="ecosystem-plan-safety"><strong>${escHtml(window.t('library.workspace.titleContext'))}: ${escHtml(gameContext)}</strong></div>` : ''}${snapshots.length ? snapshots.map(item => {
    const game = gamesById.get(item.titleId);
    const title = game?.prospero_name || game?.title || (window.state?.games || []).find(entry => entry.game_id === item.titleId)?.name || item.titleName || item.title || item.titleId;
    return `<div class="ecosystem-vault-row" data-id="${escHtml(item.id)}" data-title-id="${escHtml(item.titleId)}">${game?.prospero_icon_url ? `<img class="ecosystem-vault-cover" src="${escHtml(game.prospero_icon_url)}" alt="">` : ''}<div><strong>${escHtml(title)}</strong><span>${ecosystemDate(item.createdAt)} · ${ecosystemBytes(item.bytes)}</span><code class="chimera-expert-only">${escHtml(item.titleId)} · ${escHtml(String(item.sha256).slice(0, 18))}…</code></div><div class="ecosystem-inline-actions"><button class="btn btn-sm ecosystem-save-restore" disabled>${escHtml(window.t('saves.restore'))}</button><details class="operations-recovery-more"><summary class="btn btn-sm">${escHtml(window.t('common.more'))}</summary><div><button class="btn btn-sm ecosystem-save-verify">Verify</button><button class="btn btn-sm ecosystem-save-download">Download</button><button class="btn btn-sm btn-danger ecosystem-save-delete">Delete</button></div></details></div></div>`;
  }).join('') : `<div class="operations-empty"><strong>${escHtml(gameContext ? window.t('library.workspace.noSaves') : et('saves.vaultNone'))}</strong>${gameContext ? '' : `<span>${escHtml(et('saves.vaultNoneHint'))}</span>`}</div>`}`;
  const [capabilitiesResult] = await capabilitiesPromise;
  const capabilities = capabilitiesResult.status === 'fulfilled' && capabilitiesResult.value
    ? capabilitiesResult.value
    : { automatedRestore: false, error: capabilitiesResult.reason?.message || 'Restore capabilities could not be verified.' };
  _ecosystemSaveCapabilities = capabilities;
  $('ecosystem-save-restore-safety').innerHTML = capabilities.automatedRestore
    ? `<strong>${escHtml(window.t('saves.restoreAvailable'))}</strong><span>${escHtml(window.t('saves.restoreAvailableDetail'))}</span>`
    : ps5Off ? `<strong>${escHtml(et('saves.restoreWaitsForPs5'))}</strong>`
      : `<strong>${escHtml(window.t('consolePrerequisite.restoreUnproven'))}</strong><span>${escHtml(localizedEcosystemError(capabilities.reason || capabilities.error || et('saves.restoreUnproven')))}</span>`;
  $('ecosystem-save-restore-safety').classList.toggle('is-neutral', !capabilities.automatedRestore);
  for (const button of document.querySelectorAll('#ecosystem-save-vault .ecosystem-save-restore')) button.disabled = !(capabilities.automatedRestore && /^PPSA\d{5}$/.test(button.closest('[data-title-id]')?.dataset.titleId || ''));
}

function renderTimeline(result) {
  const state = result.state || {};
  const options = result.options || {};
  $('ecosystem-timeline-persist').checked = options.enabled === true;
  $('ecosystem-timeline-retention').value = options.retentionDays || 14;
  $('ecosystem-timeline-max').value = options.maxEvents || 5000;
  $('ecosystem-timeline-state').innerHTML = `<p class="hint">${state.connected ? `Connected on port ${state.port} since ${ecosystemDate(state.startedAt)}` : state.error ? `Not connected: ${escHtml(plainTransportError(state.error))}` : 'Not connected.'} · ${result.filtered || 0}/${result.total || 0} events · persistence ${options.enabled ? 'on' : 'off'}</p>`;
  $('ecosystem-timeline-events').innerHTML = (result.events || []).slice().reverse().map(event => `<div class="ecosystem-log-row ${escHtml(event.level)}"><time>${chimeraTime(event.at)}</time><strong>${escHtml(event.source)}</strong><span>${escHtml(event.message)}</span></div>`).join('') || '<p class="hint">No events yet.</p>';
}

function renderGameUpdateJobs(jobs) {
  $('game-updates-jobs').innerHTML = jobs.length ? jobs.map(job => `<div class="ecosystem-update-row" data-id="${escHtml(job.id)}"><div class="ecosystem-update-main"><strong>${escHtml(job.manifest.gameId)} · ${escHtml(job.manifest.filename)}</strong><span>${escHtml(job.status)} · ${Number(job.progress || 0)}% · ${ecosystemBytes(job.bytesDownloaded || job.manifest.originalFileSize)}</span>${job.error ? `<small class="operations-warning">${escHtml(job.error)}</small>` : job.remotePath ? `<code>${escHtml(job.remotePath)}</code>` : job.localPath ? `<code>${escHtml(job.localPath)}</code>` : ''}</div><div class="ecosystem-inline-actions">${ecosystemStatus(job.status === 'completed' ? 'compatible' : job.status === 'failed' ? 'warning' : 'unknown', job.status)}${['queued', 'downloading', 'verifying'].includes(job.status) ? '<button class="btn btn-sm game-update-cancel">Cancel</button>' : ''}${job.status === 'completed' ? '<button class="btn btn-sm game-update-handoff">Create HTTPS link</button><button class="btn btn-sm btn-accent game-update-stage">Stage for PS5</button>' : ''}${!['queued', 'downloading', 'verifying', 'staging'].includes(job.status) ? '<button class="btn btn-sm btn-danger game-update-delete">Delete</button>' : ''}</div></div>`).join('') : `<p class="hint">${escHtml(et('gameUpdates.noJobs'))}</p>`;
}

async function loadGameUpdates() {
  window.ChimeraPatchDl?.load();
  consolePrerequisite(consolePrerequisiteHost($('game-updates-manifest-form'), 'game-updates-prerequisite'), 'library-scan', { buttons: [$('game-updates-auto-inspect')], purpose: 'read' });
  const [catalog, jobs] = await Promise.all([window.pork.gameUpdatesCatalog(), window.pork.gameUpdatesJobs()]);
  const discovered = catalog.games.filter(game => game.discovery?.status === 'available').length;
  const updateStateLabel = state => et(`gameUpdates.state.${state}`, state);
  const evidenceRows = catalog.games.map(game => {
    const locations = (game.locations || []).map(location => {
      const observed = location.observedAt ? chimeraDateTime(location.observedAt) : et('gameUpdates.evidenceUnknown');
      const label = location.volumeLabel || location.location || location.volumeId || et('gameUpdates.locationUnknown');
      return `<small>${escHtml(label)} · ${escHtml(location.version || '?')} · ${escHtml(location.source || 'unknown')} (${escHtml(location.confidence || 'unknown')}) · ${escHtml(observed)} · ${escHtml(updateStateLabel(location.status))}</small>`;
    }).join('');
    return `<div class="ecosystem-service-row"><div><strong>${escHtml(game.title)}</strong><span>${escHtml(game.gameId)} · ${escHtml(game.latestVersion || '?')} · ${escHtml(game.sourceEvidence?.source || 'unknown')}${game.discovery?.reason ? ` · ${escHtml(game.discovery.reason)}` : ''}</span>${locations || `<small>${escHtml(et('gameUpdates.noConfirmedLocations'))}</small>`}</div>${ecosystemStatus(game.updateAvailable ? 'warning' : game.status === 'current' ? 'compatible' : 'unknown', updateStateLabel(game.status))}</div>`;
  }).join('');
  $('game-updates-summary').innerHTML = `<div class="ecosystem-metrics">${[[et('gameUpdates.gameCount'), catalog.stats.total], [et('gameUpdates.officialManifests'), discovered], [et('gameUpdates.available'), catalog.stats.updates]].map(([label, value]) => `<div class="operations-metric"><strong>${escHtml(value)}</strong><span>${escHtml(label)}</span></div>`).join('')}</div><details class="ecosystem-raw-config"><summary>${escHtml(et('gameUpdates.discoveryEvidence'))} · ${catalog.games.length}</summary><div class="ecosystem-update-list">${evidenceRows}</div></details>`;
  $('game-updates-game').innerHTML = `<option value="">${escHtml(et('gameUpdates.selectGame'))}</option>` + catalog.games.map(game => `<option value="${escHtml(game.gameId)}">${escHtml(game.gameId)} · ${escHtml(game.title)} · ${escHtml(game.discovery?.status || 'not checked')}</option>`).join('');
  const updatesContext = consumeGameWorkspaceContext('updates');
  if (updatesContext && catalog.games.some(game => game.gameId === updatesContext.gameId)) $('game-updates-game').value = updatesContext.gameId;
  renderGameUpdateJobs(jobs);
}

function renderGameUpdatePlan(plan) {
  _gameUpdatePlan = plan;
  $('game-updates-plan').innerHTML = `<strong>${escHtml(plan.manifest.gameId)} · ${escHtml(plan.manifest.filename)}</strong><span>${ecosystemBytes(plan.manifest.originalFileSize)} · ${countOf(plan.manifest.pieces.length, 'part')} · free space ${ecosystemBytes(plan.availableBytes)} · ${plan.manifest.packageDigest ? 'complete SHA-256 available' : 'no complete SHA-256 in manifest'}</span><button id="game-updates-download-confirm" class="btn btn-accent" ${plan.enoughSpace ? '' : 'disabled'}>Start verified download</button>`;
  $('game-updates-download-confirm')?.addEventListener('click', async click => { const actionTarget = click.currentTarget;
    if (!await showConfirm('Download this official Sony package to Chimera backup storage? Every part and the complete package will be verified. Nothing is installed on the PS5.')) return;
    try { await ecosystemBusy(actionTarget, () => window.pork.gameUpdatesDownload(plan.token)); _gameUpdatePlan = null; showToast('Game update job started.', 'ok'); await loadGameUpdates(); }
    catch (error) { toastError(error, 10000); }
  });
}

function renderReadonlyFiles(targetId, packet, kind) {
  const rows = packet.roots?.length ? packet.roots : packet.items || [];
  $(targetId).innerHTML = rows.length ? rows.map(item => `<div class="ecosystem-service-row websrv-file-row" data-path="${escHtml(item.path)}" data-directory="${item.isDirectory ? '1' : '0'}"><div><strong><span aria-hidden="true">${item.isDirectory ? '&#128193;' : '&#128196;'}</span> ${escHtml(item.name)}</strong><span>${item.isDirectory ? et('files.folder') : ecosystemBytes(item.size)}${item.mtime ? ` · ${ecosystemDate(item.mtime * 1000)}` : ''}</span></div><button class="btn btn-sm ${item.isDirectory ? 'websrv-file-open' : 'websrv-file-download'}">${item.isDirectory ? 'Open' : 'Download'}</button></div>`).join('') : '<p class="hint">This folder is empty.</p>';
  const pathTarget = kind === 'smb' ? 'websrv-smb-path' : 'websrv-files-path';
  $(pathTarget).innerHTML = `<strong>${escHtml(packet.path || (kind === 'smb' ? 'SMB-root' : '/'))}</strong><span>Read-only · ${countOf(rows.length, 'item')}</span>${packet.parent !== null && packet.parent !== undefined ? `<button class="btn btn-sm ${kind === 'smb' ? 'websrv-smb-back' : 'websrv-files-back'}" data-parent="${escHtml(packet.parent)}">${et('files.up')}</button>` : ''}`;
}

async function loadWebsrvFiles(remotePath = _websrvFsPath) {
  const packet = await window.pork.ecosystemWebsrvFiles(remotePath);
  _websrvFsPath = packet.path;
  renderReadonlyFiles('websrv-files-list', packet, 'fs');
}

async function loadWebsrvSmb(smbPath = _websrvSmbPath) {
  const sourceId = $('websrv-smb-source').value;
  if (!sourceId) return;
  const packet = await window.pork.ecosystemWebsrvSmb(sourceId, smbPath);
  _websrvSmbPath = packet.path;
  renderReadonlyFiles('websrv-smb-list', packet, 'smb');
}

function renderFileProviderStatus(packet, topology) {
  const providers = packet?.providers || [];
  const count = name => Number(topology?.counts?.[name] || 0);
  ecosystemNote('ecosystem-file-provider-status', 'ecosystem.community.files', 'File provider fabric', window.tf('ecosystem.community.files.summary',
    '{online}/{total} reachable · {identified} identified · {internal} internal · {m2} M.2 · {usb} USB · {network} network', {
      online: providers.filter(item => item?.available).length, total: providers.length || 2, identified: providers.filter(item => item?.identityVerified).length,
      internal: count('internal'), m2: count('m2'), usb: count('usb'), network: count('network'),
    }), 'websrv remains the active read-only browser; community provider writes stay gated until their API contract is pinned.');
}

async function loadFilesTab() {
  const [sourcePacket, providers, topology] = await Promise.all([
    window.pork.ecosystemSources(),
    ecosystemOptional('platformFileProviders'),
    ecosystemOptional('storageTopology'),
  ]);
  const sources = sourcePacket.filter(source => source.protocol === 'smb');
  renderFileProviderStatus(providers, topology);
  const select = $('websrv-smb-source'); const selected = select.value;
  select.innerHTML = `<option value="">${escHtml(et('sources.send.choose'))}</option>` + sources.map(source => `<option value="${escHtml(source.id)}">${escHtml(source.label)} · ${escHtml(source.host)}</option>`).join('');
  if (sources.some(source => source.id === selected)) select.value = selected;
  if (!sources.length) {
    $('websrv-smb-path').innerHTML = '<strong>No SMB sources configured</strong><span>Add a reviewed network source before browsing it through the PS5.</span>';
    $('websrv-smb-list').innerHTML = '<div class="operations-empty"><strong>Connect a storage source</strong><span>Sources are managed centrally so arbitrary hosts never appear here.</span><button class="btn btn-accent" data-route="settings/sources">Configure Sources</button></div>';
  }
  await loadWebsrvFiles(_websrvFsPath);
}

async function loadLiveSession() {
  const packet = await window.pork.ecosystemLiveSession();
  $('ecosystem-live-session').innerHTML = packet.online ? `<div class="ecosystem-live-hero"><div><span class="operations-service-dot online"></span><div><strong>Live telemetry available</strong><small>${escHtml(packet.branding || 'ps5debug-NG')} · ${escHtml(packet.host)}:${escHtml(packet.port)} · checked ${ecosystemDate(packet.checkedAt)}</small></div></div>${ecosystemStatus('online', 'Read-only')}</div><div class="ecosystem-metrics ecosystem-live-metrics">${[['Protocol', packet.protocol || '?'], ['Firmware', packet.firmware || '?'], ['Platform', packet.platform === 5 ? 'PS5' : packet.platform || '?']].map(([label, value]) => `<div class="operations-metric"><strong>${escHtml(value)}</strong><span>${escHtml(label)}</span></div>`).join('')}</div><div class="ecosystem-live-game">${packet.foreground ? `<div><span class="ecosystem-section-kicker">Foreground application</span><h3>${escHtml(packet.foreground.game?.title || packet.foreground.titleId)}</h3><p>${escHtml(packet.foreground.titleId)} · v${escHtml(packet.foreground.version || '?')} · PID ${escHtml(packet.foreground.pid)}</p><code>${escHtml(packet.foreground.contentId || packet.foreground.processName)}</code></div>` : '<div><span class="ecosystem-section-kicker">Foreground application</span><h3>No game active</h3><p class="hint">The console service is online and ready to report the next foreground title.</p></div>'}</div><div class="operations-empty-ok">✓ Only five reviewed read-only commands are registered. Memory, attach, kernel, notification and reboot are not exposed.</div>` : `<div class="ecosystem-live-prerequisite"><span class="done">1</span><div><strong>ps5debug-NG 1.3.0 installed</strong><small>Verified official release staged through Payload Manager</small></div><span>2</span><div><strong>Start payload when needed</strong><small>Port ${escHtml(packet.port)} must be reachable</small></div><span>3</span><div><strong>Read session</strong><small>Use the button above to retry</small></div></div><div class="operations-warning"><strong>Live telemetry unavailable</strong><p>${escHtml(packet.error || 'Service offline.')}</p></div>`;
}

function remotePlaySelectedWorker(packet) {
  return (packet.workers || []).find(worker => worker.id === ($('remote-play-worker')?.value || packet.selectedWorkerId)) || null;
}

function remotePlayNeedsWake(packet) {
  const state = packet.lastDiscovery?.state;
  return Boolean(packet.host && packet.registrationKeyConfigured && (!state || state === 'offline' || state === 'standby'));
}

function renderRemotePlay(packet, companion, accountCapabilities = null) {
  _remotePlayPacket = packet;
  const discovery = packet.lastDiscovery || {};
  const workers = packet.workers || [];
  const selectedId = $('remote-play-worker')?.value || packet.selectedWorkerId || '';
  const selected = workers.find(worker => worker.id === selectedId) || workers[0] || null;
  const health = selected?.streamHealth || null;
  const clientName = $('remote-play-client-nickname')?.dataset.dirty === '1'
    ? $('remote-play-client-nickname').value.trim() : packet.clientNickname || discovery.console?.name || '';
  const registered = Boolean(selected?.registeredHosts?.includes(clientName));
  const consoleReady = discovery.state === 'ready';
  const consoleStandby = discovery.state === 'standby';
  const latest = companion?.client?.latest?.version || '';
  const comparison = selected ? companion?.client?.comparison?.[selected.id] || null : null;
  const checks = [
    { label: 'PS5', ok: consoleReady, partial: consoleStandby, value: consoleReady ? _rpT('state.ready') : consoleStandby ? _rpT('state.standby') : discovery.online ? discovery.state : _rpT('state.notDiscovered') },
    { label: _rpT('profile.worker'), ok: selected?.online, value: selected?.online ? _rpT('worker.online', { name: selected.label }) : selected ? _rpT('worker.offline') : _rpT('state.notPaired') },
    { label: 'chiaki-ng', ok: selected?.client?.installed && comparison?.state !== 'outdated', partial: comparison?.state === 'outdated', value: selected?.client?.installed ? `${selected.client.version || _rpT('state.installed')}${selected.client.managed ? ` · ${_rpT('state.managed')}` : ''}${comparison && latest ? ` · ${window.tf(`remotePlay.client.${comparison.state}`, comparison.state, { latest })}` : ''}` : _rpT('state.notFound') },
    { label: _rpT('registration'), ok: registered, value: registered ? clientName : clientName ? _rpT('registrationMissing', { name: clientName }) : _rpT('consoleNameMissing') },
  ];
  $('remote-play-readiness').innerHTML = checks.map(check => `<div class="remote-play-check ${check.ok ? 'ready' : check.partial ? 'standby' : 'blocked'}"><span class="remote-play-check-dot"></span><div><strong>${escHtml(check.label)}</strong><small>${escHtml(check.value)}</small></div></div>`).join('');
  const accountState = provider => provider
    ? `${provider.name || provider.id || 'provider'} · ${provider.installedVersion || provider.latestVersion || provider.state || et('community.account.detected')}`
    : et('community.account.notDetected');
  ecosystemNote('remote-play-account-capabilities', 'ecosystem.community.account', 'Account & device-link diagnostics',
    `OffAct: ${accountState(accountCapabilities?.offlineActivation?.provider)} · LinkDev: ${accountState(accountCapabilities?.remotePlayPairing?.provider)}`,
    'Diagnostics only: Chimera performs no automatic account activation or Remote Play linking.');

  const untouched = id => { const el = $(id); return el && document.activeElement !== el && el.dataset.dirty !== '1'; };
  if (untouched('remote-play-nickname')) $('remote-play-nickname').value = packet.nickname || '';
  if (untouched('remote-play-client-nickname')) $('remote-play-client-nickname').value = clientName;
  if (untouched('remote-play-key')) $('remote-play-key').value = '';
  if (untouched('remote-play-display-mode')) $('remote-play-display-mode').value = packet.displayMode || 'fullscreen';
  if (untouched('remote-play-worker')) $('remote-play-worker').innerHTML = workers.length ? workers.map(worker => `<option value="${escHtml(worker.id)}">${escHtml(worker.label)} · ${escHtml(_rpT(worker.online ? 'worker.on' : 'worker.off'))}</option>`).join('') : `<option value="">${escHtml(_rpT('worker.none'))}</option>`;
  if (untouched('remote-play-worker')) $('remote-play-worker').value = selected?.id || '';
  for (const id of ['remote-play-key', 'remote-play-display-mode', 'remote-play-worker', 'remote-play-nickname', 'remote-play-client-nickname']) {
    const el = $(id);
    if (el && !el.dataset.dirtyBound) { el.dataset.dirtyBound = '1'; el.addEventListener('input', () => { el.dataset.dirty = '1'; }); el.addEventListener('change', () => { el.dataset.dirty = '1'; }); }
  }
  $('remote-play-status').innerHTML = `<strong>${escHtml(packet.registrationKeyConfigured ? _rpT('profile.secured') : _rpT('profile.keyMissing'))}</strong><span>${escHtml(packet.nickname)} · ${escHtml(packet.host || _rpT('profile.noHost'))} · UDP ${packet.port} · ${escHtml(_rpT('profile.sessionPorts'))} ${(packet.sessionPorts || []).join(', ')}</span><span>${escHtml(_rpT('profile.registrationKey'))} ${escHtml(packet.registrationKeyConfigured ? _rpT('profile.keyEncrypted') : _rpT('profile.keyWakeOnly'))}</span>`;

  $('remote-play-workers').innerHTML = workers.length ? workers.map(worker => `<div class="ecosystem-service-row remote-play-worker-row" data-remote-worker-id="${escHtml(worker.id)}"><div><strong>${escHtml(worker.label)}</strong><span>${worker.online ? `${escHtml(worker.hostname || worker.platform || _rpT('profile.worker'))} · ${worker.client?.installed ? `chiaki-ng ${escHtml(worker.client.version || _rpT('state.installed'))}${worker.client.managed ? ` · ${escHtml(_rpT('state.managed'))}` : ''}` : escHtml(_rpT('blocker.clientMissing'))}` : escHtml(worker.enrollmentPending ? _rpT('worker.pending') : _rpT('worker.offline') + (worker.lastSeenAt ? ` · ${_rpT('worker.lastSeen', { date: ecosystemDate(worker.lastSeenAt) })}` : ''))}</span></div><div class="ecosystem-inline-actions">${ecosystemStatus(worker.online ? 'online' : worker.enrollmentPending ? 'unknown' : 'offline', _rpT(worker.online ? 'worker.on' : worker.enrollmentPending ? 'worker.install' : 'worker.off'))}<button class="btn btn-sm btn-danger remote-play-worker-remove" type="button">${escHtml(window.t('common.delete'))}</button></div></div>`).join('') : `<div class="operations-warning"><strong>${escHtml(_rpT('worker.noneTitle'))}</strong><p>${escHtml(_rpT('worker.noneHint'))}</p></div>`;

  const healthLabel = health?.status === 'healthy' ? _rpT('health.healthy') : health?.status === 'degraded' ? _rpT('health.degraded') : _rpT('health.attention');
  const healthTone = health?.status === 'healthy' ? 'online' : health?.status === 'degraded' ? 'error' : 'warning';
  const healthMarkup = health ? `<div class="ecosystem-plan-safety"><strong>${escHtml(_rpT('health.last'))} · ${escHtml(healthLabel)}</strong><span>${escHtml(health.resolution || _rpT('health.noResolution'))} · ${escHtml(health.decoder || _rpT('health.noDecoder'))}${health.rttMs != null ? ` · ${escHtml(_rpT('health.delay', { ms: health.rttMs }))}` : ''} · ${ecosystemDate(health.checkedAt)}</span><span>${escHtml(_rpT('health.counts', { errors: health.packetErrors, duplicates: health.duplicateUnits, drops: health.decoderDrops }))}</span>${ecosystemStatus(healthTone, healthLabel)}</div>` : '';
  $('remote-play-companion').innerHTML = healthMarkup + ((companion.client?.setup || []).length
    ? `<h4>${escHtml(_rpT('setup.title'))}</h4><div class="remote-play-setup-steps">${companion.client.setup.map(system => `<section><strong>${escHtml(system.label)}</strong><ol>${system.steps.map(step => `<li>${escHtml(step)}</li>`).join('')}</ol></section>`).join('')}</div>` : '');

  const jobStatuses = { queued: _rpT('jobs.queued'), dispatched: _rpT('jobs.dispatched'), completed: _rpT('jobs.completed'), failed: _rpT('jobs.failed'), expired: _rpT('jobs.expired'), cancelled: _rpT('jobs.cancelled') };
  $('remote-play-jobs').innerHTML = packet.jobs?.length ? `<div class="ecosystem-update-list">${packet.jobs.map(job => `<div class="ecosystem-service-row"><div><strong>${escHtml(job.action)}</strong><span>${ecosystemDate(job.createdAt)}${job.result?.message ? ` · ${escHtml(job.result.message)}` : job.error ? ` · ${escHtml(job.error)}` : ''}</span></div>${ecosystemStatus(job.status === 'completed' ? 'online' : job.status === 'failed' ? 'error' : job.status === 'expired' ? 'offline' : 'unknown', jobStatuses[job.status] || job.status)}</div>`).join('')}</div>` : `<p class="hint">${escHtml(_rpT('sessions.empty'))}</p>`;

  const blockers = [];
  if (!selected?.online) blockers.push(window.t('remotePlay.blocker.helperOffline'));
  if (!selected?.client?.installed) blockers.push(window.t('remotePlay.blocker.clientMissing'));
  if (!registered) blockers.push(window.t('remotePlay.blocker.notRegistered'));
  const needsWake = remotePlayNeedsWake(packet);
  if (!consoleReady && !needsWake) blockers.push(_rpT('blocker.notReady'));
  const starting = packet.jobs?.some(job => job.workerId === selected?.id && job.action === 'start-session' && ['queued', 'dispatched'].includes(job.status));
  $('remote-play-start-hint').textContent = packet.waking ? _rpT('waking')
    : starting ? _rpT('starting')
    : selected?.session?.active ? _rpT('sessionActive')
    : blockers.length ? _rpT('blocker.prefix', { items: blockers.join(' · ') })
    : _rpT(needsWake ? 'ready.wakeFirst' : 'ready.start');
  const why = (id, reason) => { const button = $(id); button.disabled = Boolean(reason); button.title = reason ? window.t(`remotePlay.reason.${reason}`) : ''; };
  const helper = selected?.online ? '' : 'helperOffline', client = helper || (selected?.client?.installed ? '' : 'clientMissing');
  $('remote-play-start').textContent = _rpT(needsWake ? 'wakeAndStart' : 'start');
  $('remote-play-start').disabled = _remotePlayPending || blockers.length > 0 || packet.waking || starting || selected?.session?.active;
  $('remote-play-start').title = blockers.length ? $('remote-play-start-hint').textContent : '';
  why('remote-play-wake', !packet.host || !packet.registrationKeyConfigured ? 'notLinked' : consoleReady ? 'awake' : '');
  if (_remotePlayPending || packet.waking) $('remote-play-wake').disabled = true;
  why('remote-play-diagnose', helper);
  why('remote-play-open-client', client);
  why('remote-play-install-client', helper || (selected?.client?.installed ? 'clientInstalled' : ''));
  why('remote-play-update-client', client);
  why('remote-play-stop', helper || (selected?.session?.active ? '' : 'noStream'));
}

async function loadRemotePlay({ discover = false, schedule = true } = {}) {
  const sequence = ++_remotePlayRead;
  clearTimeout(_remotePlayPollTimer);
  try {
    if (discover) await window.pork.remotePlayDiscover().catch(() => null);
    const [packet, companion, accountCapabilities] = await Promise.all([
      window.pork.remotePlayStatus(),
      window.pork.remotePlayCompanion(),
      ecosystemOptional('platformAccountCapabilities').catch(() => null),
    ]);
    if (sequence !== _remotePlayRead) return;
    renderRemotePlay(packet, companion, accountCapabilities);
    _remotePlayFailures = 0;
  } catch (error) {
    if (sequence !== _remotePlayRead) return;
    const hint = document.getElementById('remote-play-start-hint');
    if (hint) {
      hint.textContent = _rpT('readinessFailed');
      $('remote-play-readiness').querySelector('.hint')?.remove();
      $('remote-play-start').disabled = $('remote-play-wake').disabled = true;
    }
    if (++_remotePlayFailures === 1) throw error;
  } finally {
    if (sequence === _remotePlayRead && schedule && _ecosystemActiveTab === 'remote-play'
        && document.querySelector('#page-ecosystem.active') && !document.hidden) {
      const interval = document.getElementById('conn-dot')?.classList.contains('red') ? 30_000 : 3_000;
      const delay = Math.min(60_000, interval * 2 ** Math.min(_remotePlayFailures, 8));
      _remotePlayPollTimer = setTimeout(() => {
        if (_ecosystemActiveTab !== 'remote-play' || !document.querySelector('#page-ecosystem.active') || document.hidden) return;
        return loadRemotePlay().catch(toastError);
      }, delay);
    }
  }
}

async function confirmRemotePlay(message, run) {
  if (_remotePlayPending) return;
  _remotePlayPending = true;
  try {
    if (await showConfirm(message)) {
      $('remote-play-start').disabled = $('remote-play-wake').disabled = true;
      await run();
    }
  } catch (error) { toastError(error, 10000); }
  finally {
    _remotePlayPending = false;
    await loadRemotePlay().catch(toastError);
  }
}

async function loadItemzflow() {
  _itemzflowPacket = await window.pork.ecosystemItemzflowStatus();
  const packet = _itemzflowPacket;
  $('itemzflow-summary').innerHTML = `<div class="ecosystem-metrics">${[['Logs', `${packet.health?.available || 0}/${packet.logs?.length || 0}`], ['Errors', packet.health?.errors || 0], ['Warnings', packet.health?.warnings || 0], ['Games', packet.games?.installed || 0], ['Progress', packet.latestProgress?.progress != null ? `${packet.latestProgress.progress}%` : 'None active']].map(([label, value]) => `<div class="operations-metric"><strong>${escHtml(value)}</strong><span>${escHtml(label)}</span></div>`).join('')}</div>${packet.error ? `<p class="operations-warning">${escHtml(localizedEcosystemError(packet.error))}</p>` : `<p class="hint">${packet.lines} lines from ${packet.health?.available || 0} logs · ${ecosystemDate(packet.checkedAt)}</p>`}<div class="ecosystem-update-list">${(packet.logs || []).map(log => `<div class="ecosystem-service-row"><div><strong>${escHtml(log.label)}</strong><span>${escHtml(log.path)} · ${log.lines || 0} lines</span></div>${ecosystemStatus(log.online ? (log.errorCount ? 'warning' : 'online') : 'offline', log.online ? `${log.errorCount || 0} errors · ${log.warningCount || 0} warnings` : 'Not present')}</div>`).join('')}</div>${packet.nfsSources?.length ? `<div class="ecosystem-plan-safety"><strong>NFS profiles</strong><span>${packet.nfsSources.map(source => `${escHtml(source.label)} · ${escHtml(source.host)}:${source.port}${escHtml(source.path)}`).join(' · ')}</span></div>` : ''}`;
  const selected = $('itemzflow-log-select').value;
  $('itemzflow-log-select').innerHTML = '<option value="all">All logs</option>' + (packet.logs || []).map(log => `<option value="${escHtml(log.id)}">${escHtml(log.label)}${log.online ? '' : ' · missing'}</option>`).join('');
  if ((packet.logs || []).some(log => log.id === selected)) $('itemzflow-log-select').value = selected;
  renderItemzflowEvents();
}

function renderItemzflowEvents() {
  if (!_itemzflowPacket) return;
  const source = $('itemzflow-log-select').value;
  const level = $('itemzflow-level').value;
  const jobsOnly = $('itemzflow-jobs-only').checked;
  const pool = jobsOnly ? _itemzflowPacket.events || [] : _itemzflowPacket.recentLogs || [];
  const events = pool.filter(event => (source === 'all' || event.source === source) && (level === 'all' || event.level === level));
  $('itemzflow-events').innerHTML = events.map(event => `<div class="ecosystem-log-row ${escHtml(event.level)}"><strong>${escHtml(event.sourceLabel || event.source)}</strong><span><b>${escHtml(event.type)}</b> · ${escHtml(event.message)}</span>${event.progress != null ? `<code>${event.progress}%</code>` : `<code>${escHtml(event.level)}</code>`}</div>`).join('') || '<p class="hint">No events match these filters.</p>';
}

function timelineVisible() {
  return _ecosystemActiveTab === 'timeline' && Boolean(document.querySelector('#page-ecosystem.active'));
}

function scheduleTimelineRefresh() {
  if (!timelineVisible()) return;
  if (_timelineLoadPromise || _timelineActionsPending) { _timelineReloadPending = true; return; }
  if (_timelineRefreshTimer !== null) return;
  _timelineRefreshTimer = setTimeout(() => {
    _timelineRefreshTimer = null;
    if (timelineVisible()) loadTimeline().catch(toastError);
  }, 250);
}

async function loadTimeline() {
  if (_timelineLoadPromise || _timelineActionsPending) {
    _timelineReloadPending = true;
    return _timelineLoadPromise;
  }
  const search = $('ecosystem-timeline-search')?.value || '';
  const level = $('ecosystem-timeline-level')?.value || '';
  const generation = _timelineGeneration;
  _timelineReloadPending = false;
  _timelineLoadPromise = (async () => {
    const result = await window.pork.ecosystemTimeline({ search, level, limit: 1000 });
    if (timelineVisible() && generation === _timelineGeneration &&
        search === ($('ecosystem-timeline-search')?.value || '') &&
        level === ($('ecosystem-timeline-level')?.value || '')) renderTimeline(result);
  })();
  try { return await _timelineLoadPromise; }
  finally {
    _timelineLoadPromise = null;
    if (_timelineReloadPending) scheduleTimelineRefresh();
  }
}

async function runTimelineAction(action) {
  // Discard reads predating Connect/Stop.
  const generation = ++_timelineGeneration;
  ++_timelineActionsPending;
  clearTimeout(_timelineRefreshTimer); _timelineRefreshTimer = null;
  try {
    const result = await action();
    if (timelineVisible() && generation === _timelineGeneration) renderTimeline(result);
    return result;
  } finally {
    --_timelineActionsPending;
    if (_timelineReloadPending) scheduleTimelineRefresh();
  }
}

let _platformLabState = { artifacts: [], launchPlan: null };
function platformLabText(key, fallback) { return window.t(`platformLab.${key}`, fallback); }

function platformLabError(id, error) {
  const target = $(id);
  if (target) target.innerHTML = `<div class="ecosystem-plan-safety"><strong>${escHtml(platformLabText('unavailable', 'Unavailable'))}</strong><div class="hint">${escHtml(error?.message || String(error))}</div></div>`;
}

function renderPlatformBindings(data) {
  $('platform-bindings').innerHTML = (data.bindings || []).map(binding => `<div class="ecosystem-service-row"><div><strong>${escHtml(binding.label)}</strong><div class="hint">${escHtml(binding.repository)} · ${escHtml(binding.latestTag || platformLabText('notChecked', 'not checked'))} · ${binding.assets?.length || 0} assets</div></div><div class="ecosystem-inline-actions"><span class="status-badge ${binding.state === 'current' ? 'online' : binding.state === 'update-available' ? 'warning' : 'unknown'}">${escHtml(binding.state)}</span>${binding.latestTag ? `<button class="btn btn-sm platform-binding-review" data-id="${escHtml(binding.id)}" data-tag="${escHtml(binding.latestTag)}">${escHtml(platformLabText('review', 'Review'))}</button>` : ''}</div></div>`).join('') || `<p class="hint">${escHtml(platformLabText('empty', 'No results.'))}</p>`;
  const candidates = document.createElement('details');
  const summary = document.createElement('summary'); summary.textContent = platformLabText('candidates'); candidates.append(summary);
  for (const item of data.candidates || []) {
    const row = document.createElement('p'); row.className = 'hint'; row.textContent = `${item.repository} · ${item.tag || item.revision.slice(0, 12)} · ${item.limitation}`; candidates.append(row);
  }
  $('platform-bindings').append(candidates);
}

function renderAutoloader(data) {
  const profiles = [...(data.presets || []), ...(data.profiles || [])];
  _platformLabState.profiles = profiles;
  $('platform-autoloader-profile').innerHTML = profiles.map(profile => `<option value="${escHtml(profile.id)}">${escHtml(profile.name)} · ${escHtml((profile.entrypoints || []).join('/'))}</option>`).join('');
  const selected = profiles[0] || { id: 'custom-profile', name: 'Custom profile', entrypoints: ['y2jb'], titleIds: [], payloads: ['pldmgr.elf'], firmware: null, youtubeVersion: null };
  $('platform-profile-json').value = JSON.stringify(selected, null, 2);
  $('platform-autoloader-output').innerHTML = `<div class="ecosystem-plan-safety">${escHtml(platformLabText('autoloader.safe'))}</div>`;
}

function renderAutoloaderPreview(data) {
  $('platform-autoloader-output').innerHTML = `<div class="ecosystem-service-row"><div><strong>${escHtml(data.profile.name)}</strong><div class="hint">${escHtml(data.directory)} · ${escHtml((data.profile.entrypoints || []).join(', '))}</div></div><span class="status-badge ${data.blocked ? 'warning' : 'unknown'}">${escHtml(data.blocked ? platformLabText('blocked', 'blocked') : platformLabText('previewOnly', 'preview only'))}</span></div><pre class="ecosystem-log">${escHtml(data.autoloadText)}</pre>${(data.compatibility || []).map(item => `<div class="ecosystem-service-row"><div>${escHtml(item.message)}</div><span class="status-badge ${item.state === 'compatible' ? 'online' : item.state === 'blocked' ? 'warning' : 'unknown'}">${escHtml(item.state)}</span></div>`).join('')}${(data.warnings || []).map(warning => `<div class="ecosystem-plan-safety">${escHtml(warning)}</div>`).join('')}`;
}

function discoveryCount(value) { return Array.isArray(value) ? value.length : value && typeof value === 'object' ? Object.keys(value).length : 0; }

function renderPlatformWebsrv(data) {
  $('platform-websrv').innerHTML = `<div class="ecosystem-stat-grid"><div><strong>${discoveryCount(data.mdns)}</strong><span>mDNS</span></div><div><strong>${data.capabilities?.smb ? '✓' : '−'}</strong><span>SMB</span></div><div><strong>${data.capabilities?.filesystem ? '✓' : '−'}</strong><span>Filesystem</span></div></div>${(data.errors || []).map(error => `<div class="hint">${escHtml(error)}</div>`).join('')}${(data.blockedExternal || []).map(item => `<div class="ecosystem-plan-safety">${escHtml(item.capability)}: ${escHtml(item.reason)}</div>`).join('')}<div class="ecosystem-plan-safety">${escHtml(platformLabText('readOnly', 'Read-only discovery'))}</div>`;
}

function renderRemoteIntelligence(data) {
  const workers = data.workers || [];
  $('platform-remote').innerHTML = `<div class="ecosystem-stat-grid"><div><strong>${data.counts?.online || 0}</strong><span>${escHtml(platformLabText('online', 'online'))}</span></div><div><strong>${data.counts?.updates || 0}</strong><span>${escHtml(platformLabText('updates', 'updates'))}</span></div><div><strong>${data.counts?.degraded || 0}</strong><span>${escHtml(platformLabText('attention', 'attention'))}</span></div></div>${workers.map(worker => `<div class="ecosystem-service-row"><div><strong>${escHtml(worker.name || worker.id)}</strong><div class="hint">${escHtml(worker.version || platformLabText('unknownVersion', 'unknown version'))} · ${escHtml((worker.recommendations || []).join(', ') || platformLabText('healthy', 'healthy'))}</div></div><span class="status-badge ${worker.updateState === 'current' ? 'online' : 'warning'}">${escHtml(worker.updateState)}</span></div>`).join('') || `<p class="hint">${escHtml(platformLabText('noWorkers'))}</p>`}`;
}

function renderShadps4Roots(data) {
  $('platform-shadps4-root').innerHTML = `<option value="">${escHtml(platformLabText('selectRoot', 'Select library root'))}</option>${(data.roots || []).map(root => `<option value="${escHtml(root.id)}" ${root.selected ? 'selected' : ''}>${escHtml(root.label)}</option>`).join('')}`;
}

function renderShadps4Scan(data) {
  if (data.status === 'not-configured') { $('platform-shadps4').innerHTML = `<p class="hint">${escHtml(platformLabText('selectRootHint'))}</p>`; return; }
  const entries = [...(data.copies || []), ...(data.archives || [])];
  const coverage = data.coverage?.complete === true ? platformLabText('shadCoverageComplete') : platformLabText('shadCoveragePartial');
  $('platform-shadps4').innerHTML = `<p class="hint" role="status">${escHtml(coverage)}</p><div class="ecosystem-stat-grid"><div><strong>${(data.copies || []).length}</strong><span>${escHtml(platformLabText('copies', 'copies'))}</span></div><div><strong>${(data.archives || []).length}</strong><span>${escHtml(platformLabText('archiveCandidates', 'archive candidates'))}</span></div></div>${entries.slice(0, 50).map(item => `<div class="ecosystem-service-row"><div><strong>${escHtml(item.name || item.titleId)}</strong><div class="hint">${escHtml(item.titleId || '')} · ${escHtml(item.relativePath || item.name)} · ${escHtml(item.version || item.format)}</div>${item.format === 'zarchive-candidate' ? `<small>${escHtml(platformLabText('shadArchiveEvidence'))}</small>` : ''}</div><div class="ecosystem-inline-actions"><span class="status-badge unknown">${escHtml(platformLabText('emulatorCopy', 'emulator copy'))}</span>${item.launchable === true ? `<button class="btn btn-sm platform-shadps4-plan" data-id="${escHtml(item.id)}">${escHtml(platformLabText('launchPlan', 'Launch plan'))}</button>` : `<span class="hint">${escHtml(platformLabText('shadNotLaunchable'))}</span>`}</div></div>`).join('')}<div class="ecosystem-plan-safety">${escHtml(platformLabText('notConsoleInstall'))}</div>`;
}

function renderArtifactRoots(data) {
  const options = `<option value="">${escHtml(platformLabText('selectRoot', 'Select library root'))}</option>${(data.roots || []).map(root => `<option value="${escHtml(root.id)}">${escHtml(root.label)}</option>`).join('')}`;
  $('platform-artifact-root').innerHTML = options;
  $('platform-stage-root').innerHTML = options;
}

function renderArtifacts(data) {
  _platformLabState.artifacts = data.artifacts || [];
  $('platform-artifacts').innerHTML = _platformLabState.artifacts.map(item => `<div class="ecosystem-service-row"><label><input class="platform-artifact-select" type="checkbox" value="${escHtml(item.id)}" ${item.lifecycleState === 'reviewed' ? 'checked' : ''}> <strong>${escHtml(item.fileName)}</strong><div class="hint">${escHtml(item.lifecycleState)} · ${escHtml(item.sha256.slice(0, 16))}…</div></label>${item.lifecycleState === 'hashed' ? `<button class="btn btn-sm platform-artifact-review" data-id="${escHtml(item.id)}" data-sha="${escHtml(item.sha256)}">${escHtml(platformLabText('reviewHash', 'Review hash'))}</button>` : `<span class="status-badge online">${escHtml(item.lifecycleState)}</span>`}</div>`).join('') || `<p class="hint">${escHtml(platformLabText('noArtifacts'))}</p>`;
}

function renderContracts(data) {
  $('platform-contracts').innerHTML = (data.contracts || []).map(item => `<div class="ecosystem-service-row"><div><strong>${escHtml(item.label)}</strong><div class="hint">${escHtml(item.mode)}${item.missing.length ? ` · ${escHtml(item.missing.join(', '))}` : ''}</div></div><span class="status-badge ${item.state === 'ready' ? 'online' : item.state === 'blocked_external' ? 'warning' : 'unknown'}">${escHtml(item.state)}</span></div>`).join('');
}

function renderNotifications(data) {
  $('platform-notifications').innerHTML = (data.items || []).map(item => `<div class="ecosystem-service-row"><div><strong>${escHtml(item.category)}</strong><div class="hint">${escHtml(item.message)}</div></div><span class="status-badge ${item.severity === 'warning' ? 'warning' : 'unknown'}">${escHtml(item.severity)}</span></div>`).join('') || `<p class="hint">${escHtml(platformLabText('noNotifications'))}</p>`;
}

function renderOperations(data) {
  $('platform-operations').innerHTML = (data.jobs || []).slice(0, 10).map(job => `<div class="ecosystem-service-row"><div><strong>${escHtml(job.type)}</strong><div class="hint">${escHtml(job.error || job.updatedAt)}</div></div><span class="status-badge ${job.state === 'completed' ? 'online' : job.state === 'failed' ? 'warning' : 'unknown'}">${escHtml(job.state)} · ${job.progress}%</span></div>`).join('') || `<p class="hint">${escHtml(platformLabText('noOperations'))}</p>`;
}

function renderLaunchRoots(data) {
  $('platform-shadps4-exe-root').innerHTML = `<option value="">${escHtml(platformLabText('selectExecutableRoot'))}</option>${(data.roots || []).map(root => `<option value="${escHtml(root.id)}">${escHtml(root.label)}</option>`).join('')}`;
}

function renderLaunchProbe(data) {
  $('platform-shadps4-launch').innerHTML = `<div class="ecosystem-plan-safety">${data.available ? `${escHtml(data.executableLabel)} · ${escHtml(platformLabText('ready', 'ready'))}` : escHtml(platformLabText('launcherNotConfigured'))} · shell=false</div>`;
}

function renderSearch(data) {
  $('platform-search-results').innerHTML = (data.results || []).map(item => `<div class="ecosystem-service-row"><div><strong>${escHtml(item.title)}</strong><div class="hint">${escHtml(item.kind)} · ${escHtml(item.detail)}</div></div></div>`).join('') || `<p class="hint">${escHtml(platformLabText('empty', 'No results.'))}</p>`;
}

async function loadPlatformLab() {
  const jobs = [
    ['platform-bindings', window.pork.platformBindings(), renderPlatformBindings],
    ['platform-autoloader-output', window.pork.unifiedAutoloaderList(), renderAutoloader],
    ['platform-websrv', window.pork.platformWebsrvDiscover(), renderPlatformWebsrv],
    ['platform-remote', window.pork.remotePlayIntelligence(), renderRemoteIntelligence],
    ['platform-shadps4', window.pork.shadps4Roots(), renderShadps4Roots],
    ['platform-shadps4', window.pork.shadps4Scan(), renderShadps4Scan],
    ['platform-artifacts', window.pork.platformArtifactRoots(), renderArtifactRoots],
    ['platform-artifacts', window.pork.platformArtifacts(), renderArtifacts],
    ['platform-contracts', window.pork.platformContracts(), renderContracts],
    ['platform-notifications', window.pork.platformNotifications(), renderNotifications],
    ['platform-operations', window.pork.platformOperations(), renderOperations],
    ['platform-shadps4-launch', window.pork.shadps4LaunchRoots(), renderLaunchRoots],
    ['platform-shadps4-launch', window.pork.shadps4LaunchProbe(), renderLaunchProbe],
  ];
  const results = await Promise.allSettled(jobs.map(job => job[1]));
  results.forEach((result, index) => result.status === 'fulfilled' ? jobs[index][2](result.value) : platformLabError(jobs[index][0], result.reason));
}

async function loadEcosystemTab(tab) {
  _ecosystemActiveTab = tab;
  if (tab === 'overview') return loadEcosystemOverview();
  if (tab === 'components') return loadEcosystemComponents();
  if (tab === 'updates') return loadEcosystemUpdates();
  if (tab === 'game-updates') return loadGameUpdates();
  if (tab === 'etahen') return loadEtaHen();
  if (tab === 'live') return loadLiveSession();
  if (tab === 'remote-play') return loadRemotePlay({ discover: !_remotePlayPacket });
  if (tab === 'files') return loadFilesTab();
  if (tab === 'homebrew') return loadHomebrew();
  if (tab === 'roms') return loadHomebrewRoms();
  if (tab === 'drives') return loadPs5Drives();
  if (tab === 'sources') return loadSources();
  if (tab === 'plugins') return loadPlugins();
  if (tab === 'cheats') return loadCheatsV2();
  if (tab === 'saves') return loadSaveVault();
  if (tab === 'itemzflow') return loadItemzflow();
  if (tab === 'platform-lab') return loadPlatformLab();
  if (tab === 'timeline') return loadTimeline();
}

function selectEcosystemPanel(tab) {
  _ecosystemActiveTab = tab;
  document.querySelectorAll('.ecosystem-tab').forEach(button => {
    const active = button.dataset.ecosystemTab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll('.ecosystem-panel').forEach(panel => { const active = panel.dataset.ecosystemPanel === tab; panel.classList.toggle('active', active); panel.hidden = !active; });
}

function activateEcosystemTab(tab) {
  loadEcosystem({ tab }).catch(toastError);
}

function navigateEcosystemTab(tab) {
  const route = window.ChimeraNavigationContract?.routes?.find(item => item.page === 'ecosystem' && item.tab === tab);
  if (route && typeof window.chimeraNavigate === 'function') return window.chimeraNavigate(route.id);
  return activateEcosystemTab(tab);
}

function bindEcosystemEvents() {
  window.ChimeraNativeHomebrew?.bind();
  window.ChimeraProsperoStore?.bind();
  if (!window.pork.ecosystemOverview) document.querySelectorAll('.ecosystem-tab').forEach(button => {
    if (!['overview', 'components', 'homebrew'].includes(button.dataset.ecosystemTab)) { button.disabled = true; button.title = et('native.serverOnly'); }
  });
  document.querySelectorAll('.ecosystem-tab').forEach(button => button.addEventListener('click', () => navigateEcosystemTab(button.dataset.ecosystemTab)));
  ecosystemAction('ecosystem-refresh', () => loadEcosystemTab(_ecosystemActiveTab));
  ecosystemAction('ecosystem-health-run', async () => {
    await window.pork.ecosystemHealthRun(true);
    await loadEcosystemOverview();
    showToast('Deep console health scan completed.', 'ok');
  }, 9000);
  $('ecosystem-overview').addEventListener('click', async event => {
    const alert = event.target.closest('.ecosystem-alert');
    if (!alert) return;
    try {
      if (event.target.closest('.ecosystem-alert-ack')) {
        await ecosystemBusy(event.target.closest('button'), () => window.pork.ecosystemHealthAcknowledge(alert.dataset.id));
        await loadEcosystemOverview();
      }
    } catch (error) { toastError(error); }
  });
  $('ecosystem-overview').addEventListener('change', async event => {
    if (event.target.id !== 'ecosystem-health-notifications') return;
    try {
      const packet = await window.pork.ecosystemHealthOptions(event.target.checked);
      event.target.checked = Boolean(packet.notificationsEnabled);
      showToast(packet.notificationsEnabled ? 'Health notifications enabled.' : 'Health notifications disabled.', 'ok');
    } catch (error) { event.target.checked = !event.target.checked; toastError(error); }
  });
  ecosystemAction('ecosystem-components-refresh', async () => { await window.pork.ecosystemRefreshComponents(true); await loadEcosystemComponents(); showToast(et('u.sourcesDone'), 'ok'); });
  $('ecosystem-components-search').addEventListener('input', renderEcosystemComponents);
  $('ecosystem-components-platform').addEventListener('change', renderEcosystemComponents);
  $('ecosystem-components-risk').addEventListener('change', renderEcosystemComponents);
  $('ecosystem-components').addEventListener('click', event => { const button = event.target.closest('.ecosystem-open-upstream'); if (button) window.pork.openShell(button.dataset.url); });
  $('ecosystem-update-plan').addEventListener('click', event => { if (event.target.closest('[data-ecosystem-retry]')) loadEcosystemUpdates(); });
  $('ecosystem-update-plan').addEventListener('change', async event => { if (!event.target.classList.contains('ecosystem-release-channel')) return; const row = event.target.closest('[data-id]'); try { await window.pork.ecosystemReleaseChannel({ componentId: row.dataset.id, channel: event.target.value }); await loadEcosystemUpdates(); } catch (error) { showToast(error.message, 'error'); } });
  ecosystemAction('ecosystem-updates-refresh', async () => {
    const result = await window.pork.ecosystemUpdatesRefresh();
    await loadEcosystemUpdates();
    showToast(et('updates.synced').replace('{count}', result.stats?.total || 0), result.blocked ? 'info' : 'ok', 9000);
  }, 9000);
  ecosystemAction('ecosystem-watchdog-refresh', loadEcosystemUpdates, 10000);
  ecosystemAction('ecosystem-manager-refresh', async () => { await window.pork.ecosystemPayloadRefresh(); await loadEcosystemUpdates(); showToast(et('u.sourcesDone'), 'ok'); }, 10000);
  $('ecosystem-runtime-updates').addEventListener('click', async event => {
    const recoveryButton = event.target.closest('.ecosystem-runtime-recovery, .ecosystem-runtime-capture');
    if (recoveryButton) {
      try {
        await ecosystemBusy(recoveryButton, async () => {
          if (recoveryButton.classList.contains('ecosystem-runtime-capture')) {
            await window.pork.ecosystemPayloadRecoveryCapture({ filename: $('ecosystem-runtime-backup-file').value, expectedContext: JSON.parse(recoveryButton.dataset.context) });
            return showToast(et('u.recoveryCaptured'), 'ok', 10000);
          }
          const plan = await window.pork.ecosystemPayloadRecoveryPlan({ id: recoveryButton.dataset.recoveryId });
          const message = et('u.recoveryWarning').replace('{filename}', plan.filename).replace('{hash}', plan.manifestSha256.match(/.{1,8}/g).join(' '));
          const phrase = await showExactConfirmation(message, plan.phrase);
          if (!phrase) return;
          await window.pork.ecosystemPayloadRecoveryRestore({ token: plan.token, phrase });
          showToast(et('u.recoveryRestored'), 'ok', 10000);
        });
        await loadEcosystemUpdates();
      } catch (error) { toastError(error, 10000); }
      return;
    }
    const pairButton = event.target.closest('.chimera-sentinel-pair');
    if (pairButton) {
      const confirmation = await showExactConfirmation(et('sentinel.pairWarning'), 'PAIR SENTINEL');
      if (!confirmation) return;
      try {
        await ecosystemBusy(pairButton, () => window.pork.chimeraSentinelPair({ confirmation, rotate: false }));
        showToast('Sentinel 0.2 paired. The console keeps the key only until the payload stops.', 'ok', 10000);
        await loadEcosystemUpdates();
      } catch (error) { toastError(error, 10000); }
      return;
    }
    const button = event.target.closest('.ecosystem-runtime-install');
    const row = event.target.closest('[data-runtime-filename]');
    if (!button || !row) return;
    const required = `UPDATE ${row.dataset.runtimeFilename}`;
    const confirmation = await showExactConfirmation(et('u.installConfirm').replace('{filename}', row.dataset.runtimeFilename), required);
    if (!confirmation) return;
    try {
      const result = await ecosystemBusy(button, () => window.pork.ecosystemPayloadInstall({ filename: row.dataset.runtimeFilename, sourceId: row.dataset.runtimeSource, expectedContext: JSON.parse(row.dataset.runtimeContext), confirmation }));
      showToast(et('u.installVerified').replace('{filename}', result.filename), 'ok', 10000);
      await loadEcosystemUpdates();
    } catch (error) { toastError(error, 10000); }
  });
  $('ecosystem-supply-policy').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await ecosystemBusy(event.submitter, () => window.pork.ecosystemSupplyPolicySave({ officialSourcesOnly: $('ecosystem-supply-official').checked, requireHttps: $('ecosystem-supply-https').checked, requirePublishedHashForExecution: $('ecosystem-supply-hash').checked }));
      showToast('Payload trust policy saved. Automatic execution remains disabled.', 'ok');
    } catch (error) { toastError(error); }
  });
  ecosystemAction('ecosystem-supply-audit', async () => {
    const report = await window.pork.ecosystemSupplyAudit();
    const blocked = report.assets.filter(asset => asset.downloaded && asset.issues.length);
    $('ecosystem-supply-report').innerHTML = `<strong>${report.stats.verified} verified · ${report.stats.blocked} blocked</strong><span>${report.stats.assets} release assets from ${report.stats.sources} sources · checked ${ecosystemDate(report.checkedAt)}</span>${blocked.length ? `<div>${blocked.slice(0, 30).map(asset => `<p class="operations-warning"><strong>${escHtml(asset.source)} · ${escHtml(asset.name)}</strong> — ${asset.issues.map(escHtml).join(' ')}</p>`).join('')}</div>` : '<div class="operations-empty-ok">✓ Every downloaded payload satisfies the active policy.</div>'}`;
    showToast(`Payload Vault: ${report.stats.verified} verified, ${report.stats.blocked} blocked.`, report.stats.blocked ? 'info' : 'ok', 10000);
  }, 10000);
  $('ecosystem-repository-copy').addEventListener('click', async () => {
    const input = $('ecosystem-repository-url');
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
      await navigator.clipboard.writeText(input.value);
      showToast('Payload Manager source URL copied.', 'ok');
    } catch (_) {
      input.focus(); input.select(); input.setSelectionRange(0, input.value.length);
      const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
      showToast(copied ? 'Payload Manager source URL copied.' : 'The URL is selected; copy it with Ctrl+C.', copied ? 'ok' : 'info');
    }
  });
  $('ecosystem-payload-manager-open').addEventListener('click', () => navigate('jailbreak'));
  $('game-updates-manifest-form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const plan = await ecosystemBusy(event.submitter, () => window.pork.gameUpdatesAutoInspect($('game-updates-game').value, true));
      renderGameUpdatePlan(plan);
    } catch (error) { _gameUpdatePlan = null; $('game-updates-plan').innerHTML = `<strong>Manifest afgekeurd</strong><span>${escHtml(plainTransportError(error.message))}</span>`; toastError(error, 10000); }
  });
  $('game-updates-manual-inspect').addEventListener('click', async event => { const actionTarget = event.currentTarget;
    try {
      const url = $('game-updates-manifest-url').value.trim();
      if (!url) throw new Error('Paste an official Sony JSON manifest URL first.');
      renderGameUpdatePlan(await ecosystemBusy(actionTarget, () => window.pork.gameUpdatesInspect(url, $('game-updates-game').value)));
    } catch (error) { _gameUpdatePlan = null; $('game-updates-plan').innerHTML = `<strong>Manifest rejected</strong><span>${escHtml(plainTransportError(error.message))}</span>`; }
  });
  $('game-updates-scan-all').addEventListener('click', async event => { const actionTarget = event.currentTarget;
    try {
      const result = await ecosystemBusy(actionTarget, () => window.pork.gameUpdatesRefreshAll());
      showToast(`${result.available}/${result.total} official manifests available.`, result.failed ? 'info' : 'ok', 9000);
      await loadGameUpdates();
    } catch (error) { toastError(error, 10000); }
  });
  ecosystemAction('game-updates-refresh', loadGameUpdates);
  $('game-updates-jobs').addEventListener('click', async event => {
    const row = event.target.closest('.ecosystem-update-row'); const button = event.target.closest('button');
    if (!row || !button) return;
    try {
      if (button.classList.contains('game-update-cancel') && await showConfirm('Cancel this download and remove the incomplete file?')) await window.pork.gameUpdatesCancel(row.dataset.id);
      if (button.classList.contains('game-update-stage')) {
        if (!await showConfirm('Copy the fully verified package to /data/chimera-updates on the PS5? This installs or starts nothing.')) return;
        const result = await ecosystemBusy(button, () => window.pork.gameUpdatesStage(row.dataset.id));
        showToast(`Package verified and copied to ${result.remotePath}; installation was not performed.`, 'ok', 12000);
      }
      if (button.classList.contains('game-update-handoff')) {
        const result = await ecosystemBusy(button, () => window.pork.gameUpdatesHttpsHandoff(row.dataset.id));
        await navigator.clipboard.writeText(result.url);
        showToast('Temporary verified HTTPS package URL copied; it expires in 30 minutes.', 'ok', 10000);
      }
      if (button.classList.contains('game-update-delete') && await showExactConfirmation('Permanently delete this job and local package file?', 'DELETE')) await window.pork.gameUpdatesDelete(row.dataset.id);
      await loadGameUpdates();
    } catch (error) { toastError(error, 10000); }
  });
  $('ecosystem-update-plan').addEventListener('click', async event => {
    const row = event.target.closest('.ecosystem-update-row');
    if (!row) return;
    const button = event.target.closest('button');
    try {
      if (button?.classList.contains('ecosystem-source-refresh')) {
        await ecosystemBusy(button, () => window.pork.ecosystemRefreshComponents({ force: true, componentId: row.dataset.id }));
        await loadEcosystemUpdates();
      }
      if (button?.classList.contains('ecosystem-version-save')) {
        const version = row.querySelector('.ecosystem-version-input').value.trim();
        await ecosystemBusy(button, () => window.pork.ecosystemTrackVersion(row.dataset.id, version));
        await loadEcosystemUpdates();
        showToast(window.t(version ? 'ecosystem.payloadEvidence.manualSaved' : 'ecosystem.payloadEvidence.manualCleared', version ? 'Manual override saved.' : 'Manual tracking cleared.'), 'ok');
      }
      if (button?.classList.contains('ecosystem-follow-automatic')) {
        await ecosystemBusy(button, () => window.pork.ecosystemFollowAutomatic(row.dataset.id));
        await loadEcosystemUpdates();
        showToast(et('payloadEvidence.automaticSaved'), 'ok');
      }
      if (button?.classList.contains('ecosystem-update-prepare')) {
        const asset = row.querySelector('.ecosystem-asset-select')?.value;
        if (!await showConfirm('This only downloads the selected official release asset to Chimera and verifies available checksums. Nothing executes on the PS5. Continue?')) return;
        const result = await ecosystemBusy(button, () => window.pork.ecosystemUpdatePrepare({ componentId: row.dataset.id, assetName: asset, releaseTag: row.dataset.releaseTag || undefined, channel: row.dataset.channel || undefined }));
        await loadEcosystemUpdates();
        showToast(`${et('u.prepared')}: ${result.file?.name || result.asset?.name || asset}${result.file?.verified || result.verified ? ` · ${et('u.checked')}` : ''}`, result.file?.verified || result.verified ? 'ok' : 'info', 9000);
      }
    } catch (error) { toastError(error, 9000); }
  });
  ecosystemAction('ecosystem-etahen-reload', loadEtaHen);
  ecosystemAction('ecosystem-etahen-preview', async () => renderEtaDiff(await window.pork.ecosystemEtaHenPreview({ raw: $('ecosystem-etahen-raw').value, preset: $('ecosystem-etahen-preset').value || null, patch: etaPatchFromForm() })));
  $('ecosystem-etahen-apply').addEventListener('click', async event => { const actionTarget = event.currentTarget;
    if (!_ecosystemEtaProposed || !await showExactConfirmation('Apply this etaHEN configuration? Chimera creates a restore point first and verifies the upload.', 'PAS ETAHEN TOE')) return;
    try { await ecosystemBusy(actionTarget, () => window.pork.ecosystemEtaHenApply({ proposed: _ecosystemEtaProposed, expectedHash: _ecosystemEtaHash, label: $('ecosystem-etahen-preset').selectedOptions[0]?.textContent || 'Manual change' }, 'PAS ETAHEN TOE')); showToast('etaHEN configuration applied safely.', 'ok'); await loadEtaHen(); } catch (error) { toastError(error, 9000); }
  });
  $('ecosystem-etahen-history').addEventListener('click', async event => { const row = event.target.closest('.ecosystem-history-row'); if (!row || !event.target.closest('.ecosystem-etahen-restore') || !await showExactConfirmation('Restore this etaHEN restore point?', 'HERSTEL')) return; try { await ecosystemBusy(event.target.closest('button'), () => window.pork.ecosystemEtaHenRestore(row.dataset.id)); showToast('etaHEN configuration restored.', 'ok'); await loadEtaHen(); } catch (error) { toastError(error); } });
  ecosystemAction('ecosystem-live-refresh', loadLiveSession);
  $('remote-play-profile').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await ecosystemBusy(event.submitter, () => window.pork.remotePlaySave({ nickname: $('remote-play-nickname').value, clientNickname: $('remote-play-client-nickname').value, workerId: $('remote-play-worker').value, displayMode: $('remote-play-display-mode').value, registrationKey: $('remote-play-key').value || undefined }));
      $('remote-play-key').value = '';
      for (const id of ['remote-play-key', 'remote-play-display-mode', 'remote-play-worker', 'remote-play-nickname', 'remote-play-client-nickname']) delete $(id)?.dataset.dirty;
      showToast(_rpT('toast.saved'), 'ok');
      await loadRemotePlay();
    } catch (error) { toastError(error, 10000); }
  });
  $('remote-play-worker').addEventListener('change', () => { if (_remotePlayPacket) loadRemotePlay().catch(toastError); });
  ecosystemAction('remote-play-refresh', () => loadRemotePlay({ schedule: true }));
  ecosystemAction('remote-play-discover', async () => { const result = await window.pork.remotePlayDiscover(); await loadRemotePlay(); showToast(result.online ? _rpT(result.state === 'ready' ? 'toast.foundReady' : result.state === 'standby' ? 'toast.foundStandby' : 'toast.found', { name: result.console?.name || 'PS5', state: result.state }) : _rpT('toast.notFound'), result.online ? 'ok' : 'error'); });
  $('remote-play-wake').addEventListener('click', () => {
    const targetId = _remotePlayPacket?.targetId;
    if (!targetId) return;
    return confirmRemotePlay(_rpT('wakeConfirm'), async () => {
      const result = await window.pork.remotePlayWake(targetId);
      showToast(_rpT(result.ready ? (result.alreadyReady ? 'toast.alreadyAwake' : 'toast.awake') : 'toast.wakeSlow'), result.ready ? 'ok' : 'error', 10000);
    });
  });
  $('remote-play-start').addEventListener('click', () => {
    const worker = remotePlaySelectedWorker(_remotePlayPacket || {});
    const targetId = _remotePlayPacket?.targetId;
    const wakeIfNeeded = Boolean(_remotePlayPacket?.registrationKeyConfigured);
    const clientNickname = $('remote-play-client-nickname').value.trim();
    const displayMode = $('remote-play-display-mode').value;
    if (!worker || !targetId) return;
    return confirmRemotePlay(et(wakeIfNeeded ? 'remotePlay.wakeAndOpen' : 'remotePlay.open').replace('{worker}', worker.label), async () => {
      const result = await window.pork.remotePlayStart({ targetId, workerId: worker.id, clientNickname, displayMode, wakeIfNeeded });
      showToast(et('remotePlay.ready').replace('{job}', result.job.id.slice(0, 8)).replace('{worker}', worker.label), 'ok', 9000);
    });
  });
  $('remote-play-worker-package-form').addEventListener('submit', async event => {
    event.preventDefault();
    try { await ecosystemBusy(event.submitter, () => window.pork.remotePlayWorkerPackage({ label: $('remote-play-worker-label').value.trim(), serverOrigin: window.location.origin })); showToast(_rpT('toast.package'), 'ok', 10000); await loadRemotePlay(); }
    catch (error) { toastError(error, 10000); }
  });
  $('remote-play-workers').addEventListener('click', async event => {
    const row = event.target.closest('[data-remote-worker-id]');
    if (!row || !event.target.closest('.remote-play-worker-remove') || !await showExactConfirmation(_rpT('removeConfirm'), 'VERWIJDER')) return;
    try { await ecosystemBusy(event.target.closest('button'), () => window.pork.remotePlayWorkerRemove(row.dataset.remoteWorkerId)); showToast(_rpT('toast.removed'), 'ok'); await loadRemotePlay(); } catch (error) { toastError(error); }
  });
  const runWorkerAction = async (button, action, phrase = null) => {
    const worker = remotePlaySelectedWorker(_remotePlayPacket || {});
    if (!worker) return showToast(_rpT('toast.pickHelper'), 'error');
    if (phrase && !await showExactConfirmation(et('remotePlay.fixedAction').replace('{worker}', worker.label), phrase)) return;
    try { const job = await ecosystemBusy(button, () => window.pork.remotePlayWorkerAction({ workerId: worker.id, action, confirmation: phrase || undefined })); showToast(_rpT('toast.queued', { action, job: job.id.slice(0, 8) }), 'ok', 9000); await loadRemotePlay(); } catch (error) { toastError(error, 12000); }
  };
  $('remote-play-diagnose').addEventListener('click', event => runWorkerAction(event.currentTarget, 'diagnose'));
  $('remote-play-open-client').addEventListener('click', event => runWorkerAction(event.currentTarget, 'open-client', 'OPEN CHIAKI'));
  $('remote-play-install-client').addEventListener('click', event => runWorkerAction(event.currentTarget, 'install-client', 'INSTALL CHIAKI'));
  $('remote-play-update-client').addEventListener('click', event => runWorkerAction(event.currentTarget, 'update-client', 'UPDATE CHIAKI'));
  $('remote-play-stop').addEventListener('click', event => runWorkerAction(event.currentTarget, 'stop-session', 'STOP REMOTE PLAY'));
  ecosystemAction('remote-play-profile-export', () => window.pork.remotePlayProfileExport());
  $('remote-play-upstream').addEventListener('click', () => window.pork.openShell('https://streetpea.github.io/chiaki-ng/setup/configuration/'));
  ecosystemAction('websrv-files-root', () => loadWebsrvFiles('/'));
  $('websrv-files-path').addEventListener('click', event => { const button = event.target.closest('.websrv-files-back'); if (button) loadWebsrvFiles(button.dataset.parent).catch(toastError); });
  $('websrv-files-list').addEventListener('click', async event => { const row = event.target.closest('.websrv-file-row'); if (!row) return; try { if (event.target.closest('.websrv-file-open')) await loadWebsrvFiles(row.dataset.path); if (event.target.closest('.websrv-file-download')) await ecosystemBusy(event.target.closest('button'), () => window.pork.ecosystemWebsrvDownload(row.dataset.path)); } catch (error) { toastError(error, 10000); } });
  $('websrv-smb-source').addEventListener('change', () => { _websrvSmbPath = ''; if ($('websrv-smb-source').value) loadWebsrvSmb('').catch(toastError); else { $('websrv-smb-list').innerHTML = '<p class="hint">Choose a saved SMB source.</p>'; $('websrv-smb-path').innerHTML = ''; } });
  $('websrv-smb-path').addEventListener('click', event => { const button = event.target.closest('.websrv-smb-back'); if (button) loadWebsrvSmb(button.dataset.parent).catch(toastError); });
  $('websrv-smb-list').addEventListener('click', async event => { const row = event.target.closest('.websrv-file-row'); if (!row) return; try { if (event.target.closest('.websrv-file-open')) await loadWebsrvSmb(row.dataset.path); if (event.target.closest('.websrv-file-download')) await ecosystemBusy(event.target.closest('button'), () => window.pork.ecosystemWebsrvSmbDownload($('websrv-smb-source').value, row.dataset.path)); } catch (error) { toastError(error, 10000); } });
  ecosystemAction('ecosystem-homebrew-scan', async () => renderHomebrew(await window.pork.ecosystemHomebrewScan()));
  ecosystemAction('ecosystem-websrv-discover', async () => {
    const result = await window.pork.ecosystemWebsrvDiscover();
    renderWebsrvDiscovery(result);
    showToast(`${countOf(result.services?.length || 0, 'mDNS service')} found.`, 'ok');
  });
  $('ecosystem-homebrew-webui').addEventListener('click', async () => { try { const urls = await window.pork.ecosystemSourceWebUis(); window.pork.openShell(urls.websrv); } catch (error) { toastError(error); } });
  $('ecosystem-homebrew').addEventListener('click', async event => { const row = event.target.closest('.ecosystem-homebrew-card'); if (!row || !event.target.closest('.ecosystem-homebrew-launch')) return; const name = row.querySelector('strong')?.textContent || ''; if (!await showExactConfirmation(et('apps.launchConfirm').replace('{name}', name), 'START HOMEBREW')) return; try { await ecosystemBusy(event.target.closest('button'), () => window.pork.ecosystemHomebrewLaunch(row.dataset.id, 'START HOMEBREW')); showToast(et('apps.launched'), 'ok'); } catch (error) { toastError(error); } });
  ecosystemAction('ecosystem-pacbrew-refresh', async () => renderPacbrew(await window.pork.ecosystemPacbrewRefresh()));
  $('ecosystem-pacbrew-search').addEventListener('input', () => { if (_pacbrewPacket) renderPacbrew(_pacbrewPacket); });
  $('ecosystem-pacbrew-kind').addEventListener('change', () => { if (_pacbrewPacket) renderPacbrew(_pacbrewPacket); });
  $('ecosystem-pacbrew').addEventListener('click', async event => {
    const upstream = event.target.closest('.ecosystem-open-upstream');
    if (upstream) { window.pork.openShell(upstream.dataset.url); return; }
    const button = event.target.closest('.ecosystem-pacbrew-inspect');
    const row = event.target.closest('[data-pacbrew-name]');
    if (!button || !row) return;
    try {
      const item = await ecosystemBusy(button, () => window.pork.ecosystemPacbrewPackage(row.dataset.pacbrewName));
      $('ecosystem-pacbrew-detail').innerHTML = `<div class="ecosystem-plan-safety"><strong>${escHtml(item.pkgname || item.name)} · ${escHtml(item.version || 'git')}</strong><span>${escHtml(item.description || 'No description in PKGBUILD.')}</span><span>Runtime: ${(item.dependencies || []).map(escHtml).join(', ') || 'none'} · build: ${(item.buildDependencies || []).map(escHtml).join(', ') || 'none'} · license: ${(item.licenses || []).map(escHtml).join(', ') || 'unknown'}</span><span>Recipe ${escHtml(String(item.sourceSha || '').slice(0, 12))} was parsed as text only; nothing was executed.</span></div>`;
    } catch (error) { toastError(error, 10000); }
  });
  $('ecosystem-source-form').addEventListener('submit', async event => { event.preventDefault(); const button = event.submitter; try { const sources = await ecosystemBusy(button, () => window.pork.ecosystemSourceSave({ id: $('ecosystem-source-id').value || undefined, label: $('ecosystem-source-label').value, protocol: $('ecosystem-source-protocol').value, host: $('ecosystem-source-host').value, port: $('ecosystem-source-port').value || undefined, path: $('ecosystem-source-path').value, username: $('ecosystem-source-user').value, password: $('ecosystem-source-password').value || undefined })); renderSources(sources); event.target.reset(); $('ecosystem-source-path').value = '/'; $('ecosystem-source-id').value = ''; showToast('Remote source saved with encryption.', 'ok'); } catch (error) { toastError(error); } });
  $('ecosystem-sources').addEventListener('click', async event => {
    const row = event.target.closest('.ecosystem-source-row');
    if (!row) return;
    const sources = await window.pork.ecosystemSources();
    const source = sources.find(item => item.id === row.dataset.id);
    if (!source) return;
    try {
      if (event.target.closest('.ecosystem-source-test')) {
        const result = await ecosystemBusy(event.target.closest('button'), () => window.pork.ecosystemSourceTest(row.dataset.id));
        showToast(result.ok ? `Source reachable in ${result.latencyMs} ms.` : `Source unreachable: ${result.error || result.status}`, result.ok ? 'ok' : 'error');
      }
      if (event.target.closest('.ecosystem-source-edit')) {
        $('ecosystem-source-id').value = source.id;
        $('ecosystem-source-label').value = source.label;
        $('ecosystem-source-protocol').value = source.protocol;
        $('ecosystem-source-host').value = source.host;
        $('ecosystem-source-port').value = source.port;
        $('ecosystem-source-path').value = source.path;
        $('ecosystem-source-user').value = source.username || '';
        $('ecosystem-source-password').value = '';
      }
      if (event.target.closest('.ecosystem-source-delete') && await showExactConfirmation(`Delete ${source.label}?`, 'DELETE')) {
        renderSources(await window.pork.ecosystemSourceRemove(source.id));
      }
    } catch (error) { toastError(error); }
  });
  ecosystemAction('ezremote-refresh', loadSources);
  $('ezremote-download-form').addEventListener('submit', async event => {
    event.preventDefault();
    const destinationPath = $('ezremote-destination').value.trim();
    const required = `DOWNLOAD ${destinationPath}`;
    const confirmation = await showExactConfirmation('ezRemote writes to the PS5 and cannot safely cancel an active download.', required);
    if (!confirmation) return;
    try {
      const result = await ecosystemBusy(event.submitter, () => window.pork.ezRemoteDownload({
        sourceId: $('ezremote-source').value,
        sourcePath: $('ezremote-source-path').value.trim(),
        destinationPath,
        size: Number($('ezremote-size').value || 0),
        confirmation,
      }));
      showToast(result.deduplicated ? 'Reused the existing ezRemote task.' : 'ezRemote download safely queued in the durable transfer queue.', 'ok', 9000);
    } catch (error) { toastError(error, 10000); }
  });
  $('ecosystem-ezremote-webui').addEventListener('click', async () => { try { window.pork.openShell((await window.pork.ecosystemSourceWebUis()).ezremote); } catch (error) { toastError(error); } });
  $('ecosystem-dpi-webui').addEventListener('click', async () => { try { window.pork.openShell((await window.pork.ecosystemSourceWebUis()).dpiV2); } catch (error) { toastError(error); } });
  ecosystemAction('ecosystem-plugins-scan', async () => renderPlugins(await window.pork.ecosystemPluginsScan()));
  $('ecosystem-plugin-install').addEventListener('click', async event => { const actionTarget = event.currentTarget;
    const targetRoot = $('ecosystem-plugin-target').value;
    const confirmation = await showExactConfirmation(`Install one selected ELF or PRX into ${targetRoot}? An existing file is backed up and the upload is verified.`, 'INSTALL PLUGIN');
    if (!confirmation) return;
    try {
      const result = await ecosystemBusy(actionTarget, () => window.pork.ecosystemPluginInstall(targetRoot, confirmation));
      if (!result) return;
      renderPlugins(result.inventory);
      showToast(`${result.filename} installed and verified · ${String(result.sha256).slice(0, 12)}…`, 'ok', 10000);
    } catch (error) { toastError(error, 10000); }
  });
  $('ecosystem-plugins').addEventListener('click', async event => {
    const upstream = event.target.closest('.ecosystem-open-upstream');
    if (upstream) {
      window.pork.openShell(upstream.dataset.url);
      return;
    }
    const row = event.target.closest('.ecosystem-plugin-row');
    if (!row) return;
    try {
      if (event.target.closest('.ecosystem-plugin-inspect')) {
        const info = await ecosystemBusy(event.target.closest('button'), () => window.pork.ecosystemPluginInspect(row.dataset.id));
        let output = row.nextElementSibling?.classList.contains('ecosystem-plugin-inspection') ? row.nextElementSibling : null;
        if (!output) {
          output = document.createElement('pre');
          output.className = 'ecosystem-plugin-inspection';
          row.insertAdjacentElement('afterend', output);
        }
        output.textContent = `SHA-256: ${info.sha256}\nTitle IDs: ${info.titleIds.join(', ') || 'none reliably detected'}\nVersion candidates: ${info.versions.join(', ') || 'none detected'}`;
      }
      if (event.target.closest('.ecosystem-plugin-toggle')) {
        const currentEnabled = event.target.closest('button').textContent.includes('Disable');
        if (!await showExactConfirmation(`${currentEnabled ? 'Disable' : 'Enable'} this plugin? Chimera creates a backup first and etaHEN must then be reloaded.`, 'WIJZIG PLUGIN')) return;
        const result = await ecosystemBusy(event.target.closest('button'), () => window.pork.ecosystemPluginToggle(row.dataset.id, !currentEnabled, 'WIJZIG PLUGIN'));
        renderPlugins(result.inventory);
      }
    } catch (error) { toastError(error); }
  });
  const scheduleCheatLoad = () => { _ecosystemCheatOffset = 0; clearTimeout(_ecosystemCheatTimer); _ecosystemCheatTimer = setTimeout(() => loadCheatsV2().catch(toastError), 250); };
  $('ecosystem-cheats-search').addEventListener('input', scheduleCheatLoad); $('ecosystem-cheats-platform').addEventListener('change', scheduleCheatLoad); $('ecosystem-cheats-kind').addEventListener('change', scheduleCheatLoad); $('ecosystem-cheats-installed').addEventListener('change', scheduleCheatLoad);
  ecosystemAction('ecosystem-cheats-sync', async () => { await window.pork.ecosystemCheatsSync(); _ecosystemCheatOffset = 0; await loadCheatsV2(); showToast('Cheat and patch sources synchronized.', 'ok'); }, 9000);
  $('ecosystem-cheats').addEventListener('click', async event => { if (event.target.closest('[data-cheats-show-all]')) { $('ecosystem-cheats-installed').checked = false; _ecosystemCheatOffset = 0; return loadCheatsV2(); } const pager = event.target.closest('.ecosystem-cheat-page'); if (pager && !pager.disabled) { _ecosystemCheatOffset = Number(pager.dataset.offset) || 0; await loadCheatsV2(); return; } const source = event.target.closest('.ecosystem-open-upstream'); if (source) return window.pork.openShell(source.dataset.url); const row = event.target.closest('.ecosystem-cheat-row'); if (!row || !event.target.closest('.ecosystem-cheat-deploy')) return; const versionWarning = row.dataset.mismatch === '1'; const conflict = row.classList.contains('conflict'); if (!await showExactConfirmation(`Send this cheat or patch to the documented PS5 folder?${versionWarning ? '\n\nThe game version differs; you explicitly confirm that you want to continue.' : ''}${conflict ? '\n\nOther formats for the same version will be replaced safely.' : ''}`, 'INSTALLEER CHEAT')) return; try { await ecosystemBusy(event.target.closest('button'), () => window.pork.ecosystemCheatDeploy({ key: row.dataset.key, forceVersion: versionWarning, replaceConflicts: conflict, confirmation: 'INSTALLEER CHEAT' })); showToast('Cheat or patch installed with backup and checksum verification.', 'ok'); } catch (error) { toastError(error, 9000); } });
  ecosystemAction('ecosystem-saves-refresh', async () => renderRemoteSaves(await window.pork.ecosystemRemoteSaves()));
  if (typeof IntersectionObserver === 'function' && $('ecosystem-remote-saves')) {
    const savesObserver = new IntersectionObserver(entries => { if (!entries.some(entry => entry.isIntersecting)) return; savesObserver.disconnect(); $('ecosystem-saves-refresh')?.click(); });
    savesObserver.observe($('ecosystem-remote-saves'));
  }
  $('ecosystem-saves-all').addEventListener('click', async event => { const actionTarget = event.currentTarget; if (!await showConfirm(et('saves.backupAllConfirm'))) return; try { const result = await ecosystemBusy(actionTarget, () => window.pork.ecosystemSaveSnapshotAll()); showToast(window.tf('ecosystem.saves.backupAllDone', '{succeeded} of {total} games backed up.', { succeeded: result.succeeded, total: result.total }), result.failed ? 'info' : 'ok', 9000); await loadSaveVault(); } catch (error) { toastError(error); } });
  $('ecosystem-remote-saves').addEventListener('click', async event => { const row = event.target.closest('.ecosystem-save-row'); if (!row || !event.target.closest('.ecosystem-save-snapshot')) return; try { await ecosystemBusy(event.target.closest('button'), () => window.pork.ecosystemSaveSnapshot(row.dataset.titleId)); showToast(et('saves.snapshotDone'), 'ok'); await loadSaveVault(); } catch (error) { toastError(error); } });
  $('ecosystem-save-vault').addEventListener('click', async event => {
    const row = event.target.closest('.ecosystem-vault-row');
    if (!row) return;
    const button = event.target.closest('button');
    try {
      if (button?.classList.contains('ecosystem-save-verify')) {
        const result = await ecosystemBusy(button, () => window.pork.ecosystemSaveVerify(row.dataset.id));
        showToast(result.ok ? `${result.titleId}: SHA-256, ZIP CRC and ${countOf(result.archive.entries.length, 'save file')} are valid.` : `Snapshot rejected: ${result.error}`, result.ok ? 'ok' : 'error', 10000);
      }
      if (button?.classList.contains('ecosystem-save-restore')) {
        if (!_ecosystemSaveCapabilities?.automatedRestore) throw new Error('Restore capability is not active.');
        let plan = await ecosystemBusy(button, () => window.pork.ecosystemSaveRestorePlan(row.dataset.id));
        if (plan.requiresTargetUser) {
          const choices = plan.users.map(user => `${user.uid} (${user.name || 'name unknown'})`).join('\n');
          const targetUid = await showPrompt(`Choose the exact target UID for ${plan.titleId}:\n\n${choices}`, plan.users[0]?.uid || '');
          if (!targetUid) return;
          plan = await ecosystemBusy(button, () => window.pork.ecosystemSaveRestorePlan(row.dataset.id, targetUid.trim()));
        }
        const incoming = plan.impact.incomingSaves.map(save => `• ${save.name} — ${ecosystemBytes(save.bytes)} — ${String(save.sha256).slice(0, 12)}…`).join('\n');
        const approved = await showConfirm(
          `DRY RUN — nothing has changed on the PS5 yet.\n\n` +
          `Title: ${plan.titleId}\nTarget user: ${plan.targetUid}\nExisting saves: ${plan.impact.existingSaves.length}\nIncoming saves: ${plan.impact.incomingSaves.length}\n\n${incoming}\n\n` +
          'If you continue, Chimera first creates a new verified snapshot. Account mismatch, zeroed param.sfo or changed source or destination saves stop the process. A byte-for-byte export check follows. Automatic rollback is intentionally not performed. Continue to the exact confirmation?'
        );
        if (!approved) return;
        const phrase = await showExactConfirmation('The dry run was approved. Now confirm the actual restore.', plan.confirmationPhrase);
        if (!phrase) return;
        const result = await ecosystemBusy(button, () => window.pork.ecosystemSaveRestore(plan.token, phrase));
        showToast(`${result.titleId} restored safely: ${countOf(result.verifiedEntries, 'file')} verified byte-for-byte. Pre- and post-snapshots were retained.`, 'ok', 15000);
        await loadSaveVault();
      }
      if (button?.classList.contains('ecosystem-save-download')) await ecosystemBusy(button, () => window.pork.ecosystemSaveDownload(row.dataset.id));
      if (button?.classList.contains('ecosystem-save-delete') && await showExactConfirmation('Permanently delete this local save backup?', 'DELETE')) { await window.pork.ecosystemSaveDelete(row.dataset.id); await loadSaveVault(); }
    } catch (error) { toastError(error, 15000); }
  });
  ecosystemAction('itemzflow-refresh', loadItemzflow);
  $('itemzflow-homebrew-open').addEventListener('click', () => navigateEcosystemTab('homebrew'));
  $('itemzflow-log-select').addEventListener('change', renderItemzflowEvents);
  $('itemzflow-level').addEventListener('change', renderItemzflowEvents);
  $('itemzflow-jobs-only').addEventListener('change', renderItemzflowEvents);
  ecosystemAction('platform-lab-refresh', loadPlatformLab);
  ecosystemAction('platform-bindings-refresh', async () => renderPlatformBindings(await window.pork.platformBindingsRefresh()));
  $('platform-bindings').addEventListener('click', event => {
    const button = event.target.closest('.platform-binding-review');
    if (!button) return;
    ecosystemBusy(button, async () => { await window.pork.platformBindingReview({ id: button.dataset.id, tag: button.dataset.tag }); renderPlatformBindings(await window.pork.platformBindings()); }).then(() => showToast(platformLabText('reviewed'), 'ok')).catch(toastError);
  });
  ecosystemAction('platform-autoloader-preview', async () => renderAutoloaderPreview(await window.pork.unifiedAutoloaderPreview({ id: $('platform-autoloader-profile').value })));
  $('platform-autoloader-profile').addEventListener('change', () => {
    const profile = (_platformLabState.profiles || []).find(item => item.id === $('platform-autoloader-profile').value);
    if (profile) $('platform-profile-json').value = JSON.stringify(profile, null, 2);
  });
  $('platform-profile-save').addEventListener('click', event => ecosystemBusy(event.currentTarget, async () => {
    const profile = JSON.parse($('platform-profile-json').value);
    await window.pork.unifiedAutoloaderSave(profile);
    renderAutoloader(await window.pork.unifiedAutoloaderList());
  }).then(() => showToast(platformLabText('profileSaved', 'Profile saved.'), 'ok')).catch(toastError));
  $('platform-profile-delete').addEventListener('click', async event => {
    const button = event.currentTarget;
    if (!await showConfirm(et('autoloader.deleteConfirm'))) return;
    ecosystemBusy(button, async () => {
      await window.pork.unifiedAutoloaderRemove({ id: $('platform-autoloader-profile').value });
      renderAutoloader(await window.pork.unifiedAutoloaderList());
    }).then(() => showToast(platformLabText('profileDeleted', 'Profile deleted.'), 'ok')).catch(toastError);
  });
  ecosystemAction('platform-profile-recovery', async () => {
    const result = await window.pork.unifiedAutoloaderRecovery({ id: $('platform-autoloader-profile').value });
    $('platform-profile-output').innerHTML = `<pre class="ecosystem-log">${escHtml(JSON.stringify(result, null, 2))}</pre>`;
  });
  ecosystemAction('platform-websrv-refresh', async () => renderPlatformWebsrv(await window.pork.platformWebsrvDiscover()));
  ecosystemAction('platform-remote-refresh', async () => renderRemoteIntelligence(await window.pork.remotePlayIntelligence()));
  ecosystemAction('platform-shadps4-scan', async () => { const rootId = $('platform-shadps4-root').value; if (rootId) await window.pork.shadps4Select({ rootId }); renderShadps4Scan(await window.pork.shadps4Scan()); });
  $('platform-artifact-inspect').addEventListener('click', event => ecosystemBusy(event.currentTarget, async () => {
    await window.pork.platformArtifactInspect({ rootId: $('platform-artifact-root').value, relativePath: $('platform-artifact-relative').value });
    renderArtifacts(await window.pork.platformArtifacts());
  }).then(() => showToast(platformLabText('artifactHashed', 'Artifact hashed.'), 'ok')).catch(toastError));
  $('platform-artifacts').addEventListener('click', event => {
    const button = event.target.closest('.platform-artifact-review');
    if (!button) return;
    ecosystemBusy(button, async () => { await window.pork.platformArtifactReview({ artifactId: button.dataset.id, sha256: button.dataset.sha }); renderArtifacts(await window.pork.platformArtifacts()); }).then(() => showToast(platformLabText('hashReviewed'), 'ok')).catch(toastError);
  });
  $('platform-autoloader-stage').addEventListener('click', event => ecosystemBusy(event.currentTarget, async () => {
    const artifactIds = [...document.querySelectorAll('.platform-artifact-select:checked')].map(input => input.value);
    const result = await window.pork.platformAutoloaderStage({ profileId: $('platform-autoloader-profile').value, targetRootId: $('platform-stage-root').value, artifactIds });
    $('platform-stage-output').innerHTML = `<div class="ecosystem-plan-safety"><strong>${escHtml(result.lifecycleState)}</strong> · ${escHtml(result.destinationLabel)}</div>`;
    renderArtifacts(await window.pork.platformArtifacts());
  }).then(() => showToast(platformLabText('staged'), 'ok')).catch(toastError));
  $('platform-search-form').addEventListener('submit', event => { event.preventDefault(); ecosystemBusy(event.submitter, async () => renderSearch(await window.pork.platformSearch({ query: $('platform-search-query').value }))).catch(toastError); });
  $('platform-shadps4-configure').addEventListener('click', event => ecosystemBusy(event.currentTarget, async () => {
    await window.pork.shadps4LaunchConfigure({ rootId: $('platform-shadps4-exe-root').value, relativePath: $('platform-shadps4-exe-relative').value });
    renderLaunchProbe(await window.pork.shadps4LaunchProbe());
  }).then(() => showToast(platformLabText('launcherConfigured'), 'ok')).catch(toastError));
  $('platform-shadps4').addEventListener('click', event => {
    const button = event.target.closest('.platform-shadps4-plan');
    if (!button) return;
    ecosystemBusy(button, async () => {
      _platformLabState.launchPlan = await window.pork.shadps4LaunchPlan({ itemId: button.dataset.id });
      $('platform-shadps4-launch').innerHTML = `<div class="ecosystem-plan-safety"><strong>${escHtml(_platformLabState.launchPlan.itemLabel)}</strong><div class="hint">${escHtml(platformLabText('launchReview'))}</div><button id="platform-shadps4-launch-confirm" class="btn btn-accent">${escHtml(platformLabText('launch', 'Launch'))}</button></div>`;
    }).catch(toastError);
  });
  $('platform-shadps4-launch').addEventListener('click', event => {
    const button = event.target.closest('#platform-shadps4-launch-confirm');
    if (!button || !_platformLabState.launchPlan) return;
    ecosystemBusy(button, async () => {
      const result = await window.pork.shadps4Launch({ token: _platformLabState.launchPlan.token, confirmation: _platformLabState.launchPlan.confirmation });
      _platformLabState.launchPlan = null;
      $('platform-shadps4-launch').innerHTML = `<div class="ecosystem-plan-safety"><strong>${escHtml(platformLabText('shadProcessStarted'))}</strong> · PID ${result.pid}</div>`;
    }).catch(toastError);
  });
  ecosystemAction('ecosystem-timeline-start', () => runTimelineAction(() => window.pork.ecosystemTimelineStart(Number($('ecosystem-timeline-port').value))));
  ecosystemAction('ecosystem-timeline-stop', () => runTimelineAction(() => window.pork.ecosystemTimelineStop()));
  ecosystemAction('ecosystem-timeline-import', async () => renderTimeline(await window.pork.ecosystemTimelineImport()));
  $('ecosystem-timeline-options').addEventListener('submit', event => { event.preventDefault(); ecosystemBusy(event.submitter, async () => renderTimeline(await window.pork.ecosystemTimelineConfigure({ enabled: $('ecosystem-timeline-persist').checked, retentionDays: Number($('ecosystem-timeline-retention').value), maxEvents: Number($('ecosystem-timeline-max').value) }))).then(() => showToast('Timeline policy saved; exports remain redacted by default.', 'ok')).catch(toastError); });
  ecosystemAction('ecosystem-timeline-export', () => window.pork.ecosystemTimelineExport({ search: $('ecosystem-timeline-search').value, level: $('ecosystem-timeline-level').value }));
  const scheduleTimelineFilter = () => { clearTimeout(_timelineFilterTimer); _timelineFilterTimer = setTimeout(() => loadTimeline().catch(toastError), 250); };
  $('ecosystem-timeline-search').addEventListener('input', scheduleTimelineFilter);
  $('ecosystem-timeline-level').addEventListener('change', scheduleTimelineFilter);
  window.pork?.on?.('ecosystem:timeline', scheduleTimelineRefresh);
  window.pork?.on?.('ecosystem:health', () => { if (_ecosystemActiveTab === 'overview' && document.querySelector('#page-ecosystem.active')) loadEcosystemOverview().catch(() => {}); });
  window.pork?.on?.('platform:operation', () => { if (_ecosystemActiveTab === 'platform-lab' && document.querySelector('#page-ecosystem.active')) window.pork.platformOperations().then(renderOperations).catch(() => {}); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && _ecosystemActiveTab === 'remote-play' && document.querySelector('#page-ecosystem.active')) loadRemotePlay({ schedule: true }).catch(() => {}); });
  window.pork?.on?.('game-updates:progress', () => {
    if (_ecosystemActiveTab !== 'game-updates' || !document.querySelector('#page-ecosystem.active')) return;
    clearTimeout(_gameUpdateRefreshTimer); _gameUpdateRefreshTimer = setTimeout(() => loadGameUpdates().catch(() => {}), 500);
  });
}

async function loadEcosystem({ background = false, tab = _ecosystemActiveTab } = {}) {
  buildEcosystemPage();
  if (background) return loadEcosystemOverview();
  selectEcosystemPanel(tab);
  if (!window.pork.ecosystemOverview && !['overview', 'components', 'homebrew', 'roms', 'drives'].includes(tab)) {
    const panel = document.querySelector('.ecosystem-panel.active');
    if (panel) {
      const notice = document.createElement('p');
      notice.className = 'hint';
      notice.textContent = et('native.serverOnly');
      panel.replaceChildren(notice);
    }
    return;
  }
  const tabLoad = loadEcosystemTab(tab);
  if (_ecosystemActiveTab !== 'overview' && !_ecosystemLoaded) {
    const headerLoad = loadEcosystemOverview().catch(error => {
      $('ecosystem-health').textContent = localizedEcosystemError(plainTransportError(error.message) || 'Status unavailable');
      $('ecosystem-health').className = 'operations-health warning';
    });
    await Promise.all([tabLoad, headerLoad]);
    return;
  }
  await tabLoad;
}
