'use strict';

const https = require('https');
const dns   = require('dns');
const net   = require('net');
const fs    = require('fs');
const path  = require('path');
const log   = require('electron-log');

let githubApiRateLimitResetAt = 0;

function githubRateLimitError(resetAt = githubApiRateLimitResetAt) {
  const effectiveReset = Number(resetAt) > Date.now() ? Number(resetAt) : Date.now() + 60_000;
  const error = new Error(`GitHub API-limiet bereikt; probeer opnieuw na ${new Date(effectiveReset).toLocaleString('nl-BE')}.`);
  error.code = 'GITHUB_RATE_LIMIT';
  error.retryAt = effectiveReset;
  return error;
}

function githubRateLimitState() {
  return { limited: githubApiRateLimitResetAt > Date.now(), resetAt: githubApiRateLimitResetAt || null };
}

// ── Low-level HTTP helper ──────────────────────────────────────────────────────
// Follows redirects, returns { status, body } as a string buffer.

function isPrivateAddress(address) {
  if (!net.isIP(address)) return true;
  const value = address.toLowerCase();
  if (value === '::1' || value === '::' || value.startsWith('fe80:') || value.startsWith('fc') || value.startsWith('fd')) return true;
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  const ipv4 = mapped || (net.isIPv4(value) ? value : '');
  if (!ipv4) return false;
  const parts = ipv4.split('.').map(Number);
  return parts[0] === 10 || parts[0] === 127 || parts[0] === 0 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
    parts[0] >= 224;
}

function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
    if (error) return callback(error);
    const publicAddresses = addresses.filter(item => !isPrivateAddress(item.address));
    if (!publicAddresses.length || publicAddresses.length !== addresses.length) return callback(new Error('De downloadbron verwijst naar een intern of gereserveerd netwerkadres.'));
    if (options?.all) callback(null, publicAddresses);
    else callback(null, publicAddresses[0].address, publicAddresses[0].family);
  });
}

function validatedHttpsUrl(value, base) {
  const parsed = new URL(value, base);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Alleen openbare HTTPS-bronnen zijn toegestaan.');
  if (parsed.hostname === 'localhost' || (net.isIP(parsed.hostname) && isPrivateAddress(parsed.hostname))) throw new Error('Interne downloadadressen zijn niet toegestaan.');
  return parsed;
}

function httpGet(url, extraHeaders = {}, depth = 0, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const parsed = validatedHttpsUrl(url);

    const options = {
      hostname: parsed.hostname,
      port:     parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path:     parsed.pathname + parsed.search,
      method:   'GET',
      headers:  {
        'User-Agent': 'Chimera/1.0 (private PS5 library manager)',
        'Accept':     'application/vnd.github+json',
        ...extraHeaders,
      },
      lookup: safeLookup,
    };

    const req = https.request(options, res => {
      // Follow redirects (GitHub asset downloads redirect through CDN)
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume(); // drain the redirect body so the socket is freed
        if (depth >= 5) { reject(new Error('Too many redirects')); return; }
        return resolve(httpGet(validatedHttpsUrl(res.headers.location, parsed).toString(), extraHeaders, depth + 1, maxBytes));
      }

      const chunks = [];
      let received = 0;
      res.on('data', chunk => {
        received += chunk.length;
        if (received > maxBytes) res.destroy(new Error('De externe respons is groter dan toegestaan.'));
        else chunks.push(chunk);
      });
      res.on('end',   ()    => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
      res.on('error', err   => reject(err));
    });

    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('GitHub request timed out')));
    req.end();
  });
}

// ── URL parsing ────────────────────────────────────────────────────────────────

function parseGitHubUrl(url) {
  const m = String(url).match(/github\.com\/([^/\s]+)\/([^/?\s#]+)/);
  if (!m) throw new Error(`Not a valid GitHub repository URL: ${url}`);
  return { owner: m[1], repo: m[2].replace(/\.git$/i, '') };
}

// ── GitHub Releases API ────────────────────────────────────────────────────────

// Fetches an arbitrary page URL and scrapes it for .bin / .js / .elf download links.
// Used when a source URL is a GitHub Pages site or any other hosted release page.
async function fetchPagePayloads(url) {
  validatedHttpsUrl(url);
  log.info(`[GitHub] Scraping page for payload links: ${url}`);
  const { status, body } = await httpGet(url, { Accept: 'text/html,*/*' }, 0, 2 * 1024 * 1024);
  if (status !== 200) throw new Error(`HTTP ${status} fetching page: ${url}`);

  // Collect all href values ending in .bin / .js / .elf (case-insensitive)
  const linkRe = /href=["']([^"']*\.(?:bin|js|elf)(?:\?[^"']*)?)["']/gi;
  const assets = [];
  const seen   = new Set();
  let m;
  while ((m = linkRe.exec(body)) !== null) {
    const href   = m[1];
    const absUrl = validatedHttpsUrl(href, url).href;
    const name   = decodeURIComponent(absUrl.split('/').pop().split('?')[0]);
    if (!seen.has(name)) {
      seen.add(name);
      const nearby = body.slice(m.index, m.index + 1200);
      const digest = nearby.match(/sha256:([a-f0-9]{64})/i)?.[1]?.toLowerCase() || null;
      assets.push({ name, url: absUrl, size: 0, digest });
    }
  }

  // Best-effort version: look for a semver-like string in the page title or an <h1>/release heading
  const titleM = body.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
  const releaseTag = body.match(/\/releases\/tag\/([^"'/?#]+)/i)?.[1];
  const verM   = body.match(/v?(\d+\.\d+[.\w-]*)/);
  const tag    = releaseTag ? decodeURIComponent(releaseTag) : (verM ? `v${verM[1]}` : (titleM ? titleM[1].trim().slice(0, 60) : 'latest'));

  log.info(`[GitHub] Page scrape found ${assets.length} payload(s), tag: ${tag}`);
  return { tag, name: tag, date: null, url, assets };
}

async function fetchLatestRelease(githubUrl) {
  // Non-GitHub URLs (e.g. github.io, any hosted page) — scrape for payload links
  if (!/github\.com\//.test(githubUrl)) {
    return fetchPagePayloads(githubUrl);
  }

  const { owner, repo } = parseGitHubUrl(githubUrl);
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;

  if (githubApiRateLimitResetAt > Date.now()) throw githubRateLimitError();
  if (githubApiRateLimitResetAt) githubApiRateLimitResetAt = 0;
  log.info(`[GitHub] Fetching latest release for ${owner}/${repo}`);
  const { status, body, headers } = await httpGet(apiUrl);

  if (status === 404) {
    const releasePage = `${String(githubUrl).replace(/\/+$/, '').replace(/\/releases(?:\/latest)?$/i, '')}/releases`;
    const scraped = await fetchPagePayloads(releasePage);
    if (!scraped.assets.length) throw new Error(`No payload release assets found for ${owner}/${repo}`);
    return scraped;
  }
  if (status === 403 && headers?.['x-ratelimit-remaining'] === '0') {
    const reset = Number(headers['x-ratelimit-reset'] || 0) * 1000;
    githubApiRateLimitResetAt = reset > Date.now() ? reset : Date.now() + 60_000;
    throw githubRateLimitError();
  }
  if (status !== 200) throw new Error(`GitHub API returned HTTP ${status} for ${owner}/${repo}`);

  let release;
  try { release = JSON.parse(body); } catch (_) { throw new Error('Invalid JSON from GitHub API'); }

  return {
    tag:    release.tag_name  || '',
    name:   release.name      || release.tag_name || '',
    date:   release.published_at || null,
    url:    release.html_url || `https://github.com/${owner}/${repo}/releases`,
    assets: (release.assets || []).map(a => ({
      name: a.name,
      url:  a.browser_download_url,
      size: a.size || 0,
      digest: /^sha256:[a-f0-9]{64}$/i.test(a.digest || '') ? a.digest.slice(7).toLowerCase() : null,
      contentType: a.content_type || null,
      downloadCount: a.download_count || 0,
      createdAt: a.created_at || release.published_at || null,
    })),
  };
}

// ── Checksum file handling ─────────────────────────────────────────────────────
// Looks for a checksum file asset (sha256/checksums/sums/sha2 in name).
// Parses standard sha256sum output: "<64hexchars>  <filename>" or "<64hexchars> *<filename>"
// Returns Map<filename → sha256hex> — empty Map if no checksum asset found.

async function fetchChecksums(assets) {
  const checksumAsset = assets.find(a => /sha256|checksums|sha2|sums/i.test(a.name));
  if (!checksumAsset) {
    log.info('[GitHub] No checksums file found in release assets');
    return new Map();
  }

  log.info(`[GitHub] Downloading checksums file: ${checksumAsset.name}`);
  const { status, body } = await httpGet(checksumAsset.url, {}, 0, 1024 * 1024);
  if (status !== 200) {
    log.warn(`[GitHub] Checksums download returned HTTP ${status}`);
    return new Map();
  }

  const hashMap = new Map();
  for (const line of body.split(/\r?\n/)) {
    // Match: 64-char hex, whitespace (possibly with *), then filename
    const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (m) {
      hashMap.set(m[2].trim(), m[1].toLowerCase());
    }
  }
  log.info(`[GitHub] Parsed ${hashMap.size} checksum(s) from ${checksumAsset.name}`);
  return hashMap;
}

// ── Asset downloader ──────────────────────────────────────────────────────────
// Downloads a GitHub release asset to localPath, streaming with progress.
// onProgress({ percent, transferred, total, speedBps })

function downloadAsset(assetUrl, localPath, onProgress, maxBytes = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(localPath), { recursive: true });

    function doDownload(url, depth = 0) {
      const parsed = validatedHttpsUrl(url);

      const options = {
        hostname: parsed.hostname,
        port:     parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path:     parsed.pathname + parsed.search,
        method:   'GET',
        headers:  { 'User-Agent': 'Chimera/1.0 (private PS5 library manager)' },
        lookup: safeLookup,
      };

      const req = https.request(options, res => {
        // Follow redirects (GitHub CDN)
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume(); // drain the redirect body so the socket is freed
          if (depth >= 5) { reject(new Error('Too many redirects')); return; }
          return doDownload(validatedHttpsUrl(res.headers.location, parsed).toString(), depth + 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Download failed: HTTP ${res.statusCode} from ${url}`));
        }

        const total     = parseInt(res.headers['content-length'] || '0') || 0;
        if (total > maxBytes) {
          res.resume();
          return reject(new Error('De payload is groter dan de limiet van 64 MB.'));
        }
        let   done      = 0;
        let   lastTime  = Date.now();
        let   lastBytes = 0;

        const out = fs.createWriteStream(localPath);

        res.on('data', chunk => {
          done += chunk.length;
          if (done > maxBytes) {
            res.destroy(new Error('De payload is groter dan de limiet van 64 MB.'));
            return;
          }
          const now = Date.now();
          const dt  = (now - lastTime) / 1000;
          if (dt >= 0.25) {
            const speedBps = (done - lastBytes) / dt;
            onProgress?.({
              percent:     total > 0 ? Math.round((done / total) * 100) : 0,
              transferred: done,
              total,
              speedBps,
            });
            lastTime  = now;
            lastBytes = done;
          }
        });

        res.on('error', err => { out.destroy(); fs.rmSync(localPath, { force: true }); reject(err); });
        out.on('error', err => { fs.rmSync(localPath, { force: true }); reject(err); });
        out.on('finish', () => {
          onProgress?.({ percent: 100, transferred: done, total: done, speedBps: 0 });
          resolve(localPath);
        });

        res.pipe(out);
      });
      req.on('error', reject);
      req.setTimeout(60000, () => req.destroy(new Error('Asset download timed out')));
      req.end();
    }

    doDownload(assetUrl);
  });
}

module.exports = { parseGitHubUrl, fetchLatestRelease, fetchPagePayloads, fetchChecksums, downloadAsset, isPrivateAddress, validatedHttpsUrl, githubRateLimitState };
