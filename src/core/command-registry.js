'use strict';

const CLASSIFICATIONS = new Set(['read-only', 'mutating', 'destructive', 'sensitive']);
const DEFAULT_BODY_LIMIT = 256 * 1024;
const MAX_BODY_LIMIT = 72 * 1024 * 1024;
const PERMISSIONS = new Set(['authenticated', 'expert', 'public']);
const EXPERT_MODE_CONFIRMATION = 'ENABLE EXPERT MODE';
const EXPERT_MODE_DURATION_MS = 15 * 60 * 1000;
const EXPERT_MODE_LOGIN_WINDOW_MS = 10 * 60 * 1000;
const EXPERT_COMMAND_PATTERNS = Object.freeze([
  /^(?:database|shadowmount|packages|diagnostics|monitoring):/i,
  /^ecosystem:(?:files|live|diagnostics):/i,
  /^system:service-matrix$/i,
  /^system-state:(?:deploy|command)$/i,
  /^(?:power|disc):/i,
  /^(?:system|console):(?:power|shutdown|restart|reboot|rest|eject)/i,
]);

function inferredPermission(name, explicit = 'authenticated') {
  if (explicit !== 'authenticated') return explicit;
  return EXPERT_COMMAND_PATTERNS.some(pattern => pattern.test(String(name || ''))) ? 'expert' : explicit;
}

function setSessionExpertMode(input, context, now = Date.now()) {
  const session = context?.session;
  if (!session) throw Object.assign(new Error('Authenticatie vereist.'), { statusCode: 401 });
  if (input?.enabled !== true) {
    session.expertMode = false;
    session.expertModeExpiresAt = null;
    return { enabled: false, expiresAt: null, sessionId: session.id };
  }
  if (session.role !== 'admin') throw Object.assign(new Error('Alleen de beheerder kan expert mode activeren.'), { statusCode: 403, code: 'EXPERT_ADMIN_REQUIRED' });
  if (!Number.isSafeInteger(session.authenticatedAt) || now - session.authenticatedAt > EXPERT_MODE_LOGIN_WINDOW_MS) {
    throw Object.assign(new Error('Log opnieuw in voordat je expert mode activeert.'), { statusCode: 401, code: 'EXPERT_REAUTH_REQUIRED' });
  }
  if (input.confirmation !== EXPERT_MODE_CONFIRMATION) {
    throw Object.assign(new Error(`Typ ${EXPERT_MODE_CONFIRMATION} om expert mode te activeren.`), { statusCode: 400, code: 'EXPERT_CONFIRMATION_REQUIRED' });
  }
  session.expertMode = true;
  session.expertModeExpiresAt = now + EXPERT_MODE_DURATION_MS;
  return { enabled: true, expiresAt: session.expertModeExpiresAt, sessionId: session.id };
}
class CommandRegistry {
  constructor({ platform = 'server', audit = () => {} } = {}) {
    this.platform = platform;
    this.audit = audit;
    this.commands = new Map();
    this.telemetry = { invocations: 0, failures: 0, totalDurationMs: 0, durations: [] };
  }

  register(definition) {
    const { name, handler, classification, confirmation, platforms = ['electron', 'server'], permission: declaredPermission = 'authenticated', maxBodyBytes } = definition;
    const permission = inferredPermission(name, declaredPermission);
    if (!/^[a-z0-9][a-z0-9:.-]{1,79}$/i.test(name || '')) throw new Error('Ongeldige commandnaam.');
    if (typeof handler !== 'function') throw new Error(`Command ${name} mist een handler.`);
    if (!CLASSIFICATIONS.has(classification)) throw new Error(`Command ${name} heeft een ongeldige classificatie.`);
    if (!PERMISSIONS.has(permission)) throw new Error(`Command ${name} heeft een ongeldige permission.`);
    if (classification === 'destructive' && !((typeof confirmation === 'string' && confirmation.trim()) || typeof confirmation === 'function')) {
      throw new Error(`Destructief command ${name} mist een exacte bevestiging.`);
    }
    if (maxBodyBytes !== undefined && (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1024 || maxBodyBytes > MAX_BODY_LIMIT)) {
      throw new Error(`Command ${name} heeft een ongeldige requestlimiet.`);
    }
    if (this.commands.has(name)) throw new Error(`Dubbel command: ${name}`);
    this.commands.set(name, { validate: input => input, audit: classification !== 'read-only', ...definition, platforms, permission });
    return this;
  }

  describe() {
    return [...this.commands.values()].map(({ handler, validate, ...definition }) => definition);
  }

  isMutating(name) {
    const definition = this.commands.get(name);
    return definition ? definition.classification !== 'read-only' : false;
  }

  requestBodyLimit(name) {
    return this.commands.get(name)?.maxBodyBytes || DEFAULT_BODY_LIMIT;
  }

  metrics() {
    const durations = [...this.telemetry.durations].sort((a, b) => a - b);
    const percentile = value => durations.length ? durations[Math.min(durations.length - 1, Math.floor(durations.length * value))] : 0;
    return {
      invocations: this.telemetry.invocations,
      failures: this.telemetry.failures,
      averageDurationMs: this.telemetry.invocations ? Math.round(this.telemetry.totalDurationMs / this.telemetry.invocations) : 0,
      p95DurationMs: percentile(0.95),
      sampleSize: durations.length,
    };
  }

  async invoke(name, input, context = {}) {
    const definition = this.commands.get(name);
    if (!definition) throw Object.assign(new Error('Command is niet beschikbaar in servermodus.'), { statusCode: 404 });
    if (!definition.platforms.includes(this.platform)) throw Object.assign(new Error('Command is niet beschikbaar op dit platform.'), { statusCode: 409 });
    if (['authenticated', 'expert'].includes(definition.permission) && !context.session) throw Object.assign(new Error('Authenticatie vereist.'), { statusCode: 401 });
    if (definition.permission === 'expert' && context.session?.expertMode !== true) throw Object.assign(new Error('Expertmodus is vereist voor deze functie.'), { statusCode: 403, code: 'EXPERT_MODE_REQUIRED' });
    if (definition.classification === 'destructive') {
      const confirmation = typeof definition.confirmation === 'function' ? definition.confirmation(input) : definition.confirmation;
      if (typeof confirmation !== 'string' || !confirmation.trim()) throw new Error(`Command ${name} heeft geen geldige bevestiging.`);
      if (!input || input.confirmation !== confirmation) throw Object.assign(new Error(`Typ ${confirmation} om deze actie te bevestigen.`), { statusCode: 400 });
    }
    const validated = definition.validate(input);
    const startedAt = Date.now();
    try {
      const result = await definition.handler(validated, context);
      if (definition.audit) this.audit({ command: name, classification: definition.classification, ok: true, sessionId: context.session?.id, requestIp: context.requestIp || null, durationMs: Date.now() - startedAt });
      return result;
    } catch (error) {
      this.telemetry.failures += 1;
      if (definition.audit) this.audit({ command: name, classification: definition.classification, ok: false, sessionId: context.session?.id, requestIp: context.requestIp || null, error: error.message, durationMs: Date.now() - startedAt });
      throw error;
    } finally {
      const duration = Math.max(0, Date.now() - startedAt);
      this.telemetry.invocations += 1;
      this.telemetry.totalDurationMs += duration;
      this.telemetry.durations.push(duration);
      if (this.telemetry.durations.length > 256) this.telemetry.durations.shift();
    }
  }
}

module.exports = { CommandRegistry, CLASSIFICATIONS, DEFAULT_BODY_LIMIT, MAX_BODY_LIMIT, PERMISSIONS, EXPERT_COMMAND_PATTERNS, EXPERT_MODE_CONFIRMATION, EXPERT_MODE_DURATION_MS, EXPERT_MODE_LOGIN_WINDOW_MS, inferredPermission, setSessionExpertMode };
