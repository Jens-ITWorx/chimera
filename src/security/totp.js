'use strict';

const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buffer) {
  let bits = 0; let value = 0; let output = '';
  for (const byte of buffer) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { output += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(text) {
  let bits = 0; let value = 0; const output = [];
  for (const raw of String(text || '').toUpperCase().replace(/=+$/, '')) { const index = ALPHABET.indexOf(raw); if (index < 0) throw new Error('Ongeldige TOTP-secret.'); value = (value << 5) | index; bits += 5; if (bits >= 8) { output.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(output);
}

function generateTotp(secret, timestamp = Date.now(), { period = 30, digits = 6 } = {}) {
  const counter = BigInt(Math.floor(timestamp / 1_000 / period)); const message = Buffer.alloc(8); message.writeBigUInt64BE(counter);
  const digest = crypto.createHmac('sha1', base32Decode(secret)).update(message).digest(); const offset = digest[digest.length - 1] & 15;
  const number = (digest.readUInt32BE(offset) & 0x7fffffff) % (10 ** digits); return String(number).padStart(digits, '0');
}

function safeEqual(left, right) { const a = Buffer.from(String(left)); const b = Buffer.from(String(right)); return a.length === b.length && crypto.timingSafeEqual(a, b); }
function recoveryHash(code) { return crypto.createHash('sha256').update(String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex'); }

function createTotpService({ settings, secrets, now = () => Date.now() } = {}) {
  function status() {
    return { enabled: settings.get('auth.totp.enabled', false) === true && secrets.has('auth.totp.secret'), pending: secrets.has('auth.totp.pending'), recoveryCodesRemaining: (settings.get('auth.totp.recoveryHashes', []) || []).length, passkeys: { available: false, prepared: true, reason: 'WebAuthn requires persistent credential storage and origin-bound registration; this release does not expose an incomplete login flow.' } };
  }
  function begin({ account } = {}) {
    const secret = base32Encode(crypto.randomBytes(20)); secrets.set('auth.totp.pending', secret);
    const label = encodeURIComponent(`Chimera:${String(account || settings.get('admin.username', 'admin')).slice(0, 64)}`);
    return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=Chimera&algorithm=SHA1&digits=6&period=30`, shownOnce: true, enabled: false };
  }
  function verifySecret(secret, code) { return [-1, 0, 1].some(offset => safeEqual(generateTotp(secret, now() + offset * 30_000), String(code || '').replace(/\s/g, ''))); }
  function confirm({ code } = {}) {
    const pending = secrets.get('auth.totp.pending'); if (!pending) throw new Error('Start eerst een nieuwe TOTP-koppeling.');
    if (!verifySecret(pending, code)) throw new Error('TOTP-code is ongeldig.');
    secrets.set('auth.totp.secret', pending); secrets.set('auth.totp.pending', ''); settings.set('auth.totp.enabled', true);
    const recoveryCodes = Array.from({ length: 8 }, () => `${base32Encode(crypto.randomBytes(5)).slice(0, 4)}-${base32Encode(crypto.randomBytes(5)).slice(0, 8)}`);
    settings.set('auth.totp.recoveryHashes', recoveryCodes.map(recoveryHash));
    return { enabled: true, recoveryCodes, shownOnce: true };
  }
  function verifyLoginCode(code, { consumeRecovery = true } = {}) {
    if (!status().enabled) return true;
    const normalized = String(code || '').trim();
    if (/^\d{6}$/.test(normalized) && verifySecret(secrets.get('auth.totp.secret'), normalized)) return true;
    const hash = recoveryHash(normalized); const hashes = settings.get('auth.totp.recoveryHashes', []) || []; const index = hashes.findIndex(item => safeEqual(item, hash));
    if (index >= 0) { if (consumeRecovery) { const next = [...hashes]; next.splice(index, 1); settings.set('auth.totp.recoveryHashes', next); } return true; }
    return false;
  }
  function disable({ code } = {}) {
    if (!verifyLoginCode(code)) throw new Error('TOTP- of recoverycode is ongeldig.');
    settings.set('auth.totp.enabled', false); settings.set('auth.totp.recoveryHashes', []); secrets.set('auth.totp.secret', ''); secrets.set('auth.totp.pending', '');
    return status();
  }
  return { status, begin, confirm, verifyLoginCode, disable };
}

module.exports = { createTotpService, base32Encode, base32Decode, generateTotp, recoveryHash };
