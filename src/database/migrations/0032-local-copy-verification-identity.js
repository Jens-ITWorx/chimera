'use strict';

module.exports = {
  version: 32,
  description: 'Record a filesystem fingerprint alongside each local copy observation',
  up(db) {
    const columns = db.exec('PRAGMA table_info(local_copies)')[0]?.values ?? [];
    if (!columns.some((column) => column[1] === 'content_fingerprint')) {
      db.run('ALTER TABLE local_copies ADD COLUMN content_fingerprint TEXT DEFAULT NULL');
    }
  },
};
