(function () {
  'use strict';
  const authCard = document.querySelector('#auth-card');
  const loginForm = document.querySelector('#login-form');
  const setupForm = document.querySelector('#setup-form');
  const message = document.querySelector('#message');
  const langButtons = [...document.querySelectorAll('[data-auth-lang]')];

  const copy = JSON.parse(document.querySelector('#auth-copy').content.textContent);

  let totpRequired = false;
  let lang = /^nl(?:-|$)/i.test(navigator.language || '') ? 'nl' : 'en';
  try {
    const saved = localStorage.getItem('chimera.authLang');
    if (saved === 'en' || saved === 'nl') lang = saved;
  } catch (_) {}

  function t(key) { return copy[lang][key]; }

  function applyLanguage(nextLang) {
    lang = nextLang;
    document.documentElement.lang = lang;
    document.title = t('docTitle');
    for (const btn of langButtons) btn.setAttribute('aria-pressed', String(btn.dataset.authLang === lang));
    for (const el of document.querySelectorAll('[data-auth-i18n]')) {
      el.textContent = t(el.dataset.authI18n);
    }
    document.querySelector('[data-auth-i18n-label]').setAttribute('aria-label', t('language'));
    document.querySelector('#intro').textContent = t(setupForm.hidden ? (totpRequired ? 'introLoginTotp' : 'introLogin') : 'introSetup');
    setupForm.elements.language.value = lang;
  }

  function chooseLanguage(language) {
    applyLanguage(language);
    try { localStorage.setItem('chimera.authLang', language); } catch (_) {}
  }
  for (const button of langButtons) button.onclick = () => chooseLanguage(button.dataset.authLang);
  setupForm.elements.language.onchange = event => chooseLanguage(event.target.value);

  function showMessage(text, kind = '') { message.textContent = text; message.className = kind; }
  function showSetupError(error) {
    if (error.message === 'A valid one-time bootstrap token is required.') {
      document.querySelector('#setup-advanced').open = true;
      setupForm.elements.bootstrapToken.focus();
      showMessage(t('bootstrapRequired'), 'error');
      return;
    }
    showMessage(error.message, 'error');
  }
  async function api(url, options = {}) {
    const reqInit = {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    };
    let response;
    try {
      response = await fetch(url, reqInit);
    } catch (firstError) {
      // Android WebView can reject with TypeError: Failed to fetch on a stale HTTP/2 socket
      // after switching networks or resuming from background; retry once on a fresh connection.
      await new Promise(resolve => setTimeout(resolve, 350));
      response = await fetch(url, reqInit);
    }
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (_) { data = {}; }
    if (!response.ok || data.ok === false) throw new Error(data.error || t('requestFailed'));
    return data;
  }
  const values = form => Object.fromEntries(new FormData(form));
  const post = (url, data, token) => api(url, {
    method: 'POST', body: JSON.stringify(data),
    headers: token == null ? {} : { 'X-Chimera-Bootstrap-Token': token },
  });

  applyLanguage(lang);

  async function initialize() {
    const auth = await api('/api/auth/status');
    if (auth.authenticated) { location.replace('/'); return; }
    const status = await api('/api/setup/status');
    if (status.configured) {
      loginForm.hidden = false;
      totpRequired = Boolean(auth.totpRequired);
      document.querySelector('#totp-row').hidden = !totpRequired;
      loginForm.elements.totpCode.required = totpRequired;
      applyLanguage(lang);
      return;
    }
    authCard.classList.add('is-setup');
    setupForm.hidden = false;
    applyLanguage(lang);
    document.querySelector('#data-status').textContent = `Data root: ${status.dataRoot} — ${status.volumes.filter(v => v.writable).length}/${status.volumes.length} volumes writable.`;
    const roots = document.querySelector('#roots');
    for (const volume of status.volumes) {
      const label = document.createElement('label'); label.className = 'check';
      const input = document.createElement('input'); input.type = 'checkbox'; input.name = 'allowedRoots'; input.value = volume.path; input.checked = true; input.disabled = !volume.writable;
      label.append(input, document.createTextNode(` ${volume.path} ${volume.writable ? '' : '(read-only)'}`)); roots.append(label);
    }
    document.querySelector('#capabilities').textContent = Object.entries(status.capabilities.features).map(([name, feature]) => `${name}: ${feature.available ? 'available' : `unavailable — ${feature.reason}`}`).join('\n');
  }

  loginForm.addEventListener('submit', async event => {
    event.preventDefault(); showMessage(t('signingIn'));
    try { await post('/api/auth/login', { ...values(loginForm), remember: loginForm.elements.remember.checked }); location.replace('/'); }
    catch (error) { showMessage(error.message, 'error'); }
  });
  document.querySelector('#test-ftp').addEventListener('click', async () => {
    const data = values(setupForm); if (!data.ftpHost) { showMessage(t('enterHostFirst'), 'error'); return; }
    showMessage(t('testingConnection'));
    try { await post('/api/setup/test-ftp', { host: data.ftpHost, port: data.ftpPort, user: data.ftpUser, password: data.ftpPassword }, data.bootstrapToken); showMessage(t('connectionSuccess'), 'success'); }
    catch (error) { showSetupError(error); }
  });
  setupForm.addEventListener('submit', async event => {
    event.preventDefault(); showMessage(t('savingSetup')); const data = values(setupForm);
    data.allowedRoots = [...setupForm.querySelectorAll('input[name="allowedRoots"]:checked:not(:disabled)')].map(input => input.value);
    data.safetyConfirmed = setupForm.elements.safetyConfirmed.checked;
    try { await post('/api/setup', data, data.bootstrapToken); location.replace('/'); }
    catch (error) { showSetupError(error); }
  });
  initialize().catch(error => showMessage(error.message, 'error'));
})();
