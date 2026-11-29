/* SG PhishGuard scoring engine.
 * Pure functions, no browser APIs: loaded by the service worker (importScripts) and by Node tests.
 * analyze(url, opts) -> { score 0-100, level 'ok'|'warn'|'block', reasons[], brand, ... }
 * Weights, reasons and brand data live in data/rules.json and data/brands.json. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PG = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_THRESHOLDS = {
    low: { block: 80, warn: 50 },
    medium: { block: 70, warn: 40 },
    high: { block: 60, warn: 30 }
  };

  // Two-letter country TLDs preceded by these labels are treated as one public suffix (com.sg, gov.uk ...).
  const SLD = new Set(['com', 'co', 'org', 'net', 'edu', 'gov', 'ac', 'or', 'ne', 'go', 'mil', 'gob', 'govt', 'per', 'biz']);

  const CONFUSABLES = {
    'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x',
    'і': 'i', 'ј': 'j', 'ѕ': 's', 'һ': 'h', 'ԁ': 'd', 'ӏ': 'l', 'ɡ': 'g',
    'α': 'a', 'ο': 'o', 'ν': 'v', 'ρ': 'p', 'τ': 't', 'ι': 'i', 'κ': 'k',
    'ı': 'i', 'ⅼ': 'l', 'ɑ': 'a'
  };
  const LEET = { '0': 'o', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '$': 's', '@': 'a' };

  // ---------- small helpers ----------
  function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }

  function punyDecode(input) {
    const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700;
    const adapt = (delta, num, first) => {
      delta = first ? Math.floor(delta / damp) : delta >> 1;
      delta += Math.floor(delta / num);
      let k = 0;
      while (delta > (((base - tMin) * tMax) >> 1)) { delta = Math.floor(delta / (base - tMin)); k += base; }
      return Math.floor(k + ((base - tMin + 1) * delta) / (delta + skew));
    };
    try {
      const out = [];
      let n = 128, i = 0, bias = 72;
      let basic = input.lastIndexOf('-');
      if (basic < 0) basic = 0;
      for (let j = 0; j < basic; j++) out.push(input.charCodeAt(j));
      for (let idx = basic > 0 ? basic + 1 : 0; idx < input.length;) {
        const oldi = i;
        let w = 1;
        for (let k = base; ; k += base) {
          if (idx >= input.length) return null;
          const c = input.charCodeAt(idx++);
          const digit = c - 48 < 10 ? c - 22 : c - 65 < 26 ? c - 65 : c - 97 < 26 ? c - 97 : base;
          if (digit >= base) return null;
          i += digit * w;
          const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
          if (digit < t) break;
          w *= base - t;
        }
        const len = out.length + 1;
        bias = adapt(i - oldi, len, oldi === 0);
        n += Math.floor(i / len);
        i %= len;
        out.splice(i++, 0, n);
      }
      return String.fromCodePoint(...out);
    } catch (e) { return null; }
  }

  function fold(s) {
    return s.normalize('NFKC').split('').map((c) => CONFUSABLES[c] || c).join('')
      .normalize('NFD').replace(/[̀-ͯ]/g, '');
  }

  function entropy(s) {
    const freq = {};
    for (const c of s) freq[c] = (freq[c] || 0) + 1;
    return -Object.values(freq).reduce((sum, n) => sum + (n / s.length) * Math.log2(n / s.length), 0);
  }

  function safeDecode(s) {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  }

  function parseHost(host, extraSuffixes) {
    const labels = host.split('.');
    let suffixLen = 1;
    if (labels.length >= 2) {
      const last = labels[labels.length - 1], second = labels[labels.length - 2];
      if (last.length === 2 && SLD.has(second)) suffixLen = 2;
    }
    for (const s of extraSuffixes || []) {
      if (host === s || host.endsWith('.' + s)) suffixLen = Math.max(suffixLen, s.split('.').length);
    }
    const tail = (n) => labels.slice(-n).join('.');
    if (labels.length <= suffixLen) return { labels, suffix: host, name: '', registrable: host, sub: [] };
    const reg = suffixLen + 1;
    return {
      labels, suffix: tail(suffixLen), name: labels[labels.length - reg],
      registrable: tail(reg), sub: labels.slice(0, labels.length - reg)
    };
  }

  function isIpHost(host) { return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('['); }

  function isLocalHost(host) {
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
    if (host === '[::1]') return true;
    const m = host.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
    if (!m) return false;
    const a = +m[1], b = +m[2];
    return a === 127 || a === 10 || a === 0 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  }

  function hostMatches(host, domain) { return host === domain || host.endsWith('.' + domain); }

  function stripDigits(s) { return s.replace(/^\d+|\d+$/g, ''); }

  function fmt(str, params) {
    return String(str).replace(/\{(\w+)\}/g, (m, k) => (params && params[k] != null ? params[k] : m));
  }

  function normUrl(raw) {
    try {
      const u = new URL(raw);
      return (u.hostname + u.pathname.replace(/\/+$/, '') + u.search).toLowerCase();
    } catch (e) { return String(raw).toLowerCase(); }
  }

  // ---------- brand matching ----------
  function tokenMatches(token, kw, affixes) {
    for (const cand of new Set([token, stripDigits(token)])) {
      if (!cand) continue;
      if (cand === kw) return true;
      if (kw.length >= 6 && cand.includes(kw)) return true;
      if (cand.startsWith(kw) && affixes.has(cand.slice(kw.length))) return true;
      if (cand.endsWith(kw) && affixes.has(cand.slice(0, -kw.length))) return true;
    }
    return false;
  }

  function exactMatch(label, kws, affixes) {
    const toks = label.split('-').filter(Boolean);
    const compact = label.replace(/-/g, '');
    for (const kw of kws) {
      for (const t of toks) if (tokenMatches(t, kw, affixes)) return true;
      if (kw.length >= 6 && compact.includes(kw)) return true;
    }
    return false;
  }

  function leetVariants(label) {
    const base = label.replace(/[03457$@8]/g, (c) => LEET[c] || c);
    if (base === label && !label.includes('1')) return [];
    return [...new Set([base.replace(/1/g, 'l'), base.replace(/1/g, 'i')])].filter((v) => v !== label);
  }

  function asciiLookalikes(label) {
    return [label.replace(/rn/g, 'm'), label.replace(/vv/g, 'w'), label.replace(/l/g, 'i'), label.replace(/i/g, 'l')]
      .filter((v) => v !== label);
  }

  function dupChar(token, kw) {
    for (let i = 0; i < kw.length; i++) if (kw.slice(0, i + 1) + kw.slice(i) === token) return true;
    return false;
  }

  function typoMatch(label, brand) {
    for (const t0 of label.split('-')) {
      const t = stripDigits(t0);
      if (!t || (brand.benign || []).includes(t)) continue;
      for (const kw of brand.keywords) {
        if (kw.length <= 4) { if (dupChar(t, kw)) return true; continue; }
        if (t.length < 5 || t === kw) continue;
        const max = kw.length >= 8 ? 2 : 1;
        const d = levenshtein(t, kw);
        // The first letter must match. Changing it usually produces an unrelated real word
        // (saynow/paynow, karousell/carousell), while squats keep the opening and add to it.
        if (d >= 1 && d <= max && t[0] === kw[0] && Math.abs(t.length - kw.length) <= 1) return true;
      }
    }
    return false;
  }

  const KIND_RANK = { domain: 4, subdomain: 4, digit: 3, homoglyph: 3, typo: 2, cdnSub: 1, otherTld: 1 };

  function hostBrandMatches(ctx, data, affixes, scamAffixes) {
    const { parts, tld } = ctx;
    const subs = parts.sub.filter((l) => l !== 'www');
    const hostLabels = [...subs, parts.name].filter(Boolean);
    const hasSignal = ctx.suspiciousTld ||
      hostLabels.some((l) => l.split('-').some((t) => scamAffixes.has(stripDigits(t))));
    const onInfra = ctx.onInfra;
    const decoded = parts.labels.map((l) => (l.startsWith('xn--') ? punyDecode(l.slice(4)) : null));
    const results = [];

    for (const brand of data.brands) {
      let best = null;
      const consider = (kind, weak) => {
        if (weak && !hasSignal) return;
        if (kind === 'subdomain' && onInfra && !hasSignal) kind = 'cdnSub';
        if (!best || KIND_RANK[kind] > KIND_RANK[best.kind]) best = { brand, kind, weak };
      };
      // A brand can demand a second word before any match counts, so a generic keyword such as "gov"
      // needs "sg" beside it (sg-gov-refund.vip matches; gov.teams.microsoft.us does not).
      if (brand.requires && !brand.requires.some((tok) =>
        hostLabels.some((l) => l.split('-').some((t) => stripDigits(t) === tok)))) continue;
      const sets = [[brand.keywords || [], false], [brand.weakKeywords || [], true]];
      for (const [kws, weak] of sets) {
        if (!kws.length) continue;
        // allowTypo only on the registered name: a near-miss spelling in a subdomain of someone else's
        // domain is almost always a real service (saservices.dell.com vs SP Services), not a squat.
        const check = (label, where, allowTypo) => {
          if (exactMatch(label, kws, affixes)) return consider(where, weak);
          // Digit-for-letter matching is for distinctive names only: on a short generic word it hits
          // unrelated real domains (net52.cc read as "nets").
          if (!weak && /[0-9$@]/.test(label) && leetVariants(label).some((v) => exactMatch(v, kws.filter((k) => !/\d/.test(k)), affixes))) {
            return consider('digit', weak);
          }
          if (asciiLookalikes(label).some((v) => exactMatch(v, kws, affixes))) return consider('homoglyph', weak);
          if (!weak && allowTypo && typoMatch(label, brand)) return consider('typo', weak);
        };
        // On a hosting provider every label left of the provider's own domain is chosen by whoever
        // signed up, so a near-miss spelling there is a squat (citiibank-loggin.ondigitalocean.app).
        for (const l of subs) check(l, 'subdomain', ctx.userHosted);
        if (parts.name) check(parts.name, 'domain', true);
        // IDN lookalikes: decode punycode labels and fold confusables to ASCII
        parts.labels.forEach((l, i) => {
          if (!decoded[i]) return;
          const f = fold(decoded[i]);
          if (f !== l && exactMatch(f.replace(/[^a-z0-9-]/g, ''), kws, affixes)) consider('homoglyph', weak);
        });
      }
      // A bare brand name on a TLD we don't list is ambiguous: big brands own many country domains
      // (shopee.co.th), so warn instead of blocking -- unless the host also carries a scam word or a
      // suspicious TLD. Government brands are excluded: they only ever use .gov.sg.
      // Only for country-style suffixes and .com: a bare brand name on something like uob.info is
      // not a plausible regional site, so that stays a block.
      const sfx = parts.suffix;
      const countryLike = sfx === 'com' || /^[a-z]{2}$/.test(sfx) || /^(com|co|net|org|or|ne|go)\.[a-z]{2}$/.test(sfx);
      if (best && best.kind === 'domain' && countryLike && !brand.gov && !ctx.suspiciousTld && !hasSignal &&
          (brand.keywords || []).includes(parts.name)) {
        best.kind = 'otherTld';
      }
      if (best) results.push(best);
    }

    // Whole-domain typosquat against official domains.
    if (parts.name && parts.name.length >= 4) {
      for (const brand of data.brands) {
        if (results.some((r) => r.brand === brand) || (brand.benign || []).includes(parts.name)) continue;
        for (const dom of brand.domains) {
          const oname = dom.split('.')[0];
          // Short official names are left to the keyword rules. At 4 letters a 2-edit distance also
          // matches plenty of unrelated real domains (citrix.com/citi.com, grok.com/grab.com).
          if (oname.length < 6 || dom === 'gov.sg') continue;
          const reg = parts.registrable;
          if (reg === dom) continue;
          const d = levenshtein(reg, dom);
          const maxD = reg.length >= 12 ? 2 : 1;
          if (d >= 1 && d <= maxD && d / Math.max(reg.length, dom.length) <= 0.17 && reg[0] === dom[0]) {
            results.push({ brand, kind: 'typo', weak: false });
            break;
          }
        }
      }
    }
    return results;
  }

  function pathBrandMatch(ctx, data) {
    const toks = new Set(ctx.pathQuery.split(/[^a-z0-9]+/).filter(Boolean));
    const compact = ctx.pathQuery.replace(/[^a-z0-9]/g, '');
    for (const brand of data.brands) {
      for (const kw of brand.keywords || []) {
        if (toks.has(kw) || (kw.length >= 6 && compact.includes(kw))) return brand;
      }
    }
    return null;
  }

  function pageBrandMatch(page, data) {
    const hay = fold(`${page.title || ''} ${page.text || ''}`.toLowerCase());
    for (const brand of data.brands) {
      for (const kw of brand.keywords || []) {
        const re = kw.length >= 6 ? kw : `\\b${kw}\\b`;
        if (new RegExp(re).test(hay)) return brand;
      }
    }
    return null;
  }

  // ---------- main entry ----------
  function brandInfo(brand) {
    return brand ? { id: brand.id, name: brand.name, official: brand.domains[0], officialUrl: 'https://' + brand.domains[0] + '/' } : null;
  }

  function thresholdsFor(sensitivity, rulesData) {
    const t = (rulesData && rulesData.thresholds) || DEFAULT_THRESHOLDS;
    return t[sensitivity] || t.medium;
  }

  function analyze(rawUrl, opts) {
    opts = opts || {};
    const rulesData = opts.rules, data = opts.brands;
    const th = thresholdsFor(opts.sensitivity, rulesData);
    const base = { url: rawUrl, host: '', score: 0, level: 'ok', reasons: [], brand: null, official: false, trusted: false, thresholds: th };
    const rule = (id) => rulesData.rules.find((r) => r.id === id);
    const hits = [];
    let skipShape = false; // set once the host is known to be a cloud/CDN provider
    const add = (id, params, weightOverride) => {
      const r = rule(id);
      if (!r) return;
      if (r.group === 'shape' && skipShape) return;
      hits.push({ id, weight: weightOverride != null ? weightOverride : r.weight, params: params || {}, group: r.group || null });
    };
    const finish = (extra) => {
      const caps = rulesData.groupCaps || {};
      const groups = {};
      let sum = 0;
      for (const h of hits) {
        if (h.group) groups[h.group] = (groups[h.group] || 0) + h.weight;
        else sum += h.weight;
      }
      for (const g of Object.keys(groups)) sum += Math.min(groups[g], caps[g] != null ? caps[g] : groups[g]);
      const score = Math.min(100, Math.round(sum));
      const level = score >= th.block ? 'block' : score >= th.warn ? 'warn' : 'ok';
      const reasons = hits.slice().sort((a, b) => b.weight - a.weight);
      return Object.assign({}, base, { score, level, reasons }, extra);
    };

    let u;
    try { u = new URL(rawUrl); } catch (e) { return Object.assign(base, { unsupported: true }); }
    if (['data:', 'javascript:', 'vbscript:'].includes(u.protocol)) { add('data_url'); return finish({ host: u.protocol }); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return Object.assign(base, { unsupported: true });

    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    base.host = host;

    // Never warn on the user's trusted sites or official domains from the data file.
    for (const t of opts.allowlist || []) {
      if (hostMatches(host, String(t).toLowerCase())) return Object.assign(base, { trusted: true });
    }
    if (isLocalHost(host) && !opts.scoreLocal) return Object.assign(base, { local: true });
    for (const brand of data.brands) {
      if (brand.domains.some((d) => hostMatches(host, d))) return Object.assign(base, { official: true, brand: brandInfo(brand) });
    }

    const freeRule = rule('free_hosting');
    const parts = parseHost(host, freeRule ? freeRule.hosts : []);
    const decodedPath = safeDecode(u.pathname).toLowerCase();
    const decodedQuery = safeDecode(u.search).toLowerCase();
    const reputable = (data.reputable || []).some((d) => hostMatches(host, d));
    const tld = parts.suffix.split('.').pop();
    const tldRule = rule('suspicious_tld');
    // Cloud storage, CDN and analytics providers. Brands keep assets under the provider's own domain
    // (lazada.obs.myhuaweicloud.com), which has the same shape as dbs.secure-login.xyz. Provider
    // hostnames are also machine-generated, so the "how does this name look" rules are skipped here.
    const onInfra = (data.infra || []).some((d) => hostMatches(parts.registrable, d));
    skipShape = onInfra;
    const userHosted = !!(freeRule && freeRule.hosts.some((h) => parts.suffix === h || parts.suffix.endsWith('.' + h)));
    const ctx = {
      parts, tld, host, reputable, onInfra, userHosted,
      suspiciousTld: !!(tldRule && tldRule.tlds.includes(tld)),
      pathQuery: decodedPath + decodedQuery
    };
    const targets = {
      host, path: decodedPath, query: decodedQuery, pathquery: ctx.pathQuery,
      url: host + ctx.pathQuery, text: opts.page ? fold(`${opts.page.title || ''} ${opts.page.text || ''}`.toLowerCase()) : ''
    };
    const affixes = new Set(data.affixes || []);
    const scamAffixes = new Set(data.scamAffixes || []);
    const ipHost = isIpHost(host);
    let bestBrand = null;

    // --- generic structure rules ---
    if (ipHost && !isLocalHost(host)) add('ip_host');
    if (rawUrl.length > (rule('long_url').min)) add('long_url');
    if (rawUrl.length > (rule('very_long_url').min)) add('very_long_url');
    if (parts.sub.filter((l) => l !== 'www').length >= rule('many_subdomains').min) add('many_subdomains');
    if (u.username || u.password) add('at_sign');
    if (u.protocol === 'http:') add('no_https');
    const hostName = parts.sub.concat(parts.name).join('.');
    // Punycode labels carry hyphens and digits as part of the encoding, so the "how does this name
    // look" rules below would fire on every non-Latin domain. They are judged on the decoded name.
    const puny = parts.labels.filter((l) => l.startsWith('xn--'));
    if (!puny.length && (hostName.match(/-/g) || []).length >= rule('hyphen_abuse').min) add('hyphen_abuse');
    if (puny.length) {
      add('punycode');
      const decoded = puny.map((l) => punyDecode(l.slice(4))).filter(Boolean).join('');
      // Latin letters mixed with another script inside one name is the lookalike trick itself.
      if (/[a-z]/i.test(decoded) && /[^\u0000-ɏ]/.test(decoded)) add('mixed_script');
    }
    if (!ipHost && !puny.length && parts.name.length >= 10) {
      const vowels = (parts.name.match(/[aeiou]/g) || []).length / parts.name.length;
      const digits = (parts.name.match(/\d/g) || []).length / parts.name.length;
      if (entropy(parts.name) >= 3.2 && (vowels < 0.25 || digits >= 0.25)) add('random_string');
    }
    if (!ipHost && (/^[a-z-]{3,}\d{2,}$/.test(parts.name) || /20[2-3]\d/.test(parts.name))) add('new_domain_pattern');
    if (ctx.suspiciousTld) add('suspicious_tld', { tld });

    // --- host-list rules ---
    for (const id of ['shortener', 'free_hosting', 'messaging_link']) {
      const r = rule(id);
      const strip = host.replace(/^www\./, '');
      const hit = r.suffix ? r.hosts.some((h) => hostMatches(host, h)) : r.hosts.includes(strip);
      if (hit) add(id);
    }

    // --- brand impersonation ---
    // Some real businesses contain one of our brand words honestly: Vietcombank calls its app
    // "digibank", tranche.finance has a "dbs" subdomain. Listing the registrable domain in
    // brands.json "brandExempt" turns brand matching off for it, and nothing else.
    const brandExempt = (data.brandExempt || []).some((d) => hostMatches(host, d));
    if (!ipHost && !brandExempt) {
      const matches = hostBrandMatches(ctx, data, affixes, scamAffixes)
        .sort((a, b) => KIND_RANK[b.kind] - KIND_RANK[a.kind]);
      const ruleFor = { domain: 'brand_in_domain', subdomain: 'brand_in_subdomain', digit: 'digit_swap', homoglyph: 'homoglyph_brand', typo: 'typosquat', otherTld: 'brand_other_tld', cdnSub: 'brand_on_cdn' };
      // Only the strongest match is reported. A name can resemble two brands at once --
      // "singpost-redelivery" is SingPost exactly and SingPass by two edits -- and telling someone
      // their SingPost scam is also pretending to be SingPass helps nobody. One clear accusation.
      const best = matches[0];
      if (best) {
        add(ruleFor[best.kind], { brand: best.brand.name, official: best.brand.domains[0] });
        bestBrand = best.brand;
        if (best.brand.gov && !host.endsWith('.gov.sg')) add('gov_lookalike', { brand: best.brand.name });
      }
    }
    if (!bestBrand && !reputable && !brandExempt) {
      const pb = pathBrandMatch(ctx, data);
      if (pb) { add('brand_in_path', { brand: pb.name, official: pb.domains[0] }); bestBrand = pb; }
    }

    // --- regex rules (themes, urgent words, page text) ---
    const hasForm = !!(opts.page && (opts.page.hasLogin || opts.page.hasPayment));
    for (const r of rulesData.rules) {
      if (r.type !== 'regex') continue;
      if (r.pathBased && reputable) continue;
      if (r.target === 'text' && (!opts.page || (r.requiresForm && !hasForm))) continue;
      const hay = targets[r.target];
      if (!hay) continue;
      if (new RegExp(r.pattern, r.flags || 'i').test(hay)) add(r.id);
    }

    // --- page content: brand name shown on an unofficial page with a login/payment form ---
    if (hasForm && !hits.some((h) => ['brand_in_domain', 'brand_in_subdomain', 'digit_swap', 'homoglyph_brand', 'typosquat'].includes(h.id))) {
      const pgb = pageBrandMatch(opts.page, data);
      if (pgb) { add('brand_in_page', { brand: pgb.name, official: pgb.domains[0] }); bestBrand = bestBrand || pgb; }
    }

    // --- hidden redirects: ?url=https://other-site ---
    if (!reputable) {
      const redirNames = /^(url|u|redirect|redir|redirect_uri|redirect_url|next|return|returnurl|return_url|target|dest|destination|link|goto|continue|forward|to|out|r)$/i;
      for (const [k, v] of u.searchParams) {
        if (!redirNames.test(k) || !/^(https?:)?\/\//i.test(v)) continue;
        let tu; try { tu = new URL(v, u); } catch (e) { continue; }
        if (parseHost(tu.hostname.toLowerCase(), []).registrable === parts.registrable) continue;
        add('redirect_param', { target: tu.hostname });
        if (!opts._depth) {
          const nested = analyze(tu.href, Object.assign({}, opts, { _depth: 1, page: null }));
          if (nested.score >= th.warn && !nested.official && !nested.trusted) {
            add('redirect_to_risky', { target: tu.hostname }, Math.round(nested.score * rule('redirect_to_risky').weight / 100));
            bestBrand = bestBrand || (nested.brand ? { id: nested.brand.id, name: nested.brand.name, domains: [nested.brand.official] } : null);
          }
        }
        break;
      }
    }

    // --- optional threat feeds (matched locally) ---
    if (opts.feeds && opts.feeds.length) {
      const nu = normUrl(rawUrl);
      const shared = hits.some((h) => h.id === 'shortener' || h.id === 'free_hosting');
      // Parent domains too (a.b.evil.com is covered by an evil.com entry), down to the registrable domain.
      const chain = [];
      for (let i = 0; i <= parts.labels.length - 2; i++) chain.push(parts.labels.slice(i).join('.'));
      for (const f of opts.feeds) {
        if (f.urls.has(nu)) { add('feed_url', { feed: f.name }); break; }
        if (shared && !f.strong) continue;
        // strong feeds list hosts already known to imitate a brand: block outright
        if (f.strong ? chain.some((c) => f.hosts.has(c)) : f.hosts.has(host)) {
          // A feed may carry its own wording (rule id "feed_<name>"); otherwise use the general one.
          const own = 'feed_' + f.name;
          add(rule(own) ? own : 'feed_host', { feed: f.name }, f.strong ? 100 : undefined);
          break;
        }
      }
    }
    for (const h of opts.extraHits || []) add(h.id, h.params);

    return finish({ brand: brandInfo(bestBrand), registrable: parts.registrable });
  }

  // A big downloaded list is split into 64 shards so the service worker only ever loads the slice
  // that could contain the host in front of it. Build and runtime must agree, so it lives here.
  const SHARDS = 64;
  function shardOf(host) {
    let h = 2166136261;
    for (let i = 0; i < host.length; i++) { h ^= host.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % SHARDS).toString(16).padStart(2, '0');
  }

  // Every name a feed entry could match: the host itself and each parent up to the registrable part.
  function hostChain(host) {
    const labels = host.split('.');
    const out = [];
    for (let i = 0; i <= labels.length - 2; i++) out.push(labels.slice(i).join('.'));
    return out;
  }

  // Public feeds list the host a scam page was found on, which is sometimes a platform millions of
  // people use (sites.google.com, firebasestorage.googleapis.com, pastebin.com). Blocking one of
  // those would break ordinary browsing, so they are subtracted before any rule is made.
  // data/never-block.json explains where its two lists came from.
  function filterNeverBlock(hosts, neverBlock, brandsData) {
    const tree = new Set([
      ...(neverBlock.tree || []), 'gov.sg',
      ...(brandsData ? brandsData.brands.flatMap((b) => b.domains) : []),
      ...(brandsData ? (brandsData.reputable || []) : [])
    ]);
    const exact = new Set(neverBlock.exact || []);
    const kept = [];
    for (const raw of hosts) {
      const h = String(raw).toLowerCase().trim();
      if (!h || h[0] === '#' || exact.has(h)) continue;
      if (!hostChain(h).some((c) => tree.has(c))) kept.push(h);
    }
    return kept;
  }

  // Picks hosts out of a big phishing-domain list that imitate one of our brands.
  // fast=true uses a cheap keyword prefilter (for the browser); fast=false runs every host through analyze (for the build tool).
  function filterBrandHosts(hosts, data, rulesData, fast) {
    const kws = [...new Set(data.brands.flatMap((b) => (b.keywords || []).concat(b.weakKeywords || [])))].filter((k) => k !== 'gov' && k.length >= 3);
    const BR = ['brand_in_domain', 'brand_in_subdomain', 'digit_swap', 'homoglyph_brand', 'typosquat'];
    const out = [];
    for (const h of hosts) {
      if (!/^[a-z0-9.-]+$/.test(h) || h.length > 100) continue;
      if (fast) {
        const c = h.replace(/[-.]/g, '');
        const l = c.replace(/[03457$@8]/g, (x) => LEET[x]).replace(/1/g, 'l');
        if (!kws.some((k) => c.includes(k) || l.includes(k)) && !h.includes('xn--')) continue;
      }
      const r = analyze('https://' + h + '/', { brands: data, rules: rulesData, sensitivity: 'medium' });
      if (r.official || !r.brand || r.brand.id === 'govsg' && !/gov-?sg/.test(h)) continue;
      if (r.reasons.some((x) => BR.includes(x.id))) out.push(h);
    }
    return out;
  }

  // Finds SG scam phrases in free text (SMS / WhatsApp / email) using the same theme rules as URLs.
  function scoreText(text, rulesData) {
    const hay = fold(String(text).toLowerCase());
    const hits = [];
    for (const r of rulesData.rules) {
      if (r.type === 'regex' && r.group === 'theme' && new RegExp(r.pattern, r.flags || 'i').test(hay)) hits.push({ id: r.id, weight: r.weight });
    }
    if (/(urgent|immediately|within 24 hours|act now|last warning|final notice)/i.test(hay)) hits.push({ id: 'urgent_words', weight: 12 });
    if (/(otp|password|pin number|card number|cvv)/i.test(hay) && /(share|send|give|provide|enter|reply|verify|confirm)/i.test(hay)) hits.push({ id: 'text_urgent', weight: 15 });
    const sum = Math.min(100, hits.filter((h) => h.id.startsWith('theme_')).slice(0, 2).reduce((s, h) => s + h.weight, 0) +
      hits.filter((h) => !h.id.startsWith('theme_')).reduce((s, h) => s + h.weight, 0));
    return { score: sum, hits };
  }

  return { shardOf, hostChain, filterNeverBlock, SHARDS, filterBrandHosts, scoreText, analyze, levenshtein, punyDecode, fold, parseHost, entropy, normUrl, fmt, thresholdsFor, hostMatches, DEFAULT_THRESHOLDS };
});
