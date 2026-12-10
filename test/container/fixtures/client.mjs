import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';

const phase = process.argv.at(-1);
const origin = 'https://chimera-audit.invalid';
const password = 'Synthetic-contained-installation-2228';
const username = 'fixture-owner';

async function call(path, { json, cookie, csrf, bootstrap } = {}) {
  const headers = { Host: new URL(origin).host, 'X-Forwarded-Proto': 'https', Origin: origin };
  if (json) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  if (bootstrap) headers['X-Chimera-Bootstrap-Token'] = readFileSync('/run/secrets/bootstrap', 'utf8').trim();
  return new Promise((resolve, reject) => {
    const req = request({ hostname: 'localhost', port: 6967, path, method: json ? 'POST' : 'GET', headers,
      signal: AbortSignal.timeout(5000) }, async response => {
      try {
        let body = '';
        response.setEncoding('utf8');
        for await (const chunk of response) body += chunk;
        const cookieValue = response.headers['set-cookie']?.[0]?.split(';', 1)[0];
        resolve({ status: response.statusCode, value: JSON.parse(body), cookie: cookieValue });
      } catch (error) { reject(error); }
    });
    req.once('error', reject);
    req.end(json ? JSON.stringify(json) : undefined);
  });
}

const live = await call('/health/live');
assert.equal(live.status, 200);
assert.equal(live.value.status, 'live');
const preflight = await call('/health/ready');
if (phase === 'setup') {
  assert.equal(preflight.status, 503);
  assert.equal(preflight.value.status, 'setup-required');
  const response = await call('/api/setup', {
    bootstrap: true, json: { username, password, safetyConfirmed: true, allowedRoots: ['/data', '/import'] },
  });
  assert.equal(response.status, 201, `synthetic setup status: ${response.value.error || ''}`);
}

const login = await call('/api/auth/login', { json: { username, password } });
assert.equal(login.status, 200, 'synthetic login status');
assert.ok(login.cookie, 'login supplies a session cookie');
const session = await call('/api/auth/status', { cookie: login.cookie });
assert.equal(session.value.authenticated, true);
const invoke = (name, ...args) => call(`/api/commands/${encodeURIComponent(name)}`, {
  cookie: login.cookie, csrf: session.value.csrfToken, json: { args },
});
const library = await invoke('library:titles:list', { limit: 10 });
assert.equal(library.status, 200);
assert.deepEqual(library.value.result?.items, []);
const ready = await call('/health/ready');
assert.equal(ready.status, 200);
assert.equal(ready.value.status, phase === 'attention' ? 'attention' : 'ready');
assert.equal(ready.value.readiness.ready, phase !== 'attention');

if (phase !== 'setup') {
  const transfer = await invoke('transfer:state');
  assert.equal(transfer.status, 200);
  assert.equal(transfer.value.result.activeCount, 0);
  assert.equal(transfer.value.result.queuedCount, 0);
  const job = transfer.value.result.jobs.find(item => item.label === 'Synthetic local interruption');
  assert.equal(job?.status, 'interrupted');
  assert.equal(job.attempts, 1);
}
process.stdout.write(JSON.stringify({ phase, live: live.status, readiness: ready.value.status, build: live.value.build }));
