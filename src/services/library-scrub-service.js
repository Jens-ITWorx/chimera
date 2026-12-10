'use strict';
// Night check of verified library copies against their per-file manifest. It only reads; a mismatch
// marks the copy needs_attention and notifies, it never repairs or deletes anything.
const fs = require('node:fs');
const path = require('node:path');
const { selectScrubCandidates, scrubCopy } = require('../core/library-scrub');
const { observeLocalCopy } = require('../core/local-copy-fingerprint');
const { BACKUP_MANIFEST_DIRECTORY } = require('./local-library-scanner');

function createLibraryScrubService({ db, settings, hashFile, notify = async () => {}, now = Date.now }) {
  async function run() {
    const budget = Math.max(1, Math.min(2048, Number(settings.get('operations.scrub.maxGigabytes', 50)) || 50)) * 1024 ** 3;
    const rows = db.runQuery(`SELECT lc.id, lc.relative_path, lc.size_bytes, lc.last_verified_at, lc.inventory_hash, lc.last_seen_at, sv.mount_path
      FROM local_copies lc JOIN storage_volumes sv ON sv.id=lc.volume_id
      WHERE lc.hash_algorithm='sha256' AND lc.manifest_id LIKE 'chimera.verified-backup.v1:%' AND lc.availability_state='available'`) || [];
    const results = [];
    for (const row of selectScrubCandidates(rows, budget)) {
      let manifest = null;
      try { manifest = JSON.parse(fs.readFileSync(path.join(row.mount_path, BACKUP_MANIFEST_DIRECTORY, `${path.basename(row.relative_path)}.json`), 'utf8')); } catch (_) { manifest = null; }
      const directory = path.join(row.mount_path, row.relative_path);
      const before = await observeLocalCopy(directory);
      const result = await scrubCopy({ directory, manifest, expectedInventoryHash: row.inventory_hash, hashFile });
      const after = result.ok ? await observeLocalCopy(directory) : null;
      const ok = result.ok && Boolean(after && before?.contentFingerprint === after.contentFingerprint
        && after.fileCount === manifest.files.length);
      const where = 'WHERE id=@id AND last_verified_at IS @previousVerification AND last_seen_at IS @previousScan AND inventory_hash=@inventoryHash';
      const previous = { id: Number(row.id), previousVerification: row.last_verified_at, previousScan: row.last_seen_at, inventoryHash: row.inventory_hash };
      if (ok) {
        db.runMutatingSqlWithParams(`UPDATE local_copies SET last_verified_at=@now, integrity_state='verified',
          hash_state='recorded', content_fingerprint=@contentFingerprint, size_bytes=@sizeBytes ${where}`,
        { ...previous, now: now(), contentFingerprint: after.contentFingerprint, sizeBytes: after.sizeBytes });
      } else {
        db.runMutatingSqlWithParams(`UPDATE local_copies SET integrity_state='needs_attention' ${where}`, previous);
      }
      results.push({ copyId: Number(row.id), ok, mismatchCount: ok ? 0 : result.mismatchCount || 1, bytesRead: result.bytesRead });
    }
    const damaged = results.filter(item => !item.ok);
    if (damaged.length) await notify({ title: 'Library copies need attention', message: `${damaged.length} library copy or copies no longer match their verified contents.`, severity: 'warning', dedupeKey: damaged.map(item => item.copyId).sort().join('|') });
    return { checked: results.length, damaged: damaged.length, bytesRead: results.reduce((sum, item) => sum + item.bytesRead, 0) };
  }
  return { run };
}

module.exports = { createLibraryScrubService };
