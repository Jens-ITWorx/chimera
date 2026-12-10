'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { L } = require('../core/localized-message');

// Pairing for the native PS5 companion app (CH-1958). The console shows a code on the TV, the owner
// types it into Chimera while signed in, and the app collects a revocable token once. The token only
// opens read-only companion routes; every change still goes through the signed-in command registry.
const CODE_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 3;
const MAX_DEVICES = 8;
const coded = (code, message, statusCode = 400) => Object.assign(new Error(message), { code, statusCode });
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const equalHex = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const cleanName = value => String(value || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40) || 'PS5';

// otherConsoleAddresses: the addresses of the owner's other console profiles. A request from one of
// those is not refused as "not a console" but told to switch to that PS5 in Chimera first, because
// actions always run in the active profile's context.
function createCompanionPairingService({ stateRoot, now = Date.now, randomBytes = crypto.randomBytes, statusProvider = () => ({}), consoleAddress = () => '', otherConsoleAddresses = () => [], actions = null }) {
  const file = path.join(stateRoot, 'companion-devices.json');
  let pending = [];

  function readDevices() {
    try { const parsed = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(parsed.devices) ? parsed.devices : []; }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  function writeDevices(devices) {
    fs.mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
    const temporary = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify({ schema: 1, devices }, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(temporary, file);
  }
  const prune = () => { pending = pending.filter(item => item.expiresAt > now()); };
  const newCode = () => String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, '0');

  // Called by the app, without a session. It can only ask; nothing is granted until the owner approves.
  function start({ deviceName } = {}) {
    prune();
    if (pending.length >= MAX_PENDING) throw coded('COMPANION_TOO_MANY_REQUESTS', L('Too many open pairing requests. Try again in a few minutes.', 'Te veel open koppelverzoeken. Probeer het over een paar minuten opnieuw.'), 429);
    let code;
    do code = newCode(); while (pending.some(item => item.code === code));
    const pollSecret = randomBytes(32).toString('base64url');
    const request = { id: randomBytes(16).toString('hex'), code, deviceName: cleanName(deviceName), pollSecretHash: sha256(pollSecret), createdAt: now(), expiresAt: now() + CODE_TTL_MS, token: null };
    pending.push(request);
    return { pairingId: request.id, code, pollSecret, expiresAt: request.expiresAt };
  }

  // The app asks whether the owner approved; the token is handed out exactly once.
  function poll({ pairingId, pollSecret } = {}) {
    prune();
    const request = pending.find(item => item.id === String(pairingId || ''));
    if (!request || !equalHex(sha256(String(pollSecret || '')), request.pollSecretHash)) throw coded('COMPANION_PAIRING_UNKNOWN', L('This pairing request is unknown or has expired.', 'Dit koppelverzoek is onbekend of verlopen.'), 404);
    if (!request.token) return { state: 'waiting', expiresAt: request.expiresAt };
    const { token, deviceId } = request;
    pending = pending.filter(item => item !== request);
    return { state: 'approved', token, deviceId };
  }

  // Owner, signed in: types the code shown on the TV.
  function approve({ code, name } = {}) {
    prune();
    const typed = String(code || '').replace(/\s+/g, '');
    const request = pending.find(item => item.code === typed && !item.token);
    if (!/^\d{6}$/.test(typed) || !request) throw coded('COMPANION_CODE_UNKNOWN', L('This code is not on any PS5 screen right now. Check the TV and try again.', 'Deze code staat nu op geen enkel PS5-scherm. Kijk op de tv en probeer opnieuw.'));
    const devices = readDevices().filter(device => !device.revokedAt);
    if (devices.length >= MAX_DEVICES) throw coded('COMPANION_TOO_MANY_DEVICES', L('Remove a paired PS5 app before adding another.', 'Verwijder eerst een gekoppelde PS5-app voordat je er een toevoegt.'));
    const token = randomBytes(32).toString('base64url');
    const device = { id: randomBytes(8).toString('hex'), name: cleanName(name || request.deviceName), tokenHash: sha256(token), createdAt: now(), lastUsedAt: null, revokedAt: null };
    writeDevices([...readDevices(), device]);
    request.token = token;
    request.deviceId = device.id;
    return { id: device.id, name: device.name, createdAt: device.createdAt };
  }

  function list() {
    prune();
    return {
      pending: pending.filter(item => !item.token).map(item => ({ deviceName: item.deviceName, expiresAt: item.expiresAt })),
      devices: readDevices().filter(device => !device.revokedAt).map(({ id, name, createdAt, lastUsedAt }) => ({ id, name, createdAt, lastUsedAt })),
    };
  }

  function revoke({ id } = {}) {
    const devices = readDevices();
    const device = devices.find(item => item.id === String(id || '') && !item.revokedAt);
    if (!device) throw coded('COMPANION_DEVICE_UNKNOWN', L('This PS5 app is not paired.', 'Deze PS5-app is niet gekoppeld.'), 404);
    device.revokedAt = now();
    writeDevices(devices);
    return { id: device.id, revoked: true };
  }

  function authenticate(header) {
    const match = /^Bearer ([A-Za-z0-9_-]{20,128})$/.exec(String(header || ''));
    if (!match) return null;
    const hash = sha256(match[1]);
    const devices = readDevices();
    const device = devices.find(item => !item.revokedAt && equalHex(item.tokenHash, hash));
    if (!device) return null;
    if (!device.lastUsedAt || now() - device.lastUsedAt > 60_000) { device.lastUsedAt = now(); writeDevices(devices); }
    return device;
  }

  // HTTP entry for the app. Only these routes exist; the action routes also need the paired app to
  // connect directly from the active console's own address (owner decision 2026-11-06).
  const prefix = '/api/companion/v1';
  const ACTION_ROUTES = { 'GET /library': 'library', 'GET /cover': 'cover', 'POST /installs/plan': 'plan', 'GET /apps': 'apps', 'GET /app-icon': 'appIcon', 'GET /payloads': 'payloads', 'GET /roms': 'roms', 'GET /updates': 'updates', 'GET /activity': 'activity', 'GET /since': 'since', 'GET /trophies': 'trophies', 'GET /trophy-game': 'trophyGame', 'GET /trophy-icon': 'trophyIcon', 'GET /saves': 'saves', 'GET /console': 'consoleInfo', 'POST /apps/plan': 'planApp', 'POST /actions/plan': 'planAction', 'POST /plans/confirm': 'confirm', 'GET /plans/status': 'confirmationStatus' };
  async function handleRequest({ method, pathname, headers = {}, body = {}, query = {}, remoteAddress = '', direct = false }) {
    if (method === 'POST' && pathname === prefix + '/pair/start') return start(body);
    if (method === 'POST' && pathname === prefix + '/pair/poll') return poll(body);
    if (method === 'GET' && pathname === prefix + '/status') {
      const device = authenticate(headers.authorization);
      if (!device) throw coded('COMPANION_UNAUTHORIZED', L('This PS5 app is not paired with Chimera.', 'Deze PS5-app is niet gekoppeld aan Chimera.'), 401);
      return { device: { name: device.name }, ...(await statusProvider()) };
    }
    const action = actions && pathname.startsWith(prefix + '/') ? ACTION_ROUTES[`${method} ${pathname.slice(prefix.length)}`] : null;
    if (action) {
      const device = authenticate(headers.authorization);
      if (!device) throw coded('COMPANION_UNAUTHORIZED', L('This PS5 app is not paired with Chimera.', 'Deze PS5-app is niet gekoppeld aan Chimera.'), 401);
      if (direct && !fromConsole(remoteAddress) && (otherConsoleAddresses() || []).map(plainAddress).includes(plainAddress(remoteAddress))) {
        throw coded('COMPANION_OTHER_CONSOLE', L('Chimera is set to another PS5. Switch to this PS5 in Chimera first.', 'Chimera staat op een andere PS5. Kies eerst deze PS5 in Chimera.'), 409);
      }
      if (!direct || !fromConsole(remoteAddress)) throw coded('COMPANION_NOT_CONSOLE', L('Actions can only be started from the PS5 itself.', 'Acties kunnen alleen vanaf de PS5 zelf gestart worden.'), 403);
      const ip = plainAddress(remoteAddress);
      // The app names the language of its screens; Chimera writes dates and states in it.
      const lang = /^nl\b/i.test(String(headers['accept-language'] || '')) ? 'nl' : 'en';
      return method === 'GET' ? actions[action](device, ip, { ...query, lang }) : actions[action](device, ip, { ...body, lang });
    }
    throw coded('NOT_FOUND', 'Not found.', 404);
  }

  // Owner decision 2026-11-05: on the LAN the PS5 is recognised by its own address, without a code.
  // Only the read-only status, only for a direct connection (never through a proxy), and only for the
  // address of the active console profile. Anything else falls through to the normal checks.
  const plainAddress = value => String(value || '').trim().replace(/^::ffff:/, '').toLowerCase();
  function fromConsole(remoteAddress) {
    const expected = plainAddress(consoleAddress());
    return Boolean(expected) && /^[0-9a-f.:]+$/.test(expected) && plainAddress(remoteAddress) === expected;
  }
  async function consoleStatus() {
    return { device: { name: 'PS5', recognisedBy: 'lan-address' }, ...(await statusProvider()) };
  }

  return { prefix, start, poll, approve, list, revoke, authenticate, handleRequest, fromConsole, consoleStatus };
}

module.exports = { createCompanionPairingService, CODE_TTL_MS };
