'use strict';

const crypto = require('crypto');

const VERSION_EVIDENCE_CONFIDENCE = new Set(['low', 'medium', 'high']);
const CONSOLE_INSTALL_STATES = new Set(['observed', 'stale', 'device_unavailable', 'absent', 'unknown', 'legacy-unverified']);
const LOCAL_COPY_TYPES = new Set(['folder', 'archive', 'package-set', 'image', 'unknown']);
const AVAILABILITY_STATES = new Set(['unknown', 'available', 'stale', 'missing', 'offline']);
const PACKAGE_COMPONENT_TYPES = new Set(['base', 'update', 'dlc', 'unlocker', 'auxiliary', 'patch_bundle', 'apr_ampr', 'image', 'dump', 'dump_folder', 'metadata']);
const PACKAGE_DEPENDENCY_KINDS = new Set(['requires', 'after', 'optional']);

function toInteger(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function toText(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback;
}

function toTimestamp(value) {
  const n = Number(value);
  if (Number.isFinite(n)) return Math.max(0, Math.trunc(n));
  return Date.now();
}

function sanitizeCopyType(copyType) {
  const value = toText(copyType, 'folder').toLowerCase();
  return LOCAL_COPY_TYPES.has(value) ? value : 'unknown';
}

function sanitizeInstallState(state) {
  const value = toText(state, 'unknown').toLowerCase();
  return CONSOLE_INSTALL_STATES.has(value) ? value : 'unknown';
}

function sanitizeAvailabilityState(value) {
  const normalized = toText(value, 'unknown').toLowerCase();
  return AVAILABILITY_STATES.has(normalized) ? normalized : 'unknown';
}

function sanitizeConfidence(value) {
  const normalized = toText(value, 'low').toLowerCase();
  return VERSION_EVIDENCE_CONFIDENCE.has(normalized) ? normalized : 'low';
}

function sanitizeVersionEvidencePayload(payload = {}) {
  return {
    subjectType: toText(payload.subjectType, ''),
    subjectId: toInteger(payload.subjectId, 0),
    semanticVersion: toText(payload.semanticVersion, ''),
    rawVersion: toText(payload.rawVersion, ''),
    versionSource: toText(payload.versionSource, ''),
    observedAt: toTimestamp(payload.observedAt),
    confidence: sanitizeConfidence(payload.confidence),
    compatibleContext: toText(payload.compatibleContext, ''),
    evidenceJson: payload.evidenceJson ? String(payload.evidenceJson) : null,
  };
}

function sanitizePublicLocalCopy(row) {
  if (!row) return null;
  const relativePath = row.relative_path ?? row.relativePath;
  const copyType = row.copy_type ?? row.copyType;
  const baseVersion = row.base_version ?? row.baseVersion;
  const versionSource = row.version_source ?? row.versionSource;
  const sizeBytes = row.size_bytes ?? row.sizeBytes;
  const scanRunId = row.scan_run_id ?? row.scanRunId;
  const lastSeenAt = row.last_seen_at ?? row.lastSeenAt;
  const availabilityState = row.availability_state ?? row.availabilityState;
  return {
    id: toInteger(row.id, 0),
    titleId: toInteger(row.title_id, 0),
    volumeId: toInteger(row.volume_id, 0),
    relativePath: toText(relativePath, ''),
    copyType: sanitizeCopyType(copyType),
    baseVersion: toText(baseVersion, ''),
    versionSource: toText(versionSource, ''),
    sizeBytes: sizeBytes === null ? null : toInteger(sizeBytes, 0),
    scanRunId: scanRunId === null ? null : toInteger(scanRunId, 0),
    lastSeenAt: toInteger(lastSeenAt, 0),
    availabilityState: sanitizeAvailabilityState(availabilityState),
  };
}

function sanitizePublicConsoleInstall(row) {
  if (!row) return null;
  const consoleProfileId = row.console_profile_id ?? row.consoleProfileId;
  const remoteLocationKey = row.remote_location_key ?? row.remoteLocationKey;
  const installedVersion = row.installed_version ?? row.installedVersion;
  const installState = row.install_state ?? row.installState;
  const firstSeenAt = row.first_seen_at ?? row.firstSeenAt;
  const lastSeenAt = row.last_seen_at ?? row.lastSeenAt;
  const availabilityState = row.availability_state ?? row.availabilityState;
  return {
    id: toInteger(row.id, 0),
    titleId: toInteger(row.title_id, 0),
    consoleProfileId: toText(consoleProfileId, ''),
    volumeId: toInteger(row.volume_id, 0),
    remoteLocationKey: toText(remoteLocationKey, ''),
    installedVersion: toText(installedVersion, ''),
    installState: sanitizeInstallState(installState),
    firstSeenAt: toInteger(firstSeenAt, 0),
    lastSeenAt: toInteger(lastSeenAt, 0),
    availabilityState: sanitizeAvailabilityState(availabilityState || 'unknown'),
  };
}

function firstRow(rows) {
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

function parseJson(value, fallback) {
  try { return value == null ? fallback : JSON.parse(value); }
  catch (_) { return fallback; }
}

function sanitizePublicPackageComponent(row) {
  return {
    id: toInteger(row.id),
    packageSetId: toInteger(row.package_set_id),
    componentId: toText(row.component_key),
    type: PACKAGE_COMPONENT_TYPES.has(row.component_type) ? row.component_type : 'auxiliary',
    variantKey: row.variant_key == null ? null : toText(row.variant_key),
    variantOfComponentId: row.variant_of_component_id == null ? null : toInteger(row.variant_of_component_id),
    artifactId: row.artifact_id == null ? null : toText(row.artifact_id),
    originalRelativePath: toText(row.original_relative_path),
    normalizedRelativePath: toText(row.normalized_relative_path),
    size: toInteger(row.size_bytes),
    sha256: toText(row.sha256).toLowerCase(),
    version: row.version == null ? null : toText(row.version),
    contentId: row.content_id == null ? null : toText(row.content_id),
    region: row.region == null ? null : toText(row.region),
    required: Boolean(row.required),
    order: row.order_index == null ? null : toInteger(row.order_index),
    adapterHint: row.adapter_hint == null ? null : toText(row.adapter_hint),
    provenance: parseJson(row.provenance_json, []),
    metadata: parseJson(row.metadata_json, {}),
  };
}

function makePackageSetRepository(db) {
  const quoteInt = value => Math.max(0, toInteger(value));
  function hydrateSet(row) {
    if (!row) return null;
    const id = quoteInt(row.id);
    const components = db.runQuery(`SELECT * FROM package_components WHERE package_set_id = ${id} ORDER BY COALESCE(order_index, 2147483647), id`).map(sanitizePublicPackageComponent);
    const byDatabaseId = new Map(components.map(component => [component.id, component.componentId]));
    const dependencies = db.runQuery(`SELECT * FROM package_component_dependencies WHERE package_set_id = ${id} ORDER BY component_id, depends_on_component_id`).map(edge => ({
      componentId: byDatabaseId.get(toInteger(edge.component_id)),
      dependsOnComponentId: byDatabaseId.get(toInteger(edge.depends_on_component_id)),
      kind: edge.dependency_kind,
    }));
    return {
      id,
      titleId: quoteInt(row.title_id),
      setKey: toText(row.set_key),
      label: toText(row.label),
      variantKey: toText(row.variant_key, 'default'),
      parentSetId: row.parent_set_id == null ? null : quoteInt(row.parent_set_id),
      platform: toText(row.platform, 'unknown'),
      region: row.region == null ? null : toText(row.region),
      source: toText(row.source, 'manual'),
      observedAt: toTimestamp(row.observed_at),
      confidence: toText(row.confidence, 'low'),
      manifestSchemaVersion: row.manifest_schema_version == null ? null : quoteInt(row.manifest_schema_version),
      manifestSha256: row.manifest_sha256 == null ? null : toText(row.manifest_sha256),
      manifest: parseJson(row.manifest_json, null),
      provenance: parseJson(row.provenance_json, []),
      components,
      dependencies,
    };
  }

  function savePackageSet(input = {}) {
    const titleId = quoteInt(input.titleId);
    const setKey = toText(input.setKey).slice(0, 160);
    const components = Array.isArray(input.components) ? input.components : [];
    if (!titleId || !setKey || !components.length) throw Object.assign(new Error('Package set vereist een titleId, setKey en componenten.'), { code: 'PACKAGE_SET_INVALID' });
    const keys = new Set();
    const normalized = components.map((component, index) => {
      const componentId = toText(component.componentId || component.id).slice(0, 160);
      const type = component.type === 'dump_folder' ? 'dump_folder' : toText(component.type).toLowerCase();
      const sha256 = toText(component.sha256).toLowerCase();
      if (!componentId || keys.has(componentId) || !PACKAGE_COMPONENT_TYPES.has(type) || !/^[0-9a-f]{64}$/.test(sha256)) throw Object.assign(new Error('Packagecomponent is ongeldig of dubbel.'), { code: 'PACKAGE_COMPONENT_INVALID' });
      keys.add(componentId);
      return {
        componentId, type, variantKey: component.variantKey ? toText(component.variantKey).slice(0, 120) : null,
        variantOf: component.variantOf ? toText(component.variantOf).slice(0, 160) : null,
        artifactId: component.artifactId ? toText(component.artifactId).slice(0, 200) : null,
        originalRelativePath: toText(component.originalRelativePath), normalizedRelativePath: toText(component.normalizedRelativePath || component.originalRelativePath),
        size: Math.max(0, toInteger(component.size)), sha256, version: component.version == null ? null : toText(component.version),
        contentId: component.contentId == null ? null : toText(component.contentId), region: component.region == null ? null : toText(component.region),
        required: component.required ? 1 : 0, order: component.order == null ? index + 1 : Math.max(1, toInteger(component.order, index + 1)),
        adapterHint: component.adapterHint ? toText(component.adapterHint).slice(0, 120) : null,
        provenanceJson: JSON.stringify(Array.isArray(component.provenance) ? component.provenance : []), metadataJson: JSON.stringify(component.metadata || {}),
      };
    });
    const dependencies = Array.isArray(input.dependencies) ? input.dependencies : [];
    for (const edge of dependencies) {
      if (!keys.has(String(edge.componentId)) || !keys.has(String(edge.dependsOnComponentId)) || edge.componentId === edge.dependsOnComponentId || !PACKAGE_DEPENDENCY_KINDS.has(edge.kind || 'requires')) throw Object.assign(new Error('Package-afhankelijkheid verwijst naar een ongeldig component.'), { code: 'PACKAGE_DEPENDENCY_INVALID' });
    }
    const manifestJson = input.manifest == null ? null : JSON.stringify(input.manifest);
    const manifestSha256 = manifestJson == null ? null : crypto.createHash('sha256').update(manifestJson).digest('hex');
    const persistPackageSet = () => {
      const existing = db.runQuery(`SELECT id FROM package_sets WHERE title_id = ${titleId} AND set_key = '${setKey.replace(/'/g, "''")}'`)[0];
      if (existing) {
        db.runMutatingSqlWithParams(`UPDATE package_sets SET label=@label, variant_key=@variantKey, parent_set_id=@parentSetId, platform=@platform, region=@region, source=@source, observed_at=@observedAt, confidence=@confidence, manifest_schema_version=@schemaVersion, manifest_sha256=@manifestSha256, manifest_json=@manifestJson, provenance_json=@provenanceJson, updated_at=datetime('now') WHERE id=@id`, {
          id: quoteInt(existing.id), label: toText(input.label), variantKey: toText(input.variantKey, 'default'), parentSetId: input.parentSetId ? quoteInt(input.parentSetId) : null, platform: toText(input.platform, 'unknown'), region: input.region == null ? null : toText(input.region), source: toText(input.source, 'manual'), observedAt: toTimestamp(input.observedAt), confidence: ['low', 'medium', 'high', 'verified'].includes(input.confidence) ? input.confidence : 'low', schemaVersion: input.manifest?.schemaVersion ?? null, manifestSha256, manifestJson, provenanceJson: JSON.stringify(input.provenance || []),
        });
        db.runMutatingSqlWithParams('DELETE FROM package_components WHERE package_set_id=@id', { id: quoteInt(existing.id) });
      } else {
        db.runMutatingSqlWithParams(`INSERT INTO package_sets (title_id,set_key,label,variant_key,parent_set_id,platform,region,source,observed_at,confidence,manifest_schema_version,manifest_sha256,manifest_json,provenance_json) VALUES (@titleId,@setKey,@label,@variantKey,@parentSetId,@platform,@region,@source,@observedAt,@confidence,@schemaVersion,@manifestSha256,@manifestJson,@provenanceJson)`, {
          titleId, setKey, label: toText(input.label), variantKey: toText(input.variantKey, 'default'), parentSetId: input.parentSetId ? quoteInt(input.parentSetId) : null, platform: toText(input.platform, 'unknown'), region: input.region == null ? null : toText(input.region), source: toText(input.source, 'manual'), observedAt: toTimestamp(input.observedAt), confidence: ['low', 'medium', 'high', 'verified'].includes(input.confidence) ? input.confidence : 'low', schemaVersion: input.manifest?.schemaVersion ?? null, manifestSha256, manifestJson, provenanceJson: JSON.stringify(input.provenance || []),
        });
      }
      const setId = quoteInt(existing?.id || db.runQuery('SELECT last_insert_rowid() AS id')[0]?.id);
      const databaseIds = new Map();
      for (const component of normalized) {
        db.runMutatingSqlWithParams(`INSERT INTO package_components (package_set_id,component_key,component_type,variant_key,artifact_id,original_relative_path,normalized_relative_path,size_bytes,sha256,version,content_id,region,required,order_index,adapter_hint,provenance_json,metadata_json) VALUES (@setId,@componentId,@type,@variantKey,@artifactId,@originalRelativePath,@normalizedRelativePath,@size,@sha256,@version,@contentId,@region,@required,@order,@adapterHint,@provenanceJson,@metadataJson)`, { setId, ...component });
        databaseIds.set(component.componentId, quoteInt(db.runQuery('SELECT last_insert_rowid() AS id')[0]?.id));
      }
      for (const component of normalized.filter(item => item.variantOf)) db.runMutatingSqlWithParams('UPDATE package_components SET variant_of_component_id=@variantOf WHERE id=@id', { id: databaseIds.get(component.componentId), variantOf: databaseIds.get(component.variantOf) || null });
      for (const edge of dependencies) db.runMutatingSqlWithParams('INSERT INTO package_component_dependencies (package_set_id,component_id,depends_on_component_id,dependency_kind) VALUES (@setId,@componentId,@dependsOn,@kind)', { setId, componentId: databaseIds.get(String(edge.componentId)), dependsOn: databaseIds.get(String(edge.dependsOnComponentId)), kind: edge.kind || 'requires' });
      return hydrateSet(db.runQuery(`SELECT * FROM package_sets WHERE id = ${setId}`)[0]);
    };
    return input._withinTransaction === true ? persistPackageSet() : db.runInTransaction(persistPackageSet);
  }

  function importManifest(titleId, manifest, options = {}) {
    if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.components)) throw Object.assign(new Error('Portable manifest is ongeldig.'), { code: 'PACKAGE_MANIFEST_INVALID' });
    const order = new Map((manifest.recipe?.installOrder || []).map(step => [step.componentId, step.order]));
    return savePackageSet({
      titleId, setKey: options.setKey || crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex'), label: options.label || manifest.title?.name || '', variantKey: options.variantKey || 'default', parentSetId: options.parentSetId, platform: manifest.title?.platform, region: options.region || null, source: 'portable-manifest', observedAt: options.observedAt, confidence: 'verified', provenance: [manifest.title?.provenance].filter(Boolean), manifest,
      components: manifest.components.map(component => ({ componentId: component.id, type: component.type, artifactId: component.artifactId, originalRelativePath: component.originalRelativePath, normalizedRelativePath: component.normalizedRelativePath, size: component.size, sha256: component.sha256, version: component.version?.value, contentId: component.contentId?.value, region: component.region?.value || options.region, required: component.required, order: order.get(component.id), adapterHint: component.adapterHint, provenance: component.provenance, metadata: { platform: component.platform, titleId: component.titleId, contentId: component.contentId, version: component.version } })),
      dependencies: options.dependencies || [],
    });
  }

  function listByTitle(titleId) { return db.runQuery(`SELECT * FROM package_sets WHERE title_id = ${quoteInt(titleId)} ORDER BY id`).map(hydrateSet); }
  function listCatalog() {
    return db.runQuery(`SELECT package_sets.*, titles.title_id AS external_title_id, titles.name AS title_name
      FROM package_sets JOIN titles ON titles.id = package_sets.title_id
      ORDER BY COALESCE(NULLIF(titles.sort_name, ''), titles.name, titles.title_id), package_sets.label, package_sets.id`).map(row => ({
      ...hydrateSet(row),
      title: { id: quoteInt(row.title_id), externalTitleId: toText(row.external_title_id), name: toText(row.title_name || row.external_title_id) },
    }));
  }
  function manifestRoundTrip(packageSetId) {
    const row = db.runQuery(`SELECT manifest_json FROM package_sets WHERE id = ${quoteInt(packageSetId)}`)[0];
    return row?.manifest_json ? JSON.parse(row.manifest_json) : null;
  }
  return { importManifest, listByTitle, listCatalog, manifestRoundTrip, savePackageSet };
}

function upsertVersionEvidence(db, payload = {}) {
  const sanitized = sanitizeVersionEvidencePayload(payload);
  if (!sanitized.subjectType || !sanitized.subjectId) return null;

  db.runMutatingSqlWithParams(
    `
      INSERT INTO version_evidence (
        subject_type, subject_id, semantic_version, raw_version,
        version_source, observed_at, confidence, compatible_context, evidence_json
      ) VALUES (
        @subjectType, @subjectId, @semanticVersion, @rawVersion,
        @versionSource, @observedAt, @confidence, @compatibleContext, @evidenceJson
      )
    `,
    sanitized
  );
  const inserted = db.runQuery('SELECT last_insert_rowid() AS id');
  return toInteger(firstRow(inserted)?.id, 0);
}

function makeLocalCopyRepository(db) {
  function findExistingCopy({ titleId, volumeId, copyType, relativePath }) {
    return firstRow(
      db.runQuery(`
        SELECT * FROM local_copies
        WHERE title_id = ${toInteger(titleId)}
          AND volume_id = ${toInteger(volumeId)}
          AND copy_type = '${sanitizeCopyType(copyType).replace(/'/g, "''")}'
          AND relative_path = '${toText(relativePath).replace(/'/g, "''")}'
      `)
    );
  }

  function upsertLocalCopy(input = {}) {
    const titleId = toInteger(input.titleId);
    const volumeId = toInteger(input.volumeId);
    const relativePath = toText(input.relativePath);
    const copyType = sanitizeCopyType(input.copyType);
    const generation = toTimestamp(input.generation);
    const baseVersion = toText(input.baseVersion);
    const versionSource = toText(input.versionSource, 'scan');
    const availabilityState = sanitizeAvailabilityState(input.availabilityState);
    const sizeBytes = input.sizeBytes === undefined || input.sizeBytes === null ? null : toInteger(input.sizeBytes);
    const contentFingerprint = input.contentFingerprint ?? null;
    const scanRunId = input.scanRunId ? toInteger(input.scanRunId) : null;
    const payload = {
      subjectType: 'local_copy',
      subjectId: titleId,
      semanticVersion: baseVersion,
      rawVersion: baseVersion,
      versionSource,
      observedAt: generation,
      confidence: sanitizeConfidence(input.evidenceConfidence),
      compatibleContext: toText(input.compatibleContext),
      evidenceJson: input.evidenceJson ? JSON.stringify(input.evidenceJson) : null,
    };

    if (!titleId || !volumeId || relativePath === '') {
      return { ok: false, reason: 'invalid-payload', copy: null };
    }

    const existing = findExistingCopy({ titleId, volumeId, copyType, relativePath });
    if (existing && (Number(existing.last_seen_at || 0) >= generation || Number(existing.last_verified_at || 0) > generation)) {
      return { ok: false, reason: 'outdated-evidence', copy: sanitizePublicLocalCopy(existing) };
    }

    const evidenceId = input.preserveVersion ? null : upsertVersionEvidence(db, payload);
    const versionSourceWithEvidence = evidenceId ? versionSource : 'scan';
    const versionSourceText = toText(versionSourceWithEvidence, 'scan');

    if (!existing) {
      db.runMutatingSqlWithParams(`
        INSERT INTO local_copies (
          title_id, volume_id, relative_path, copy_type, base_version, version_source,
          size_bytes, content_fingerprint, scan_run_id, last_seen_at, availability_state, created_at, updated_at
        ) VALUES (
          @titleId, @volumeId, @relativePath, @copyType, @baseVersion, @versionSource,
          @sizeBytes, @contentFingerprint, @scanRunId, @generation, @availabilityState,
          datetime('now'), datetime('now')
        )
      `, {
        titleId,
        volumeId,
        relativePath,
        copyType,
        baseVersion,
        versionSource: versionSourceText,
        sizeBytes,
        contentFingerprint,
        scanRunId,
        generation,
        availabilityState,
      });
      const inserted = db.runQuery(`
        SELECT * FROM local_copies
        WHERE title_id = ${titleId}
          AND volume_id = ${volumeId}
          AND copy_type = '${copyType.replace(/'/g, "''")}'
          AND relative_path = '${relativePath.replace(/'/g, "''")}'
          AND id = (SELECT MAX(id) FROM local_copies)
      `);
      return { ok: true, reason: 'inserted', copy: sanitizePublicLocalCopy(firstRow(inserted)) };
    }

    const sizeChanged = sizeBytes != null && existing.size_bytes != null && sizeBytes !== existing.size_bytes;
    const versionChanged = !input.preserveVersion && baseVersion && existing.base_version && baseVersion !== existing.base_version;
    const fingerprintChanged = contentFingerprint && (existing.content_fingerprint
      ? existing.content_fingerprint !== contentFingerprint
      : Number(input.contentChangedAt || 0) > Number(existing.last_verified_at || 0));
    const invalidate = Boolean(existing.last_verified_at && (sizeChanged || versionChanged || fingerprintChanged || input.observationMissing));
    db.runMutatingSqlWithParams(`
      UPDATE local_copies
         SET base_version = @baseVersion,
             version_source = @versionSource,
             size_bytes = COALESCE(@sizeBytes, size_bytes),
             content_fingerprint = COALESCE(@contentFingerprint, content_fingerprint),
             hash_state = CASE WHEN @invalidate THEN 'stale' ELSE hash_state END,
             integrity_state = CASE WHEN @invalidate THEN 'needs_attention' ELSE integrity_state END,
             scan_run_id = @scanRunId,
             last_seen_at = @generation,
             availability_state = @availabilityState,
             updated_at = datetime('now')
       WHERE id = @id
    `, {
      id: toInteger(existing.id),
      baseVersion: input.preserveVersion ? existing.base_version : baseVersion,
      versionSource: input.preserveVersion ? existing.version_source : versionSourceText,
      sizeBytes,
      contentFingerprint,
      invalidate: Number(invalidate),
      scanRunId,
      generation,
      availabilityState,
    });
    const updated = findExistingCopy({ titleId, volumeId, copyType, relativePath });
    return { ok: true, reason: 'updated', copy: sanitizePublicLocalCopy(updated) };
  }

  function listCopiesByTitle(titleId) {
    return db.runQuery(`
      SELECT * FROM local_copies
      WHERE title_id = ${toInteger(titleId)}
      ORDER BY id DESC
    `).map(sanitizePublicLocalCopy);
  }

  return {
    upsertLocalCopy,
    listCopiesByTitle,
  };
}

function makeConsoleInstallRepository(db) {
  function findExistingInstall({ titleId, consoleProfileId, volumeId, remoteLocationKey }) {
    return firstRow(
      db.runQuery(`
        SELECT * FROM console_installs
        WHERE title_id = ${toInteger(titleId)}
          AND console_profile_id = '${toText(consoleProfileId).replace(/'/g, "''")}'
          AND volume_id = ${toInteger(volumeId)}
          AND remote_location_key = '${toText(remoteLocationKey).replace(/'/g, "''")}'
      `)
    );
  }

  function upsertConsoleInstall(input = {}) {
    const titleId = toInteger(input.titleId);
    const volumeId = toInteger(input.volumeId);
    const consoleProfileId = toText(input.consoleProfileId, 'legacy-console');
    const remoteLocationKey = toText(input.remoteLocationKey);
    const generation = toTimestamp(input.generation);
    const installedVersion = toText(input.installedVersion, '');
    const installState = sanitizeInstallState(input.installState);
    const scanRunId = input.scanRunId ? toInteger(input.scanRunId) : null;

    if (!titleId || !volumeId || !remoteLocationKey) {
      return { ok: false, reason: 'invalid-payload', install: null };
    }

    const existing = findExistingInstall({
      titleId,
      consoleProfileId,
      volumeId,
      remoteLocationKey,
    });

    if (existing && Number(existing.last_seen_at || 0) >= generation) {
      return { ok: false, reason: 'outdated-evidence', install: sanitizePublicConsoleInstall(existing) };
    }

    const evidenceId = upsertVersionEvidence(db, {
      subjectType: 'console_install',
      subjectId: titleId,
      semanticVersion: installedVersion,
      rawVersion: installedVersion,
      versionSource: toText(input.versionSource, 'scan'),
      observedAt: generation,
      confidence: sanitizeConfidence(input.evidenceConfidence),
      compatibleContext: toText(input.compatibleContext),
      evidenceJson: input.evidenceJson ? JSON.stringify(input.evidenceJson) : null,
    });

    if (!existing) {
      db.runMutatingSqlWithParams(`
        INSERT INTO console_installs (
          title_id, console_profile_id, volume_id, remote_location_key, installed_version, install_state,
          first_seen_at, last_seen_at, version_evidence_id, last_confirmed_scan_run_id, created_at, updated_at
        ) VALUES (
          @titleId, @consoleProfileId, @volumeId, @remoteLocationKey, @installedVersion, @installState,
          @generation, @generation, @versionEvidenceId, @scanRunId, datetime('now'), datetime('now')
        )
      `, {
        titleId,
        consoleProfileId,
        volumeId,
        remoteLocationKey,
        installedVersion,
        installState,
        generation,
        versionEvidenceId: evidenceId,
        scanRunId,
      });
      const inserted = db.runQuery(`
        SELECT * FROM console_installs
        WHERE title_id = ${titleId}
          AND console_profile_id = '${consoleProfileId.replace(/'/g, "''")}'
          AND volume_id = ${volumeId}
          AND remote_location_key = '${remoteLocationKey.replace(/'/g, "''")}'
          AND id = (SELECT MAX(id) FROM console_installs)
      `);
      return { ok: true, reason: 'inserted', install: sanitizePublicConsoleInstall(firstRow(inserted)) };
    }

    db.runMutatingSqlWithParams(`
      UPDATE console_installs
         SET installed_version = @installedVersion,
             install_state = @installState,
             last_seen_at = @generation,
             version_evidence_id = @versionEvidenceId,
             last_confirmed_scan_run_id = @scanRunId,
             updated_at = datetime('now')
       WHERE id = @id
    `, {
      installedVersion,
      installState,
      generation,
      versionEvidenceId: evidenceId,
      scanRunId,
      id: toInteger(existing.id),
    });

    const updated = findExistingInstall({
      titleId,
      consoleProfileId,
      volumeId,
      remoteLocationKey,
    });
    return { ok: true, reason: 'updated', install: sanitizePublicConsoleInstall(updated) };
  }

  return {
    upsertConsoleInstall,
  };
}

function createV3Repositories(db) {
  return {
    localCopies: makeLocalCopyRepository(db),
    consoleInstalls: makeConsoleInstallRepository(db),
    versionEvidence: { upsert: (payload) => upsertVersionEvidence(db, payload) },
    packageSets: makePackageSetRepository(db),
    sanitizePublicLocalCopy,
    sanitizePublicConsoleInstall,
  };
}

module.exports = {
  createV3Repositories,
  makeLocalCopyRepository,
  makeConsoleInstallRepository,
  makePackageSetRepository,
  sanitizePublicPackageComponent,
  sanitizePublicLocalCopy,
  sanitizePublicConsoleInstall,
  upsertVersionEvidence,
};
