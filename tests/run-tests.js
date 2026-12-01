/* Run with:  node tests/run-tests.js
 * No dependencies. Exits non-zero if any assertion fails or a test case lands on the wrong side of its threshold. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const PG = require('../background/engine.js');

const root = path.join(__dirname, '..');
const brands = JSON.parse(fs.readFileSync(path.join(root, 'data/brands.json'), 'utf8'));
const rules = JSON.parse(fs.readFileSync(path.join(root, 'data/rules.json'), 'utf8'));
const blocklist = JSON.parse(fs.readFileSync(path.join(root, 'data/sg-blocklist.json'), 'utf8'));
const bundled = { name: 'bundled', strong: true, urls: new Set(), hosts: new Set(blocklist.hosts) };
const run = (url, extra) => PG.analyze(url, Object.assign({ brands, rules, sensitivity: 'medium', feeds: [bundled] }, extra));

let failures = 0;
function check(name, fn) {
  try { fn(); } catch (e) { failures++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
}

// ---------- 1. unit tests for helpers ----------
console.log('Helper unit tests');
check('levenshtein', () => {
  assert.strictEqual(PG.levenshtein('dbs', 'dbs'), 0);
  assert.strictEqual(PG.levenshtein('dbs', 'd8s'), 1);
  assert.strictEqual(PG.levenshtein('kitten', 'sitting'), 3);
});
check('punycode decode', () => {
  assert.strictEqual(PG.punyDecode('bcher-kva'), 'bücher');
});
check('fold confusables', () => {
  assert.strictEqual(PG.fold('dбs'.replace('б', 'б')), 'dбs'); // unmapped char untouched
  assert.strictEqual(PG.fold('ѕingpass'), 'singpass'); // Cyrillic dze -> s
});
check('parseHost handles com.sg / gov.uk / plain', () => {
  assert.strictEqual(PG.parseHost('www.dbs.com.sg', []).registrable, 'dbs.com.sg');
  assert.strictEqual(PG.parseHost('a.b.evil.xyz', []).registrable, 'evil.xyz');
  assert.strictEqual(PG.parseHost('nsw.gov.au', []).name, 'nsw');
  assert.strictEqual(PG.parseHost('user.github.io', ['github.io']).registrable, 'user.github.io');
});
check('entropy ranks random above words', () => {
  assert.ok(PG.entropy('xk3j9q2mzp7w') > PG.entropy('straitstimes'));
});
check('rules.json: every rule has weight and reason', () => {
  for (const r of rules.rules) { assert.ok(typeof r.weight === 'number', r.id); assert.ok(r.reason, r.id); }
});
check('i18n: every rule has a translation in en, zh, ms', () => {
  for (const lang of ['en', 'zh', 'ms']) {
    const d = JSON.parse(fs.readFileSync(path.join(root, 'i18n', lang + '.json'), 'utf8'));
    for (const r of rules.rules) assert.ok(d['rule.' + r.id], `${lang} missing rule.${r.id}`);
  }
});
check('i18n: zh and ms have every English key', () => {
  const en = JSON.parse(fs.readFileSync(path.join(root, 'i18n/en.json'), 'utf8'));
  for (const lang of ['zh', 'ms']) {
    const d = JSON.parse(fs.readFileSync(path.join(root, 'i18n', lang + '.json'), 'utf8'));
    for (const k of Object.keys(en)) assert.ok(d[k], `${lang} missing ${k}`);
  }
});
check('allowlist suppresses warnings', () => {
  const r = run('https://dbs-sg-login.example/verify', { allowlist: ['dbs-sg-login.example'] });
  assert.strictEqual(r.score, 0); assert.ok(r.trusted);
});
check('sensitivity moves thresholds', () => {
  const u = 'https://bit.ly/abc123';
  assert.strictEqual(run(u, { sensitivity: 'medium' }).level, 'warn');
  assert.strictEqual(run(u, { sensitivity: 'low' }).level, 'ok');
});
check('threat feed exact URL match', () => {
  const feeds = [{ name: 'openphish', urls: new Set([PG.normUrl('https://some-site.example/x')]), hosts: new Set() }];
  assert.ok(run('https://some-site.example/x', { feeds }).score >= 70);
});
check('local addresses are ignored unless enabled', () => {
  assert.ok(run('http://127.0.0.1:8000/dbs/login').local);
  assert.ok(!run('http://127.0.0.1:8000/dbs/login', { scoreLocal: true }).local);
});
check('reasons carry brand + official domain', () => {
  const r = run('https://dbs-sg-login.example/');
  assert.strictEqual(r.brand.official, 'dbs.com.sg');
  assert.ok(r.reasons.some((x) => x.id === 'brand_in_domain'));
});
check('page form + brand name on unofficial site raises score', () => {
  const page = { title: 'DBS iBanking Login', text: 'Enter your password', hasLogin: true };
  const a = run('http://example.com/login', { page: null }), b = run('http://example.com/login', { page });
  assert.ok(b.score > a.score && b.reasons.some((x) => x.id === 'brand_in_page'));
});

check('bundled blocklist: has entries and blocks them outright', () => {
  assert.ok(blocklist.hosts.length > 100);
  for (const h of blocklist.hosts.slice(0, 50)) assert.strictEqual(run('https://' + h + '/').level, 'block', h);
});
check('bundled blocklist: no official domain or .gov.sg host is listed', () => {
  const official = brands.brands.flatMap((b) => b.domains);
  for (const h of blocklist.hosts) {
    assert.ok(!h.endsWith('.gov.sg'), h);
    assert.ok(!official.some((d) => PG.hostMatches(h, d)), h);
  }
});
check('bundled blocklist: also covers subdomains of a listed host', () => {
  const h = blocklist.hosts[0];
  assert.strictEqual(run('https://login.' + h + '/x').level, 'block');
});
check('ordinary words are not mistaken for brand typos (services, carousel)', () => {
  assert.ok(run('https://services.xyz/').score < 40);
  assert.ok(run('https://carousel.com/').score < 40);
});
check('filterBrandHosts keeps brand lookalikes only', () => {
  const out = PG.filterBrandHosts(['dbs-sg-login.com', 'd8s-bank.com', 'example.org', 'dbs.com.sg', 'news.gov.uk'], brands, rules, true);
  assert.deepStrictEqual(out.sort(), ['d8s-bank.com', 'dbs-sg-login.com']);
});
check('the bundled list stays Singapore-focused: global-brand fakes are left to the big list', () => {
  for (const fast of [true, false]) {
    const out = PG.filterBrandHosts(['paypal-login-verify.xyz', 'instagram-help.com', 'singpass-verify.top'], brands, rules, fast);
    assert.deepStrictEqual(out, ['singpass-verify.top'], 'fast=' + fast);
  }
});
check('scoreText flags SG scam wording', () => {
  assert.ok(PG.scoreText('Your parcel delivery failed. Pay redelivery fee. Reply with your OTP urgently', rules).score >= 40);
  assert.ok(PG.scoreText('See you at lunch tomorrow!', rules).score === 0);
});

// ---------- page content: what a login/checkout page shows ----------
const checkout = { title: 'Checkout | Kopi Beans SG', text: 'Pay with PayNow, DBS PayLah! or card. Card number CVV Expiry', hasPayment: true };
check('a shop checkout that lists PayNow next to a card form is not flagged', () => {
  const r = run('https://kopibeans.example/checkout', { page: checkout });
  assert.ok(r.score < 40, 'scored ' + r.score + ': ' + r.reasons.map((x) => x.id).join(','));
});
check('"Sign in with Google / Facebook / Apple" buttons do not make a login page look like a fake', () => {
  const page = { title: 'Log in | Recipe Box', text: 'Sign in with Google  Continue with Facebook  Sign in with Apple  Email  Password', hasLogin: true };
  const r = run('https://recipebox.example/login', { page });
  assert.ok(r.score < 40, 'scored ' + r.score + ': ' + r.reasons.map((x) => x.id).join(','));
  assert.ok(!r.reasons.some((x) => x.id === 'brand_in_page'));
});
check('a password page titled as a brand, on someone else\'s site, warns by itself', () => {
  const page = { title: 'Sign in to your Microsoft account', text: 'Email, phone, or Skype. Password', hasLogin: true };
  const r = run('https://docs-portal-share.example/auth', { page });
  assert.ok(r.level !== 'ok' && r.reasons.some((x) => x.id === 'brand_in_page'), 'scored ' + r.score);
});
check('a bank name right beside login wording in the body counts', () => {
  const page = { title: 'Welcome', text: 'Log in to DBS iBanking with your user ID and PIN', hasLogin: true };
  assert.ok(run('https://secure-portal.example/', { page }).reasons.some((x) => x.id === 'brand_in_page'));
});
check('the real Microsoft and Google login pages are never flagged', () => {
  const ms = { title: 'Sign in to your Microsoft account', text: 'Password', hasLogin: true };
  assert.strictEqual(run('https://login.live.com/login.srf', { page: ms }).score, 0);
  assert.strictEqual(run('https://login.microsoftonline.com/common/oauth2', { page: ms }).score, 0);
  assert.strictEqual(run('https://accounts.google.com/signin', { page: { title: 'Sign in - Google Accounts', hasLogin: true } }).score, 0);
});
check('a password form that posts to another website is noted', () => {
  const page = { title: 'Login', hasLogin: true, formActions: ['collector.example.net'] };
  assert.ok(run('https://pretty-login.example/', { page }).reasons.some((x) => x.id === 'form_offsite'));
  const same = { title: 'Login', hasLogin: true, formActions: ['auth.pretty-login.example'] };
  assert.ok(!run('https://pretty-login.example/', { page: same }).reasons.some((x) => x.id === 'form_offsite'));
});
check('a password page on a free website builder is noted, and adds up', () => {
  const page = { title: 'Verify', text: 'Enter your password', hasLogin: true };
  const r = run('https://secure-check-h29w.vercel.app/', { page });
  assert.ok(r.reasons.some((x) => x.id === 'login_on_free_host'));
  assert.ok(r.level !== 'ok', 'scored ' + r.score);
});

// ---------- domain age (the optional RDAP lookup) ----------
check('registration age is read from an RDAP answer', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const rdap = { events: [{ eventAction: 'last changed', eventDate: '2026-11-30T00:00:00Z' },
    { eventAction: 'registration', eventDate: '2026-11-24T08:00:00Z' }] };
  assert.strictEqual(PG.registrationAgeDays(rdap, now), 6);
  assert.strictEqual(PG.registrationAgeDays({ events: [] }, now), null);
  assert.strictEqual(PG.registrationAgeDays({ events: [{ eventAction: 'registration', eventDate: 'soon' }] }, now), null);
  assert.strictEqual(PG.registrationAgeDays(null, now), null);
});
check('a brand-new domain adds weight but is not a warning by itself', () => {
  const young = [{ id: 'young_domain', params: { days: 3 } }];
  const plain = run('https://kopibeans.example/', { extraHits: young });
  assert.ok(plain.score < 40, 'a new shop on its own should stay quiet, scored ' + plain.score);
  const page = { title: 'DBS iBanking', text: 'User ID PIN', hasLogin: true };
  assert.strictEqual(run('https://secure-portal.example/', { page, extraHits: young }).level, 'block');
});

// ---------- global brands: a name alone is not an accusation ----------
check('global brand names in honest third-party domains are left alone', () => {
  for (const h of ['star-telegram.com', 'whats-on-netflix.com', 'python-telegram-bot.org', 'telegram.com',
    'instagram-engineering.com', 'paypal-corp.com', 'facebookblueprint.com', 'robloxden.com', 'netflix.shop',
    'microsoft-falcon.net', 'applied.com', 'signpost.com', 'paypay-bank.co.jp', 'forticloud.online']) {
    const r = run('https://' + h + '/');
    assert.ok(r.level !== 'block', h + ' blocked: ' + r.reasons.map((x) => x.id).join(','));
  }
});
check('an ambiguous brand mention is a warning, not a block', () => {
  // A bare weak word with only a cheap TLD against it, a government acronym on another country's
  // domain, a brand name glued into a longer word: worth a second look, no more.
  for (const h of ['mom.life', 'cpf.co.th', 'shopeesz.com', 'healthhublevitr.com']) {
    assert.strictEqual(run('https://' + h + '/').level, 'warn', h);
  }
});
check('a Singapore brand beside any word still blocks: that shape is what the feeds are full of', () => {
  for (const h of ['dhl-redelivery.com', 'dbs-click.com', 'dbs-ssl.com', 'alerts-dbs.com', 'dhl-express-international.com', 'digibank-by-dbs.com']) {
    assert.strictEqual(run('https://' + h + '/').level, 'block', h);
  }
});
check('a global brand name on another country\'s domain is a warning, not a block', () => {
  for (const h of ['roblox.com.bo', 'facebook.de', 'netflix.de']) assert.strictEqual(run('https://' + h + '/').level, 'warn', h);
});

check('brand assets on a CDN warn instead of blocking', () => {
  const r = run('https://lazada.obs.myhuaweicloud.com/img.png');
  assert.strictEqual(r.level, 'warn');
  assert.ok(r.reasons.some((x) => x.id === 'brand_on_cdn'));
});
check('a scam word on the same CDN host still blocks', () => {
  assert.strictEqual(run('https://dbs-login-verify.obs.myhuaweicloud.com/').level, 'block');
});
check('shape rules alone cannot reach the warning threshold', () => {
  const r = run('https://a.b.c.d-e-f-g-h.example-cdn-host-name.com/' + 'x'.repeat(130));
  assert.ok(r.score < 40, 'scored ' + r.score + ': ' + r.reasons.map((x) => x.id).join(','));
});

// ---------- 2. URL corpus ----------
// expect 'safe' => must score below the warn threshold (40). expect 'scam' => must score >= 40 (and `block` if noted).
const SAFE = [
  'https://www.dbs.com.sg/personal/default.page',
  'https://internet-banking.dbs.com.sg/IB/Welcome',
  'https://www.posb.com.sg/personal/default.page',
  'https://www.ocbc.com/personal-banking/index.page',
  'https://internet.ocbc.com/internet-banking/',
  'https://pib.uob.com.sg/PIBLogin/Public/processPreCapture.do?keyModeLogin=E',
  'https://www.citibank.com.sg/',
  'https://www.sc.com/sg/',
  'https://www.maybank2u.com.sg/',
  'https://www.singpass.gov.sg/main/',
  'https://api.singpass.gov.sg/login?next=https://www.iras.gov.sg/',
  'https://www.iras.gov.sg/taxes/individual-income-tax',
  'https://www.cpf.gov.sg/member/infohub',
  'https://www.ica.gov.sg/',
  'https://www.lta.gov.sg/content/ltagov/en.html',
  'https://www.mom.gov.sg/passes-and-permits',
  'https://www.hdb.gov.sg/residential/buying-a-flat',
  'https://www.scamshield.gov.sg/',
  'https://www.singpost.com/track-items',
  'https://www.spgroup.com.sg/',
  'https://www.singtel.com/personal',
  'https://www.starhub.com/personal.html',
  'https://www.m1.com.sg/',
  'https://www.grab.com/sg/',
  'https://shopee.sg/user/purchase',
  'https://www.lazada.sg/',
  'https://www.carousell.sg/',
  'https://www.foodpanda.sg/',
  'https://www.changiairport.com/',
  'https://www.ninjavan.co/en-sg',
  'https://www.dhl.com/sg-en/home.html',
  'https://www.straitstimes.com/business/banking/dbs-posts-record-profit',
  'https://www.channelnewsasia.com/singapore/scam-alert-singpass-phishing',
  'https://www.google.com/search?q=dbs+login',
  'https://en.wikipedia.org/wiki/DBS_Bank',
  'https://www.nus.edu.sg/',
  'https://www.gov.uk/',
  'https://github.com/anthropics',
  'https://example.com/',
  // Regression cases: real domains the engine used to flag (found by tools/fp-audit.js).
  'https://citrix.com/',                  // was read as a typo of citi.com
  'https://grok.com/',                    // was read as a typo of grab.com
  'https://poly.com/',                    // was read as a typo of posb.com
  'https://compass.com/',                 // was read as a typo of corppass
  'https://saynow.com/',                  // was read as a typo of paynow
  'https://saservices.dell.com/',         // was read as a typo of spservices
  'https://net52.cc/',                    // was read as a digit-swapped "nets"
  'https://gov.teams.microsoft.us/',      // "gov" with no Singapore connection
  'https://govdelivery.com/',
  'https://xn--ngstr-lra8j.com/',         // a legitimate non-Latin (IDN) domain
  'https://www.singnet.com.sg/',          // Singtel's ISP arm
  'https://www.citibankonline.com/',      // Citi's real online banking domain
  'https://shopee.io/',                   // Shopee infrastructure
  'https://shopeemobile.com/',
  'https://mydhl.express.dhl/',
  // Regression cases found by tools/fp-audit.js against the Tranco top 1M (December 2026). The old
  // engine blocked every one of these outright.
  'https://www.maybank.com.my/',          // read as a typo of MariBank
  'https://www.maybank.co.id/',
  'https://www.medibank.com.au/',         // two letters from MariBank
  'https://www.citicbank.com/',           // China CITIC Bank, one letter from Citibank
  'https://www.citilink.co.id/',          // an airline, two letters from Citibank
  'https://www.sunpass.com/',             // a toll road, two letters from SingPass
  'https://connpass.com/',                // two letters from CorpPass
  'https://www.playnow.com/',             // one letter from PayNow
  'https://www.statshub.com/',            // two letters from starhub.com
  'https://starshield.com/',              // two letters from ScamShield
  'https://www.police.gov.hk/',           // "police" under another country's government suffix
  'https://www.uob.edu.bh/',              // University of Bahrain
  'https://www.carousel-learning.com/',   // "carousel" + "learning" joined into "carousell"
  'https://www.dhl24.com.pl/',            // DHL Poland, which was on the bundled blocklist
  'https://www.dhlparcel.nl/',
  'https://shope.ee/abc',                 // Shopee's own short links
  'https://shopeefood.vn/',
  'https://shopeepay.com.my/',
  'https://www.dhi-roma.it/',             // "dhi" read as DHL through an l/i swap
  'https://armyinform.com.ua/',           // contains "myinfo"
  'https://xn--line-jb1gh65fv8fqx3b2p7b.com/', // Latin beside Japanese, not a lookalike
  'https://www.securetrustbank.com/',
  'https://www.dbs-cardgame.com/',        // Dragon Ball Super (brandExempt)
  'https://hdb-egy.com/'                  // Housing & Development Bank, Egypt (brandExempt)
];
const SCAM = [
  ['http://dbs-sg-login.com/verify', 'block'],
  ['https://dbs.secure-login.xyz/', 'block'],
  ['https://d8s-bank.com/login', 'block'],
  ['https://dbss.com.sg/login', 'block'],
  ['https://singpass-verify.top/login', 'block'],
  ['https://singpass.sg/', 'block'],
  ['https://iras-refund.cc/claim', 'block'],
  ['https://cpf.gov.sg.payout-claim.xyz/', 'block'],
  ['https://sg-gov-refund.vip/', 'block'],
  ['https://ocbc.com.sg.secure-verify.top/login', 'block'],
  ['https://www.ocbc-online.cc/', 'block'],
  ['https://uob-bank-sg.top/', 'block'],
  ['https://posb-ibanking.shop/', 'block'],
  ['https://maybank2u-secure.link/', 'block'],
  ['https://citibank-sg.vip/login', 'block'],
  ['https://singpost-redelivery.top/parcel-failed', 'block'],
  ['https://ninjavan-sg.xyz/redelivery', 'block'],
  ['https://shopee-voucher-claim.shop/', 'block'],
  ['https://lazada-refund.icu/', 'block'],
  ['https://carousell-securepay.xyz/buyer?id=1', 'block'],
  ['https://grabpay-reward.xyz/claim', 'block'],
  ['https://dhl-sg-parcel.xyz/', 'block'],
  ['https://paynow-refund-iras.com/', 'block'],
  ['https://erp-fine-pay.vip/', 'warn'], // no brand named, so only a yellow warning
  ['https://lta-coe-renewal.cc/pay', 'block'],
  ['https://spgroup-bill-unpaid.top/', 'block'],
  ['https://hdb.com.sg-login.xyz/', 'block'],
  ['https://xn--sngpass-r9a.example/login', 'warn'],
  ['http://192.0.2.10/dbs/login', 'block'],
  ['https://dbs.com.sg@evil-host.example/login', 'warn'],
  ['https://bit.ly/3abcDEF', 'warn'],
  ['https://tinyurl.com/dbs-refund', 'warn'],
  ['https://t.me/paynow_refund_sg', 'warn'],
  ['https://example.com/redirect?url=https://dbs-login.xyz/verify', 'block'],
  ['javascript:alert(1)', 'block'],
  ['data:text/html;base64,PGgxPmhpPC9oMT4=', 'block'],
  ['https://singpass-sg.github.io/login', 'block'],
  ['https://work-from-home-part-time-job.xyz/earn-daily', 'warn'],
  ['https://guaranteed-returns-crypto-invest.top/', 'warn'],
  ['https://xk3j9q2mzp7w.top/verify-account-locked', 'warn']
];
// Punycode lookalike built at runtime so the source file stays ASCII-only: "s" -> Cyrillic dze
SCAM.push(
  ['https://citiibank-loggin-2y87c.ondigitalocean.app/', 'block'], // lookalike in a free-hosting subdomain
  ['https://dev-citikbank.pantheonsite.io/', 'block'],
  ['https://uob.info/', 'block'],                                  // bare brand on a non-country TLD
  ['https://sg-gov-verify.xyz/login', 'block']                     // "gov" does count next to "sg"
);
const idnHost = new URL('https://ѕingpass.com/login').href;
SCAM.push([idnHost, 'block']);
// Global-brand phishing, shaped like entries in the public OpenPhish feed (December 2026).
SCAM.push(
  ['https://www.instagramlogin99.blogspot.com/', 'block'],     // brand + login on free hosting
  ['https://v0-rebrand-to-coinbase.vercel.app/', 'block'],
  ['https://loggin-en-kucoin.pages.dev/', 'block'],
  ['https://trezo-bridgg.pages.dev/', 'block'],                 // misspelt on free hosting
  ['https://lnstagram-help.com/', 'block'],                     // l for i, plus a scam word
  ['https://microsoft-update.com/', 'block'],
  ['https://paypal.com.account-check.net/signin', 'block'],     // brand.com in front of the real domain
  ['https://roblox.com.sy/users/2268385062/profile', 'warn'],   // bare brand on a foreign ccTLD
  ['https://facebok.com/', 'warn'],                             // misspelling, no other signal
  ['https://healthyhockeymom.com/wp-includes/js/e-file.html', 'warn'], // page planted in a hacked site
  ['http://whistlingtree3.com/.well-known/acme-challenge/VR/Login.html', 'warn']
);

console.log('\nURL corpus (medium sensitivity: warn >= 40, block >= 70)');
let TP = 0, FP = 0, TN = 0, FN = 0, blockOK = 0, blockTotal = 0;
const rows = [];
for (const url of SAFE) {
  const r = run(url);
  const bad = r.score >= 40;
  if (bad) { FP++; failures++; } else TN++;
  rows.push([bad ? 'FAIL' : 'ok', 'safe', r.score, url, bad ? r.reasons.map((x) => x.id).join(',') : '']);
}
for (const [url, want] of SCAM) {
  const r = run(url);
  const flagged = r.score >= 40;
  if (flagged) TP++; else { FN++; failures++; }
  let ok = flagged;
  if (want === 'block') { blockTotal++; if (r.level === 'block') blockOK++; else { ok = false; failures++; } }
  rows.push([ok ? 'ok' : 'FAIL', 'scam', r.score, url.length > 70 ? url.slice(0, 67) + '...' : url, ok ? '' : `want ${want}, got ${r.level}: ` + r.reasons.map((x) => x.id).join(',')]);
}
for (const [status, kind, score, url, note] of rows) {
  console.log(`  ${status.padEnd(4)} ${kind.padEnd(5)} ${String(score).padStart(3)}  ${url}${note ? '   <- ' + note : ''}`);
}

const total = SAFE.length + SCAM.length;
const precision = TP / ((TP + FP) || 1), recall = TP / ((TP + FN) || 1);
console.log(`\nTest cases: ${total} URL cases (${SAFE.length} legitimate, ${SCAM.length} scam) + helper tests`);
console.log(`Warn threshold (>=40): TP=${TP} FP=${FP} TN=${TN} FN=${FN}`);
console.log(`Precision: ${(precision * 100).toFixed(1)}%   Recall: ${(recall * 100).toFixed(1)}%   False positives: ${FP}/${SAFE.length} legitimate sites`);
console.log(`Full-page blocks (>=70) among cases expected to block: ${blockOK}/${blockTotal}`);
console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll tests passed');
process.exit(failures ? 1 : 0);
