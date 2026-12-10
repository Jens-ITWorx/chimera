'use strict';
const { createHash } = require('node:crypto');

function interruptedWriterProof(ownerId, ownership, now) {
  return (record) => {
    ownership.assertCurrent();
    const lock = ownership.status();
    // These writers run in-process. Exclusive ownership proves the earlier writer ended.
    if (!lock?.ownedHere || record.ownerId !== ownerId) return null;
    return {
      inactive: true, terminal: true, observedAt: now(),
      evidenceSha256: createHash('sha256').update(JSON.stringify([record.id, ownerId, lock.owner])).digest('hex'),
    };
  };
}

function releaseImportCapacity({ service, ownerId, ownership, now }) {
  service?.releaseInterrupted({ ownerId, prove: interruptedWriterProof(ownerId, ownership, now) });
}

function withImportCapacity({ service, ownerId, directory, bytes, ownership, now }, run) {
  if (!service) return run(null);
  if (bytes === 0) {
    releaseImportCapacity({ service, ownerId, ownership, now });
    return run(null);
  }
  return service.withReservationForPath({
    ownerId, path: directory, requiredBytes: bytes, purpose: ownerId.split(':')[0],
    supersedeInterrupted: interruptedWriterProof(ownerId, ownership, now),
  }, run);
}

module.exports = { releaseImportCapacity, withImportCapacity };
