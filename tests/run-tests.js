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
check('scoreText flags SG scam wording', () => {
  assert.ok(PG.scoreText('Your parcel delivery failed. Pay redelivery fee. Reply with your OTP urgently', rules).score >= 40);
  assert.ok(PG.scoreText('See you at lunch tomorrow!', rules).score === 0);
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
  'https://mydhl.express.dhl/'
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
