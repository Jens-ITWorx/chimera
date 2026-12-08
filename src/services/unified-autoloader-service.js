'use strict';

const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SAFE_TITLE_ID = /^(?:CUSA|PPSA)[0-9]{5}$/i;
const SAFE_PAYLOAD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:elf|bin)$/i;
const ENTRYPOINTS = new Set(['y2jb', 'bdjb', 'lua']);
const PRESETS = Object.freeze([
  { id: 'safe-minimal', name: 'Safe minimal', entrypoints: ['y2jb'], titleIds: [], payloads: ['pldmgr.elf'], preset: true },
  { id: 'homebrew-services', name: 'Homebrew services', entrypoints: ['y2jb', 'bdjb'], titleIds: [], payloads: ['pldmgr.elf', 'websrv.elf'], preset: true },
  { id: 'diagnostics', name: 'Diagnostics', entrypoints: ['y2jb', 'lua'], titleIds: [], payloads: ['pldmgr.elf', 'klogsrv.elf'], preset: true },
]);

function uniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : []).map((value) => String(value || '').trim()).filter(Boolean))];
}

function parseFirmware(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (!/^\d{1,2}\.\d{2}$/.test(text)) throw new Error('Firmware must use the major.minor format, for example 12.60');
  return Number(text);
}

function normalizeSteps(value, payloads) {
  if (value == null) return payloads.map(fileName => ({ type: 'payload', fileName }));
  if (!Array.isArray(value) || !value.length || value.length > 64) throw new Error('Autoloader steps must contain 1 to 64 entries');
  let syncCount = 0;
  const normalized = value.map(step => {
    if (!step || typeof step !== 'object' || Array.isArray(step)) throw new Error('Every autoloader step must be an object');
    const type = String(step.type || '').toLowerCase();
    if (type === 'payload') {
      const fileName = String(step.fileName || '');
      if (!payloads.includes(fileName)) throw new Error('Autoloader payload step references an unknown payload');
      return { type, fileName };
    }
    if (type === 'wait') {
      const milliseconds = Number(step.milliseconds);
      if (!Number.isInteger(milliseconds) || milliseconds < 1 || milliseconds > 30_000) throw new Error('Autoloader waits must be between 1 and 30000 milliseconds');
      return { type, milliseconds };
    }
    if (type === 'sync') {
      syncCount += 1;
      if (syncCount > 1) throw new Error('The @sync directive can occur at most once');
      return { type };
    }
    throw new Error('Unsupported autoloader step type');
  });
  for (const payload of payloads) if (!normalized.some(step => step.type === 'payload' && step.fileName === payload)) throw new Error(`Autoloader steps omit payload ${payload}`);
  return normalized;
}

function validateProfile(input, { allowPresetId = false } = {}) {
  const id = String(input?.id || '').trim().toLowerCase();
  if (!SAFE_ID.test(id)) throw new Error('Profile id must contain lowercase letters, numbers, and dashes');
  if (!allowPresetId && PRESETS.some((preset) => preset.id === id)) throw new Error('Built-in preset ids cannot be overwritten');
  const name = String(input?.name || '').trim();
  if (!name || name.length > 80) throw new Error('Profile name must contain 1 to 80 characters');
  const entrypoints = uniqueStrings(input?.entrypoints).map((item) => item.toLowerCase());
  if (!entrypoints.length || entrypoints.some((item) => !ENTRYPOINTS.has(item))) throw new Error('Select at least one supported entrypoint');
  const titleIds = uniqueStrings(input?.titleIds).map((item) => item.toUpperCase());
  if (titleIds.length > 32 || titleIds.some((item) => !SAFE_TITLE_ID.test(item))) throw new Error('Title ids must use a supported CUSA/PPSA identifier');
  const payloads = uniqueStrings(input?.payloads);
  if (!payloads.length || payloads.length > 32 || payloads.some((item) => !SAFE_PAYLOAD.test(item))) throw new Error('Payloads must be safe .elf or .bin basenames');
  const firmware = input?.firmware == null || input.firmware === '' ? null : String(input.firmware);
  parseFirmware(firmware);
  const youtubeVersion = String(input?.youtubeVersion || '').trim() || null;
  if (youtubeVersion && !/^\d{2}\.\d{3}\.\d{3}$/.test(youtubeVersion)) throw new Error('YouTube version must use the 00.000.000 format');
  const steps = normalizeSteps(input?.steps, payloads);
  return { id, name, entrypoints, titleIds, payloads, steps, firmware, youtubeVersion, preset: Boolean(input?.preset) };
}

function createUnifiedAutoloaderService({ settings, now = () => Date.now() } = {}) {
  function savedProfiles() {
    const profiles = settings?.get?.('unifiedAutoloader.profiles', []);
    return Array.isArray(profiles) ? profiles : [];
  }

  function findProfile(id) {
    return [...PRESETS, ...savedProfiles()].find((profile) => profile.id === id) || null;
  }

  function previewProfile(profile) {
    const normalized = validateProfile(profile, { allowPresetId: true });
    const payloadNames = normalized.payloads.map((payload) => payload.toLowerCase());
    const warnings = [];
    if (payloadNames.some((name) => name.includes('kstuff')) && payloadNames.some((name) => name.includes('etahen'))) {
      warnings.push('kstuff and etaHEN should not be autoloaded together without an explicit compatibility review.');
    }
    const compatibility = [];
    const firmware = parseFirmware(normalized.firmware);
    if (normalized.entrypoints.includes('y2jb')) {
      if (firmware == null) compatibility.push({ state: 'unknown', key: 'firmware', message: 'Firmware evidence is required for Y2JB compatibility.' });
      else if (firmware < 4.03 || firmware > 12.70) compatibility.push({ state: 'blocked', key: 'firmware', message: 'Official Y2JB documentation supports firmware 4.03 through 12.70.' });
      else compatibility.push({ state: 'compatible', key: 'firmware', message: 'Firmware is within the documented Y2JB range.' });
      const expectedYoutube = firmware != null && firmware >= 12.60 ? '01.000.030' : firmware != null && firmware <= 12.40 ? '01.000.003' : null;
      if (expectedYoutube && normalized.youtubeVersion && normalized.youtubeVersion !== expectedYoutube) compatibility.push({ state: 'blocked', key: 'youtube-version', message: `Documented YouTube version for this firmware is ${expectedYoutube}.` });
      else if (expectedYoutube && !normalized.youtubeVersion) compatibility.push({ state: 'unknown', key: 'youtube-version', message: `Verify YouTube ${expectedYoutube} before live use.` });
      else if (!expectedYoutube && firmware != null) compatibility.push({ state: 'unknown', key: 'youtube-version', message: 'Official documentation does not define a YouTube version for this firmware gap.' });
    }
    const directory = normalized.titleIds.length === 1
      ? `ps5_autoloader_${normalized.titleIds[0]}`
      : 'ps5_autoloader';
    return {
      profile: normalized,
      directory,
      autoloadText: `${normalized.steps.map(step => step.type === 'payload' ? step.fileName : step.type === 'wait' ? `!${step.milliseconds}` : '@sync').join('\n')}\n`,
      warnings,
      compatibility,
      blocked: compatibility.some(item => item.state === 'blocked'),
      contractSource: 'https://github.com/itsPLK/ps5-y2jb-autoloader',
      stages: ['validate-profile', 'resolve-entrypoint', 'stage-on-removable-media', 'operator-review', 'manual-console-load'],
      deployable: false,
      liveMutation: false,
    };
  }

  return {
    list() {
      return {
        entrypoints: [...ENTRYPOINTS],
        presets: PRESETS.map((profile) => ({ ...profile })),
        profiles: savedProfiles(),
        liveDeployment: false,
      };
    },

    save(input) {
      const profile = { ...validateProfile(input), updatedAt: new Date(now()).toISOString() };
      const profiles = savedProfiles();
      const index = profiles.findIndex((item) => item.id === profile.id);
      if (index >= 0) profiles[index] = profile;
      else profiles.push(profile);
      settings?.set?.('unifiedAutoloader.profiles', profiles);
      return profile;
    },

    remove(input = {}) {
      const id = String(input.id || '').trim().toLowerCase();
      if (!SAFE_ID.test(id) || PRESETS.some((preset) => preset.id === id)) throw new Error('Only saved profiles can be removed');
      const profiles = savedProfiles();
      const filtered = profiles.filter((profile) => profile.id !== id);
      settings?.set?.('unifiedAutoloader.profiles', filtered);
      return { removed: filtered.length !== profiles.length, id };
    },

    preview(input = {}) {
      const selected = input.id ? findProfile(String(input.id)) : input.profile;
      if (!selected) throw new Error('Autoloader profile not found');
      return previewProfile(selected);
    },

    recovery(input = {}) {
      const profile = findProfile(String(input.id || ''));
      if (!profile) throw new Error('Autoloader profile not found');
      const preview = previewProfile(profile);
      return {
        profileId: profile.id,
        manifest: {
          schemaVersion: 1,
          generatedAt: new Date(now()).toISOString(),
          directory: preview.directory,
          entrypoints: profile.entrypoints,
          payloads: profile.payloads,
        },
        instructions: [
          'Remove or rename the generated autoload directory on the removable medium.',
          'Boot without the removable medium and verify the console remains stable.',
          'Restore one reviewed payload at a time only after a clean preflight.',
        ],
        automaticRecovery: false,
      };
    },
  };
}

module.exports = { createUnifiedAutoloaderService, PRESETS };
