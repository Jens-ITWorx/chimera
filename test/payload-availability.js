'use strict';

// Third-party payloads are kept out of the public repository (see docs/PAYLOADS.md).
// Tests that read one of them are skipped, with a reason, when it has not been fetched.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function skipWithoutPayload(...files) {
  const missing = files.filter(file => !fs.existsSync(path.isAbsolute(file) ? file : path.join(ROOT, file)));
  return missing.length ? `payload not fetched (${missing.join(', ')}); run npm run payloads:fetch` : false;
}

module.exports = { skipWithoutPayload };
