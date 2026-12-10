'use strict';
const { L } = require('../core/localized-message');
const { compareVersions } = require('../core/version-compare');
const { RECORDS: UPSTREAM } = require('./upstream-register');

const crypto = require('crypto');
const dgram = require('dgram');

const PS5_DISCOVERY_PORT = 9302;
const PS5_SESSION_PORTS = Object.freeze([9295, 9296, 9297]);
const PS5_PROTOCOL_VERSION = '00030010';
const WORKER_API_PREFIX = '/api/remote-play-worker/v1';
const WORKER_ONLINE_MS = 15_000;
const WORKER_CLOCK_SKEW_MS = 2 * 60_000;
const JOB_TTL_MS = 2 * 60_000;
const JOB_EXECUTION_TTL_MS = 15 * 60_000;
const WORKER_ACTIONS = Object.freeze(['diagnose', 'open-client', 'start-session', 'stop-session', 'install-client', 'update-client']);
const DISPLAY_MODES = Object.freeze(['windowed', 'fullscreen', 'zoom', 'stretch']);

// CH-1904/R10: how the chiaki-ng a helper found relates to the newest observed release.
function compareClientVersion(found, latest) {
  const clean = value => { const match = /^v?(\d+(?:\.\d+){0,3})$/i.exec(String(value || '').trim()); return match ? match[1] : null; };
  const order = clean(found) && clean(latest) ? compareVersions(clean(found), clean(latest)) : null;
  return order == null ? 'unknown' : order < 0 ? 'outdated' : order > 0 ? 'newer' : 'current';
}

function clientSetup() {
  const register = L('Open chiaki-ng once and register your PS5 with your PSN account ID and the code from Settings > System > Remote Play > Link Device on the PS5.', 'Open chiaki-ng één keer en registreer je PS5 met je PSN-account-ID en de code uit Instellingen > Systeem > Remote Play > Apparaat koppelen op de PS5.');
  return [
    { id: 'windows', label: 'Windows', steps: [L('Download the helper above and start it on this PC.', 'Download de helper hierboven en start hem op deze pc.'), L('Choose Install client: the helper downloads the release and checks its published SHA-256.', 'Kies Client installeren: de helper downloadt de release en controleert de gepubliceerde SHA-256.'), register] },
    { id: 'macos', label: 'macOS', steps: [L('Install it with Homebrew: brew install --cask streetpea/streetpea/chiaki-ng', 'Installeer met Homebrew: brew install --cask streetpea/streetpea/chiaki-ng'), L('Download the helper above and start it on this Mac.', 'Download de helper hierboven en start hem op deze Mac.'), register] },
    { id: 'linux', label: 'Linux / Steam Deck', steps: [L('Install it with Flatpak: flatpak install flathub io.github.streetpea.Chiaki4deck', 'Installeer met Flatpak: flatpak install flathub io.github.streetpea.Chiaki4deck'), L('Download the helper above and start it on this computer.', 'Download de helper hierboven en start hem op deze computer.'), register] },
  ];
}

function safeText(value, limit = 256) {
  return String(value == null ? '' : value).replace(/[\0\r\n]+/g, ' ').trim().slice(0, limit);
}

function safeHost(value) {
  const host = String(value || '').trim();
  if (!host || host.length > 253 || /[\s\0/:]/.test(host)) throw new Error(L('Invalid PS5 host address.', 'Ongeldig PS5-hostadres.'));
  return host;
}

function safeOrigin(value) {
  let origin;
  try { origin = new URL(String(value || '')); } catch (_) { throw new Error(L('Invalid Chimera origin.', 'Ongeldige Chimera-origin.')); }
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(origin.hostname);
  if ((origin.protocol !== 'https:' && !(loopback && origin.protocol === 'http:')) || origin.username || origin.password || origin.search || origin.hash || !['', '/'].includes(origin.pathname)) {
    throw new Error(L('The Remote Play worker requires a plain HTTPS origin.', 'De Remote Play-worker vereist een zuivere HTTPS-origin.'));
  }
  return origin.origin;
}

function hmac(key, value) { return crypto.createHmac('sha256', key).update(value, 'utf8').digest('hex'); }
function timingSafeHex(actual, expected) {
  if (!/^[a-f0-9]{64}$/i.test(String(actual || '')) || !/^[a-f0-9]{64}$/i.test(String(expected || ''))) return false;
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}
function encodePayload(value) { return Buffer.from(JSON.stringify(value == null ? {} : value), 'utf8').toString('base64'); }
function decodePayload(value, maxBytes = 64 * 1024) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes * 4 / 3) + 8) throw new Error(L('Worker payload is invalid or too large.', 'Workerpayload is ongeldig of te groot.'));
  try { return JSON.parse(Buffer.from(value, 'base64').toString('utf8')); } catch (_) { throw new Error(L('Worker payload is not valid JSON.', 'Workerpayload is geen geldige JSON.')); }
}

function createWorkerRequestEnvelope({ workerId, key, path, payload = {}, timestamp = Date.now(), nonce = crypto.randomBytes(16).toString('hex') }) {
  const encoded = encodePayload(payload);
  return {
    schema: 1, workerId, timestamp, nonce, payload: encoded,
    hmac: hmac(Buffer.from(key, 'hex'), `request|${path}|${workerId}|${timestamp}|${nonce}|${encoded}`),
  };
}

function parseWorkerResponseEnvelope(envelope, { workerId, key, requestNonce, now = Date.now() } = {}) {
  if (!envelope || envelope.schema !== 1 || envelope.workerId !== workerId || envelope.responseTo !== requestNonce) throw new Error(L('Invalid worker response.', 'Ongeldig workerantwoord.'));
  if (!Number.isSafeInteger(Number(envelope.timestamp)) || Math.abs(now - Number(envelope.timestamp)) > WORKER_CLOCK_SKEW_MS) throw new Error(L('Worker response is outside the allowed time window.', 'Workerantwoord valt buiten het toegestane tijdvenster.'));
  const expected = hmac(Buffer.from(key, 'hex'), `response|${workerId}|${envelope.timestamp}|${envelope.nonce}|${requestNonce}|${envelope.payload}`);
  if (!timingSafeHex(envelope.hmac, expected)) throw new Error(L('Worker response has an invalid HMAC.', 'Workerantwoord heeft een ongeldige HMAC.'));
  return decodePayload(envelope.payload);
}

function searchPacket() { return Buffer.from(`SRCH * HTTP/1.1\ndevice-discovery-protocol-version:${PS5_PROTOCOL_VERSION}\n`, 'ascii'); }
function wakePacket(registrationKey) {
  const key = String(registrationKey || '').trim();
  if (!/^[a-f0-9]{1,8}$/i.test(key)) throw new Error(L('Chiaki registration key must contain 1 to 8 hex characters.', 'Chiaki registration key moet 1 tot 8 hextekens bevatten.'));
  const credential = BigInt(`0x${key}`).toString(10);
  return Buffer.from(
    'WAKEUP * HTTP/1.1\n' +
    'client-type:vr\n' +
    'auth-type:R\n' +
    'model:w\n' +
    'app-type:r\n' +
    `user-credential:${credential}\n` +
    `device-discovery-protocol-version:${PS5_PROTOCOL_VERSION}\n`,
    'ascii',
  );
}

function parseDiscoveryResponse(buffer) {
  const text = Buffer.from(buffer).toString('utf8').replace(/\r/g, '');
  const status = Number(text.match(/^HTTP\/1\.1\s+(\d{3})/m)?.[1] || 0);
  const headers = {};
  for (const line of text.split('\n').slice(1)) {
    const index = line.indexOf(':');
    if (index > 0) headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim().slice(0, 500);
  }
  return {
    status,
    state: status === 200 ? 'ready' : status === 620 ? 'standby' : 'unknown',
    headers,
    console: {
      name: safeText(headers['host-name'], 80) || null,
      type: safeText(headers['host-type'], 32) || null,
      id: safeText(headers['host-id'], 32) || null,
      requestPort: Number(headers['host-request-port']) || null,
      systemVersion: safeText(headers['system-version'], 32) || null,
      runningAppTitleId: safeText(headers['running-app-titleid'], 32) || null,
      runningAppName: safeText(headers['running-app-name'], 160) || null,
    },
  };
}

function udpExchange(host, payload, { waitForResponse = false, timeoutMs = 1_500 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const startedAt = Date.now();
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch (_) {}
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => finish(null, waitForResponse ? null : { sent: true }), timeoutMs);
    socket.once('error', error => finish(error));
    socket.once('message', (message, remote) => finish(null, { ...parseDiscoveryResponse(message), remoteAddress: remote.address, latencyMs: Math.max(0, Date.now() - startedAt) }));
    socket.connect(PS5_DISCOVERY_PORT, host, error => {
      if (error) return finish(error);
      socket.send(payload, sendError => {
        if (sendError) finish(sendError); else if (!waitForResponse) finish(null, { sent: true });
      });
    });
  });
}

function createRemotePlayService({
  settings, secrets, consoleProfiles = null, now = () => Date.now(),
  udpExchangeImpl = udpExchange, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  publicOrigin = process.env.CHIMERA_PUBLIC_ORIGIN || process.env.PORKFOLIO_PUBLIC_ORIGIN || '',
} = {}) {
  const runtimes = new Map();
  const jobs = new Map();
  const usedNonces = new Map();
  let lastDiscovery = null;
  let waking = null;

  const host = () => safeHost(settings.get('ftp.host', ''));
  const targetKey = address => JSON.stringify([consoleProfiles?.activeId?.() || null, address]);
  const targetId = key => crypto.createHash('sha256').update(key).digest('hex');
  const consoleChanged = () => Object.assign(
    new Error(L('The selected PS5 changed. Check Remote Play again.', 'De geselecteerde PS5 is gewijzigd. Controleer Remote Play opnieuw.')),
    { code: 'REMOTE_PLAY_CONSOLE_CHANGED' },
  );
  const consoleTarget = (expectedId) => {
    const address = host(), key = targetKey(address);
    if (expectedId !== undefined && expectedId !== targetId(key)) throw consoleChanged();
    return { address, key };
  };
  function assertTarget(target) {
    if (consoleTarget().key !== target.key) throw consoleChanged();
  }
  const hasRegistrationKey = () => consoleProfiles ? Boolean(consoleProfiles.getSecret('remotePlayKey')) : secrets.has('remotePlay.registrationKey');
  const getRegistrationKey = () => consoleProfiles ? consoleProfiles.getSecret('remotePlayKey') : secrets.get('remotePlay.registrationKey');
  const setRegistrationKey = value => consoleProfiles ? consoleProfiles.setSecret('remotePlayKey', value) : secrets.set('remotePlay.registrationKey', value);
  const workerKeyName = id => `remotePlay.worker:${id}:key`;
  const enrollKeyName = id => `remotePlay.worker:${id}:enrollmentToken`;

  function storedWorkers() {
    const stored = settings.get('remotePlay.workers', []);
    if (!Array.isArray(stored)) return [];
    return stored.filter(item => item && /^[a-z0-9][a-z0-9-]{7,63}$/i.test(String(item.id || ''))).slice(0, 4);
  }
  function saveWorkers(items) { settings.set('remotePlay.workers', items.slice(0, 4)); }

  function cleanup() {
    const current = now();
    for (const [key, seenAt] of usedNonces) if (current - seenAt > WORKER_CLOCK_SKEW_MS * 2) usedNonces.delete(key);
    for (const [id, job] of jobs) {
      const executionExpired = job.status === 'dispatched' && Number(job.dispatchedAt || job.createdAt) + JOB_EXECUTION_TTL_MS <= current;
      if ((job.status === 'queued' && job.expiresAt <= current) || executionExpired) jobs.set(id, { ...job, status: 'expired', completedAt: current, error: executionExpired ? 'Workeractie reageerde niet binnen 15 minuten.' : 'Workerjob is verlopen.' });
      if ((job.completedAt || job.createdAt) < current - 24 * 60 * 60_000) jobs.delete(id);
    }
  }

  function normalizeRuntime(payload = {}) {
    const client = payload.client && typeof payload.client === 'object' ? payload.client : {};
    const session = payload.session && typeof payload.session === 'object' ? payload.session : {};
    const health = payload.streamHealth && typeof payload.streamHealth === 'object' ? payload.streamHealth : null;
    return {
      lastSeenAt: now(),
      version: safeText(payload.version, 40), platform: safeText(payload.platform, 80), hostname: safeText(payload.hostname, 80),
      busyJobId: /^[a-f0-9-]{36}$/i.test(String(payload.busyJobId || '')) ? String(payload.busyJobId) : null,
      client: { installed: client.installed === true, version: safeText(client.version, 80), executable: safeText(client.executable, 80), managed: client.managed === true },
      registeredHosts: Array.isArray(payload.registeredHosts) ? [...new Set(payload.registeredHosts.map(value => safeText(value, 80)).filter(Boolean))].slice(0, 16) : [],
      session: { active: session.active === true, pid: session.pid != null && Number.isSafeInteger(Number(session.pid)) ? Number(session.pid) : null, nickname: safeText(session.nickname, 80), startedAt: Number(session.startedAt) || null, lastExitCode: session.lastExitCode != null && Number.isSafeInteger(Number(session.lastExitCode)) ? Number(session.lastExitCode) : null },
      streamHealth: health ? {
        checkedAt: Number(health.checkedAt) || null,
        resolution: /^\d{2,5}x\d{2,5}$/.test(String(health.resolution || '')) ? String(health.resolution) : null,
        rttMs: Number.isFinite(Number(health.rttMs)) ? Math.max(0, Math.min(60_000, Number(health.rttMs))) : null,
        decoder: safeText(health.decoder, 32) || null,
        packetErrors: Math.max(0, Math.min(1_000_000, Number(health.packetErrors) || 0)),
        duplicateUnits: Math.max(0, Math.min(1_000_000, Number(health.duplicateUnits) || 0)),
        decoderDrops: Math.max(0, Math.min(1_000_000, Number(health.decoderDrops) || 0)),
        status: ['healthy', 'warning', 'degraded'].includes(health.status) ? health.status : 'warning',
      } : null,
      lastError: safeText(payload.lastError, 500) || null,
    };
  }

  function publicWorkers() {
    cleanup();
    const current = now();
    return storedWorkers().map(worker => {
      const runtime = runtimes.get(worker.id) || {};
      return {
        id: worker.id, label: worker.label, createdAt: worker.createdAt, updatedAt: worker.updatedAt,
        paired: secrets.has(workerKeyName(worker.id)), enrollmentPending: secrets.has(enrollKeyName(worker.id)),
        online: Boolean(runtime.lastSeenAt && current - runtime.lastSeenAt <= WORKER_ONLINE_MS),
        lastSeenAt: runtime.lastSeenAt || null, version: runtime.version || null, platform: runtime.platform || null, hostname: runtime.hostname || null,
        busyJobId: runtime.busyJobId || null, client: runtime.client || { installed: false, version: '', executable: '', managed: false },
        registeredHosts: runtime.registeredHosts || [], session: runtime.session || { active: false }, lastError: runtime.lastError || null,
        streamHealth: runtime.streamHealth || null,
      };
    });
  }

  function publicJobs() {
    cleanup();
    return [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20).map(job => ({
      id: job.id, workerId: job.workerId, action: job.action, status: job.status, createdAt: job.createdAt,
      dispatchedAt: job.dispatchedAt || null, completedAt: job.completedAt || null,
      result: job.result || null, error: job.error || null,
    }));
  }

  function status() {
    const configuredHost = (() => { try { return host(); } catch (_) { return ''; } })();
    const key = targetKey(configuredHost);
    const discovery = lastDiscovery?.key === key && now() - lastDiscovery.observation.checkedAt < 30_000 ? lastDiscovery.observation : null;
    const workers = publicWorkers();
    const selected = String(settings.get('remotePlay.workerId', '') || '');
    return {
      host: configuredHost, targetId: configuredHost ? targetId(key) : null, registrationKeyConfigured: hasRegistrationKey(),
      nickname: safeText(settings.get('remotePlay.nickname', 'My PS5'), 80) || 'My PS5',
      clientNickname: safeText(settings.get('remotePlay.clientNickname', discovery?.console?.name || ''), 80),
      displayMode: DISPLAY_MODES.includes(settings.get('remotePlay.displayMode', 'fullscreen')) ? settings.get('remotePlay.displayMode', 'fullscreen') : 'fullscreen',
      port: PS5_DISCOVERY_PORT, sessionPorts: [...PS5_SESSION_PORTS], protocolVersion: PS5_PROTOCOL_VERSION,
      secretStorage: 'AES-256-GCM', lanOnly: true, remoteStreamingEmbedded: false,
      lastDiscovery: discovery, waking: waking?.key === key, workers, selectedWorkerId: workers.some(item => item.id === selected) ? selected : (workers[0]?.id || null), jobs: publicJobs(),
    };
  }

  function companion() {
    const profile = status();
    return {
      checkedAt: now(), officialProject: 'chiaki-ng/chiaki-ng',
      upstream: 'https://github.com/chiaki-ng/chiaki-ng',
      setupGuide: 'https://streetpea.github.io/chiaki-ng/setup/configuration/',
      profile: { nickname: profile.nickname, clientNickname: profile.clientNickname, host: profile.host, console: 'PS5', registrationKeyConfigured: profile.registrationKeyConfigured },
      clients: [
        { platform: 'Windows', command: 'Chimera worker · portable release met gepubliceerde SHA-256-controle' },
        { platform: 'Linux / Steam Deck', command: 'flatpak install flathub io.github.streetpea.Chiaki4deck' },
        { platform: 'macOS', command: 'brew install --cask streetpea/streetpea/chiaki-ng' },
      ],
      workflow: [
        { id: 'Console ontdekken', ready: Boolean(profile.lastDiscovery?.online), owner: 'chimera', detail: 'LAN-discovery via het upstream PS5-protocol op UDP 9302.' },
        { id: 'Wakeprofiel', ready: profile.registrationKeyConfigured, owner: 'chimera', detail: 'Wake gebruikt uitsluitend de versleuteld opgeslagen rp_regist_key.' },
        { id: 'Lokale worker', ready: profile.workers.some(worker => worker.online), owner: 'chimera-worker', detail: 'De HMAC-gepairde worker beheert en start uitsluitend een hash-geverifieerde chiaki-ng-client.' },
        { id: 'chiaki-ng geregistreerd', ready: profile.workers.some(worker => worker.registeredHosts.includes(profile.clientNickname)), owner: 'chiaki-ng', detail: 'PSN Account-ID en Link Device-PIN blijven uitsluitend in de lokale chiaki-ng-configuratie.' },
      ],
      client: {
        latest: { version: UPSTREAM.chiakiNg.upstream.version, date: UPSTREAM.chiakiNg.upstream.date, checkedAt: UPSTREAM.chiakiNg.upstream.checkedAt, source: UPSTREAM.chiakiNg.upstream.source },
        comparison: Object.fromEntries(profile.workers.map(worker => [worker.id, {
          found: worker.client?.installed ? worker.client.version || null : null,
          state: !worker.online ? 'offline' : !worker.client?.installed ? 'missing' : compareClientVersion(worker.client.version, UPSTREAM.chiakiNg.upstream.version),
        }])),
        setup: clientSetup(),
      },
      streaming: { embedded: false, clientSide: true, orchestrated: true, reason: L('Picture, sound and the controller run on the device where chiaki-ng and the controller are; Chimera starts and watches the session.', 'Beeld, audio, controller en haptics draaien native op het apparaat waar chiaki-ng en de controller aanwezig zijn; Chimera orkestreert en bewaakt de sessie.') },
      secretReturned: false,
    };
  }

  function exportProfile() {
    const data = companion();
    return JSON.stringify({
      schema: 2, generatedAt: new Date(now()).toISOString(), project: 'Chimera Remote Play',
      console: data.profile, official: { project: data.officialProject, upstream: data.upstream, setupGuide: data.setupGuide },
      install: data.clients,
      // Owner decision B3 (2026-11-15): Claude control (src/services/ps5-control) keeps its own Remote Play
      // keys in Chimera's encrypted secrets; this note is about the helper for playing on a computer.
      notes: ['Registration key is intentionally not exported.', 'The Chimera worker never receives the PS5 registration key, PlayStation account ID, Link Device PIN, or Chimera login cookie.', 'Claude control keeps its own Remote Play keys encrypted in Chimera (owner decision B3); they are not part of this export.', 'Register the console once in the local chiaki-ng client; Chimera can then discover, wake, start, monitor, and stop the native session.'],
    }, null, 2) + '\n';
  }

  function saveProfile({ nickname, clientNickname, registrationKey, displayMode, workerId } = {}) {
    const name = safeText(nickname || 'My PS5', 80);
    if (!name) throw new Error(L('Give the Remote Play profile a name.', 'Geef het Remote Play-profiel een naam.'));
    const chiakiName = safeText(clientNickname, 80);
    if (displayMode !== undefined && !DISPLAY_MODES.includes(displayMode)) throw new Error(L('Invalid Remote Play display mode.', 'Ongeldige Remote Play-weergavemodus.'));
    if (workerId !== undefined && workerId !== '' && !storedWorkers().some(worker => worker.id === workerId)) throw new Error(L('Remote Play worker not found.', 'Remote Play-worker niet gevonden.'));
    if (registrationKey !== undefined && registrationKey !== '') {
      const key = String(registrationKey).trim().toUpperCase();
      if (!/^[A-F0-9]{1,8}$/.test(key)) throw new Error(L('Chiaki registration key must contain 1 to 8 hex characters.', 'Chiaki registration key moet 1 tot 8 hextekens bevatten.'));
      setRegistrationKey(key);
    }
    settings.set('remotePlay.nickname', name);
    if (clientNickname !== undefined) settings.set('remotePlay.clientNickname', chiakiName);
    if (displayMode !== undefined) settings.set('remotePlay.displayMode', displayMode);
    if (workerId !== undefined) settings.set('remotePlay.workerId', workerId);
    return status();
  }

  async function discoverTarget(target) {
    assertTarget(target);
    const startedAt = now();
    const response = await udpExchangeImpl(target.address, searchPacket(), { waitForResponse: true, timeoutMs: 2_000 });
    assertTarget(target);
    const observation = { checkedAt: now(), online: Boolean(response), latencyMs: response?.latencyMs ?? Math.max(0, now() - startedAt), ...(response || { state: 'offline', status: 0, headers: {}, console: {} }) };
    lastDiscovery = { key: target.key, observation };
    if (observation.console?.name && !settings.get('remotePlay.clientNickname', '')) settings.set('remotePlay.clientNickname', observation.console.name);
    return observation;
  }

  async function discover() { return discoverTarget(consoleTarget()); }

  async function wakeTarget(target, timeoutMs) {
    const check = async () => {
      try { return await discoverTarget(target); }
      catch (error) {
        assertTarget(target);
        return { checkedAt: now(), state: 'offline', online: false };
      }
    };
    const before = await check();
    const result = { host: target.address, before, port: PS5_DISCOVERY_PORT, secretReturned: false };
    assertTarget(target);
    if (before.state === 'ready') return { ...result, ok: true, alreadyReady: true, ready: true, sent: false, checkedAt: now(), after: before };
    const key = getRegistrationKey();
    if (!key) throw new Error(L('Save the Chiaki registration key encrypted first.', 'Sla eerst de Chiaki registration key versleuteld op.'));
    await udpExchangeImpl(target.address, wakePacket(key), { waitForResponse: false, timeoutMs: 2_000 });
    const sentAt = now();
    const deadline = sentAt + Math.max(2_000, Math.min(45_000, Number(timeoutMs) || 30_000));
    let after = before;
    while (now() < deadline) {
      await sleep(1_000);
      after = await check();
      if (after.state === 'ready') break;
    }
    return { ...result, ok: after.state === 'ready', sent: true, ready: after.state === 'ready', sentAt, after };
  }

  async function wake({ timeoutMs = 30_000, targetId: expectedId } = {}) {
    const target = consoleTarget(expectedId);
    if (waking?.key === target.key) return waking.promise;
    const attempt = { key: target.key, promise: wakeTarget(target, timeoutMs) };
    waking = attempt;
    try { return await attempt.promise; }
    finally { if (waking === attempt) waking = null; }
  }

  function pairWorker({ label, serverOrigin } = {}) {
    const workerLabel = safeText(label || 'Remote Play client', 80) || 'Remote Play client';
    let items = storedWorkers();
    const superseded = items.find(item => item.label === workerLabel && secrets.has(enrollKeyName(item.id)) && !runtimes.has(item.id));
    if (superseded) {
      items = items.filter(item => item.id !== superseded.id);
      secrets.set(workerKeyName(superseded.id), '');
      secrets.set(enrollKeyName(superseded.id), '');
      settings.set(`remotePlay.worker:${superseded.id}:enrollmentExpiresAt`, 0);
      for (const [jobId, job] of jobs) if (job.workerId === superseded.id && ['queued', 'dispatched'].includes(job.status)) jobs.set(jobId, { ...job, status: 'cancelled', completedAt: now(), error: L('Replaced an unfinished worker enrollment.', 'Niet-voltooide workerinschrijving vervangen.') });
    }
    if (items.length >= 4) throw new Error(L('At most 4 Remote Play workers. Remove an old worker first.', 'Maximaal 4 Remote Play-workers. Verwijder eerst een oude worker.'));
    const id = `rpw-${crypto.randomBytes(8).toString('hex')}`;
    const createdAt = now();
    const worker = { id, label: workerLabel, createdAt, updatedAt: createdAt };
    const key = crypto.randomBytes(32).toString('hex');
    const enrollmentToken = crypto.randomBytes(32).toString('hex');
    const origin = safeOrigin(publicOrigin || serverOrigin);
    saveWorkers([...items, worker]);
    secrets.set(workerKeyName(id), key);
    secrets.set(enrollKeyName(id), enrollmentToken);
    settings.set(`remotePlay.worker:${id}:enrollmentExpiresAt`, createdAt + 30 * 60_000);
    settings.set('remotePlay.workerId', id);
    return {
      worker: { ...worker, paired: true, enrollmentPending: true, online: false },
      config: { schema: 1, workerId: id, label: worker.label, serverOrigin: origin, enrollmentToken, pollIntervalMs: 2_000 },
      enrollmentExpiresAt: createdAt + 30 * 60_000,
      permanentKeyReturned: false,
    };
  }

  function removeWorker(id) {
    const workerId = String(id || '');
    if (!storedWorkers().some(worker => worker.id === workerId)) throw new Error(L('Remote Play worker not found.', 'Remote Play-worker niet gevonden.'));
    saveWorkers(storedWorkers().filter(worker => worker.id !== workerId));
    secrets.set(workerKeyName(workerId), '');
    secrets.set(enrollKeyName(workerId), '');
    runtimes.delete(workerId);
    for (const [jobId, job] of jobs) if (job.workerId === workerId && ['queued', 'dispatched'].includes(job.status)) jobs.set(jobId, { ...job, status: 'cancelled', completedAt: now(), error: L('Worker removed.', 'Worker verwijderd.') });
    if (settings.get('remotePlay.workerId', '') === workerId) settings.set('remotePlay.workerId', storedWorkers()[0]?.id || '');
    return status();
  }

  function enrollWorker({ workerId, enrollmentToken } = {}) {
    const id = String(workerId || '');
    const worker = storedWorkers().find(item => item.id === id);
    const expected = secrets.get(enrollKeyName(id));
    const expiresAt = Number(settings.get(`remotePlay.worker:${id}:enrollmentExpiresAt`, 0));
    const supplied = String(enrollmentToken || '');
    if (!worker || !/^[a-f0-9]{64}$/i.test(supplied) || !/^[a-f0-9]{64}$/i.test(expected) || !crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(expected, 'hex')) || expiresAt < now()) {
      throw Object.assign(new Error(L('Invalid or expired worker enrollment token.', 'Ongeldig of verlopen worker-inschrijftoken.')), { statusCode: 401 });
    }
    const key = secrets.get(workerKeyName(id));
    if (!/^[a-f0-9]{64}$/i.test(key)) throw Object.assign(new Error(L('Worker key is missing.', 'Workerkey ontbreekt.')), { statusCode: 401 });
    secrets.set(enrollKeyName(id), '');
    return { schema: 1, workerId: id, pairingKey: key, enrolledAt: now(), keyShownOnce: true };
  }

  function prepareJob(workerId, action, input = {}) {
    cleanup();
    if (!WORKER_ACTIONS.includes(action)) throw new Error('Onondersteunde Remote Play-workeractie.');
    const worker = publicWorkers().find(item => item.id === String(workerId || ''));
    if (!worker || !worker.paired) throw new Error(L('Paired Remote Play worker not found.', 'Gepairde Remote Play-worker niet gevonden.'));
    if (!worker.online) throw new Error(L('Remote Play worker is offline. Start or install the worker first.', 'Remote Play-worker is offline. Start of installeer de worker eerst.'));
    if (worker.busyJobId) throw new Error(L('Remote Play worker is already running an action.', 'Remote Play-worker voert al een actie uit.'));
    if ([...jobs.values()].some(job => job.workerId === worker.id && ['queued', 'dispatched'].includes(job.status))) throw new Error(L('A Remote Play action is already pending for this worker.', 'Er staat al een Remote Play-actie voor deze worker open.'));
    const payload = {};
    if (action === 'diagnose' || action === 'start-session') payload.host = host();
    if (action === 'start-session') {
      if (worker.session.active) throw new Error(L('Remote Play is already active on this device.', 'Remote Play is al actief op dit apparaat.'));
      const clientNickname = safeText(input.clientNickname || settings.get('remotePlay.clientNickname', ''), 80);
      const displayMode = DISPLAY_MODES.includes(input.displayMode) ? input.displayMode : status().displayMode;
      if (!clientNickname) throw new Error(L('Select the exact chiaki-ng console name first.', 'Selecteer eerst de exacte chiaki-ng consolenaam.'));
      if (!worker.client.installed) throw new Error(L('chiaki-ng was not found on the selected worker.', 'chiaki-ng is niet op de geselecteerde worker gevonden.'));
      if (worker.registeredHosts.length && !worker.registeredHosts.includes(clientNickname)) throw new Error(L(`chiaki-ng does not know the console “${clientNickname}”. Open the local registration first.`, `chiaki-ng kent de console “${clientNickname}” niet. Open eerst de lokale registratie.`));
      payload.clientNickname = clientNickname;
      payload.displayMode = displayMode;
    }
    return { worker, payload };
  }

  function queueJob(workerId, action, input = {}) {
    const { worker, payload } = prepareJob(workerId, action, input);
    const id = crypto.randomUUID();
    const createdAt = now();
    const job = { id, workerId: worker.id, action, payload, status: 'queued', createdAt, expiresAt: createdAt + JOB_TTL_MS };
    jobs.set(id, job);
    return { ...job, payload: undefined };
  }

  async function startSession(input = {}) {
    if (input.confirmation !== 'START REMOTE PLAY') throw new Error(L('Type exactly: START REMOTE PLAY', 'Typ exact: START REMOTE PLAY'));
    const target = consoleTarget(input.targetId);
    const workerId = String(input.workerId || status().selectedWorkerId || '');
    prepareJob(workerId, 'start-session', input);
    let consoleState = await discoverTarget(target);
    if (consoleState.state === 'standby' && input.wakeIfNeeded !== true) throw Object.assign(
      new Error(L('The PS5 is in rest mode. Confirm that Chimera may wake the console first.', 'De PS5 staat in rustmodus. Bevestig dat Chimera de console eerst mag wekken.')),
      { code: 'REMOTE_PLAY_WAKE_REQUIRED' },
    );
    if (input.wakeIfNeeded === true && ['standby', 'offline'].includes(consoleState.state)) {
      assertTarget(target);
      const wakeResult = await wake({ timeoutMs: 30_000 });
      if (!wakeResult.ready) throw new Error(L('The PS5 did not become ready in time after the wake packet.', 'De PS5 werd niet tijdig gereed na het wakepakket.'));
      consoleState = wakeResult.after;
    }
    assertTarget(target);
    if (consoleState.state !== 'ready') throw new Error(L('The PS5 is not ready for a Remote Play session.', 'De PS5 is niet gereed voor een Remote Play-sessie.'));
    const job = queueJob(workerId, 'start-session', input);
    settings.set('remotePlay.workerId', workerId);
    if (input.clientNickname) settings.set('remotePlay.clientNickname', safeText(input.clientNickname, 80));
    if (DISPLAY_MODES.includes(input.displayMode)) settings.set('remotePlay.displayMode', input.displayMode);
    return { ok: true, console: consoleState, job };
  }

  function workerAction(input = {}) {
    const action = String(input.action || '');
    const phrases = { 'open-client': 'OPEN CHIAKI', 'stop-session': 'STOP REMOTE PLAY', 'install-client': 'INSTALL CHIAKI', 'update-client': 'UPDATE CHIAKI' };
    if (phrases[action] && input.confirmation !== phrases[action]) throw new Error(`Typ exact: ${phrases[action]}`);
    if (action === 'start-session') throw new Error(L('Use the secured Remote Play start flow.', 'Gebruik de beveiligde Remote Play-startflow.'));
    return queueJob(input.workerId || status().selectedWorkerId, action, input);
  }

  function verifyWorkerEnvelope(pathname, envelope) {
    if (!envelope || envelope.schema !== 1 || !/^[a-z0-9][a-z0-9-]{7,63}$/i.test(String(envelope.workerId || ''))) throw Object.assign(new Error(L('Invalid worker request.', 'Ongeldig workerverzoek.')), { statusCode: 401 });
    const id = String(envelope.workerId);
    const keyHex = secrets.get(workerKeyName(id));
    if (!storedWorkers().some(worker => worker.id === id) || !/^[a-f0-9]{64}$/i.test(keyHex)) throw Object.assign(new Error('Onbekende worker.'), { statusCode: 401 });
    const timestamp = Number(envelope.timestamp);
    if (!Number.isSafeInteger(timestamp) || Math.abs(now() - timestamp) > WORKER_CLOCK_SKEW_MS) throw Object.assign(new Error(L('Worker clock or time window is invalid.', 'Workerklok of tijdvenster is ongeldig.')), { statusCode: 401 });
    if (!/^[a-f0-9]{32}$/i.test(String(envelope.nonce || ''))) throw Object.assign(new Error(L('Invalid worker nonce.', 'Ongeldige workernonce.')), { statusCode: 401 });
    const nonceKey = `${id}:${envelope.nonce}`;
    cleanup();
    if (usedNonces.has(nonceKey)) throw Object.assign(new Error('Workerverzoek is al verwerkt.'), { statusCode: 409 });
    const expected = hmac(Buffer.from(keyHex, 'hex'), `request|${pathname}|${id}|${timestamp}|${envelope.nonce}|${envelope.payload}`);
    if (!timingSafeHex(envelope.hmac, expected)) throw Object.assign(new Error(L('Worker HMAC is invalid.', 'Worker-HMAC is ongeldig.')), { statusCode: 401 });
    const payload = decodePayload(envelope.payload);
    usedNonces.set(nonceKey, now());
    return { id, keyHex, payload, requestNonce: envelope.nonce };
  }

  function responseEnvelope({ id, keyHex, requestNonce }, payload) {
    const timestamp = now();
    const nonce = crypto.randomBytes(16).toString('hex');
    const encoded = encodePayload(payload);
    return {
      schema: 1, workerId: id, timestamp, nonce, responseTo: requestNonce, payload: encoded,
      hmac: hmac(Buffer.from(keyHex, 'hex'), `response|${id}|${timestamp}|${nonce}|${requestNonce}|${encoded}`),
    };
  }

  function recordJobResult(workerId, result) {
    if (!result || !/^[a-f0-9-]{36}$/i.test(String(result.jobId || ''))) return;
    const job = jobs.get(String(result.jobId));
    if (!job || job.workerId !== workerId || !['queued', 'dispatched'].includes(job.status)) return;
    const success = result.success === true;
    jobs.set(job.id, {
      ...job, status: success ? 'completed' : 'failed', completedAt: now(),
      result: success ? {
        message: safeText(result.message, 500),
        client: result.client && typeof result.client === 'object' ? { installed: result.client.installed === true, version: safeText(result.client.version, 80), executable: safeText(result.client.executable, 80), managed: result.client.managed === true } : null,
        registeredHosts: Array.isArray(result.registeredHosts) ? result.registeredHosts.map(value => safeText(value, 80)).slice(0, 16) : undefined,
      } : null,
      error: success ? null : safeText(result.error || 'Workeractie mislukt.', 500),
    });
  }

  function handleWorkerPoll(envelope) {
    const verified = verifyWorkerEnvelope(`${WORKER_API_PREFIX}/poll`, envelope);
    const statusPayload = verified.payload?.status;
    if (statusPayload && typeof statusPayload === 'object' && !Array.isArray(statusPayload)) runtimes.set(verified.id, normalizeRuntime(statusPayload));
    recordJobResult(verified.id, verified.payload?.result);
    const runtime = runtimes.get(verified.id) || {};
    if (runtime.busyJobId) {
      const active = jobs.get(runtime.busyJobId);
      if (active && active.workerId === verified.id && active.status === 'queued') jobs.set(active.id, { ...active, status: 'dispatched', dispatchedAt: now() });
    }
    let job = null;
    if (!runtime.busyJobId) {
      job = [...jobs.values()].sort((a, b) => a.createdAt - b.createdAt).find(item => item.workerId === verified.id && item.status === 'queued' && item.expiresAt > now()) || null;
    }
    return responseEnvelope(verified, { serverTime: now(), pollAfterMs: 2_000, job: job ? { id: job.id, action: job.action, payload: job.payload, createdAt: job.createdAt, expiresAt: job.expiresAt } : null });
  }

  function handleWorkerRequest(pathname, body) {
    if (pathname === `${WORKER_API_PREFIX}/enroll`) return enrollWorker(body);
    if (pathname === `${WORKER_API_PREFIX}/poll`) return handleWorkerPoll(body);
    throw Object.assign(new Error(L('Remote Play worker endpoint not found.', 'Remote Play-workerendpoint niet gevonden.')), { statusCode: 404 });
  }

  return {
    status, companion, exportProfile, saveProfile, discover, wake,
    pairWorker, removeWorker, startSession, workerAction, handleWorkerRequest,
    publicWorkers, publicJobs,
  };
}

module.exports = {
  createRemotePlayService, createWorkerRequestEnvelope, parseWorkerResponseEnvelope,
  searchPacket, wakePacket, parseDiscoveryResponse, udpExchange, compareClientVersion,
  PS5_DISCOVERY_PORT, PS5_SESSION_PORTS, PS5_PROTOCOL_VERSION, WORKER_API_PREFIX, WORKER_ACTIONS, DISPLAY_MODES,
};
