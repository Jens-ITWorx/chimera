'use strict';

function columns(db, table) {
  return new Set((db.exec(`PRAGMA table_info(${table})`)?.[0]?.values || []).map(row => String(row[1])));
}

function addColumn(db, table, name, definition) {
  if (!columns(db, table).has(name)) db.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
}

module.exports = {
  version: 6,
  description: 'Add explicit storage identity, capacity and capability provenance',
  up(db) {
    addColumn(db, 'storage_devices', 'adapter_id', 'TEXT DEFAULT NULL');
    addColumn(db, 'storage_devices', 'identity_source', 'TEXT DEFAULT NULL');
    addColumn(db, 'storage_devices', 'identity_seen_at', 'INTEGER DEFAULT NULL');
    addColumn(db, 'storage_volumes', 'capacity_source', 'TEXT DEFAULT NULL');
    addColumn(db, 'storage_volumes', 'capabilities_json', 'TEXT DEFAULT NULL');
    addColumn(db, 'storage_volumes', 'capabilities_source', 'TEXT DEFAULT NULL');
    addColumn(db, 'storage_volumes', 'capabilities_seen_at', 'INTEGER DEFAULT NULL');
    db.run('CREATE INDEX IF NOT EXISTS idx_storage_devices_adapter ON storage_devices(scope, adapter_id, availability_state)');
  },
};
