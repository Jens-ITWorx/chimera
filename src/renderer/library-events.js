window.pork.on('local:scan:complete', async ({ total, added, success }) => {
  if (success === false) { showToast(window.t('games.health.incomplete', 'Not fully scanned'), 'info'); }
  else if (added > 0) {
    showToast(`Auto-scan: found ${added} new game${added !== 1 ? 's' : ''} (${total} total) — fetching metadata…`, 'ok');
  }
  // The library view refreshes itself on this event (games.js invalidateLibraryGames).
});

window.pork.on('prospero:queue:done', ({ fetched, failed }) => {
  // CH-1914: routine background runs stay quiet; only failures are worth a message.
  if (failed > 0) {
    showToast(`Metadata fetch failed for ${failed} game${failed !== 1 ? 's' : ''}`, 'error', 8000);
  }
});

const metadataUpdateRequests = new Map();
window.pork.on('prospero:updated', async ({ game_id, data }) => {
  if (!/^(CUSA|PPS[AB])\d{5}$/.test(game_id)) return;
  const page = state.games;
  const sequence = typeof gamesRequestSequence === 'undefined' ? null : gamesRequestSequence;
  const current = state.currentGame;
  const visible = page.find(game => game.game_id === game_id);
  let updated;
  if (visible || current?.game_id === game_id) {
    const request = Symbol(game_id);
    metadataUpdateRequests.set(game_id, request);
    const response = await window.pork.listLibraryTitles({ search: game_id, limit: 1 });
    if (metadataUpdateRequests.get(game_id) !== request || state.games !== page || (typeof gamesRequestSequence !== 'undefined' && sequence !== gamesRequestSequence)) return;
    const fresh = response.items?.find(game => game.game_id === game_id);
    if (!fresh) return;
    // Keep inventory, package evidence and workspace identity owned by the active view.
    const mergeMetadata = target => {
      for (const [key, value] of Object.entries(fresh)) {
        if (key.startsWith('prospero_') || key.startsWith('cover_') || key.startsWith('metadata') || ['name', 'sortName', 'region'].includes(key)) target[key] = value;
      }
      return target;
    };
    if (visible) { mergeMetadata(visible); renderGames(); }
    if (state.currentGame === current && current?.game_id === game_id) updated = mergeMetadata(current);
  }

  // Update cheat icon map and any visible cheat card for this game
  if (data.iconUrl && typeof _cheatIconMap !== 'undefined') {
    _cheatIconMap.set(game_id, data.iconUrl);
    document.querySelectorAll(`.cheat-card[data-cusa="${game_id}"]`).forEach(card => {
      const empty = card.querySelector('.cheat-card-icon-empty');
      if (!empty) return;
      const img = document.createElement('img');
      img.className = 'cheat-card-icon';
      img.alt = '';
      img.src = data.iconUrl;
      img.onerror = () => { img.style.display = 'none'; };
      empty.replaceWith(img);
    });
  }

  if (updated) {
      $('modal-title').textContent    = updated.prospero_name || updated.title || game_id;
      $('modal-subtitle').textContent = `${updated.game_id}  ·  ${updated.prospero_region || (updated.version ? 'v' + updated.version : '')}`;

      const patches    = tryParseJson(updated.prospero_patches, []);
      const fwVersions = [...new Set(patches.map(p => p.requiredFirmware).filter(Boolean))];
      const dlc        = tryParseJson(updated.prospero_dlc, []);
      const infoRows   = [
        ['Game ID',           updated.game_id],
        ['Content ID',        updated.content_id || updated.prospero_content_id || '—'],
        ['Version',           updated.version || updated.prospero_version || '—'],
        ['Size',              updated.backup_size ? fmt(updated.backup_size) : (updated.size ? fmt(updated.size) : (updated.prospero_size || '—'))],
        ['Installed',         window.chimeraLibraryModel.isInstalled(updated) ? 'Yes' : 'No'],
        ['Backed Up',         window.chimeraLibraryModel.hasLocalCopy(updated) ? 'Yes' : 'No'],
        ['Prepared for firmware', updated.porked_firmware ? `${updated.porked_firmware}${updated.porked_at ? '  (' + chimeraDate(updated.porked_at) + ')' : ''}` : '—'],
        ['Publisher',         updated.prospero_publisher    || '—'],
        ['Publisher ID',      updated.prospero_publisher_id || '—'],
        ['Region',            updated.prospero_region       || '—'],
        ['Last Updated',      updated.prospero_last_updated || '—'],
        ['Required Firmware', fwVersions.length ? fwVersions.join(', ') : '—'],
        ['DLC Available',     dlc.length ? window.tf('games.dlcCount', '', { count: dlc.length }) : 'None'],
        ['FTP Path',          updated.ftp_path   || '—'],
        ['Last Scanned',      updated.last_scanned ? chimeraDateTime(updated.last_scanned) : '—'],
        ['Metadata Age',      updated.prospero_fetched_at ? fmtAge(Date.now() - updated.prospero_fetched_at) : 'Never fetched'],
      ];
      $('modal-info').innerHTML = infoRows.map(([k, v]) => `<tr><th>${escHtml(k)}</th><td>${escHtml(v)}</td></tr>`).join('');

      renderProsperoData(updated);
  }
});
