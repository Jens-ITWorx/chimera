'use strict';
const net = require('node:net');

function blockServerEgress(report) {
  // In the fixture subprocess only. Both HTTP clients and Node fetch use outbound sockets.
  net.Socket.prototype.connect = function rejectOutboundSocket() {
    report();
    queueMicrotask(() => this.destroy(new Error('Fixture server outbound network denied')));
    return this;
  };
}

async function boundBrowserNetwork(context, baseURL) {
  const allowed = new URL(baseURL);
  const websocketOrigin = allowed.origin.replace(/^http/, 'ws');
  const violations = [];
  await context.route('**/*', async (route) => {
    if (new URL(route.request().url()).origin === allowed.origin) return route.continue();
    violations.push('http');
    await route.abort('blockedbyclient');
  });
  await context.routeWebSocket('**/*', (connection) => {
    const url = new URL(connection.url());
    if (url.origin === websocketOrigin && url.pathname === '/ws') return connection.connectToServer();
    violations.push('websocket');
    return connection.close({ code: 1008, reason: 'Fixture outbound network denied' });
  });
  return violations;
}

module.exports = { blockServerEgress, boundBrowserNetwork };
