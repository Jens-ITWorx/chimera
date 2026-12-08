'use strict';

const nodeFetch = require('node-fetch');

const WIKIPEDIA_API = 'https://en.wikipedia.org/w/api.php';
const COVER_HOST = 'upload.wikimedia.org';
const PORTRAIT_RATIO_MIN = 0.52;
const PORTRAIT_RATIO_MAX = 0.86;
const REQUEST_INTERVAL_MS = 900;
let requestTail = Promise.resolve();
let nextRequestAt = 0;

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
}

function rateLimitedFetch(url, options, fetchImpl) {
  if (fetchImpl !== nodeFetch) return fetchImpl(url, options);
  const request = requestTail.then(async () => {
    await wait(nextRequestAt - Date.now());
    nextRequestAt = Date.now() + REQUEST_INTERVAL_MS;
    let response = await fetchImpl(url, options);
    if (response.status === 429) {
      const retryAfterSeconds = Math.min(15, Math.max(2, Number(response.headers?.get?.('retry-after') || 3)));
      await wait(retryAfterSeconds * 1000);
      nextRequestAt = Date.now() + REQUEST_INTERVAL_MS;
      response = await fetchImpl(url, options);
    }
    return response;
  });
  requestTail = request.catch(() => {});
  return request;
}

function normalizedWords(value) {
  const romanNumbers = new Map([['ii', '2'], ['iii', '3'], ['iv', '4'], ['v', '5'], ['vi', '6']]);
  return String(value || '')
    .toLocaleLowerCase('en')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[™®©]/g, '')
    .replace(/\b(?:playstation|ps4|ps5)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .map(word => romanNumbers.get(word) || word)
    .filter(word => word.length > 1 || /^\d+$/.test(word));
}

function candidateScore(title, pageTitle, index = 99) {
  const wanted = new Set(normalizedWords(title));
  const found = new Set(normalizedWords(pageTitle));
  if (!wanted.size || !found.size) return -1;
  let overlap = 0;
  for (const word of wanted) if (found.has(word)) overlap += 1;
  const coverage = overlap / wanted.size;
  const precision = overlap / found.size;
  const wantedNumbers = [...wanted].filter(word => /^\d+$/.test(word));
  const foundNumbers = [...found].filter(word => /^\d+$/.test(word));
  const numberScore = wantedNumbers.length
    ? (wantedNumbers.join(',') === foundNumbers.join(',') ? 8 : -20)
    : 0;
  return (coverage * 70) + (precision * 20) + numberScore + (/video game/i.test(pageTitle) ? 5 : 0) + Math.max(0, 4 - Number(index || 0));
}

function titleNumbersMatch(title, candidateTitle) {
  const numbers = value => normalizedWords(value).filter(word => /^\d+$/.test(word)).join(',');
  const wanted = numbers(title);
  return wanted === numbers(candidateTitle);
}

function titlesStronglyMatch(title, candidateTitle) {
  const wanted = normalizedWords(title);
  const found = new Set(normalizedWords(candidateTitle));
  if (!wanted.length || !found.size || !titleNumbersMatch(title, candidateTitle)) return false;
  const editionWords = new Set([
    'collection', 'complete', 'definitive', 'deluxe', 'edition', 'enhanced',
    'gold', 'legacy', 'remake', 'remastered', 'reprobed', 'rebrushed',
    'royal', 'ultimate',
  ]);
  const requiredEditionWords = wanted.filter(word => editionWords.has(word));
  if (requiredEditionWords.some(word => !found.has(word))) return false;
  const overlap = wanted.filter(word => found.has(word)).length;
  return overlap / wanted.length >= 0.75;
}

function isUsablePortrait(original) {
  const width = Number(original?.width || 0);
  const height = Number(original?.height || 0);
  if (width < 160 || height < 240) return false;
  const ratio = width / height;
  if (ratio < PORTRAIT_RATIO_MIN || ratio > PORTRAIT_RATIO_MAX) return false;
  try {
    const url = new URL(original.source);
    return url.protocol === 'https:'
      && url.hostname === COVER_HOST
      && !url.username
      && !url.password;
  } catch (_) {
    return false;
  }
}

function selectPortraitCover(pages, title) {
  return (Array.isArray(pages) ? pages : [])
    .filter(page => isUsablePortrait(page?.original))
    .map(page => ({ page, score: candidateScore(title, page.title, page.index) }))
    .filter(item => item.score >= 55 && titlesStronglyMatch(title, item.page.title))
    .sort((a, b) => b.score - a.score)[0]?.page || null;
}

function wikipediaParams(search) {
  return new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: search,
    gsrnamespace: '0',
    gsrlimit: '8',
    prop: 'pageimages|info',
    piprop: 'original',
    pilicense: 'any',
    inprop: 'url',
    format: 'json',
    formatversion: '2',
    origin: '*',
  });
}

async function fetchJson(url, options, fetchImpl, label) {
  const response = await rateLimitedFetch(url, options, fetchImpl);
  if (!response.ok) throw new Error(`${label} HTTP ${response.status}`);
  return response.json();
}

async function fetchWikipediaCover(cleanTitle, fetchImpl = nodeFetch) {
  const query = normalizedWords(cleanTitle).join(' ');
  if (!query) return null;
  const requestOptions = {
    headers: {
      'User-Agent': 'Chimera/2.0 (personal game library; respectful cached cover enrichment)',
      Accept: 'application/json',
    },
    redirect: 'follow',
    timeout: 15000,
  };
  const payload = await fetchJson(`${WIKIPEDIA_API}?${wikipediaParams(query)}`, requestOptions, fetchImpl, 'Cover catalog');
  let page = selectPortraitCover(payload?.query?.pages, cleanTitle);

  // Generator results can omit non-free lead art. Resolve the strongest
  // matching article titles directly before concluding that no cover exists.
  if (!page) {
    const matchingTitles = (payload?.query?.pages || [])
      .map(candidate => ({ candidate, score: candidateScore(cleanTitle, candidate.title, candidate.index) }))
      .filter(item => item.score >= 55 && titlesStronglyMatch(cleanTitle, item.candidate.title))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(item => item.candidate.title);
    if (matchingTitles.length) {
      const params = new URLSearchParams({
        action: 'query',
        titles: matchingTitles.join('|'),
        prop: 'pageimages|info',
        piprop: 'original',
        pilicense: 'any',
        inprop: 'url',
        format: 'json',
        formatversion: '2',
        origin: '*',
      });
      const resolved = await fetchJson(`${WIKIPEDIA_API}?${params}`, requestOptions, fetchImpl, 'Cover catalog');
      page = selectPortraitCover(resolved?.query?.pages, cleanTitle);
    }
  }
  if (!page) return null;
  return {
    coverUrl: page.original.source,
    coverSourceUrl: page.fullurl || '',
    coverSource: 'wikipedia-portrait-v3',
    coverWidth: Number(page.original.width),
    coverHeight: Number(page.original.height),
  };
}

async function fetchPortraitCover({ title, platform = '', fetchImpl = nodeFetch } = {}) {
  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  if (!cleanTitle) return null;
  return fetchWikipediaCover(cleanTitle, fetchImpl);
}

module.exports = {
  WIKIPEDIA_API,
  COVER_HOST,
  PORTRAIT_RATIO_MIN,
  PORTRAIT_RATIO_MAX,
  normalizedWords,
  candidateScore,
  titleNumbersMatch,
  titlesStronglyMatch,
  isUsablePortrait,
  selectPortraitCover,
  fetchWikipediaCover,
  fetchPortraitCover,
};
