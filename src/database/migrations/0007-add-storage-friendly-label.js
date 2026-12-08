'use strict';

module.exports = {
  version: 7,
  description: 'Add persistent user-friendly labels for storage devices',
  up(db) {
    const names = new Set((db.exec('PRAGMA table_info(storage_devices)')?.[0]?.values || []).map(row => String(row[1])));
    if (!names.has('friendly_label')) db.run('ALTER TABLE storage_devices ADD COLUMN friendly_label TEXT DEFAULT NULL');
  },
};
