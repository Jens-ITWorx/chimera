'use strict';

const path = require('node:path');

function failure(message, code) { return Object.assign(new Error(message), { code }); }
function errorText(error) {
  return String(error?.message || error || 'FTP root inaccessible').replace(/[\r\n]+/g, ' ').slice(0, 300);
}
function normalizeRoot(value) {
  const raw = String(value || '').replace(/\\/g, '/');
  if (!raw.startsWith('/') || raw.includes('\0')) throw failure('FTP scan root must be an absolute path.', 'FTP_SCAN_ROOT_INVALID');
  const normalized = path.posix.normalize(raw);
  if (normalized === '/' || normalized === '.') throw failure('FTP scan root must have an inspectable parent.', 'FTP_SCAN_ROOT_INVALID');
  return normalized.endsWith('/') ? normalized : `${normalized}/`;
}

async function inspectFtpScanRoot(client, value) {
  if (typeof client?.list !== 'function') throw new TypeError('FTP root inspection requires a list-capable client.');
  const root = normalizeRoot(value);
  try {
    const entries = await client.list(root);
    return { root, entries, coverageState: 'complete', namespaceState: 'present', evidence: 'direct-root-listing' };
  } catch (rootError) {
    let failedPath = root;
    const failures = [errorText(rootError)];
    for (;;) {
      const withoutSlash = failedPath === '/' ? '/' : failedPath.slice(0, -1);
      const leaf = path.posix.basename(withoutSlash);
      const parentBase = path.posix.dirname(withoutSlash);
      const parent = parentBase === '/' ? '/' : `${parentBase}/`;
      try {
        const parentEntries = await client.list(parent);
        const exactEntry = parentEntries.find(entry => String(entry?.name || '') === leaf);
        if (!exactEntry) {
          const directParent = failedPath === root;
          return {
            root, entries: [], coverageState: 'complete', namespaceState: 'absent',
            evidence: directParent ? 'complete-parent-listing' : 'complete-ancestor-listing',
            evidenceRoot: parent, missingSegment: leaf, directError: failures.join('; ').slice(0, 300),
          };
        }
        return {
          root, entries: [], coverageState: 'inaccessible',
          namespaceState: failedPath === root ? 'present-unreadable' : 'unknown',
          evidence: failedPath === root ? 'root-list-failed' : 'ancestor-path-unreadable',
          error: failures.join('; ').slice(0, 300),
        };
      } catch (parentError) {
        failures.push(errorText(parentError));
        if (parent === '/') {
          return {
            root, entries: [], coverageState: 'inaccessible', namespaceState: 'unknown',
            evidence: 'ancestor-list-failed', error: failures.join('; ').slice(0, 300),
          };
        }
        failedPath = parent;
      }
    }
  }
}

module.exports = { inspectFtpScanRoot };
