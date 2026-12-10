'use strict';

const { createJobExecutionLease } = require('./job-execution-lease');
const { readOperationBytes, writeDurableJson } = require('./durable-operation-json');
const { L } = require('../core/localized-message');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_RECORDS = 2048;
const RETENTION_MS = 24 * 60 * 60 * 1000;
const PLAN_ID = /^[a-f0-9]{16}$/;
const OWNER = /^[a-f0-9]{64}$/;
const validAnswer = answer => answer === null || (answer?.accepted === true && answer.installed === false
  && typeof answer.kind === 'string' && /^[a-z-]{1,20}$/.test(answer.kind)
  && (answer.jobId === undefined || (typeof answer.jobId === 'string' && answer.jobId.length <= 100)));

function createCompanionConfirmationReceipts(filename, now) {
  const lock = createJobExecutionLease(filename, { lockSuffix: '.lock', now });
  const unavailable = () => Object.assign(new Error(L('The confirmation record is unavailable.', 'Het bevestigingsbewijs is niet beschikbaar.')), { code: 'COMPANION_CONFIRMATION_STATUS', statusCode: 503 });

  function read() {
    const bytes = readOperationBytes(filename, { maxBytes: MAX_BYTES });
    if (!bytes) return [];
    const records = JSON.parse(bytes);
    if (!Array.isArray(records) || records.length > MAX_RECORDS || records.some(record =>
      !record || !PLAN_ID.test(record.planId) || !OWNER.test(record.owner) || !Number.isFinite(record.expiresAt)
      || !validAnswer(record.answer))) throw unavailable();
    return records.filter(record => record.expiresAt > now());
  }

  function update(change) {
    lock.acquire();
    try {
      const records = read();
      change(records);
      writeDurableJson(filename, records, { maxBytes: MAX_BYTES });
    } finally {
      lock.release();
    }
  }

  function begin(planId, owner) {
    update(records => {
      if (!PLAN_ID.test(planId) || records.length >= MAX_RECORDS || records.some(record => record.planId === planId)) throw unavailable();
      records.push({ planId, owner, expiresAt: now() + RETENTION_MS, answer: null });
    });
  }

  function finish(planId, owner, answer) {
    update(records => {
      const record = records.find(item => item.planId === planId && item.owner === owner);
      if (!record || !validAnswer(answer)) throw unavailable();
      record.answer = answer;
    });
  }

  function get(planId, owner) {
    if (!PLAN_ID.test(planId)) return null;
    return read().find(record => record.planId === planId && record.owner === owner) || null;
  }

  return { begin, finish, get };
}

module.exports = { createCompanionConfirmationReceipts };
