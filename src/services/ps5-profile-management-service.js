'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');

const SCHEMA = 'chimera.ps5-local-profile-operation.v1';
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const REQUIRED_ARCHIVE_FILES = Object.freeze(new Set([
  'avatar.png', 'picture.png', 'online.json',
  'avatar64.dds', 'avatar128.dds', 'avatar260.dds', 'avatar440.dds',
  'picture64.dds', 'picture128.dds', 'picture260.dds', 'picture440.dds',
]));

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function atomicJson(filename, value) { fs.mkdirSync(path.dirname(filename), { recursive: true }); const temp = `${filename}.${process.pid}.tmp`; fs.writeFileSync(temp, JSON.stringify(value, null, 2)); fs.renameSync(temp, filename); }
function uidHex(uid) { return `0x${Number(uid).toString(16).toUpperCase().padStart(8, '0')}`; }
function validUid(value) { const uid = Number(value); if (!Number.isSafeInteger(uid) || uid <= 0 || uid > 0xffffffff) throw failure('Een geldige lokale PS5 user-ID is vereist.', 'PS5_PROFILE_USER_ID'); return uid; }
function validName(value) {
  const name = String(value || '').normalize('NFC').trim();
  if (!name || [...name].length > 16 || Buffer.byteLength(name, 'utf8') > 63 || /[\0-\x1f\x7f]/.test(name)) throw failure('Een lokale PS5-displaynaam moet 1–16 zichtbare tekens bevatten.', 'PS5_PROFILE_NAME');
  return name;
}
function providerReady(probe) {
  const c = probe?.capabilities || {};
  return probe?.available === true && c.profileInventory === true && c.localUsername === true && c.homeScreenNameSync === true && c.avatarRead === true && c.avatarApply === true;
}
function userEvidence(user) { return sha256(JSON.stringify({ uid: user.uid, username: user.username, avatarSha256: user.avatar.sha256 })); }

async function extractCanonicalAvatar(archive) {
  const bytes = Buffer.from(archive || []);
  if (!bytes.length || bytes.length > MAX_ARCHIVE_BYTES) throw failure('Het XAvatar-archief ontbreekt of is te groot.', 'PS5_PROFILE_AVATAR_ARCHIVE');
  let zip;
  try { zip = await JSZip.loadAsync(bytes, { checkCRC32: true }); }
  catch (_) { throw failure('Het XAvatar-archief is beschadigd of ongeldig.', 'PS5_PROFILE_AVATAR_ARCHIVE'); }
  const names = Object.values(zip.files).filter(entry => !entry.dir).map(entry => entry.name).sort();
  if (names.length !== REQUIRED_ARCHIVE_FILES.size || names.some(name => !REQUIRED_ARCHIVE_FILES.has(name)) || [...REQUIRED_ARCHIVE_FILES].some(name => !names.includes(name))) throw failure('Het XAvatar-archief bevat niet exact de toegestane profielbestanden.', 'PS5_PROFILE_AVATAR_ARCHIVE');
  const image = await zip.file('avatar.png').async('nodebuffer');
  if (!image.length || image.length > MAX_AVATAR_BYTES || !image.subarray(0, 8).equals(PNG_MAGIC)) throw failure('avatar.png is ongeldig of te groot.', 'PS5_PROFILE_AVATAR_ARCHIVE');
  for (const name of names.filter(item => item.endsWith('.dds'))) {
    const dds = await zip.file(name).async('nodebuffer');
    if (dds.length < 128 || dds.length > MAX_AVATAR_BYTES || dds.subarray(0, 4).toString('ascii') !== 'DDS ') throw failure('Het XAvatar-archief bevat een ongeldige DDS-textuur.', 'PS5_PROFILE_AVATAR_ARCHIVE', { name });
  }
  return image;
}

function createPs5ProfileManagementService({ provider, stateFile, recoveryRoot, idFactory = () => crypto.randomUUID(), now = Date.now } = {}) {
  if (!provider?.probe || !provider?.listUsers || !provider?.currentAvatar || !provider?.renameUser || !provider?.applyAvatar) throw new TypeError('Een volledige PS5-profielprovider is vereist.');
  fs.mkdirSync(recoveryRoot, { recursive: true });
  let operations = [];
  try { operations = JSON.parse(fs.readFileSync(stateFile, 'utf8')); if (!Array.isArray(operations)) operations = []; } catch (_) { operations = []; }
  let repaired = false;
  for (const operation of operations) if (operation.status === 'applying' || operation.status === 'rolling_back') { operation.status = 'interrupted'; operation.error = 'Onderbroken door herstart; inspecteer en kies expliciet apply of rollback.'; repaired = true; }
  const persist = () => atomicJson(stateFile, operations); if (repaired) persist();
  const find = id => { const operation = operations.find(item => item.id === String(id || '')); if (!operation) throw failure('PS5-profieloperatie niet gevonden.', 'PS5_PROFILE_OPERATION_UNKNOWN'); return operation; };

  async function inspect() {
    const probe = await provider.probe();
    if (!providerReady(probe)) return { available: false, provider: clone(probe), users: [], semantics: { localOnly: true, accountIdentityMutable: false, psnWrite: false, rebootRequiredAfterMutation: true } };
    const listed = await provider.listUsers();
    if (!Array.isArray(listed?.users) || listed.users.length > 16) throw failure('De profielprovider gaf geen begrensde gebruikersinventaris.', 'PS5_PROFILE_PROVIDER_RESPONSE');
    const seen = new Set(); const users = [];
    for (const raw of listed.users) {
      const uid = validUid(raw.uid); if (seen.has(uid)) throw failure('De profielprovider gaf een dubbele user-ID.', 'PS5_PROFILE_PROVIDER_RESPONSE'); seen.add(uid);
      const username = validName(raw.username); const avatar = await provider.currentAvatar({ uid });
      users.push({ uid, uidHex: uidHex(uid), username, foreground: uid === Number(listed.foregroundUid), avatar: { available: Boolean(avatar?.bytes), sha256: avatar?.bytes ? sha256(Buffer.from(avatar.bytes)) : null } });
    }
    return { available: true, observedAt: Number(listed.observedAt || now()), provider: clone(probe), users, semantics: { localOnly: true, accountIdentityMutable: false, psnWrite: false, rebootRequiredAfterMutation: true } };
  }
  async function selected(uid) { const inventory = await inspect(); if (!inventory.available) throw failure('De revision-pinned PS5-profielprovider is niet beschikbaar.', 'PS5_PROFILE_PROVIDER_UNAVAILABLE', inventory.provider); const user = inventory.users.find(item => item.uid === validUid(uid)); if (!user) throw failure('De gekozen lokale PS5-gebruiker bestaat niet in de actuele inventaris.', 'PS5_PROFILE_USER_UNKNOWN'); return { inventory, user }; }
  function baseOperation(kind, user, inventory) {
    const id = String(idFactory()).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
    return { schema: SCHEMA, id, kind, status: 'prepared', createdAt: now(), updatedAt: now(), uid: user.uid, uidHex: user.uidHex, provider: inventory.provider, preconditionDigest: userEvidence(user), snapshot: { username: user.username, avatarSha256: user.avatar.sha256, avatarBackupPath: null, avatarWasDefault: !user.avatar.available }, desired: {}, confirmation: '', rollbackConfirmation: `ROLLBACK PS5 PROFILE ${user.uidHex}`, rebootRequired: true, postRead: null, error: null };
  }
  async function captureAvatar(operation, user) {
    const current = await provider.currentAvatar({ uid: user.uid });
    if (current?.bytes) { const filename = path.join(recoveryRoot, `${operation.id}-${user.uidHex.slice(2)}-avatar.png`); fs.writeFileSync(filename, Buffer.from(current.bytes), { flag: 'wx' }); operation.snapshot.avatarBackupPath = filename; operation.snapshot.avatarSha256 = sha256(Buffer.from(current.bytes)); }
    else if (operation.kind === 'avatar' && operation.provider.capabilities?.avatarClear !== true) throw failure('De huidige standaardavatar kan met deze provider niet exact worden hersteld; toepassen is geblokkeerd.', 'PS5_PROFILE_RECOVERY_UNAVAILABLE');
  }
  async function prepareRename({ uid, name } = {}) {
    const { inventory, user } = await selected(uid); const desiredName = validName(name);
    if (desiredName === user.username) throw failure('De nieuwe displaynaam is gelijk aan de huidige.', 'PS5_PROFILE_NO_CHANGE');
    const operation = baseOperation('rename', user, inventory); operation.desired = { username: desiredName }; operation.confirmation = `RENAME PS5 USER ${user.uidHex}`; await captureAvatar(operation, user); operations.push(operation); persist(); return clone(operation);
  }
  async function prepareAvatar({ uid, archive } = {}) {
    const image = await extractCanonicalAvatar(archive); const { inventory, user } = await selected(uid); const operation = baseOperation('avatar', user, inventory);
    const desiredPath = path.join(recoveryRoot, `${operation.id}-${user.uidHex.slice(2)}-desired.png`); fs.writeFileSync(desiredPath, image, { flag: 'wx' }); operation.desired = { avatarSha256: sha256(image), avatarPath: desiredPath }; operation.confirmation = `APPLY PS5 AVATAR ${user.uidHex}`;
    try { await captureAvatar(operation, user); operations.push(operation); persist(); return clone(operation); }
    catch (error) { fs.rmSync(desiredPath, { force: true }); throw error; }
  }
  async function currentUser(operation) { const inventory = await inspect(); if (!inventory.available) throw failure('De PS5-profielprovider is niet beschikbaar.', 'PS5_PROFILE_PROVIDER_UNAVAILABLE'); const user = inventory.users.find(item => item.uid === operation.uid); if (!user) throw failure('De lokale gebruiker is niet langer aanwezig.', 'PS5_PROFILE_STALE'); return user; }
  async function currentAvatar({ uid } = {}) {
    const { user } = await selected(uid);
    const avatar = await provider.currentAvatar({ uid: user.uid });
    const bytes = avatar?.bytes ? Buffer.from(avatar.bytes) : null;
    return { uid: user.uid, uidHex: user.uidHex, available: Boolean(bytes), sha256: bytes ? sha256(bytes) : null, dataUrl: bytes ? `data:image/png;base64,${bytes.toString('base64')}` : null };
  }
  async function apply({ id, confirmation } = {}) {
    const operation = find(id); if (!['prepared', 'interrupted', 'verification_failed'].includes(operation.status)) throw failure('Deze profieloperatie kan niet worden toegepast vanuit de huidige status.', 'PS5_PROFILE_STATE');
    if (String(confirmation || '') !== operation.confirmation) throw failure(`Typ exact ${operation.confirmation}.`, 'PS5_PROFILE_CONFIRMATION');
    const before = await currentUser(operation); if (userEvidence(before) !== operation.preconditionDigest) throw failure('De lokale gebruiker wijzigde sinds de preflight; maak een nieuw plan.', 'PS5_PROFILE_STALE');
    operation.status = 'applying'; operation.updatedAt = now(); operation.error = null; persist();
    try {
      let providerResult;
      if (operation.kind === 'rename') providerResult = await provider.renameUser({ uid: operation.uid, name: operation.desired.username });
      else providerResult = await provider.applyAvatar({ uid: operation.uid, username: before.username, imageBytes: fs.readFileSync(operation.desired.avatarPath) });
      const after = await currentUser(operation); const verified = operation.kind === 'rename' ? after.username === operation.desired.username && providerResult?.homeScreenNameSynced === true : after.avatar.available && after.avatar.sha256 === providerResult?.currentAvatarSha256;
      if (!verified) throw failure('De post-read kon de profielwijziging niet bevestigen.', 'PS5_PROFILE_POST_READ');
      Object.assign(operation, { status: 'verified', updatedAt: now(), postRead: after, providerResult: clone(providerResult), error: null }); persist(); return clone(operation);
    } catch (error) { Object.assign(operation, { status: error.code === 'PS5_PROFILE_POST_READ' ? 'verification_failed' : 'failed', updatedAt: now(), error: String(error.message || error) }); persist(); throw error; }
  }
  async function rollback({ id, confirmation } = {}) {
    const operation = find(id); if (!['verified', 'verification_failed', 'failed', 'interrupted'].includes(operation.status)) throw failure('Rollback is niet beschikbaar vanuit de huidige status.', 'PS5_PROFILE_ROLLBACK_STATE');
    if (String(confirmation || '') !== operation.rollbackConfirmation) throw failure(`Typ exact ${operation.rollbackConfirmation}.`, 'PS5_PROFILE_CONFIRMATION');
    operation.status = 'rolling_back'; operation.updatedAt = now(); persist();
    try {
      if (operation.kind === 'rename') await provider.renameUser({ uid: operation.uid, name: operation.snapshot.username });
      else if (operation.snapshot.avatarBackupPath) await provider.applyAvatar({ uid: operation.uid, username: operation.snapshot.username, imageBytes: fs.readFileSync(operation.snapshot.avatarBackupPath) });
      else if (operation.provider.capabilities?.avatarClear === true && provider.clearAvatar) await provider.clearAvatar({ uid: operation.uid });
      else throw failure('Deze avatar heeft geen uitvoerbaar herstelpad.', 'PS5_PROFILE_RECOVERY_UNAVAILABLE');
      const after = await currentUser(operation); const restored = operation.kind === 'rename' ? after.username === operation.snapshot.username : operation.snapshot.avatarWasDefault ? !after.avatar.available : after.avatar.available && after.avatar.sha256 === operation.snapshot.avatarSha256;
      if (!restored) throw failure('De post-read kon de rollback niet bevestigen.', 'PS5_PROFILE_ROLLBACK_VERIFY');
      Object.assign(operation, { status: 'rolled_back', updatedAt: now(), postRead: after, error: null }); persist(); return clone(operation);
    } catch (error) { Object.assign(operation, { status: 'rollback_failed', updatedAt: now(), error: String(error.message || error) }); persist(); throw error; }
  }

  return Object.freeze({ apply, currentAvatar, get: id => clone(find(id)), inspect, listOperations: () => clone(operations), prepareAvatar, prepareRename, rollback });
}

module.exports = { SCHEMA, createPs5ProfileManagementService, extractCanonicalAvatar };
