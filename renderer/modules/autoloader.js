let _alSequence = []; // { type: 'payload'|'delay', filename?: string, ms?: number }
let _alHeader   = ''; // comment block preserved from original file
let _alLoaded; // the list a save is based on; the PS5 refuses the save if it changed meanwhile
let _alBaseline; // the loaded list as Chimera would write it: Save stays off until the list really differs
const bootInspect=$('ps5-boot-inspect');
if(bootInspect&&window.pork.ps5ProfileBootInspect)bootInspect.addEventListener('click',async()=>{
 const output=$('ps5-boot-inspection');bootInspect.disabled=true;output.hidden=false;output.textContent=window.t('ps5Install.checking');
 try{output.textContent=JSON.stringify(await window.pork.ps5ProfileBootInspect({configurationOnly:true}),null,2);}catch(error){output.textContent=plainTransportError(error.message);}finally{bootInspect.disabled=false;}
});

const _AL_DEFAULT_HEADER =
`#
# ps5_autoloader - autoload.txt
# Edited with Chimera
# -----------------------------------------------------------------------------------------
# Usage:
# - Put one filename per line (e.g., payload.elf or script.js).
# - Supported payload types: .elf, .bin, .js
# - Lines starting with '!' are sleep commands (example: !1000 sleeps for 1000 ms).
# -----------------------------------------------------------------------------------------
`;

function _alParse(content) {
  if (!content) return { header: _AL_DEFAULT_HEADER, entries: [] };
  const lines = content.split(/\r?\n/);
  const headerLines = [];
  const entries = [];
  let headerDone = false;
  for (const line of lines) {
    const t = line.trim();
    if (!headerDone) {
      if (t.startsWith('#') || t === '') { headerLines.push(line); continue; }
      headerDone = true;
    }
    if (t === '' || t.startsWith('#')) continue;
    if (t.startsWith('!')) {
      const ms = parseInt(t.slice(1), 10);
      if (!isNaN(ms)) entries.push({ type: 'delay', ms });
    } else {
      entries.push({ type: 'payload', filename: t });
    }
  }
  const header = headerLines.join('\n').trimEnd() + '\n\n';
  return { header: header || _AL_DEFAULT_HEADER, entries };
}

function _alSerialize(header, entries) {
  const lines = [header.trimEnd(), ''];
  for (const e of entries)
    lines.push(e.type === 'delay' ? `!${e.ms}` : e.filename);
  return lines.join('\n') + '\n';
}

let _alDragIdx = -1;

function _alSecsFmt(ms) {
  const s = ms / 1000;
  return s === Math.floor(s) ? s.toFixed(1) + 's' : s.toFixed(2) + 's';
}

function _alBuildRow(entry, i) {
  const del = `<button class="al-del" type="button" data-al="remove" data-idx="${i}" title="${t('al.remove')}" aria-label="${t('al.remove')}">&#10005;</button>`;
  if (entry.type === 'delay') {
    const capped = Math.min(entry.ms, 10000);
    const presets = [250, 500, 1000, 2000, 3000, 5000].map(p => {
      const lbl = p < 1000 ? `${p}ms` : `${p / 1000}s`;
      const active = entry.ms === p ? ' al-preset-active' : '';
      return `<button class="al-preset${active}" data-al="preset" data-idx="${i}" data-ms="${p}">${lbl}</button>`;
    }).join('');
    return `<div class="al-row al-delay" draggable="true" data-idx="${i}">
      <span class="al-grip" title="${t('al.drag')}">&#8942;&#8942;</span>
      <span class="al-delay-clock">&#9201;</span>
      <div class="al-delay-body">
        <div class="al-delay-top">
          <span class="al-delay-lbl">${t('al.wait')}</span>
          <input class="al-delay-num" type="number" min="0" max="60000" step="50"
                 value="${entry.ms}" data-al="delay-num" data-idx="${i}">
          <span class="al-delay-ms">ms</span>
          <span class="al-delay-secs" data-idx="${i}">(${_alSecsFmt(entry.ms)})</span>
          <div class="al-presets">${presets}</div>
        </div>
        <input class="al-slider" type="range" min="0" max="10000" step="50"
               value="${capped}" data-al="delay-slider" data-idx="${i}">
      </div>
      ${del}
    </div>`;
  }
  const ext = (entry.filename.split('.').pop() || '').toLowerCase();
  const extClass = { elf: 'al-ext-elf', bin: 'al-ext-bin', js: 'al-ext-js' }[ext] || '';
  return `<div class="al-row al-payload" draggable="true" data-idx="${i}">
    <span class="al-grip" title="${t('al.drag')}">&#8942;&#8942;</span>
    <span class="al-ext ${extClass}">${escHtml(ext || '?')}</span>
    <span class="al-name" title="${escHtml(entry.filename)}">${escHtml(entry.filename)}</span>
    <button class="al-ins-delay" data-al="ins-delay" data-idx="${i}" title="${t('al.insertDelay')}">&#43;&#9201;</button>
    ${del}
  </div>`;
}

// A Save without a change would only rewrite the PS5's working start list.
function _alSyncSave() {
  const save = $('btn-autoloader-save');
  if (save) save.disabled = _alBaseline === undefined || _alSerialize(_alHeader, _alSequence) === _alBaseline;
}

function _alRenderSequence() {
  _alDrawSequence();
  _alSyncSave();
}

function _alDrawSequence() {
  const seq = $('autoloader-sequence');
  if (!seq) return;
  if (!_alSequence.length) {
    seq.innerHTML = `<div class="al-empty">
      <div class="al-empty-icon">&#128196;</div>
      <div>${t('al.empty')}</div>
      <div class="al-empty-hint">${t('al.emptyHint')}</div>
    </div>`;
    return;
  }
  seq.innerHTML = _alSequence.map(_alBuildRow).join('');
  seq.querySelectorAll('.al-row[draggable]').forEach(row => {
    row.addEventListener('dragstart', e => {
      _alDragIdx = parseInt(row.dataset.idx, 10);
      row.classList.add('al-dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragend', () => {
      row.classList.remove('al-dragging');
      seq.querySelectorAll('.al-drag-over').forEach(r => r.classList.remove('al-drag-over'));
    });
    row.addEventListener('dragover', e => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      seq.querySelectorAll('.al-drag-over').forEach(r => r.classList.remove('al-drag-over'));
      if (parseInt(row.dataset.idx, 10) !== _alDragIdx) row.classList.add('al-drag-over');
    });
    row.addEventListener('drop', e => {
      e.preventDefault();
      let toIdx = parseInt(row.dataset.idx, 10);
      if (_alDragIdx === -1 || _alDragIdx === toIdx) return;
      const [item] = _alSequence.splice(_alDragIdx, 1);
      if (_alDragIdx < toIdx) toIdx--;
      _alSequence.splice(toIdx, 0, item);
      _alDragIdx = -1;
      _alRenderSequence();
    });
  });
}

function _alRenderFiles(files) {
  const list = $('autoloader-file-list');
  if (!list) return;
  const payloads = files.filter(f => !f.isDir && /\.(elf|bin|js)$/i.test(f.name));
  if (!payloads.length) {
    list.innerHTML = `<p class="hint autoloader-empty-hint">${t('al.noFiles')}</p>`;
    return;
  }
  list.innerHTML = payloads.map(f => {
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    const extClass = { elf: 'al-ext-elf', bin: 'al-ext-bin', js: 'al-ext-js' }[ext] || '';
    return `<div class="al-file-card" data-al-add="${escHtml(f.name)}" title="${t('al.clickAdd')}">
      <span class="al-ext ${extClass}">${escHtml(ext)}</span>
      <span class="al-file-name">${escHtml(f.name)}</span>
      <button class="btn-al-save-local" type="button" data-filename="${escHtml(f.name)}" title="${t('al.saveLocal')}" aria-label="${escHtml(`${t('al.saveLocal')}: ${f.name}`)}">&#8675;</button>
      <span class="al-file-add">&#43;</span>
    </div>`;
  }).join('');
}

async function loadAutoloader() {
  const btn    = $('btn-autoloader-refresh');
  const status = $('autoloader-status');
  btn.disabled = true;
  const say = (key, fallback) => (window.t ? window.t(key, fallback) : fallback);
  status.textContent = say('startup.autoloader.loading', 'Loading…');
  // One file connection to the PS5: a running transfer goes first, so a read can wait minutes.
  const slow = setTimeout(() => { status.textContent = say('startup.autoloader.busy', 'The PS5 is busy with another transfer. The list appears as soon as it is free.'); }, 10000);
  try {
    const files   = await window.pork.autoloaderList();
    $('btn-autoloader-save').disabled = true;
    const content = await window.pork.autoloaderRead();
    _alLoaded = content;
    const { header, entries } = _alParse(content);
    _alHeader   = header;
    _alSequence = entries;
    _alBaseline = _alSerialize(header, entries);
    // Persist buttons make one payload the only boot entry: not offered beside a working list of several.
    const panel = $('pldmgr-persistence-panel');
    if (panel) panel.hidden = !window.pork.payloadManagerAutoloadRepairPlan || entries.filter(entry => entry.type === 'payload').length > 1;
    _alRenderFiles(files);
    _alRenderSequence();
    status.textContent = content
      ? say(entries.length === 1 ? 'startup.autoloader.loadedOne' : 'startup.autoloader.loaded', '{count} entries').replace('{count}', entries.length)
      : say('startup.autoloader.none', 'This PS5 has no start list yet.');
  } catch (e) {
    status.textContent = plainTransportError(e.message);
  } finally {
    clearTimeout(slow);
    btn.disabled = false;
  }
}

async function saveAutoloader() {
  const btn    = $('btn-autoloader-save');
  const status = $('autoloader-status');
  btn.disabled = true;
  status.textContent = t('al.saving');
  try {
    const content = _alSerialize(_alHeader, _alSequence);
    await window.pork.autoloaderSave(content, _alLoaded);
    _alLoaded = content;
    _alBaseline = content;
    status.textContent = t('al.saved');
  } catch (e) {
    status.textContent = t('common.errorPrefix') + plainTransportError(e.message);
    btn.disabled = false;
  }
}

$('btn-autoloader-refresh').addEventListener('click', loadAutoloader);
// 2026-11-11 owner: the Startup page showed "Choose Refresh to see them" every time. It now reads the
// PS5's start list by itself the first time the list comes into view (read-only); Refresh still works.
if (typeof IntersectionObserver === 'function') {
  let autoloaderSeen = false;
  const observer = new IntersectionObserver(entries => {
    if (autoloaderSeen || !entries.some(entry => entry.isIntersecting)) return;
    autoloaderSeen = true; observer.disconnect();
    if (_alLoaded === undefined) void loadAutoloader();
  });
  observer.observe($('autoloader-sequence'));
}
$('btn-autoloader-save').addEventListener('click', saveAutoloader);

const _persistButton = $('btn-pldmgr-persist-repair');
if (_persistButton && window.pork.payloadManagerAutoloadRepairPlan) {
  _persistButton.addEventListener('click', async () => {
    const status = $('pldmgr-persistence-status');
    _persistButton.disabled = true;
    status.textContent = window.t('payload.persistence.preflight');
    try {
      const plan = await window.pork.payloadManagerAutoloadRepairPlan();
      if (plan.blocked) {
        throw new Error(window.tf('payload.persistence.blocked', 'Other boot entries found: {entries}. Chimera will not remove them.', { entries: plan.unsupportedEntries.join(', ') }));
      }
      const confirmation = await showExactConfirmation(
        window.t('payload.persistence.confirm'), plan.confirmation
      );
      if (!confirmation) return void (status.textContent = window.t('payload.persistence.cancelled'));
      status.textContent = window.t('payload.persistence.applying');
      const result = await window.pork.payloadManagerAutoloadRepairApply({ planDigest: plan.planDigest, confirmation });
      status.textContent = window.tf('payload.persistence.success', 'Persistent v0.5.1 verified. Snapshot: {snapshot}. Reboot check required.', { snapshot: result.snapshotId });
      await loadAutoloader();
    } catch (error) {
      status.textContent = window.tf('payload.persistence.error', 'Persistence repair failed: {message}', { message: plainTransportError(error.message) });
    } finally {
      _persistButton.disabled = false;
    }
  });
}

const _rollbackButton = $('btn-pldmgr-persist-rollback');
if (_rollbackButton && window.pork.payloadManagerAutoloadRollbackPlan) {
  _rollbackButton.addEventListener('click', async () => {
    const status = $('pldmgr-persistence-status');
    _rollbackButton.disabled = true;
    status.textContent = window.t('payload.persistence.rollbackPreflight');
    try {
      const plan = await window.pork.payloadManagerAutoloadRollbackPlan();
      if (plan.alreadyRestored) return void (status.textContent = window.t('payload.persistence.cancelled'));
      const confirmation = await showExactConfirmation(window.t('payload.persistence.rollbackConfirm'), plan.confirmation);
      if (!confirmation) return void (status.textContent = window.t('payload.persistence.cancelled'));
      status.textContent = window.t('payload.persistence.rollbackApplying');
      const result = await window.pork.payloadManagerAutoloadRollbackApply({ planDigest: plan.planDigest, confirmation });
      status.textContent = window.tf('payload.persistence.rollbackSuccess', 'Original boot state restored. Safety snapshot: {snapshot}. Reboot required.', { snapshot: result.safetySnapshotId });
      await loadAutoloader();
    } catch (error) {
      status.textContent = window.tf('payload.persistence.error', 'Persistence repair failed: {message}', { message: plainTransportError(error.message) });
    } finally { _rollbackButton.disabled = false; }
  });
}

function _etaHenPersistenceAction({ buttonId, plan, apply, preflight, confirm, success, snapshot = 'snapshotId' }) {
  const button = $(buttonId);
  if (!button || !window.pork[plan]) return;
  button.addEventListener('click', async () => {
    const status = $('etahen-persistence-status');
    button.disabled = true;
    status.textContent = window.t(preflight);
    try {
      const packet = await window.pork[plan]();
      const entries = [...(packet.unexpectedFiles || []), ...(packet.unsupportedEntries || [])];
      if (packet.blocked) throw new Error(window.tf('payload.etahenPersistence.blocked', 'Other boot content found: {entries}.', { entries: entries.join(', ') }));
      if (packet.alreadyRestored) return void (status.textContent = window.t('payload.persistence.cancelled'));
      const confirmation = await showExactConfirmation(window.t(confirm), packet.confirmation);
      if (!confirmation) return void (status.textContent = window.t('payload.persistence.cancelled'));
      const result = await window.pork[apply]({ planDigest: packet.planDigest, confirmation });
      status.textContent = window.tf(success, 'etaHEN 2.6B boot state updated. Snapshot: {snapshot}. Reboot required.', { snapshot: result[snapshot] });
      await loadAutoloader();
    } catch (error) { status.textContent = window.tf('payload.etahenPersistence.error', 'etaHEN persistence failed: {message}', { message: plainTransportError(error.message) }); }
    finally { button.disabled = false; }
  });
}
_etaHenPersistenceAction({ buttonId: 'btn-etahen-persist', plan: 'etaHenAutoloadPersistencePlan', apply: 'etaHenAutoloadPersistenceApply', preflight: 'payload.etahenPersistence.preflight', confirm: 'payload.etahenPersistence.confirm', success: 'payload.etahenPersistence.success' });
_etaHenPersistenceAction({ buttonId: 'btn-etahen-persist-rollback', plan: 'etaHenAutoloadPersistenceRollbackPlan', apply: 'etaHenAutoloadPersistenceRollback', preflight: 'payload.etahenPersistence.rollbackPreflight', confirm: 'payload.etahenPersistence.rollbackConfirm', success: 'payload.etahenPersistence.rollbackSuccess', snapshot: 'safetySnapshotId' });

function _fixedPayloadStart({ buttonId, api, exact, confirmKey, startingKey, startedKey }) {
  const button = $(buttonId);
  if (!button || !window.pork[api]) return;
  button.addEventListener('click', async () => {
    const status = $('etahen-persistence-status');
    const confirmation = await showExactConfirmation(window.t(confirmKey), exact);
    if (!confirmation) return void (status.textContent = window.t('payload.persistence.cancelled'));
    button.disabled = true;
    status.textContent = window.t(startingKey);
    try {
      const result = await window.pork[api]({ confirmation });
      status.textContent = window.tf(startedKey, '', { bytes: result.bytes });
    } catch (error) { status.textContent = window.tf('payload.etahenPersistence.error', '', { message: plainTransportError(error.message) }); }
    finally { button.disabled = false; }
  });
}
_fixedPayloadStart({ buttonId: 'btn-etahen-direct-start', api: 'etaHenDirectStart', exact: 'START DIRECT ETAHEN 2.6B', confirmKey: 'payload.etahenPersistence.startConfirm', startingKey: 'payload.etahenPersistence.starting', startedKey: 'payload.etahenPersistence.started' });
_fixedPayloadStart({ buttonId: 'btn-pldmgr-verified-start', api: 'payloadManagerVerifiedStart', exact: 'START VERIFIED PS5 PAYLOAD MANAGER 0.5.1', confirmKey: 'payload.persistence.startConfirm', startingKey: 'payload.persistence.starting', startedKey: 'payload.persistence.started' });

$('btn-autoloader-add-delay').addEventListener('click', () => {
  _alSequence.push({ type: 'delay', ms: 1000 });
  _alRenderSequence();
});

$('autoloader-sequence').addEventListener('click', e => {
  const btn = e.target.closest('[data-al]');
  if (!btn) return;
  const action = btn.dataset.al;
  const idx    = parseInt(btn.dataset.idx, 10);
  if (action === 'remove') {
    _alSequence.splice(idx, 1);
    _alRenderSequence();
  } else if (action === 'preset') {
    const ms = parseInt(btn.dataset.ms, 10);
    _alSequence[idx].ms = ms;
    _alRenderSequence();
  } else if (action === 'ins-delay') {
    _alSequence.splice(idx + 1, 0, { type: 'delay', ms: 1000 });
    _alRenderSequence();
  }
});

$('autoloader-sequence').addEventListener('input', e => {
  const el  = e.target;
  const al  = el.dataset.al;
  if (!al) return;
  const idx = parseInt(el.dataset.idx, 10);
  if (al === 'delay-num' || al === 'delay-slider') {
    const ms = Math.max(0, parseInt(el.value, 10) || 0);
    _alSequence[idx].ms = ms;
    const row    = el.closest('.al-row');
    const num    = row.querySelector('[data-al="delay-num"]');
    const slider = row.querySelector('[data-al="delay-slider"]');
    const secs   = row.querySelector('.al-delay-secs');
    if (num)    num.value    = ms;
    if (slider) slider.value = Math.min(ms, 10000);
    if (secs)   secs.textContent = `(${_alSecsFmt(ms)})`;
    row.querySelectorAll('.al-preset').forEach(p =>
      p.classList.toggle('al-preset-active', parseInt(p.dataset.ms, 10) === ms)
    );
    _alSyncSave();
  }
});

async function renderAutoloaderSnapshots() {
  const list = $('snapshot-list');
  if (!list) return;
  list.innerHTML = `<p class="hint autoloader-empty-hint">${t('common.loading')}</p>`;
  try {
    const snaps = await window.pork.snapshotList();
    if (!snaps.length) {
      list.innerHTML = `<p class="hint autoloader-empty-hint">${t('al.noSnapshots')}</p>`;
      return;
    }
    list.innerHTML = snaps.map(s => {
      const d       = new Date(s.createdAt);
      const dateStr = chimeraDateTime(d);
      const fc      = (s.files || []).length;
      const alStr   = s.hasAutoload ? ' + autoload.txt' : '';
      return `<div class="snapshot-card">
        <div class="snapshot-card-info">
          <span class="snapshot-card-label">${escHtml(s.label || t('al.snapshot'))}</span>
          <span class="snapshot-card-meta">${dateStr} \u2014 ${tf('al.payloads', '', { count: fc })}${alStr}</span>
        </div>
        <div class="snapshot-card-actions">
          <button class="btn btn-teal btn-sm btn-snap-restore" data-snap-id="${escHtml(s.id)}">${t('al.restore')}</button>
          <button class="btn btn-sm btn-snap-export" data-snap-id="${escHtml(s.id)}" title="${t('al.exportTitle')}">${t('al.export')}</button>
          <button class="btn btn-sm btn-snap-delete" type="button" data-snap-id="${escHtml(s.id)}" title="${t('al.deleteTitle')}" aria-label="${t('al.deleteTitle')}">&#10005;</button>
        </div>
      </div>`;
    }).join('');

    list.querySelectorAll('.btn-snap-restore').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id  = btn.dataset.snapId;
        const confirmation = await showExactConfirmation(
          t('al.restoreConfirm'),
          'RESTORE AUTOLOADER'
        );
        if (!confirmation) return;
        const orig = btn.textContent;
        btn.disabled = true;
        btn.textContent = t('al.uploading');
        try {
          const res = await window.pork.snapshotRestore(id, confirmation);
          btn.textContent = t('al.restored');
          const errNote = res.errors?.length ? tf('al.failedFiles', '', { count: res.errors.length }) : '';
          showToast(tf('al.restoredToast', '', { count: res.fileCount }) + errNote, res.errors?.length ? 'info' : 'ok');
          setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 3000);
        } catch (er) {
          btn.textContent = orig;
          btn.disabled = false;
          showToast(t('al.restoreFailed') + plainTransportError(er.message), 'error');
        }
      });
    });

    list.querySelectorAll('.btn-snap-export').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id   = btn.dataset.snapId;
        const orig = btn.textContent;
        btn.disabled = true;
        btn.textContent = '⋯';
        try {
          const res = await window.pork.snapshotExport(id);
          if (res?.canceled) { btn.textContent = orig; btn.disabled = false; return; }
          btn.textContent = t('al.exported');
          showToast(t('al.exportedToast'), 'ok');
          setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 2500);
        } catch (er) {
          btn.textContent = orig;
          btn.disabled = false;
          showToast(t('al.exportFailed') + plainTransportError(er.message), 'error');
        }
      });
    });

    list.querySelectorAll('.btn-snap-delete').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.snapId;
        const confirmation = await showExactConfirmation(t('al.deleteConfirm'), 'VERWIJDER');
        if (!confirmation) return;
        try {
          await window.pork.snapshotDelete(id, confirmation);
          await renderAutoloaderSnapshots();
        } catch (er) {
          showToast(t('al.deleteFailed') + plainTransportError(er.message), 'error');
        }
      });
    });

  } catch (e) {
    list.innerHTML = `<p class="hint autoloader-empty-hint" style="color:var(--red)">${t('common.errorPrefix')}${escHtml(plainTransportError(e.message))}</p>`;
  }
}

$('btn-snapshot-import').addEventListener('click', async () => {
  const btn    = $('btn-snapshot-import');
  const status = $('snapshot-take-status');
  const orig   = btn.textContent;
  btn.disabled = true;
  btn.textContent = t('al.importing');
  status.textContent = '';
  try {
    let res = await window.pork.snapshotImport();
    if (res?.canceled) { btn.textContent = orig; btn.disabled = false; return; }
    if (res?.needsLabel) {
      const label = await showPrompt(t('al.labelPrompt'), 'Imported ZIP');
      if (label === null) { btn.textContent = orig; btn.disabled = false; return; } // user cancelled
      res = await window.pork.snapshotImport({ label: label.trim() || window.t('startup.snapshots.importedName', 'Imported ZIP'), filePath: res.filePath });
      if (res?.canceled) { btn.textContent = orig; btn.disabled = false; return; }
    }
    status.textContent = tf('al.imported', '', { label: res.meta.label });
    await renderAutoloaderSnapshots();
  } catch (e) {
    status.textContent = t('al.importFailed') + plainTransportError(e.message);
  } finally {
    btn.textContent = orig;
    btn.disabled = false;
  }
});

$('btn-snapshot-take').addEventListener('click', async () => {
  const btn    = $('btn-snapshot-take');
  const status = $('snapshot-take-status');
  const label  = $('snapshot-label').value.trim() || window.t('startup.snapshots.default', 'Backup');
  btn.disabled = true;
  status.textContent = t('al.downloading');
  try {
    const { meta } = await window.pork.snapshotTake(label);
    const fc    = meta.files.length;
    const alStr = meta.hasAutoload ? ' + autoload.txt' : '';
    status.textContent = tf('al.snapSaved', '', { count: fc }) + alStr;
    $('snapshot-label').value = '';
    await renderAutoloaderSnapshots();
  } catch (e) {
    status.textContent = t('common.errorPrefix') + plainTransportError(e.message);
  } finally {
    btn.disabled = false;
  }
});

