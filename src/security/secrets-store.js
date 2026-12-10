'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { atomicWrite, assertStoreWritable } = require('../persistence/settings-store');

function readOrCreateKey(keyFile) {
  fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(keyFile)) {
    const key = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, key.toString('base64') + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return key;
  }
  return readKey(keyFile);
}

function readKey(keyFile) {
  const raw = fs.readFileSync(keyFile, 'utf8').trim();
  const key = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('APP_SECRET_KEY_FILE moet een 32-byte sleutel bevatten (base64 of hex).');
  return key;
}

class SecretsStore {
  constructor({ filePath, keyFile }) {
    this.filePath = filePath;
    this.keyFile = keyFile;
    this.key = fs.existsSync(filePath) ? readKey(keyFile) : readOrCreateKey(keyFile);
    this.data = {};
    if (fs.existsSync(filePath)) this.data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }

  set(name, value) {
    assertStoreWritable(this);
    if (value == null || value === '') {
      delete this.data[name];
    } else {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
      const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
      this.data[name] = {
        v: 1,
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        data: encrypted.toString('base64'),
      };
    }
    this.save();
  }

  draft() {
    return Object.assign(Object.create(SecretsStore.prototype), { data: structuredClone(this.data), key: this.key, save() {} });
  }

  save() {
    assertStoreWritable(this);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    atomicWrite(this.filePath, JSON.stringify(this.data, null, 2) + '\n', 0o600);
  }

  get(name) {
    const item = this.data[name];
    if (!item) return '';
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(item.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(item.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(item.data, 'base64')), decipher.final()]).toString('utf8');
  }

  has(name) { return Object.prototype.hasOwnProperty.call(this.data, name); }
  status(name) { return { configured: this.has(name), masked: this.has(name) ? '••••••••' : '' }; }
}

module.exports = { SecretsStore, readKey, readOrCreateKey };
