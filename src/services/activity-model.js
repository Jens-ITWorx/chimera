'use strict';
// CH-1934: one read model for all running work, so the Action Center and the Transfers page show the same
// thing in the same words. It only reads the existing job stores; every state machine, gate and command
// stays where it is.
const { L } = require('../core/localized-message');
const { plainError } = require('../core/plain-error');

const percentOf = (done, total) => (Number(total) > 0 ? Math.max(0, Math.min(100, Math.round((Number(done) / Number(total)) * 100))) : null);

function transferItem(job, titleName) {
  const state = { queued: 'queued', active: 'running', retrying: 'waiting', done: 'done', error: 'failed', cancelled: 'cancelled', interrupted: 'interrupted' }[job.status] || 'running';
  const name = titleName(job.gameId) || job.label || L('A transfer', 'Een overdracht');
  const verb = job.type === 'download' ? L('{name} is copied to Chimera', '{name} wordt naar Chimera gekopieerd') : L('{name} is put on your PS5', '{name} wordt op je PS5 gezet');
  return {
    id: `transfer:${job.id}`, sourceId: job.id, kind: 'transfer', gameId: job.gameId || null, name,
    title: verb.replace('{name}', name), state,
    percent: state === 'done' ? 100 : Number.isFinite(job.progress?.percent) ? job.progress.percent : percentOf(job.progress?.transferred, job.progress?.total),
    bytesDone: Number(job.progress?.transferred || 0) || null, bytesTotal: Number(job.progress?.total || 0) || null,
    secondsLeft: state === 'running' && Number.isFinite(job.progress?.secondsLeft) ? job.progress.secondsLeft : null,
    error: ['failed', 'interrupted'].includes(state) ? plainError(job.error || (state === 'interrupted' ? L('Chimera was restarted.', 'Chimera werd herstart.') : '')) : null,
    actions: [...(['failed', 'interrupted'].includes(state) && job.retryable ? [state === 'interrupted' ? 'continue' : 'retry'] : []), ...(job.cancellable !== false && ['queued', 'running', 'waiting'].includes(state) ? ['cancel'] : [])],
    survivesRestart: Boolean(job.retryable),
    restartNote: job.retryable ? L('Continues after a restart when you choose Continue.', 'Gaat na een herstart verder als je Doorgaan kiest.') : L('Does not continue after a restart; start it again.', 'Gaat na een herstart niet verder; start opnieuw.'),
    startedAt: job.startedAt || job.addedAt || null, updatedAt: job.completedAt || job.startedAt || job.addedAt || null, route: 'tools/transfers',
  };
}

const PS5_STATE = {
  analyzing: 'running', queued: 'queued', source_validating: 'running', building: 'running', package_validating: 'running', verifying: 'running',
  registration_pending: 'running', package_ready: 'waiting', package_blocked: 'blocked', artifact_registered: 'done', completed: 'done', failed: 'failed',
  interrupted: 'interrupted', built_unregistered: 'failed', cancelled: 'cancelled',
};
function packageItem(job, kind, titleName) {
  const state = job.status === 'registration_pending' && job.registrationRunning === false ? (job.phase === 'registration_failed' ? 'failed' : 'interrupted')
    : job.analysisQueue?.queued ? 'queued' : PS5_STATE[job.status] || 'running';
  const name = titleName(job.titleId) || job.title || job.titleId || L('A game', 'Een game');
  const total = (job.components || []).reduce((sum, item) => sum + Number(item.size || 0), 0) || null;
  const done = (job.componentProgress || []).reduce((sum, item) => sum + Number(item.bytes || item.writtenBytes || 0), 0) || null;
  const title = state === 'waiting' ? L('{name} is ready to become a .pkg', '{name} is klaar om een .pkg te worden')
    : state === 'blocked' ? L('{name} cannot become a .pkg yet', '{name} kan nog geen .pkg worden')
      : job.status === 'analyzing' ? L('{name} is being checked', '{name} wordt gecontroleerd') : L('A .pkg is made of {name}', 'Er wordt een .pkg gemaakt van {name}');
  return {
    id: `${kind}:${job.id}`, sourceId: job.id, kind, gameId: job.titleId || null, name, title: title.replace('{name}', name), state,
    // Waiting work has no progress yet: no 0% bar (owner, 2026-11-11).
    percent: state === 'done' ? 100 : Number.isFinite(job.analysisProgress?.percent) ? job.analysisProgress.percent : done ? percentOf(done, total) : null,
    // While a folder is checked only the bytes read so far are known, not the total.
    bytesDone: job.status === 'analyzing' ? Number(job.analysisProgress?.bytes || 0) || null : done, bytesTotal: job.status === 'analyzing' ? null : total, secondsLeft: null,
    error: ['failed', 'interrupted'].includes(state) ? plainError(job.error || (state === 'interrupted' ? L('Chimera was restarted.', 'Chimera werd herstart.') : '')) : null,
    actions: ['open'], survivesRestart: true,
    restartNote: L('The job is saved; an interrupted check starts again by itself and a build can be continued.', 'De job is bewaard; een onderbroken controle start vanzelf opnieuw en een build kan verder.'),
    startedAt: job.startedAt || job.createdAt || null, updatedAt: job.completedAt || job.phaseStartedAt || job.createdAt || null, route: 'library/games',
  };
}

function gameUpdateItem(job, titleName) {
  const state = { queued: 'queued', downloading: 'running', verifying: 'running', staging: 'running', completed: 'done', failed: 'failed', interrupted: 'interrupted' }[job.status] || 'running';
  const gameId = job.manifest?.titleId || job.manifest?.gameId || null;
  const name = titleName(gameId) || gameId || L('A game', 'Een game');
  return {
    id: `game-update:${job.id}`, sourceId: job.id, kind: 'game-update', gameId, name,
    title: L('The update for {name} is downloaded', 'De update voor {name} wordt gedownload').replace('{name}', name), state,
    percent: state === 'done' ? 100 : Number.isFinite(job.progress) ? job.progress : null,
    bytesDone: Number(job.bytesDownloaded || 0) || null, bytesTotal: Number(job.manifest?.originalFileSize || 0) || null, secondsLeft: null,
    error: ['failed', 'interrupted'].includes(state) ? plainError(job.error) : null,
    actions: ['open'], survivesRestart: false,
    restartNote: L('Stops on a restart; when you start it again, verified pieces are kept.', 'Stopt bij een herstart; als je opnieuw start, blijven gecontroleerde delen bewaard.'),
    startedAt: job.startedAt || job.createdAt || null, updatedAt: job.completedAt || job.startedAt || job.createdAt || null, route: 'library/updates',
  };
}

// 2026-11-11 owner: an install must keep running in the background and stay findable in the Action
// Center. One PS5 install operation becomes one item with the step it is on, its bytes and time left.
const INSTALL_STEPS = ['check', 'copy', 'verifyCopy', 'install', 'consoleCheck'];
const INSTALL_STATE = {
  queued: 'queued',
  preparing: 'running', staging: 'running', installing: 'running', awaiting_post_scan: 'running',
  installed_observed: 'done', completed: 'done', launch_verified: 'done', launch_preflight_pending: 'running',
  launch_test_pending: 'running', launching: 'running', launch_failed: 'failed',
  interrupted: 'interrupted', blocked: 'blocked', cancelled: 'cancelled', reconciled_absent: 'failed', reconciled_observed: 'failed',
};
function installStep(operation) {
  const component = operation.components?.[operation.currentIndex] || {};
  const phase = operation.status === 'staging' || operation.status === 'installing' ? operation.preparationPhase || component.stagingProgress?.phase || '' : '';
  if (operation.status === 'preparing') return 'check';
  if (['remote_verification', 'provider_preflight', 'target_scan', 'submitting'].includes(phase)) return 'verifyCopy';
  if (operation.status === 'staging') return 'copy';
  if (operation.status === 'installing') return 'install';
  if (operation.status === 'awaiting_post_scan') return 'consoleCheck';
  if (['launch_preflight_pending', 'launch_test_pending', 'launching'].includes(operation.status)) return 'launch';
  return INSTALL_STATE[operation.status] === 'done' ? 'done' : null;
}
function installItem(operation, titleName, rate = () => null) {
  const state = INSTALL_STATE[operation.status] || 'running';
  const name = titleName(operation.titleId) || operation.titleId || L('A game', 'Een game');
  const step = installStep(operation), component = operation.components?.[operation.currentIndex] || {};
  const progress = step === 'copy' || operation.preparationPhase === 'remote_verification' ? component.stagingProgress || {}
    : step === 'verifyCopy' ? component.preparationProgress || {} : {};
  const bytesTotal = Number(progress.total || (step === 'install' ? component.total || component.size : 0) || 0) || null;
  const bytesDone = Number(progress.transferred || (step === 'install' ? component.installedBytes || component.downloaded : 0) || 0) || null;
  const titles = {
    check: L('{name}: getting ready to install', '{name}: installatie wordt voorbereid'),
    copy: L('{name} is copied to your PS5', '{name} wordt naar je PS5 gekopieerd'),
    verifyCopy: L('{name} is checked on your PS5', '{name} wordt op je PS5 nagekeken'),
    install: L('{name} is installed on your PS5', '{name} wordt op je PS5 geïnstalleerd'),
    consoleCheck: L('Chimera checks that {name} is on your PS5', 'Chimera kijkt na of {name} op je PS5 staat'),
    launch: L('Chimera checks whether {name} starts', 'Chimera kijkt na of {name} opstart'),
    done: L('{name} is installed on your PS5', '{name} staat op je PS5'),
  };
  const title = state === 'queued' ? L('{name} is queued for installation', '{name} staat in de installatiewachtrij')
    : state === 'done' ? titles.done : state === 'running' ? titles[step] || titles.check
    : state === 'interrupted' ? L('Installing {name} was interrupted', 'Het installeren van {name} werd onderbroken')
      : operation.status === 'reconciled_observed' ? L('The installation of {name} could not be verified', 'De installatie van {name} kon niet worden bevestigd')
        : operation.status === 'launch_failed' ? L('{name} did not start', '{name} is niet gestart')
        : L('{name} could not be installed', '{name} kon niet worden geïnstalleerd');
  const secondsLeft = state === 'running' && bytesTotal && bytesDone ? rate(operation.id + ':' + step, bytesDone, bytesTotal) : null;
  return {
    id: `ps5-install:${operation.id}`, sourceId: operation.id, kind: 'ps5-install', gameId: operation.titleId || null, packageSetId: operation.packageSetId ?? null, name,
    title: title.replace('{name}', name), state,
    percent: state === 'done' ? 100 : percentOf(bytesDone, bytesTotal),
    bytesDone, bytesTotal, secondsLeft,
    step: INSTALL_STEPS.includes(step) ? { key: step, index: INSTALL_STEPS.indexOf(step), count: INSTALL_STEPS.length } : null,
    error: ['failed', 'interrupted', 'blocked'].includes(state) ? plainError(operation.error?.message || (state === 'interrupted' ? L('Chimera was restarted.', 'Chimera werd herstart.') : '')) : null,
    actions: ['open'], survivesRestart: true,
    recoveryRequired: state === 'interrupted' && (operation.launchOutcome === 'outcome_unknown' || (operation.components || []).some(component => ['intent-recorded', 'outcome-unknown', 'accepted'].includes(component.submission?.state))),
    restartNote: L('The installation is saved; after a restart Chimera checks the PS5 before anything is sent again.', 'De installatie is bewaard; na een herstart kijkt Chimera eerst de PS5 na voordat er iets opnieuw wordt verstuurd.'),
    startedAt: operation.createdAt || null, updatedAt: operation.updatedAt || operation.createdAt || null, route: 'library/games',
  };
}

function taskItem(task) {
  return {
    id: `task:${task.id}`, sourceId: task.id, kind: 'task', gameId: null, name: task.label, title: task.label, state: 'running',
    percent: null, bytesDone: null, bytesTotal: null, secondsLeft: null, error: null, actions: [], survivesRestart: false,
    restartNote: L('Runs again at its next scheduled time after a restart.', 'Draait na een herstart opnieuw op het volgende geplande moment.'),
    startedAt: task.latestRun?.started_at || null, updatedAt: task.latestRun?.started_at || null, route: 'settings/automation',
  };
}

// PatchDL reports a completed download. A later console scan can confirm installation.
function patchDlItem(job, titleName) {
  const state = { queued: 'queued', active: 'running', downloading: 'running', paused: 'waiting', done: 'done', error: 'failed', failed: 'failed' }[job.state] || 'running';
  const name = titleName(job.titleId) || job.name || job.titleId;
  const title = state === 'done'
    ? L('PatchDL downloaded the update for {name}', 'PatchDL heeft de update voor {name} gedownload')
    : state === 'waiting' ? L('The update for {name} is paused', 'De update voor {name} is gepauzeerd')
      : L('PatchDL updates {name} on the PS5', 'PatchDL werkt {name} bij op de PS5');
  return {
    id: `patchdl:${job.consoleKey || ''}:${job.titleId}`, sourceId: job.titleId, kind: 'patchdl', gameId: job.titleId, name, title: title.replace('{name}', name), state,
    percent: Number.isFinite(job.progress) ? job.progress : null, bytesDone: job.bytes || null, bytesTotal: job.totalBytes || null, secondsLeft: null,
    error: state === 'failed' ? L('PatchDL stopped this update. Open Updates to try again.', 'PatchDL stopte deze update. Open Updates om opnieuw te proberen.') : null,
    actions: ['open'], survivesRestart: true,
    restartNote: L('Runs on the PS5; a Chimera restart does not stop it.', 'Loopt op de PS5; een herstart van Chimera stopt hem niet.'),
    startedAt: job.requestedAt || null, updatedAt: job.observedAt || null, route: 'library/updates',
  };
}

const ORDER = { running: 0, waiting: 1, queued: 2, interrupted: 3, failed: 4, blocked: 5, done: 6, cancelled: 7 };
const HISTORY_STATES = new Set(['done', 'failed', 'interrupted', 'blocked']);
const clearableHistory = item => HISTORY_STATES.has(item.state) && !item.recoveryRequired && !item.requiredByQueue;
function historyKey(item) {
  const timestamp = item.kind === 'patchdl' && item.state === 'failed' ? item.startedAt : item.updatedAt;
  return JSON.stringify([item.id, item.state, timestamp]);
}

function createActivityModel({ transfer = null, ps5Packages = null, ps5Installs = null, ps4Packages = null, gameUpdates = null, patchdl = null, operations = null, titleName = () => null, titleIcon = () => null, now = Date.now, loadDismissed, saveDismissed = () => {} } = {}) {
  const activeSnapshots = new Map();
  function readSource(key, project) {
    try {
      const items = project();
      activeSnapshots.set(key, items.filter(item => ['running', 'waiting', 'queued'].includes(item.state) || item.recoveryRequired));
      return items;
    } catch (_) { return activeSnapshots.get(key) || []; }
  }
  const stored = loadDismissed?.();
  let dismissed = new Set(Array.isArray(stored) ? stored : []);
  // Time left from the bytes seen at earlier reads of the same step; nothing is guessed before two reads.
  const samples = new Map();
  const rate = (key, done, total) => {
    const at = now(), previous = samples.get(key);
    if (!previous || done < previous.done) { samples.set(key, { done, at, speed: null }); return null; }
    const seconds = (at - previous.at) / 1000;
    if (seconds < 1) return previous.speed ? Math.round((total - done) / previous.speed) : null;
    const instant = (done - previous.done) / seconds;
    const speed = previous.speed ? previous.speed * 0.7 + instant * 0.3 : instant;
    samples.set(key, { done, at, speed });
    if (samples.size > 64) samples.delete(samples.keys().next().value);
    return speed > 0 ? Math.round((total - done) / speed) : null;
  };
  const name = id => { try { return id ? titleName(String(id).toUpperCase()) : null; } catch (_) { return null; } };
  function readItems(includeDoneSince = 6 * 60 * 60 * 1000) {
    const items = [
      ...readSource('transfer', () => (transfer?.state().jobs || []).map(job => transferItem(job, name))),
      ...readSource('ps5Package', () => (ps5Packages?.list() || []).map(job => ({ item: packageItem(job, 'ps5-package', name), archived: Boolean(job.archivedAt) }))
        .filter(({ item, archived }) => !archived || !HISTORY_STATES.has(item.state)).map(({ item }) => item)),
      ...readSource('ps5Install', () => {
        const installs = ps5Installs?.list() || [];
        const queueBarriers = new Set(installs.filter(operation => operation.status === 'queued').map(operation => operation.queueBlockedBy));
        return installs.map(operation => ({ ...installItem(operation, name, rate), requiredByQueue: queueBarriers.has(operation.id) }))
          .filter(item => item.requiredByQueue || (!clearableHistory(item) && item.step?.key !== 'consoleCheck') || now() - Number(item.updatedAt || 0) < 24 * 60 * 60 * 1000);
      }),
      ...readSource('ps4Package', () => (ps4Packages?.list() || []).map(job => packageItem(job, 'ps4-package', name))),
      ...readSource('gameUpdate', () => (gameUpdates?.listJobs() || []).map(job => gameUpdateItem(job, name))),
      ...readSource('patchdl', () => (patchdl?.listJobs() || []).map(job => patchDlItem(job, name))),
      ...readSource('operations', () => (operations?.status().tasks || []).filter(task => task.running).map(taskItem)),
    ].filter(item => item.state !== 'cancelled' && (item.state !== 'done' || !item.updatedAt || now() - item.updatedAt < includeDoneSince))
      // The game's own artwork, so a card is recognisable at a glance (2026-11-11).
      .map(item => { let iconUrl = null; try { iconUrl = item.gameId ? titleIcon(String(item.gameId).toUpperCase()) || null : null; } catch (_) {} return { ...item, iconUrl }; });
    // 2026-11-11 owner: clean up the Action Center. Games that are only ready to become a .pkg are one
    // line, not one card each; package checks that stopped more than a day ago are history.
    const packageKinds = new Set(['ps5-package', 'ps4-package']), day = 24 * 60 * 60 * 1000;
    const ready = items.filter(item => packageKinds.has(item.kind) && item.state === 'waiting');
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      if (packageKinds.has(item.kind) && (item.state === 'waiting' || (['blocked', 'failed', 'interrupted'].includes(item.state) && item.updatedAt && now() - item.updatedAt > day))) items.splice(index, 1);
    }
    if (ready.length) items.push({ id: 'summary:ready-packages', sourceId: 'ready-packages', kind: 'summary', gameId: null, name: '',
      title: L('{count} games are ready to become a .pkg', '{count} games zijn klaar om een .pkg te worden').replace('{count}', String(ready.length)),
      state: 'waiting', percent: null, bytesDone: null, bytesTotal: null, secondsLeft: null, error: null, actions: ['open'], survivesRestart: true,
      restartNote: '', startedAt: null, updatedAt: Math.max(...ready.map(item => item.updatedAt || 0)) || null, route: 'library/games', filter: 'convertible' });
    items.sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9) || (b.updatedAt || 0) - (a.updatedAt || 0));
    return items;
  }
  function list({ includeDoneSince } = {}) {
    const items = readItems(includeDoneSince).filter(item => !clearableHistory(item) || !dismissed.has(historyKey(item)));
    const count = state => items.filter(item => item.state === state).length;
    return { generatedAt: now(), items: items.slice(0, 100), clearable: items.filter(clearableHistory).length,
      counts: { running: count('running'), waiting: count('waiting'), queued: count('queued'), attention: count('failed') + count('interrupted') + count('blocked'),
        transferInterrupted: items.filter(item => item.kind === 'transfer' && item.state === 'interrupted').length } };
  }
  function clearHistory() {
    const keys = readItems().filter(clearableHistory).map(historyKey);
    const cleared = keys.filter(key => !dismissed.has(key)).length;
    if (cleared) {
      const retained = [...new Set([...dismissed, ...keys])].slice(-5000);
      saveDismissed(retained);
      dismissed = new Set(retained);
    }
    return { cleared };
  }
  return { list, clearHistory };
}

module.exports = { createActivityModel, transferItem, packageItem, gameUpdateItem, patchDlItem, installItem, INSTALL_STEPS };
