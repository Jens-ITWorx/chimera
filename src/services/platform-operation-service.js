'use strict';

const crypto = require('crypto');

function createPlatformOperationService({ settings, operations = {}, broadcast = () => {}, now = () => Date.now() } = {}) {
  const handlers = new Map(Object.entries(operations));
  function read() {
    const value = settings?.get?.('platformOperations.jobs', []);
    return Array.isArray(value) ? value.slice(-100) : [];
  }
  function write(jobs) { settings?.set?.('platformOperations.jobs', jobs.slice(-100)); }
  const recovered = read().map(job => ['queued', 'running'].includes(job.state) ? { ...job, state: 'interrupted', updatedAt: new Date(now()).toISOString(), error: 'Application stopped before the operation completed.' } : job);
  write(recovered);

  function update(id, fields) {
    const jobs = read();
    const index = jobs.findIndex(job => job.id === id);
    if (index < 0) return null;
    jobs[index] = { ...jobs[index], ...fields, updatedAt: new Date(now()).toISOString() };
    write(jobs);
    broadcast('platform:operation', jobs[index]);
    return jobs[index];
  }

  function start(input = {}) {
    const type = String(input.type || '');
    const handler = handlers.get(type);
    if (!handler) throw new Error('Unknown platform operation type');
    const timestamp = new Date(now()).toISOString();
    const job = { id: crypto.randomUUID(), type, state: 'queued', progress: 0, createdAt: timestamp, updatedAt: timestamp, result: null, error: null };
    write([...read(), job]);
    Promise.resolve().then(async () => {
      update(job.id, { state: 'running', progress: 10 });
      try {
        const result = await handler(input.payload || {});
        update(job.id, { state: 'completed', progress: 100, result });
      } catch (error) {
        update(job.id, { state: 'failed', progress: 100, error: String(error.message || error) });
      }
    });
    return job;
  }

  return Object.freeze({
    types: () => [...handlers.keys()],
    start,
    list: () => ({ jobs: read().slice().reverse(), resumableAfterRestart: false, interruptedStatePreserved: true }),
    get: input => read().find(job => job.id === String(input?.id || '')) || null,
  });
}

module.exports = { createPlatformOperationService };
