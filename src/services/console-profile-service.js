'use strict';
const { L } = require('../core/localized-message');

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { consolePorts } = require('./console-connection-service');

const SCHEMA = 1;
const MAX_PROFILES = 8;
const PORT_FIELDS = Object.freeze({
  ftp: ['ftp.port', 21],
  payloadManager: ['payloadManager.port', 8084],
  ezRemoteServer: ['ezremote.serverPort', 6701],
  saveManager: ['savemgr.port', 8082],
  elfArsenal: ['elfArsenal.port', 6969],
  psNotify: ['psnotify.port', 6969],
  systemState: ['systemState.port', 9112],
  beacon: ['chimeraBeacon.port', 9234],
  klog: ['klog.port', 3232],
});
const SECRET_BINDINGS = Object.freeze({ ftpPassword: 'ftp.password', remotePlayKey: 'remotePlay.registrationKey', sentinelPairingKey: 'chimeraSentinel.pairingKey' });

function safeText(value, limit = 120) {
  return String(value == null ? '' : value).replace(/[\0\r\n]+/g, ' ').trim().slice(0, limit);
}

function validHost(value) {
  const host = safeText(value, 253);
  if (host && /[\s\0/]/.test(host)) throw new Error(L('Invalid console address.', 'Ongeldig consoleadres.'));
  return host;
}

function port(value, fallback) {
  const parsed = Number(value == null || value === '' ? fallback : value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) throw new Error(L('Invalid console port.', 'Ongeldige consolepoort.'));
  return parsed;
}

function createConsoleProfileService({ settings, secrets, now = () => Date.now(), uuid = () => crypto.randomUUID() } = {}) {
  const secretKey = (profileId, binding) => `consoleProfile:${profileId}:${binding}`;

  function captureLegacy(id, previous = {}) {
    const ports = {};
    for (const [name, [key, fallback]] of Object.entries(PORT_FIELDS)) ports[name] = port(settings.get(key, previous.ports?.[name] ?? fallback), fallback);
    const compatibility = settings.get('operations.compatibility', {});
    return {
      id,
      label: safeText(previous.label || 'My PS5', 80) || 'My PS5',
      host: validHost(settings.get('ftp.host', previous.host || '')),
      platform: 'PS5',
      ports,
      ftpPorts: (settings.get('ftp.ports', previous.ftpPorts || ['1337', '2121', '21']) || []).map(value => String(port(value, 21))).slice(0, 8),
      ftpUser: safeText(settings.get('ftp.user', previous.ftpUser || ''), 128),
      components: {
        firmware: safeText(compatibility.firmware || previous.components?.firmware, 64),
        hen: safeText(compatibility.hen || previous.components?.hen || 'etaHEN', 64),
        henVersion: safeText(compatibility.henVersion || previous.components?.henVersion, 64),
        kstuffVersion: safeText(compatibility.kstuffVersion || previous.components?.kstuffVersion, 64),
        loader: safeText(compatibility.loader || previous.components?.loader, 64),
      },
      createdAt: Number(previous.createdAt) || now(),
      updatedAt: now(),
      lastObservedAt: Number(previous.lastObservedAt) || null,
      storageSnapshot: previous.storageSnapshot || null,
      identity: sanitizeIdentityEvidence(previous.identity || settings.get('console.identityEvidence', null)),
    };
  }

  function initialState() {
    const id = uuid();
    return { schema: SCHEMA, activeId: id, profiles: [captureLegacy(id)], migratedAt: now() };
  }

  function read() {
    let state = settings.get('consoleProfiles.state', null);
    if (!state || Number(state.schema) !== SCHEMA || !Array.isArray(state.profiles) || !state.profiles.length) {
      state = initialState();
      settings.set('consoleProfiles.state', state);
    }
    if (!state.profiles.some(item => item.id === state.activeId)) {
      state.activeId = state.profiles[0].id;
      settings.set('consoleProfiles.state', state);
    }
    let normalized = false;
    state.profiles = state.profiles.map(profile => {
      const ports = {};
      for (const [name, [, fallback]] of Object.entries(PORT_FIELDS)) {
        ports[name] = port(profile.ports?.[name], fallback);
      }
      const identity = sanitizeIdentityEvidence(profile.identity);
      if (JSON.stringify(ports) === JSON.stringify(profile.ports || {}) && JSON.stringify(identity) === JSON.stringify(profile.identity || {})) return profile;
      normalized = true;
      return { ...profile, ports, identity };
    });
    if (normalized) settings.set('consoleProfiles.state', state);
    if (!state.legacySecretsMigration) {
      const owner = state.profiles.length === 1 ? state.profiles[0].id : null;
      if (owner) migrateLegacySecrets(owner);
      state.legacySecretsMigration = { ownerProfileId: owner, status: owner ? 'migrated' : 'ambiguous-preserved', completedAt: now() };
      settings.set('consoleProfiles.state', state);
    }
    return JSON.parse(JSON.stringify(state));
  }

  function write(state) {
    state.schema = SCHEMA;
    settings.set('consoleProfiles.state', state);
    return state;
  }

  function migrateLegacySecrets(profileId) {
    for (const [binding, legacy] of Object.entries(SECRET_BINDINGS)) {
      const scoped = secretKey(profileId, binding);
      if (!secrets.has(scoped) && secrets.has(legacy)) secrets.set(scoped, secrets.get(legacy));
    }
  }

  function activeId() { return read().activeId; }
  function context() { const state = read(); return { id: state.activeId, revision: Number(state.selectionRevision) || 0 }; }
  function storedContext() {
    const state = settings.get('consoleProfiles.state', null);
    return state?.profiles?.some?.(profile => profile.id === state.activeId)
      ? { id: state.activeId, revision: Number(state.selectionRevision) || 0 } : null;
  }
  function assertContext(expected) {
    const actual = context();
    if (!expected || expected.id !== actual.id || expected.revision !== actual.revision)
      throw Object.assign(new Error(L('The console profile changed. Reload its settings before trying again.', 'Het consoleprofiel is gewijzigd. Laad de instellingen opnieuw voordat je verdergaat.')), { code: 'CONSOLE_PROFILE_CONTEXT_STALE' });
  }

  function getSecret(binding) {
    if (!SECRET_BINDINGS[binding]) throw new Error('Onbekende console-secretbinding.');
    const scoped = secretKey(activeId(), binding);
    return secrets.has(scoped) ? secrets.get(scoped) : '';
  }

  function setSecret(binding, value) {
    if (!SECRET_BINDINGS[binding]) throw new Error('Onbekende console-secretbinding.');
    secrets.set(secretKey(activeId(), binding), value);
    return Boolean(value);
  }

  function ftpTarget() {
    const state = read();
    const profile = state.profiles.find(item => item.id === state.activeId);
    const preferred = settings.get('ftp.port', null) == null ? profile.ftpPorts?.[0] : profile.ports.ftp;
    const ports = consolePorts({ get: key => key === 'ftp.port' ? preferred : profile.ftpPorts });
    return {
      context: { id: profile.id, revision: Number(state.selectionRevision) || 0 },
      host: profile.host, port: ports[0], ports, user: profile.ftpUser,
      password: secrets.get(secretKey(profile.id, 'ftpPassword')),
    };
  }

  function recordFtpPort(expected, connectedPort) {
    assertContext(expected);
    const state = read();
    const profile = state.profiles.find(item => item.id === state.activeId);
    profile.ports.ftp = port(connectedPort, 21);
    settings.set('ftp.port', String(profile.ports.ftp));
    write(state);
  }

  function publicProfile(profile, active) {
    return {
      ...profile,
      active,
      secrets: Object.fromEntries(Object.keys(SECRET_BINDINGS).map(binding => [binding, secrets.has(secretKey(profile.id, binding))])),
    };
  }

  function list() {
    const state = read();
    return { schema: SCHEMA, activeId: state.activeId, context: context(), profiles: state.profiles.map(item => publicProfile(item, item.id === state.activeId)), maxProfiles: MAX_PROFILES };
  }

  function syncActiveFromLegacy() {
    const state = read();
    const index = state.profiles.findIndex(item => item.id === state.activeId);
    state.profiles[index] = captureLegacy(state.activeId, state.profiles[index]);
    write(state);
    return publicProfile(state.profiles[index], true);
  }

  function sanitizeProfile(input, previous = {}) {
    const id = previous.id || uuid();
    const ports = {};
    for (const [name, [, fallback]] of Object.entries(PORT_FIELDS)) ports[name] = port(input.ports?.[name] ?? previous.ports?.[name], fallback);
    const ftpPorts = Array.isArray(input.ftpPorts) ? input.ftpPorts : previous.ftpPorts || ['1337', '2121', '21'];
    const requestedComponents = input.components && typeof input.components === 'object' && !Array.isArray(input.components) ? input.components : {};
    const components = {};
    for (const field of ['firmware', 'hen', 'henVersion', 'kstuffVersion', 'loader']) {
      components[field] = safeText(requestedComponents[field] ?? previous.components?.[field], 64);
    }
    return {
      ...previous,
      id,
      label: safeText(input.label ?? previous.label ?? 'My PS5', 80) || 'My PS5',
      host: validHost(input.host ?? previous.host ?? ''),
      platform: 'PS5', ports,
      ftpPorts: ftpPorts.map(value => String(port(value, 21))).slice(0, 8),
      ftpUser: safeText(input.ftpUser ?? previous.ftpUser, 128),
      components,
      createdAt: Number(previous.createdAt) || now(), updatedAt: now(),
      lastObservedAt: Number(previous.lastObservedAt) || null,
      storageSnapshot: previous.storageSnapshot || null,
      identity: sanitizeIdentityEvidence(previous.identity),
    };
  }

  function apply(profile) {
    settings.set('ftp.host', profile.host);
    settings.set('ftp.ports', profile.ftpPorts);
    settings.set('ftp.port', String(profile.ports.ftp));
    settings.set('ftp.user', profile.ftpUser || '');
    for (const [name, [key]] of Object.entries(PORT_FIELDS)) settings.set(key, profile.ports[name]);
    settings.set('operations.compatibility', { ...(settings.get('operations.compatibility', {}) || {}), ...profile.components });
  }

  function save(input = {}) {
    const state = read();
    const requestedId = safeText(input.id, 64);
    const index = requestedId ? state.profiles.findIndex(item => item.id === requestedId) : -1;
    if (requestedId && index < 0) throw new Error(L('Console profile not found.', 'Consoleprofiel niet gevonden.'));
    if (index < 0 && state.profiles.length >= MAX_PROFILES) throw new Error(L(`At most ${MAX_PROFILES} console profiles.`, `Maximaal ${MAX_PROFILES} consoleprofielen.`));
    const profile = sanitizeProfile(input, index >= 0 ? state.profiles[index] : {});
    if (index >= 0) state.profiles[index] = profile; else state.profiles.push(profile);
    if (input.makeActive === true || !state.activeId) state.activeId = profile.id;
    if (state.activeId === profile.id) state.selectionRevision = (Number(state.selectionRevision) || 0) + 1;
    write(state);
    if (state.activeId === profile.id) apply(profile);
    return list();
  }

  function activate(id) {
    const state = read();
    const profile = state.profiles.find(item => item.id === String(id || ''));
    if (!profile) throw new Error(L('Console profile not found.', 'Consoleprofiel niet gevonden.'));
    state.activeId = profile.id;
    state.selectionRevision = (Number(state.selectionRevision) || 0) + 1;
    write(state);
    apply(profile);
    return { ...list(), requiresReconnect: true, automaticConnectionStarted: false };
  }

  function remove(id) {
    const state = read();
    if (state.profiles.length <= 1) throw new Error(L('The last console profile cannot be removed.', 'Het laatste consoleprofiel kan niet worden verwijderd.'));
    if (state.activeId === String(id || '')) throw new Error(L('Activate another console profile first.', 'Activeer eerst een ander consoleprofiel.'));
    const before = state.profiles.length;
    state.profiles = state.profiles.filter(item => item.id !== String(id || ''));
    if (state.profiles.length === before) throw new Error(L('Console profile not found.', 'Consoleprofiel niet gevonden.'));
    write(state);
    for (const binding of Object.keys(SECRET_BINDINGS)) secrets.set(secretKey(String(id || ''), binding), '');
    return list();
  }

  function comparison() {
    const packet = list();
    return { generatedAt: now(), activeId: packet.activeId, profiles: packet.profiles.map(profile => ({
      id: profile.id, label: profile.label, active: profile.active, host: profile.host || 'unknown',
      firmware: profile.components?.firmware || 'unknown', hen: profile.components?.hen || 'unknown',
      henVersion: profile.components?.henVersion || 'unknown', storage: profile.storageSnapshot || { status: 'unknown' },
      pairing: { remotePlay: profile.secrets.remotePlayKey, sentinel: profile.secrets.sentinelPairingKey },
    })) };
  }

  function identity() {
    const packet = list();
    const profile = packet.profiles.find(item => item.id === packet.activeId);
    const evidence = sanitizeIdentityEvidence(profile?.identity);
    return {
      profileId: profile?.id || null,
      profileLabel: profile?.label || null,
      local: { username: evidence.localUsername, accountIdMasked: evidence.accountIdMasked },
      linkedPsn: { onlineId: evidence.psnOnlineId, linked: evidence.linked },
      provenance: { source: evidence.source, observedAt: evidence.observedAt },
      readOnly: true,
      mutationAvailable: false,
      officialOnlineIdGuidance: 'https://www.playstation.com/support/account/change-psn-online-id/',
    };
  }

  function storageTopology({ roots = [], games = [], telemetry = null } = {}) {
    const local = [...new Set(roots.map(value => path.resolve(String(value))))].map(root => {
      const result = { id: `server:${root}`, scope: 'server', kind: 'mounted-volume', mountpoint: root, filesystem: 'unknown', totalBytes: null, freeBytes: null, readOnly: null, source: 'server-statfs' };
      try {
        const stats = fs.statfsSync(root);
        result.totalBytes = Number(stats.blocks) * Number(stats.bsize);
        result.freeBytes = Number(stats.bavail) * Number(stats.bsize);
        fs.accessSync(root, fs.constants.W_OK); result.readOnly = false;
      } catch (error) { result.error = safeText(error.message, 300); }
      result.games = games.filter(game => String(game.backup_path || game.local_path || '').startsWith(root)).length;
      return result;
    });
    const reported = Array.isArray(telemetry?.volumes) ? telemetry.volumes.slice(0, 16).map((volume, index) => ({
      id: safeText(volume.id || `ps5:${index}`, 80), scope: 'console', kind: ['internal', 'm2', 'usb'].includes(volume.kind) ? volume.kind : 'unknown',
      mountpoint: safeText(volume.mountpoint || 'unknown', 256), filesystem: safeText(volume.filesystem || 'unknown', 32),
      totalBytes: Number.isFinite(Number(volume.totalBytes)) ? Math.max(0, Number(volume.totalBytes)) : null,
      freeBytes: Number.isFinite(Number(volume.freeBytes)) ? Math.max(0, Number(volume.freeBytes)) : null,
      readOnly: typeof volume.readOnly === 'boolean' ? volume.readOnly : null, source: 'chimera-sentinel-0.2',
    })) : [];
    return { generatedAt: now(), profileId: activeId(), provenance: { console: reported.length ? 'chimera-sentinel-0.2' : 'unavailable', server: 'server-statfs' }, volumes: [...reported, ...local] };
  }

  read();
  return { list, save, activate, remove, comparison, identity, syncActiveFromLegacy, activeId, context, storedContext, assertContext, getSecret, setSecret, ftpTarget, recordFtpPort, storageTopology, secretKey };
}

module.exports = { createConsoleProfileService, PORT_FIELDS, SECRET_BINDINGS, SCHEMA, MAX_PROFILES };
  function sanitizeIdentityEvidence(value) {
    const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const clean = (text, max) => safeText(text, max).replace(/[\u0000-\u001f\u007f]/g, '').trim();
    const accountId = clean(input.accountId || input.account_id, 32);
    const existingMask = clean(input.accountIdMasked, 32);
    const onlineId = clean(input.psnOnlineId || input.onlineId || input.online_id, 32);
    const source = ['sentinel', 'save-manager', 'profile-import', 'unknown'].includes(String(input.source || '')) ? String(input.source) : 'unknown';
    return {
      localUsername: clean(input.localUsername || input.local_username || input.username, 64) || null,
      accountIdMasked: /^\*{4,12}[A-F0-9]{4}$/.test(existingMask) ? existingMask : (/^[a-f0-9]{8,16}$/i.test(accountId) ? `${'*'.repeat(Math.max(4, accountId.length - 4))}${accountId.slice(-4).toUpperCase()}` : null),
      psnOnlineId: /^[A-Za-z0-9_-]{3,16}$/.test(onlineId) ? onlineId : null,
      linked: input.linked === true && /^[A-Za-z0-9_-]{3,16}$/.test(onlineId),
      source,
      observedAt: Number.isSafeInteger(Number(input.observedAt || input.observed_at)) && Number(input.observedAt || input.observed_at) > 0 ? Number(input.observedAt || input.observed_at) : null,
    };
  }
