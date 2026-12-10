'use strict';
const { L } = require('../core/localized-message');

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');

function syncDirectory(directory) {
  if (process.platform === 'win32') return;
  const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function assertStoreWritable(store) {
  if (store.recoveryRequired) {
    throw Object.assign(new Error(L('Settings recovery is required before writing.', 'Instellingenherstel is vereist vóór schrijven.')),
      { code: 'SETTINGS_RECOVERY_REQUIRED', statusCode: 503 });
  }
}

function atomicWrite(filePath, value, mode = 0o640) {
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, value, { encoding: 'utf8', mode, flag: 'wx', flush: true });
    fs.renameSync(tmp, filePath);
    syncDirectory(path.dirname(filePath));
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch (cleanup) { error.cleanupCode = cleanup.code; }
    throw error;
  }
}

class SettingsStore {
  constructor(filePath) {
    this.filePath = filePath;
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o750 });
    this.data = {};
    if (fs.existsSync(filePath)) {
      try { this.data = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
      catch (error) { throw new Error(L(`Settings file is invalid: ${error.message}`, `Instellingenbestand is ongeldig: ${error.message}`)); }
    }
  }

  get(key, fallback) {
    const parts = String(key).split('.');
    let current = this.data;
    for (const part of parts) {
      if (!current || !Object.prototype.hasOwnProperty.call(current, part)) return fallback;
      current = current[part];
    }
    return current;
  }

  set(key, value) {
    assertStoreWritable(this);
    const parts = String(key).split('.');
    let current = this.data;
    while (parts.length > 1) {
      const part = parts.shift();
      if (!current[part] || typeof current[part] !== 'object') current[part] = {};
      current = current[part];
    }
    current[parts[0]] = value;
    this.save();
  }

  delete(key) {
    assertStoreWritable(this);
    const parts = String(key).split('.');
    let current = this.data;
    while (parts.length > 1) { current = current?.[parts.shift()]; if (!current || typeof current !== 'object') return false; }
    if (!Object.prototype.hasOwnProperty.call(current, parts[0])) return false;
    delete current[parts[0]];
    this.save();
    return true;
  }

  merge(values) {
    assertStoreWritable(this);
    this.data = { ...this.data, ...values };
    this.save();
  }

  snapshot() {
    return JSON.parse(JSON.stringify(this.data));
  }

  draft() {
    return Object.assign(Object.create(SettingsStore.prototype), { data: this.snapshot(), save() {} });
  }

  replace(values) {
    assertStoreWritable(this);
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      throw new Error(L('Settings restore requires a JSON object.', 'Instellingenherstel vereist een JSON-object.'));
    }
    this.data = JSON.parse(JSON.stringify(values));
    this.save();
  }

  save() {
    assertStoreWritable(this);
    atomicWrite(this.filePath, JSON.stringify(this.data, null, 2) + '\n');
  }
}

module.exports = { SettingsStore, atomicWrite, assertStoreWritable, syncDirectory };
