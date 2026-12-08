'use strict';
const KINDS = new Set(['version', 'install_state', 'protection_state']);
const quote = value => `'${String(value).replace(/'/g, "''")}'`;
function createSemanticEvidenceService(db, { now = () => Date.now() } = {}) {
  function title(value) {
    const id = String(value || '').trim().toUpperCase();
    if (!/^(CUSA|PPSA)\d{5}$/.test(id)) throw new Error('A valid CUSA or PPSA title ID is required.');
    const row = db.runQuery(`SELECT id, title_id FROM titles WHERE UPPER(title_id) = ${quote(id)} LIMIT 1`)[0];
    if (!row) throw new Error('The title is not present in the v3 catalog.');
    return row;
  }
  function record(input = {}) {
    const subject = title(input.externalTitleId);
    const kind = String(input.kind || '').trim().toLowerCase();
    const value = String(input.value ?? '').trim();
    const reason = String(input.reason || '').trim();
    const expiresAt = Number(input.expiresAt);
    const createdAt = now();
    if (!KINDS.has(kind)) throw new Error('Unsupported semantic evidence kind.');
    if (!value || value.length > 120) throw new Error('A bounded evidence value is required.');
    if (reason.length < 10 || reason.length > 500) throw new Error('A concrete reason of 10-500 characters is required.');
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= createdAt || expiresAt > createdAt + 30 * 86400000) throw new Error('The evidence expiry must be within the next 30 days.');
    const params = { titleId: Number(subject.id), kind, value, reason, expiresAt, createdAt, createdBy: String(input.createdBy || 'local-user').slice(0, 80) };
    db.runMutatingSqlWithParams(`INSERT INTO semantic_evidence_overrides
      (title_id, evidence_kind, evidence_value, reason, expires_at, created_at, created_by)
      VALUES (@titleId, @kind, @value, @reason, @expiresAt, @createdAt, @createdBy)`, params);
    return { externalTitleId: subject.title_id, kind, value, reason, expiresAt, createdAt, advisoryOnly: true };
  }
  function list({ externalTitleId = '', includeExpired = false } = {}) {
    const where = ['o.revoked_at IS NULL'];
    if (!includeExpired) where.push(`o.expires_at > ${now()}`);
    if (externalTitleId) where.push(`UPPER(t.title_id) = ${quote(String(externalTitleId).trim().toUpperCase())}`);
    return db.runQuery(`SELECT o.id, t.title_id AS external_title_id, o.evidence_kind,
      o.evidence_value, o.reason, o.expires_at, o.created_at, o.created_by
      FROM semantic_evidence_overrides o JOIN titles t ON t.id = o.title_id
      WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC LIMIT 500`);
  }
  function diagnostics() {
    const row = db.runQuery(`SELECT COUNT(*) AS rows_total,
      SUM(CASE WHEN installed != 0 THEN 1 ELSE 0 END) AS legacy_installed_rows,
      SUM(CASE WHEN backed_up != 0 THEN 1 ELSE 0 END) AS legacy_backed_up_rows,
      SUM(CASE WHEN COALESCE(version, '') != '' THEN 1 ELSE 0 END) AS legacy_version_rows FROM games`)[0] || {};
    return { compatibilityFieldsReadOnly: true, legacyReadsDiagnosticOnly: true,
      rowsTotal: Number(row.rows_total || 0), legacyInstalledRows: Number(row.legacy_installed_rows || 0),
      legacyBackedUpRows: Number(row.legacy_backed_up_rows || 0), legacyVersionRows: Number(row.legacy_version_rows || 0),
      activeManualEvidence: list({}).length };
  }
  return { record, list, diagnostics };
}
module.exports = { createSemanticEvidenceService, KINDS };
