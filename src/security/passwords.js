'use strict';

const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
    throw new Error('Het wachtwoord moet 12 tot 256 tekens lang zijn.');
  }
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
}

async function verifyPassword(password, encoded) {
  try {
    const [algorithm, n, r, p, salt, expected] = String(encoded).split('$');
    if (algorithm !== 'scrypt') return false;
    const expectedBuffer = Buffer.from(expected, 'base64');
    const actual = await scrypt(String(password), Buffer.from(salt, 'base64'), expectedBuffer.length, {
      N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
    });
    return actual.length === expectedBuffer.length && crypto.timingSafeEqual(actual, expectedBuffer);
  } catch (_) { return false; }
}

module.exports = { hashPassword, verifyPassword };
