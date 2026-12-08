'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const nodeFetch = require('node-fetch');

const PINNED_PS5_PROFILE_PROVIDER = Object.freeze({
  product: 'ps5upload-engine',
  version: '5.4.19',
  revision: 'ec0e5c4e95520f2dc26c226a909dc5a95e385f41',
  protocol: 'ps5upload-profile-http-v1',
});
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function normalizeOrigin(value) {
  let parsed;
  try { parsed = new URL(String(value || 'http://127.0.0.1:19113')); }
  catch (_) { throw failure('PS5Upload-engine-origin is ongeldig.', 'PS5_PROFILE_ENGINE_ORIGIN'); }
  if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) throw failure('De unauthenticated PS5Upload-engine moet uitsluitend via loopback bereikbaar zijn.', 'PS5_PROFILE_ENGINE_ORIGIN');
  return parsed.origin;
}
function normalizeHost(value) {
  const host = String(value || '').trim();
  if (!host || host.length > 253 || !/^[A-Za-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.')) throw failure('Configureer een geldig PS5-hostadres voor de profielprovider.', 'PS5_PROFILE_CONSOLE_HOST');
  return host;
}
function asPngDataUrl(value) {
  if (value == null || value === '') return null;
  const match = String(value).match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  if (!match) throw failure('De profielprovider retourneerde geen geldige PNG-avatar.', 'PS5_PROFILE_PROVIDER_RESPONSE');
  const bytes = Buffer.from(match[1], 'base64');
  if (!bytes.length || bytes.length > MAX_AVATAR_BYTES || !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw failure('De profielprovider retourneerde een ongeldige of te grote PNG-avatar.', 'PS5_PROFILE_PROVIDER_RESPONSE');
  return bytes;
}

function createPs5UploadProfileProvider({ engineOrigin, consoleHost, sharedRoot, fetch = nodeFetch, timeoutMs = 15_000 } = {}) {
  const origin = normalizeOrigin(engineOrigin);
  const host = normalizeHost(consoleHost);
  const rootInput = String(sharedRoot || '').trim();
  if (!rootInput || !path.isAbsolute(rootInput)) throw failure('Een absolute gedeelde profielstagingroot is vereist.', 'PS5_PROFILE_SHARED_ROOT');
  const root = path.resolve(rootInput);
  fs.mkdirSync(root, { recursive: true });
  const addr = `${host}:9114`;

  async function request(route, { method = 'GET', body, timeout = timeoutMs } = {}) {
    const url = new URL(route, `${origin}/`);
    if (url.origin !== origin || (!url.pathname.startsWith('/api/profile/') && url.pathname !== '/api/version')) throw failure('Niet-toegestane PS5Upload-profielroute.', 'PS5_PROFILE_PROVIDER_ROUTE');
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: controller.signal });
      if (!response.ok) throw failure(`PS5Upload-profielroute gaf HTTP ${response.status}.`, 'PS5_PROFILE_PROVIDER_HTTP', { route: url.pathname, status: response.status });
      const result = await response.json();
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw failure('PS5Upload-profielroute retourneerde geen JSON-object.', 'PS5_PROFILE_PROVIDER_RESPONSE');
      return result;
    } catch (error) {
      if (error.code) throw error;
      throw failure(`PS5Upload-profielprovider is niet bereikbaar: ${error.message}`, 'PS5_PROFILE_PROVIDER_UNAVAILABLE');
    } finally { clearTimeout(timer); }
  }

  async function probe() {
    try {
      const version = await request('/api/version');
      const compatible = version.version === PINNED_PS5_PROFILE_PROVIDER.version;
      return { available: compatible, ...PINNED_PS5_PROFILE_PROVIDER, actualVersion: String(version.version || ''), loopbackOnly: true, reason: compatible ? null : 'revision-mismatch', capabilities: { profileInventory: compatible, localUsername: compatible, homeScreenNameSync: compatible, avatarRead: compatible, avatarApply: compatible, avatarClear: false } };
    } catch (error) { return { available: false, ...PINNED_PS5_PROFILE_PROVIDER, loopbackOnly: true, reason: error.code || 'unavailable', capabilities: { profileInventory: false, localUsername: false, homeScreenNameSync: false, avatarRead: false, avatarApply: false, avatarClear: false } }; }
  }
  async function listUsers() {
    const data = await request(`/api/profile/info?addr=${encodeURIComponent(addr)}`);
    if (data.ok !== true || !Array.isArray(data.users)) throw failure('PS5Upload gaf geen geldige lokale gebruikersinventaris.', 'PS5_PROFILE_PROVIDER_RESPONSE');
    const users = data.users.map(item => {
      const uid = Number(item.uid); const uidHex = `0x${uid.toString(16).toUpperCase().padStart(8, '0')}`;
      if (!Number.isSafeInteger(uid) || uid <= 0 || String(item.uid_hex || uidHex).toLowerCase() !== uidHex.toLowerCase()) throw failure('PS5Upload gaf een ongeldige lokale user-ID.', 'PS5_PROFILE_PROVIDER_RESPONSE');
      return { uid, uidHex, username: String(item.username || '').normalize('NFC').slice(0, 64) };
    });
    return { observedAt: Date.now(), foregroundUid: Number(data.uid) || null, users };
  }
  async function currentAvatar({ uid }) {
    const data = await request(`/api/profile/avatar/current?addr=${encodeURIComponent(addr)}&uid=${Number(uid)}`);
    const bytes = asPngDataUrl(data.data_url);
    return { uid: Number(uid), bytes, sha256: bytes ? sha256(bytes) : null };
  }
  async function renameUser({ uid, name }) {
    const result = await request('/api/profile/local-username', { method: 'POST', body: { addr, uid: Number(uid), name: String(name) } });
    if (result.ok !== true) throw failure('PS5Upload kon de lokale displaynaam niet wijzigen.', 'PS5_PROFILE_PROVIDER_MUTATION');
    return { ok: true, homeScreenNameSynced: true };
  }
  async function applyAvatar({ uid, username, imageBytes }) {
    const bytes = Buffer.from(imageBytes || []);
    if (!bytes.length || bytes.length > MAX_AVATAR_BYTES || !bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) throw failure('Alleen een begrensde PNG kan als profielavatar worden toegepast.', 'PS5_PROFILE_AVATAR');
    const filename = path.join(root, `chimera-profile-${Number(uid).toString(16)}-${crypto.randomUUID()}.png`);
    fs.writeFileSync(filename, bytes, { flag: 'wx' });
    try {
      const result = await request('/api/profile/avatar', { method: 'POST', timeout: 120_000, body: { addr, image_path: filename, mode: 'crop', uid: Number(uid), username: String(username) } });
      const copied = Number(result.files_copied || result.filesCopied || 0);
      if (Number(result.uid) !== Number(uid) || copied !== 11) throw failure('PS5Upload kon de volledige profielavatarset niet aantoonbaar toepassen.', 'PS5_PROFILE_PROVIDER_MUTATION');
      const current = await currentAvatar({ uid });
      if (!current.sha256) throw failure('De toegepaste avatar kon niet opnieuw worden gelezen.', 'PS5_PROFILE_PROVIDER_VERIFY');
      return { ok: true, filesCopied: copied, currentAvatarSha256: current.sha256 };
    } finally { fs.rmSync(filename, { force: true }); }
  }

  return Object.freeze({ probe, listUsers, currentAvatar, renameUser, applyAvatar });
}

module.exports = { PINNED_PS5_PROFILE_PROVIDER, createPs5UploadProfileProvider };
