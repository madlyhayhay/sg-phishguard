/* Settings shared by the service worker, popup and options page. Stored in chrome.storage.local only. */
(function (root) {
  const DEFAULTS = {
    sensitivity: 'medium',      // low | medium | high
    language: 'en',             // en | zh | ms
    linkBadges: true,
    scoreLocal: false,          // also score localhost / private addresses (for testing)
    expandShorteners: false,    // optional: HEAD request to follow short links
    domainAge: false,           // optional: ask RDAP how long ago a site's domain was registered
    feeds: { openphish: true, phishingarmy: true, phishdb: true },
    safeBrowsing: { enabled: false, apiKey: '' },
    allowlist: []
  };

  async function get() {
    const { settings } = await chrome.storage.local.get('settings');
    const s = Object.assign({}, DEFAULTS, settings || {});
    s.feeds = Object.assign({}, DEFAULTS.feeds, (settings && settings.feeds) || {});
    s.safeBrowsing = Object.assign({}, DEFAULTS.safeBrowsing, (settings && settings.safeBrowsing) || {});
    s.allowlist = Array.isArray(s.allowlist) ? s.allowlist : [];
    return s;
  }
  function save(settings) { return chrome.storage.local.set({ settings }); }

  // Keep only known keys with the right types (used for imports).
  function sanitize(input) {
    const s = {};
    if (['low', 'medium', 'high'].includes(input.sensitivity)) s.sensitivity = input.sensitivity;
    if (['en', 'zh', 'ms'].includes(input.language)) s.language = input.language;
    for (const k of ['linkBadges', 'scoreLocal', 'expandShorteners', 'domainAge']) if (typeof input[k] === 'boolean') s[k] = input[k];
    if (input.feeds && typeof input.feeds === 'object') {
      s.feeds = { openphish: !!input.feeds.openphish, phishingarmy: !!input.feeds.phishingarmy, phishdb: !!input.feeds.phishdb };
    }
    if (input.safeBrowsing && typeof input.safeBrowsing === 'object') {
      s.safeBrowsing = { enabled: !!input.safeBrowsing.enabled, apiKey: String(input.safeBrowsing.apiKey || '').slice(0, 100) };
    }
    if (Array.isArray(input.allowlist)) {
      s.allowlist = [...new Set(input.allowlist.map((d) => String(d).toLowerCase().trim()).filter((d) => /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(d)))].slice(0, 500);
    }
    return s;
  }

  root.SGSettings = { DEFAULTS, get, save, sanitize };
})(self);
