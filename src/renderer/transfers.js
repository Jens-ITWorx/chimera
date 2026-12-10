
$('btn-payload-settings').addEventListener('click', async () => {
  const s = await window.pork.getSettings();
  $('pm-local-path').value  = s.payloadLocalPath  || '';
  $('pm-remote-path').value = s.payloadRemotePath || '';
  openAccessibleDialog($('payload-settings-overlay'), $('pm-remote-path'));
});

$('btn-pm-browse-local').addEventListener('click', async () => {
  const folder = await window.pork.selectFolder();
  if (folder) $('pm-local-path').value = folder;
});

$('btn-pm-settings-save').addEventListener('click', async () => {
  await window.pork.setSettings({
    payloadLocalPath:  $('pm-local-path').value.trim(),
    payloadRemotePath: $('pm-remote-path').value.trim(),
  });
  closeAccessibleDialog($('payload-settings-overlay'));
});

['payload-settings-close', 'btn-pm-settings-cancel'].forEach(id =>
  $(id).addEventListener('click', () => closeAccessibleDialog($('payload-settings-overlay')))
);

$('payload-settings-overlay').addEventListener('click', event => {
  if (event.target === $('payload-settings-overlay')) closeAccessibleDialog($('payload-settings-overlay'));
});
$('payload-settings-overlay').addEventListener('keydown', event => {
  if (event.key === 'Escape') closeAccessibleDialog($('payload-settings-overlay'));
});


function fmtTimeLeft(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const minutes = Math.ceil(seconds / 60);
  const text = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return window.tf('transfers.timeLeft', '{time} left', { time: text });
}

const fmtTransferSpeed = value => value > 0 ? `${fmt(value)}/s` : '—';

let _transferState = { jobs: [], paused: false, maxConcurrent: 1, activeCount: 0, queuedCount: 0, interruptedCount: 0, policy: {} };

let _transferActivitySequence = 0;
async function renderTransferActivity(list, empty) {
  if (typeof window.pork.activityList !== 'function') return;
  const sequence = ++_transferActivitySequence;
  const notice = $('transfers-notice');
  const note = key => {
    notice.hidden = !key;
    if (key) {
      empty.hidden = true;
      notice.textContent = window.t(key);
    }
  };
  if (!list.childElementCount) note('common.loading');
  let packet;
  try { packet = await window.pork.activityList(); } catch (_) {
    if (sequence === _transferActivitySequence) {
      $('btn-transfer-clear').disabled = true;
      note('transfers.readFailed');
    }
    return;
  }
  if (sequence !== _transferActivitySequence) return;
  const clear = $('btn-transfer-clear');
  clear.disabled = !packet.clearable;
  $('tstat-interrupted').textContent = packet.counts?.transferInterrupted ?? _transferState.interruptedCount ?? 0;
  note();
  empty.hidden = packet.items.length > 0;
  list.innerHTML = packet.items.map(item => window.chimeraActivityHtml(item, true)).join('');
}

function renderTransferPage(st) {
  _transferState = st;

  $('tstat-active').textContent    = st.activeCount;
  $('tstat-queued').textContent    = st.queuedCount;
  $('tstat-interrupted').textContent = st.interruptedCount || 0;
  $('tstat-concurrent').textContent = st.maxConcurrent;

  const slider = $('transfer-concurrent-slider');
  if (slider && parseInt(slider.value) !== st.maxConcurrent) slider.value = st.maxConcurrent;
  if ($('transfer-window-start') && document.activeElement !== $('transfer-window-start')) $('transfer-window-start').value = st.policy?.windowStart || '';
  if ($('transfer-window-end') && document.activeElement !== $('transfer-window-end')) $('transfer-window-end').value = st.policy?.windowEnd || '';
  if ($('transfer-max-mbps') && document.activeElement !== $('transfer-max-mbps')) $('transfer-max-mbps').value = st.policy?.maxMbps || '';
  const limitText = st.policy?.maxMbps ? window.tf('transfers.policy.limit', 'at most {mbps} Mbit/s', { mbps: st.policy.maxMbps }) : window.t('transfers.policy.noLimit');
  if ($('transfer-policy-state')) $('transfer-policy-state').textContent = st.policy?.windowStart && st.policy?.windowEnd
    ? `${st.policy.windowStart}–${st.policy.windowEnd} · ${limitText}`
    : `${window.t('transfers.policy.noWindow')} · ${limitText}`;

  const totalSpeed = st.jobs
    .filter(j => j.status === 'active')
    .reduce((sum, j) => sum + (j.progress?.speedBps || 0), 0);
  $('tstat-speed').textContent = fmtTransferSpeed(totalSpeed);

  const pauseBtn = $('btn-transfer-pause');
  if (pauseBtn) {
    pauseBtn.textContent = st.paused
      ? `▶ ${window.t('transfers.resumeAll')}`
      : `⏸ ${window.t('transfers.pauseAll')}`;
    pauseBtn.disabled = !st.paused && !st.jobs.some(job => ['queued', 'active', 'retrying'].includes(job.status));
  }
  const clearBtn = $('btn-transfer-clear');
  if (clearBtn && typeof window.pork.activityClearHistory !== 'function') clearBtn.disabled = !st.jobs.some(job => ['done', 'error', 'cancelled'].includes(job.status));

  const list = $('transfers-list');
  const empty = $('transfers-empty');
  if (typeof window.pork.activityList === 'function') { renderTransferActivity(list, empty); return; }
  const visibleJobs = st.jobs.filter(j => j.status !== 'cancelled');

  if (!visibleJobs.length) {
    list.innerHTML = '';
    empty.hidden   = false;
    return;
  }
  empty.hidden = true;

  list.innerHTML = visibleJobs.map(job => {
    const statusText = {
      queued:    'Queued',
      active:    'Transferring…',
      done:      'Done',
      error:     'Error',
      cancelled: 'Cancelled',
      interrupted: window.t('transfers.status.interrupted'),
      retrying: job.waitingForConsole ? window.t('transfers.status.waitingForConsole') : 'Retrying…',
    }[job.status] || job.status;


    const pct  = job.progress?.percent || 0;
    const speed = job.status === 'active' ? [fmtTransferSpeed(job.progress?.speedBps), job.progress?.stalled ? window.t('transfers.stalled') : fmtTimeLeft(job.progress?.secondsLeft)].filter(Boolean).join(' · ') : '';
    const filesDone  = job.progress?.filesDone  || 0;
    const filesTotal = job.progress?.filesTotal || 0;
    const transferred = job.progress?.transferred || 0;
    const total       = job.progress?.total || 0;

    const showCancel  = job.cancellable !== false && ['queued', 'active', 'retrying'].includes(job.status);
    const showRetry   = ['error', 'interrupted'].includes(job.status) && job.retryable;
    const showBar     = job.status === 'active' || job.status === 'done';

    const currentBytes    = job.progress?.currentBytes    || 0;
    const currentFileSize = job.progress?.currentFileSize || 0;

    const sizeStr = filesTotal > 1
      ? `File ${filesDone}/${filesTotal}`
      : (total > 0 ? `${fmt(transferred)} / ${fmt(total)}` : '');

    // Byte progress of the current file
    const fileByteStr = (filesTotal > 1 && currentFileSize > 0 && job.status === 'active')
      ? `${fmt(currentBytes)} / ${fmt(currentFileSize)}`
      : '';

    const pctLabel = (showBar && job.status === 'active') ? `${pct}%` : (job.status === 'done' ? '100%' : '');

    return `
      <div class="transfer-item transfer-item-${job.status}">
        <div class="transfer-item-header">
          <span class="transfer-label">${escHtml(job.label)}</span>
          <span class="transfer-status-text">${statusText}</span>
          ${showRetry ? `<button class="btn btn-sm btn-retry-transfer" data-job-id="${escHtml(job.id)}">Retry</button>` : ''}
          ${showCancel ? `<button class="btn-cancel-transfer" type="button" data-job-id="${job.id}" title="${escHtml(window.t('common.cancel'))}" aria-label="${escHtml(window.t('common.cancel'))}">×</button>` : ''}
        </div>
        ${showBar ? `
        <div class="transfer-progress-wrap">
          <div class="transfer-progress-bar">
            <div class="transfer-progress-fill" style="width:${pct}%"></div>
          </div>
          ${pctLabel ? `<span class="transfer-pct-label">${pctLabel}</span>` : ''}
        </div>` : ''}
        <div class="transfer-meta">
          ${speed    ? `<span class="transfer-speed">${speed}</span>` : ''}
          ${fileByteStr || sizeStr ? `<span class="transfer-sizes">${fileByteStr || sizeStr}</span>` : ''}
          ${job.error ? `<span class="transfer-error">${escHtml(job.error)}</span>` : ''}
          ${job.notice && !job.error ? `<span class="transfer-notice">${escHtml(job.notice)}</span>` : ''}
          ${job.cancellable === false && ['queued', 'active', 'retrying'].includes(job.status) ? '<span class="transfer-error">Upstream offers no safe cancellation; only task status is tracked.</span>' : ''}
        </div>
      </div>`;
  }).join('');
}

async function loadTransfers() {
  const st = await window.pork.transferState();
  renderTransferPage(st);
}

$('btn-transfer-pause').addEventListener('click', async () => {
  if (_transferState.paused) await window.pork.transferResume();
  else await window.pork.transferPause();
});

$('btn-transfer-clear').addEventListener('click', async () => {
  if (typeof window.pork.activityClearHistory !== 'function') return window.pork.transferClearDone();
  if (await window.chimeraClearActivityHistory()) $('transfers-list').focus();
});
window.addEventListener('chimera:activity-cleared', () => {
  if (!$('transfers-list')?.offsetParent) return;
  void renderTransferActivity($('transfers-list'), $('transfers-empty'));
});

$('transfer-concurrent-slider').addEventListener('input', async event => {
  const n = parseInt(event.target.value);
  $('tstat-concurrent').textContent = n;
  await window.pork.transferSetConcurrent(n);
});

$('transfers-list').addEventListener('click', event => {
  const retry = event.target.closest('.btn-retry-transfer');
  if (retry) {
    window.pork.transferRetry?.(retry.dataset.jobId).catch(toastError);
    return;
  }
  const cancel = event.target.closest('.btn-cancel-transfer');
  if (cancel?.dataset.jobId) window.pork.transferCancel(cancel.dataset.jobId);
});

$('btn-transfer-policy-save').addEventListener('click', async () => {
  try {
    await window.pork.transferSetPolicy?.({
      windowStart: $('transfer-window-start').value || null,
      windowEnd: $('transfer-window-end').value || null,
      maxMbps: Number($('transfer-max-mbps')?.value) || 0,
    });
    showToast(window.t('transfers.policy.saved'), 'ok');
  } catch (error) {
    toastError(error);
  }
});

window.pork.on('transfer:update', state => {
  renderTransferPage(state);
});

window.addEventListener('chimera:language-changed', () => {
  if (document.querySelector('#page-transfers.active')) renderTransferPage(_transferState);
});
