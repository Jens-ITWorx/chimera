'use strict';

const DEFAULT_PORTS = Object.freeze(['1337', '2121', '21']);

// The preferred port first, then every other port Chimera knows for a PS5 FTP server.
function consolePorts(settings) {
  const configured = settings.get('ftp.ports', DEFAULT_PORTS);
  const list = [settings.get('ftp.port', ''), ...(Array.isArray(configured) ? configured : [configured]), ...DEFAULT_PORTS];
  return [...new Set(list.map(Number).filter(port => Number.isInteger(port) && port >= 1 && port <= 65535))];
}

function sameFtpTarget(left, right) {
  return left?.context?.id === right?.context?.id && left?.context?.revision === right?.context?.revision
    && left?.host === right?.host && left?.port === right?.port && left?.user === right?.user && left?.password === right?.password
    && JSON.stringify(left?.ports) === JSON.stringify(right?.ports);
}

// Keeps the FTP connection to the configured console alive without anyone having a page open.
// It only opens TCP sockets and logs in: it never starts a payload and never writes to the console.
// It only ever connects to the configured address; a new address always comes from the user.
function createConsoleConnectionService({
  ftp, getTarget, serialize = action => action(), logger, broadcast = () => {}, now = () => Date.now(),
  pausedStore = null, healthyIntervalMs = 15_000, minRetryMs = 5_000, maxRetryMs = 60_000, offlineAfterFailures = 2, probeTimeoutMs = 3_000,
}) {
  let timer = null;
  let running = false;
  let paused = pausedStore?.get() === true;
  let failures = 0;
  let retryMs = minRetryMs;
  let ticking = null;
  const status = { state: 'idle', host: '', port: null, lastSeenAt: null, lastAttemptAt: null, nextAttemptAt: null };

  function publish(next) {
    const changed = next.state !== undefined && next.state !== status.state;
    Object.assign(status, next);
    if (changed) broadcast('ftp:connection', { state: status.state, connected: ftp.isConnected(), host: status.host });
  }

  function schedule(delay) {
    if (!running) return;
    clearTimeout(timer);
    status.nextAttemptAt = now() + delay;
    timer = setTimeout(() => { tick().catch(error => logger?.warn?.(`[FTP] Verbindingscontrole stopte: ${error.message}`)); }, delay);
    timer.unref?.();
  }

  function backOff() {
    const delay = retryMs;
    retryMs = Math.min(maxRetryMs, retryMs * 2);
    return delay;
  }

  async function checkLiveConnection(identity) {
    const revision = ftp.connectionRevision?.();
    if (await ftp.probePort(identity.host, identity.port, probeTimeoutMs)) {
      if (paused || ftp.connectionRevision?.() !== revision) return minRetryMs;
      failures = 0;
      retryMs = minRetryMs;
      publish({ state: 'online', host: identity.host, port: identity.port, lastSeenAt: now() });
      return healthyIntervalMs;
    }
    failures += 1;
    if (failures < offlineAfterFailures) return Math.min(healthyIntervalMs, minRetryMs);
    // Waits for a gated action, and gives way when the user connected in the meantime.
    const applied = await serialize(async () => {
      if (ftp.connectionRevision?.() !== revision) return false;
      ftp.setOffline(true);
      return true;
    });
    failures = 0;
    if (!applied) return minRetryMs;
    logger?.warn?.(`[FTP] PS5 op ${identity.host} reageert niet meer`);
    publish({ state: 'offline' });
    return backOff();
  }

  async function reconnect(target) {
    publish({ host: target.host, lastAttemptAt: now() });
    const open = await Promise.all(target.ports.map(port => ftp.probePort(target.host, port, probeTimeoutMs)));
    const candidates = target.ports.filter((_, index) => open[index]);
    if (!candidates.length) {
      publish({ state: 'offline' });
      return backOff();
    }
    for (const port of candidates) {
      try {
        // A gated action holds this queue, so reconnecting never swaps the connection under it.
        const connected = await serialize(async () => {
          // The user may have connected, disconnected or switched console while this waited.
          const current = getTarget();
          if (paused || ftp.isConnected() || !current.enabled || !sameFtpTarget(current, target)) return false;
          await ftp.connect({ host: current.host, port, user: current.user, password: current.password });
          const latest = getTarget();
          if (paused || !latest.enabled || !sameFtpTarget(latest, target)) {
            await ftp.disconnect();
            return false;
          }
          current.onConnected?.(port);
          return true;
        });
        if (!connected) return minRetryMs;
        failures = 0;
        retryMs = minRetryMs;
        logger?.info?.(`[FTP] PS5 weer verbonden op ${target.host}:${port}`);
        publish({ state: 'online', host: target.host, port, lastSeenAt: now() });
        return healthyIntervalMs;
      } catch (error) {
        logger?.info?.(`[FTP] Verbinden met ${target.host}:${port} mislukt`);
      }
    }
    publish({ state: 'offline' });
    return backOff();
  }

  async function runTick() {
    let delay = maxRetryMs;
    try {
      const target = getTarget();
      if (paused || !target.enabled || !target.host) {
        publish({ state: paused ? 'paused' : 'idle' });
      } else {
        const identity = ftp.isConnected() ? ftp.connectionIdentity?.() : null;
        delay = identity ? await checkLiveConnection(identity) : await reconnect(target);
      }
    } catch (error) {
      logger?.warn?.(`[FTP] Verbindingscontrole mislukt: ${error.message}`);
      delay = backOff();
    } finally {
      schedule(delay); // one failed check must never end the loop
    }
  }

  function tick() {
    ticking ||= runTick().finally(() => { ticking = null; });
    return ticking;
  }

  return {
    start() { if (running) return; running = true; tick().catch(error => logger?.warn?.(`[FTP] Verbindingscontrole stopte: ${error.message}`)); },
    stop() { running = false; clearTimeout(timer); timer = null; },
    // An explicit disconnect stays a disconnect until the user connects again.
    pause() { paused = true; pausedStore?.set(true); failures = 0; publish({ state: 'paused' }); },
    resume() {
      paused = false; pausedStore?.set(false); failures = 0; retryMs = minRetryMs;
      if (running) schedule(0);
    },
    status: () => ({ ...status }),
    tick,
  };
}

module.exports = { DEFAULT_PORTS, consolePorts, createConsoleConnectionService, sameFtpTarget };
