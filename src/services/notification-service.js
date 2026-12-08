'use strict';

const nodeFetch = require('node-fetch');
const RULE_IDS = Object.freeze([
  'game-update-available', 'payload-update-available', 'task-failure', 'low-storage',
  'integrity-findings', 'stale-save-protection', 'console-service-outage',
]);

function createNotificationService({ settings, secrets, fetchImpl = nodeFetch } = {}) {
  const recent = new Map();
  const normalizedRules = value => [...new Set((Array.isArray(value) ? value : []).map(String).filter(item => RULE_IDS.includes(item)))];
  function status() {
    const config = settings.get('notifications.generic', {}) || {};
    return {
      enabled: config.enabled === true, endpointConfigured: Boolean(config.endpoint),
      endpointHost: (() => { try { return new URL(config.endpoint).host; } catch (_) { return ''; } })(),
      bearerConfigured: secrets.has('notifications.generic.bearer'), format: 'chimera-webhook-json-v1',
      availableRules: [...RULE_IDS], rules: normalizedRules(config.rules),
      cooldownMinutes: Math.max(5, Math.min(1440, Number(config.cooldownMinutes) || 60)),
    };
  }
  function save(input = {}) {
    const current = settings.get('notifications.generic', {}) || {};
    const raw = String(input.endpoint || '').trim(); let endpoint = current.endpoint || '';
    if (raw) {
      let parsed; try { parsed = new URL(raw); } catch (_) { throw new Error('Ongeldige notificatie-URL.'); }
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || ['localhost', '127.0.0.1', '0.0.0.0', '169.254.169.254', '::1', '[::1]'].includes(parsed.hostname.toLowerCase())) throw new Error('Gebruik een veilige HTTPS-webhook zonder credentials of metadata/loopbackhost.');
      endpoint = parsed.toString();
    }
    if (input.enabled === true && !endpoint) throw new Error('Configureer eerst een HTTPS-webhook.');
    settings.set('notifications.generic', {
      enabled: input.enabled === true,
      endpoint,
      rules: input.rules === undefined ? normalizedRules(current.rules) : normalizedRules(input.rules),
      cooldownMinutes: input.cooldownMinutes === undefined
        ? Math.max(5, Math.min(1440, Number(current.cooldownMinutes) || 60))
        : Math.max(5, Math.min(1440, Number(input.cooldownMinutes) || 60)),
    });
    if (input.bearerToken !== undefined) secrets.set('notifications.generic.bearer', input.bearerToken);
    return status();
  }
  async function send({ title, message, severity = 'info', source = 'chimera' } = {}) {
    const config = settings.get('notifications.generic', {}) || {};
    if (config.enabled !== true || !config.endpoint) return { sent: false, reason: 'disabled' };
    const token = secrets.get('notifications.generic.bearer');
    const response = await fetchImpl(config.endpoint, { method: 'POST', redirect: 'error', timeout: 15_000, size: 128 * 1024, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ schema: 1, source: String(source).slice(0, 64), title: String(title || 'Chimera').replace(/[\0\r\n]/g, ' ').slice(0, 160), message: String(message || '').replace(/\0/g, '').slice(0, 2_000), severity: ['info', 'warning', 'critical'].includes(severity) ? severity : 'info', at: new Date().toISOString() }) });
    if (!response.ok) throw new Error(`Generieke notificatiewebhook antwoordde met HTTP ${response.status}.`);
    return { sent: true, endpointHost: new URL(config.endpoint).host, secretReturned: false };
  }
  async function emit(rule, { title, message, severity = 'info', dedupeKey = '' } = {}) {
    const id = String(rule || '');
    const config = settings.get('notifications.generic', {}) || {};
    if (!RULE_IDS.includes(id)) throw new Error('Onbekende notificatieregel.');
    if (!normalizedRules(config.rules).includes(id)) return { sent: false, reason: 'rule-disabled', rule: id };
    const cooldownMs = Math.max(5, Math.min(1440, Number(config.cooldownMinutes) || 60)) * 60_000;
    const key = `${id}:${String(dedupeKey || message || title).slice(0, 200)}`;
    if (Date.now() - Number(recent.get(key) || 0) < cooldownMs) return { sent: false, reason: 'cooldown', rule: id };
    const result = await send({ title, message, severity, source: `automation:${id}` });
    if (result.sent) recent.set(key, Date.now());
    return { ...result, rule: id };
  }
  return {
    status, save, send, emit,
    preview: rule => {
      if (!RULE_IDS.includes(String(rule || ''))) throw new Error('Onbekende notificatieregel.');
      return { ok: true, rule, dryRun: true, payload: { schema: 1, source: `automation:${rule}`, title: 'Chimera automation preview', message: 'No webhook was called.', severity: 'info' } };
    },
    test: () => send({ title: 'Chimera testmelding', message: 'De generieke notificatie-integratie werkt.', severity: 'info', source: 'settings-test' }),
  };
}

module.exports = { createNotificationService, RULE_IDS };
