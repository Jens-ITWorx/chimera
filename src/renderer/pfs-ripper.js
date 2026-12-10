// ── PFS Ripper — PS5 PFS/image library browser
// Native port of Deckerr97's "PFS Ripper": browse a library of PS5 image files,
// show cover art (ProsperoPatches), search, view PPSA IDs + versions, export.

let _pfsInit = false;
let _pfsItems = [];
let _pfsSearch = '';
const _pfsIconCache = new Map();
let _pfsArtObserver;
let _pfsScanSequence = 0;

function _pfsEsc(s) { return (typeof escHtml === 'function') ? escHtml(s) : String(s ?? ''); }
function _pfsToast(m, k) { if (typeof showToast === 'function') showToast(m, k); }
function _pfsFmt(n) {
  if (!n) return '';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

function _pfsBuildUI() {
  const root = document.getElementById('page-pfs-ripper');
  if (!root) return;
  root.innerHTML = `
    <div class="embed-toolbar">
      <div class="embed-controls">
        <span class="embed-page-title">PFS Ripper</span>
        <button id="pfs-add" class="btn btn-sm" data-i18n="pfs.addFolder">＋ Add Folder</button>
        <button id="pfs-rescan" class="btn btn-xs" data-i18n="pfs.rescan">⟳ Rescan</button>
        <span id="pfs-count" class="hint"></span>
      </div>
      <div class="embed-controls">
        <input id="pfs-search" type="search" aria-label="Search title or ID" data-i18n-aria-label="pfs.search" placeholder="Search title or ID…" style="width:220px" />
      </div>
    </div>
    <div id="pfs-folders" style="display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px"></div>
    <p id="pfs-status" class="hint" role="status" hidden></p>
    <div id="pfs-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;padding:12px"></div>`;

  document.getElementById('pfs-add').addEventListener('click', async () => {
    await window.pork.pfsFoldersAdd();
    await _pfsRenderFolders();
    await _pfsScan();
  });
  document.getElementById('pfs-rescan').addEventListener('click', () => _pfsScan());
  document.getElementById('pfs-search').addEventListener('input', e => {
    _pfsSearch = e.target.value.toLowerCase();
    _pfsRenderGrid();
  });
}

async function _pfsRenderFolders() {
  const el = document.getElementById('pfs-folders');
  if (!el) return;
  let folders;
  try { folders = await window.pork.pfsFoldersList(); }
  catch {
    el.textContent = window.t('pfs.folderReadFailed');
    return;
  }
  if (!folders.length) {
    el.textContent = window.t('pfs.noFolders');
    return;
  }
  el.innerHTML = folders.map(f =>
    `<span class="pill" style="display:inline-flex;align-items:center;gap:6px;padding:3px 8px;border:1px solid var(--border);border-radius:12px;font-size:12px">
       <code style="font-size:11px">${_pfsEsc(f)}</code>
       <button class="btn btn-xs btn-danger pfs-folder-rm" data-folder="${_pfsEsc(f)}" title="Remove">✕</button>
     </span>`).join('');
  el.querySelectorAll('.pfs-folder-rm').forEach(b =>
    b.addEventListener('click', async () => {
      if (!await showConfirm(window.t('pfs.folders.removeConfirm'))) return;
      await window.pork.pfsFoldersRemove(b.dataset.folder);
      await _pfsRenderFolders();
      await _pfsScan();
    }));
}

async function _pfsScan() {
  const sequence = ++_pfsScanSequence;
  const status = document.getElementById('pfs-status');
  status.hidden = false;
  status.textContent = window.t('pfs.scanning');
  try {
    const items = await window.pork.pfsScan();
    if (sequence !== _pfsScanSequence) return;
    if (!Array.isArray(items)) throw new Error();
    _pfsItems = items;
    _pfsRenderGrid();
    status.hidden = true;
  } catch {
    if (sequence !== _pfsScanSequence) return;
    status.textContent = window.t('pfs.scanFailed');
  }
}

function _pfsFiltered() {
  if (!_pfsSearch) return _pfsItems;
  return _pfsItems.filter(it =>
    (it.gameId || '').toLowerCase().includes(_pfsSearch) ||
    (it.file || '').toLowerCase().includes(_pfsSearch));
}

function _pfsRenderGrid() {
  const grid = document.getElementById('pfs-grid');
  const countEl = document.getElementById('pfs-count');
  if (!grid) return;
  _pfsArtObserver?.disconnect();
  const list = _pfsFiltered();
  if (countEl) countEl.textContent = list.length ? window.tf('pfs.resultCount', '{count} results', { count: list.length }) : '';
  if (!list.length) {
    grid.textContent = document.querySelector('.pfs-folder-rm') ? window.t('pfs.noImages') : '';
    return;
  }
  const reveal = !document.body.classList.contains('web-mode');
  grid.innerHTML = list.map((it, i) => `
    <div class="pfs-card" style="border:1px solid var(--border);border-radius:8px;overflow:hidden;display:flex;flex-direction:column">
      <div class="pfs-art" data-gid="${_pfsEsc(it.gameId)}" style="aspect-ratio:1;background:rgba(var(--accent-rgb),.08);display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--text-dim)">
        ${it.gameId ? _pfsEsc(it.gameId) : '—'}
      </div>
      <div style="padding:8px;display:flex;flex-direction:column;gap:2px;flex:1">
        <div style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${_pfsEsc(it.file)}">${_pfsEsc(it.file || it.gameId)}</div>
        <div class="hint" style="font-size:11px">
          <span class="pill-num" style="padding:0 4px">${_pfsEsc(it.ext)}</span>
          ${it.version ? ' v' + _pfsEsc(it.version) : ''} · ${_pfsFmt(it.size)}
        </div>
        <div style="display:flex;gap:4px;margin-top:6px;flex-wrap:wrap">
          <button class="btn btn-xs pfs-export" type="button" data-i="${i}">${escHtml(window.t('pfs.export'))}</button>
          <button class="btn btn-xs pfs-ftp" type="button" data-i="${i}">${escHtml(window.t('pfs.send'))}</button>
          ${reveal ? `<button class="btn btn-xs pfs-reveal" type="button" data-i="${i}" title="${escHtml(window.t('pfs.showFolder'))}" aria-label="${escHtml(window.t('pfs.showFolder'))}">📂</button>` : ''}
        </div>
      </div>
    </div>`).join('');

  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !target.isConnected) continue;
      observer.unobserve(target);
      _pfsLoadArt(target.dataset.gid, target);
    }
  });
  _pfsArtObserver = observer;
  grid.querySelectorAll('.pfs-art[data-gid]:not([data-gid=""])').forEach(el => observer.observe(el));

  grid.querySelectorAll('.pfs-export').forEach(b => b.addEventListener('click', () => _pfsExport(list[+b.dataset.i])));
  grid.querySelectorAll('.pfs-ftp').forEach(b => b.addEventListener('click', () => _pfsFtp(list[+b.dataset.i])));
  grid.querySelectorAll('.pfs-reveal').forEach(b => b.addEventListener('click', () => window.pork.pfsReveal(list[+b.dataset.i].path)));
}

async function _pfsLoadArt(gid, el) {
  try {
    if (!_pfsIconCache.has(gid)) {
      _pfsIconCache.set(gid, window.pork.prosperoFetchIcon(gid).then(result => result?.iconUrl).catch(() => {
        _pfsIconCache.delete(gid);
        return null;
      }));
    }
    const url = await _pfsIconCache.get(gid);
    if (url && el.isConnected) {
      el.innerHTML = `<img src="${_pfsEsc(url)}" alt="" style="width:100%;height:100%;object-fit:cover" data-image-error="hide">`;
    }
  } catch (_) { /* leave the ID placeholder */ }
}

async function _pfsExport(it) {
  if (!it) return;
  try {
    const r = await window.pork.pfsExportCopy(it.path);
    if (r && r.ok) _pfsToast('Exported to ' + r.dest, 'ok');
  } catch (e) { _pfsToast('Export failed: ' + e.message, 'error'); }
}

async function _pfsFtp(it) {
  if (!it) return;
  try {
    const result = await window.pork.pfsExportFtp(it.path);
    _pfsToast(result?.remotePath
      ? window.t('pfs.transferDone')
      : window.t('pfs.transferQueued'), 'ok');
  } catch (e) { _pfsToast('Send failed: ' + e.message, 'error'); }
}

// Entry point invoked by the page router (state.js pageLoaders).
async function loadPfsRipper() {
  if (!_pfsInit) { _pfsInit = true; _pfsBuildUI(); }
  await _pfsRenderFolders();
  await _pfsScan();
}
