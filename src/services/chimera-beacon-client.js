'use strict';

const crypto = require('crypto');
const dgram = require('dgram');

const BEACON_PORT = 9234;
const REQUEST_PREFIX = 'CHIMERA_DISCOVER/1 ';
const SENTINEL_REQUEST_PREFIX = 'CHIMERA_DISCOVER/2 ';
const SENTINEL_PAIR_PREFIX = 'CHIMERA_PAIR/2 ';
const MAX_PACKET_BYTES = 4_096;
const CAPABILITIES = new Set(['identity', 'temperature', 'uptime', 'firmware', 'memory', 'volumes', 'network', 'errors']);

function safeText(value, limit = 256) {
  return String(value == null ? '' : value).replace(/[\0\r\n]+/g, ' ').trim().slice(0, limit);
}

function temperature(value) {
  return value == null ? null : Number.isFinite(Number(value)) && Number(value) >= -20 && Number(value) <= 150 ? Number(value) : null;
}

function safeInteger(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function parseBeaconResponse(value, expectedNonce) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value || '');
  if (!buffer.length || buffer.length > 2_048) throw new Error('Chimera Beacon-antwoord heeft een ongeldige grootte.');
  let data;
  try { data = JSON.parse(buffer.toString('utf8')); } catch (_) { throw new Error('Chimera Beacon gaf geen geldige JSON.'); }
  if (data?.schema !== 1 || data?.service !== 'chimera-beacon' || data?.nonce !== expectedNonce) throw new Error('Chimera Beacon-identiteit of nonce klopt niet.');
  if (!/^\d+(?:\.\d+){2}$/.test(String(data.version || ''))) throw new Error('Chimera Beacon-versie is ongeldig.');
  return {
    schema: 1, service: 'chimera-beacon', version: data.version,
    uptimeSeconds: Math.max(0, Math.min(Number(data.uptimeSeconds) || 0, Number.MAX_SAFE_INTEGER)),
    model: safeText(data.model || 'unknown', 64).replace(/[^A-Za-z0-9 _-]/g, '_'),
    cpuTemperatureC: temperature(data.cpuTemperatureC), socTemperatureC: temperature(data.socTemperatureC),
    capabilities: Array.isArray(data.capabilities) ? data.capabilities.map(String).filter(item => ['identity', 'temperature', 'uptime'].includes(item)) : [],
    security: { protocol: '0.1', authenticated: false, legacy: true, warning: 'Legacy Beacon 0.1 gebruikt alleen een nonce en beschermt niet tegen LAN-spoofing.' },
  };
}

function hmacHex(key, message) { return crypto.createHmac('sha256', key).update(message, 'utf8').digest('hex'); }

function normalizeSentinelPayload(data) {
  const capabilities = Array.isArray(data.capabilities) ? [...new Set(data.capabilities.map(String).filter(item => CAPABILITIES.has(item)))].slice(0, 16) : [];
  const volumes = capabilities.includes('volumes') && Array.isArray(data.volumes) ? data.volumes.slice(0, 16).map((volume, index) => ({
    id: safeText(volume?.id || `volume-${index}`, 80),
    kind: ['internal', 'm2', 'usb'].includes(volume?.kind) ? volume.kind : 'unknown',
    mountpoint: safeText(volume?.mountpoint || 'unknown', 256), filesystem: safeText(volume?.filesystem || 'unknown', 32),
    totalBytes: safeInteger(volume?.totalBytes), freeBytes: safeInteger(volume?.freeBytes),
    readOnly: typeof volume?.readOnly === 'boolean' ? volume.readOnly : null,
  })) : [];
  return {
    schema: 2, service: 'chimera-sentinel', version: /^\d+(?:\.\d+){2}$/.test(String(data.version || '')) ? String(data.version) : '0.2.0',
    capabilities,
    firmware: capabilities.includes('firmware') ? safeText(data.firmware || 'unavailable', 64) : 'unavailable',
    model: capabilities.includes('identity') ? safeText(data.model || 'unknown', 64).replace(/[^A-Za-z0-9 _-]/g, '_') : 'unknown',
    uptimeSeconds: capabilities.includes('uptime') ? safeInteger(data.uptimeSeconds) : null,
    cpuTemperatureC: capabilities.includes('temperature') ? temperature(data.cpuTemperatureC) : null,
    socTemperatureC: capabilities.includes('temperature') ? temperature(data.socTemperatureC) : null,
    memory: capabilities.includes('memory') ? { totalBytes: safeInteger(data.memory?.totalBytes), availableBytes: safeInteger(data.memory?.availableBytes) } : { totalBytes: null, availableBytes: null },
    volumes,
    network: capabilities.includes('network') ? { state: ['up', 'down'].includes(data.network?.state) ? data.network.state : 'unknown', speedMbps: safeInteger(data.network?.speedMbps) } : { state: 'unavailable', speedMbps: null },
    errors: capabilities.includes('errors') && Array.isArray(data.errors) ? data.errors.slice(0, 32).map(item => safeText(item, 256)) : [],
    security: { protocol: '0.2', authenticated: true, legacy: false, algorithm: 'HMAC-SHA256' },
  };
}

function parseSentinelResponse(value, { expectedNonce, pairingKey, nowSeconds = Math.floor(Date.now() / 1_000), maxSkewSeconds = 30, replayCache = null } = {}) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value || '');
  if (!buffer.length || buffer.length > MAX_PACKET_BYTES) throw new Error('Chimera Sentinel-pakket heeft een ongeldige grootte.');
  let envelope;
  try { envelope = JSON.parse(buffer.toString('utf8')); } catch (_) { throw new Error('Chimera Sentinel gaf geen geldige JSON.'); }
  if (envelope?.schema !== 2 || envelope?.service !== 'chimera-sentinel' || envelope?.nonce !== expectedNonce) throw new Error('Chimera Sentinel-identiteit of nonce klopt niet.');
  const timestamp = Number(envelope.timestamp);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > maxSkewSeconds) throw new Error('Chimera Sentinel-timestamp valt buiten het toegestane venster.');
  if (!/^[A-Za-z0-9+/=]{4,4096}$/.test(String(envelope.payload || ''))) throw new Error('Chimera Sentinel-payload is ongeldig.');
  const supplied = String(envelope.hmac || '').toLowerCase();
  const expected = hmacHex(pairingKey, `response|${expectedNonce}|${timestamp}|${envelope.payload}`);
  if (!/^[a-f0-9]{64}$/.test(supplied) || !crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(expected, 'hex'))) throw new Error('Chimera Sentinel-HMAC is ongeldig.');
  const replayId = `${expectedNonce}:${timestamp}:${supplied}`;
  if (replayCache?.has(replayId)) throw new Error('Chimera Sentinel-replay gedetecteerd.');
  replayCache?.add(replayId);
  let payload;
  try { payload = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8')); } catch (_) { throw new Error('Chimera Sentinel-telemetrie is ongeldig.'); }
  return normalizeSentinelPayload(payload);
}

function buildSentinelRequest(nonce, timestamp, pairingKey) {
  const signature = hmacHex(pairingKey, `discover|${nonce}|${timestamp}`);
  return Buffer.from(`${SENTINEL_REQUEST_PREFIX}${nonce} ${timestamp} ${signature}`, 'ascii');
}

function parsePairResponse(value, { expectedNonce, pairingKey, nowSeconds = Math.floor(Date.now() / 1_000) } = {}) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value || '');
  if (!buffer.length || buffer.length > 1_024) throw new Error('Chimera Sentinel-pairantwoord heeft een ongeldige grootte.');
  let data;
  try { data = JSON.parse(buffer.toString('utf8')); } catch (_) { throw new Error('Chimera Sentinel-pairantwoord is ongeldig.'); }
  if (data?.schema !== 2 || data?.service !== 'chimera-sentinel' || data?.paired !== true || data?.nonce !== expectedNonce) throw new Error('Chimera Sentinel-pairidentiteit klopt niet.');
  const timestamp = Number(data.timestamp);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > 30) throw new Error('Chimera Sentinel-pairtijdstip is ongeldig.');
  const expected = hmacHex(pairingKey, `paired|${expectedNonce}|${timestamp}`);
  const supplied = String(data.hmac || '');
  if (!/^[a-f0-9]{64}$/i.test(supplied) || !crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(expected, 'hex'))) throw new Error('Chimera Sentinel-pairbewijs is ongeldig.');
  return { paired: true, protocol: '0.2', authenticated: true, timestamp };
}

function createChimeraBeaconClient({ settings, timeoutMs = 1_200, pairingKeyProvider = () => '', pairingKeySetter = null } = {}) {
  const replayCache = new Set();
  const host = () => {
    const value = String(settings.get('ftp.host', '') || '').trim();
    if (!value || value.length > 253 || /[\s\0/:]/.test(value)) throw new Error('Configureer eerst een geldig PS5-hostadres.');
    return value;
  };

  function exchange(target, request) {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket('udp4');
      let settled = false;
      const finish = (error, message) => { if (settled) return; settled = true; clearTimeout(timer); socket.close(); error ? reject(error) : resolve(message); };
      const timer = setTimeout(() => finish(new Error('Chimera Sentinel reageerde niet.')), timeoutMs);
      socket.once('error', error => finish(error));
      socket.once('message', message => finish(null, message));
      socket.bind(0, () => socket.send(request, BEACON_PORT, target, error => { if (error) finish(error); }));
    });
  }

  async function probe() {
    const target = host();
    const started = Date.now();
    const pairingKeyHex = String(pairingKeyProvider() || '').trim();
    if (/^[a-f0-9]{64}$/i.test(pairingKeyHex)) {
      const nonce = crypto.randomBytes(16).toString('hex');
      const timestamp = Math.floor(Date.now() / 1_000);
      try {
        const message = await exchange(target, buildSentinelRequest(nonce, timestamp, Buffer.from(pairingKeyHex, 'hex')));
        const telemetry = parseSentinelResponse(message, { expectedNonce: nonce, pairingKey: Buffer.from(pairingKeyHex, 'hex'), replayCache });
        if (replayCache.size > 1_000) replayCache.clear();
        return { checkedAt: Date.now(), host: target, port: BEACON_PORT, online: true, latencyMs: Date.now() - started, telemetry, secure: true };
      } catch (secureError) {
        return { checkedAt: Date.now(), host: target, port: BEACON_PORT, online: false, secure: false, paired: true, downgradeBlocked: true, error: safeText(secureError.message, 500) };
      }
    }
    const nonce = crypto.randomBytes(8).toString('hex');
    try {
      const message = await exchange(target, Buffer.from(`${REQUEST_PREFIX}${nonce}`, 'ascii'));
      return { checkedAt: Date.now(), host: target, port: BEACON_PORT, online: true, latencyMs: Date.now() - started, telemetry: parseBeaconResponse(message, nonce), secure: false, pairingRequired: true };
    } catch (error) { return { checkedAt: Date.now(), host: target, port: BEACON_PORT, online: false, secure: false, pairingRequired: true, error: safeText(error.message, 500) }; }
  }

  async function pair({ rotate = false } = {}) {
    if (typeof pairingKeySetter !== 'function') throw new Error('Sentinel-pairingopslag is niet beschikbaar.');
    let keyHex = String(pairingKeyProvider() || '').trim().toLowerCase();
    if (rotate || !/^[a-f0-9]{64}$/.test(keyHex)) keyHex = crypto.randomBytes(32).toString('hex');
    const nonce = crypto.randomBytes(16).toString('hex');
    const timestamp = Math.floor(Date.now() / 1_000);
    const key = Buffer.from(keyHex, 'hex');
    const proof = hmacHex(key, `pair|${nonce}|${timestamp}`);
    const request = Buffer.from(`${SENTINEL_PAIR_PREFIX}${nonce} ${timestamp} ${keyHex} ${proof}`, 'ascii');
    const response = await exchange(host(), request);
    const result = parsePairResponse(response, { expectedNonce: nonce, pairingKey: key });
    pairingKeySetter(keyHex);
    return { ...result, keyStored: true, keyReturned: false, volatileConsolePairing: true };
  }

  return { probe, pair };
}

module.exports = {
  createChimeraBeaconClient, parseBeaconResponse, parseSentinelResponse, normalizeSentinelPayload,
  buildSentinelRequest, parsePairResponse, hmacHex, BEACON_PORT, REQUEST_PREFIX, SENTINEL_REQUEST_PREFIX,
  SENTINEL_PAIR_PREFIX, MAX_PACKET_BYTES,
};
