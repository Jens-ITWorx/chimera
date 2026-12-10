'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { L } = require('../core/localized-message');
const { atomicWrite, syncDirectory } = require('../persistence/settings-store');
const { readKey } = require('../security/secrets-store');
const { readOperationBytes, writeDurableJson } = require('./durable-operation-json');
const { createJobExecutionLease } = require('./job-execution-lease');

const LIMIT = 8 * 1024 * 1024;
const label = Buffer.from('chimera-settings-patch-v1');
const journalFor = (settingsFile) => path.join(path.dirname(settingsFile), '.settings-patch.json');
const serialized = (data) => JSON.stringify(data, null, 2) + '\n';

function recoveryError(cause) {
  return Object.assign(new Error(L('Settings recovery must finish before another update.', 'Instellingenherstel moet klaar zijn vóór een nieuwe wijziging.'), { cause }),
    { statusCode: 503, code: 'SETTINGS_RECOVERY_REQUIRED' });
}

function seal(previous, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(label);
  const bytes = Buffer.concat([cipher.update(JSON.stringify(previous)), cipher.final()]);
  return { schema: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), bytes: bytes.toString('base64') };
}

function removeJournal(journal) {
  fs.unlinkSync(journal);
  syncDirectory(path.dirname(journal));
}

function applyPrevious(previous, settingsFile, secretsFile) {
  for (const [target, content, mode] of [[settingsFile, previous.settings, 0o640], [secretsFile, previous.secrets, 0o600]]) {
    if (content === null) {
      fs.rmSync(target, { force: true });
      if (fs.existsSync(path.dirname(target))) syncDirectory(path.dirname(target));
    } else atomicWrite(target, content, mode);
  }
}

function restore(journal, settingsFile, secretsFile, key) {
  const encoded = readOperationBytes(journal, { maxBytes: LIMIT });
  if (!encoded) return false;
  try {
    const payload = JSON.parse(encoded);
    if (payload.schema !== 1) throw new Error('Unknown settings journal version');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64'));
    decipher.setAAD(label);
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    const previous = JSON.parse(Buffer.concat([decipher.update(Buffer.from(payload.bytes, 'base64')), decipher.final()]));
    applyPrevious(previous, settingsFile, secretsFile);
    removeJournal(journal);
    return true;
  } catch (error) {
    throw recoveryError(error);
  }
}

function recoverSettingsPatch(settingsFile, { filePath, keyFile }) {
  const journal = journalFor(settingsFile);
  if (!fs.existsSync(journal)) return false;
  return withSettingsLock(settingsFile, () => restore(journal, settingsFile, filePath, readKey(keyFile)));
}

function withSettingsLock(settingsFile, action) {
  const lock = createJobExecutionLease(settingsFile, { lockSuffix: '.patch.lock' });
  lock.acquire();
  try { return action(); } finally { lock.release(); }
}

function prepareSettingsPatch(settings, secrets) {
  const journal = journalFor(settings.filePath);
  if (fs.existsSync(journal)) throw recoveryError();
  const draftSettings = settings.draft();
  const draftSecrets = secrets.draft();
  return {
    settings: draftSettings,
    secrets: draftSecrets,
    commit: () => withSettingsLock(settings.filePath, () => {
      if (fs.existsSync(journal)) throw recoveryError();
      const settingsData = serialized(draftSettings.data);
      const secretsData = serialized(draftSecrets.data);
      const writeSettings = settingsData !== serialized(settings.data);
      const writeSecrets = secretsData !== serialized(secrets.data);
      if (!writeSettings && !writeSecrets) return;
      const previous = {
        settings: readOperationBytes(settings.filePath, { maxBytes: LIMIT })?.toString('utf8') ?? null,
        secrets: readOperationBytes(secrets.filePath, { maxBytes: LIMIT })?.toString('utf8') ?? null,
      };
      writeDurableJson(journal, seal(previous, secrets.key), { maxBytes: LIMIT });
      try {
        if (writeSettings) atomicWrite(settings.filePath, settingsData);
        if (writeSecrets) atomicWrite(secrets.filePath, secretsData, 0o600);
        removeJournal(journal);
      } catch (error) {
        try {
          if (!restore(journal, settings.filePath, secrets.filePath, secrets.key)) {
            writeDurableJson(journal, seal(previous, secrets.key), { maxBytes: LIMIT });
            restore(journal, settings.filePath, secrets.filePath, secrets.key);
          }
        } catch (rollbackError) {
          settings.recoveryRequired = true;
          secrets.recoveryRequired = true;
          throw recoveryError(rollbackError);
        }
        throw Object.assign(new Error(L('Settings could not be saved. The saved configuration was restored.', 'Instellingen konden niet worden bewaard. De opgeslagen configuratie is hersteld.'), { cause: error }),
          { statusCode: 503, code: 'SETTINGS_WRITE_FAILED' });
      }
      settings.data = draftSettings.data;
      secrets.data = draftSecrets.data;
    }),
  };
}

module.exports = { prepareSettingsPatch, recoverSettingsPatch };
