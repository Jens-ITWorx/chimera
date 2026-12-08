'use strict';

const nodeFetch = require('node-fetch');

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MEDIA_SERVER_ST = 'urn:schemas-upnp-org:device:MediaServer:1';

function createWebsrvDiscoveryService({ hostProvider, fetchImpl = nodeFetch, timeoutMs = 8_000, now = () => Date.now() } = {}) {
  function configuredHost() {
    const host = String(typeof hostProvider === 'function' ? hostProvider() : hostProvider || '').trim();
    if (!host) throw new Error('Configure a console host before running websrv discovery');
    if (!/^[A-Za-z0-9.-]+$/.test(host)) throw new Error('Configured console host is invalid');
    return host;
  }

  async function getJson(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, { redirect: 'error', signal: controller.signal });
      if (!response.ok) throw new Error(`websrv returned HTTP ${response.status}`);
      const contentLength = Number(response.headers?.get?.('content-length') || 0);
      if (contentLength > MAX_RESPONSE_BYTES) throw new Error('websrv discovery response exceeds the size limit');
      const body = await response.text();
      if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) throw new Error('websrv discovery response exceeds the size limit');
      return JSON.parse(body);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async discover() {
      const host = configuredHost();
      const baseUrl = `http://${host}:8080`;
      const results = await Promise.allSettled([getJson(`${baseUrl}/mdns`)]);
      const value = (result) => result.status === 'fulfilled' ? result.value : [];
      const error = (result) => result.status === 'rejected' ? String(result.reason?.message || result.reason) : null;
      return {
        host,
        checkedAt: new Date(now()).toISOString(),
        mdns: value(results[0]),
        ssdp: [],
        mediaServers: [],
        errors: [error(results[0])].filter(Boolean),
        capabilities: { mdns: true, ssdp: false, dlna: false, smb: true, filesystem: true },
        blockedExternal: [{ capability: 'ssdp-dlna', reason: 'The official websrv README does not document these endpoints or a response schema.' }],
        contractSource: 'https://github.com/ps5-payload-dev/websrv',
        readOnly: true,
      };
    },
  };
}

module.exports = { createWebsrvDiscoveryService, MEDIA_SERVER_ST };
