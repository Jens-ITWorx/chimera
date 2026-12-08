'use strict';


const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const RESIDENT_SHA256 = 'cc4512c631eb53dcf74b49f5ac78fbe9132b042a6e5ca52aaed847a5da2a6953';
const UNLOCK_RESIDENT_SHA256 = '562ff1f777a4465ff354e917b07507656720d7790d131af69a4e5b6a02d53920';
const UNLOCK_CLI_SHA256 = 'e445e76bef496893455843ba400415b89a79afde679ca9ed101c38ecb5a5b716';
const INSTALLED_PIPELINE_SHA256 = Object.freeze({
  'host/installed-trophy-definition-catalog-cli.mjs': '6dd9b60b13b1910ba23fb12e0be1a1b7f4975ed0fa45e31342fe092ff6e28b6b',
  'host/installed-trophy-definition-catalog.mjs': 'b470cc680a7062df5a0603e8aa6ae03942d2b57effaad517a57f7e5dee0676c4',
  'host/trp-definition-converter.mjs': '0293ade97e0af5db3f5fbe96176e7b3eb2f9f425dece04f1283b7f37dabb15b5',
  'protocol/trophy-definition-xml.mjs': '4cf023e1ec8de7766b8dd7727bbbe28f000420444fa377431c2ca18b50c2104f',
  'protocol/trp-package.mjs': '7a43e2be837c51ecb8244c13305f8f7858eeca3d13cf88c5d73490ee1da65b05'
});
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_INSTALLED_OUTPUT_BYTES = 8 * 1024 * 1024;
const GRADES = new Set(['platinum', 'gold', 'silver', 'bronze']);

function text(value, label, maximum) {
  if (typeof value !== 'string' || !value || value.length > maximum || Buffer.byteLength(value, 'utf8') > maximum * 4)
    throw new Error(`Live trophy ${label} is invalid.`);
  return value;
}

function optionalText(value, maximum) {
  return typeof value === 'string' && value.length <= maximum &&
    Buffer.byteLength(value, 'utf8') <= maximum * 4 ? value : '';
}

function normalizeCatalog(value) {
  if (!value || value.status !== 'ok' || value.mappingRemoved !== true ||
      value.acquisition?.readOnly !== true || value.acquisition?.persisted !== false ||
      !value.entry?.game || !Array.isArray(value.entry.trophies))
    throw new Error('Live trophy adapter returned an incomplete result.');
  const count = Number(value.entry.game.trophyCount);
  if (!Number.isInteger(count) || count < 1 || count > 128 || value.entry.trophies.length !== count)
    throw new Error('Live trophy count is invalid.');
  const trophies = value.entry.trophies.map((item, index) => {
    if (!item || item.id !== index || !GRADES.has(item.grade) || typeof item.hidden !== 'boolean' ||
        typeof item.observedUnlocked !== 'boolean')
      throw new Error('Live trophy row is invalid.');
    return Object.freeze({ id: index, grade: item.grade, hidden: item.hidden,
      name: text(item.name, 'name', 127),
      description: optionalText(item.description, 255), unlocked: item.observedUnlocked });
  });
  const unlocked = trophies.filter(item => item.unlocked).length;
  return Object.freeze({ available: true, readOnly: true, persisted: false,
    platform: Object.freeze({ family: 'legacy', runsOn: 'ps5', nativePs5: false }),
    capabilities: Object.freeze({ liveInventory: true, exactOneUnlock: false }),
    game: Object.freeze({ title: text(value.entry.game.title, 'title', 127), trophyCount: count }),
    counts: Object.freeze({ total: count, unlocked, locked: count - unlocked }),
    trophies: Object.freeze(trophies), coverage: Object.freeze({ definitions: 'complete',
      unlockState: 'complete', timestamps: 'unavailable' }) });
}

function normalizeInstalledCatalog(value) {
  if (!value || value.status !== 'ok' || value.readOnly !== true || value.persisted !== false ||
      value.identifiersReturned !== false || !Array.isArray(value.entries) ||
      value.count !== value.entries.length || value.count < 0 || value.count > 256)
    throw new Error('Installed trophy adapter returned an incomplete result.');
  const games = value.entries.map(entry => {
    if (!entry?.game || !Array.isArray(entry.trophies) || entry.game.trophyCount !== entry.trophies.length ||
        entry.trophies.length < 1 || entry.trophies.length > 128)
      throw new Error('Installed trophy definition is invalid.');
    const trophies = entry.trophies.map((item, index) => {
      if (!item || item.id !== index || !GRADES.has(item.grade) || typeof item.hidden !== 'boolean')
        throw new Error('Installed trophy row is invalid.');
      return Object.freeze({ id: index, grade: item.grade, hidden: item.hidden,
        name: text(item.name, 'name', 127), description: optionalText(item.description, 255) });
    });
    return Object.freeze({ game: Object.freeze({ title: text(entry.game.title, 'title', 127), trophyCount: trophies.length }),
      trophies: Object.freeze(trophies) });
  });
  return Object.freeze({ available: true, readOnly: true, persisted: false,
    count: games.length, games: Object.freeze(games), coverage: 'definitions-only' });
}

function runAdapterProcess({ executable, cwd, cli, host, releaseKey, expectedSha256, trophyId,
  consent = 'CONSENT_LIVE_ACTIVE_CATALOG', timeoutMs = 45_000 }) {
  return new Promise((resolve, reject) => {
    const installed = consent === 'CONSENT_LIVE_INSTALLED_TROPHY_CATALOG';
    const unlock = consent === 'CONSENT_LEGACY_UNLOCK_ONE_EXECUTE';
    if (!installed && !unlock && consent !== 'CONSENT_LIVE_ACTIVE_CATALOG') throw new Error('Live trophy adapter consent is invalid.');
    const args = installed ? [cli, consent] : unlock
      ? [cli, consent, 'DEBUG_PORT=764', `TROPHY_ID=${trophyId}`, `EXPECTED_SHA256=${expectedSha256}`]
      : [cli, consent, 'FTP_PORT=1337', 'DEBUG_PORT=764', `EXPECTED_SHA256=${expectedSha256}`];
    const outputBound = installed ? MAX_INSTALLED_OUTPUT_BYTES : MAX_OUTPUT_BYTES;
    const inherited = name => process.env[name] ? { [name]: process.env[name] } : {};
    const env = { ...inherited('SystemRoot'), ...inherited('WINDIR'), ...inherited('PATH'),
      ...inherited('PATHEXT'), ...inherited('TEMP'), ...inherited('TMP'), ...inherited('APPDATA'),
      ...inherited('LOCALAPPDATA'), ELECTRON_RUN_AS_NODE: '1', CHIMERA_PS5_HOST: host,
      CHIMERA_TROPHY_RELEASE_KEY_HEX: releaseKey };
    const child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true });
    const stdout = []; let stdoutBytes = 0; let stderr = ''; let settled = false;
    const finish = (error, result) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    };
    child.stdout.on('data', chunk => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > outputBound) {
        child.kill(); finish(new Error('Live trophy adapter output exceeded its bound.')); return;
      }
      stdout.push(Buffer.from(chunk));
    });
    child.stderr.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4096); });
    child.once('error', () => finish(new Error('Live trophy adapter could not be started.')));
    child.once('close', code => finish(code === 0 ? null : new Error(
      `Live trophy adapter failed: ${(stderr.match(/[A-Z][A-Z0-9_]{3,80}/) || ['UNKNOWN'])[0]}`),
    Buffer.concat(stdout, stdoutBytes).toString('utf8')));
    const timer = setTimeout(() => { child.kill(); finish(new Error('Live trophy adapter timed out.')); }, timeoutMs);
  });
}

async function runReadOnlyActiveCatalog(runAdapter, input) {
  try {
    return await runAdapter(input);
  } catch (error) {
    const message = String(error?.message || '');
    if (!/^(?:Live trophy adapter failed: )?LEGACY_QUERY_LOAD_PS5DEBUG_LOAD_BASE_MAP_FAILED$/.test(message))
      throw error;
    return runAdapter(input);
  }
}

function createLiveTrophyCatalogService({ appRoot, settings, secrets,
  adapterRoot = path.resolve(appRoot, '..', 'chimera-ps5-trophy-adapter'),
  expectedElfSha256 = RESIDENT_SHA256, expectedUnlockElfSha256 = UNLOCK_RESIDENT_SHA256,
  expectedUnlockCliSha256 = UNLOCK_CLI_SHA256, runAdapter = runAdapterProcess,
  executable = process.execPath } = {}) {
  if (!appRoot || !settings?.get || !secrets?.get) throw new TypeError('Live trophy dependencies are required.');
  const cli = path.join(adapterRoot, 'host', 'live-active-catalog-cli.mjs');
  const installedCli = path.join(adapterRoot, 'host', 'installed-trophy-definition-catalog-cli.mjs');
  const unlockCli = path.join(adapterRoot, 'host', 'legacy-unlock-ps5debug-cli.mjs');
  const unlockElf = path.join(adapterRoot, 'artifacts', 'chimera-ps5-legacy-unlock-resident.elf');
  const elf = path.join(adapterRoot, 'artifacts', 'chimera-ps5-legacy-query-resident.elf');
  const releaseKey = () => String(secrets.get('trophy.releaseKey') ||
    process.env.CHIMERA_TROPHY_RELEASE_KEY_HEX || '').trim();
  const status = () => {
    if (!fs.existsSync(cli) || !fs.existsSync(elf)) return { available: false, readOnly: true, reason: 'Pinned live trophy adapter is not installed.' };
    const digest = crypto.createHash('sha256').update(fs.readFileSync(elf)).digest('hex');
    if (digest !== expectedElfSha256) return { available: false, readOnly: true, reason: 'Pinned live trophy adapter hash does not match.' };
    if (!/^[a-fA-F0-9]{32}$/.test(releaseKey())) return { available: false, readOnly: true, reason: 'Trophy definition key is not configured.' };
    return { available: true, readOnly: true, persisted: false, adapterVersion: '0.1.0', residentSha256: digest };
  };
  const installedStatus = () => {
    for (const [relative, expected] of Object.entries(INSTALLED_PIPELINE_SHA256)) {
      const file = path.join(adapterRoot, ...relative.split('/'));
      if (!fs.existsSync(file)) return { available: false, readOnly: true, reason: 'Installed trophy catalog adapter is not installed.' };
      const digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      if (digest !== expected) return { available: false, readOnly: true, reason: 'Installed trophy catalog adapter hash does not match.' };
    }
    if (!/^[a-fA-F0-9]{32}$/.test(releaseKey())) return { available: false, readOnly: true, reason: 'Trophy definition key is not configured.' };
    return { available: true, readOnly: true, persisted: false, adapterVersion: '0.1.0' };
  };
  const host = () => {
    const value = String(settings.get('ftp.host', '') || '').trim();
    if (!value || value.length > 253 || /[\0\r\n]/.test(value)) throw new Error('Configure the PS5 host first.');
    return value;
  };
  const unlockStatus = () => {
    if (!fs.existsSync(unlockCli) || !fs.existsSync(unlockElf)) return { available: false, reason: 'Single-trophy unlock adapter is not installed.' };
    const cliDigest = crypto.createHash('sha256').update(fs.readFileSync(unlockCli)).digest('hex');
    const elfDigest = crypto.createHash('sha256').update(fs.readFileSync(unlockElf)).digest('hex');
    if (cliDigest !== expectedUnlockCliSha256 || elfDigest !== expectedUnlockElfSha256)
      return { available: false, reason: 'Single-trophy unlock adapter hash does not match.' };
    return { available: true, exactOne: true, psnContacted: false, elfSha256: elfDigest };
  };
  return Object.freeze({
    status, installedStatus, unlockStatus,
    async activeCatalog() {
      const state = status(); if (!state.available) return state;
      const raw = await runReadOnlyActiveCatalog(runAdapter, { executable, cwd: adapterRoot,
        cli, host: host(), releaseKey: releaseKey(), expectedSha256: state.residentSha256 });
      let parsed;
      try { parsed = JSON.parse(raw); }
      catch { throw new Error('Live trophy adapter returned invalid JSON.'); }
      const catalog = normalizeCatalog(parsed);
      return Object.freeze({ ...catalog, capabilities: Object.freeze({
        ...catalog.capabilities, exactOneUnlock: unlockStatus().available === true }) });
    },
    async installedCatalog() {
      const state = installedStatus(); if (!state.available) return state;
      const raw = await runAdapter({ executable, cwd: adapterRoot, cli: installedCli, host: host(),
        releaseKey: releaseKey(), consent: 'CONSENT_LIVE_INSTALLED_TROPHY_CATALOG' });
      let parsed;
      try { parsed = JSON.parse(raw); }
      catch { throw new Error('Installed trophy adapter returned invalid JSON.'); }
      return normalizeInstalledCatalog(parsed);
    },
    async unlockOne(input = {}) {
      const state = unlockStatus(); if (!state.available) return state;
      const trophyId = Number(input.trophyId);
      if (!Number.isInteger(trophyId) || trophyId < 0 || trophyId >= 128) throw new Error('Select one valid trophy.');
      const before = await this.activeCatalog();
      if (!before.available) throw new Error('Active trophy catalog is unavailable.');
      const trophy = before.trophies[trophyId];
      if (!trophy || trophy.unlocked || trophy.grade === 'platinum') throw new Error('Selected trophy is not eligible for direct unlock.');
      const phrase = `UNLOCK ${trophyId} ${before.game.title}`;
      if (input.confirmation !== phrase) throw new Error(`Exact confirmation required: ${phrase}`);
      const raw = await runAdapter({ executable, cwd: adapterRoot, cli: unlockCli, host: host(),
        releaseKey: '', expectedSha256: state.elfSha256, trophyId,
        consent: 'CONSENT_LEGACY_UNLOCK_ONE_EXECUTE' });
      let result; try { result = JSON.parse(raw); } catch { throw new Error('Single-trophy unlock adapter returned invalid JSON.'); }
      if (result.status !== 'ok' || result.trophyId !== trophyId || result.unlockedAfter !== true ||
          result.mappingRemoved !== true || result.ownedHandleDestroyed !== true || result.psnContacted !== false)
        throw new Error('Single-trophy unlock postcondition is incomplete.');
      const after = await this.activeCatalog();
      if (!after.trophies[trophyId]?.unlocked) throw new Error('Independent trophy unlock verification failed.');
      return { status: 'completed', trophyId, title: trophy.name, counts: after.counts,
        mappingRemoved: true, ownedHandleDestroyed: true, psnContacted: false };
    },
  });
}

module.exports = { RESIDENT_SHA256, UNLOCK_RESIDENT_SHA256, UNLOCK_CLI_SHA256, INSTALLED_PIPELINE_SHA256, createLiveTrophyCatalogService, normalizeCatalog,
  normalizeInstalledCatalog, runAdapterProcess, runReadOnlyActiveCatalog };
