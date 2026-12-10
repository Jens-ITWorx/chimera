const settingsT = (key, fallback) => typeof window.t === 'function' ? window.t(key, fallback) : fallback;
let settingsVaultSequence=0,settingsVaultState=null;
function renderSettingsVaultStatus(){
 const hint=$('s-ps5-vault-location-state'),state=settingsVaultState;if(!hint||!state)return;
 const open=hint.querySelector('details')?.open===true;hint.replaceChildren();
 const message=document.createElement('p');message.className='hint';message.setAttribute('role','status');message.setAttribute('aria-live','polite');
 const messages={
  'correct-configuration':'correct', 'wait-for-active-jobs':'wait',
  'review-vault-migration':'review', 'restart-to-activate':'activate'
 };message.textContent=settingsT('storage.vault.flow.'+(messages[state.nextStep]||'ready'));hint.append(message);
 const details=document.createElement('details');details.className='ecosystem-raw-config';details.open=open;const summary=document.createElement('summary');summary.textContent=settingsT('storage.vault.flow.details');details.append(summary);
 for(const [label,value]of [['active',state.activeRoot],['saved',state.configuredRoot]]){const row=document.createElement('p');row.className='hint';row.textContent=settingsT('storage.vault.'+label,label)+': '+(value||settingsT('storage.vault.invalid'));details.append(row);}
 if(state.migrationRequired){const note=document.createElement('p');note.className='hint';note.textContent=settingsT('storage.vault.flow.retained');details.append(note);}hint.append(details);
}
async function refreshSettingsVaultStatus(){
 if(typeof window.pork.ps5NativePackageVaultStatus!=='function')return;const input=$('s-ps5-native-package-output');if(!input)return;
 const sequence=++settingsVaultSequence;let hint=$('s-ps5-vault-location-state');if(!hint){hint=document.createElement('div');hint.id='s-ps5-vault-location-state';input.closest('.form-row').after(hint);}hint.setAttribute('aria-busy','true');
 try{const state=await window.pork.ps5NativePackageVaultStatus();if(sequence!==settingsVaultSequence)return;settingsVaultState=state;renderSettingsVaultStatus();}
 catch(error){if(sequence===settingsVaultSequence){settingsVaultState=null;hint.replaceChildren();const message=document.createElement('p');message.className='hint';message.setAttribute('role','status');message.textContent=plainTransportError(error.message);hint.append(message);const retry=document.createElement('button');retry.type='button';retry.className='btn btn-sm';retry.textContent=settingsT('storage.vault.flow.retry');retry.addEventListener('click',()=>{void refreshSettingsVaultStatus();});hint.append(retry);}}
 finally{if(sequence===settingsVaultSequence)hint.setAttribute('aria-busy','false');}
}
window.addEventListener('chimera:language-changed',()=>{renderSettingsVaultStatus();const retry=$('s-ps5-vault-location-state')?.querySelector('button');if(retry)retry.textContent=settingsT('storage.vault.flow.retry');});

function bindSettingsSourceControls() {
  const text = key => window.t(`settings.sources.${key}`);
  const run = async (button, action) => {
    if (button.disabled) return;
    button.disabled = true;
    try { await action(); }
    catch (error) { setStatus(error.message, 'error'); toastError(error); }
    finally { button.disabled = false; }
  };
  $('btn-add-payload-source').addEventListener('click', event => run(event.currentTarget, async () => {
    const name = $('new-source-name').value.trim();
    const url = $('new-source-url').value.trim();
    if (!name || !url) throw new Error(text('required'));
    await window.pork.payloadSourcesAdd(name, url);
    $('new-source-name').value = ''; $('new-source-url').value = '';
    await renderSettingsPayloadSources();
    setStatus(text('added'), 'ok');
  }));
  $('settings-payload-sources').addEventListener('click', async event => {
    const row = event.target.closest('[data-source-id]');
    const button = event.target.closest('.btn-source-remove') || event.target.closest('.source-toggle');
    if (!row || !button) return;
    await run(button, async () => {
      const id = Number(row.dataset.sourceId);
      if (event.target.closest('.btn-source-remove')) {
        const confirmation = await showExactConfirmation(text('remove'), 'VERWIJDER');
        if (!confirmation) return;
        await window.pork.payloadSourcesRemove(id, confirmation);
      } else await window.pork.payloadSourcesToggle(id);
      await renderSettingsPayloadSources();
    });
  });
  $('btn-browse-ftp').addEventListener('click', event => run(event.currentTarget, async () => {
    if (!state.connected) throw new Error(text('connectFirst'));
    await window.ChimeraModuleLoader.ensureForPage('ftp-browser');
    const selected = await openFtpBrowser('/');
    if (!selected || remoteGamePaths.some(item => item.path === selected)) return;
    const label = $('new-remote-label').value.trim() || selected.replace(/\/$/, '').split('/').filter(Boolean).pop() || selected;
    remoteGamePaths = [...remoteGamePaths, { label, path: selected }];
    renderRemoteGamePaths();
    await saveRemoteGamePaths();
    $('new-remote-label').value = ''; $('new-remote-path').value = '';
  }));
  $('btn-browse-cheats-remote').addEventListener('click', event => run(event.currentTarget, async () => {
    const input = $('s-cheats-remote');
    try { await window.ChimeraModuleLoader?.ensureForPage('ftp-browser'); }
    catch { throw new Error(text('folderPickerFailed')); }
    if (typeof openFtpBrowser !== 'function') throw new Error(text('folderPickerFailed'));
    const folder = await openFtpBrowser(input.value.trim() || '/');
    if (!folder) return;
    input.value = folder;
    draftSettingsPatch({ cheatsRemotePath: folder });
  }));
}
bindSettingsSourceControls();

function darkenHex(hex, amount = 0.18, satCap = null) {
  const r = parseInt(hex.slice(1,3), 16) / 255;
  const g = parseInt(hex.slice(3,5), 16) / 255;
  const b = parseInt(hex.slice(5,7), 16) / 255;
  const max = Math.max(r,g,b), min = Math.min(r,g,b);
  let h = 0, s = 0, l = (max+min)/2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d/(2-max-min) : d/(max+min);
    switch(max) {
      case r: h = ((g-b)/d + (g<b?6:0))/6; break;
      case g: h = ((b-r)/d + 2)/6; break;
      case b: h = ((r-g)/d + 4)/6; break;
    }
  }
  l = Math.max(0, l - amount);
  if (satCap !== null) s = Math.min(s, satCap);
  const hue2rgb = (p, q, t) => {
    if (t<0) t+=1; if (t>1) t-=1;
    if (t<1/6) return p+(q-p)*6*t;
    if (t<1/2) return q;
    if (t<2/3) return p+(q-p)*(2/3-t)*6;
    return p;
  };
  const q = l < 0.5 ? l*(1+s) : l+s-l*s;
  const p = 2*l - q;
  const toHex = v => Math.round(hue2rgb(p,q,v)*255).toString(16).padStart(2,'0');
  return `#${toHex(h+1/3)}${toHex(h)}${toHex(h-1/3)}`;
}

// WCAG contrast: any picked colour is nudged until links and the focus ring read on the dark
// background (4.5:1) and white button text reads on the fill (4.5:1).
const channel = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = hex => [1, 3, 5].reduce((sum, at, i) => sum + [0.2126, 0.7152, 0.0722][i] * channel(parseInt(hex.slice(at, at + 2), 16)), 0);
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const mixHex = (hex, toward, t) => '#' + [1, 3, 5].map(at => Math.round(parseInt(hex.slice(at, at + 2), 16) * (1 - t) + toward * t).toString(16).padStart(2, '0')).join('');
function readableAccent(hex, against, toward) {
  for (let t = 0; t <= 1; t += 0.05) { const value = mixHex(hex, toward, t); if (contrast(value, against) >= 4.5) return value; }
  return toward ? '#ffffff' : '#000000';
}

function applyAccent(picked) {
  if (!/^#[0-9a-fA-F]{6}$/.test(picked)) return;
  // --accent = tint (text/borders/focus); --accent-d = fill (buttons); --accent-rgb tracks the fill.
  const hex = readableAccent(picked.toLowerCase(), '#070b14', 255);
  const fill = readableAccent(darkenHex(hex, 0.26, 0.78), '#ffffff', 0);
  const r = parseInt(fill.slice(1,3), 16);
  const g = parseInt(fill.slice(3,5), 16);
  const b = parseInt(fill.slice(5,7), 16);
  const root = document.documentElement;
  root.style.setProperty('--accent',     hex);
  root.style.setProperty('--accent-d',   fill);
  root.style.setProperty('--accent-rgb', `${r}, ${g}, ${b}`);
  const swatch = $('accent-swatch');
  const picker = $('s-accent-color');
  const hexEl  = $('s-accent-hex');
  if (swatch) swatch.style.background = fill;
  if (picker) picker.value = picked;
  if (hexEl)  hexEl.value  = picked.toUpperCase();
}

let settingsTimer   = null;
let remoteGamePaths = [];
let localBackupPaths = [];
let settingsProfileContext = null;
let settingsLoadSequence = 0;

let _userDirty = false;
let _passDirty = false;

function renderConsoleProfiles(packet) {
  const select = $('console-profile-active');
  if (!select) return;
  select.innerHTML = (packet.profiles || []).map(profile => `<option value="${escHtml(profile.id)}">${escHtml(profile.label)} · ${escHtml(profile.host || settingsT('settings.status.hostUnknown'))}${profile.active ? ` · ${settingsT('settings.status.active')}` : ''}</option>`).join('');
  select.value = packet.activeId || '';
  const active = (packet.profiles || []).find(profile => profile.id === packet.activeId);
  $('console-profile-status').textContent = active
    ? `${active.platform} · Remote Play ${active.secrets?.remotePlayKey ? settingsT('settings.status.linked') : settingsT('settings.status.notLinked')} · Sentinel ${active.secrets?.sentinelPairingKey ? settingsT('settings.status.paired') : settingsT('settings.status.notPaired')}`
    : settingsT('settings.status.noActiveProfile');
}

function renderConsoleIdentity(identity) {
  if (!$('settings-identity-profile')) return;
  const unavailable = settingsT('settings.identity.unavailable');
  $('settings-identity-profile').textContent = identity?.profileLabel || unavailable;
  $('settings-identity-local').textContent = identity?.local?.username || unavailable;
  $('settings-identity-account').textContent = identity?.local?.accountIdMasked || unavailable;
  $('settings-identity-psn').textContent = identity?.linkedPsn?.linked && identity.linkedPsn.onlineId ? identity.linkedPsn.onlineId : unavailable;
  const observed = identity?.provenance?.observedAt ? chimeraDateTime(identity.provenance.observedAt) : settingsT('settings.identity.noTimestamp');
  $('settings-identity-evidence').textContent = `${identity?.provenance?.source || 'unknown'} · ${observed}`;
}

async function loadConsoleProfiles() {
  if (!window.pork.consoleProfiles || !$('console-profile-active')) return;
  renderConsoleProfiles(await window.pork.consoleProfiles());
  if (window.pork.consoleIdentity) renderConsoleIdentity(await window.pork.consoleIdentity());
}


async function loadTotpStatus() {
  if (!$('totp-settings-status')) return;
  if (!window.pork.totpStatus) {
    $('totp-settings-status').textContent = settingsT('settings.twoFactor.unavailable');
    $('totp-settings-begin').disabled = true;
    $('totp-settings-disable').hidden = true;
    $('passkey-readiness').innerHTML = `<strong>${escHtml(settingsT('settings.passkeys.preparedTitle'))}</strong><p>${escHtml(settingsT('settings.passkeys.runtimeUnavailable'))}</p>`;
    return;
  }
  let status;
  try {
    status = await Promise.race([
      window.pork.totpStatus(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(settingsT('settings.twoFactor.timeout', 'Status check timed out'))), 3500)),
    ]);
  } catch (error) {
    $('totp-settings-status').textContent = settingsT('settings.twoFactor.unavailable', 'Temporarily unavailable');
    $('totp-settings-status').title = error.message;
    $('totp-settings-begin').disabled = true;
    return;
  }
  $('totp-settings-begin').disabled = false;
  $('totp-settings-status').textContent = status.enabled
    ? `${settingsT('settings.status.active', 'Active')} · ${status.recoveryCodesRemaining} ${settingsT('settings.twoFactor.codesRemaining')}`
    : status.pending ? settingsT('settings.twoFactor.pending') : settingsT('settings.status.inactive', 'Inactive');
  $('totp-settings-begin').textContent = status.enabled ? settingsT('settings.twoFactor.repair') : settingsT('settings.twoFactor.pair');
  $('totp-settings-disable').hidden = !status.enabled;
  $('passkey-readiness').innerHTML = `<strong>Passkeys: ${status.passkeys?.available ? settingsT('settings.status.available') : settingsT('settings.passkeys.prepared')}</strong><p>${escHtml(status.passkeys?.reason || settingsT('settings.status.none'))}</p>`;
}

async function loadGenericNotificationStatus() {
  if (!window.pork.genericNotificationStatus || !$('generic-notification-status')) return;
  const status = await window.pork.genericNotificationStatus();
  $('generic-notification-enabled').checked = status.enabled;
  $('generic-notification-endpoint').value = '';
  $('generic-notification-endpoint').placeholder = status.endpointConfigured ? `${settingsT('settings.notifications.configuredFor')} ${status.endpointHost}; ${settingsT('settings.notifications.leaveBlank')}` : 'https://notify.example/chimera';
  $('generic-notification-token').value = '';
  $('generic-notification-cooldown').value = status.cooldownMinutes || 60;
  $('generic-notification-rules').innerHTML = (status.availableRules || []).map(rule => {
    const policy = status.rulePolicies?.[rule] || {};
    return `<div><label class="ecosystem-check"><input type="checkbox" data-notification-rule="${escHtml(rule)}" ${status.rules?.includes(rule) ? 'checked' : ''}> ${escHtml(settingsT(`settings.notifications.rule.${rule}`, rule.replace(/-/g, ' ')))}</label><details><summary>${escHtml(settingsT('settings.notifications.policy'))}</summary><label>${escHtml(settingsT('settings.notifications.ruleCooldown'))}<input type="number" min="5" max="1440" data-notification-cooldown="${escHtml(rule)}" value="${Number.isSafeInteger(policy.cooldownMinutes) ? policy.cooldownMinutes : ''}"></label><label>${escHtml(settingsT('settings.notifications.minimumSeverity'))}<select data-notification-severity="${escHtml(rule)}">${['info','warning','critical'].map(value => `<option value="${value}"${(policy.minimumSeverity || 'info') === value ? ' selected' : ''}>${escHtml(settingsT('settings.notifications.severity.' + value,value))}</option>`).join('')}</select></label><label>${escHtml(settingsT('settings.notifications.escalateAfter'))}<input type="number" min="0" max="20" data-notification-escalation="${escHtml(rule)}" value="${Number(policy.escalateAfter || 0)}"></label></details></div>`;
  }).join('');
  $('generic-notification-status').textContent = `${status.format} · endpoint ${status.endpointConfigured ? status.endpointHost : settingsT('settings.status.notConfigured')} · bearer ${status.bearerConfigured ? settingsT('settings.status.encrypted') : settingsT('settings.status.notConfigured')}`;
  let history = $('generic-notification-history');
  if (!history) { history = document.createElement('details'); history.id = 'generic-notification-history'; $('generic-notification-status').after(history); }
  history.innerHTML = '<summary>' + escHtml(settingsT('settings.notifications.history')) + '</summary><ul>' + (status.deliveryHistory || []).slice(0,10).map(item => '<li>' + escHtml(chimeraDateTime(item.at)) + ' · ' + escHtml(settingsT('settings.notifications.delivery.' + item.state,item.state)) + ' · ' + escHtml(item.endpointHost || '') + '</li>').join('') + '</ul>';

}

function renderConsoleComparison(packet) {
  const target = $('console-profiles-comparison');
  target.hidden = false;
  target.innerHTML = `<div class="ecosystem-update-list">${(packet.profiles || []).map(profile => `<div class="ecosystem-service-row"><div><strong>${profile.active ? '● ' : ''}${escHtml(profile.label)}</strong><span>${escHtml(profile.host)} · firmware ${escHtml(profile.firmware)} · ${escHtml(profile.hen)} ${escHtml(profile.henVersion)}</span></div><span class="hint">Remote Play ${profile.pairing?.remotePlay ? settingsT('settings.status.linked') : settingsT('settings.status.notLinked')} · Sentinel ${profile.pairing?.sentinel ? settingsT('settings.status.paired') : settingsT('settings.status.notPaired')} · ${settingsT('settings.status.storage')} ${escHtml(profile.storage?.status || 'unknown')}</span></div>`).join('')}</div>`;
}

$('console-profile-activate')?.addEventListener('click', async event => {
  const button = event.currentTarget;
  const id = $('console-profile-active').value;
  button.disabled = true;
  try {
    const saved = await commitSettingsSave();
    if (saved === false) return;
    settingsLoadSequence++;
    const result = await window.pork.consoleProfileActivate(id);
    window.dispatchEvent(new CustomEvent('chimera:console-profile-changed', { detail: { profileId: id } }));
    renderConsoleProfiles(result);
    await loadSettings();
    showToast(window.t?.('set.profileActivated'), 'ok', 7000);
  } catch (error) { toastError(error); }
  finally { button.disabled = false; }
});

$('console-profile-new')?.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const result = await window.pork.consoleProfileSave({ label: $('console-profile-new-label').value.trim(), host: $('console-profile-new-host').value.trim(), makeActive: false });
    renderConsoleProfiles(result);
    event.target.reset();
    showToast(settingsT('settings.consoleProfiles.added'), 'ok');
  } catch (error) { toastError(error); }
});

$('console-profiles-compare')?.addEventListener('click', async event => {
  try { renderConsoleComparison(await window.pork.consoleProfilesCompare()); }
  catch (error) { toastError(error); }
});


$('totp-settings-begin')?.addEventListener('click', async event => {
  if (!await showConfirm(t('set.totpPairConfirm'))) return;
  try {
    const enrollment = await window.pork.totpBegin(); const output = $('totp-settings-output'); output.hidden = false; output.textContent = `${t('set.totpSecret')} ${enrollment.secret}\n\n${t('set.totpUri')}\n${enrollment.uri}`;
    const code = await showPrompt(t('set.totpCodePrompt')); if (code == null) return;
    const confirmed = await window.pork.totpConfirm(code); output.textContent = `${t('set.totpRecovery')}\n\n${confirmed.recoveryCodes.join('\n')}`;
    await loadTotpStatus(); showToast(t('set.totpActive'), 'ok', 8000);
  } catch (error) { toastError(error, 10000); }
});

$('totp-settings-disable')?.addEventListener('click', async () => {
  const code = await showPrompt(t('set.totpDisablePrompt')); if (code == null) return;
  if (!await showExactConfirmation(t('set.totpDisableConfirm'), 'UITSCHAKELEN')) return;
  try { await window.pork.totpDisable(code); $('totp-settings-output').hidden = true; await loadTotpStatus(); showToast(t('set.totpDisabled'), 'ok'); }
  catch (error) { toastError(error); }
});

$('generic-notification-form')?.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const token = $('generic-notification-token').value;
    const endpoint = $('generic-notification-endpoint').value.trim();
    const rules = [...document.querySelectorAll('[data-notification-rule]:checked')].map(input => input.dataset.notificationRule);
    const rulePolicies = Object.fromEntries([...document.querySelectorAll('[data-notification-cooldown]')].map(input => { const rule = input.dataset.notificationCooldown; return [rule,{ cooldownMinutes: input.value === '' ? null : Number(input.value), minimumSeverity: document.querySelector('[data-notification-severity="' + rule + '"]').value, escalateAfter: Number(document.querySelector('[data-notification-escalation="' + rule + '"]').value) }]; }));
    await window.pork.genericNotificationSave({ rulePolicies, enabled: $('generic-notification-enabled').checked, rules, cooldownMinutes: Number($('generic-notification-cooldown').value), ...(endpoint ? { endpoint } : {}), ...(token ? { bearerToken: token } : {}) });
    await loadGenericNotificationStatus(); showToast(t('set.webhookSaved'), 'ok');
  } catch (error) { toastError(error); }
});

$('generic-notification-test')?.addEventListener('click', async event => {
  try { await window.pork.genericNotificationTest(); showToast(t('set.webhookTested'), 'ok'); }
  catch (error) { toastError(error); }
});

$('settings-automation-analyze')?.addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const [sources, protection] = await Promise.all([window.pork.automationSourcesAnalyze(), window.pork.automationProtectionStatus()]);
    $('settings-automation-analysis').innerHTML = `
      <div class="ecosystem-metrics">
        <div class="operations-metric"><strong>${sources.roots.length}</strong><span>roots inspected</span></div>
        <div class="operations-metric"><strong>${sources.recommendations.length}</strong><span>high-confidence suggestions</span></div>
        <div class="operations-metric"><strong>${protection.saveVault.eligible ? 'Ready' : 'Setup'}</strong><span>Save Vault</span></div>
      </div>
      ${(sources.roots || []).map(item => `<div class="ecosystem-service-row"><div><strong>${escHtml(item.root)}</strong><span>${escHtml(item.classification)} · ${escHtml(item.confidence)} confidence · ${item.writable ? 'writable' : 'read-only/unavailable'}</span></div><span class="badge">${escHtml(item.exists ? 'inspected' : item.error || 'missing')}</span></div>`).join('')}
      <p class="hint">No configuration changes were applied. Enable Save Vault, replication and restore drills from Settings → Automation after reviewing their targets.</p>`;
  } catch (error) { toastError(error); }
  finally { button.disabled = false; }
});

function scheduleSettingsSave() {
  settingsSaveFeedback('pending');
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(commitSettingsSave, 600);
}

let settingsSaveChain = Promise.resolve();
let settingsSaveRevision = 0;
let settingsDraft = {};
let settingsPending = 0;
let settingsProfileStale = false;
const settingsFields = new Map();
const settingsFailures = new Set();

function draftSettingsPatch(patch) {
  Object.assign(settingsDraft, patch);
  const revision = ++settingsSaveRevision;
  for (const key of Object.keys(patch)) settingsFields.set(key, revision);
  scheduleSettingsSave();
}

function saveSettingsPatch(patch, onSaved, connection = false) {
  const profile = settingsProfileContext && { ...settingsProfileContext };
  const revision = ++settingsSaveRevision;
  const keys = Object.keys(patch);
  const relevant = key => settingsFields.get(key) === revision;
  for (const key of keys) settingsFields.set(key, revision);
  for (const failed of settingsFailures) {
    if (!failed.keys.some(failed.relevant)) settingsFailures.delete(failed);
  }
  const entry = { patch, profile, keys, relevant, onSaved, connection };
  settingsPending++;
  settingsSaveFeedback('pending');
  settingsSaveChain = settingsSaveChain.then(async () => {
    let result = false;
    try {
      await window.pork.setSettings({ ...patch, ...(profile ? { consoleProfileContext: profile } : {}) });
      result = true;
    } catch (error) {
      if (error.code === 'CONNECTION_CHANGE_CANCELS_JOBS') result = { refused: error.message };
      else if (keys.some(relevant)) {
        settingsFailures.add(entry);
        if (error.code === 'CONSOLE_PROFILE_CONTEXT_STALE') settingsProfileStale = true;
      }
    }
    if (result === true && keys.every(relevant)) {
      try { await onSaved?.(revision); } catch (error) { toastError(error); }
    }
    settingsPending--;
    settingsSaveFeedback(settingsProfileStale ? 'profileChanged' : settingsPending || Object.keys(settingsDraft).length ? 'pending' : settingsFailures.size ? 'error' : result === true ? 'saved' : 'ready');
    return result;
  });
  return settingsSaveChain;
}

async function retrySettingsPatches() {
  for (const entry of [...settingsFailures]) {
    const profile = settingsProfileContext;
    if (entry.profile?.id !== profile?.id || entry.profile?.revision !== profile?.revision) {
      settingsProfileStale = true;
      settingsSaveFeedback('profileChanged');
      return;
    }
    if (entry.connection) { await saveConnectionDetails(); continue; }
    const keys = entry.keys.filter(entry.relevant);
    if (keys.length) await saveSettingsPatch(Object.fromEntries(keys.map(key => [key, entry.patch[key]])), entry.onSaved);
  }
}

function settingsSaveFeedback(status) {
  const output = $('settings-save-status');
  if (output) {
    output.dataset.state = status === 'profileChanged' ? 'error' : status;
    output.dataset.i18n = `settings.save.${status}`;
    output.textContent = settingsT(output.dataset.i18n, { ready: 'Edits are saved automatically.', pending: 'Saving changes…', saved: 'Changes saved.', error: 'Changes could not be saved.', profileChanged: 'The selected console changed.' }[status]);
  }
  const retry = $('settings-save-retry'); if (retry) {
    retry.hidden = !['error', 'profileChanged'].includes(status); retry.dataset.reload = String(status === 'profileChanged');
    retry.dataset.i18n = status === 'profileChanged' ? 'settings.save.reloadProfile' : 'settings.save.retry';
    retry.textContent = settingsT(retry.dataset.i18n);
  }
}
$('settings-save-retry')?.addEventListener('click', () => {
  if (!settingsProfileStale) return retrySettingsPatches();
  settingsFailures.clear();
  settingsProfileStale = false;
  return loadSettings().catch(toastError);
});

function validPs5Address(value) {
  const host = String(value || '').trim();
  if (!host) return true;
  if (host.length > 253 || /[\s\0/\\]/.test(host)) return false;
  if (host.includes(':')) {
    const parts = host.replace(/^\[|\]$/g, '').replace(/%[a-z0-9._-]+$/i, '').split('::');
    if (parts.length > 2) return false;
    const groups = parts.join(':').split(':').filter(Boolean);
    if (parts.length === 1 ? groups.length !== 8 : groups.length > 7) return false;
    return groups.every(group => /^[0-9a-f]{1,4}$|^[0-9.]{7,15}$/i.test(group));
  }
  if (/^[0-9.]+$/.test(host)) return /^(?:(?:25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])[.]){3}(?:25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])$/.test(host);
  return /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?(?:[.][a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?)*[.]?$/i.test(host);
}

function showPs5AddressState() {
  const field = $('s-host');
  const valid = validPs5Address(field.value);
  field.setAttribute('aria-invalid', String(!valid));
  $('s-host-error').hidden = valid;
  return valid;
}

let connectionSaved = null;
const connectionPortList = value => String(value || '').split(',').map(port => port.trim()).filter(Boolean).join(',');
function rememberSavedConnection(s) {
  connectionSaved = { host: String(s.ftpHost || '').trim(), ports: connectionPortList(s.ftpPorts?.length ? s.ftpPorts.join() : '1337,2121,21'), user: String(s.ftpUser || '').trim() };
}
function connectionDraftChanged() {
  if (!connectionSaved) return false;
  return $('s-host').value.trim() !== connectionSaved.host || connectionPortList($('s-ports').value) !== connectionSaved.ports
    || $('s-user').value.trim() !== connectionSaved.user || _passDirty;
}
function connectionDraftEdited() {
  const changed = connectionDraftChanged();
  $('s-connection-draft').hidden = !changed;
  $('s-connect').hidden = changed;
  showPs5AddressState();
}
function bindConnectionDraftFields() {
  for (const name of ['host', 'ports', 'user', 'pass']) ['s', 'd'].forEach((side, index) => $(`${side}-${name}`).addEventListener('input', event => {
    $(`${'sd'[1 - index]}-${name}`).value = event.target.value;
    if (name === 'user') _userDirty = true;
    else if (name === 'pass') _passDirty = true;
    connectionDraftEdited();
  }));
}
let connectionSaving = null;
function saveConnectionDetails() {
  return connectionSaving ||= saveConnectionDraft().finally(() => { connectionSaving = null; });
}
async function saveConnectionDraft() {
  if (!showPs5AddressState()) {
    setStatus(settingsT('settings.ps5AddressInvalid'), 'error');
    return false;
  }
  const desktopJobs = window.pork.isWebMode ? [] : ((await window.pork.transferState?.())?.jobs || []).filter(job => job.status === 'active').map(job => job.label);
  if (desktopJobs.length && !await showConfirm(window.tf('settings.connectionCancelsJobs', '', { jobs: desktopJobs.join(', ') }))) return false;
  let saved = await commitSettingsSave({ connection: true });
  if (saved?.refused) {
    if (!await showConfirm(saved.refused)) return false;
    saved = await commitSettingsSave({ connection: true, cancelRunningJobs: true });
  }
  if (saved !== true) return false;
  $('s-pass').value = ''; $('d-pass').value = '';
  connectionDraftEdited();
  if (!window.pork.isWebMode && state.connected) await window.pork.ftpDisconnect();
  return true;
}

async function commitSettingsSave(options = {}) {
  clearTimeout(settingsTimer); settingsTimer = null;
  if (Object.keys(settingsDraft).length) {
    const patch = settingsDraft;
    settingsDraft = {};
    void saveSettingsPatch(patch);
  }
  if (options.connection !== true) { await settingsSaveChain; return !settingsFailures.size; }
  if (!showPs5AddressState()) return false;
  const payload = { ftpHost: $('s-host').value.trim(), ftpPorts: connectionPortList($('s-ports').value).split(',').filter(Boolean) };
  if (_userDirty) payload.ftpUser = $('s-user').value.trim();
  if (_passDirty) payload.ftpPass = $('s-pass').value;
  if (options.cancelRunningJobs === true) payload.confirmCancelRunningJobs = true;
  return saveSettingsPatch(payload, revision => {
    rememberSavedConnection({ ...payload, ftpUser: payload.ftpUser ?? connectionSaved?.user });
    if (revision !== settingsSaveRevision) return;
    if (payload.ftpUser !== undefined && $('s-user').value.trim() === payload.ftpUser) _userDirty = false;
    if (payload.ftpPass !== undefined && $('s-pass').value === payload.ftpPass) _passDirty = false;
  }, true);
}

async function loadSettings() {
  const sequence = ++settingsLoadSequence, revision = settingsSaveRevision;
  const s = await window.pork.getSettings();
  if (sequence !== settingsLoadSequence || revision !== settingsSaveRevision || settingsPending || settingsFailures.size || Object.keys(settingsDraft).length) return;
  const keepConnectionDraft = settingsProfileContext?.id === s.consoleProfileContext?.id && connectionDraftChanged();
  settingsProfileContext = s.consoleProfileContext || null;
  settingsSaveRevision++;
  settingsSaveFeedback('ready');
  void refreshLangDropdown(window.i18n.current).catch(toastError);
  rememberSavedConnection(s);
  if (!keepConnectionDraft) {
    _userDirty = false; _passDirty = false;
    $('s-user').value = s.ftpUser || ''; $('s-pass').value = ''; $('d-pass').value = '';
    $('s-host').value  = s.ftpHost  || '';
    $('s-ports').value = (s.ftpPorts && s.ftpPorts.length) ? s.ftpPorts.join(', ') : '1337, 2121, 21';
    $('d-host').value = $('s-host').value; $('d-ports').value = $('s-ports').value;
  }
  connectionDraftEdited();
  localBackupPaths = s.backupPaths || (s.backupPath ? [s.backupPath] : []);
  renderLocalBackupPaths();
  $('s-payload-local').value  = s.payloadLocalPath  || '';
  $('s-payload-remote').value = s.payloadRemotePath || '/data/payloads/';
  $('s-cheats-remote').value   = s.cheatsRemotePath  || '/data/etaHEN/cheats/';
  $('s-discord-webhook').value = '';
  $('s-discord-webhook').placeholder = s.discordWebhookConfigured ? 'Stored securely — enter to replace' : 'https://discord.com/api/webhooks/...';
  $('s-media-discord-notify').checked = s.mediaPsNotifyEnabled !== false; // default true
  $('media-discord-psn-detail').hidden = s.mediaPsNotifyEnabled === false;
  $('s-media-psn-download').checked = s.mediaPsNotifyDiscordDownload !== false;
  $('s-media-psn-convert').checked  = s.mediaPsNotifyDiscordConvert  !== false;
  $('s-media-psn-upload').checked   = s.mediaPsNotifyDiscordUpload   !== false;
  $('s-media-psn-done').checked     = s.mediaPsNotifyDiscordDone     !== false;
  $('s-media-psn-error').checked    = s.mediaPsNotifyDiscordError    !== false;
  $('s-auto-connect').checked = s.autoConnect === true;
  _timeFormat = s.timeFormat || '12h';
  $('s-time-format').value = _timeFormat;
  if ($('s-interface-density')) $('s-interface-density').value = applyDensity(s.interfaceDensity);
  // The former defaults (lilac, and violet on desktop) count as the default: they move to blue.
  applyAccent(!s.accentColor || ['#CBBAFF', '#BB86FC'].includes(String(s.accentColor).toUpperCase()) ? '#6AA8FF' : s.accentColor);
  remoteGamePaths = s.remoteGamePaths || [];
  renderRemoteGamePaths();
  await renderSettingsPayloadSources().catch(toastError);

  const modes = window.pork.isWebMode ? ['pfs'] : ['pfs', 'ffpkg', 'exfat'];
  const convMode = modes.includes(s.gameConversionMode) ? s.gameConversionMode : 'pfs';
  if (window.pork.isWebMode) {
    for (const unavailable of ['ffpkg', 'exfat']) {
      // CH-1931: the Windows-only modes are not shown on the server at all; the desktop app keeps them.
      const radio = document.querySelector(`input[name="conv-mode"][value="${unavailable}"]`);
      if (radio) { radio.disabled = true; const card = radio.closest('.radio-card'); if (card) card.hidden = true; }
      const queueButton = document.querySelector(`.conv-mode-btn[data-conv-mode="${unavailable}"]`);
      if (queueButton) { queueButton.disabled = true; queueButton.hidden = true; }
    }
  }
  const modeRadio = document.querySelector(`input[name="conv-mode"][value="${convMode}"]`);
  if (modeRadio) modeRadio.checked = true;
  applyConvModeUI(convMode);

  $('s-conv-ufs2-path').value    = s.ufs2ToolPath    || '';
  $('s-conv-exfat-path').value   = s.osfmountPath || s.exfatToolPath || '';
  $('s-conv-output-dir').value   = s.convOutputDir   || '';
  $('s-conv-temp-dir').value     = s.convTempDir     || '';
  $('s-conv-ftp-upload').checked  = !!s.convFtpUpload;
  $('s-conv-delete-after').checked = !!s.convDeleteAfter;
  $('s-ps4-package-builder').value = s.ps4PackageBuilderPath || '';
  $('s-ps4-package-output').value = s.ps4PackageOutputPath || '';
  window.pork.ps4PackageBuilderStatus().then(status => {
    $('s-ps4-package-status').textContent = status.available ? settingsT('ps4Packages.settings.ready') : settingsT('ps4Packages.settings.blocked');
    $('s-ps4-package-status').className = `badge ${status.available ? 'badge-green' : 'badge-orange'}`;
  }).catch(error => { $('s-ps4-package-status').textContent = plainTransportError(error.message); });
  $('s-ps5-native-package-builder').value = s.ps5NativePackageBuilderPath || '';
  $('s-ps5-native-package-output').value = s.ps5NativePackageOutputPath || '';
  void refreshSettingsVaultStatus();
  let builderKind = $('s-ps5-fpkg-builder');
  if (!builderKind) {
    builderKind = document.createElement('select');
    builderKind.id = 's-ps5-fpkg-builder';
    builderKind.setAttribute('aria-label', settingsT('ps5NativePackages.settings.builderKind'));
    builderKind.innerHTML = [['libprospero', 'LibProsperoPkg bridge'], ['ps5upload-plaintext', settingsT('ps5NativePackages.settings.plaintextBuilder')]]
      .map(([value, label]) => `<option value="${value}">${escHtml(label)}</option>`).join('');
    builderKind.addEventListener('change', async () => {
      if (await saveSettingsPatch({ ps5FpkgBuilder: builderKind.value })) await loadSettings().catch(toastError);
    });
    $('s-ps5-native-package-builder').closest('.form-row').after(builderKind);
  }
  builderKind.value = s.ps5FpkgBuilder || 'libprospero';
  window.pork.ps5NativePackageBuilderStatus().then(status => {
    $('s-ps5-native-package-status').textContent = status.available ? settingsT('ps5NativePackages.settings.ready') : settingsT('ps5NativePackages.settings.blocked');
    $('s-ps5-native-package-status').className = `badge ${status.available ? 'badge-green' : 'badge-orange'}`;
  }).catch(error => { $('s-ps5-native-package-status').textContent = plainTransportError(error.message); });
  $('conv-delete-after-row').hidden = false;
  $('s-conv-delete-after').disabled  = !s.convFtpUpload;
  $('conv-delete-after-row').style.opacity = s.convFtpUpload ? '' : '0.45';

  $('s-conv-psn-enabled').checked  = s.convPsNotifyEnabled !== false;
  $('conv-psn-detail').hidden      = !s.convPsNotifyEnabled;
  $('s-conv-psn-queued').checked   = s.convPsNotifyOnGameQueued  !== false;
  $('s-conv-psn-batch').checked    = s.convPsNotifyOnBatchQueued !== false;
  $('s-conv-psn-copy').checked     = s.convPsNotifyOnCopyStart   !== false;
  $('s-conv-psn-convert').checked  = s.convPsNotifyOnConvertStart!== false;
  $('s-conv-psn-done').checked     = s.convPsNotifyOnJobDone     !== false;

  await refreshConvToolStatus();

  if ($('s-hash-concurrency')) $('s-hash-concurrency').value = s.hashConcurrency || 8;
  if ($('s-webui-port')) $('s-webui-port').value = s.webUiPort || 6967;
  if (window.pork.isWebMode) {
    $('s-webui-enabled').disabled = true;
    $('s-webui-port').disabled = true;
    $('btn-webui-apply').disabled = true;
    $('s-webui-enabled').closest('.toggle-row')?.setAttribute('title', settingsT('settings.serverManagedByUnraid'));
  }
  await refreshWebuiStatus();

  await Promise.all([
    loadConsoleProfiles(),
    loadTotpStatus(),
    loadGenericNotificationStatus(),
  ]);
}

$('s-hash-concurrency')?.addEventListener('input', event => draftSettingsPatch({ hashConcurrency: Number(event.target.value) || 8 }));

async function refreshLangDropdown(selectedCode) {
  const langs   = await window.pork.langList();
  if (langs.length > 1 && !langs.some(language => language.code === selectedCode)) {
    selectedCode = 'en';
    if ((await window.i18n.load('en'))?.ok) await saveSettingsPatch({ language: 'en' });
  }
  const langSel = $('s-language');
  const active = window.i18n.current;
  langSel.innerHTML = langs.map(l => {
    const label = l.source === 'imported' ? `${escHtml(l.name)} ✦` : escHtml(l.name);
    return `<option value="${escHtml(l.code)}"${l.code === active ? ' selected' : ''}>${label}</option>`;
  }).join('');
  return selectedCode;
}

let settingsLanguageSequence = 0;
$('s-language').addEventListener('change', async function() {
  const code = this.value;
  const sequence = ++settingsLanguageSequence;
  const result = await window.i18n.load(code);
  if (sequence !== settingsLanguageSequence) return;
  this.value = window.i18n.current;
  if (!result?.ok) {
    setStatus(t('settings.language.loadFailed'), 'error');
    return;
  }
  const saved = await saveSettingsPatch({ language: code }, async () => {
    await Promise.all([loadConsoleProfiles(), loadTotpStatus(), loadGenericNotificationStatus()]);
    if (sequence === settingsLanguageSequence) setStatus(t('status.languageChanged'), 'ok');
  });
  if (!saved && sequence === settingsLanguageSequence) setStatus(t('settings.language.saveFailed'), 'error');
});

$('s-interface-density')?.addEventListener('change', async function() {
  const interfaceDensity = applyDensity(this.value);
  await saveSettingsPatch({ interfaceDensity });
});

$('btn-import-lang').addEventListener('click', async () => {
  const btn = $('btn-import-lang');
  btn.disabled = true;
  try {
    const res = await window.pork.langImport();
    if (res.canceled) return;
    const currentCode = $('s-language').value;
    await refreshLangDropdown(currentCode);
    setStatus(`${window.t('lang.importDone', 'Language imported')}: ${res.name}`, 'ok');
    if (res.code === currentCode) await window.i18n.load(res.code);
  } catch (e) {
    setStatus(`${window.t('lang.importError', 'Import failed')}: ${e.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
});

$('btn-export-lang').addEventListener('click', async () => {
  const btn = $('btn-export-lang');
  btn.disabled = true;
  try {
    const res = await window.pork.langExportBase();
    if (!res.canceled) setStatus(window.t('lang.exportDone', 'English base file exported.'), 'ok');
  } catch (e) {
    setStatus(`${window.t('lang.exportError', 'Export failed')}: ${e.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
});
bindConnectionDraftFields();


function renderLocalBackupPaths() {
  const cont = $('settings-backup-paths-list');
  if (!cont) return;
  if (!localBackupPaths.length) {
    cont.innerHTML = `<p class="hint" style="margin:6px 0">${escHtml(window.t('settings.backupPaths.empty', 'No folders added yet. Click “+ Add Folder…” to get started.'))}</p>`;
    return;
  }
  cont.innerHTML = localBackupPaths.map((p, i) => `
    <div class="remote-path-row" data-backup-idx="${i}">
      <span class="remote-path-value" title="${escHtml(p)}" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(p)}</span>
      <button class="btn btn-sm btn-backup-path-remove" type="button" style="margin-left:auto;flex-shrink:0" aria-label="${escHtml(`${window.t('btn.remove', 'Remove')}: ${p}`)}" title="${escHtml(window.t('btn.remove', 'Remove'))}">&#10005;</button>
    </div>
  `).join('');
}

function saveLocalBackupPaths() {
  return saveSettingsPatch({
    backupPaths: localBackupPaths,
    backupPath:  localBackupPaths[0] || '',
  });
}

$('settings-backup-paths-list').addEventListener('click', async e => {
  const row = e.target.closest('[data-backup-idx]');
  if (!row || !e.target.closest('.btn-backup-path-remove')) return;
  const idx = Number(row.dataset.backupIdx);
  const ok = await showConfirm(tf('set.sourceRemoveConfirm', '', { path: escHtml(localBackupPaths[idx]) }));
  if (!ok) return;
  localBackupPaths = localBackupPaths.filter((_, i) => i !== idx);
  renderLocalBackupPaths();
  await saveLocalBackupPaths();
});

$('btn-add-backup-path').addEventListener('click', async () => {
  const folder = await window.pork.selectFolder();
  if (!folder) return;
  if (localBackupPaths.includes(folder)) { setStatus(t('set.sourceDuplicate'), 'ok'); return; }
  localBackupPaths = [...localBackupPaths, folder];
  renderLocalBackupPaths();
  await saveLocalBackupPaths();
});

$('btn-browse-payload-local').addEventListener('click', async () => {
  const folder = await window.pork.selectFolder();
  if (!folder) return;
  $('s-payload-local').value = folder;
  await saveSettingsPatch({ payloadLocalPath: folder });
});

for (const [id, key] of [['s-payload-remote', 'payloadRemotePath'], ['s-cheats-remote', 'cheatsRemotePath'], ['s-discord-webhook', 'discordWebhookUrl']]) {
  $(id).addEventListener('input', event => draftSettingsPatch({ [key]: event.target.value.trim() }));
}
$('s-auto-connect').addEventListener('change', event => saveSettingsPatch({ autoConnect: event.target.checked }));

$('s-time-format').addEventListener('change', e => {
  _timeFormat = e.target.value;
  void saveSettingsPatch({ timeFormat: _timeFormat });
  window.dispatchEvent(new Event('chimera:time-format-changed'));
});

$('s-media-discord-notify').addEventListener('change', function() {
  $('media-discord-psn-detail').hidden = !this.checked;
  void saveSettingsPatch({ mediaPsNotifyEnabled: this.checked });
});

[
  ['s-media-psn-download', 'mediaPsNotifyDiscordDownload'],
  ['s-media-psn-convert',  'mediaPsNotifyDiscordConvert'],
  ['s-media-psn-upload',   'mediaPsNotifyDiscordUpload'],
  ['s-media-psn-done',     'mediaPsNotifyDiscordDone'],
  ['s-media-psn-error',    'mediaPsNotifyDiscordError'],
].forEach(([id, key]) => {
  $(id).addEventListener('change', function() {
    void saveSettingsPatch({ [key]: this.checked });
  });
});


function applyConvModeUI(mode) {
  const isPfs   = mode === 'pfs';
  const isFfpkg = mode === 'ffpkg';
  const isExfat = mode === 'exfat';
  const isConv  = !isPfs;

  $('conv-ffpkg-fields').hidden   = !isFfpkg;
  $('conv-exfat-fields').hidden   = !isExfat;
  $('conv-shared-fields').hidden  = !isConv;
  $('conv-notify-fields').hidden  = !isConv;

  const badge = $('conv-queue-mode-badge');
  if (badge) badge.textContent = isPfs ? t('set.rawDumps') : isFfpkg ? 'FFPKG' : isExfat ? 'ExFAT' : 'FFPFSC';
}

async function refreshConvToolStatus() {
  const mode = document.querySelector('input[name="conv-mode"]:checked')?.value || 'pfs';
  if (mode === 'ffpkg') {
    try {
      const info  = await window.pork.convToolInfo();
      const el    = $('s-conv-ufs2-status');
      if (!el) return;
      if (info.toolAvailable) {
        el.textContent = t('set.ufs2Found');
        el.style.color = 'var(--green)';
      } else {
        el.textContent = t(info.toolPath ? 'set.toolMissingAtPath' : 'set.toolNotConfigured');
        el.style.color = 'var(--red)';
      }
    } catch (_) {}
  }
  if (mode === 'exfat') {
    try {
      const info = await window.pork.convExfatToolInfo();
      const el   = $('s-conv-exfat-status');
      if (!el) return;
      if (info.toolAvailable) {
        el.textContent = tf('set.osfFound', '', { path: info.osfmountPath || info.toolPath });
        el.style.color = 'var(--green)';
      } else {
        el.textContent = t('set.osfMissing');
        el.style.color = 'var(--red)';
      }
    } catch (_) {}
  }
}

document.querySelectorAll('input[name="conv-mode"]').forEach(radio => {
  radio.addEventListener('change', async () => {
    const mode = radio.value;
    applyConvModeUI(mode);
    await saveSettingsPatch({ gameConversionMode: mode }, refreshConvToolStatus);
  });
});

document.querySelectorAll('input[name="ufs2-method"]').forEach(radio => {
  radio.addEventListener('change', async () => {
    await saveSettingsPatch({ ufs2Method: radio.value });
  });
});

$('btn-conv-ufs2-pick').addEventListener('click', async () => {
  const info = await window.pork.convToolPick();
  if (!info) return;
  $('s-conv-ufs2-path').value = info.toolPath || '';
  const el = $('s-conv-ufs2-status');
  if (el) {
    el.textContent = t(info.toolAvailable ? 'set.ufs2Found' : 'set.fileMissing');
    el.style.color = info.toolAvailable ? 'var(--green)' : 'var(--red)';
  }
  setStatus(t('set.ufs2PathSaved'), 'ok');
});

$('btn-conv-exfat-pick').addEventListener('click', async () => {
  const info = await window.pork.convExfatToolPick();
  if (!info) return;
  $('s-conv-exfat-path').value = info.toolPath || '';
  await refreshConvToolStatus();
  setStatus(t('set.exfatPathSaved'), 'ok');
});

$('btn-conv-output-pick').addEventListener('click', async () => {
  const p = await window.pork.convPickOutputDir();
  if (!p) return;
  $('s-conv-output-dir').value = p;
  setStatus(t('set.outputSaved'), 'ok');
});

$('btn-conv-temp-pick').addEventListener('click', async () => {
  const p = await window.pork.convPickTempDir();
  if (!p) return;
  $('s-conv-temp-dir').value = p;
  setStatus(t('set.tempSaved'), 'ok');
});

$('s-conv-ftp-upload').addEventListener('change', async function() {
  const ftpEnabled = this.checked;
  $('s-conv-delete-after').disabled  = !ftpEnabled;
  $('conv-delete-after-row').style.opacity = ftpEnabled ? '' : '0.45';
  if (!ftpEnabled) {
    $('s-conv-delete-after').checked = false;
    await saveSettingsPatch({ convFtpUpload: false, convDeleteAfter: false });
  } else {
    await saveSettingsPatch({ convFtpUpload: true });
  }
});

$('s-conv-delete-after').addEventListener('change', async function() {
  await saveSettingsPatch({ convDeleteAfter: this.checked });
});

for (const [prefix, keyPrefix, translation] of [
  ['ps4-package', 'ps4Package', 'ps4Packages.settings.'],
  ['ps5-native-package', 'ps5NativePackage', 'ps5NativePackages.settings.'],
]) {
  for (const [kind, key] of [['builder', 'Builder'], ['output', 'Output']]) {
    $(`btn-${prefix}-${kind}`).addEventListener('click', async () => {
      const folder = await window.pork.selectFolder();
      if (!folder) return;
      $(`s-${prefix}-${kind}`).value = folder;
      await saveSettingsPatch({ [`${keyPrefix}${key}Path`]: folder }, async () => {
        if (kind === 'builder') {
          const status = await window.pork[`${keyPrefix}BuilderStatus`]();
          $(`s-${prefix}-status`).textContent = settingsT(translation + (status.available ? 'ready' : 'blocked'));
        } else {
          if (prefix === 'ps5-native-package') await refreshSettingsVaultStatus();
          showToast(settingsT(translation + 'restart'), 'info');
        }
      });
    });
  }
}
$('s-conv-psn-enabled').addEventListener('change', async function() {
  $('conv-psn-detail').hidden = !this.checked;
  await saveSettingsPatch({ convPsNotifyEnabled: this.checked });
});

[
  ['s-conv-psn-queued',  'convPsNotifyOnGameQueued'],
  ['s-conv-psn-batch',   'convPsNotifyOnBatchQueued'],
  ['s-conv-psn-copy',    'convPsNotifyOnCopyStart'],
  ['s-conv-psn-convert', 'convPsNotifyOnConvertStart'],
  ['s-conv-psn-done',    'convPsNotifyOnJobDone'],
].forEach(([id, key]) => {
  $(id).addEventListener('change', function() {
    void saveSettingsPatch({ [key]: this.checked });
  });
});

$('settings-ftp-presets').addEventListener('click', e => {
  const btn = e.target.closest('[data-add-port]');
  if (!btn) return;
  const port    = btn.dataset.addPort;
  const current = $('s-ports').value.split(',').map(p => p.trim()).filter(Boolean);
  if (!current.includes(port)) {
    current.push(port);
    $('s-ports').value = current.join(', ');
    $('d-ports').value = $('s-ports').value;
    connectionDraftEdited();
  }
});


function renderRemoteGamePaths() {
  const cont = $('settings-remote-paths-list');
  if (!remoteGamePaths.length) {
    cont.innerHTML = `<p class="hint" style="margin:6px 0">${escHtml(window.t('settings.remotePaths.empty', 'No paths configured. Scan will use standard PS5 paths.'))}</p>`;
    return;
  }
  cont.innerHTML = remoteGamePaths.map((p, i) => `
    <div class="remote-path-row" data-idx="${i}">
      <span class="remote-path-label">${escHtml(p.label)}</span>
      <span class="remote-path-value" title="${escHtml(p.path)}">${escHtml(p.path)}</span>
      <button class="btn btn-sm btn-remote-path-remove" type="button" style="margin-left:auto" aria-label="${escHtml(`${window.t('btn.remove', 'Remove')}: ${p.label}`)}" title="${escHtml(window.t('btn.remove', 'Remove'))}">&#10005;</button>
    </div>
  `).join('');
}

function saveRemoteGamePaths() {
  return saveSettingsPatch({ remoteGamePaths });
}

$('btn-add-remote-path').addEventListener('click', async () => {
  const label = $('new-remote-label').value.trim();
  const path  = $('new-remote-path').value.trim();
  if (!path) { setStatus('Enter a remote path', 'error'); return; }
  remoteGamePaths = [...remoteGamePaths, { label: label || path, path }];
  renderRemoteGamePaths();
  await saveRemoteGamePaths();
  $('new-remote-label').value = '';
  $('new-remote-path').value  = '';
});

$('settings-remote-paths-list').addEventListener('click', async e => {
  const row = e.target.closest('[data-idx]');
  if (!row || !e.target.closest('.btn-remote-path-remove')) return;
  const idx = Number(row.dataset.idx);
  const ok = await showConfirm(`Remove "${escHtml(remoteGamePaths[idx]?.label)}" from remote game paths?`);
  if (!ok) return;
  remoteGamePaths = remoteGamePaths.filter((_, i) => i !== idx);
  renderRemoteGamePaths();
  await saveRemoteGamePaths();
});


async function refreshWebuiStatus() {
  try {
    const status = await window.pork.webuiStatus();
    const badge  = $('webui-status-badge');
    const urlRow = $('webui-url-row');
    const urlEl  = $('webui-url');
    const toggle = $('s-webui-enabled');

    if (badge)  badge.hidden  = !status.running;
    if (toggle) toggle.checked = status.running;

    if (urlRow && urlEl) {
      if (status.running) {
        const port = status.port;
        const hosts   = Array.isArray(status.hosts) && status.hosts.length ? status.hosts : ['localhost'];
        const primary = (window.pork.isWebMode && location.hostname)
          ? location.hostname
          : hosts[0];
        const primaryUrl = status.publicOrigin || (window.pork.isWebMode ? location.origin : `http://${primary}:${port}`);
        urlEl.textContent = primaryUrl;
        urlRow.hidden = false;
        const openBtn = $('btn-webui-open');
        const openUrl = status.launchUrl || primaryUrl;
        if (openBtn) openBtn.onclick = () => window.pork.openShell ? window.pork.openShell(openUrl) : window.open(openUrl, '_blank');
      } else {
        urlRow.hidden = true;
      }
    }
  } catch (_) {}
}

$('s-webui-enabled').addEventListener('change', async function () {
  const btn = $('btn-webui-apply');
  const enabled = this.checked;
  if (btn) btn.disabled = true;
  try {
    const patch = enabled ? { webUiEnabled: true, webUiPort: Number($('s-webui-port').value) || 6967 } : { webUiEnabled: false };
    await saveSettingsPatch(patch, async () => {
      const res = await (enabled ? window.pork.webuiStart() : window.pork.webuiStop());
      if (!res.ok) setStatus(res.error, 'error');
      await refreshWebuiStatus();
    });
  } finally {
    if (btn) btn.disabled = false;
  }
});

$('btn-webui-apply').addEventListener('click', async () => {
  const port = Number($('s-webui-port').value) || 6967;
  await saveSettingsPatch({ webUiPort: port }, async () => {
    if ($('s-webui-enabled').checked) {
      await window.pork.webuiStop();
      const res = await window.pork.webuiStart();
      if (!res.ok) setStatus(res.error, 'error');
    }
    await refreshWebuiStatus();
  });
});
