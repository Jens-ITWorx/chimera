'use strict';

const crypto = require('crypto');

const REQUIRED_CAPABILITIES = Object.freeze(['copyFirst', 'resume', 'verifyHash', 'gameActiveGuard', 'freeSpaceGuard']);

function createMemoryJournalStore() {
  const rows = new Map();
  return {
    get: id => rows.has(id) ? structuredClone(rows.get(id)) : null,
    put: journal => { rows.set(journal.id, structuredClone(journal)); return structuredClone(journal); },
    list: () => [...rows.values()].map(value => structuredClone(value)),
  };
}

function unavailableLiveProvider() {
  return Object.freeze({
    probe: () => ({ provider: 'unavailable', version: null, live: true, available: false, reason: 'No proven live move/copy provider contract is configured.', capabilities: Object.fromEntries([...REQUIRED_CAPABILITIES, 'deleteSource'].map(key => [key, false])) }),
  });
}

function createGameMoveAdapterService({ provider = unavailableLiveProvider(), journals = createMemoryJournalStore(), now = () => Date.now(), uuid = () => crypto.randomUUID() } = {}) {
  function probe() {
    const result = provider.probe();
    const capabilities = result?.capabilities || {};
    return { ...result, capabilities, compatible: result?.available === true && REQUIRED_CAPABILITIES.every(key => capabilities[key] === true) };
  }

  function requireCompatible() {
    const capability = probe();
    if (!capability.compatible) throw new Error(`Move/copy provider unavailable or capability mismatch: ${capability.reason || capability.provider || 'unknown provider'}.`);
    return capability;
  }

  function update(journal, fields) {
    return journals.put({ ...journal, ...fields, updatedAt: now() });
  }

  async function run(id) {
    const capability = requireCompatible();
    let journal = journals.get(id);
    if (!journal) throw new Error('Move/copy journal not found.');
    if (journal.status === 'verified' || journal.status === 'completed') return journal;
    if (await provider.isGameActive(journal.titleId)) return update(journal, { status: 'blocked', error: 'game-active', deleteEligible: false });
    const freeBytes = await provider.freeBytes(journal.destinationId);
    const remaining = Math.max(0, journal.totalBytes - journal.bytesCopied);
    if (!Number.isFinite(Number(freeBytes)) || Number(freeBytes) < remaining) return update(journal, { status: 'blocked', error: 'insufficient-free-space', freeBytes: Number.isFinite(Number(freeBytes)) ? Number(freeBytes) : null, deleteEligible: false });

    journal = update(journal, { status: 'copying', error: null, provider: capability.provider, providerVersion: capability.version });
    try {
      const copied = await provider.copy({
        titleId: journal.titleId,
        sourceId: journal.sourceId,
        destinationId: journal.destinationId,
        offset: journal.bytesCopied,
        totalBytes: journal.totalBytes,
        onProgress: bytesCopied => { journal = update(journal, { bytesCopied: Math.max(journal.bytesCopied, Number(bytesCopied) || 0) }); },
      });
      journal = update(journal, { bytesCopied: Number(copied?.bytesCopied ?? journal.totalBytes) });
      if (journal.bytesCopied < journal.totalBytes) return update(journal, { status: 'interrupted', error: 'copy-incomplete', deleteEligible: false });
    } catch (error) {
      const bytesCopied = Number(error.bytesCopied);
      return update(journal, { status: 'interrupted', error: String(error.message || error), bytesCopied: Number.isFinite(bytesCopied) ? Math.max(journal.bytesCopied, bytesCopied) : journal.bytesCopied, deleteEligible: false });
    }

    journal = update(journal, { status: 'verifying' });
    const [sourceHash, destinationHash] = await Promise.all([
      provider.hashSource(journal.sourceId, journal.titleId),
      provider.hashDestination(journal.destinationId, journal.titleId),
    ]);
    if (!sourceHash || sourceHash !== destinationHash || (journal.expectedHash && sourceHash !== journal.expectedHash)) {
      return update(journal, { status: 'needs_attention', error: 'hash-mismatch', sourceHash: sourceHash || null, destinationHash: destinationHash || null, deleteEligible: false });
    }
    return update(journal, { status: 'verified', error: null, sourceHash, destinationHash, verifiedAt: now(), deleteEligible: provider.probe().capabilities?.deleteSource === true });
  }

  async function start({ titleId, sourceId, destinationId, totalBytes, expectedHash = null } = {}) {
    requireCompatible();
    if (!titleId || !sourceId || !destinationId || sourceId === destinationId) throw new Error('A title and distinct source/destination IDs are required.');
    const bytes = Number(totalBytes);
    if (!Number.isFinite(bytes) || bytes <= 0) throw new Error('A positive total byte count is required.');
    const createdAt = now();
    const journal = journals.put({ id: uuid(), titleId: String(titleId), sourceId: String(sourceId), destinationId: String(destinationId), totalBytes: Math.trunc(bytes), bytesCopied: 0, expectedHash, status: 'planned', error: null, deleteEligible: false, sourceDeleted: false, createdAt, updatedAt: createdAt });
    return run(journal.id);
  }

  async function resume(id) {
    const journal = journals.get(id);
    if (!journal || journal.status !== 'interrupted') throw new Error('Only an interrupted journal can resume.');
    return run(id);
  }

  async function deleteSource(id, confirmation) {
    requireCompatible();
    const journal = journals.get(id);
    if (!journal || journal.status !== 'verified' || journal.deleteEligible !== true) throw new Error('Source deletion is unavailable until copy verification succeeds.');
    const phrase = `DELETE SOURCE ${journal.id}`;
    if (confirmation !== phrase) throw new Error(`Exact confirmation required: ${phrase}`);
    await provider.deleteSource({ sourceId: journal.sourceId, titleId: journal.titleId });
    return update(journal, { status: 'completed', sourceDeleted: true, sourceDeletedAt: now(), deleteEligible: false });
  }

  return Object.freeze({ probe, start, resume, deleteSource, get: journals.get, list: journals.list });
}

module.exports = { createGameMoveAdapterService, createMemoryJournalStore, unavailableLiveProvider, REQUIRED_CAPABILITIES };
