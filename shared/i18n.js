/* Tiny i18n helper. Dictionaries are plain JSON in i18n/<lang>.json; English is the fallback. */
(function (root) {
  const cache = {};
  const LANGS = ['en', 'zh', 'ms'];

  async function fetchLang(l) {
    const r = await fetch(chrome.runtime.getURL('i18n/' + l + '.json'));
    return r.json();
  }
  async function load(lang) {
    if (cache[lang]) return cache[lang];
    if (!cache.en) cache.en = await fetchLang('en');
    if (lang === 'en' || !LANGS.includes(lang)) return cache.en;
    try { cache[lang] = Object.assign({}, cache.en, await fetchLang(lang)); } catch (e) { cache[lang] = cache.en; }
    return cache[lang];
  }
  function fmt(str, params) {
    return String(str).replace(/\{(\w+)\}/g, (m, k) => (params && params[k] != null ? params[k] : m));
  }
  function t(dict, key, params) { return fmt(dict[key] != null ? dict[key] : key, params); }

  // data-i18n="key" sets textContent; data-i18n-attr="aria-label:key;title:key" sets attributes.
  function apply(dict, scope) {
    const el = scope || document;
    el.querySelectorAll('[data-i18n]').forEach((n) => { n.textContent = t(dict, n.dataset.i18n); });
    el.querySelectorAll('[data-i18n-attr]').forEach((n) => {
      n.dataset.i18nAttr.split(';').forEach((pair) => {
        const [attr, key] = pair.split(':');
        if (attr && key) n.setAttribute(attr.trim(), t(dict, key.trim()));
      });
    });
    document.documentElement.lang = dict['lang.code'] || document.documentElement.lang;
  }

  root.I18N = { load, t, fmt, apply, LANGS };
})(self);
