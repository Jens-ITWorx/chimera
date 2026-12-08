'use strict';

module.exports = {
  version: 18,
  description: 'Create immutable save recovery plans and journals',
  id: '0018-create-save-recovery-plans',
  up(db) {
    db.run(`CREATE TABLE IF NOT EXISTS save_recovery_plans (
      id TEXT PRIMARY KEY, plan_sha256 TEXT NOT NULL UNIQUE CHECK(length(plan_sha256)=64), title_id TEXT NOT NULL,
      source_account_id TEXT NOT NULL, target_account_id TEXT NOT NULL, adapter_id TEXT NOT NULL, adapter_version TEXT NOT NULL,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, plan_json TEXT NOT NULL
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS save_recovery_runs (
      id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES save_recovery_plans(id), status TEXT NOT NULL CHECK(status IN ('running','completed','failed','rolled_back','rollback_failed')),
      backup_json TEXT NOT NULL DEFAULT '{}', started_at INTEGER NOT NULL, completed_at INTEGER, error_message TEXT NOT NULL DEFAULT ''
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS save_recovery_run_steps (
      run_id TEXT NOT NULL REFERENCES save_recovery_runs(id), step_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','running','completed','failed')), input_sha256 TEXT, output_sha256 TEXT,
      result_json TEXT NOT NULL DEFAULT '{}', error_message TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL,
      PRIMARY KEY(run_id, step_id), UNIQUE(run_id, ordinal)
    )`);
    db.run(`CREATE TRIGGER IF NOT EXISTS save_recovery_plans_immutable_update BEFORE UPDATE ON save_recovery_plans BEGIN SELECT RAISE(ABORT, 'save recovery plan is immutable'); END`);
    db.run(`CREATE TRIGGER IF NOT EXISTS save_recovery_plans_immutable_delete BEFORE DELETE ON save_recovery_plans BEGIN SELECT RAISE(ABORT, 'save recovery plan is immutable'); END`);
  },
};