'use strict';
const { expect, test } = require('./helpers/fixtures');

test('the boundary detects and blocks outbound browser HTTP and WebSocket requests', async ({ fixture, page }) => {
  await page.setContent('<html lang="en"><title>Network fixture</title></html>');
  const result = await page.evaluate(async () => {
    const request = fetch('https://fixture-network.invalid/resource', { mode: 'no-cors' }).then(() => true, () => false);
    const socket = new Promise((resolve) => {
      const ws = new WebSocket('wss://fixture-network.invalid/socket');
      ws.addEventListener('open', () => { ws.close(); resolve(true); });
      ws.addEventListener('close', () => resolve(false));
    });
    return Promise.all([request, socket]);
  });
  expect(result).toEqual([false, false]);
  expect(fixture.networkViolations.splice(0).sort()).toEqual(['http', 'websocket']);
  await fixture.probeServerEgress();
});
