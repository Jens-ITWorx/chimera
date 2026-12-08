'use strict';

const crypto = require('node:crypto');
const psnApiDefault = require('psn-api');
const { parseTrophySnapshot, snapshotPublicModel } = require('./trophy-snapshot-service');

const ACCESS_TOKEN_KEY = 'trophy.psn.history.access-token';
const REFRESH_TOKEN_KEY = 'trophy.psn.history.refresh-token';
const EXPIRES_AT_KEY = 'trophy.psn.history.expires-at';
const ONLINE_ID = /^[A-Za-z0-9_-]{3,16}$/;
const MAX_TITLES = 1000;
const PAGE_SIZE = 200;

function codedError(code, message) { return Object.assign(new Error(message), { code }); }
function text(value, label, max, pattern) {
  const result = String(value ?? '').trim();
  if (!result || result.length > max || (pattern && !pattern.test(result))) throw codedError('TROPHY_IMPORT_INPUT', `${label} is ongeldig.`);
  return result;
}
function array(value) { return Array.isArray(value) ? value : []; }
function integer(value, fallback = 0) { const number = Number(value); return Number.isSafeInteger(number) && number >= 0 ? number : fallback; }
function titleKey(title) { return `${title.npCommunicationId}|${title.npServiceName}`; }
function titlePlatform(title) {
  if (String(title.npServiceName).toLowerCase() === 'trophy2') return 'PS5';
  const values = String(title.trophyTitlePlatform || '').toUpperCase().split(/[,/\s]+/).filter(Boolean);
  if (values.includes('PS4')) return 'PS4';
  if (values.includes('PS3')) return 'PS3';
  if (values.some(value => value === 'PSVITA' || value === 'VITA')) return 'PSVITA';
  throw codedError('TROPHY_IMPORT_PLATFORM', `Onbekend trophyplatform voor ${title.npCommunicationId}.`);
}
function publicTitle(title) {
  const earned = title.earnedTrophies || {};
  return {
    key: titleKey(title), npCommunicationId: title.npCommunicationId,
    name: String(title.trophyTitleName || title.npCommunicationId),
    platform: titlePlatform(title), service: String(title.npServiceName).toLowerCase(),
    progress: integer(title.progress), earned: integer(earned.bronze) + integer(earned.silver) + integer(earned.gold) + integer(earned.platinum),
    lastUpdatedDateTime: title.lastUpdatedDateTime || null, hidden: title.hiddenFlag === true,
  };
}
function exactAccount(search, requested) {
  const candidates = array(search?.domainResponses).flatMap(domain => array(domain?.results))
    .map(result => result?.socialMetadata).filter(Boolean)
    .filter(account => String(account.onlineId || '').localeCompare(requested, undefined, { sensitivity: 'accent' }) === 0);
  if (candidates.length !== 1) throw codedError('TROPHY_IMPORT_ACCOUNT', `PSN-ID ${requested} kon niet exact en uniek worden gevonden.`);
  return candidates[0];
}
function pageItems(result, keys) {
  for (const key of keys) if (Array.isArray(result?.[key])) return result[key];
  return [];
}
function nextOffset(result, offset, count) {
  const total = integer(result?.totalItemCount ?? result?.totalResults ?? result?.totalCount, offset + count);
  return offset + count < total ? offset + count : null;
}
function groupId(value) { return String(value ?? 'default').trim() || 'default'; }
function grade(value) {
  const normalized = String(value || 'unknown').toLowerCase();
  return ['platinum', 'gold', 'silver', 'bronze'].includes(normalized) ? normalized : 'unknown';
}

function createPsnTrophyHistoryImportService({ repository, secrets, psnApi = psnApiDefault, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), minIntervalMs = 250 }) {
  if (!repository?.save || !repository?.get || !repository?.list) throw new TypeError('Een trophy snapshot repository is vereist.');
  if (!secrets?.set || !secrets?.get || !secrets?.has) throw new TypeError('Een versleutelde secrets store is vereist.');
  const previews = new Map();
  let lastRequestAt = 0;
  let requestCount = 0;

  async function request(call) {
    const wait = Math.max(0, minIntervalMs - (Number(now()) - lastRequestAt));
    if (wait) await sleep(wait);
    lastRequestAt = Number(now()); requestCount += 1;
    return call();
  }
  function storeTokens(tokens) {
    if (!tokens?.accessToken || !tokens?.refreshToken) throw codedError('TROPHY_IMPORT_AUTH', 'PSN gaf geen volledige read-only authenticatietokens terug.');
    secrets.set(ACCESS_TOKEN_KEY, tokens.accessToken);
    secrets.set(REFRESH_TOKEN_KEY, tokens.refreshToken);
    secrets.set(EXPIRES_AT_KEY, String(Number(now()) + integer(tokens.expiresIn, 3600) * 1000));
  }
  async function authorization() {
    if (!secrets.has(ACCESS_TOKEN_KEY)) throw codedError('TROPHY_IMPORT_AUTH', 'Koppel eerst een PSN-sessie voor read-only trophy-import.');
    if (Number(secrets.get(EXPIRES_AT_KEY)) > Number(now()) + 60_000) return { accessToken: secrets.get(ACCESS_TOKEN_KEY) };
    if (!secrets.has(REFRESH_TOKEN_KEY)) throw codedError('TROPHY_IMPORT_AUTH', 'De PSN-sessie is verlopen; koppel opnieuw.');
    const tokens = await request(() => psnApi.exchangeRefreshTokenForAuthTokens(secrets.get(REFRESH_TOKEN_KEY)));
    storeTokens(tokens);
    return { accessToken: tokens.accessToken };
  }
  async function allPages(fetchPage, keys, max = MAX_TITLES) {
    const output = []; let offset = 0;
    while (offset != null) {
      const result = await request(() => fetchPage(offset));
      const items = pageItems(result, keys);
      output.push(...items);
      if (output.length > max) throw codedError('TROPHY_IMPORT_LIMIT', `De import overschrijdt de limiet van ${max} items.`);
      offset = items.length ? nextOffset(result, offset, items.length) : null;
    }
    return output;
  }
  async function authenticate(input = {}) {
    const npsso = text(input.npsso, 'NPSSO-token', 128, /^[A-Za-z0-9._~-]{32,128}$/);
    const accessCode = await request(() => psnApi.exchangeNpssoForAccessCode(npsso));
    const tokens = await request(() => psnApi.exchangeAccessCodeForAuthTokens(accessCode));
    storeTokens(tokens);
    return status();
  }
  function status() {
    return { configured: secrets.has(ACCESS_TOKEN_KEY), readOnlyRemote: true, provider: 'PlayStation Network', supports: ['PS3', 'PS4', 'PS5', 'PSVITA'], preservesEarnedDateTime: true };
  }
  function revoke() {
    secrets.set(ACCESS_TOKEN_KEY, ''); secrets.set(REFRESH_TOKEN_KEY, ''); secrets.set(EXPIRES_AT_KEY, ''); previews.clear();
    return { ...status(), revoked: true, snapshotsRetained: true };
  }
  function listSnapshots(input = {}) {
    return repository.list({ limit: Math.max(1, Math.min(100, integer(input.limit, 25))), offset: integer(input.offset) }).map(snapshotPublicModel);
  }
  function getSnapshot(input = {}) {
    const id = text(input.id, 'snapshot-ID', 80, /^psn-[a-f0-9]{64}$/);
    const record = repository.get(id);
    if (!record) throw codedError('TROPHY_IMPORT_NOT_FOUND', 'De historische trophy-snapshot bestaat niet.');
    return { ...snapshotPublicModel(record), titles: record.snapshot.titles.map(title => ({
      npCommunicationId: title.npCommunicationId, name: title.name, platform: title.platform, service: title.service,
      trophies: title.trophies.map(trophy => ({ trophyId: trophy.trophyId, groupId: trophy.groupId, name: trophy.name, grade: trophy.grade, hidden: trophy.hidden, earned: trophy.earned, earnedDateTime: trophy.earnedDateTime })),
    })) };
  }
  async function preview(input = {}) {
    const onlineId = text(input.onlineId, 'PSN-ID', 16, ONLINE_ID);
    const auth = await authorization(); requestCount = 0;
    const search = await request(() => psnApi.makeUniversalSearch(auth, onlineId, 'SocialAllAccounts'));
    const account = exactAccount(search, onlineId);
    const titles = await allPages(offset => psnApi.getUserTitles(auth, account.accountId, { limit: 800, offset }), ['trophyTitles'], MAX_TITLES);
    const normalized = titles.map(title => ({ ...title, npServiceName: String(title.npServiceName || '').toLowerCase() }));
    for (const title of normalized) {
      text(title.npCommunicationId, 'npCommunicationId', 64, /^[A-Za-z0-9._-]+$/);
      if (!['trophy', 'trophy2'].includes(title.npServiceName)) throw codedError('TROPHY_IMPORT_PLATFORM', 'Onbekende trophyservice ontvangen.');
      titlePlatform(title);
    }
    const previewId = crypto.randomBytes(18).toString('base64url');
    const expiresAt = Number(now()) + 30 * 60 * 1000;
    previews.set(previewId, { account, titles: normalized, expiresAt });
    return { previewId, expiresAt, onlineId: account.onlineId, country: account.country || 'US', language: account.language || 'en', gameCount: normalized.length, games: normalized.map(publicTitle), requestCount };
  }
  async function fetchTitle(auth, accountId, title) {
    const options = { npServiceName: title.npServiceName };
    const groupsResult = await request(() => psnApi.getTitleTrophyGroups(auth, title.npCommunicationId, options));
    const groups = pageItems(groupsResult, ['trophyGroups']).map(item => ({ groupId: groupId(item.trophyGroupId), name: String(item.trophyGroupName || '') }));
    if (!groups.some(item => item.groupId === 'default')) groups.unshift({ groupId: 'default', name: String(title.trophyTitleName || '') });
    const definitions = await allPages(offset => psnApi.getTitleTrophies(auth, title.npCommunicationId, 'all', { ...options, limit: PAGE_SIZE, offset }), ['trophies'], 5000);
    const earned = await allPages(offset => psnApi.getUserTrophiesEarnedForTitle(auth, accountId, title.npCommunicationId, 'all', { ...options, limit: PAGE_SIZE, offset }), ['trophies'], 5000);
    if (definitions.length !== earned.length) throw codedError('TROPHY_IMPORT_MISMATCH', `Definitie/status mismatch voor ${title.npCommunicationId}.`);
    const earnedById = new Map();
    for (const item of earned) {
      const id = integer(item.trophyId, -1);
      if (id < 0 || earnedById.has(id)) throw codedError('TROPHY_IMPORT_MISMATCH', `Dubbel of ongeldig trophy-ID voor ${title.npCommunicationId}.`);
      earnedById.set(id, item);
    }
    const seen = new Set();
    const trophies = definitions.map(item => {
      const id = integer(item.trophyId, -1); const state = earnedById.get(id);
      if (id < 0 || seen.has(id) || !state) throw codedError('TROPHY_IMPORT_MISMATCH', `Definitie/status mismatch voor ${title.npCommunicationId}.`);
      seen.add(id);
      const isEarned = state.earned === true;
      if (isEarned && !state.earnedDateTime) throw codedError('TROPHY_IMPORT_TIMESTAMP', `Originele earnedDateTime ontbreekt voor ${title.npCommunicationId} trophy ${id}.`);
      return {
        groupId: groupId(item.trophyGroupId), trophyId: id, name: String(item.trophyName || ''), grade: grade(item.trophyType),
        hidden: item.trophyHidden === true, earned: isEarned, earnedDateTime: isEarned ? state.earnedDateTime : null,
        progress: isEarned ? 100 : 0, definitionHash: crypto.createHash('sha256').update(JSON.stringify({ id, name: item.trophyName || '', detail: item.trophyDetail || '', type: item.trophyType || '', group: groupId(item.trophyGroupId) })).digest('hex'),
      };
    });
    return {
      npCommunicationId: title.npCommunicationId, titleId: '', contentId: '', name: String(title.trophyTitleName || title.npCommunicationId),
      platform: titlePlatform(title), service: title.npServiceName, groups, trophies,
    };
  }
  async function importSelection(input = {}) {
    const previewId = text(input.previewId, 'previewId', 64, /^[A-Za-z0-9_-]+$/);
    const cached = previews.get(previewId);
    if (!cached || cached.expiresAt <= Number(now())) throw codedError('TROPHY_IMPORT_PREVIEW', 'Deze importpreview is verlopen; laad de PSN-ID opnieuw.');
    const selection = input.selection || {};
    let selected;
    if (selection.mode === 'all') selected = cached.titles;
    else if (selection.mode === 'selected') {
      const keys = [...new Set(array(selection.keys).map(String))];
      if (!keys.length || keys.length > MAX_TITLES) throw codedError('TROPHY_IMPORT_INPUT', 'Selecteer minstens één en maximaal 1000 games.');
      const available = new Map(cached.titles.map(title => [titleKey(title), title]));
      selected = keys.map(key => available.get(key));
      if (selected.some(title => !title)) throw codedError('TROPHY_IMPORT_INPUT', 'De selectie bevat een game buiten de bevroren preview.');
    } else throw codedError('TROPHY_IMPORT_INPUT', 'Kies alle games of een expliciete selectie.');
    const auth = await authorization(); requestCount = 0;
    const titles = [];
    for (const title of selected) titles.push(await fetchTitle(auth, cached.account.accountId, title));
    const parsed = parseTrophySnapshot({
      schemaVersion: 1, provider: { id: 'authorized-psn-readonly', version: 'psn-api-2.18.0' },
      account: { accountId: cached.account.accountId, onlineId: cached.account.onlineId },
      context: { region: String(cached.account.country || 'US').slice(0, 2), language: String(cached.account.language || 'en') },
      fetchedAt: new Date(Number(now())).toISOString(), titles, warnings: [],
    });
    const record = repository.save(parsed, { kind: 'provider-fetch', importedAt: Number(now()), requestCount });
    previews.delete(previewId);
    return { snapshot: snapshotPublicModel(record), games: titles.map(title => ({ npCommunicationId: title.npCommunicationId, name: title.name, platform: title.platform, trophyCount: title.trophies.length, earnedCount: title.trophies.filter(item => item.earned).length })), requestCount };
  }
  return Object.freeze({ status, authenticate, revoke, preview, importSelection, listSnapshots, getSnapshot });
}

module.exports = { createPsnTrophyHistoryImportService, titlePlatform };
