'use strict';

const fs = require('fs');
const path = require('path');

function atomicWrite(filePath, value, mode = 0o640) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, value, { encoding: 'utf8', mode });
  fs.renameSync(tmp, filePath);
}

class SettingsStore {
  constructor(filePath) {
    this.filePath = filePath;
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o750 });
    this.data = {};
    if (fs.existsSync(filePath)) {
      try { this.data = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
      catch (error) { throw new Error(`Instellingenbestand is ongeldig: ${error.message}`); }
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

  merge(values) {
    this.data = { ...this.data, ...values };
    this.save();
  }

  snapshot() {
    return JSON.parse(JSON.stringify(this.data));
  }

  replace(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      throw new Error('Instellingenherstel vereist een JSON-object.');
    }
    this.data = JSON.parse(JSON.stringify(values));
    this.save();
  }

  save() {
    atomicWrite(this.filePath, JSON.stringify(this.data, null, 2) + '\n');
  }
}

module.exports = { SettingsStore, atomicWrite };
