
window.chimeraI18nReady = new Promise(resolve => {
  window.chimeraResolveI18nReady = resolve;
});

const I18N_ATTRIBUTES = '[data-i18n],[data-i18n-placeholder],[data-i18n-title],[data-i18n-aria-label]';

window.i18n = {
  current: 'en',
  strings: {},
  _observer: null,

  /** Translate a key. Falls back to `fallback` if provided, then the key itself. */
  t(key, fallback) {
    const v = this.strings[key];
    if (v !== undefined) return v;
    return fallback !== undefined ? fallback : key;
  },

  // Translates [data-i18n*] elements under root; keys without a translation keep their text.
  apply(root = document) {
    document.documentElement.lang = this.current || 'en';
    const select = selector => [
      ...(root.matches?.(selector) ? [root] : []),
      ...(root.querySelectorAll?.(selector) || []),
    ];
    select('[data-i18n]').forEach(el => {
      const val = this.strings[el.dataset.i18n];
      if (val !== undefined) el.textContent = val;
    });
    select('[data-i18n-placeholder]').forEach(el => {
      const val = this.strings[el.dataset.i18nPlaceholder];
      if (val !== undefined) el.placeholder = val;
    });
    select('[data-i18n-title]').forEach(el => {
      const val = this.strings[el.dataset.i18nTitle];
      if (val !== undefined) el.title = val;
    });
    select('[data-i18n-aria-label]').forEach(el => {
      const val = this.strings[el.dataset.i18nAriaLabel];
      if (val !== undefined) el.setAttribute('aria-label', val);
    });
    if (!this._observer && document.body) {
      this._observer = new MutationObserver(records => {
        const pending = this._pendingRoots ||= new Set();
        for (const record of records) for (const node of record.addedNodes) {
          if (node.nodeType !== 1 || !(node.matches(I18N_ATTRIBUTES) || node.querySelector(I18N_ATTRIBUTES))) continue;
          if (pending.size >= 64) { pending.clear(); pending.add(document.body); break; }
          pending.add(node);
        }
        if (!pending.size || this._flushScheduled) return;
        this._flushScheduled = true;
        queueMicrotask(() => {
          this._flushScheduled = false; const roots = [...pending]; pending.clear();
          for (const node of roots) if (!roots.some(parent => parent !== node && parent.contains(node))) this.apply(node);
        });
      });
      this._observer.observe(document.body, { childList: true, subtree: true });
    }
  },

  /** Load a language file by code (e.g. "en", "fr", "de") via IPC, then apply. */
  async load(code) {
    code = code || 'en'; const sequence = this._loadSequence = (this._loadSequence || 0) + 1;
    if (!this._englishLoading && !this._english) this._englishLoading = window.pork.langLoad('en').then(data => {
      if (!data?.strings || typeof data.strings !== 'object' || Array.isArray(data.strings)) throw new Error('English translations unavailable');
      this._english = data.strings; return data;
    }).finally(() => { this._englishLoading = null; });
    const englishRequest = this._english ? Promise.resolve({ strings: this._english }) : this._englishLoading;
    try {
      const [english, data] = await Promise.all([englishRequest, code === 'en' ? englishRequest : window.pork.langLoad(code)]);
      if (sequence !== this._loadSequence) return { stale: true };
      if (!data?.strings || typeof data.strings !== 'object' || Array.isArray(data.strings)) throw new Error('Translations unavailable');
      this.strings = { ...english.strings, ...data.strings };
      this.current = data.meta?.code || code;
    } catch (error) {
      if (sequence !== this._loadSequence) return { stale: true };
      if (!Object.keys(this.strings).length) { const fallback = await englishRequest.catch(() => null); if (sequence !== this._loadSequence) return { stale: true }; if (fallback?.strings) { this.strings = { ...fallback.strings }; this.current = 'en'; this.apply(); } }
      console.warn('[i18n] Language load failed; keeping the active language.', error.message);
      window.dispatchEvent(new CustomEvent('chimera:language-error', { detail: { requested: code, active: this.current } }));
      return { ok: false, active: this.current };
    }
    this.apply();
    window.dispatchEvent(new CustomEvent('chimera:language-changed', { detail: { code: this.current } }));
    return { ok: true, active: this.current };

  },
};

window.t = (key, fallback) => window.i18n.t(key, fallback);
// English-only expert texts: "1 file", "2 files".
window.countOf = (count, one) => `${count} ${one}${Number(count) === 1 ? '' : 's'}`;
// A count of exactly 1 uses the key's ".one" form when the catalog has one ("1 update", not "1 updates").
window.tf = (key, fallback, values = {}) => Object.entries(values).reduce(
  (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
  String(values?.count) === '1' && Object.hasOwn(window.i18n.strings || {}, `${key}.one`) ? window.i18n.t(`${key}.one`, fallback) : window.i18n.t(key, fallback),
);
