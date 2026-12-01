/* Loads background/service-worker.js against stubbed Chrome APIs and exercises its message handler
 * and navigation listener. This is not a browser: it checks the worker's wiring (settings, feeds,
 * localisation, the allowlist, the redirect to the warning page, the counters), not the UI.
 *
 *   node tests/smoke-worker.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.join(__dirname, '..');
const store = { local: {}, session: {} };
const listeners = {};
const ev = (name) => ({ addListener: (f) => { listeners[name] = f; } });
const area = (a) => ({
  get: async (k) => (typeof k === 'string' ? { [k]: store[a][k] } : { ...store[a] }),
  set: async (o) => { Object.assign(store[a], o); },
  remove: async (k) => { delete store[a][k]; }
});
const tabUpdates = [];
const notifications = [];
// A stand-in for the rule store Chrome keeps. updateX({removeRuleIds, addRules}) is the real shape.
const dnr = { session: [], dynamic: [] };
let permissionsGranted = false;
const rdapCalls = [];
const RDAP_AGE = { 'fresh-shop.example': 3, 'old-shop.example': 4000 };
// Stands in for the files the daily refresh downloads. The real ones are far larger; the point
// here is the pipeline, not the volume.
const FAKE_FEEDS = {
  'https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-domains-ACTIVE.txt': [
    'posb-sg-fake.example',          // a plain phishing host: must be blocked
    'evil123.000webhostapp.com',     // an attacker subdomain on free hosting: must be blocked
    'sites.google.com',              // a platform millions use: must NOT be blocked
    'firebasestorage.googleapis.com',
    'pastebin.com',
    'banrisul.com.br',               // a real bank that appears on the public list
    'www.dbs.com.sg',                // one of our own official domains
    'cpf.gov.sg',
    '# a comment line',
    ''
  ].join('\n'),
  'https://phishing.army/download/phishing_army_blocklist.txt': 'uob-army-fake.example',
  'https://openphish.com/feed.txt': 'https://openphish-fake.example/login'
};
const ruleStore = (key) => ({
  get: async () => dnr[key].slice(),
  update: async (o) => {
    const remove = new Set(o.removeRuleIds || []);
    dnr[key] = dnr[key].filter((r) => !remove.has(r.id)).concat(o.addRules || []);
  }
});
const sessionRules = ruleStore('session');
const dynamicRules = ruleStore('dynamic');
const hostsOf = (rules) => rules.flatMap((r) => r.condition.requestDomains || []);
const chrome = {
  runtime: {
    getURL: (p) => 'chrome-extension://sgpg/' + p,
    onMessage: ev('msg'), onInstalled: ev('installed'), onStartup: ev('startup')
  },
  storage: { local: area('local'), session: area('session'), onChanged: ev('storageChanged') },
  webNavigation: {
    onBeforeNavigate: ev('nav'), onHistoryStateUpdated: ev('history'), onErrorOccurred: ev('navError')
  },
  declarativeNetRequest: {
    getSessionRules: sessionRules.get, updateSessionRules: sessionRules.update,
    getDynamicRules: dynamicRules.get, updateDynamicRules: dynamicRules.update
  },
  contextMenus: { onClicked: ev('menu'), removeAll: (cb) => cb && cb(), create() {} },
  alarms: { onAlarm: ev('alarm'), create() {} },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  tabs: { update: async (id, o) => { tabUpdates.push([id, o]); } },
  permissions: { contains: async () => permissionsGranted },
  notifications: { create: (o) => notifications.push(o) }
};

const ctx = vm.createContext({
  chrome, console, URL, URLSearchParams, AbortSignal, setTimeout, clearTimeout,
  Map, Set, Promise, Date, JSON, Math, RegExp, String, Number, Object, Array,
  // the worker only fetches packaged files in this harness; no network is available
  fetch: async (u) => {
    const rel = String(u).replace('chrome-extension://sgpg/', '');
    // The optional domain-age lookup. Every call is recorded, so a test can prove none was made.
    const rdap = String(u).match(/^https:\/\/rdap\.org\/domain\/(.+)$/);
    if (rdap) {
      rdapCalls.push(decodeURIComponent(rdap[1]));
      const days = RDAP_AGE[decodeURIComponent(rdap[1])];
      if (days == null) return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => ({ events: [{ eventAction: 'registration', eventDate: new Date(Date.now() - days * 86400000).toISOString() }] }) };
    }
    if (/^https?:/.test(u)) {
      if (FAKE_FEEDS[u] === undefined) throw new Error('unexpected network call: ' + u);
      return { ok: true, text: async () => FAKE_FEEDS[u] };
    }
    return { ok: true, json: async () => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')) };
  }
});
ctx.self = ctx;
ctx.importScripts = (...files) => files.forEach((f) => {
  vm.runInContext(fs.readFileSync(path.join(root, 'background', f), 'utf8'), ctx, { filename: f });
});
vm.runInContext(fs.readFileSync(path.join(root, 'background/service-worker.js'), 'utf8'), ctx, { filename: 'service-worker.js' });

const ask = (msg, sender) => new Promise((res) => listeners.msg(msg, sender || { tab: { id: 7 } }, res));
let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('  ok    ' + name); }
  catch (e) { failures++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
};

(async () => {
  console.log('Service worker smoke test (stubbed Chrome APIs)\n');

  await check('scores a lookalike and explains it in English', async () => {
    const r = await ask({ type: 'analyze', url: 'https://dbs-sg-login.example/verify' });
    assert.strictEqual(r.res.level, 'block');
    assert.match(r.res.reasons[0].text, /pretending to be DBS/);
  });

  await check('serves reasons in the chosen language', async () => {
    store.local.settings = { language: 'zh' };
    const r = await ask({ type: 'analyze', url: 'https://dbs-sg-login.example/verify' });
    assert.ok(/[一-鿿]/.test(r.res.reasons[0].text), 'expected Chinese text');
    store.local.settings = { language: 'en' };
  });

  await check('leaves official sites alone', async () => {
    const r = await ask({ type: 'analyze', url: 'https://www.dbs.com.sg/' });
    assert.strictEqual(r.res.score, 0);
    assert.ok(r.res.official);
  });

  await check('skips pages on your own computer', async () => {
    const r = await ask({ type: 'pageInfo', url: 'http://127.0.0.1:8000/x', info: { title: 'x' } });
    assert.ok(r.res.local);
  });

  await check('scores a link for the hover badge', async () => {
    const r = await ask({ type: 'scoreLink', href: 'https://bit.ly/abc' });
    assert.strictEqual(r.level, 'warn');
    assert.ok(r.reason);
  });

  await check('"trust this site" silences a site', async () => {
    await ask({ type: 'trust', domain: 'dbs-sg-login.example' });
    const r = await ask({ type: 'analyze', url: 'https://dbs-sg-login.example/verify' });
    assert.ok(r.res.trusted);
    assert.strictEqual(r.res.score, 0);
    await ask({ type: 'untrust', domain: 'dbs-sg-login.example' });
  });

  await check('checks a pasted message: link plus wording', async () => {
    const r = await ask({ type: 'checkText', text: 'SingPost: your parcel delivery failed. Pay the fee at singpost-redelivery.top/pay and reply with your OTP.' });
    assert.strictEqual(r.level, 'block');
    assert.strictEqual(r.links.length, 1);
    assert.ok(r.reasons.some((x) => x.id === 'theme_parcel'));
  });

  await check('a dangerous navigation is sent to the warning page', async () => {
    tabUpdates.length = 0;
    await listeners.nav({ frameId: 0, tabId: 9, url: 'https://singpass-verify.example/' });
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(tabUpdates.length, 1);
    assert.match(tabUpdates[0][1].url, /warning\/warning\.html\?u=/);
  });

  await check('a safe navigation is left alone', async () => {
    tabUpdates.length = 0;
    await listeners.nav({ frameId: 0, tabId: 9, url: 'https://www.cpf.gov.sg/member' });
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(tabUpdates.length, 0);
  });

  await check('"proceed anyway" lets the next visit through', async () => {
    await ask({ type: 'proceed', url: 'https://singpass-verify.example/' }, { tab: { id: 9 } });
    tabUpdates.length = 0;
    await listeners.nav({ frameId: 0, tabId: 9, url: 'https://singpass-verify.example/' });
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(tabUpdates.length, 0, 'should not be blocked again within the bypass window');
  });

  await check('the blocked counter goes up', async () => {
    assert.ok((store.local.stats || {}).blocked >= 1);
  });

  await check('a host on the bundled blocklist is blocked', async () => {
    const bl = JSON.parse(fs.readFileSync(path.join(root, 'data/sg-blocklist.json'), 'utf8'));
    if (!bl.hosts.length) return;
    const r = await ask({ type: 'analyze', url: 'https://' + bl.hosts[0] + '/' });
    assert.strictEqual(r.res.level, 'block');
  });

  await check('the right-click check sends a notification', async () => {
    notifications.length = 0;
    await listeners.menu({ menuItemId: 'check-link', linkUrl: 'https://iras-refund.example/claim' });
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(notifications.length, 1);
    assert.ok(notifications[0].message.length > 10);
  });

  // ---- rules Chrome enforces before a request is sent ----

  await check('a frame verdict does not disturb the page verdict', async () => {
    store.session['page:21'] = { title: 'the real page', hasLogin: false };
    const r = await ask({ type: 'frameCheck', url: 'https://ocbc-secure-login.example/form', info: { hasLogin: true } },
      { tab: { id: 21 }, frameId: 3 });
    assert.strictEqual(r.res.level, 'block');
    assert.ok(r.res.reasons.length, 'a frame should get reasons it can show');
    assert.deepStrictEqual(store.session['page:21'], { title: 'the real page', hasLogin: false },
      'the stored page details belong to the top-level page');
  });

  await check('a dangerous frame host is handed to Chrome too', async () => {
    dnr.session = [];
    await ask({ type: 'frameCheck', url: 'https://uob-verify-account.example/f', info: { hasLogin: true } },
      { tab: { id: 22 }, frameId: 4 });
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(hostsOf(dnr.session).includes('uob-verify-account.example'),
      'expected a session block rule so the frame cannot load again');
  });

  await check('the content script runs in frames as well as pages', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    assert.strictEqual(manifest.content_scripts[0].all_frames, true);
  });

  // ---- the daily downloaded list ----

  await check('the big list is filtered, sharded and stored', async () => {
    permissionsGranted = true;
    store.local.settings = { feeds: { phishdb: true, openphish: false, phishingarmy: false } };
    await listeners.alarm({ name: 'feeds' });
    await new Promise((r) => setTimeout(r, 200));
    const meta = store.local.pdb_meta;
    assert.ok(meta, 'expected a pdb_meta record');
    assert.strictEqual(meta.count, 2, 'only the two genuine phishing hosts should survive');
    assert.strictEqual(meta.skipped, 6, 'the platforms and our own domains should be skipped');
    const all = [];
    for (let i = 0; i < 64; i++) {
      const k = 'pdb_' + i.toString(16).padStart(2, '0');
      if (store.local[k]) all.push(...store.local[k]);
    }
    assert.deepStrictEqual(all.sort(), ['evil123.000webhostapp.com', 'posb-sg-fake.example']);
  });

  await check('a host from the big list scores as a block, with its own wording', async () => {
    const r = await ask({ type: 'analyze', url: 'https://posb-sg-fake.example/login' });
    assert.strictEqual(r.res.level, 'block');
    assert.ok(r.res.reasons.some((x) => x.id === 'feed_phishdb'),
      'expected the phishdb reason, got ' + r.res.reasons.map((x) => x.id).join(','));
    assert.match(r.res.reasons[0].text, /public list/i);
  });

  await check('a subdomain of a listed host is blocked too', async () => {
    const r = await ask({ type: 'analyze', url: 'https://login.posb-sg-fake.example/' });
    assert.strictEqual(r.res.level, 'block');
  });

  await check('a platform on the public list keeps working', async () => {
    for (const u of ['https://sites.google.com/view/something', 'https://pastebin.com/abc',
                     'https://firebasestorage.googleapis.com/v0/b/x', 'https://banrisul.com.br/']) {
      const r = await ask({ type: 'analyze', url: u });
      assert.notStrictEqual(r.res.level, 'block', u + ' must never be blocked (scored ' + r.res.score + ')');
    }
  });

  await check('our own official domains are never on a downloaded list', async () => {
    const r = await ask({ type: 'analyze', url: 'https://www.dbs.com.sg/' });
    assert.strictEqual(r.res.score, 0);
  });

  await check('the list is packed into few rules with many domains each', async () => {
    const mine = dnr.dynamic.filter((r) => r.id >= 100000 && r.id < 200000);
    assert.ok(mine.length >= 1, 'expected dynamic block rules, got none');
    const domains = mine.flatMap((r) => r.condition.requestDomains);
    assert.ok(domains.includes('posb-sg-fake.example'));
    assert.ok(!domains.includes('sites.google.com'), 'a platform must never reach a block rule');
    assert.strictEqual(mine[0].action.type, 'block');
    // Packing is what keeps ~390,000 hosts inside Chrome's rule budget.
    assert.ok(mine.length <= Math.ceil(domains.length / 100) || domains.length <= 1000);
    assert.strictEqual(store.local.dnrDynCount, mine.length);
  });

  await check('turning the list off removes its rules', async () => {
    store.local.settings = { feeds: { phishdb: false, openphish: false, phishingarmy: false } };
    const settings = { feeds: { phishdb: false, openphish: false, phishingarmy: false }, allowlist: [] };
    await listeners.storageChanged({ settings: { oldValue: { feeds: { phishdb: true } }, newValue: settings } }, 'local');
    await new Promise((r) => setTimeout(r, 150));
    const mine = dnr.dynamic.filter((r) => r.id >= 100000 && r.id < 200000);
    assert.strictEqual(mine.length, 0, 'rules should go when the list is switched off');
    permissionsGranted = false;
  });

  await check('the static ruleset matches the bundled blocklist', async () => {
    const bl = JSON.parse(fs.readFileSync(path.join(root, 'data/sg-blocklist.json'), 'utf8'));
    const rules = JSON.parse(fs.readFileSync(path.join(root, 'data/dnr-rules.json'), 'utf8'));
    assert.strictEqual(rules.length, bl.hosts.length, 'rule count should match host count');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    assert.strictEqual(manifest.declarative_net_request.rule_resources[0].path, 'data/dnr-rules.json');
    assert.ok(manifest.permissions.includes('declarativeNetRequest'));
    const ids = new Set(rules.map((r) => r.id));
    assert.strictEqual(ids.size, rules.length, 'rule ids must be unique');
    for (const r of rules.slice(0, 50)) {
      assert.strictEqual(r.action.type, 'block');      // redirect would need host permissions
      assert.ok(r.condition.resourceTypes.includes('main_frame'));
    }
  });

  await check('the content script runs before the page can draw', async () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    assert.strictEqual(manifest.content_scripts[0].run_at, 'document_start');
  });

  await check('a heuristic block teaches Chrome the host', async () => {
    dnr.session = [];
    await listeners.nav({ frameId: 0, tabId: 11, url: 'https://ocbc-verify-now.example/login' });
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(hostsOf(dnr.session).includes('ocbc-verify-now.example'),
      'expected a session block rule, got ' + JSON.stringify(hostsOf(dnr.session)));
  });

  await check('a navigation Chrome stopped still gets the friendly page', async () => {
    tabUpdates.length = 0;
    await listeners.navError({ frameId: 0, tabId: 12, url: 'https://posb-sg-secure.example/', error: 'net::ERR_BLOCKED_BY_CLIENT' });
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(tabUpdates.length, 1);
    assert.match(tabUpdates[0][1].url, /warning\/warning\.html\?u=/);
  });

  await check('a block by another extension is not labelled a scam', async () => {
    tabUpdates.length = 0;
    await listeners.navError({ frameId: 0, tabId: 12, url: 'https://www.example.com/ads/banner', error: 'net::ERR_BLOCKED_BY_CLIENT' });
    await new Promise((r) => setTimeout(r, 80));
    assert.strictEqual(tabUpdates.length, 0, 'only our own verdict should raise the warning page');
  });

  await check('an ordinary network error is left alone', async () => {
    tabUpdates.length = 0;
    await listeners.navError({ frameId: 0, tabId: 12, url: 'https://example.com/', error: 'net::ERR_NAME_NOT_RESOLVED' });
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(tabUpdates.length, 0);
  });

  await check('"proceed anyway" opens a hole before navigating', async () => {
    dnr.session = [];
    await ask({ type: 'proceed', url: 'https://singpass-verify.example/' }, { tab: { id: 13 } });
    assert.ok(hostsOf(dnr.session).includes('singpass-verify.example'),
      'expected an allow rule for the host the user chose to visit');
    const allow = dnr.session.find((r) => (r.condition.requestDomains || []).includes('singpass-verify.example'));
    assert.strictEqual(allow.action.type, 'allow');
    assert.ok(allow.priority > 1, 'allow must outrank the block rules');
  });

  await check('trusting a site opens a hole, untrusting closes it', async () => {
    await ask({ type: 'trust', domain: 'my-own-site.example' });
    assert.ok(hostsOf(dnr.session).includes('my-own-site.example'));
    await ask({ type: 'untrust', domain: 'my-own-site.example' });
    assert.ok(!hostsOf(dnr.session).includes('my-own-site.example'));
  });

  await check('an expired bypass loses its hole', async () => {
    store.session.bypass = { 'stale-host.example': Date.now() - 1000 };
    await listeners.alarm({ name: 'prune' });
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(!hostsOf(dnr.session).includes('stale-host.example'));
    assert.ok(!(store.session.bypass || {})['stale-host.example'], 'the expired entry should be dropped');
  });

  await check('the domain-age lookup sends nothing unless it is switched on', async () => {
    store.local.settings = { language: 'en' };
    permissionsGranted = true;
    rdapCalls.length = 0;
    await ask({ type: 'analyze', url: 'https://fresh-shop.example/' });
    assert.strictEqual(rdapCalls.length, 0, 'looked up ' + rdapCalls.join(', '));
    permissionsGranted = false;
  });

  await check('switched on, a brand-new domain is looked up once and adds weight', async () => {
    store.local.settings = { language: 'en', domainAge: true };
    permissionsGranted = true;
    rdapCalls.length = 0;
    const r = await ask({ type: 'analyze', url: 'https://fresh-shop.example/cart' });
    const young = r.res.reasons.find((x) => x.id === 'young_domain');
    assert.ok(young, 'expected the young_domain reason, got ' + r.res.reasons.map((x) => x.id).join(','));
    assert.match(young.text, /3 days ago/);
    await ask({ type: 'analyze', url: 'https://fresh-shop.example/checkout' });
    assert.deepStrictEqual(rdapCalls, ['fresh-shop.example'], 'a second visit should come from the cache');
    const old = await ask({ type: 'analyze', url: 'https://old-shop.example/' });
    assert.ok(!old.res.reasons.some((x) => x.id === 'young_domain'), 'an 11-year-old domain is not young');
    store.local.settings = { language: 'en' };
    permissionsGranted = false;
  });

  await check('official and trusted sites are never looked up', async () => {
    store.local.settings = { language: 'en', domainAge: true, allowlist: ['my-intranet.example'] };
    permissionsGranted = true;
    rdapCalls.length = 0;
    await ask({ type: 'analyze', url: 'https://www.dbs.com.sg/' });
    await ask({ type: 'analyze', url: 'https://my-intranet.example/' });
    assert.strictEqual(rdapCalls.length, 0, 'looked up ' + rdapCalls.join(', '));
    store.local.settings = { language: 'en' };
    permissionsGranted = false;
  });

  console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll smoke checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(1); });
