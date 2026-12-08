'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('first-run setup excludes unavailable roots from its request', () => {
  const root = path.resolve(__dirname, '../..');
  const client = fs.readFileSync(path.join(root, 'renderer', 'server-login.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'src', 'server', 'app-server.js'), 'utf8');

  assert.match(client, /input\[name="allowedRoots"\]:checked:not\(:disabled\)/);
  assert.match(server, /requestedRoots\.some\(root => !mounted\.includes\(root\)\)/);
});
