'use strict';

function registerTransferCommands(register, { transfer, asObject }) {
  register({ name: 'transfer:state', classification: 'read-only', handler: () => transfer.state() });
  register({ name: 'transfer:pause', classification: 'mutating', handler: () => { transfer.pause(); return { success: true }; } });
  register({ name: 'transfer:resume', classification: 'mutating', handler: () => { transfer.resume(); return { success: true }; } });
  register({ name: 'transfer:cancel', classification: 'mutating', validate: asObject, handler: input => ({ success: transfer.cancel(input.id) }) });
  register({ name: 'transfer:clear-done', classification: 'mutating', handler: () => { transfer.clearDone(); return { success: true }; } });
  register({ name: 'transfer:set-concurrent', classification: 'mutating', validate: asObject, handler: input => ({ success: true, maxConcurrent: transfer.setConcurrent(input.n) }) });
  register({ name: 'transfer:retry', classification: 'mutating', validate: asObject, handler: input => ({ success: transfer.retry(input.id) }) });
  register({ name: 'transfer:set-policy', classification: 'sensitive', validate: asObject, handler: input => ({ success: true, policy: transfer.setPolicy(input) }) });
}

module.exports = { registerTransferCommands };
