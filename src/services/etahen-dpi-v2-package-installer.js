'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const FormData = require('form-data');
const nodeFetch = require('node-fetch');

const PORT = 12800;
const PROTOCOL = 'etahen-dpi-v2-url-v1';
const FIH_MAGIC = Buffer.from([0x7f, 0x46, 0x49, 0x48]);

function failure(message, code, details) { return Object.assign(new Error(message), { code, details }); }
function normalizeHost(value) {
  const host = String(value || '').trim();
  if (!host || host.length > 253 || !/^[A-Za-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.')) throw failure('Configureer een geldig PS5-hostadres voor etaHEN DPI v2.', 'ETAHEN_DPI_V2_HOST');
  return host;
}
function containsPath(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', chunk => hash.update(chunk)); stream.once('error', reject); stream.once('end', () => resolve(hash.digest('hex')));
  });
}

function createEtaHenDpiV2PackageInstaller({ consoleHost, packageRoot, createPackageHandoff, fetch = nodeFetch, timeoutMs = 30 * 60 * 1000 } = {}) {
  const host = normalizeHost(consoleHost);
  const rootInput = String(packageRoot || '').trim();
  if (!rootInput || !path.isAbsolute(rootInput)) throw failure('Een absolute beheerde packagekluis is vereist voor etaHEN DPI v2.', 'ETAHEN_DPI_V2_ROOT');
  fs.mkdirSync(rootInput, { recursive: true });
  const root = fs.realpathSync(rootInput);
  const origin = `http://${host}:${PORT}`;

  async function request(url, options = {}, timeout = 5_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try { return await fetch(url, { redirect: 'manual', ...options, signal: controller.signal }); }
    catch (error) { throw failure(`etaHEN DPI v2 is niet bereikbaar: ${error.message}`, 'ETAHEN_DPI_V2_UNAVAILABLE'); }
    finally { clearTimeout(timer); }
  }

  async function probe() {
    try {
      const response = await request(`${origin}/`);
      const length = Number(response.headers?.get?.('content-length') || 0);
      if (!response.ok || length > 64 * 1024) return { available: false, protocol: PROTOCOL, port: PORT, reason: response.ok ? 'identity-response-too-large' : `http-${response.status}` };
      const body = String(await response.text()).slice(0, 64 * 1024);
      const identity = /etaHEN DPIv2/i.test(body) && /action=['"]\/upload['"]/i.test(body) && /multipart\/form-data/i.test(body);
      return { available: identity, protocol: PROTOCOL, port: PORT, reason: identity ? null : 'identity-mismatch' };
    } catch (error) {
      return { available: false, protocol: PROTOCOL, port: PORT, reason: error.code || 'unavailable' };
    }
  }

  async function inspect({ filePath, size, sha256 } = {}) {
    const requested = String(filePath || '');
    if (path.extname(requested).toLowerCase() !== '.pkg') throw failure('etaHEN DPI v2 accepteert uitsluitend .pkg-bestanden.', 'ETAHEN_DPI_V2_EXTENSION');
    let resolved;
    try { resolved = fs.realpathSync(requested); } catch (_) { throw failure('Het etaHEN DPI v2-packagebestand bestaat niet.', 'ETAHEN_DPI_V2_ARTIFACT'); }
    if (!containsPath(root, resolved)) throw failure('Het etaHEN DPI v2-packagebestand ligt buiten de beheerde kluis.', 'ETAHEN_DPI_V2_PATH');
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size <= FIH_MAGIC.length || stat.size !== Number(size)) throw failure('De grootte van het etaHEN DPI v2-packagebestand wijkt af.', 'ETAHEN_DPI_V2_SIZE', { expected: Number(size), actual: stat.size });
    const descriptor = fs.openSync(resolved, 'r'); const magic = Buffer.alloc(FIH_MAGIC.length);
    try { fs.readSync(descriptor, magic, 0, magic.length, 0); } finally { fs.closeSync(descriptor); }
    if (!magic.equals(FIH_MAGIC)) throw failure('Het etaHEN DPI v2-packagebestand heeft geen PS5 FIH-header.', 'ETAHEN_DPI_V2_CONTAINER');
    const expectedHash = String(sha256 || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expectedHash)) throw failure('Een geldige SHA-256 is vereist voor etaHEN DPI v2.', 'ETAHEN_DPI_V2_HASH');
    const actualHash = await sha256File(resolved);
    if (actualHash !== expectedHash) throw failure('De SHA-256 van het etaHEN DPI v2-packagebestand wijkt af.', 'ETAHEN_DPI_V2_HASH', { expected: expectedHash, actual: actualHash });
    return { filePath: resolved, size: stat.size, sha256: actualHash };
  }

  async function install(input) {
    const artifact = await inspect(input);
    const identity = await probe();
    if (!identity.available) throw failure('De service op poort 12800 is niet bewezen als etaHEN DPI v2.', 'ETAHEN_DPI_V2_IDENTITY', identity);
    if (typeof createPackageHandoff !== 'function') throw failure('Een tokenized Chimera-packagehandoff is vereist voor etaHEN DPI v2.', 'ETAHEN_DPI_V2_HANDOFF');
    const handoff = await createPackageHandoff(artifact);
    let packageUrl;
    try { packageUrl = new URL(String(handoff?.url || '')); } catch (_) { throw failure('etaHEN DPI v2 ontving geen geldige packagehandoff-URL.', 'ETAHEN_DPI_V2_HANDOFF'); }
    if (!['http:', 'https:'].includes(packageUrl.protocol) || packageUrl.username || packageUrl.password || packageUrl.href.length > 2_048
      || (handoff.sha256 && String(handoff.sha256).toLowerCase() !== artifact.sha256)
      || (handoff.size && Number(handoff.size) !== artifact.size)) {
      throw failure('De etaHEN DPI v2-packagehandoff wijkt af van het geverifieerde artifact.', 'ETAHEN_DPI_V2_HANDOFF');
    }
    const form = new FormData();
    // etaHEN's DPI v2 client contract submits an empty file part plus the
    // remotely fetchable package URL. Uploading PKG bytes as the file part is
    // a different WebUI operation and does not prove an installer handoff.
    form.append('file', Buffer.alloc(0), { filename: '', contentType: 'application/octet-stream', knownLength: 0 });
    form.append('url', packageUrl.href);
    const headers = form.getHeaders();
    const contentLength = await new Promise((resolve, reject) => form.getLength((error, length) => error ? reject(error) : resolve(length)));
    headers['content-length'] = String(contentLength);
    const response = await request(`${origin}/upload`, { method: 'POST', headers, body: form }, timeoutMs);
    const body = String(await response.text()).slice(0, 16 * 1024);
    if (!response.ok || !/\bSUCCESS\s*:/i.test(body)) throw failure('etaHEN DPI v2 bevestigde de installatiestart niet eenduidig.', 'ETAHEN_DPI_V2_RESPONSE', { status: response.status, response: body.slice(0, 2_000) });
    const boundedResponse = body.slice(0, 2_000);
    return { accepted: true, installed: false, postScanRequired: true, protocol: PROTOCOL, port: PORT, size: artifact.size, sha256: artifact.sha256, responseStatus: response.status, response: boundedResponse, responseSha256: crypto.createHash('sha256').update(boundedResponse).digest('hex') };
  }

  return Object.freeze({ probe, inspect, install });
}

module.exports = { createEtaHenDpiV2PackageInstaller, ETAHEN_DPI_V2_PROTOCOL: PROTOCOL };
