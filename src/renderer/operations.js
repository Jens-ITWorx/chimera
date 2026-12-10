'use strict';

let _operationsLoaded = false;
let _operationsStatus = null;
let _operationsBusy = new Set();
let _operationsStorageReport = null;
let _operationsStorageTopology = null;

function operationsDate(value) {
  if (!value) return '—';
  try { return chimeraDateTime(Number(value) || value); } catch (_) { return '—'; }
}

function operationsDuration(value) {
  const ms = Number(value || 0);
  if (!ms) return '—';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function operationsBytes(value) {
  const bytes = Number(value || 0);
  if (value==null||!Number.isFinite(bytes)||bytes<0) return '—';
  if(bytes===0)return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let amount = bytes;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit += 1; }
  return `${amount >= 10 || unit === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unit]}`;
}

function operationsRunSummary(run) {
  const done = () => window.t('operations.run.completed', 'Completed');
  const raw = (run.error ? plainTransportError(run.error) : String(run.summary || '')).trim();
  if (!raw) return run.status === 'completed' ? done() : '';
  if (run.error) return raw.length > 240 ? `${raw.slice(0, 237)}...` : raw;
  let result;
  try { result = JSON.parse(raw); } catch (_) { return raw.length > 240 ? `${raw.slice(0, 237)}...` : raw; }
  if (result == null) return done();
  if (typeof result === 'string' || typeof result === 'number') return String(result);
  const tf = (key, fallback, values) => window.tf(`operations.run.${key}`, fallback, values);
  if (run.task_id === 'library-scan') {
    return tf('libraryScan', '{total} games found · {added} new', { total: Number(result.total ?? result.found?.length ?? result.found ?? 0), added: Number(result.added || 0) });
  }
  if (run.task_id === 'metadata-refresh') {
    return tf('metadata', '{queued} games queued for details', { queued: Number(result.queued ?? 0) });
  }
  if (run.task_id === 'payload-sync' && Array.isArray(result)) {
    return tf('payloadSync', '{total} sources checked · {failed} errors', { total: result.length, failed: result.filter(item => item?.error).length });
  }
  if (run.task_id === 'cheat-sync') {
    return tf('cheatSync', '{indexed} cheats and patches indexed · {failed} errors', { indexed: Number(result.ecosystem?.total || 0), failed: Number(result.legacy?.failed || 0) + Number(result.ecosystem?.errors?.length || 0) });
  }
  if (run.task_id === 'storage-audit') {
    const counts = result.summary || {};
    return tf('storageAudit', '{games} games · {backups} backups · {issues} to check', { games: Number(counts.games || 0), backups: Number(counts.backups || 0), issues: Number(counts.missingBackups || 0) + Number(counts.partialFiles || 0) + Number(counts.orphanGameFolders || 0) });
  }
  if (run.task_id === 'recovery-snapshot') {
    return tf('snapshot', '{local} local and {remote} PS5 files saved', { local: Array.isArray(result.files) ? result.files.length : 0, remote: Array.isArray(result.remote) ? result.remote.filter(item => item.included).length : 0 });
  }
  return done();
}

function operationsStatusBadge(status) {
  const labels = { completed: 'Succeeded', failed: 'Failed', running: 'Running', compatible: 'Compatible', warning: 'Warning', unknown: 'Unknown', skipped: 'Skipped' };
  const key = Object.hasOwn(labels, status) ? status : 'unknown';
  return `<span class="operations-status operations-status-${escHtml(status || 'unknown')}">${escHtml(Object.hasOwn(labels, status) || !status ? window.t(`operations.status.${key}`, labels[key]) : status)}</span>`;
}

async function operationsAction(key, button, task) {
  if (_operationsBusy.has(key)) return null;
  _operationsBusy.add(key);
  const prior = button?.textContent;
  if (button) { button.disabled = true; button.textContent = window.t('common.loading', 'Loading…'); }
  try { return await task(); }
  finally {
    _operationsBusy.delete(key);
    if (button) { button.disabled = false; button.textContent = prior; }
  }
}

// CH-1914: intervals as presets in hours or days; the server keeps its 5 minute to 7 day bounds.
const OPERATIONS_INTERVALS = [15, 30, 60, 180, 360, 720, 1440, 4320, 10080];
function operationsIntervalLabel(minutes) {
  if (minutes < 60) return window.tf('operations.every.minutes', 'Every {count} min', { count: minutes });
  if (minutes < 1440) return window.tf('operations.every.hours', 'Every {count} h', { count: minutes / 60 });
  return minutes === 1440 ? window.t('operations.every.day', 'Every day') : window.tf('operations.every.days', 'Every {count} days', { count: minutes / 1440 });
}
function operationsIntervalOptions(current) {
  const values = OPERATIONS_INTERVALS.includes(current) ? OPERATIONS_INTERVALS : [...OPERATIONS_INTERVALS, current].sort((a, b) => a - b);
  return values.map(value => `<option value="${value}" ${value === current ? 'selected' : ''}>${escHtml(OPERATIONS_INTERVALS.includes(value) ? operationsIntervalLabel(value) : window.tf('operations.every.minutes', 'Every {count} min', { count: value }))}</option>`).join('');
}
function renderOperationsAutomation(data) {
  _operationsStatus = data;
  const scheduler = $('operations-scheduler-state');
  scheduler.textContent = data.running ? window.t('operations.scheduler.active', 'Active') : window.t('operations.scheduler.stopped', 'Stopped');
  scheduler.className = `badge ${data.running ? 'badge-green' : 'badge-red'}`;
  const tasks = data.tasks || [];
  $('operations-task-list').innerHTML = tasks.map(task => `
    <div class="operations-task" data-task-id="${escHtml(task.id)}">
      <div class="operations-task-main">
        <span class="operations-task-indicator ${task.running ? 'running' : task.enabled ? 'enabled' : ''}"></span>
        <div><strong>${escHtml(window.t(`operations.task.${task.id}`, task.label))}</strong><span>${escHtml(task.running ? window.t('operations.state.running', 'Running now') : task.enabled ? window.tf('operations.state.next', 'Next: {time}', { time: operationsDate(task.nextRunAt) }) : window.t('operations.state.off', 'Off'))}${task.latestRun?.started_at ? ` · ${escHtml(window.tf('operations.lastRun', 'Last: {time}', { time: operationsDate(task.latestRun.started_at) }))}` : ''}</span></div>
      </div>
      <label class="operations-switch"><input class="operations-task-enabled" type="checkbox" ${task.enabled ? 'checked' : ''}/><span>${escHtml(window.t('operations.scheduler.active', 'Active'))}</span></label>
      <label class="operations-interval"><select class="operations-task-interval" aria-label="${escHtml(window.t('operations.interval', 'How often'))}">${operationsIntervalOptions(Number(task.intervalMinutes))}</select></label>
      <input class="operations-task-window" placeholder="${escHtml(window.t('operations.taskWindowPlaceholder'))}" aria-label="${escHtml(window.t('operations.taskWindow'))}" value="${task.windowStart ? `${task.windowStart}-${task.windowEnd}` : ''}" title="${escHtml(window.t('operations.taskWindow'))}"/>
      <button class="btn btn-sm operations-task-run" type="button" ${task.running ? 'disabled' : ''}>${escHtml(window.t('operations.runNow', 'Run now'))}</button>
    </div>`).join('') || `<p class="hint">${escHtml(window.t('operations.noTasks', 'No tasks configured.'))}</p>`;

  const runs = (data.recentRuns || []).slice(0, 25);
  $('operations-run-list').innerHTML = runs.map(run => {
    const summary = operationsRunSummary(run);
    return `
    <div class="operations-run">
      <div><strong>${escHtml(window.t(`operations.task.${run.task_id}`, tasks.find(task => task.id === run.task_id)?.label || run.task_id))}</strong><span>${escHtml(window.t(`operations.trigger.${run.trigger || 'manual'}`, run.trigger || 'manual'))} · ${operationsDate(run.started_at)}</span></div>
      ${operationsStatusBadge(run.status)}
      <span>${operationsDuration(run.duration_ms)}</span>
      <span class="operations-run-message" title="${escHtml(run.error || '')}">${escHtml(summary)}</span>
    </div>`;
  }).join('') || `<p class="hint">${escHtml(window.t('operations.noRuns', 'No runs yet.'))}</p>`;

  const failed = runs.filter(run => run.status === 'failed').length;
  const health = $('operations-health');
  health.textContent = failed
    ? window.tf('operations.status.failures', '{count} recent failure(s)', { count: failed })
    : window.t('operations.status.healthy', 'Automation healthy');
  health.className = `operations-health ${failed ? 'warning' : 'healthy'}`;
}

function renderOperationsStorage(report) {
  _operationsStorageReport = report;
  if (!report) {
    $('operations-storage-summary').innerHTML = '';
    $('operations-storage-details').innerHTML = `<p class="hint" data-i18n="operations.storage.empty">${escHtml(window.t('operations.storage.empty', 'No storage report available yet.'))}</p>`;
    return;
  }
  const summary = report.summary || {};
  const metrics = [
    [window.t('operations.storage.metrics.mounts', 'Mounts'), summary.roots],
    [window.t('operations.storage.metrics.games', 'Games'), summary.games],
    [window.t('operations.storage.metrics.backups', 'Backups'), summary.backups],
    [window.t('operations.storage.metrics.missing', 'Missing'), summary.missingBackups],
    [window.t('operations.storage.metrics.duplicates', 'Duplicate games'), summary.duplicateGames],
    [window.t('operations.storage.metrics.partial', 'Partial files'), summary.partialFiles],
    [window.t('operations.storage.metrics.orphaned', 'Orphaned folders'), summary.orphanGameFolders],
  ];
  $('operations-storage-summary').innerHTML = metrics.map(([label, value]) => `<div class="operations-metric"><strong>${Number(value || 0)}</strong><span>${escHtml(label)}</span></div>`).join('');
  const sections = [];
  if ((report.roots || []).length) sections.push(`<div class="operations-audit-section"><h4>${escHtml(window.t('operations.storage.volumes', 'Volumes'))}</h4>${report.roots.map(root => `<div class="operations-audit-row"><code>${escHtml(root.path)}</code><span>${root.error ? escHtml(root.error) : `${operationsBytes(root.availableBytes)} ${escHtml(window.t('operations.storage.freeOf', 'free of'))} ${operationsBytes(root.totalBytes)}`}</span></div>`).join('')}</div>`);
  const issue = (title, items, render) => {
    if (!items?.length) return;
    sections.push(`<details class="operations-audit-section"><summary>${escHtml(title)} <span>${items.length}</span></summary>${items.slice(0, 100).map(render).join('')}${items.length > 100 ? `<p class="hint">${escHtml(window.t('operations.storage.first100', 'Only the first 100 items are shown.'))}</p>` : ''}</details>`);
  };
  issue(window.t('operations.storage.issues.missing', 'Missing backups'), report.missingBackups, item => `<div class="operations-audit-row"><strong>${escHtml(item.gameId)}</strong><code>${escHtml(item.path)}</code></div>`);
  issue(window.t('operations.storage.issues.duplicates', 'Duplicate backup registrations'), report.duplicateBackups, item => `<div class="operations-audit-row"><strong>${escHtml(item.gameId)} (${item.count})</strong><span>${item.paths.map(escHtml).join('<br>')}</span></div>`);
  issue(window.t('operations.storage.issues.partial', 'Partial files'), report.partialFiles, item => `<div class="operations-audit-row"><code>${escHtml(item)}</code></div>`);
  issue(window.t('operations.storage.issues.orphaned', 'Orphaned game folders'), report.orphanGameFolders, item => `<div class="operations-audit-row"><strong>${escHtml(item.gameId)}</strong><code>${escHtml(item.path)}</code></div>`);
  if (!report.missingBackups?.length && !report.partialFiles?.length && !report.orphanGameFolders?.length) sections.push(`<div class="operations-empty-ok">✓ ${escHtml(window.t('operations.storage.healthy', 'No missing backups, partial files or orphaned game folders found.'))}</div>`);
  $('operations-storage-details').innerHTML = `<p class="hint">${escHtml(window.t('operations.storage.reportAt', 'Report from'))} ${operationsDate(report.generatedAt)}</p>${sections.join('')}`;
}

function renderStorageTopology(packet) {
  const target = $('operations-storage-topology');
  if (!target || !packet) return;
  _operationsStorageTopology = packet;
  target.innerHTML = `<p class="hint">${escHtml(window.t('operations.storage.consoleSource', 'Console source'))}: ${escHtml(packet.provenance?.console || 'unknown')} · ${escHtml(window.t('operations.storage.serverSource', 'server source'))}: ${escHtml(packet.provenance?.server || 'unknown')}</p><div class="ecosystem-update-list">${(packet.volumes || []).map(volume => `<div class="ecosystem-service-row"><div><strong>${escHtml(volume.scope === 'console' ? volume.label || `PS5 ${volume.kind}` : volume.mountpoint)}</strong><span>${escHtml(volume.mountpoint || 'unknown')} · ${escHtml(volume.filesystem || 'unknown')} · ${volume.freeBytes == null ? escHtml(window.t('operations.storage.freeUnknown', 'free space unknown')) : `${operationsBytes(volume.freeBytes)} ${escHtml(window.t('operations.storage.free', 'free'))}`} · ${volume.totalBytes == null ? escHtml(window.t('operations.storage.totalUnknown', 'total unknown')) : operationsBytes(volume.totalBytes)}</span>${volume.identityKind === 'mount-slot' ? `<span>${escHtml(window.t('storage.identityUnproven'))}</span>` : ''}${volume.lastSeenAt ? `<span>${escHtml(window.t('library.workspace.lastSeen'))}: ${operationsDate(volume.lastSeenAt)}</span>` : ''}</div>${operationsStatusBadge(volume.status === 'unavailable' ? 'warning' : volume.status === 'unknown' || volume.source === 'unavailable' ? 'unknown' : volume.readOnly === true ? 'warning' : 'compatible')}</div>`).join('')}</div>`;
  if (packet.actions) target.innerHTML += `<p class="hint">${escHtml(window.t('storage.nativePlacement'))}</p>`;
  if (packet.storageObservation?.available === false) target.innerHTML += `<p role="status">${escHtml(window.t('storage.lastKnown'))}</p>`;
}

async function loadStorageTopology() {
  if (!window.pork.consoleStorageTopology) return;
  renderStorageTopology(await window.pork.consoleStorageTopology());
}

function renderOperationsRecovery(snapshots) {
  const rows = (snapshots || []).map(snapshot => {
    const included = (snapshot.remote || []).filter(item => item.included).length;
    return `<div class="operations-recovery-item" data-snapshot-id="${escHtml(snapshot.id)}">
      <div class="operations-recovery-icon">↺</div>
      <div class="operations-recovery-info"><strong>${escHtml(snapshot.label || 'Restore point')}</strong><span>${operationsDate(snapshot.createdAt)} · Chimera ${escHtml(snapshot.chimeraVersion || '?')} · ${included} ${escHtml(window.t('operations.recovery.filesOnPs5', 'files from your PS5'))}</span><code class="chimera-expert-only">${escHtml(snapshot.id)}</code></div>
      <div class="operations-inline-actions"><button class="btn btn-sm operations-recovery-restore">Restore</button><details class="operations-recovery-more"><summary class="btn btn-sm">${escHtml(window.t('common.more', 'More'))}</summary><div><button class="btn btn-sm operations-recovery-verify">Verify</button><button class="btn btn-sm operations-recovery-export">Download</button><button class="btn btn-sm operations-recovery-restore-console">${escHtml(window.t('operations.restoreConsole', 'Restore PS5 settings'))}</button><button class="btn btn-sm btn-danger operations-recovery-delete">Delete</button></div></details></div>
    </div>`;
  });
  const older = rows.length > 5 ? `<details class="ecosystem-raw-config"><summary>${escHtml(window.t('operations.recovery.older', 'Older restore points'))} · ${rows.length - 5}</summary>${rows.slice(5).join('')}</details>` : '';
  $('operations-recovery-list').innerHTML = rows.length ? rows.slice(0, 5).join('') + older : `<div class="operations-empty"><strong>${escHtml(window.t('operations.recovery.none', 'No restore points yet'))}</strong><span>${escHtml(window.t('operations.recovery.noneHint', 'Make one before you change something big.'))}</span></div>`;
}

function operationsAuditFilters() {
  const since = $('operations-audit-since').value;
  const until = $('operations-audit-until').value;
  return {
    level: $('operations-audit-level').value,
    classification: $('operations-audit-classification').value,
    result: $('operations-audit-result').value,
    search: $('operations-audit-search').value.trim(),
    since: since ? new Date(since).getTime() : null,
    until: until ? new Date(until).getTime() : null,
    limit: 200,
  };
}

function renderOperationsAudit(result, health) {
  const summary = result.summary || {};
  $('operations-audit-summary').innerHTML = [
    ['Matched', result.totalMatched || 0], ['Succeeded', summary.success || 0], ['Failed', summary.failed || 0],
    ['Sensitive', summary.sensitive || 0], ['Destructive', summary.destructive || 0], ['Errors', summary.errors || 0],
  ].map(([label, value]) => `<div class="operations-metric"><strong>${Number(value)}</strong><span>${escHtml(label)}</span></div>`).join('');
  const files = health?.files || [];
  $('operations-audit-health').textContent = `${countOf(files.length, 'log file')} · ${operationsBytes(health?.totalBytes)} · rotation ${operationsBytes(health?.retention?.maxBytes)} × ${Number(health?.retention?.maxFiles || 0)} · secrets redacted at rest`;
  $('operations-audit-list').innerHTML = (result.entries || []).map(entry => `<div class="operations-run">
    <div><strong>${escHtml(entry.command || entry.event || entry.level)}</strong><span>${operationsDate(entry.time)}${entry.requestIp ? ` · ${escHtml(entry.requestIp)}` : ''}</span></div>
    ${operationsStatusBadge(entry.ok === true ? 'completed' : entry.ok === false ? 'failed' : 'unknown')}
    <span>${escHtml(entry.classification || entry.level)}</span>
    <span class="operations-run-message" title="${escHtml(entry.error || '')}">${escHtml(entry.error || (entry.durationMs == null ? entry.event : `${entry.event} · ${operationsDuration(entry.durationMs)}`))}</span>
  </div>`).join('') || '<div class="operations-empty"><strong>No audit records</strong><span>No records match these filters.</span></div>';
}

async function loadOperationsAudit() {
  const [result, health] = await Promise.all([window.pork.auditQuery(operationsAuditFilters()), window.pork.auditHealth()]);
  renderOperationsAudit(result, health);
  return result;
}

function renderOperationsCompatibility(data) {
  const profile = data?.profile || {};
  $('operations-profile-firmware').value = profile.firmware || '';
  $('operations-profile-hen').value = profile.hen || '';
  $('operations-profile-hen-version').value = profile.henVersion || '';
  $('operations-profile-kstuff').value = profile.kstuffVersion || '';
  $('operations-profile-loader').value = profile.loader || '';
  $('operations-profile-notes').value = profile.notes || '';
  $('operations-compatibility-checks').innerHTML = (data?.checks || []).map(check => `<div class="operations-check"><div><strong>${escHtml(check.label)}</strong><span>${escHtml(check.detail)}</span></div>${operationsStatusBadge(check.status)}</div>`).join('') || '<p class="hint">No checks available.</p>';
}

function renderReplicationStatus(status) {
  const targetState = status.available && status.writable ? 'Available and writable' : status.error || 'Unavailable';
  const free = status.storage ? `${operationsBytes(status.storage.availableBytes)} free` : 'free space unknown';
  const protection = status.protection || {};
  const rpo = protection.effectiveRpoSeconds == null ? 'not established' : protection.effectiveRpoSeconds < 3600
    ? `${Math.ceil(protection.effectiveRpoSeconds / 60)} min`
    : `${Math.round(protection.effectiveRpoSeconds / 360) / 10} h`;
  const rto = protection.lastRestoreDrillDurationMs == null ? 'not measured' : `${Math.max(1, Math.round(protection.lastRestoreDrillDurationMs / 1000))} s drill`;
  $('operations-replication-status').innerHTML = `
    <div class="operations-audit-row"><strong>${escHtml(targetState)}</strong><code>${escHtml(status.target || '/replication')}</code><span>${escHtml(free)}${status.running ? ' · replication running' : ''}</span></div>
    <div class="ecosystem-metrics">
      <div class="operations-metric"><strong>${protection.threeTwoOneSatisfied ? 'Met' : 'Not met'}</strong><span>3-2-1 status</span></div>
      <div class="operations-metric"><strong>${escHtml(rpo)}</strong><span>Effective RPO</span></div>
      <div class="operations-metric"><strong>${escHtml(rto)}</strong><span>Observed restore drill</span></div>
      <div class="operations-metric"><strong>${protection.immutableObserved ? 'Yes' : 'No'}</strong><span>Immutable target</span></div>
    </div>
    <div class="${protection.threeTwoOneSatisfied ? 'operations-empty-ok' : 'operations-warning'}"><strong>Target contract: ${escHtml(status.targetContract?.type || 'unknown')}</strong><p>Atomic: ${status.targetContract?.atomicPublish ? 'yes' : 'unknown'} · hashes: ${status.targetContract?.hashVerified ? 'yes' : 'unknown'} · immutable: ${status.targetContract?.immutable ? 'yes' : 'no'} · off-host: ${escHtml(status.targetContract?.offHost || 'unknown')}</p>${protection.blockers?.length ? `<ul>${protection.blockers.map(item => `<li>${escHtml(item)}</li>`).join('')}</ul>` : ''}</div>`;
  $('operations-replication-retention-enabled').checked = status.retention?.enabled !== false;
  $('operations-replication-retention-count').value = status.retention?.maxSnapshots || 14;
  $('operations-replication-retention-days').value = status.retention?.maxAgeDays || 180;
  $('operations-replication-run').disabled = !status.available || !status.writable || status.running;
  $('operations-replication-list').innerHTML = (status.snapshots || []).map(snapshot => snapshot.invalid
    ? `<div class="operations-recovery-item"><div class="operations-recovery-info"><strong>Invalid snapshot</strong><code>${escHtml(snapshot.id)}</code><span>${escHtml(snapshot.error)}</span></div></div>`
    : `<div class="operations-recovery-item" data-replication-id="${escHtml(snapshot.id)}"><div class="operations-recovery-info"><strong>${escHtml(snapshot.label || 'Replication snapshot')}</strong><span>${operationsDate(snapshot.completedAt || snapshot.createdAt)} · ${Number(snapshot.files || 0)} files · ${operationsBytes(snapshot.bytes)}${snapshot.verifiedAt ? ` · verified ${operationsDate(snapshot.verifiedAt)}` : ''}${snapshot.lastRestoreDrillAt ? ` · restore drill ${operationsDate(snapshot.lastRestoreDrillAt)}` : ''}</span><code>${escHtml(snapshot.id)}</code></div><div class="operations-inline-actions"><button class="btn btn-sm operations-replication-verify">Verify SHA-256</button><button class="btn btn-sm operations-replication-drill">Local restore drill</button></div></div>`).join('') || '<p class="hint">No replication snapshots yet.</p>';
}

function renderMonitoring(value) {
  const metrics = [
    ['Uptime', `${Math.round(Number(value.uptimeSeconds || 0) / 60)} min.`],
    ['Memory', operationsBytes(value.memory?.rssBytes)],
    ['Games', value.library?.totalGames || 0],
    ['Backups', value.library?.totalBackups || 0],
    ['FTP', value.ftpConnected ? 'Connected' : 'Offline'],
    ['Task failures', value.automation?.recentFailures || 0],
    ['Replications', value.replication?.snapshots || 0],
    ['API p95', `${Number(value.api?.p95DurationMs || 0)} ms`],
    ['Last scan', value.scans?.lastDurationMs == null ? 'not measured' : `${Number(value.scans.lastDurationMs)} ms`],
    ['Transfer / 24h', operationsBytes(value.transfers?.bytes)],
    ['Cache hit', `${Math.round(Number(value.transport?.staticCacheHitRatio || 0) * 100)}%`],
    ['WebSocket disconnects', Number(value.transport?.wsDisconnects || 0)],
  ];
  $('operations-monitoring-summary').innerHTML = metrics.map(([label, result]) => `<div class="operations-metric"><strong>${escHtml(result)}</strong><span>${escHtml(label)}</span></div>`).join('');
}

// "Chrome on Windows" instead of a full user-agent line; empty when nothing is recognised.
function operationsBrowserName(userAgent) {
  const text = String(userAgent || '');
  const browser = /Edg\//.test(text) ? 'Edge' : /Firefox\//.test(text) ? 'Firefox' : /Chrome\//.test(text) ? 'Chrome' : /Safari\//.test(text) ? 'Safari' : '';
  const system = /Android/.test(text) ? 'Android' : /iPhone|iPad/.test(text) ? 'iOS' : /Windows/.test(text) ? 'Windows' : /Mac OS X/.test(text) ? 'macOS' : /Linux/.test(text) ? 'Linux' : '';
  return browser && system ? `${browser} · ${system}` : browser || system;
}

function renderSessions(result) {
  const fallback = { current: 'This browser', unknown: 'Unknown browser', lastActive: 'Last active {when}', expires: 'signed in until {when}', signOut: 'Sign out', remove: 'Remove', none: 'No browser is signed in.' };
  const tr = (key, values) => values ? window.tf('operations.sessions.' + key, fallback[key], values) : window.t('operations.sessions.' + key, fallback[key]);
  // The session id stays in the markup for the remove button; it is not something to read.
  $('operations-session-list').innerHTML = (result?.sessions || []).map(session => `<div class="operations-recovery-item" data-session-id="${escHtml(session.id)}"><div class="operations-recovery-info"><strong>${session.current ? escHtml(tr('current')) : escHtml(operationsBrowserName(session.userAgent) || tr('unknown'))}</strong><span>${escHtml(tr('lastActive', { when: operationsDate(session.lastSeenAt) }))} · ${escHtml(tr('expires', { when: operationsDate(session.expiresAt) }))}</span><span>${escHtml(session.ip || '')}</span></div><div class="operations-inline-actions"><button class="btn btn-sm ${session.current ? '' : 'btn-danger '}operations-session-revoke">${escHtml(tr(session.current ? 'signOut' : 'remove'))}</button></div></div>`).join('') || `<p class="hint">${escHtml(tr('none'))}</p>`;
}

// The PS5 companion app shows a code on the TV; typing it here pairs that app (CH-1958).
async function renderCompanionDevices() {
  if (!window.pork.nativeCmd) return;
  const card = $('operations-companion'); const shell = $('operations-companion-card');
  if (!card || !shell) return;
  const fallback = { step2: '2. Pair the app', hint: 'On your PS5, open Chimera and press Square. Type the code the TV shows.', code: 'Code from the TV', pair: 'Pair', remove: 'Remove', paired: 'The PS5 app is paired.', waiting: 'A code is waiting on the TV.', removeConfirm: 'Remove this PS5 app? It can no longer add games until you pair it again.', pairedTitle: 'Paired PS5 apps', pairedNone: 'No PS5 app is paired yet.', lastUsed: 'Last used {when}' };
  const tr = (key, values) => values ? window.tf('operations.companion.' + key, fallback[key] || '', values) : window.t('operations.companion.' + key, fallback[key] || '');
  const result = await window.pork.nativeCmd('companion:list').catch(() => null);
  // The security page decides whether this card is in view; without an answer there is nothing to show.
  if (!result || !Array.isArray(result.devices)) { card.innerHTML = ''; shell.dataset.empty = 'true'; return; }
  delete shell.dataset.empty;
  if (!shell.hasAttribute('data-route-hidden')) shell.hidden = false;
  const devices = result.devices;
  card.innerHTML = `<div class="companion-steps"><section class="companion-step" id="operations-companion-app" aria-label="${escHtml(window.t('operations.companion.app.step1', '1. Put the app on your PS5'))}"></section>`
    + `<section class="companion-step"><h4>${escHtml(tr('step2'))}</h4><p class="hint">${escHtml(tr('hint'))}</p><form id="operations-companion-form"><label for="operations-companion-code">${escHtml(tr('code'))}<input id="operations-companion-code" inputmode="numeric" maxlength="7" autocomplete="off" placeholder="000 000"></label><button class="btn btn-accent">${escHtml(tr('pair'))}</button></form>`
    + (result.pending?.length ? `<p class="companion-state" data-tone="attention" role="status">${escHtml(tr('waiting'))}</p>` : '') + '</section></div>'
    + `<div class="companion-paired"><h4>${escHtml(tr('pairedTitle'))}</h4>`
    + (devices.length ? devices.map(device => `<div class="operations-recovery-item"><div class="operations-recovery-info"><strong>${escHtml(device.name)}</strong><span>${escHtml(tr('lastUsed', { when: chimeraDateTime(device.lastUsedAt || device.createdAt) }))}</span></div><button class="btn btn-sm" data-companion-revoke="${escHtml(device.id)}">${escHtml(tr('remove'))}</button></div>`).join('') : `<p class="hint">${escHtml(tr('pairedNone'))}</p>`)
    + '</div>';
  $('operations-companion-form').addEventListener('submit', async event => {
    event.preventDefault();
    try { await window.pork.nativeCmd('companion:approve', { code: $('operations-companion-code').value }); showToast(tr('paired'), 'ok'); await renderCompanionDevices(); }
    catch (error) { showToast(plainTransportError(error.message), 'error'); }
  });
  card.querySelectorAll('[data-companion-revoke]').forEach(button => button.addEventListener('click', async () => {
    if (!await showConfirm(tr('removeConfirm'))) return;
    try { await window.pork.nativeCmd('companion:revoke', { id: button.dataset.companionRevoke }); await renderCompanionDevices(); }
    catch (error) { showToast(plainTransportError(error.message), 'error'); }
  }));
  renderCompanionApp().catch(() => {});
}

// The PS5 app ships with Chimera: one button puts it on the console, through the same checked
// install route as the other PS5 apps (CH-1958).
async function renderCompanionApp() {
  const box = $('operations-companion-app');
  if (!box) return;
  const fallback = { 'app.step1': '1. Put the app on your PS5', 'app.absent': "The app is not on your PS5 yet.", 'app.current': "The app on your PS5 is up to date. Start Chimera from the PS5 home screen.", 'app.differs': "A newer app, or another address, is ready for your PS5.", 'app.notConnected': "Connect to your PS5 to put the app on it.", 'app.unrecognized': "The Chimera folder on your PS5 holds another app, so Chimera leaves it alone.", 'app.unavailable': "This Chimera does not include the PS5 app.", 'app.address': "Address of Chimera at home", 'app.addressHint': "Your PS5 uses this address to find Chimera. Four numbers and a port, for example 192.0.2.10:1221.", 'app.install': "Put on PS5", 'app.update': "Update on PS5", 'app.undo': "Undo", 'app.confirmInstall': "Chimera puts its app on your PS5. The app will look for Chimera at {address}.", 'app.confirmUpdate': "Chimera replaces its app on your PS5. The app will look for Chimera at {address}. You can undo this afterwards.", 'app.confirmUndo': "Chimera puts back what was on your PS5 before the last install of its app.", 'app.started': "Chimera is putting the app on your PS5. Follow it in Activity.", 'app.placed': "The app is on your PS5. Start Chimera from the PS5 home screen, then pair it here.", 'app.failed': "The app was not put on your PS5. Activity shows why.", 'app.undone': "The previous state is back on your PS5." };
  const tr = (key, values) => values ? window.tf('operations.companion.' + key, fallback[key] || '', values) : window.t('operations.companion.' + key, fallback[key] || '');
  const status = await window.pork.nativeCmd('companion:app-status').catch(() => null);
  if (!status || !status.available) { box.innerHTML = `<h4>${escHtml(tr('app.step1'))}</h4>` + (status ? `<p class="hint">${escHtml(tr('app.unavailable'))}</p>` : ''); return; }
  const line = { absent: 'app.absent', current: 'app.current', differs: 'app.differs', 'not-connected': 'app.notConnected', unrecognized: 'app.unrecognized' }[status.state] || 'app.notConnected';
  // The address in the browser's own address bar is Chimera at home when it is plain numbers.
  const here = /^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(window.location.host) ? window.location.host : '';
  const address = status.address || status.suggestedAddress || here;
  const canInstall = ['absent', 'differs'].includes(status.state);
  const tone = status.state === 'current' ? 'ok' : ['differs', 'absent'].includes(status.state) ? 'attention' : 'unknown';
  box.innerHTML = `<h4>${escHtml(tr('app.step1'))}</h4><p class="companion-state" data-tone="${tone}" role="status">${escHtml(tr(line))}</p>`
    + `<form id="operations-companion-app-form"><label for="operations-companion-address">${escHtml(tr('app.address'))}<input id="operations-companion-address" inputmode="decimal" maxlength="21" autocomplete="off" spellcheck="false" value="${escHtml(address)}" aria-describedby="operations-companion-address-hint"></label>`
    + (canInstall ? `<button class="btn btn-accent">${escHtml(tr(status.state === 'absent' ? 'app.install' : 'app.update'))}</button>` : '')
    + (status.canUndo ? `<button class="btn" type="button" id="operations-companion-app-undo">${escHtml(tr('app.undo'))}</button>` : '') + '</form>'
    + `<p class="hint" id="operations-companion-address-hint">${escHtml(tr('app.addressHint'))}</p>`;
  const typed = () => $('operations-companion-address').value.trim();
  $('operations-companion-address').addEventListener('change', async () => {
    // A changed address alone can make the placed app differ, so save it and look again.
    if (!typed() || typed() === status.address) return;
    try { await window.pork.nativeCmd('companion:app-address', { address: typed() }); await renderCompanionApp(); }
    catch (error) { showToast(plainTransportError(error.message), 'error'); }
  });
  $('operations-companion-app-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!canInstall) return;
    // One install at a time from this form; the button comes back with the next render (2026-11-20).
    const submit = event.submitter || $('operations-companion-app-form').querySelector('button:not([type="button"])');
    if (submit?.disabled) return;
    if (submit) submit.disabled = true;
    try {
      if (typed() !== status.address) await window.pork.nativeCmd('companion:app-address', { address: typed() });
      const plan = await window.pork.nativeCmd('companion:app-plan');
      const confirmation = await showExactConfirmation(tr(plan.action === 'update' ? 'app.confirmUpdate' : 'app.confirmInstall', { address: plan.address }), plan.requiredConfirmation);
      if (!confirmation) { if (submit) submit.disabled = false; return; }
      const started = await window.pork.nativeCmd('companion:app-install', { planId: plan.planId, confirmation });
      showToast(tr('app.started'), 'info');
      let settled = false;
      const stopListening = window.pork.on('transfer:update', state => {
        const job = state?.jobs?.find(item => item.id === started.jobId);
        if (settled || !job || ['queued', 'active', 'retrying'].includes(job.status)) return;
        settled = true;
        if (typeof stopListening === 'function') stopListening();
        // Placed is what Chimera did; whether the PS5 lists the app shows on its home screen.
        showToast(tr(job.status === 'done' ? 'app.placed' : 'app.failed'), job.status === 'done' ? 'ok' : 'error', 10000);
        renderCompanionApp().catch(() => {});
      });
    } catch (error) { showToast(plainTransportError(error.message), 'error', 10000); if (submit) submit.disabled = false; }
  });
  $('operations-companion-app-undo')?.addEventListener('click', async () => {
    try {
      const confirmation = await showExactConfirmation(tr('app.confirmUndo'), 'ROLL BACK');
      if (!confirmation) return;
      await window.pork.nativeCmd('companion:app-undo', { confirmation });
      showToast(tr('app.undone'), 'ok');
      await renderCompanionApp();
    } catch (error) { showToast(plainTransportError(error.message), 'error', 10000); }
  });
}

async function loadOperationsReliability({ focus = '' } = {}) {
  if (focus === 'security') {
    if (!window.pork.authSessions) {
      $('operations-session-list').innerHTML = '<p class="hint">Session management is available only in server mode.</p>';
      return;
    }
    renderSessions(await window.pork.authSessions());
    await renderCompanionDevices();
    // Claude control (2026-11-15) loads its own card only here.
    window.ChimeraModuleLoader?.ensureForPage('claude-control').then(() => window.renderClaudeControl?.()).catch(() => {});
    return;
  }
  if (!window.pork.backupReplicationStatus || !window.pork.authSessions) {
    $('operations-replication-status').innerHTML = '<p class="hint">Session and replication management are available only in server mode.</p>';
    return;
  }
  const [replication, monitoring, token, sessions] = await Promise.all([
    window.pork.backupReplicationStatus(), window.pork.monitoringSnapshot(), window.pork.monitoringTokenStatus(), window.pork.authSessions(),
  ]);
  renderReplicationStatus(replication);
  renderMonitoring(monitoring);
  $('operations-monitoring-token-state').textContent = token.configured
    ? window.t('operations.monitoring.tokenActive', 'Metrics token active · endpoint /metrics')
    : window.t('operations.monitoring.tokenDisabled', 'Metrics disabled until a token is created');
  renderSessions(sessions);
}

async function loadOperations({ background = false } = {}) {
  const [status, storage, snapshots, compatibility, topology] = await Promise.all([
    requireServerCommand('operationsStatus')(),
    window.pork.storageStatus().catch(() => null),
    window.pork.recoveryList().catch(() => []),
    window.pork.compatibilityGet().catch(() => ({ profile: {}, checks: [] })),
    window.pork.consoleStorageTopology?.().catch(() => null) || Promise.resolve(null),
  ]);
  renderOperationsAutomation(status);
  renderOperationsStorage(storage);
  renderOperationsRecovery(snapshots);
  renderOperationsCompatibility(compatibility);
  renderStorageTopology(topology);
  ensureOperationsCapacityPanel();
  _operationsLoaded = true;
  if (!background) $('operations-health').title = window.tf('operations.status.updated', 'Updated {time}', {
    time: chimeraTime(),
  });
}

async function loadOperationsShadowMount() {
  const result = await window.pork.shadowMountStatus();
  const config = result.files?.['shadowmount-config'] || {};
  const manual = result.files?.['shadowmount-manual'] || {};
  $('operations-shadow-config').value = config.text || '';
  $('operations-shadow-manual').value = manual.text || '';
  for (const [element, file] of [[$('operations-shadow-config-state'), config], [$('operations-shadow-manual-state'), manual]]) {
    element.textContent = file.ok ? 'Loaded' : 'Unavailable';
    element.className = `badge ${file.ok ? 'badge-green' : 'badge-red'}`;
    element.title = file.error || '';
  }
  renderOperationsShadowMountModel(result.model || { summary: {}, entries: [], unknownStatusLines: [] });
  renderOperationsShadowPreflight(result.preflight);
}

function renderOperationsShadowPreflight(preflight) {
  const target = $('operations-shadow-preflight');
  if (!target) return;
  if (!preflight) {
    target.innerHTML = '<strong>Configuration preflight unavailable</strong><p>Load a reachable config.ini or run the check again while saving.</p>';
    return;
  }
  const counts = preflight.counts || {};
  const headline = !preflight.ok ? 'Save blocked' : preflight.requiresRiskConfirmation ? 'Explicit risk confirmation required' : 'Preflight passed';
  const findings = (preflight.findings || []).map(item => `<li><strong>${escHtml(item.severity)}</strong>${item.line ? ` · line ${Number(item.line)}` : ''}${item.key ? ` · ${escHtml(item.key)}` : ''}: ${escHtml(item.message)}</li>`).join('');
  target.innerHTML = `<strong>${escHtml(headline)}</strong><p>${Number(counts.invalid || 0)} invalid · ${Number(counts.critical || 0)} critical · ${countOf(Number(counts.warning || 0), 'warning')} · ${countOf(Number(counts.unknown || 0), 'unknown future key')}</p>${findings ? `<ul>${findings}</ul>` : '<p>No safety issues in the recognized configuration.</p>'}`;
}

function renderOperationsShadowMountModel(model) {
  const summary = model.summary || {};
  const entries = model.entries || [];
  const statusBadge = $('operations-shadow-status-state');
  statusBadge.textContent = summary.invalid || summary.unknownStatusLines ? 'review needed' : `${summary.installed || 0} installed`;
  statusBadge.className = `badge ${summary.invalid || summary.unknownStatusLines ? 'badge-yellow' : 'badge-green'}`;
  $('operations-shadow-summary').innerHTML = [
    ['Active sources', summary.active || 0],
    ['Installed', summary.installed || 0],
    ['Pending', summary.pending || 0],
    ['Deleted', summary.deleted || 0],
    ['Experimental', summary.experimental || 0],
    ['Library matches', summary.libraryMatches || 0],
  ].map(([label, value]) => `<div class="operations-metric"><strong>${escHtml(value)}</strong><span>${escHtml(label)}</span></div>`).join('');

  const stateLabel = { installed: 'Installed', pending: 'Pending', deleted: 'Deleted', invalid: 'Invalid' };
  const supportLabel = { recommended: 'Recommended', compatibility: 'Compatibility', experimental: 'Experimental', normal: 'Folder', unknown: 'Unknown' };
  const rows = entries.map(entry => `<article class="operations-detail-row shadowmount-entry ${entry.warnings?.length ? 'has-warning' : ''}">
    <div><strong>${escHtml(entry.titleName || entry.titleId || entry.sourceName || 'Unknown source')}</strong><span>${escHtml(entry.titleId || 'no title ID')} · ${escHtml(entry.format?.label || 'Unknown')} · ${escHtml(supportLabel[entry.format?.support] || entry.format?.support || 'Unknown')}</span><code>${escHtml(entry.sourcePath)}</code>${entry.warnings?.length ? `<small>${entry.warnings.map(escHtml).join(' ')}</small>` : ''}</div>
    <span class="badge ${entry.state === 'installed' ? 'badge-green' : entry.state === 'deleted' || entry.state === 'invalid' ? 'badge-red' : 'badge-yellow'}">${escHtml(stateLabel[entry.state] || entry.state)}</span>
  </article>`);
  if (model.unknownStatusLines?.length) rows.push(`<article class="operations-detail-row has-warning"><div><strong>${countOf(model.unknownStatusLines.length, 'unknown status line')}</strong><span>Preserved because the upstream format was not recognized.</span><code>${escHtml(model.unknownStatusLines.map(item => `line ${item.line}: ${item.text}`).join('\n'))}</code></div><span class="badge badge-yellow">Raw</span></article>`);
  $('operations-shadow-entries').innerHTML = rows.length ? rows.join('') : '<p class="hint">manual.lst and manual.status do not contain game sources yet.</p>';
}

async function loadOperationsPackages() {
  const result = await window.pork.packagesStatus();
  $('operations-package-services').innerHTML = (result.services || []).map(service => `<div class="operations-service"><span class="operations-service-dot ${service.reachable ? 'online' : ''}"></span><div><strong>${escHtml(service.label)}</strong><span>Port ${service.port}${service.error ? ` · ${escHtml(service.error)}` : ''}</span></div><b>${service.reachable ? 'Online' : 'Offline'}</b></div>`).join('');
  return result;
}

function showOperationsJson(element, value) {
  element.hidden = false;
  element.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function klogFilters() {
  return { severity: $('operations-klog-severity').value, search: $('operations-klog-search').value.trim(), limit: 200 };
}

function renderKlogStatus(status) {
  const badge = $('operations-klog-state');
  badge.textContent = status.running ? status.connected ? 'Capture active' : 'Connecting…' : 'Stopped';
  badge.className = `badge ${status.running ? status.connected ? 'badge-green' : 'badge-yellow' : ''}`;
  $('operations-klog-start').disabled = status.running || !status.available;
  $('operations-klog-stop').disabled = !status.running;
  const service = $('operations-klog-port');
  if (!service.dataset.initialized || status.running) {
    service.value = String(status.running ? status.port : status.configuredPort || 3232);
    service.dataset.initialized = 'true';
  }
  service.disabled = status.running;
  $('operations-klog-summary').innerHTML = [
    ['Port', status.port || 3232], ['Status', status.reason || 'unknown'], ['Lines', status.lines || 0],
    ['Received', operationsBytes(status.bytes)], ['Write contract', status.zeroWriteContract ? '0 bytes' : 'unknown'], ['Payload started', status.payloadLaunchAttempted ? 'yes' : 'no'],
  ].map(([label, value]) => `<div class="operations-metric"><strong>${escHtml(value)}</strong><span>${escHtml(label)}</span></div>`).join('');
}

function renderKlogEntries(result) {
  $('operations-klog-list').innerHTML = (result.entries || []).map(entry => `<div class="operations-run">
    <div><strong>${escHtml(entry.severity.toUpperCase())}</strong><span>${operationsDate(entry.time)}</span></div>
    ${operationsStatusBadge(entry.severity === 'error' ? 'failed' : entry.severity === 'warn' ? 'warning' : 'completed')}
    <span>${escHtml(String(entry.sessionId || '').slice(0, 8))}</span>
    <span class="operations-run-message" title="${escHtml(entry.line)}">${escHtml(entry.line)}</span>
  </div>`).join('') || '<p class="hint">No kernel log records match these filters.</p>';
}

async function loadKlog() {
  const [status, result] = await Promise.all([window.pork.klogStatus(), window.pork.klogQuery(klogFilters())]);
  renderKlogStatus(status);
  renderKlogEntries(result);
}

document.querySelectorAll('.operations-tab').forEach(button => button.addEventListener('click', async () => {
  const tab = button.dataset.operationsTab;
  document.querySelectorAll('.operations-tab').forEach(item => item.classList.toggle('active', item === button));
  document.querySelectorAll('.operations-panel').forEach(panel => {
    const active = panel.dataset.operationsPanel === tab;
    panel.classList.toggle('active', active);
    panel.hidden = !active;
  });
  try {
    if (tab === 'shadowmount') await loadOperationsShadowMount();
    if (tab === 'storage') await loadStorageTopology();
    if (tab === 'packages') await loadOperationsPackages();
    if (tab === 'reliability') await loadOperationsReliability();
    if (tab === 'audit') await loadOperationsAudit();
    if (tab === 'diagnostics') await loadKlog();
  } catch (error) { toastError(error); }
}));

$('operations-refresh')?.addEventListener('click', event => operationsAction('refresh', event.currentTarget, () => loadOperations()).catch(toastError));

$('operations-task-list')?.addEventListener('click', async event => {
  const row = event.target.closest('.operations-task');
  if (!row) return;
  const taskId = row.dataset.taskId;
  try {
    if (event.target.closest('.operations-task-run')) {
      await operationsAction(`run-${taskId}`, event.target.closest('button'), () => window.pork.operationsRunTask(taskId));
      showToast(t('ops.taskDone'), 'ok');
      await loadOperations();
    }
  } catch (error) { toastError(error); }
});

// A schedule saves itself as soon as it changes; there is no Save button per task.
$('operations-task-list')?.addEventListener('change', async event => {
  const row = event.target.closest('.operations-task');
  if (!row || !event.target.matches('.operations-task-enabled, .operations-task-interval, .operations-task-window')) return;
  const taskId = row.dataset.taskId;
  const [windowStart = '', windowEnd = ''] = row.querySelector('.operations-task-window').value.trim().split('-');
  try {
    await operationsAction(`save-${taskId}`, null, () => window.pork.operationsConfigureTask(taskId, {
      enabled: row.querySelector('.operations-task-enabled').checked,
      intervalMinutes: Number(row.querySelector('.operations-task-interval').value),
      windowStart, windowEnd,
    }));
    showToast(t('ops.scheduleSaved'), 'ok');
    await loadOperations();
  } catch (error) { toastError(error); await loadOperations().catch(() => {}); }
});

$('operations-storage-run')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try {
    const report = await operationsAction('storage', actionTarget, () => window.pork.storageAudit());
    renderOperationsStorage(report);
    showToast(t('ops.storageAudited'), 'ok');
  } catch (error) { toastError(error); }
});

$('operations-storage-topology-refresh')?.addEventListener('click', event => operationsAction('storage-topology', event.currentTarget, loadStorageTopology).catch(toastError));

$('operations-recovery-create')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  const label = await showPrompt(t('ops.rpName'), t('ops.rpDefault'));
  if (label == null) return;
  try {
    await operationsAction('recovery-create', actionTarget, () => window.pork.recoveryCreate({ label, includeRemote: true }));
    renderOperationsRecovery(await window.pork.recoveryList());
    showToast(t('ops.rpSaved'), 'ok');
  } catch (error) { toastError(error); }
});

$('operations-recovery-import')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try {
    const result = await operationsAction('recovery-import', actionTarget, () => window.pork.recoveryImport());
    if (!result) return;
    renderOperationsRecovery(await window.pork.recoveryList());
    showToast(tf('ops.rpImported', '', { id: result.id }), 'ok', 9000);
  } catch (error) { toastError(error, 10000); }
});

$('operations-recovery-list')?.addEventListener('click', async event => {
  const row = event.target.closest('.operations-recovery-item');
  if (!row) return;
  const id = row.dataset.snapshotId;
  try {
    if (event.target.closest('.operations-recovery-verify')) {
      const verified = await operationsAction(`verify-${id}`, event.target.closest('button'), () => window.pork.recoveryVerify(id));
      showToast(tf('ops.rpVerified', '', { count: verified.files.length, integrity: verified.integrity }), 'ok');
    }
    if (event.target.closest('.operations-recovery-export')) await operationsAction(`export-${id}`, event.target.closest('button'), () => window.pork.recoveryExport(id));
    if (event.target.closest('.operations-recovery-restore-console')) {
      const preview = await window.pork.recoveryRestorePreview(id);
      const changed = (preview.remote || []).filter(item => item.readable && !item.same);
      if (!changed.length) { showToast(window.t('operations.restoreConsoleSame'), 'ok'); return; }
      const summary = changed.map(item => `${item.label}: +${item.linesAdded}/-${item.linesRemoved}`).join('\n');
      if (!await showExactConfirmation(`${window.t('operations.restoreConsoleConfirm')}\n${summary}`, 'RESTORE')) return;
      await operationsAction(`restore-${id}`, event.target.closest('button'), () => window.pork.recoveryRestore(id, true, { parts: [], remoteIds: changed.map(item => item.id) }));
      showToast(window.t('operations.restoreConsoleDone'), 'ok');
    }
    if (event.target.closest('.operations-recovery-restore')) {
      if (!await showExactConfirmation(t('ops.rpRestoreConfirm'), 'RESTORE')) return;
      await operationsAction(`restore-${id}`, event.target.closest('button'), () => window.pork.recoveryRestore(id, true));
      showToast(t('ops.rpRestored'), 'ok', 8000);
      await loadOperations();
    }
    if (event.target.closest('.operations-recovery-delete')) {
      if (!await showExactConfirmation(t('ops.rpDeleteConfirm'), 'DELETE')) return;
      await operationsAction(`delete-${id}`, event.target.closest('button'), () => window.pork.recoveryDelete(id));
      renderOperationsRecovery(await window.pork.recoveryList());
    }
  } catch (error) { toastError(error); }
});

$('operations-replication-refresh')?.addEventListener('click', event => operationsAction('replication-refresh', event.currentTarget, loadOperationsReliability).catch(toastError));
$('operations-replication-run')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  const includeGameBackups = $('operations-replication-games').checked;
  const warning = includeGameBackups ? `\n\n${t('ops.replGamesWarning')}` : '';
  if (!await showConfirm(t('ops.replConfirm') + warning)) return;
  try {
    const label = `Manual replication ${chimeraDateTime()}`;
    await operationsAction('replication-run', actionTarget, () => window.pork.backupReplicationRun({ includeGameBackups, label }));
    await loadOperationsReliability();
    showToast(t('ops.replDone'), 'ok', 8000);
  } catch (error) { toastError(error, 10000); }
});
$('operations-replication-list')?.addEventListener('click', async event => {
  const row = event.target.closest('[data-replication-id]');
  if (!row) return;
  try {
    const button = event.target.closest('button');
    if (button?.classList.contains('operations-replication-verify')) {
      await operationsAction(`replication-verify-${row.dataset.replicationId}`, button, () => window.pork.backupReplicationVerify(row.dataset.replicationId));
      showToast(t('ops.replVerified'), 'ok');
    } else if (button?.classList.contains('operations-replication-drill')) {
      if (!await showConfirm(t('ops.drillConfirm'))) return;
      const result = await operationsAction(`replication-drill-${row.dataset.replicationId}`, button, () => window.pork.backupReplicationRestoreDrill(row.dataset.replicationId));
      showToast(tf('ops.drillDone', '', { count: result.files }), 'ok', 8000);
    } else return;
    await loadOperationsReliability();
  } catch (error) { toastError(error, 10000); }
});
$('operations-replication-retention')?.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const preview = await operationsAction('replication-retention', event.submitter, () => window.pork.backupReplicationRetentionSave({ enabled: $('operations-replication-retention-enabled').checked, maxSnapshots: Number($('operations-replication-retention-count').value), maxAgeDays: Number($('operations-replication-retention-days').value) }));
    showToast(tf('ops.retentionSaved', '', { count: preview.removable?.length || 0 }), 'ok', 9000);
    await loadOperationsReliability();
  } catch (error) { toastError(error); }
});
$('operations-monitoring-refresh')?.addEventListener('click', event => operationsAction('monitoring-refresh', event.currentTarget, async () => renderMonitoring(await window.pork.monitoringSnapshot())).catch(toastError));
$('operations-monitoring-token')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  if (!await showConfirm(t('ops.tokenConfirm'))) return;
  try {
    const result = await operationsAction('metrics-token', actionTarget, () => window.pork.monitoringTokenRotate());
    $('operations-monitoring-token-state').textContent = t('ops.tokenActive');
    showOperationsJson($('operations-monitoring-token-output'), `Endpoint: ${location.origin}${result.endpoint}\nAuthorization: Bearer ${result.token}\n\n${t('ops.tokenOnce')}`);
  } catch (error) { toastError(error); }
});
$('operations-sessions-refresh')?.addEventListener('click', event => operationsAction('sessions-refresh', event.currentTarget, async () => renderSessions(await window.pork.authSessions())).catch(toastError));
$('operations-session-list')?.addEventListener('click', async event => {
  const row = event.target.closest('[data-session-id]');
  if (!row || !event.target.closest('.operations-session-revoke') || !await showExactConfirmation(t('ops.sessionRevokeConfirm'), 'REVOKE')) return;
  try {
    const result = await window.pork.authSessionRevoke(row.dataset.sessionId);
    if (result.current) { location.replace('/server-login.html'); return; }
    renderSessions(await window.pork.authSessions());
    showToast(t('ops.sessionRevoked'), 'ok');
  } catch (error) { toastError(error); }
});
$('operations-password-form')?.addEventListener('submit', async event => { const actionTarget = event.currentTarget;
  event.preventDefault();
  const currentPassword = $('operations-password-current').value;
  const newPassword = $('operations-password-new').value;
  if (newPassword !== $('operations-password-repeat').value) { showToast(t('ops.pwMismatch'), 'error'); return; }
  if (!await showConfirm(t('ops.pwConfirm'))) return;
  try {
    const result = await operationsAction('password-change', event.submitter, () => window.pork.authPasswordChange(currentPassword, newPassword));
    actionTarget.reset();
    showToast(tf('ops.pwChanged', '', { count: result.otherSessionsRevoked }), 'ok', 8000);
    renderSessions(await window.pork.authSessions());
  } catch (error) { toastError(error); }
});

$('operations-profile-save')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try {
    const result = await operationsAction('profile', actionTarget, () => window.pork.compatibilitySet({
      firmware: $('operations-profile-firmware').value,
      hen: $('operations-profile-hen').value,
      henVersion: $('operations-profile-hen-version').value,
      kstuffVersion: $('operations-profile-kstuff').value,
      loader: $('operations-profile-loader').value,
      notes: $('operations-profile-notes').value,
    }));
    renderOperationsCompatibility(result);
    showToast('PS5 profile saved.', 'ok');
  } catch (error) { toastError(error); }
});

$('operations-shadow-reload')?.addEventListener('click', event => operationsAction('shadow-load', event.currentTarget, loadOperationsShadowMount).catch(toastError));
$('operations-shadow-propose')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try {
    const proposal = await operationsAction('shadow-proposal', actionTarget, () => window.pork.shadowMountProposal());
    $('operations-shadow-manual').value = proposal.proposedManual;
    $('operations-shadow-preflight').innerHTML = `<strong>Library proposal · ${countOf(proposal.additions.length, 'addition')}</strong><p>${proposal.unchanged.length} unchanged · ${proposal.unresolved.length} unresolved. Nothing was written to the PS5.</p>${proposal.unresolved.length ? `<ul>${proposal.unresolved.slice(0, 20).map(item => `<li>${escHtml(item.gameId)} · ${escHtml(item.reason)}</li>`).join('')}</ul>` : ''}`;
    showToast(proposal.additions.length ? 'ShadowMount proposal loaded for review; save is still separate.' : 'No new PS5-visible paths were found.', proposal.unresolved.length ? 'info' : 'ok', 9000);
  } catch (error) { toastError(error, 10000); }
});
$('operations-shadow-save')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try {
    const config = $('operations-shadow-config').value;
    const manual = $('operations-shadow-manual').value;
    const preflight = await operationsAction('shadow-preflight', actionTarget, () => window.pork.shadowMountPreflight(config));
    renderOperationsShadowPreflight(preflight);
    if (!preflight.ok) throw new Error('The configuration contains invalid values. Resolve the preflight findings before saving.');
    let confirmation = null;
    if (preflight.requiresRiskConfirmation) {
      confirmation = await showExactConfirmation('This configuration activates critical ShadowMount options. Review the preflight carefully.', preflight.confirmationPhrase);
      if (!confirmation) return;
    } else if (!await showConfirm('Save the ShadowMount configuration? Chimera makes a restore point first.')) return;
    const result = await operationsAction('shadow-save', actionTarget, () => window.pork.shadowMountSave({ config, manual, confirmation }));
    showToast(`ShadowMount saved. Safety restore point: ${result.snapshotId}`, 'ok', 8000);
    await loadOperationsShadowMount();
  } catch (error) { toastError(error); }
});
$('operations-shadow-logs')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try {
    const result = await operationsAction('shadow-logs', actionTarget, () => window.pork.shadowMountLogs());
    if (!result.ok) throw new Error(result.error);
    showOperationsJson($('operations-shadow-output'), result.text || 'debug.log is empty.');
  } catch (error) { toastError(error); }
});

$('operations-package-probe')?.addEventListener('click', event => operationsAction('package-probe', event.currentTarget, loadOperationsPackages).catch(toastError));
$('operations-package-list')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try { showOperationsJson($('operations-package-output'), await operationsAction('package-list', actionTarget, () => window.pork.packagesList())); }
  catch (error) { toastError(error); }
});
$('operations-package-progress')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try { showOperationsJson($('operations-package-output'), await operationsAction('package-progress', actionTarget, () => window.pork.packagesProgress())); }
  catch (error) { toastError(error); }
});
$('operations-package-install')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  const url = $('operations-package-url').value.trim();
  if (!url || !await showConfirm(`Send this HTTPS URL to etaHEN DPI?\n\n${url}`)) return;
  try {
    const result = await operationsAction('package-install', actionTarget, () => window.pork.packagesInstallUrl(url));
    showOperationsJson($('operations-package-output'), result);
    showToast('Package URL sent to etaHEN DPI.', 'ok');
  } catch (error) { toastError(error); }
});

$('operations-diagnostics-run')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try {
    const result = await operationsAction('diagnostics', actionTarget, () => window.pork.diagnosticsSummary());
    const services = result.packages?.services || [];
    const build = result.chimera?.build || {};
    $('operations-diagnostics-summary').innerHTML = [
      ['Chimera', result.chimera?.version || '—'],
      ['Build', build.id || 'development'],
      ['Revision', String(build.revision || 'development').slice(0, 12)],
      ['Built', build.builtAt ? operationsDate(build.builtAt) : '—'],
      ['Uptime', `${Math.round(Number(result.chimera?.uptimeSeconds || 0) / 60)} min.`],
      ['FTP', result.ps5?.ftpConnected ? 'Connected' : result.ps5?.ftpReconnectAvailable ? 'Reconnect available' : 'Not connected'],
      ['PS5 services', `${services.filter(item => item.reachable).length}/${services.length} online`],
    ].map(([label, value]) => `<div class="operations-metric"><strong>${escHtml(value)}</strong><span>${escHtml(label)}</span></div>`).join('');
    showOperationsJson($('operations-diagnostics-log'), result.recentLogs || []);
  } catch (error) { toastError(error); }
});
$('operations-diagnostics-preview')?.addEventListener('click', event => operationsAction('diagnostics-preview', event.currentTarget, () => window.pork.bugReportPreview()).then(result => {
  const box = $('operations-diagnostics-preview-text');
  box.value = result.text;
  box.hidden = false;
  box.focus();
}).catch(toastError));
$('operations-diagnostics-export')?.addEventListener('click', event => operationsAction('diagnostics-export', event.currentTarget, () => window.pork.diagnosticsExport()).then(() => showToast(window.t('operations.diagnostics.bundleReady', 'Bug report downloaded. Chimera did not send it anywhere.'), 'ok')).catch(toastError));

$('operations-audit-filter')?.addEventListener('submit', event => {
  event.preventDefault();
  operationsAction('audit-filter', event.submitter, loadOperationsAudit).catch(toastError);
});
$('operations-audit-refresh')?.addEventListener('click', event => operationsAction('audit-refresh', event.currentTarget, loadOperationsAudit).catch(toastError));
$('operations-audit-export')?.addEventListener('click', event => operationsAction('audit-export', event.currentTarget, () => window.pork.auditExport(operationsAuditFilters())).then(() => showToast('Gefilterde auditexport aangemaakt.', 'ok')).catch(toastError));

$('operations-klog-start')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try {
    const status = await operationsAction('klog-start', actionTarget, () => window.pork.klogStart({ port: Number($('operations-klog-port').value), durationSeconds: Number($('operations-klog-duration').value) }));
    renderKlogStatus(status);
    showToast('Passive capture started; Chimera writes nothing to the PS5.', 'ok');
  } catch (error) { toastError(error); }
});
$('operations-klog-stop')?.addEventListener('click', async event => { const actionTarget = event.currentTarget;
  try {
    renderKlogStatus(await operationsAction('klog-stop', actionTarget, () => window.pork.klogStop()));
    await loadKlog();
  } catch (error) { toastError(error); }
});
$('operations-klog-refresh')?.addEventListener('click', event => operationsAction('klog-refresh', event.currentTarget, loadKlog).catch(toastError));
$('operations-klog-export')?.addEventListener('click', event => operationsAction('klog-export', event.currentTarget, () => window.pork.klogExport(klogFilters())).then(() => showToast('Geschoonde kernellogexport aangemaakt.', 'ok')).catch(toastError));

window.pork?.on?.('operations:task-update', () => {
  if (document.querySelector('#page-operations.active')) loadOperations().catch(() => {});
});
window.pork?.on?.('klog:status', status => renderKlogStatus(status));
window.addEventListener('chimera:language-changed', () => {
  if (!document.querySelector('#page-operations.active [data-operations-panel="storage"]:not([hidden])')) return;
  renderOperationsStorage(_operationsStorageReport);
  if (_operationsStorageTopology) renderStorageTopology(_operationsStorageTopology);
});

function ensureOperationsCapacityPanel() {
 const anchor=$('operations-storage-topology');
 if($('operations-capacity-panel')||!anchor||typeof window.pork.refreshStorageInventory!=='function')return;
 const tr=(key,fallback)=>window.t('storage.capacity.'+key,fallback);
 const node=(parent,tag,text,className)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;if(className)el.className=className;parent.append(el);return el;};
 const panel=document.createElement('details');panel.id='operations-capacity-panel';panel.className='ecosystem-raw-config';
 const summary=node(panel,'summary'),toolbar=node(panel,'div',null,'operations-inline-actions'),refresh=node(toolbar,'button',null,'btn btn-sm');refresh.type='button';
 const overview=node(panel,'p',null,'hint'),message=node(panel,'p',null,'hint'),list=node(panel,'div',null,'ecosystem-update-list');message.setAttribute('role','status');message.setAttribute('aria-live','polite');
 anchor.after(panel);
 let sequence=0,working=false,packet=null;const expanded=new Set(),historyCache=new Map();
 const title=()=>{summary.textContent=tr('title','Storage space');refresh.textContent=working?tr('loading','Checking storage…'):tr('refresh','Refresh local free space');};
 const disclosure=(parent,label,key)=>{const details=node(parent,'details',null,'ecosystem-raw-config');node(details,'summary',label);details.open=expanded.has(key);details.addEventListener('toggle',()=>{if(details.open)expanded.add(key);else expanded.delete(key);});return details;};
 async function run(button,action){if(working)return;working=true;panel.setAttribute('aria-busy','true');for(const b of panel.querySelectorAll('button'))b.disabled=true;title();message.textContent=tr('loading','Checking storage…');try{await action();}catch(error){message.textContent=(String(error.code||'').startsWith('STORAGE_RECONCILIATION')?tr('recoveryBlocked','Safe release could not be verified. The space stays reserved; no files were changed.')+' ':'')+plainTransportError(error.message);}finally{working=false;panel.setAttribute('aria-busy','false');for(const b of panel.querySelectorAll('button'))b.disabled=false;title();if(button&&!button.isConnected)(button.id&&$(button.id)||refresh).focus();}}
 const button=(parent,label,action)=>{const b=node(parent,'button',label,'btn btn-sm');b.type='button';b.disabled=working;b.addEventListener('click',()=>{void run(b,action);});return b;};
 function renderHistory(parent,volume,device,items){
  parent.replaceChildren();node(parent,'p',device.displayName+' · '+volume.stableVolumeKey,'hint');
  if(!items.length){node(parent,'p',tr('historyEmpty','No capacity observations have been recorded yet.'),'hint');return;}
  const wrapper=node(parent,'div',null,'table-wrap');wrapper.setAttribute('tabindex','0');wrapper.setAttribute('role','region');wrapper.setAttribute('aria-label',tr('historyCaption','Most recent capacity observations'));const table=node(wrapper,'table');node(table,'caption',tr('historyCaption','Most recent capacity observations'));
  const head=node(node(table,'thead'),'tr');for(const label of [tr('observed','Observed'),tr('stateLabel','Status'),tr('freeLabel','Free space'),tr('sourceLabel','Source')]){const cell=node(head,'th',label);cell.setAttribute('scope','col');}
  const body=node(table,'tbody');for(const item of items){const row=node(body,'tr');for(const value of [operationsDate(item.observedAt),tr('state.'+item.availabilityState,item.availabilityState),item.freeBytes==null?tr('unknown','Free space unknown'):operationsBytes(item.freeBytes),item.source])node(row,'td',value);}
 }
 function render(){
  if(!packet)return;title();list.replaceChildren();const {inventory,reservations}=packet,volumes=(inventory.devices||[]).flatMap(device=>(device.volumes||[]).map(volume=>({device,volume}))),attention=volumes.filter(({volume})=>volume.availabilityState!=='available'||volume.freeBytes==null||volume.freeBytes===0).length,held=(reservations.items||[]).filter(item=>item.state==='expired').length;
  overview.textContent=volumes.length+' '+tr('volumeCount','volumes')+' · '+attention+' '+tr('needsAttention','need attention')+' · '+reservations.outstandingCount+' '+tr('reservationCount','space reservations');
  if(!volumes.length)node(list,'p',tr('empty','No local storage volumes are registered yet. Add or scan a library location first.'),'hint');
  for(const {device,volume}of volumes){
   const card=node(list,'section',null,'ecosystem-service-row'),info=node(card,'div');node(info,'strong',device.displayName+' · '+volume.stableVolumeKey);
   node(info,'p',(volume.freeBytes==null?tr('unknown','Free space unknown'):operationsBytes(volume.freeBytes)+' '+tr('free','free'))+' · '+tr('state.'+volume.availabilityState,volume.availabilityState),'hint');
   if(volume.availabilityState!=='available')node(info,'p',tr('reconnect','Check that this storage volume is connected and accessible, then refresh.'),'hint');
   if(volume.freeBytes===0)node(info,'p',tr('full','No free space remains. Free up space here before starting another job.'),'hint');
   const details=disclosure(info,tr('history','Capacity history'),'volume:'+volume.id),content=node(details,'div');
   if(historyCache.has(volume.id))renderHistory(content,volume,device,historyCache.get(volume.id));
   const loadHistory=async()=>{const ticket=sequence;const history=await window.pork.storageVolumeHistory({volumeId:volume.id,limit:12});if(ticket!==sequence)return;historyCache.set(volume.id,history.items||[]);render();message.textContent=tr('historyLoaded','Capacity history loaded.');};
   button(details,tr('loadHistory','Load latest history'),loadHistory).id='operations-capacity-history-'+volume.id;
   details.addEventListener('toggle',()=>{if(details.open&&!historyCache.has(volume.id)&&!working)void run(null,loadHistory);});
  }
  if(!reservations.outstandingCount)node(list,'p',tr('noReservations','No space is currently reserved by Chimera.'),'hint');
  else{
   node(list,'p',tr('reservationHelp','Running jobs reserve space until they finish. Expired reservations stay held until safe release is verified.'),'hint');
   for(const item of reservations.items||[]){const card=node(list,'section',null,'ecosystem-service-row'),info=node(card,'div');node(info,'strong',item.purpose==='game-folder-publication'?tr('publication','Save package to game folder'):tr('build','Create package'));node(info,'p',operationsBytes(item.requiredBytes)+' · '+tr('state.'+item.state,item.state),'hint');
    const details=disclosure(info,tr('details','Details'),'reservation:'+item.id);node(details,'p',tr('observed','Observed')+': '+operationsDate(item.requestedAt),'hint');node(details,'p',tr('scope','Observed filesystem capacity; physical disk identity may remain unproven.'),'hint');node(details,'code',item.ownerId);
    if(item.state==='expired')button(info,tr('review','Check whether space can be released'),async()=>{const plan=await window.pork.storageReservationRecoveryPlan({id:item.id});if(typeof showExactConfirmation!=='function')throw new Error(tr('confirmationUnavailable','Exact confirmation is unavailable.'));const hint=tr('recoveryHint','Release only after independently verified producer inactivity. No files are moved or deleted.')+' '+operationsBytes(plan.requiredBytes);const confirmation=await showExactConfirmation(hint,plan.requiredConfirmation);if(!confirmation){message.textContent=tr('cancelled','Review cancelled. The space stays reserved.');return;}await window.pork.storageReservationRecover({id:item.id,planToken:plan.planToken,confirmation});await read();message.textContent=tr('released','Reservation released. Existing files were kept.');});
   }
  }
  if(held)node(list,'p',tr('held','Expired reservations are retained for safety. Review each one before releasing its budget.'),'hint');
 }
 async function read(){const ticket=++sequence;const [inventory,reservations]=await Promise.all([window.pork.listStorageInventory({scope:'server'}),window.pork.storageReservations({outstandingOnly:true,limit:256})]);if(ticket!==sequence)return;packet={inventory,reservations};render();message.textContent='';}
 refresh.addEventListener('click',()=>{void run(refresh,async()=>{await window.pork.refreshStorageInventory({scope:'server'});historyCache.clear();await read();message.textContent=tr('checked','Storage checked. Unknown or disconnected volumes still need attention.');});});
 panel.addEventListener('toggle',()=>{if(panel.open&&!packet)void run(refresh,read);});
 window.addEventListener('chimera:language-changed',()=>{title();render();message.textContent=working?tr('loading','Checking storage…'):'';});title();
}
