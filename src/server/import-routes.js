'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { L } = require('../core/localized-message');

function createImportRoutes({
  importUploads, importJobs, archiveWorker, importClassifier, portableManifests, mediaImports,
  managedImportRoots, registry, logger, json, readJson, originAllowed, csrfAllowed, requestIp,
}) {
  return async function handleImportRoute(req, res, pathname, session) {
    if (req.method === 'POST' && pathname === '/api/import/uploads') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const body = await readJson(req, 512 * 1024);
        const result = importUploads.create({ owner: session.username, files: body.files });
        logger.audit?.('import-upload-created', { username: session.username, sessionId: result.id, fileCount: result.fileCount, bytesExpected: result.bytesExpected });
        return json(res, 201, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'UPLOAD_FAILED' }); }
    }
    if (req.method === 'GET' && pathname === '/api/import/uploads') {
      return json(res, 200, { ok: true, result: importUploads.list(session.username) }, { 'Cache-Control': 'no-store' });
    }
    const importUploadRoute = pathname.match(/^\/api\/import\/uploads\/([0-9a-f-]{36})(?:\/files\/([0-9a-f-]{36}))?$/i);
    if (importUploadRoute && req.method === 'GET' && !importUploadRoute[2]) {
      try { return json(res, 200, { ok: true, result: importUploads.get(importUploadRoute[1], session.username) }, { 'Cache-Control': 'no-store' }); }
      catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'UPLOAD_FAILED' }); }
    }
    if (importUploadRoute && req.method === 'PUT' && importUploadRoute[2]) {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const result = await importUploads.writeChunk({
          id: importUploadRoute[1],
          fileId: importUploadRoute[2],
          owner: session.username,
          offset: req.headers['upload-offset'],
          length: req.headers['content-length'],
          chunkSha256: req.headers['x-chunk-sha256'],
          stream: req,
        });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store', 'Upload-Offset': String(result.files.find(file => file.id === importUploadRoute[2]).offset) });
      } catch (error) {
        const headers = { 'Cache-Control': 'no-store' };
        if (Number.isSafeInteger(error.expectedOffset)) headers['Upload-Offset'] = String(error.expectedOffset);
        return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'UPLOAD_FAILED' }, headers);
      }
    }
    if (importUploadRoute && req.method === 'DELETE' && !importUploadRoute[2]) {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const result = importUploads.cancel(importUploadRoute[1], session.username);
        logger.audit?.('import-upload-cancelled', { username: session.username, sessionId: result.id });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'UPLOAD_FAILED' }); }
    }
    if (req.method === 'GET' && pathname === '/api/media/imports') {
      try {
        const titleId = new URL(req.url, 'http://localhost').searchParams.get('titleId');
        return json(res, 200, { ok: true, result: mediaImports.list(titleId || null) }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'MEDIA_IMPORT_FAILED' }); }
    }
    if (req.method === 'POST' && pathname === '/api/trophies/native-catalog/import') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: 'CSRF validation failed.' });
      try {
        const body = await readJson(req, 4096);
        const staged = importUploads.openUploaded(body.uploadSessionId, session.username);
        if (staged.files.length !== 1) throw new Error('Select one TROPHY.UCP file.');
        const result = registry.nativeTrophyCatalog.importFile(staged.files[0].path, { language: body.language || 'en-US', expectedSize: staged.files[0].size, expectedSha256: staged.files[0].sha256 });
        logger.audit?.('native-trophy-catalog-imported', { username: session.username, id: result.id, sourceSha256: result.sourceSha256 });
        return json(res, 201, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'NATIVE_TROPHY_IMPORT_FAILED' }); }
    }
    if (req.method === 'POST' && pathname === '/api/media/imports/finalize') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const body = await readJson(req, 32 * 1024);
        const result = await mediaImports.finalizeFromUpload({ ...body, uploadStore: importUploads, owner: session.username });
        logger.audit?.('media-import-finalized', { username: session.username, assetId: result.id, titleId: result.titleId, kind: result.kind, bytes: result.bytes, preferred: result.preferred });
        return json(res, 201, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'MEDIA_IMPORT_FAILED' }); }
    }
    if (req.method === 'POST' && pathname === '/api/media/imports/preferred') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const body = await readJson(req, 16 * 1024);
        const result = mediaImports.setPreferred(body);
        logger.audit?.('media-cover-preferred', { username: session.username, titleId: result.titleId, assetId: result.preferredAssetId });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'MEDIA_IMPORT_FAILED' }); }
    }
    if (req.method === 'POST' && pathname === '/api/import/jobs') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const body = await readJson(req, 32 * 1024);
        const result = await importJobs.createFromUpload({
          uploadSessionId: body.uploadSessionId, idempotencyKey: body.idempotencyKey, expandArchives: body.expandArchives === true, owner: session.username,
        });
        logger.audit?.('import-job-created', { username: session.username, jobId: result.id, uploadSessionId: result.uploadSessionId, state: result.state });
        return json(res, 201, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'IMPORT_FAILED' }); }
    }
    if (req.method === 'GET' && pathname === '/api/import/jobs') return json(res, 200, { ok: true, result: importJobs.list(session.username) }, { 'Cache-Control': 'no-store' });
    if (req.method === 'GET' && pathname === '/api/import/destinations') {
      const result = managedImportRoots().map(item => {
        let availableBytes = null;
        try {
          const stats = fs.statfsSync(path.resolve(String(item.path)));
          availableBytes = Number(stats.bavail) * Number(stats.bsize);
          if (!Number.isSafeInteger(availableBytes)) availableBytes = null;
        } catch (_) { availableBytes = null; }
        return { id: String(item.id), label: String(item.label || item.name || item.id), availableBytes };
      });
      return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
    }
    const registerImportedPackage = pathname.match(/^\/api\/import\/jobs\/([0-9a-f-]{36})\/register-ps5-package$/i);
    if (registerImportedPackage && req.method === 'POST') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        await readJson(req, 1024);
        const input = await importJobs.resolveFinalizedPs5Package(registerImportedPackage[1], session.username);
        const result = await registry.invoke('ps5-native-packages:import-package', input, { session, requestIp: requestIp(req) });
        logger.audit?.('import-ps5-package-registered', { username: session.username, jobId: registerImportedPackage[1], packageSetId: result.registration?.packageSetId, sha256: input.expectedSha256 });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'IMPORT_PACKAGE_FAILED' }); }
    }
    const importJobRoute = pathname.match(/^\/api\/import\/jobs\/([0-9a-f-]{36})(?:\/(validate|finalize))?$/i);
    if (importJobRoute && req.method === 'GET' && !importJobRoute[2]) {
      try { return json(res, 200, { ok: true, result: importJobs.get(importJobRoute[1], session.username) }, { 'Cache-Control': 'no-store' }); }
      catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'IMPORT_FAILED' }); }
    }
    if (importJobRoute && req.method === 'POST' && importJobRoute[2]) {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const body = await readJson(req, 32 * 1024);
        const result = importJobRoute[2] === 'validate'
          ? importJobs.markReady(importJobRoute[1], session.username, body)
          : await importJobs.finalize(importJobRoute[1], session.username, body);
        logger.audit?.(`import-job-${importJobRoute[2]}`, { username: session.username, jobId: result.id, state: result.state, destination: result.destination });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'IMPORT_FAILED' }); }
    }
    if (importJobRoute && req.method === 'DELETE' && !importJobRoute[2]) {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const result = await importJobs.cancel(importJobRoute[1], session.username);
        logger.audit?.('import-job-cancelled', { username: session.username, jobId: result.id });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'IMPORT_FAILED' }); }
    }
    if (req.method === 'GET' && pathname === '/api/import/archive/capabilities') {
      return json(res, 200, { ok: true, result: archiveWorker.capabilities() }, { 'Cache-Control': 'no-store' });
    }
    const archiveJobRoute = pathname.match(/^\/api\/import\/jobs\/([0-9a-f-]{36})\/archives(?:\/(extract))?$/i);
    if (archiveJobRoute && req.method === 'GET' && !archiveJobRoute[2]) {
      try { return json(res, 200, { ok: true, result: await archiveWorker.inspectJob(archiveJobRoute[1], session.username) }, { 'Cache-Control': 'no-store' }); }
      catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'ARCHIVE_FAILED' }); }
    }
    if (archiveJobRoute && req.method === 'POST' && archiveJobRoute[2] === 'extract') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const body = await readJson(req, 16 * 1024);
        const result = await archiveWorker.extract({ jobId: archiveJobRoute[1], owner: session.username, relativePath: body.relativePath });
        logger.audit?.('import-archive-extracted', { username: session.username, jobId: result.jobId, archive: result.archive, entryCount: result.entryCount, originalRetained: result.originalRetained });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'ARCHIVE_FAILED' }); }
    }
    const classificationRoute = pathname.match(/^\/api\/import\/jobs\/([0-9a-f-]{36})\/classification$/i);
    if (classificationRoute && req.method === 'GET') {
      try { return json(res, 200, { ok: true, result: importClassifier.get(classificationRoute[1], session.username) }, { 'Cache-Control': 'no-store' }); }
      catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'CLASSIFIER_FAILED' }); }
    }
    if (classificationRoute && req.method === 'POST') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const result = await importClassifier.classify(classificationRoute[1], session.username);
        logger.audit?.('import-job-classified', { username: session.username, jobId: result.jobId, status: result.status, componentCount: result.components.length, issueCount: result.issues.length });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'CLASSIFIER_FAILED' }); }
    }
    const manifestRoute = pathname.match(/^\/api\/import\/jobs\/([0-9a-f-]{36})\/manifest(?:\/(preview))?$/i);
    if (manifestRoute && req.method === 'POST') {
      if (!originAllowed(req) || !csrfAllowed(req, session)) return json(res, 403, { ok: false, error: L('CSRF check failed.', 'CSRF-controle mislukt.') });
      try {
        const body = await readJson(req, 16 * 1024);
        const result = manifestRoute[2] === 'preview'
          ? portableManifests.preview(manifestRoute[1], session.username, body)
          : portableManifests.create(manifestRoute[1], session.username, body);
        if (!manifestRoute[2]) logger.audit?.('import-manifest-created', { username: session.username, jobId: manifestRoute[1], schemaVersion: result.manifest.schemaVersion, sha256: result.sha256 });
        return json(res, 200, { ok: true, result }, { 'Cache-Control': 'no-store' });
      } catch (error) { return json(res, error.statusCode || 400, { ok: false, error: error.message, code: error.code || 'MANIFEST_FAILED' }); }
    }
    return false;
  };
}

module.exports = { createImportRoutes };
