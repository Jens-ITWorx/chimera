'use strict';

const DEFAULT_PORT = 6969;

function validateHost(value) {
  const host = String(value || '').trim();
  if (!host || host.length > 253 || !/^[a-z0-9.-]+$/i.test(host) || host.includes('..')) {
    throw new Error('Configureer eerst een geldig PS5-adres bij FTP-instellingen.');
  }
  return host;
}

function validatePort(value) {
  const port = Number(value || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Ongeldige ELF Arsenal-poort.');
  return port;
}

function createElfArsenalClient({ settings, fetchImpl = global.fetch } = {}) {
  if (!settings || typeof settings.get !== 'function') throw new Error('SettingsStore is vereist.');
  if (typeof fetchImpl !== 'function') throw new Error('Fetch-implementatie is vereist.');

  function endpoint() {
    const host = validateHost(settings.get('ftp.host', ''));
    const port = validatePort(settings.get('elfArsenal.port', DEFAULT_PORT));
    return { host, port, baseUrl: `http://${host}:${port}` };
  }

  async function request(pathAndQuery, { method = 'GET', body, headers, timeoutMs = 15000, expectJson = true } = {}) {
    const { host, port, baseUrl } = endpoint();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(baseUrl + pathAndQuery, { method, body, headers, signal: controller.signal });
      if (!expectJson) {
        if (!response.ok) throw new Error(`ELF Arsenal antwoordde met HTTP ${response.status}.`);
        return response;
      }
      const text = await response.text();
      let data = {};
      try { data = text ? JSON.parse(text) : {}; }
      catch (_) { throw new Error(`ELF Arsenal gaf geen geldig JSON-antwoord (HTTP ${response.status}).`); }
      if (!response.ok || data?.error) throw new Error(data?.error || `ELF Arsenal antwoordde met HTTP ${response.status}.`);
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error(`ELF Arsenal op ${host}:${port} reageert niet binnen ${Math.ceil(timeoutMs / 1000)} seconden.`);
      if (/ELF Arsenal/.test(error.message)) throw error;
      throw new Error(`ELF Arsenal is niet bereikbaar op ${host}:${port}. Start of verstuur eerst de ELF Arsenal-payload op je PS5. (${error.message})`);
    } finally {
      clearTimeout(timer);
    }
  }

  async function probe() {
    let target;
    try {
      target = endpoint();
      const version = await request('/version', { timeoutMs: 5000 });
      return { connected: true, url: `${target.baseUrl}/`, version: version.tag || version.version || '', ...version };
    } catch (error) {
      return { connected: false, host: target?.host || '', port: target?.port || DEFAULT_PORT, error: error.message };
    }
  }

  function normalizeEntries(data) {
    const raw = (data.entries || data.items || []).map(item => typeof item === 'string' ? { name: item } : item);
    return {
      entries: raw.filter(item => item.name !== '.' && item.name !== '..').map(item => ({
        name: item.name,
        is_dir: item.is_dir !== undefined ? Boolean(item.is_dir) : Boolean(item.dir),
        size: Number(item.size) || 0,
        mtime: item.mtime || 0,
        mode: item.mode || '',
      })),
      safety_lock: data.safety_lock === true || data.safety_lock === 'true',
    };
  }

  return { endpoint, request, probe, normalizeEntries };
}

module.exports = { DEFAULT_PORT, createElfArsenalClient, validateHost, validatePort };
