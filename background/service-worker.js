/* SG PhishGuard service worker (Manifest V3).
 * Scores every top-level navigation locally, redirects dangerous ones to the warning page,
 * and answers requests from the popup, options page and content script. */
importScripts('engine.js', '../shared/settings.js', '../shared/i18n.js');

const ICON = 'icons/icon128.png';
const FEEDS = {
  openphish: { url: 'https://openphish.com/feed.txt', origin: 'https://openphish.com/*' },
  phishingarmy: { url: 'https://phishing.army/download/phishing_army_blocklist.txt', origin: 'https://phishing.army/*' },
  // The Phishing.Database project, ~390,000 active phishing hosts, refreshed daily. Too big to
  // bundle and it would go stale if we did, so it is downloaded and kept sharded in local storage.
  phishdb: {
    url: 'https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-domains-ACTIVE.txt',
    origin: 'https://raw.githubusercontent.com/*', sharded: true
  }
};
const MAX_PHISHDB = 600000;
const BYPASS_MINUTES = 15;

// ---------- data + settings ----------
let dataPromise;
function getData() {
  if (!dataPromise) {
    const j = (p) => fetch(chrome.runtime.getURL(p)).then((r) => r.json());
    dataPromise = Promise.all([
      j('data/brands.json'), j('data/rules.json'),
      j('data/sg-blocklist.json').catch(() => ({ hosts: [] })),
      j('data/never-block.json').catch(() => ({ tree: [], exact: [] }))
    ]).then(([brands, rules, bl, neverBlock]) => ({
      brands, rules, neverBlock,
      bundled: { name: 'bundled', strong: true, urls: new Set(), hosts: new Set(bl.hosts) }
    }));
  }
  return dataPromise;
}

const feedCache = {};
function buildFeedIndex(name, rec) {
  const set = new Set(), hosts = new Set(rec.hosts || []);
  for (const u of rec.urls || []) {
    set.add(PG.normUrl(u));
    try { hosts.add(new URL(u).hostname.toLowerCase()); } catch (e) { /* skip bad line */ }
  }
  return { name, urls: set, hosts, strong: !!rec.strong };
}
async function getFeedIndex(settings) {
  const out = [(await getData()).bundled]; // the bundled Singapore blocklist always applies and works offline
  for (const name of Object.keys(FEEDS)) {
    if (!settings.feeds[name] || FEEDS[name].sharded) continue;   // sharded lists are read per host
    if (feedCache[name] === undefined) {
      const o = await chrome.storage.local.get('feed_' + name);
      feedCache[name] = o['feed_' + name] ? buildFeedIndex(name, o['feed_' + name]) : null;
    }
    if (feedCache[name]) out.push(feedCache[name]);
  }
  return out;
}

// The big downloaded list is sharded in storage. Only the shards that could contain this host (it
// and its parent domains) are read, and only the names that actually matched are handed to the
// engine, so a lookup costs a few kilobytes rather than the whole list.
const shardCache = new Map();
async function loadShard(id) {
  if (shardCache.has(id)) return shardCache.get(id);
  const key = 'pdb_' + id;
  const got = (await chrome.storage.local.get(key))[key];
  const set = new Set(got || []);
  shardCache.set(id, set);
  if (shardCache.size > 8) shardCache.delete(shardCache.keys().next().value);
  return set;
}
async function phishdbFeed(url, settings) {
  if (!settings.feeds.phishdb) return null;
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch (e) { return null; }
  const hits = new Set();
  for (const name of PG.hostChain(host)) {
    if ((await loadShard(PG.shardOf(name))).has(name)) { hits.add(name); break; }
  }
  return hits.size ? { name: 'phishdb', strong: true, urls: new Set(), hosts: hits } : null;
}

async function analyzeLocal(url, settings, page, extraHits) {
  const { brands, rules } = await getData();
  const feeds = await getFeedIndex(settings);
  const big = await phishdbFeed(url, settings);
  if (big) feeds.push(big);
  return PG.analyze(url, {
    brands, rules, page, extraHits,
    sensitivity: settings.sensitivity,
    allowlist: settings.allowlist,
    scoreLocal: settings.scoreLocal,
    feeds
  });
}

function levelFor(score, th) { return score >= th.block ? 'block' : score >= th.warn ? 'warn' : 'ok'; }
const hasPermission = (origins) => chrome.permissions.contains({ origins }).catch(() => false);

// ---------- optional online helpers (all off by default) ----------
// Follows a short link with a HEAD request. Only runs if the user enabled it AND granted the permission.
async function expandUrl(url) {
  try {
    const r = await fetch(url, { method: 'HEAD', redirect: 'follow', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(5000) });
    return r.url && r.url !== url ? r.url : null;
  } catch (e) { return null; }
}

// ===== OPTIONAL HOOK: Google Safe Browsing (user's own API key; OFF by default) =====
// When enabled in settings, the URL being checked IS sent to Google. Nothing else uses this.
const sbCache = new Map();
async function safeBrowsingLookup(url, apiKey) {
  if (sbCache.has(url)) return sbCache.get(url);
  try {
    const body = {
      client: { clientId: 'sg-phishguard', clientVersion: '1.0.0' },
      threatInfo: {
        threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
        platformTypes: ['ANY_PLATFORM'], threatEntryTypes: ['URL'], threatEntries: [{ url }]
      }
    };
    const r = await fetch('https://safebrowsing.googleapis.com/v4/threatMatches:find?key=' + encodeURIComponent(apiKey), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit'
    });
    const j = await r.json();
    const hit = !!(j.matches && j.matches.length);
    sbCache.set(url, hit);
    return hit;
  } catch (e) { return false; }
}
// ===== END OPTIONAL HOOK =====

// ===== OPTIONAL: domain age (OFF by default) =====
// Most scam sites are days old when they are used, while real banks and shops have had their
// names for years, so a brand-new registration is one of the strongest signs there is. Finding out
// needs a lookup: the registrable domain only (never the address or the path) is sent to rdap.org,
// which forwards to the registry's own RDAP service (RFC 9083). Answers are kept for a week, so a
// site is looked up at most once a week, and a lookup that fails or is slow simply adds nothing.
const AGE_TTL = 7 * 86400000, AGE_MAX = 1000;
const ageMemo = new Map();
const ageInFlight = new Map();
async function domainAgeDays(res) {
  const reg = res.registrable;
  if (!reg || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(reg)) return null;
  // Free hosting has no registration of its own to look up, an IP has no name at all, and the big
  // reputable sites are not worth a request.
  if (res.reasons.some((r) => r.id === 'free_hosting' || r.id === 'ip_host')) return null;
  const { brands } = await getData();
  if ((brands.reputable || []).some((d) => PG.hostMatches(res.host, d))) return null;

  const hit = ageMemo.get(reg);
  if (hit && Date.now() - hit.t < AGE_TTL) return hit.days;
  if (!ageMemo.size) {
    const stored = (await chrome.storage.local.get('ageCache')).ageCache || {};
    for (const [k, v] of Object.entries(stored)) ageMemo.set(k, v);
    const again = ageMemo.get(reg);
    if (again && Date.now() - again.t < AGE_TTL) return again.days;
  }
  if (ageInFlight.has(reg)) return ageInFlight.get(reg);
  const job = (async () => {
    let days = null;
    try {
      const r = await fetch('https://rdap.org/domain/' + encodeURIComponent(reg), {
        credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
        headers: { Accept: 'application/rdap+json, application/json' }, signal: AbortSignal.timeout(2500)
      });
      if (r.ok) days = PG.registrationAgeDays(await r.json(), Date.now());
    } catch (e) { /* offline, slow or no RDAP for this ending: no signal */ }
    ageMemo.set(reg, { t: Date.now(), days });
    if (ageMemo.size > AGE_MAX) ageMemo.delete(ageMemo.keys().next().value);
    chrome.storage.local.set({ ageCache: Object.fromEntries(ageMemo) }).catch(() => {});
    return days;
  })();
  ageInFlight.set(reg, job);
  try { return await job; } finally { ageInFlight.delete(reg); }
}
// ===== END OPTIONAL =====

async function analyzeFull(url, page) {
  const settings = await SGSettings.get();
  let res = await analyzeLocal(url, settings, page);
  if (res.unsupported || res.official || res.trusted || res.local) return res;

  // Signals that need a lookup somewhere else. Each one is off unless the user switched it on and
  // granted the permission, and all of them are folded into one re-score.
  const extra = [];
  if (settings.safeBrowsing.enabled && settings.safeBrowsing.apiKey && await hasPermission(['https://safebrowsing.googleapis.com/*'])) {
    if (await safeBrowsingLookup(url, settings.safeBrowsing.apiKey)) extra.push({ id: 'safe_browsing' });
  }
  if (settings.domainAge && await hasPermission(['<all_urls>'])) {
    const { rules } = await getData();
    const rule = rules.rules.find((r) => r.id === 'young_domain');
    const days = await domainAgeDays(res);
    if (rule && days != null && days < (rule.max_days || 30)) extra.push({ id: 'young_domain', params: { days } });
  }
  if (extra.length) res = await analyzeLocal(url, settings, page, extra);

  if (res.reasons.some((r) => r.id === 'shortener') && settings.expandShorteners && await hasPermission(['<all_urls>'])) {
    const dest = await expandUrl(url);
    if (dest) {
      const r2 = await analyzeLocal(dest, settings, page);
      res.expanded = dest;
      if (r2.official || r2.trusted) {
        res.score = 10;
        res.reasons = res.reasons.filter((r) => r.id !== 'shortener');
      } else {
        res.score = Math.min(100, Math.max(res.score, r2.score + 20));
        res.reasons = res.reasons.concat(r2.reasons.filter((r) => !res.reasons.some((x) => x.id === r.id)))
          .sort((a, b) => b.weight - a.weight);
        res.brand = r2.brand || res.brand;
      }
      res.level = levelFor(res.score, res.thresholds);
    }
  }
  return res;
}

async function localize(res, lang) {
  const dict = await I18N.load(lang);
  const { rules } = await getData();
  const out = Object.assign({}, res);
  out.reasons = res.reasons.map((r) => {
    const rule = rules.rules.find((x) => x.id === r.id);
    return Object.assign({}, r, { text: I18N.fmt(dict['rule.' + r.id] || (rule && rule.reason) || r.id, r.params) });
  });
  return out;
}

// ---------- per-tab state (session storage: cleared when the browser closes) ----------
async function sessionGet(key) { return (await chrome.storage.session.get(key))[key]; }
async function isBypassed(host) {
  const b = (await sessionGet('bypass')) || {};
  return !!b[host] && b[host] > Date.now();
}
async function addBypass(host) {
  const b = (await sessionGet('bypass')) || {};
  b[host] = Date.now() + BYPASS_MINUTES * 60000;
  await chrome.storage.session.set({ bypass: b });
}
async function bump(key) {
  const { stats = {} } = await chrome.storage.local.get('stats');
  stats[key] = (stats[key] || 0) + 1;
  await chrome.storage.local.set({ stats });
}
function setBadge(tabId, res) {
  const text = res.level === 'ok' ? '' : '!';
  const color = res.level === 'block' ? '#b91c1c' : '#b45309';
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  if (text) chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
}

// ---------- Chrome-enforced blocking (declarativeNetRequest) ----------
// The scoring engine below runs after a navigation has already begun, so a brand-new scam page can
// start loading before we can act. Rules here are applied by Chrome before the request is sent:
//   - static  (data/dnr-rules.json): the bundled Singapore blocklist, built by tools/build-dnr.js
//   - dynamic (ids from DYN_BASE):   hosts from the daily feeds, if you leave those switched on
//   - session (ids from SESS_BASE):  hosts the engine itself judged dangerous during this session
//   - session (ids from ALLOW_BASE): allow rules at a higher priority, for sites you trust and for
//                                    "Proceed anyway". Allow beats block, so these act as holes.
// The action is block rather than redirect, because redirect rules would need host permissions for
// every site you visit. showWarning() puts our own page up immediately afterwards.
const DYN_BASE = 100000, SESS_BASE = 200000, ALLOW_BASE = 300000;
const MAX_DYN = 4000, MAX_SESS = 500;
const dnrOK = () => typeof chrome.declarativeNetRequest !== 'undefined';

function blockRule(id, host) {
  return {
    id, priority: 1, action: { type: 'block' },
    condition: { requestDomains: [host], resourceTypes: ['main_frame', 'sub_frame'] }
  };
}
function allowRule(id, host) {
  return {
    id, priority: 10, action: { type: 'allow' },
    condition: { requestDomains: [host], resourceTypes: ['main_frame', 'sub_frame'] }
  };
}
const idsIn = (rules, base, span) => rules.filter((r) => r.id >= base && r.id < base + span).map((r) => r.id);

// Sites the user trusts, plus hosts they chose to proceed to. Expired bypasses are dropped here.
async function syncAllowRules() {
  if (!dnrOK()) return;
  try {
    const settings = await SGSettings.get();
    const bypass = (await sessionGet('bypass')) || {};
    const now = Date.now();
    let changed = false;
    for (const h of Object.keys(bypass)) if (bypass[h] <= now) { delete bypass[h]; changed = true; }
    if (changed) await chrome.storage.session.set({ bypass });
    const hosts = [...new Set(settings.allowlist.concat(Object.keys(bypass)))].slice(0, 1000);
    const existing = await chrome.declarativeNetRequest.getSessionRules();
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: idsIn(existing, ALLOW_BASE, 100000),
      addRules: hosts.map((h, i) => allowRule(ALLOW_BASE + i, h))
    });
  } catch (e) { /* these rules are a head start, not the only defence */ }
}

// Remember a host the engine judged dangerous, so later requests to it never leave the browser.
async function learnBadHost(host) {
  if (!dnrOK() || !host || !/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(host)) return;
  try {
    const existing = await chrome.declarativeNetRequest.getSessionRules();
    const mine = existing.filter((r) => r.id >= SESS_BASE && r.id < SESS_BASE + 100000);
    if (mine.some((r) => (r.condition.requestDomains || []).includes(host))) return;
    const nextId = SESS_BASE + (mine.length ? (Math.max(...mine.map((r) => r.id)) - SESS_BASE + 1) % 100000 : 0);
    const remove = mine.length >= MAX_SESS ? [mine[0].id] : [];
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: remove.concat([nextId]), addRules: [blockRule(nextId, host)]
    });
  } catch (e) { /* ignore */ }
}

// Hosts from the downloaded lists, handed to Chrome so they never reach the network.
// A rule may carry many domains, so ~390,000 hosts pack into a few hundred rules -- far inside the
// 30,000 Chrome guarantees. OpenPhish is left out: it lists full URLs, which the engine matches.
const PER_RULE = 1000, MAX_FEED_RULES = 2000;

async function collectFeedHosts(settings) {
  const hosts = [];
  for (const name of Object.keys(FEEDS)) {
    if (!settings.feeds[name] || FEEDS[name].sharded) continue;
    const rec = (await chrome.storage.local.get('feed_' + name))['feed_' + name];
    if (rec && rec.strong && rec.hosts) hosts.push(...rec.hosts);
  }
  if (settings.feeds.phishdb) {
    for (let i = 0; i < PG.SHARDS; i++) {
      const key = 'pdb_' + i.toString(16).padStart(2, '0');
      const got = (await chrome.storage.local.get(key))[key];
      if (got) hosts.push(...got);
    }
  }
  return [...new Set(hosts)];
}

function packRules(hosts, perRule) {
  const rules = [];
  for (let i = 0; i < hosts.length && rules.length < MAX_FEED_RULES; i += perRule) {
    rules.push({
      id: DYN_BASE + rules.length, priority: 1, action: { type: 'block' },
      condition: { requestDomains: hosts.slice(i, i + perRule), resourceTypes: ['main_frame', 'sub_frame'] }
    });
  }
  return rules;
}

async function syncFeedRules(settings) {
  if (!dnrOK()) return;
  try {
    const hosts = await collectFeedHosts(settings);
    // Clear whatever we installed last time, by id, so the old rules never have to be read back.
    const prev = (await chrome.storage.local.get('dnrDynCount')).dnrDynCount || 0;
    const stale = [];
    for (let i = 0; i < Math.max(prev, MAX_FEED_RULES); i++) stale.push(DYN_BASE + i);
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: stale });
    if (!hosts.length) { await chrome.storage.local.set({ dnrDynCount: 0, dnrDynHosts: 0 }); return; }

    // Add in small batches. If the browser refuses a batch this large, fall back to smaller rules
    // once rather than silently ending up with partial protection.
    for (const perRule of [PER_RULE, 100]) {
      const rules = packRules(hosts, perRule);
      let added = 0;
      try {
        for (let i = 0; i < rules.length; i += 20) {
          await chrome.declarativeNetRequest.updateDynamicRules({ addRules: rules.slice(i, i + 20) });
          added = Math.min(i + 20, rules.length);
        }
        await chrome.storage.local.set({ dnrDynCount: rules.length, dnrDynHosts: Math.min(hosts.length, rules.length * perRule) });
        return;
      } catch (e) {
        console.warn('SG PhishGuard: ' + perRule + ' domains per rule was refused after ' + added + ' rules; retrying smaller', e);
        const undo = [];
        for (let i = 0; i < rules.length; i++) undo.push(DYN_BASE + i);
        await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: undo }).catch(() => {});
      }
    }
    await chrome.storage.local.set({ dnrDynCount: 0, dnrDynHosts: 0 });
  } catch (e) { console.warn('SG PhishGuard: could not install blocking rules', e); }
}


// ---------- navigation ----------
// One way in to the warning page, used by the engine and by a navigation Chrome already stopped.
const recentWarn = new Map();
async function showWarning(tabId, url) {
  const key = tabId + "|" + url;
  if (Date.now() - (recentWarn.get(key) || 0) < 4000) return;  // both paths can fire for one navigation
  recentWarn.set(key, Date.now());
  if (recentWarn.size > 100) recentWarn.delete(recentWarn.keys().next().value);
  await bump("blocked");
  chrome.tabs.update(tabId, { url: chrome.runtime.getURL("warning/warning.html") + "?u=" + encodeURIComponent(url) }).catch(() => {});
}

async function handleNavigation(tabId, url, allowBlock) {
  if (!/^(https?|data|javascript|vbscript):/i.test(url)) return;
  await chrome.storage.session.remove("page:" + tabId);
  const res = await analyzeFull(url, null);
  setBadge(tabId, res);
  if (res.level === "warn" && allowBlock) bump("warned");
  if (res.level === "block" && allowBlock && !(await isBypassed(res.host))) {
    learnBadHost(res.host);          // so a second visit never leaves the browser
    await showWarning(tabId, url);
  }
}
chrome.webNavigation.onBeforeNavigate.addListener((d) => {
  if (d.frameId === 0) handleNavigation(d.tabId, d.url, true);
});
// Single-page apps change the address without a real navigation: re-score for the toolbar badge only.
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => {
  if (d.frameId === 0) handleNavigation(d.tabId, d.url, false);
});
// One of our rules stopped the request, so nothing loaded and Chrome is showing its own error page.
// Replace it with ours, which explains what happened in plain language.
chrome.webNavigation.onErrorOccurred.addListener(async (d) => {
  if (d.frameId !== 0 || !/^https?:/i.test(d.url || "")) return;
  if (!/BLOCKED_BY_CLIENT/.test(d.error || "")) return;
  // Other extensions (ad blockers, parental controls) report the same error. Only speak up when
  // this is our own verdict, so we never label someone else's block as a scam.
  const res = await analyzeFull(d.url, null);
  if (res.level !== "block") return;
  await showWarning(d.tabId, d.url);
});

// ---------- messages from popup / options / warning page / content script ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender).then(sendResponse).catch((e) => sendResponse({ error: String(e) }));
  return true;
});

const linkCache = new Map();
async function handleMessage(msg, sender) {
  const settings = await SGSettings.get();
  const dict = await I18N.load(settings.language);
  switch (msg.type) {
    case 'pageInfo': {
      const tabId = sender.tab && sender.tab.id;
      if (tabId != null) await chrome.storage.session.set({ ['page:' + tabId]: msg.info });
      const res = await localize(await analyzeFull(msg.url, msg.info), settings.language);
      if (tabId != null) setBadge(tabId, res);
      return { res, ui: dict, linkBadges: settings.linkBadges };
    }
    case 'frameCheck': {
      // An embedded frame scored on its own address. Deliberately does not touch the toolbar badge
      // or the stored page details: those describe the top-level page the popup reports on.
      const res = await analyzeFull(msg.url, msg.info);
      if (res.level === 'block') learnBadHost(res.host);
      return { res: await localize(res, settings.language), ui: dict };
    }
    case 'analyze': {
      const page = msg.tabId != null ? await sessionGet('page:' + msg.tabId) : null;
      return { res: await localize(await analyzeFull(msg.url, page), settings.language), ui: dict };
    }
    case 'scoreLink': {
      const key = msg.href + '|' + settings.sensitivity + '|' + settings.allowlist.length;
      if (linkCache.has(key)) return linkCache.get(key);
      const res = await localize(await analyzeFull(msg.href, null), settings.language);
      const out = { level: res.level, score: res.score, reason: res.reasons[0] ? res.reasons[0].text : '' };
      if (linkCache.size > 500) linkCache.delete(linkCache.keys().next().value);
      linkCache.set(key, out);
      return out;
    }
    case 'checkText': {
      // Paste-a-message checker: scores every link in the text, plus scam phrases in the wording itself.
      const { rules } = await getData();
      const urls = [...new Set((String(msg.text).match(/(?:https?:\/\/|www\.)[^\s<>"')]+|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|sg|xyz|top|cc|vip|link|shop|icu|info|me|co|click|online|site)(?:\/[^\s<>"')]*)?|(?:t|wa)\.me\/[^\s]+/gi) || [])
        .map((u) => (/^[a-z]+:\/\//i.test(u) ? u : 'https://' + u)))].slice(0, 8);
      const links = [];
      for (const u of urls) links.push({ url: u, res: await localize(await analyzeFull(u, null), settings.language) });
      const text = PG.scoreText(msg.text, rules);
      const reasons = text.hits.map((h) => ({ id: h.id, text: dict['rule.' + h.id] || h.id }));
      const score = Math.min(100, Math.max(text.score, ...links.map((l) => l.res.score), 0));
      const th = PG.thresholdsFor(settings.sensitivity, rules);
      return { links, reasons, score, level: score >= th.block ? 'block' : score >= th.warn ? 'warn' : 'ok' };
    }
    case 'proceed': {
      const host = new URL(msg.url).hostname.toLowerCase();
      await addBypass(host);
      await syncAllowRules();   // must land before the navigation starts
      await chrome.tabs.update(sender.tab.id, { url: msg.url });
      return { ok: true };
    }
    case 'goSafe':
      await chrome.tabs.update(sender.tab.id, { url: 'chrome://newtab/' });
      return { ok: true };
    case 'trust': {
      const d = String(msg.domain || '').toLowerCase();
      if (d && !settings.allowlist.includes(d)) { settings.allowlist.push(d); await SGSettings.save(settings); }
      linkCache.clear();
      await syncAllowRules();
      return { ok: true };
    }
    case 'untrust': {
      settings.allowlist = settings.allowlist.filter((d) => d !== msg.domain);
      await SGSettings.save(settings);
      linkCache.clear();
      await syncAllowRules();
      return { ok: true };
    }
    default:
      return { error: 'unknown message' };
  }
}

// ---------- context menu: check a link without opening it ----------
async function buildMenu() {
  const settings = await SGSettings.get();
  const dict = await I18N.load(settings.language);
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'check-link', title: dict['menu.check'], contexts: ['link'] });
  });
}
chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== 'check-link' || !info.linkUrl) return;
  const settings = await SGSettings.get();
  const dict = await I18N.load(settings.language);
  const res = await localize(await analyzeFull(info.linkUrl, null), settings.language);
  const key = res.level === 'block' ? 'notif.danger' : res.level === 'warn' ? 'notif.warn' : 'notif.safe';
  const reason = res.reasons[0] ? res.reasons[0].text : '';
  chrome.notifications.create({
    type: 'basic', iconUrl: ICON, title: dict['notif.title'],
    message: I18N.fmt(dict[key], { host: res.host || info.linkUrl.slice(0, 40), score: res.score, reason })
  });
});

// ---------- optional threat feeds (daily alarm, opt-in) ----------
async function refreshFeeds() {
  const settings = await SGSettings.get();
  let refreshed = false;
  for (const [name, f] of Object.entries(FEEDS)) {
    if (!settings.feeds[name] || !(await hasPermission([f.origin]))) continue;
    try {
      const r = await fetch(f.url, { credentials: 'omit', cache: 'no-store' });
      if (!r.ok) continue;
      const lines = (await r.text()).split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter((l) => l && l[0] !== '#');
      if (f.sharded) {
        // Subtract the never-block lists, then spread the rest over 64 shards so a lookup later
        // reads a few kilobytes instead of ten megabytes.
        const { brands, neverBlock } = await getData();
        const kept = PG.filterNeverBlock(lines, neverBlock, brands).slice(0, MAX_PHISHDB);
        const write = {};
        for (let i = 0; i < PG.SHARDS; i++) write['pdb_' + i.toString(16).padStart(2, '0')] = [];
        for (const h of kept) write['pdb_' + PG.shardOf(h)].push(h);
        write.pdb_meta = { updated: Date.now(), count: kept.length, skipped: lines.length - kept.length };
        await chrome.storage.local.set(write);
        shardCache.clear();
        refreshed = true;
        continue;
      }
      let rec;
      if (name === 'phishingarmy') {
        // A domain list: keep only the hosts that imitate one of our brands (checked on this device).
        const { brands, rules } = await getData();
        rec = { updated: Date.now(), strong: true, urls: [], hosts: PG.filterBrandHosts(lines, brands, rules, true) };
      } else {
        rec = { updated: Date.now(), urls: lines.filter((l) => /^https?:\/\//.test(l)).slice(0, 40000) };
      }
      await chrome.storage.local.set({ ['feed_' + name]: rec });
      feedCache[name] = undefined;
      refreshed = true;
    } catch (e) { /* offline: keep the old copy */ }
  }
  if (refreshed) await syncFeedRules(settings);
}
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'feeds') refreshFeeds();
  if (a.name === 'prune') syncAllowRules();   // drops bypasses that have run out
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  linkCache.clear();
  const o = changes.settings.oldValue || {}, n = changes.settings.newValue || {};
  if (o.language !== n.language) buildMenu();
  const was = o.feeds || {}, now = n.feeds || {};
  // Any list switched on is fetched straight away, rather than at the next daily alarm.
  if (Object.keys(FEEDS).some((name) => now[name] && !was[name])) refreshFeeds();
  if (JSON.stringify(o.allowlist || []) !== JSON.stringify(n.allowlist || [])) syncAllowRules();
  if (JSON.stringify(was) !== JSON.stringify(now)) SGSettings.get().then(syncFeedRules);
});

chrome.runtime.onInstalled.addListener(async (details) => {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings) {
    // Start in the browser's own language when it is one we have, so the very first page someone
    // sees (the welcome page below) is already readable.
    const ui = String((self.navigator && navigator.language) || 'en').toLowerCase();
    const language = ui.startsWith('zh') ? 'zh' : ui.startsWith('ms') ? 'ms' : 'en';
    await SGSettings.save(Object.assign({}, SGSettings.DEFAULTS, { language }));
  }
  // A first install opens the welcome page once. Updates and reloads never do.
  if (details && details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('welcome/welcome.html') }).catch(() => {});
  }
  chrome.alarms.create('feeds', { periodInMinutes: 1440 });
  chrome.alarms.create('prune', { periodInMinutes: 5 });
  buildMenu();
  syncAllowRules();
  refreshFeeds();
});
chrome.runtime.onStartup.addListener(async () => {
  chrome.alarms.create('feeds', { periodInMinutes: 1440 });
  chrome.alarms.create('prune', { periodInMinutes: 5 });
  syncAllowRules();
  // Catch up if the browser was closed at alarm time. Check every list that is switched on, not
  // just one: with OpenPhish off, the big list would otherwise never catch up.
  const settings = await SGSettings.get();
  const got = await chrome.storage.local.get(['feed_openphish', 'feed_phishingarmy', 'pdb_meta']);
  const updated = { openphish: got.feed_openphish, phishingarmy: got.feed_phishingarmy, phishdb: got.pdb_meta };
  const stale = Object.keys(FEEDS).some((name) => settings.feeds[name] &&
    (!updated[name] || Date.now() - updated[name].updated > 26 * 3600 * 1000));
  if (stale) refreshFeeds();
});
