# SG PhishGuard

[![tests](https://github.com/madlyhayhay/sg-phishguard/actions/workflows/tests.yml/badge.svg)](https://github.com/madlyhayhay/sg-phishguard/actions/workflows/tests.yml)

A Chrome (Manifest V3) extension that **stops you before you enter a suspicious website**. It is built for everyday Singapore users and focuses on scams common here: fake DBS/POSB/OCBC/UOB pages, SingPass and CorpPass phishing, IRAS and CPF "refunds", SingPost and Ninja Van parcel messages, ERP/LTA fines, Carousell payment links, fake jobs, crypto "guaranteed returns" and more. It also knows the global services people here use every day (Microsoft, Apple, Google, PayPal, Facebook, Instagram, WhatsApp, Telegram, Roblox, the crypto exchanges), which is what most of the phishing in the public feeds imitates.

Defensive use only. Plain JavaScript, HTML and CSS. No build step, no dependencies, no remote code, no analytics.

## What it does

| Score | What you see |
|---|---|
| 0-39 | Nothing. The toolbar icon stays quiet. |
| 40-69 | A yellow banner on the page with the top reasons in plain English. |
| 70-100 | The page is replaced by a full-page warning. "Go back to safety" is the big button; "Proceed anyway" is small and needs a second click. |

(These are the *Medium* thresholds. *Low* is 50/80 and *High* is 30/60.)

There are two layers behind that table, and they fail in different ways:

1. **Rules Chrome enforces itself**, from `data/dnr-rules.json` (declarativeNetRequest). For a host on the bundled Singapore blocklist, the request never leaves the browser: nothing loads, nothing runs, nothing is drawn. SG PhishGuard then replaces Chrome's bare error page with the warning page that explains why.
2. **The scoring engine**, which judges addresses no list has seen, in the page and in every embedded frame. It necessarily runs *after* a navigation has begun, so a brand-new scam page may start loading before the tab is sent to the warning page. Two things narrow that window: the content script runs at `document_start` and holds back typing into password and payment fields until the score arrives, and once the engine has judged a host dangerous it hands that host to Chrome as a session rule, so a second visit is stopped like any listed site.

So a known scam site cannot load at all, and an unknown one cannot be typed into before it is checked.

Also:

- **Before you type**: if a page has a password or payment field and scores 40 or more, a "Do not type here" dialog appears the first time you click into the field; on a page that scores 70 or more it covers the form as soon as the page has loaded, before anyone can click. Keystrokes into that field are held back until the score is known, so the warning can never arrive after the password has been typed.
- **Inside embedded boxes too**: a scam sign-in box is often an iframe borrowed from another site while the address bar still shows the page you trust. Each frame is checked on its own address, and a risky one gets the dialog over the top of its fake form. A frame stays completely silent unless it actually asks for a password or card details, so ad frames cost nothing.
- **Real site button**: when a brand is being imitated, the warning shows the real domain ("This site is pretending to be DBS. The real DBS site is dbs.com.sg") with a button to open it.
- **Toolbar popup**: score, reasons, "Report this page" (opens the ScamShield site and copies the URL to your clipboard), "Trust this site".
- **Right-click a link** > "Check this link with SG PhishGuard": scores it without opening it and shows a notification.
- **Link badges**: hover or focus a link on any page (including Gmail) and a small coloured badge appears next to it if it looks risky. Debounced, and only links you point at are checked.
- **Scam practice quiz**: 13 messages people in Singapore really receive, most of them scams and three genuine (a DBS one-time PIN, a SingPost delivery notice, an IRAS notice from the `gov.sg` sender). For each one you decide "scam" or "genuine", then see why and what the engine makes of the address, with a running score. Nothing on it is a link.
- **Welcome page**: opens once, on first install, in the browser's own language. It shows what the yellow banner, the red page and the "Do not type here" dialog mean and what to do about each, and how to pin the shield to the toolbar.
- **Languages**: English, Simplified Chinese, Malay (`i18n/*.json`).
- **Allowlist**: "Trust this site" per domain. Official domains from `data/brands.json` and any `*.gov.sg` are never warned about.
- **Settings**: sensitivity, language, optional lookups, allowlist editor, export/import, local-only counters.

## Install (Load unpacked)

1. Open `chrome://extensions` in Chrome (or Edge/Brave).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this `sg-phishguard` folder (the one containing `manifest.json`).
4. Pin the shield icon from the puzzle-piece menu if you want it on the toolbar.

Needs Chrome 120 or newer. On the extensions page the card should list the `sg_blocklist` ruleset as enabled; if you change `data/sg-blocklist.json` by hand, run `node tools/build-dnr.js` and reload the extension so Chrome picks up the new rules.

No build step. After editing any file, press the reload arrow on the extension card.

## Run the tests

```bash
node tests/run-tests.js
```

Needs Node 18+ and nothing else. It runs helper unit tests, checks that every rule has a translation in all three languages, checks page-content cases (a shop checkout that lists PayNow, a login page with "Sign in with Google" buttons, a fake Microsoft sign-in, a form posting passwords elsewhere), then scores a corpus of 134 URLs (78 legitimate sites, 56 fake lookalikes and scam patterns) and prints precision, recall and false positives. Twenty-four of the legitimate sites are real domains an earlier engine blocked outright; eleven of the scams are shaped like live OpenPhish entries for global brands.

Latest run: 134/134 corpus cases correct, 0 false positives on the 78 legitimate URLs, 56/56 scams flagged, 43/43 of the "should fully block" cases blocked.

**The corpus alone cannot tell you the false-positive rate**, because it is hand-written and the weights were tuned against it. Two further checks can:

```bash
node tests/smoke-worker.js
node tests/smoke-content.js
node tests/browser-test.js
```

The first loads the service worker against stubbed Chrome APIs and checks its wiring: scoring, translation, the allowlist, the redirect to the warning page, "proceed anyway", the counters, the pasted-message checker, the right-click check, frame verdicts not disturbing page verdicts, and the declarativeNetRequest rules (that the static ruleset matches the blocklist, that a heuristic block teaches Chrome the host, that allow rules land before a bypass navigates, that expired holes are cleaned up, and that another extension's block is not labelled a scam), and the optional domain-age lookup (that it sends nothing while switched off, never asks about official or trusted sites, and looks each domain up only once). 35 checks.

The second runs the content script against a hand-built minimal DOM and checks the frame behaviour: that a page scores itself and shows the banner, that a frame with no login form sends no messages at all, that a frame asking for a password scores itself and covers the form, that a dangerous page covers its own form at once while a merely suspicious one waits for the field to be reached, and that held-back keystrokes are always released -- including when the service worker never answers, since a guard that could lock someone out of a real login form would be worse than the problem it solves. 11 checks.

The third is the one that settles arguments: it loads the extension into the Chrome on your machine
and checks what no stub can fake -- that Chrome accepts the packed static ruleset, that a host on the
bundled list genuinely never loads, that the popup, settings, warning and practice pages render
without throwing, that the quiz marks an answer, and that a first install opens the welcome page
exactly once. 14 checks.

CI runs all four on every push, then one more: it scores the top 200,000 sites of a pinned Tranco
list (ID `N2V3W`, 30 November 2026) and fails if any of them reaches the full-page block. The weekly
blocklist refresh runs the same check before it is allowed to commit, so a feed that lists a
popular real site can never reach the list Chrome enforces. The list is pinned so that a site
entering today's ranking cannot turn a build red by itself; move the ID forward on purpose, after
running `tools/fp-audit.js` on the new list.

It needs no network (a blocked request fails before DNS, and the test page is served from localhost)
and no dependencies. Two details worth knowing if you touch it:

- From Chrome 137, branded Chrome builds ignore `--load-extension`. The supported replacement is the
  DevTools command `Extensions.loadUnpacked`, which only exists when Chrome is started with
  `--remote-debugging-pipe`. So the suite speaks the protocol over file descriptors 3 and 4 rather
  than a websocket port.
- `BROWSER_TEST_HEADFUL=1 node tests/browser-test.js` runs it visibly, which is the fastest way to
  see why something failed. Set `CHROME` to use a different build.

None of the three needs a dependency, and the suite skips itself if no Chrome is installed.

```bash
node tools/fp-audit.js path/to/top-1m.csv 150000
```

Scores real-world domains offline (one domain per line, or `rank,domain` as in the [Cisco Umbrella](https://s3-us-west-1.amazonaws.com/umbrella-static/top-1m.csv.zip) or [Tranco](https://tranco-list.eu/) lists; nothing is downloaded or contacted). It exits non-zero if any real domain reaches the block tier.

Latest run, over the **Tranco top 1,000,000 (December 2026)**:

| | Top 200,000 | Top 1,000,000 |
|---|---|---|
| Full-page blocks, v1.3 | 61 | 325 |
| Full-page blocks, now | **0** | **26** |
| Yellow warnings, now | 156 (0.08%) | 979 (0.10%) |

v1.3 blocked Maybank Malaysia (as a MariBank typo), China CITIC Bank, Medibank, the Hong Kong and Bangladesh police, Shopee's own regional sites, and `dhl24.com.pl`, the real DHL Poland site, which was also on the bundled blocklist, so Chrome refused to load it at all. All of those are now regression tests. The 26 blocks left in the top million are mostly scam-shaped names (`microsoft-support.net`, `microsoft-update.com`, `instagram-help.com`, `lnstagram-help.com`, `steam-account.ru`) or casino domains on cheap TLDs, which the top-million list contains too. A handful are Singapore-brand lookalikes whose owner could not be confirmed (`dhl-usa.com`, `dhlshipping.app`, `singteldigital.com`); they stay blocked on purpose, because for a lookalike of a bank or courier the safe mistake is the block, and "Trust this site" or a `brandExempt` entry undoes it once ownership is known. Most of the warnings were already there in v1.3: a cheap TLD plus a random-looking name (`melbet-414530.top`), or punycode on a cheap TLD. The new ones are a global brand's name on another country's domain (`microsoft.de`, `roblox.com.bo`). Brands own most of those and redirect them straight to the real site, but the same pattern is common in phishing.

```bash
node tools/recall-audit.js openphish.txt phishing-domains-ACTIVE.txt
```

The other half: how much real phishing the heuristics notice on their own, with every list switched off, as they would on the day a scam site is new. Latest run:

| Heuristics only | v1.3 | now |
|---|---|---|
| OpenPhish feed (300 live URLs): warned or blocked | 54% | **65%** |
| OpenPhish feed: blocked outright | 1% | **5%** |
| Phishing.Database (20,000 sampled domains): warned or blocked | 6% | **12%** |
| Phishing.Database: blocked outright | 0.2% | **4%** |

Most of the gain is the global brands. The rest are mostly clean-looking names with no brand in the address, which only the page content (a brand's title above a password box) or the lists can expose. Phishing.Database scores lower because it is judged as bare domains, with no path and no page. With the lists switched on, as they are by default, every entry on them is blocked outright.

## Blocking before the page loads

`node tools/build-dnr.js` turns the bundled blocklist into a declarativeNetRequest ruleset (one block rule per host, covering subdomains and iframes). `tools/update-blocklist.js` runs it for you, so rebuilding the list keeps both files in step.

The rules use the **block** action rather than **redirect** on purpose. A redirect rule has to be able to send you to our page from any site, which means host permissions for every site you visit -- exactly what this extension refuses to ask for. Blocking needs no host permissions at all. The service worker watches for the resulting `ERR_BLOCKED_BY_CLIENT` and shows the warning page itself, so the experience is the same without the permission.

Three sets of rules, in one priority order:

| Rules | Where from | Lifetime |
|---|---|---|
| Static block | `data/dnr-rules.json`, the bundled blocklist | ships with the extension |
| Dynamic block | hosts from the daily feeds, while those stay on | until the next refresh |
| Session block | hosts the engine judged dangerous as you browsed | this browser session |
| Session **allow** (priority 10) | sites you trust, and "Proceed anyway" | until untrusted, or 15 minutes |

Allow beats block, so trusting a site and pressing "Proceed anyway" both punch a hole through every layer. "Proceed anyway" opens its hole *before* navigating, or Chrome would simply block the page again. Expired holes are cleaned up every five minutes.

Other extensions report the same `ERR_BLOCKED_BY_CLIENT` error, so before showing the warning page the service worker checks the address against its own rules. An ad blocker's block is never relabelled as a scam.

## How scoring works

`background/engine.js` is a pure function: `analyze(url, {brands, rules, sensitivity, allowlist, feeds, page})`.

1. **Short-circuits (score 0)**: the host is on your allowlist, is an official domain (or subdomain) from `data/brands.json`, is any `*.gov.sg`, or is a local address.
2. Otherwise every rule in `data/rules.json` that matches adds its **weight**. Score = sum, capped at 100.
3. Rules in a `group` share a cap (`groupCaps`, e.g. all scam-theme rules together can add at most 45).
4. The top reasons by weight are shown. The level (`ok`/`warn`/`block`) comes from the sensitivity thresholds.

Main signal families:

- **Brand impersonation** (70 each, only the strongest per brand): brand keyword in the registered domain (`dbs-sg-login.com`) or subdomain (`dbs.secure-login.xyz`, `ocbc.com.sg.evil.top`), digit swaps (`d8s`), homoglyphs and punycode (`xn--`, Cyrillic lookalikes), typosquats, plus +20 when a government brand is imitated off `.gov.sg`.
- **How sure the match is decides block or warning.** The brand word is graded by how it sits in the name: a whole word among known affixes (`dbs-sg-login`) is a block; beside a word we don't know (`dbs-cardgame` is Dragon Ball Super, `hdb-egy` an Egyptian bank), at the edge of a longer word (`shopeefood`), or one letter off, it is a yellow "looks similar" warning (45) unless the host also carries a scam word, a suspicious TLD or free hosting; buried inside another word (`armyinform` contains "myinfo") it does not count at all without such a signal. A name exactly matching one brand is never also read as a misspelling of another (`maybank.com.my` is not a MariBank squat).
- **Global brands** (Microsoft, Apple, Google, PayPal, Netflix, Facebook, Instagram, WhatsApp, Telegram, TikTok, LinkedIn, Roblox, Steam, Amazon, FedEx, DocuSign, Dropbox and the main crypto exchanges and wallets, marked `intl`) are most of what the public phishing feeds contain, so they are covered too, under a stricter rule. Their names appear in thousands of honest domains they don't own (`star-telegram.com` is a newspaper, `whats-on-netflix.com` a fan site), so beside other words they only count with a scam word or free hosting (`instagram-help.com`, `loggin-en-kucoin.pages.dev`). A bare name on another country's domain (`roblox.com.bo`), a misspelling (`facebok.com`) or a cheap TLD alone (`netflix.shop` is Netflix's real store) is a warning, and a lookalike letter with a scam word (`lnstagram-help.com`) is a block.
- **Two softer brand verdicts**, because a confident block on a site someone uses daily is worse than a missed warning. A bare brand name on a country-style domain we don't list (`citibank.com.br`) scores 45 rather than 70, since large brands own many country domains. Government brands are only softened on another country's domain (`cpf.co.th` is a Thai company); on `.com` or any Singapore ending they stay a block. A brand name under a cloud-storage or CDN provider (`lazada.obs.myhuaweicloud.com`) scores 40, since brands keep assets there; add a scam word (`dbs-login-verify.obs.myhuaweicloud.com`) and it is a block again. Names under registry-controlled endings (`gov.hk`, `edu.bh`, `ac.uk`) are never read as brands at all.
- **Typo matching is deliberately narrow.** The first letter must match and the lengths must be within one, because changing the first letter usually produces an unrelated real word (`saynow`/`paynow`, `karousell`/`carousell`). A doubled or swapped letter (`dbss`, `maybnak`) is a squat at any length; any other single edit only counts for names of 8+ letters, and two edits only with a scam signal. Measured against the Tranco top 1M, the older, looser rule blocked `medibank.com.au`, `citicbank.com`, `sunpass.com`, `connpass.com` and `playnow.com`. A cheap TLD does not make a misspelling more suspicious (`shoper.one`); a scam word or free hosting does (`citiibank-loggin.ondigitalocean.app`).
- **Weak brand words** (`mom`, `lta`, `ica`, `m1`, `grab`, `nets`, `changi`, `office`, `outlook`, `google`, `steam`) only count as whole words and together with another scam signal (suspicious TLD or words like `login`, `verify`, `refund`) to avoid flagging ordinary sites.
- **Generic**: IP host, `@` in the URL, no HTTPS, suspicious TLDs, free hosting (website builders, IPFS gateways, tunnels and dynamic-DNS names), `data:`/`javascript:` URLs, hidden redirect parameters (the redirect target is scored too), a brand-looking `com`/`net` label in front of the real domain (`paypal.com.account-check.net`), urgent words, Telegram/WhatsApp links, shortened links (40, a yellow warning).
- **Hacked-site paths** (40): an HTML or PHP page inside a site's system folders (`/wp-includes/…/e-file.html`, `/.well-known/acme-challenge/…/Login.html`), where phishing kits are dropped after a break-in. Nobody navigates there honestly.
- **Shape rules** (long URL, many subdomains, many hyphens, random-looking name, year or number in the name) share a 35-point cap, so they cannot raise a warning on their own. Real content-delivery hostnames trip several at once, so they need a brand, theme or list signal to matter. They are skipped entirely on cloud providers and on non-Latin (punycode) domains, whose names are machine-generated.
- **Non-Latin addresses**: punycode alone is only 25, because an IDN is perfectly normal for anyone not writing in Latin script. Latin letters mixed with Cyrillic, Greek or Armenian inside one name adds 45 (those alphabets contain Latin lookalikes; Latin beside Japanese or Thai is ordinary), and a decoded lookalike of a brand still scores 80.
- **Singapore scam themes** in the URL (parcel, ERP/toll, IRAS refund, CPF payout, SingPass, account locked, PayNow, Carousell, fake jobs, investment, SP Group, COE/LTA, Shopee/Lazada/Grab vouchers).
- **Page content** (only when the page has a login/payment form). The page *title* naming a brand above a password box, off that brand's site, is 45 on its own: phishing kits copy the real title. In the body, the brand only counts right beside login wording ("Log in to DBS iBanking"), because a shop's checkout lists "PayNow" among its payment methods and half the web's login pages say "Sign in with Google" (brands marked `sso` are judged on the title only). Also: a password form that posts to a different website (20), a password box on a free website builder (20), and pressure phrases like "enter your OTP". When the loaded page makes the verdict worse than the address alone did, the yellow banner is redrawn red.
- **Threat lists**: exact URL match (90), host match (60), or a match on the bundled/brand-filtered Singapore list (100, blocked outright).

## Add a brand

Edit `data/brands.json` and append to `brands`:

```json
{ "id": "ntuc", "name": "NTUC Income", "keywords": ["ntucincome"], "weakKeywords": ["ntuc"],
  "domains": ["income.com.sg"] }
```

- `keywords`: distinctive names (typo checks apply).
- `weakKeywords`: short or common words (only flagged with another scam signal).
- `domains`: official domains. The first one is shown to the user. Subdomains are covered automatically.
- `gov: true`: also explain that Singapore government sites end in `.gov.sg`.
- `intl: true`: a global brand, judged by the stricter rule above (its name beside other words needs a scam signal, and its name in a page path is ignored).
- `sso: true`: the brand appears on other sites' login pages as a "Sign in with …" button, so a page is matched to it by its title only.
- `benign`: ordinary words that look like a typo of the brand (`carousel` for Carousell, `compass` for CorpPass, `signpost` for SingPost).
- `brandExempt` (top level, not per brand): registrable domains that contain a brand word honestly. Vietcombank calls its own app "digibank"; tranche.finance has a "dbs" subdomain. Listing a domain there turns brand matching off for it and changes nothing else. This is also where a brand's *user-content* platforms go (`sharepoint.com`, `amazonaws.com`, `live.com`): listing those as official would switch off the phishing lists for every page anyone hosts there.
- `requires`: a second word the host must also contain before any match counts. `govsg` uses `["sg", "singapore"]`, so `gov` on its own cannot flag another country's government site (`gov.teams.microsoft.us`).

Two top-level lists in the same file matter here. `reputable` holds sites where path-based rules are skipped (search engines, news). `infra` holds cloud storage, CDN and analytics providers, and is what turns a brand-in-subdomain block into a warning.

**Before adding a domain, be sure the brand owns it.** A wrong entry is a permanent blind spot that a scammer could register. Running `tools/fp-audit.js` over a real-domain list is a good way to discover the domains a brand actually uses: that is where `shopee.io`, `shopeemobile.com`, `singnet.com.sg` and `citibankonline.com` came from.

## Add a rule

Append to `data/rules.json`, then add a translation under `rule.<id>` in `i18n/en.json`, `zh.json` and `ms.json` (the test suite fails if one is missing).

```json
{ "id": "theme_pet", "type": "regex", "target": "url", "weight": 25, "group": "theme", "pathBased": true,
  "pattern": "(puppy|kitten).{0,15}(deposit|adopt)", "reason": "Looks like a fake pet-sale scam." }
```

Types: `regex` (target: `host|path|query|pathquery|url|text`), `tld` (list of TLDs), `hostlist` (hosts; `"suffix": true` matches subdomains too), `builtin` (logic in `engine.js`; weight and reason come from the JSON). `pathBased` rules are skipped on reputable sites such as search engines and news sites. Reason text can use `{brand}`, `{official}`, `{tld}`, `{target}`.

## Known-phishing lists

Three lists, all matched on your device. None of them sends anywhere the address you are visiting.

| List | Size | Where it lives |
|---|---|---|
| Bundled Singapore list | ~630 hosts | shipped in `data/sg-blocklist.json`, works offline from the first second |
| [Phishing.Database](https://github.com/Phishing-Database/Phishing.Database) | ~390,000 hosts | downloaded daily, kept in local storage in 64 shards |
| OpenPhish + Phishing Army | a few hundred | downloaded daily |

**Every downloaded list is filtered before a single rule is made from it.** This matters more than it sounds. A public phishing feed lists the host a scam page was found on, and that host is often a platform millions of people use. Measured against the 200,000 most-resolved real domains, the raw Phishing.Database list contains 77 of them, including `sites.google.com`, `firebasestorage.googleapis.com`, `pastebin.com`, `telegra.ph`, `ff.garena.com` (Free Fire) and `banrisul.com.br` (a real Brazilian bank). Blocking the list as published would break all of them.

`data/never-block.json` holds the two subtraction lists, with a note on exactly how each entry was found:

- **tree** -- the host and all its subdomains are never blocked. For names one company controls outright, so no attacker can get a subdomain under them.
- **exact** -- only that one host is spared. For platforms that host other people's pages: `telegra.ph` itself keeps working, but `someone-elses-scam.telegra.ph` is still fair game.

Our own official brand domains and anything ending in `.gov.sg` are subtracted too. After filtering, 1,430 of the 392,179 entries are dropped and **7 popular domains remain on the list, all of which look genuinely malicious** (random-word malware hosts and `googll.store`, a Google typosquat).

Re-run the check whenever you change a feed:

```bash
node tools/fp-audit.js path/to/top-1m.csv 200000
```



- **Bundled Singapore blocklist** (`data/sg-blocklist.json`): hosts from those same feeds that imitate the Singapore brands in `brands.json` (DBS, POSB, OCBC, UOB, SingPass, CPF, IRAS, SingPost, Shopee and so on). Works offline, matches the host and its subdomains, and blocks outright. The global brands (`intl`) are left out on purpose: with them in, one rebuild grew the list from about 640 hosts to over 15,000, all of which the full Phishing.Database list already blocks. Rebuild it with `node tools/update-blocklist.js` (about 3 minutes; `--small` skips the big list), which also regenerates `data/dnr-rules.json`.
- **Daily updates (on by default, switchable in Settings)**: the extension downloads the Phishing.Database active-domains list (about 11 MB the first time), the OpenPhish URL feed and the Phishing Army domain list. Everything is matched on your device. Three hosts appear in `host_permissions` for the downloads: `raw.githubusercontent.com`, `openphish.com` and `phishing.army`.
- The big list is stored in 64 shards and looked up by a hash of the hostname, so checking an address reads a few kilobytes rather than the whole list. That keeps the service worker cheap to wake.
- URLhaus is no longer included: its public download endpoints now return HTTP 410.

## Paste-a-message checker

The popup has a "Got a suspicious message?" box. Paste an SMS, WhatsApp message or email and it scores every link in it plus scam wording (parcel fees, ERP fines, OTP requests and so on), all on your device.

## Optional features (all off by default)

Each one asks Chrome for permission when you switch it on.

- **Check how new a website is**: most scam sites are days old when they are used, while real banks and shops have had their names for years. When on, the registrable domain of each site you visit (`example.com`, never the address or the path) is looked up through [rdap.org](https://rdap.org/), which forwards to the registry's own RDAP service. Answers are cached for a week and a slow or failed lookup adds nothing. A domain under 30 days old adds 30 points: not a warning on its own, but enough to make a page titled "DBS iBanking" with a PIN box on a brand-new domain a full block. Official, trusted, reputable and free-hosting addresses are never looked up.
- **Expand short links**: sends a `HEAD` request to the short-link service and follows redirects. That service learns the link was checked.
- **Google Safe Browsing**: marked hook in `service-worker.js` (`OPTIONAL HOOK`). You supply your own API key. When on, the checked URL is sent to Google.

## Continuous checks

`.github/workflows/tests.yml` runs all four suites on every push, including the real-browser one
against the Chrome on the runner, and fails if a translation key is missing from Chinese or Malay.

`.github/workflows/refresh-blocklist.yml` rebuilds the bundled Singapore list from the public feeds
every Monday and commits it only if it changed, so the snapshot in the repository does not rot. It
re-runs the scoring tests before committing.

## How it looks

The design system lives in `shared/ui.css` as custom properties, written twice: a light theme and a
dark one designed alongside it, not inverted. It follows four rules:

- **Colour means something or it isn't used.** Shield blue is the product and its actions. Green,
  amber and red are safe, careful and danger, and nothing else. The popup takes the colour of its
  verdict as a whole (`body[data-level]`), so the answer is visible before a word is read.
- **A type scale, not one size.** Six steps from 13px to 36px. Section labels are small, uppercase and
  muted; the thing you are meant to read is the biggest thing on screen.
- **Things that belong together sit on one card.** Soft cards on a tinted page; on/off choices are
  switches with their explanation beside them; the protection level is three cards, since it is one
  choice of three.
- **One primary action per screen.** The warning page has exactly one filled button, and its escape
  hatch is small grey text that needs a second click. The popup has one.

Icons are inline SVG or CSS masks rather than emoji: emoji render differently on every platform and
at small sizes they read as decoration. No web fonts or remote assets are loaded, since a font
request would tell a font server about every warning shown. The popup is kept under Chrome's 600px
popup height in its fullest state. Every interactive target is at least 34px with a visible focus
ring, the switches are real checkboxes underneath, and animations stop for anyone who has asked their
system for reduced motion.

## Permissions and why

| Permission | Why |
|---|---|
| `declarativeNetRequest` | Let Chrome block known phishing hosts before the request is sent. The rules come from a packaged file and from the downloaded lists; no browsing data is involved and the extension never sees the requests. |
| `unlimitedStorage` | The Phishing.Database list is about 11 MB, which is over the default storage allowance. Only blocklists are stored, never anything about your browsing. |
| `webNavigation` | Score each top-level navigation, and notice when one of our rules stopped a page so the warning can be shown. |
| `storage` | Settings, allowlist, counters, feed copies and per-tab results. All local. |
| `alarms` | The once-a-day list refresh. |
| `contextMenus` | The "Check this link" menu item. |
| `notifications` | Show the result of "Check this link". |
| `activeTab` | Lets the popup read the address of the tab you are looking at when you click the icon. |
| Content script on `http://*/*`, `https://*/*` | Needed to show the banner, the "do not type here" dialog and link badges, and to hold back typing until the score is known. It runs at `document_start` so the guard is in place before a login form can appear. It scores on this device and sends nothing out, and reads page text only when a login or payment form is present. |
| Host access: `openphish.com`, `phishing.army` | Download the two public phishing lists once a day. Nothing about your browsing is sent. |
| Optional: `safebrowsing.googleapis.com`, `<all_urls>` | Requested only when you enable the matching option. `<all_urls>` is for following short links, whose destination can be anywhere, and for the domain-age lookup, which rdap.org forwards to whichever registry holds the domain. |

Not requested: `tabs`, `history`, `cookies`, `webRequest`, `scripting`, `clipboardWrite`.

## Privacy statement

- Everything runs on your device by default. No URL, page text or setting leaves the browser. The only network traffic is the once-a-day download of two public phishing lists (a plain GET of the list, with no cookies and nothing about you in it).
- No analytics, telemetry, tracking, accounts or remote code. All scripts are packaged in the extension.
- The counters on the settings page are stored locally and can be reset.
- The optional features above (short-link expansion, Google Safe Browsing) contact a server only after you switch them on and approve the permission.
- Settings export/import is a plain JSON file you control. Imported files cannot switch on a network feature; you re-enable those yourself.

## Limitations

- Heuristics, not certainty. It will miss scams that use a clean-looking domain with no Singapore brand cues, and it can flag unusual but legitimate sites. Use "Trust this site" for those.
- By default it does not know how old a domain is, because that needs a network lookup; switch on "Check how new a website is" in Settings for that. Without it, "new domain patterns" only look at the name (digits/years).
- A host on a list is stopped before it loads. A page caught only by the scoring rules may paint briefly before the warning replaces it; typing into a password or payment field is held back until the score is known, but the page is not blanked. In-page content such as QR codes or pictures of links is not checked.
- Session rules learned from the engine are capped at 500 hosts and dynamic feed rules at 4,000, which is well inside Chrome's limits but means a very long browsing session may evict the oldest.
- Inside a frame there is no banner and no link badges: those belong to the page as a whole. A risky frame is only called out once it asks for a password or card details, so a frame that is merely suspicious and asks for nothing passes without comment.
- The dialog is not a focus trap yet. Tab can still reach the page behind it, and Escape only closes it once focus is inside.
- Lookalike detection is tuned to the listed brands. Add others in `data/brands.json`.
- **No heuristic catches every scam, and none can promise zero false alarms.** A brand-new scam site on a clean, ordinary-looking name with no brand in it (`if2bpo.com/monogram/filea/index.html`) looks like any other website until it is reported; only its page content (a brand's title above a password box) or a phishing list gives it away. That is why the daily lists are on by default: run on their own, the heuristics flag about two in three live OpenPhish URLs, and the lists cover the reported rest. In the other direction, a yellow warning still appears on a minority of real sites that share a brand's name (a regional storefront we don't list, a company whose acronym is DBS); "Trust this site" silences it for good.
- Ambiguous brand mentions are deliberately a warning rather than a block. That keeps real sites usable, but it means a scam whose name is a brand beside an unremarkable word (`dbs-paylah2.com`) gets the yellow banner and the "Do not type here" dialog, not the full-page stop, unless something else about it is also wrong.
- Whole-domain typo matching skips official names under 6 letters, so `dbs`, `uob`, `citi` and `posb` are caught by the keyword rules rather than by spelling distance.
- A near-miss spelling in a subdomain of an ordinary company domain is not flagged (`api-payow.staging-technologies.com` scores 15). Catching it would also flag real services such as `saservices.dell.com`. Lookalikes on hosting providers, and in the registered domain itself, are still caught.
- Brand assets on cloud storage get a yellow banner rather than silence, because phishing pages are hosted there too. That is a deliberate cost of 24 warnings across 150,000 real domains.
- Public lists lag behind brand-new scam sites, and a site only appears once someone has reported it. The heuristics are what catch new ones. Host-level matches on the OpenPhish list are skipped for shorteners and free hosting.
- The bundled list is a snapshot (see `generated` in the file). The daily updates keep the OpenPhish and Phishing Army parts fresh; rebuild the bundle for the rest.
- The on-device Phishing Army filter uses a fast keyword check, so it catches fewer typo-squats than the full build tool.
- The report button opens `https://www.scamshield.gov.sg/`. If the official reporting page moves, change `REPORT_URL` in `popup/popup.js`.
- Only Chrome/Chromium (Manifest V3) has been targeted. `tests/browser-test.js` and `tools/screenshots.js` open every page in a real Chrome, but they cannot click through a real toolbar popup. Load it and walk through "Try it locally" before relying on it.
- Practice-page lesson text is English only; the interface around it is translated.

## Try it locally

The two demo pages are harmless: no network, no real login, nothing sent anywhere.

1. In Settings, switch on "Also check addresses on my own computer".
2. Serve the demo folder: `cd tests/demo` then `python -m http.server 8000`.
3. Open `http://127.0.0.1:8000/dbs-login.html` and click the password box. The "Do not type here"
   dialog should appear, and a keystroke before the check finishes should not land in the field.
4. Open `http://127.0.0.1:8000/iframe-page.html`. The noticeboard page itself is innocent; the
   sign-in box inside it is a separate document. The dialog should appear over that box while the
   address bar still shows the noticeboard. That gap is the whole trick, and it is why each frame
   is checked on its own.

## Screenshots

Captured from the extension running in a real Chrome, not mocked up. Re-generate them with
`node tools/screenshots.js` after changing the interface.

The full-page warning, which is what most people will actually see:

![The warning page](docs/screenshots/warning.png)

The same page in dark mode. The theme is a repaint of the colour tokens, not an inversion:

![The warning page in dark mode](docs/screenshots/warning-dark.png)

The toolbar popup, with the score, the reasons and a way to reach the real site:

<img src="docs/screenshots/popup.png" width="360" alt="The toolbar popup">

A fake bank login on an ordinary-looking address. The red banner is drawn as soon as the page
loads, and because the page asks for a PIN, "Do not type here" covers the form before anyone can
click into it:

![The in-page banner and dialog](docs/screenshots/banner.png)

Settings:

![The settings page](docs/screenshots/settings.png)

The scam-or-genuine quiz, with the first message answered:

![The scam practice quiz](docs/screenshots/practice.png)

The welcome page a first install opens:

![The welcome page](docs/screenshots/welcome.png)

## Publishing

`node tools/package.js` builds the Chrome Web Store upload (`dist/sg-phishguard-<version>.zip`,
only the files the extension runs on), and `node tools/screenshots.js --store` the store's 1280x800
screenshots and 440x280 promo tile. [docs/chrome-web-store.md](docs/chrome-web-store.md) has the
listing text, a justification for every permission, the privacy answers and the steps; the privacy
policy is [PRIVACY.md](PRIVACY.md).

## Folder layout

```
manifest.json
background/   engine.js (scoring), service-worker.js
content/      content.js (banner, form guard, link badges)
popup/        toolbar popup
options/      settings page
warning/      full-page interstitial
practice/     scam-or-genuine quiz (samples.js holds the messages)
welcome/      first-run page
shared/       design system (ui.css), settings, i18n helper
data/         brands.json, rules.json, never-block.json (what a feed may never block),
              sg-blocklist.json, dnr-rules.json
i18n/         en.json, zh.json, ms.json
icons/
tests/        run-tests.js (scoring), smoke-worker.js (service worker), smoke-content.js (page +
              frame behaviour), browser-test.js (real Chrome), demo/ (two harmless pages to try it on)
tools/        update-blocklist.js (rebuild the bundled list), build-dnr.js (rules Chrome enforces),
              fp-audit.js (measure false positives against real domains),
              recall-audit.js (measure detection against real phishing lists),
              screenshots.js (README and store images), package.js (store upload)
docs/         screenshots/, chrome-web-store.md
PRIVACY.md    the privacy policy the store listing links to
```
