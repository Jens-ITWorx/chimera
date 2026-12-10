(function initTitleWorkspace(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.chimeraTitleWorkspace = api;
})(typeof window !== 'undefined' ? window : globalThis, function createTitleWorkspace() {
  'use strict';

  const array = value => Array.isArray(value) ? value : [];
  const text = value => value == null || value === '' ? null : String(value);
  const first = (...values) => values.map(text).find(Boolean) || null;
  const lower = value => String(value || '').trim().toLowerCase();
  const missingStates = new Set(['missing', 'unavailable', 'disconnected', 'offline', 'not_mounted']);

  const evidenceValue = value => { const scalar = value && typeof value === 'object' ? value.value : value; return ['string', 'number'].includes(typeof scalar) ? text(scalar) : null; };
  function deviceState(item) {
    const states = [
      item && item.deviceAvailabilityState,
      item && item.availabilityState,
      item && item.device && item.device.availabilityState,
      item && item.volume && item.volume.availabilityState,
      item && item.storageDevice && item.storageDevice.availabilityState,
      item && item.volume && item.volume.device && item.volume.device.availabilityState
    ].map(text).filter(Boolean);
    return states.find(value => missingStates.has(lower(value))) || states.find(value => ['unknown', 'stale', 'unseen', 'not_scanned'].includes(lower(value))) || states[0] || null;
  }

  function locationLabel(item, fallback) {
    return first(
      item && item.device && item.device.friendlyLabel,
      item && item.volume && item.volume.label,
      item && item.volume && item.volume.name,
      item && item.volumeLabel,
      item && item.device && item.device.label,
      item && item.device && item.device.displayName,
      item && item.storageDevice && item.storageDevice.label,
      item && item.console && item.console.name,
      item && item.consoleName,
      item && item.path,
      fallback
    );
  }

  function isConfirmedInstall(install) {
    const state = lower(first(install && install.presenceState, install && install.state, install && install.installState));
    return state === 'present' || state === 'installed' || state === 'confirmed' || state === 'observed';
  }

  function legacyConsoleLabel(item) {
    if (first(item.volume?.label, item.volume?.name, item.volumeLabel, item.device?.label, item.storageDevice?.label)) return null;
    if (!/^Legacy legacy:/.test(locationLabel(item, '') || '')) return null;
    const observedPath = String(first(item.versionEvidence?.storage?.sourcePath, item.path, item.installPath, item.remoteLocationKey) || '').replace(/^legacy:/, '');
    const mount = observedPath.match(/^\/(?:mnt\/(?:ext|usb)\d{1,2}|user)(?=\/|$)/);
    return mount ? `PS5 · ${mount[0]}` : null;
  }

  function isMissing(item) {
    return missingStates.has(lower(deviceState(item)));
  }

  function collectActivity(title, locations) {
    const entries = [];
    const add = (kind, value, label) => {
      if (!value) return;
      const timestamp = new Date(value);
      if (Number.isNaN(timestamp.getTime())) return;
      entries.push({ kind, label, timestamp: timestamp.toISOString() });
    };
    add('title', title.prospero_fetched_at, 'Title metadata refreshed');
    locations.forEach(location => {
      add(location.kind, location.raw.lastVerifiedAt || location.raw.verifiedAt || location.raw.verified_at, `${location.label} verified`);
    });
    array(title.media).forEach(item => add('media', item.importedAt || item.provenance?.importedAt, `Imported ${item.kind || 'media'}: ${item.originalName || item.name || 'asset'}`));
    return entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  function project(title = {}) {
    const localCopies = array(title.localCopies);
    const consoleInstalls = array(title.consoleInstalls);
    const packages = array(title.packages);
    const saves = array(title.saves);
    const trophies = array(title.trophies);
    const media = array(title.media);
    const locations = [
      ...localCopies.map((raw, index) => ({
        kind: 'local-copy',
        label: locationLabel(raw, `Local copy ${index + 1}`),
        state: deviceState(raw) || 'unknown',
        version: first(evidenceValue(raw.version), evidenceValue(raw.appVersion), evidenceValue(raw.baseVersion)),
        versionSource: first(raw.versionSource, raw.version_source, raw.version?.source),
        versionObservedAt: raw.versionObservedAt ?? raw.version_observed_at ?? raw.version?.observedAt ?? null,
        versionConfidence: first(raw.versionConfidence, raw.version_confidence, raw.version?.confidence, 'unknown'),
        deviceAvailability: deviceState(raw) || 'unknown',
        deviceLabel: first(raw.device?.friendlyLabel, raw.device?.displayName, raw.storageDevice?.label),
        observedLocation: first(raw.volume?.mountPath, raw.volume?.mount_path),
        deviceLastSeenAt: raw.device?.lastSeenAt ?? raw.storageDevice?.lastSeenAt ?? raw.volume?.device?.lastSeenAt ?? null,
        format: first(raw.format, raw.copyType, raw.type),
        path: first(raw.path, raw.relativePath),
        missing: isMissing(raw),
        raw
      })),
      ...consoleInstalls.map((raw, index) => ({
        kind: 'console-install',
        label: first(legacyConsoleLabel(raw), locationLabel(raw, `Console install ${index + 1}`)),
        identityUnproven: raw.device?.identityKind === 'mount-slot' || Boolean(legacyConsoleLabel(raw)),
        state: first(raw.presenceState, raw.state, raw.installState, 'unknown'),
        version: first(evidenceValue(raw.version), evidenceValue(raw.appVersion), evidenceValue(raw.installedVersion)),
        versionSource: first(raw.versionSource, raw.version_source, raw.version?.source),
        versionObservedAt: raw.versionObservedAt ?? raw.version_observed_at ?? raw.version?.observedAt ?? null,
        versionConfidence: first(raw.versionConfidence, raw.version_confidence, raw.version?.confidence, 'unknown'),
        deviceAvailability: deviceState(raw) || 'unknown',
        deviceLabel: first(raw.device?.friendlyLabel, raw.device?.displayName, raw.storageDevice?.label),
        observedLocation: first(raw.volume?.mountPath, raw.volume?.mount_path, raw.versionEvidence?.storage?.mountPath),
        deviceLastSeenAt: raw.device?.lastSeenAt ?? raw.storageDevice?.lastSeenAt ?? raw.volume?.device?.lastSeenAt ?? null,
        format: first(raw.format, raw.packageType),
        path: first(raw.versionEvidence?.storage?.sourcePath, raw.path, raw.installPath, raw.remoteLocationKey),
        missing: isMissing(raw),
        confirmed: isConfirmedInstall(raw),
        raw
      }))
    ];
    const missingDrive = Number(title.availability && title.availability.missingDeviceCount || 0) > 0 || locations.some(location => location.missing);
    const installed = consoleInstalls.some(isConfirmedInstall) || Number(title.availability && title.availability.confirmedInstallCount || 0) > 0;
    const protectionState = lower(first(title.protection && title.protection.state, title.protection && title.protection.status));
    const protectedCopy = typeof title.protection?.healthy === 'boolean' ? title.protection.healthy
      : ['protected', 'healthy', 'verified', 'complete'].includes(protectionState)
        || Number(title.protection && title.protection.protectedCopyCount || 0) > 0;
    const badges = [];
    if (installed) badges.push({ code: 'installed', tone: 'positive' });
    if (localCopies.length) badges.push({ code: 'local-copy', tone: 'info' });
    if (missingDrive) badges.push({ code: 'missing-drive', tone: 'warning' });
    if (protectedCopy) badges.push({ code: 'protected', tone: 'positive' });
    // A present copy in the library is the backup (as on the game card); only warn when there is none.
    const presentCopy = locations.some(location => location.kind !== 'console-install' && !location.missing);
    if ((installed || localCopies.length) && !protectedCopy && !presentCopy) badges.push({ code: 'needs-protection', tone: 'danger' });
    if (!locations.length) badges.push({ code: 'metadata-only', tone: 'neutral' });

    return Object.freeze({
      title,
      badges,
      locations,
      localCopies,
      consoleInstalls,
      packages,
      saves,
      trophies,
      media,
      missingDrive,
      installed,
      protectedCopy,
      activity: collectActivity(title, locations)
    });
  }

  function packageEvidence(title, sets) {
    const normalize = value => String(value || '').replace(/\\/g, '/');
    const result = array(sets).filter(set => set.platform === 'ps5' && set.manifest?.title?.titleId === title.game_id && set.manifest?.packageFormat?.container === 'FIH')
      .flatMap(set => array(set.components).map(component => ({ packageSetId: set.id, path: component.absolutePath || component.metadata?.absolutePath,
        name: component.originalRelativePath || normalize(component.absolutePath || component.metadata?.absolutePath).split('/').pop() || set.label,
        version: component.version, sha256: component.sha256, stateKey: 'library.workspace.packageRegistered' })));
    const seen = new Set();
    result.splice(0, result.length, ...result.filter(item => { const key = `${normalize(item.path)}:${item.sha256}`; if (seen.has(key)) return false; seen.add(key); return true; }));
    const known = new Set(result.map(item => normalize(item.path)));
    for (const copy of array(title.localCopies)) {
      if (!['archive', 'package-set'].includes(copy.copyType) || !/\.pkg$/i.test(copy.relativePath || '') || [copy.availabilityState, copy.volume?.availabilityState, copy.device?.availabilityState].some(value => value === 'stale' || missingStates.has(lower(value)))) continue;
      const relative = normalize(copy.relativePath), root = normalize(copy.volume?.mountPath).replace(/\/$/, '');
      if (!root || relative.startsWith('/') || /^[A-Za-z]:/.test(relative) || relative.split('/').includes('..')) continue;
      const path = `${root}/${relative}`;
      if (!known.has(path)) result.push({ copyId: copy.id, path, name: relative.split('/').pop(), version: copy.baseVersion, scannedFih: copy.versionSource === 'scan:fih-metadata', stateKey: 'library.workspace.packageUnverified' });
    }
    return result.sort((a, b) => Number(Boolean(b.packageSetId || b.scannedFih)) - Number(Boolean(a.packageSetId || a.scannedFih)));
  }

  function packageActions(title, sets = [], sources) {
    const normalize = value => String(value || '').replace(/\\/g, '/').replace(/\/$/, '');
    const all = array(title.localCopies);
    const copies = all.filter(copy => copy.device?.scope !== 'console'
      && ![copy.availabilityState, copy.volume?.availabilityState, copy.device?.availabilityState, copy.volume?.device?.availabilityState]
        .some(state => state === 'stale' || state === 'absent' || missingStates.has(lower(state))));
    const location = copy => `${normalize(copy.volume?.mountPath)}/${normalize(copy.relativePath)}`;
    const matches = (item, copy) => {
      const file = normalize(item.path), source = location(copy);
      return source === file || copy.copyType === 'package-set' && file.startsWith(`${source}/`);
    };
    const present = packageEvidence({ ...title, localCopies: copies }, sets).filter(item =>
      copies.some(copy => matches(item, copy)) || item.packageSetId && !all.some(copy => matches(item, copy)));
    const packages = present.map(item => {
      const copy = copies.find(copy => matches(item, copy) && [copy.integrityState, copy.hashState].some(state => ['failed', 'corrupt', 'mismatch', 'invalid'].includes(state)));
      return copy ? { ...item, packageSetId: null, copyId: copy.id, stateKey: 'library.workspace.packageUnverified' } : item;
    });
    const hasPackage = present.length > 0;
    return { packages, hasPackage, canCreate: !hasPackage && (sources ? sources.length > 0 : copies.some(copy => copy.copyType === 'folder')) };
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function tr(key, fallback) {
    if (typeof window === 'undefined' || typeof window.t !== 'function') return fallback;
    const translated = window.t(key);
    return translated && translated !== key ? translated : fallback;
  }

  function setCount(id, count) {
    const node = document.getElementById(id);
    if (!node) return;
    node.textContent = count ? String(count) : '';
    node.hidden = !count;
  }

  function emptyState(key, fallback, action) {
    return `<div class="title-workspace-empty"><p data-i18n="${key}">${escapeHtml(tr(key, fallback))}</p>${action || ''}</div>`;
  }

  function locationTime(value) {
    const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    const date = value == null || value === '' ? null : new Date(parsed);
    return date && Number.isFinite(date.getTime()) ? '<time datetime="' + escapeHtml(date.toISOString()) + '">' + escapeHtml(date.toLocaleString()) + '</time>' : escapeHtml(tr('library.workspace.unknown', 'Unknown'));
  }
  function renderLocation(location) {
    const consoleInstall = location.kind === 'console-install';
    const kind = consoleInstall ? tr('library.workspace.consoleInstall', 'Console install') : tr('library.workspace.localCopy', 'Local copy');
    const unknown = tr('library.workspace.unknown', 'Unknown');
    const availability = lower(location.deviceAvailability);
    const driveState = location.missing ? tr('library.workspace.driveMissing', 'Drive unavailable')
      : ['available', 'online', 'mounted', 'connected'].includes(availability) ? tr('library.workspace.driveAvailable', 'Drive available') : tr('library.workspace.driveUnknown', 'Drive availability unknown');
    const state = consoleInstall && location.confirmed ? tr('library.workspace.installObserved', 'Installation observed')
      : consoleInstall ? tr('library.workspace.installUnconfirmed', 'Installation not confirmed') : driveState;
    const fact = (label, value) => '<div><dt>' + escapeHtml(label) + '</dt><dd>' + value + '</dd></div>';
    const confidence = ['low', 'medium', 'high', 'verified'].includes(lower(location.versionConfidence)) ? lower(location.versionConfidence) : 'unknown';
    const details = [location.format, location.path].filter(Boolean);
    return '<article class="title-location-card' + (location.missing ? ' is-missing' : '') + '">'
      + '<div><span class="title-location-kind">' + escapeHtml(kind) + '</span><h4>' + escapeHtml(location.label) + '</h4></div>'
      + '<span class="title-location-state">' + escapeHtml(state) + '</span>'
      + (details.length ? '<p>' + details.map(escapeHtml).join(' · ') + '</p>' : '')
      + '<dl class="title-location-facts">'
      + fact(tr('library.workspace.device', 'Drive'), escapeHtml(location.deviceLabel || unknown))
      + fact(tr('library.workspace.observedLocation', 'Observed location'), escapeHtml(location.observedLocation || unknown))
      + fact(tr('library.workspace.driveAvailability', 'Drive availability'), escapeHtml(driveState))
      + fact(tr('library.workspace.observedVersion', 'Observed version'), escapeHtml(location.version ? 'v' + location.version : unknown))
      + fact(tr('library.workspace.versionSource', 'Version source'), escapeHtml(location.versionSource || unknown))
      + fact(tr('library.workspace.versionConfidence', 'Version confidence'), escapeHtml(tr('library.workspace.confidence.' + confidence, confidence)))
      + fact(tr('library.workspace.versionObservedAt', 'Version observed'), locationTime(location.versionObservedAt))
      + fact(tr(consoleInstall ? 'library.workspace.installLastSeen' : 'library.workspace.copyLastSeen', consoleInstall ? 'Installation last seen' : 'Copy last seen'), locationTime(location.raw.lastSeenAt ?? location.raw.last_seen_at))
      + fact(tr('library.workspace.driveLastSeen', 'Drive last seen'), locationTime(location.deviceLastSeenAt))
      + '</dl>'
      + (consoleInstall && location.identityUnproven ? '<p class="hint">' + escapeHtml(tr('storage.identityUnproven', 'Current location known; physical drive identity unavailable.')) + '</p>' : '')
      + '</article>';
  }

  function renderList(id, items, emptyKey, emptyFallback, mapper, action) {
    const node = document.getElementById(id);
    if (!node) return;
    node.innerHTML = items.length ? items.map(mapper).join('') + (action || '') : emptyState(emptyKey, emptyFallback, action);
  }

  function workspaceLink(route, target, key) {
    return `<button class="btn${target === 'packages' ? ' chimera-expert-only' : ''}" type="button" data-game-route="${route}" data-game-target="${target}" data-i18n="${key}">${escapeHtml(tr(key))}</button>`;
  }

  function render(title) {
    if (typeof document === 'undefined') return project(title);
    const workspace = project(title);
    const labels = {
      installed: tr('library.badge.installed', 'Installed'),
      'local-copy': tr('library.badge.localCopy', 'Local copy'),
      'missing-drive': tr('library.badge.missingDrive', 'Drive unavailable'),
      protected: tr('library.badge.protected', 'Protected'),
      'needs-protection': tr('library.badge.needsProtection', 'Backup missing'),
      'metadata-only': tr('library.badge.metadataOnly', 'Metadata only')
    };
    const badges = document.getElementById('modal-derived-badges');
    if (badges) badges.innerHTML = workspace.badges.map(badge => `<span class="title-badge tone-${badge.tone}">${escapeHtml(labels[badge.code])}</span>`).join('');

    renderList('modal-copies-content', workspace.locations, 'library.workspace.noCopies', 'No local copies or confirmed console installations recorded.', renderLocation);
    renderList('modal-packages-content', workspace.packages, 'library.workspace.noPackages', 'No package evidence linked to this title.', item => `<article class="title-evidence-row title-package-copy"><div><strong>${escapeHtml(first(item.name, item.label, item.packageId, 'Package'))}</strong><p>${escapeHtml([item.stateKey ? tr(item.stateKey) : first(item.state, item.status, item.type, 'recorded'), item.version, item.sha256?.slice(0, 12)].filter(Boolean).join(' · '))}</p></div>${item.packageSetId ? `<button class="btn btn-sm" data-ps5-package-set="${escapeHtml(item.packageSetId)}">${escapeHtml(tr('games.install', 'Plan install'))}</button>` : item.copyId ? `<button class="btn btn-sm" data-ps5-package-copy="${escapeHtml(item.copyId)}">${escapeHtml(tr('library.workspace.verifyPackage'))}</button>` : ''}${item.path ? `<code class="package-path">${escapeHtml(item.path)}</code>` : ''}</article>`);
    window.chimeraRecipeEditor?.mount?.({ title, workspace });
    document.getElementById('modal-packages-content')?.insertAdjacentHTML('beforeend', workspaceLink('tools/packages', 'packages', 'library.workspace.openPackages'));
    renderList('modal-saves-content', workspace.saves, 'library.workspace.noSaves', 'No save evidence linked to this title.', item => `<article class="title-evidence-row"><strong>${escapeHtml(first(item.name, item.accountLabel, 'Save'))}</strong><span>${escapeHtml(first(item.state, item.status, 'recorded'))}</span></article>`, workspaceLink('protection/saves', 'saves', 'library.workspace.openSaves'));
    renderList('modal-trophies-content', workspace.trophies, 'library.workspace.noTrophies', 'No verified read-only trophy evidence imported.', item => `<article class="title-evidence-row"><strong>${escapeHtml(first(item.name, item.label, 'Trophy evidence'))}</strong><span>${escapeHtml(first(item.state, item.status, 'read-only'))}</span></article>`, workspaceLink('trophies/library', 'trophies', 'library.workspace.openTrophies'));
    renderList('modal-media-content', workspace.media, 'library.workspace.noMedia', 'No media assets linked to this title.', item => `<article class="title-evidence-row"><strong>${escapeHtml(first(item.originalName, item.name, item.label, item.kind, 'Media'))}</strong><span>${escapeHtml(first(item.provenance?.provider, item.state, item.status, 'available'))}${item.preferred ? ` · ${escapeHtml(tr('media.import.preferredActive', 'Preferred'))}` : ''}</span></article>`, workspaceLink('library/media', 'media', 'library.workspace.openMedia'));
    renderList('modal-activity-content', workspace.activity, 'library.workspace.noActivity', 'No timestamped evidence recorded yet.', item => `<article class="title-evidence-row"><strong>${escapeHtml(item.label)}</strong><time datetime="${escapeHtml(item.timestamp)}">${escapeHtml(chimeraDateTime(item.timestamp))}</time></article>`);

    const compatibility = document.getElementById('modal-compatibility-content');
    if (compatibility) {
      const versions = workspace.locations.map(item => item.version).filter(Boolean);
      const formats = workspace.locations.map(item => item.format).filter(Boolean);
      compatibility.innerHTML = `<dl class="title-fact-grid">
        <div><dt>${escapeHtml(tr('library.workspace.availability', 'Availability'))}</dt><dd>${escapeHtml(workspace.missingDrive ? tr('library.workspace.partialAvailability', 'Partial - drive unavailable') : workspace.locations.length ? tr('library.workspace.availableEvidence', 'Evidence available') : tr('library.workspace.unknown', 'Unknown'))}</dd></div>
        <div><dt>${escapeHtml(tr('library.workspace.versions', 'Observed versions'))}</dt><dd>${escapeHtml([...new Set(versions)].join(', ') || tr('library.workspace.unknown', 'Unknown'))}</dd></div>
        <div><dt>${escapeHtml(tr('library.workspace.formats', 'Observed formats'))}</dt><dd>${escapeHtml([...new Set(formats)].join(', ') || tr('library.workspace.unknown', 'Unknown'))}</dd></div>
        <div><dt>${escapeHtml(tr('library.workspace.protection', 'Protection'))}</dt><dd>${escapeHtml(workspace.protectedCopy ? tr('library.workspace.protected', 'Protected copy recorded') : tr('library.workspace.unprotected', 'No protected copy recorded'))}</dd></div>
      </dl>`;
      window.chimeraCompatibilityGuidance?.load?.(compatibility, {
        titleId: first(title.externalTitleId, title.game_id, title.gameId),
        version: versions[0] || '', firmware: first(title.consoleFirmware, title.firmware),
        loader: first(title.loader, title.hen), format: formats[0] || ''
      });
    }

    setCount('mtab-copies-count', workspace.locations.length);
    setCount('mtab-packages-count', workspace.packages.length);
    setCount('mtab-saves-count', workspace.saves.length);
    setCount('mtab-trophies-count', workspace.trophies.length);
    setCount('mtab-media-count', workspace.media.length);
    setCount('mtab-activity-count', workspace.activity.length);
    return workspace;
  }

  // CH-1904: one main action per title state. Installed without a copy: make the copy. Not installed:
  // install (also when it waits for the PS5, the note says why). Installed with a copy: look for an update.
  function mainAction({ installed = false, localCopy = false, canInstall = false } = {}) {
    if (installed) return localCopy ? 'updates' : 'backup';
    return localCopy || canInstall ? 'install' : null;
  }

  // CH-1904/R15: a cheat file fits only when its title (the query), version and process all match.
  // Versions compare as numbers, so 01.020 equals 1.02 but not 1.2.
  const versionKey = value => {
    const match = /^v?(\d+)(?:\.(\d+))?$/i.exec(String(value || '').trim());
    if (!match) return null;
    const minor = (match[2] || '').replace(/0+$/, '');
    return minor ? `${Number(match[1])}.${minor}` : String(Number(match[1]));
  };
  function cheatMatch(files, version) {
    const items = array(files).map(file => {
      let data = file && file.data;
      if (typeof data === 'string') { try { data = JSON.parse(data); } catch (_) { data = null; } }
      return { file, data, version: versionKey((file && file.version) || (data && data.version)), process: text(data && data.process) };
    });
    const versions = [...new Set(items.map(item => item.version).filter(Boolean))].sort((a, b) => Number(a) - Number(b));
    const wanted = versionKey(version);
    const same = wanted ? items.filter(item => item.version === wanted) : [];
    const exact = same.filter(item => item.process);
    const others = versions.filter(item => item !== wanted);
    const nearest = wanted && !exact.length && others.length ? others.reduce((best, item) => Math.abs(Number(item) - Number(wanted)) < Math.abs(Number(best) - Number(wanted)) ? item : best) : null;
    const state = !items.length ? 'none' : exact.length ? 'exact' : same.length ? 'no-process' : !wanted ? 'unknown-version' : 'other-version';
    const nearestItem = nearest ? items.find(item => item.version === nearest) : null;
    const nearestLabel = nearestItem ? text(nearestItem.file && nearestItem.file.version) || nearest : null;
    return { state, version: wanted, exact, items, versions, nearest, nearestLabel };
  }

  return Object.freeze({ project, render, packageEvidence, packageActions, mainAction, cheatMatch });
});
