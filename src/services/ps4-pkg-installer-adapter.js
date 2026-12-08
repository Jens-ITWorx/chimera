'use strict';

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const PINNED_ETAHEN = Object.freeze({ product: 'etaHEN', version: '2.5B', revision: '5061a85312eb1d2da811269bcb9061e4b01302a1', protocol: 'etahen-dpi-tcp-v1', port: 9090 });
const TYPES = new Set(['base', 'update', 'dlc', 'unlocker']);
const RANK = Object.freeze({ base: 0, update: 1, dlc: 2, unlocker: 3 });
function adapterError(message, code, details = {}) { return Object.assign(new Error(message), { code, details }); }
function clean(value, limit = 500) { return String(value ?? '').replace(/[\0\r\n]/g, ' ').trim().slice(0, limit); }
function timed(promise, timeoutMs, label) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(adapterError(`${label} timeout.`, 'PKG_INSTALL_TIMEOUT')), timeoutMs); })]).finally(() => clearTimeout(timer));
}
function contained(filePath, roots) {
  const candidate = path.resolve(String(filePath || ''));
  let candidateStat;
  let realCandidate;
  try {
    candidateStat = fs.lstatSync(candidate);
    realCandidate = fs.realpathSync(candidate);
  } catch (error) {
    throw adapterError(`PKG-bestand is niet veilig leesbaar: ${clean(error.code || error.message)}.`, 'PKG_HANDOFF_CONTAINMENT');
  }
  if (candidateStat.isSymbolicLink() || !candidateStat.isFile()) throw adapterError('PKG-handoff vereist een regulier bestand zonder symlink.', 'PKG_HANDOFF_CONTAINMENT');
  const allowed = roots.flatMap(root => {
    try { return [fs.realpathSync(path.resolve(root))]; } catch (_) { return []; }
  });
  if (!allowed.some(root => { const relative = path.relative(root, realCandidate); return relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); })) throw adapterError('PKG-bestand valt buiten de toegestane artifactroots.', 'PKG_HANDOFF_CONTAINMENT');
  return realCandidate;
}
function hashFile(filePath) {
  return new Promise((resolve, reject) => { const hash = crypto.createHash('sha256'); const stream = fs.createReadStream(filePath); stream.on('error', reject); stream.on('data', chunk => hash.update(chunk)); stream.on('end', () => resolve(hash.digest('hex'))); });
}
function validateOrder(components) {
  if (!Array.isArray(components) || !components.length || components.some(item => !TYPES.has(item.type))) throw adapterError('PS4 packagevolgorde bevat een niet-ondersteund component.', 'PKG_INSTALL_ORDER');
  let previous = -1; let baseCount = 0;
  for (const component of components) { const rank = RANK[component.type]; if (rank < previous) throw adapterError('PS4 packages moeten in base, update, DLC, unlocker-volgorde staan.', 'PKG_INSTALL_ORDER'); previous = rank; if (component.type === 'base') baseCount += 1; }
  if (baseCount !== 1 || components[0].type !== 'base') throw adapterError('Een PS4 packageplan vereist exact één base als eerste component.', 'PKG_INSTALL_ORDER');
  return components.map(item => item.componentId);
}

function createLegacyDpiTcpTransport({ hostProvider, port = 9090, timeoutMs = 10_000, maxResponseBytes = 4096 } = {}) {
  function endpoint() { const host = clean(hostProvider?.(), 253); if (!host || /[\s\0/:]/.test(host)) throw adapterError('PS5-host is ongeldig.', 'PKG_INSTALL_HOST'); return { host, port }; }
  function probe() {
    return new Promise(resolve => { const socket = net.createConnection(endpoint()); let done = false; const finish = (reachable, error = null) => { if (done) return; done = true; socket.destroy(); resolve({ reachable, error }); }; socket.setTimeout(timeoutMs, () => finish(false, 'timeout')); socket.once('connect', () => finish(true)); socket.once('error', error => finish(false, clean(error.code || error.message))); });
  }
  function handoff({ url }) {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(endpoint()); let response = ''; let done = false;
      const finish = (error, result) => { if (done) return; done = true; socket.destroy(); error ? reject(error) : resolve(result); };
      socket.setTimeout(timeoutMs, () => finish(adapterError('etaHEN DPI timeout.', 'PKG_INSTALL_TIMEOUT')));
      socket.once('connect', () => socket.write(JSON.stringify({ url })));
      socket.on('data', chunk => { response += chunk.toString('utf8'); if (Buffer.byteLength(response) > maxResponseBytes) return finish(adapterError('etaHEN DPI-antwoord is te groot.', 'PKG_INSTALL_RESPONSE')); try { finish(null, JSON.parse(response)); } catch (_) {} });
      socket.once('end', () => { if (done) return; try { finish(null, JSON.parse(response)); } catch (_) { finish(adapterError('etaHEN DPI stuurde ongeldige JSON.', 'PKG_INSTALL_RESPONSE')); } });
      socket.once('error', error => finish(adapterError(`etaHEN DPI niet bereikbaar: ${clean(error.message)}`, 'PKG_INSTALL_UNREACHABLE')));
    });
  }
  return Object.freeze({ handoff, probe });
}

function createPs4PkgInstallerAdapter({ mode = 'dpi', versionEvidenceProvider, transport, artifactServer, urlPolicy, postScan, allowedRoots = [], timeoutMs = 15_000 } = {}) {
  if (!versionEvidenceProvider || !transport?.probe || !transport?.handoff || !urlPolicy || !postScan?.verify) throw new TypeError('Version evidence, transport, URL policy and post-scan adapters are required');
  async function probe() {
    const evidence = await versionEvidenceProvider();
    if (mode === 'dpi-v2') return { available: false, mode, reason: 'protocol-unverified', installedEvidence: false, evidence: evidence || null };
    const pinned = evidence?.product === PINNED_ETAHEN.product && String(evidence.version).toUpperCase() === PINNED_ETAHEN.version.toUpperCase() && evidence.revision === PINNED_ETAHEN.revision && evidence.protocol === PINNED_ETAHEN.protocol;
    if (!pinned) return { available: false, mode, reason: 'version-or-protocol-unverified', installedEvidence: false, expected: PINNED_ETAHEN, evidence: evidence || null };
    const service = await timed(Promise.resolve(transport.probe()), timeoutMs, 'DPI probe');
    return { available: service?.reachable === true, mode, reason: service?.reachable ? null : clean(service?.error || 'service-unreachable'), version: evidence.version, revision: evidence.revision, protocol: evidence.protocol, capabilities: { componentTypes: [...TYPES], orderedHandoff: true, postScanRequired: true, installedEvidenceFromResponse: false } };
  }
  async function handoffUrl(component, handoff) {
    if (!component || !TYPES.has(component.type) || !/^[0-9a-f]{64}$/.test(String(component.sha256 || '')) || !Number.isSafeInteger(Number(component.size)) || Number(component.size) < 0) throw adapterError('PS4 packagecomponent mist type/hash/size-evidence.', 'PKG_COMPONENT_INVALID');
    let url = handoff?.url;
    if (handoff?.filePath) {
      if (!artifactServer?.expose) throw adapterError('Geen begrensde artifactserver beschikbaar.', 'PKG_ARTIFACT_SERVER');
      const filePath = contained(handoff.filePath, allowedRoots);
      const stat = fs.statSync(filePath); if (!stat.isFile() || stat.size !== Number(component.size)) throw adapterError('PKG-bestandsgrootte wijkt af.', 'PKG_HANDOFF_HASH');
      const actual = await hashFile(filePath); if (actual !== component.sha256) throw adapterError('PKG-bestandshash wijkt af.', 'PKG_HANDOFF_HASH');
      const exposed = await artifactServer.expose({ filePath, sha256: actual, size: stat.size, componentId: component.componentId }); url = exposed?.url;
    }
    const policy = await urlPolicy({ url, sha256: component.sha256, size: component.size, componentId: component.componentId });
    if (policy?.allowed !== true || typeof policy.url !== 'string') throw adapterError('PKG-URL is niet hashgebonden of niet toegestaan.', 'PKG_HANDOFF_URL');
    return policy.url;
  }
  async function execute({ component, handoff } = {}) {
    const capability = await probe(); if (!capability.available) throw adapterError(`PS4 installer niet beschikbaar: ${capability.reason}.`, 'PKG_INSTALL_UNAVAILABLE', capability);
    const url = await handoffUrl(component, handoff);
    const response = await timed(Promise.resolve(transport.handoff({ url, componentId: component.componentId })), timeoutMs, 'DPI handoff');
    if (!response || !['0', 0].includes(response.res)) throw adapterError('etaHEN DPI weigerde de handoff of stuurde een onbekend antwoord.', 'PKG_INSTALL_RESPONSE', { response: response || null });
    return { handoffAccepted: true, installed: false, requiresPostScan: true, componentId: component.componentId, expectedSha256: component.sha256, upstream: { product: PINNED_ETAHEN.product, version: capability.version, revision: capability.revision, protocol: capability.protocol, responseCode: 0 } };
  }
  async function verify({ component, target, outputEvidence } = {}) {
    if (outputEvidence?.handoffAccepted !== true || outputEvidence?.installed !== false) return { verified: false, installedEvidence: null, reason: 'handoff-evidence-invalid' };
    const evidence = await postScan.verify({ component, target, expectedSha256: component.sha256 });
    return evidence?.verified === true ? { verified: true, installedEvidence: evidence, source: 'post-install-scan' } : { verified: false, installedEvidence: null, reason: clean(evidence?.reason || 'post-scan-not-confirmed') };
  }
  return Object.freeze({ execute, probe, validateOrder, verify });
}

module.exports = { PINNED_ETAHEN, createLegacyDpiTcpTransport, createPs4PkgInstallerAdapter, validateOrder };
