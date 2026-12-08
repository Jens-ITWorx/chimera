'use strict';

const crypto = require('crypto');
const nodeFetch = require('node-fetch');

const CAPABILITIES = Object.freeze(['ffpkg', 'ufs2', 'exfat', 'capture-frame']);
const WORKER_ID = /^[a-z0-9][a-z0-9._-]{2,63}$/i;
const REFERENCE = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;

function safeText(value, limit = 256) { return String(value == null ? '' : value).replace(/[\0\r\n]+/g, ' ').trim().slice(0, limit); }
function hmac(key, value) { return crypto.createHmac('sha256', key).update(value, 'utf8').digest('hex'); }
function secretName(id) { return `companionWorker:${id}:pairingKey`; }

function parseSignedEnvelope(envelope, { key, transcript, maxPayloadBytes = 64 * 1024 } = {}) {
  if (!envelope || envelope.schema !== 1 || typeof envelope.payload !== 'string' || typeof envelope.hmac !== 'string') throw new Error('Ongeldig workerantwoord.');
  if (Buffer.byteLength(envelope.payload, 'utf8') > Math.ceil(maxPayloadBytes * 4 / 3) + 8) throw new Error('Workerantwoord is te groot.');
  const expected = hmac(key, `${transcript}|${envelope.payload}`);
  if (!/^[a-f0-9]{64}$/i.test(envelope.hmac) || !crypto.timingSafeEqual(Buffer.from(envelope.hmac, 'hex'), Buffer.from(expected, 'hex'))) throw new Error('Worker-HMAC is ongeldig.');
  let payload;
  try { payload = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8')); } catch (_) { throw new Error('Workerpayload is ongeldig.'); }
  return payload;
}

function createCompanionWorkerService({ settings, secrets, fetchImpl = nodeFetch, now = () => Date.now() } = {}) {
  function workers() { return Array.isArray(settings.get('companion.workers', [])) ? settings.get('companion.workers', []) : []; }
  function publicWorkers() { return workers().map(worker => ({ ...worker, paired: secrets.has(secretName(worker.id)), keyReturned: false })); }

  function save(input = {}) {
    const id = safeText(input.id, 64);
    if (!WORKER_ID.test(id)) throw new Error('Worker-ID moet 3–64 veilige tekens bevatten.');
    const label = safeText(input.label || id, 80) || id;
    let endpoint;
    try { endpoint = new URL(String(input.endpoint || '')); } catch (_) { throw new Error('Ongeldige worker-URL.'); }
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !['', '/'].includes(endpoint.pathname)) throw new Error('Workerendpoint moet een zuivere HTTPS-origin zijn.');
    const normalized = { id, label, endpoint: endpoint.origin, enabled: input.enabled !== false, createdAt: Number(workers().find(item => item.id === id)?.createdAt) || now(), updatedAt: now() };
    const next = workers().filter(item => item.id !== id);
    if (next.length >= 8) throw new Error('Maximaal 8 companion workers.');
    next.push(normalized); settings.set('companion.workers', next);
    return publicWorkers();
  }

  function remove(id) {
    const safe = safeText(id, 64);
    settings.set('companion.workers', workers().filter(item => item.id !== safe));
    secrets.set(secretName(safe), '');
    return publicWorkers();
  }

  function pair(id, { rotate = false } = {}) {
    const worker = workers().find(item => item.id === String(id || ''));
    if (!worker) throw new Error('Companion worker niet gevonden.');
    let key = secrets.get(secretName(worker.id));
    if (key && !rotate) return { schema: 1, worker: { id: worker.id, endpoint: worker.endpoint }, pairingKey: null, alreadyPaired: true, shownOnce: false };
    key = crypto.randomBytes(32).toString('hex'); secrets.set(secretName(worker.id), key);
    return { schema: 1, worker: { id: worker.id, endpoint: worker.endpoint }, pairingKey: key, shownOnce: true, instructions: 'Importeer deze sleutel lokaal in Chimera Worker en wis deze weergave daarna.' };
  }

  async function jsonRequest(worker, route, options = {}) {
    const response = await fetchImpl(`${worker.endpoint}${route}`, { ...options, redirect: 'error', timeout: 8_000, size: 256 * 1024, headers: { Accept: 'application/json', ...(options.headers || {}) } });
    if (!response.ok) throw new Error(`Companion worker antwoordde met HTTP ${response.status}.`);
    return response.json();
  }

  async function capabilities(id) {
    const worker = workers().find(item => item.id === String(id || '') && item.enabled !== false);
    if (!worker) throw new Error('Actieve companion worker niet gevonden.');
    const keyHex = secrets.get(secretName(worker.id));
    if (!/^[a-f0-9]{64}$/i.test(keyHex)) throw new Error('Pair de companion worker eerst.');
    const key = Buffer.from(keyHex, 'hex'); const nonce = crypto.randomBytes(16).toString('hex');
    const envelope = await jsonRequest(worker, '/chimera-worker/v1/capabilities', { headers: { 'X-Chimera-Worker': worker.id, 'X-Chimera-Nonce': nonce, 'X-Chimera-Signature': hmac(key, `capabilities|${worker.id}|${nonce}`) } });
    if (envelope.workerId !== worker.id || envelope.nonce !== nonce) throw new Error('Workeridentiteit of nonce klopt niet.');
    const payload = parseSignedEnvelope(envelope, { key, transcript: `capabilities|${worker.id}|${nonce}` });
    return { worker: { id: worker.id, label: worker.label, endpoint: worker.endpoint }, version: safeText(payload.version, 64), capabilities: Array.isArray(payload.capabilities) ? [...new Set(payload.capabilities.map(String).filter(item => CAPABILITIES.includes(item)))] : [], slots: Array.isArray(payload.slots) ? payload.slots.map(item => safeText(item, 128)).filter(item => REFERENCE.test(item)).slice(0, 64) : [], limits: { maxInputBytes: Number.isSafeInteger(Number(payload.limits?.maxInputBytes)) ? Math.max(0, Number(payload.limits.maxInputBytes)) : null }, authenticated: true, shell: false, arbitraryPaths: false };
  }

  function signedJob(key, workerId, input) {
    const type = String(input.type || '');
    if (!CAPABILITIES.includes(type)) throw new Error('Onondersteund workertype.');
    const artifactId = safeText(input.artifactId, 128); const outputSlot = safeText(input.outputSlot, 128);
    if (!REFERENCE.test(artifactId) || !REFERENCE.test(outputSlot)) throw new Error('Jobs gebruiken uitsluitend vooraf geregistreerde artifact-ID’s en outputslots.');
    const job = { schema: 1, jobId: crypto.randomUUID(), workerId, type, artifactId, outputSlot, createdAt: now(), expiresAt: now() + 5 * 60_000, nonce: crypto.randomBytes(16).toString('hex') };
    const payload = Buffer.from(JSON.stringify(job), 'utf8').toString('base64');
    return { schema: 1, payload, hmac: hmac(key, `job|${workerId}|${job.jobId}|${payload}`), job };
  }

  async function submit(id, input = {}) {
    const status = await capabilities(id);
    if (!status.capabilities.includes(input.type)) throw new Error('Worker heeft deze capability niet bevestigd.');
    if (!status.slots.includes(input.outputSlot)) throw new Error('Worker heeft dit outputslot niet bevestigd.');
    const worker = workers().find(item => item.id === String(id)); const key = Buffer.from(secrets.get(secretName(worker.id)), 'hex');
    const envelope = signedJob(key, worker.id, input);
    const response = await jsonRequest(worker, '/chimera-worker/v1/jobs', { method: 'POST', body: JSON.stringify({ schema: envelope.schema, payload: envelope.payload, hmac: envelope.hmac }), headers: { 'Content-Type': 'application/json' } });
    if (response.workerId !== worker.id || response.jobId !== envelope.job.jobId) throw new Error('Worker-jobidentiteit klopt niet.');
    const result = parseSignedEnvelope(response, { key, transcript: `job-result|${worker.id}|${envelope.job.jobId}` });
    return { jobId: envelope.job.jobId, accepted: result.accepted === true, status: safeText(result.status || 'unknown', 32), workerId: worker.id, secretReturned: false };
  }

  return { list: publicWorkers, save, remove, pair, capabilities, submit, signedJob };
}

module.exports = { createCompanionWorkerService, parseSignedEnvelope, CAPABILITIES };
