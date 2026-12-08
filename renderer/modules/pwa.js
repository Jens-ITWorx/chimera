'use strict';

if ('serviceWorker' in navigator && window.isSecureContext && window.pork?.isWebMode) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/service-worker.js', { scope: '/' }).catch(error => console.warn('[Chimera PWA]', error.message)));
}
