/* Measures how much real phishing the heuristics catch on their own.
 *
 *   node tools/recall-audit.js <phishing-urls.txt> [phishing-domains.txt] [sample] [--show-misses]
 *
 * The other half of tools/fp-audit.js. That one asks "how often do we accuse a real site?"; this
 * one asks "how often do we notice a real scam?". Both lists are plain text, one entry per line:
 *   - a URL list such as the OpenPhish feed      https://openphish.com/feed.txt
 *   - a domain list such as Phishing.Database    https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-domains-ACTIVE.txt
 * Download them yourself; this script contacts nothing and never visits any of the addresses.
 *
 * Scoring is heuristics only: no downloaded feed and no bundled list, because the point is to see
 * what the engine would catch on the day a scam site is new and on nobody's list yet. (With the
 * lists switched on, the extension blocks every entry on them outright.)
 */
const fs = require('fs');
const path = require('path');
const PG = require('../background/engine.js');

const root = path.join(__dirname, '..');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const showMisses = process.argv.includes('--show-misses');
const [urlFile, domainFile, sampleArg] = args;
if (!urlFile) {
  console.error('Usage: node tools/recall-audit.js <phishing-urls.txt> [phishing-domains.txt] [sample] [--show-misses]');
  process.exit(2);
}
const brands = JSON.parse(fs.readFileSync(path.join(root, 'data/brands.json'), 'utf8'));
const rules = JSON.parse(fs.readFileSync(path.join(root, 'data/rules.json'), 'utf8'));

function report(name, urls) {
  let flagged = 0, blocked = 0;
  const byRule = {}, misses = [];
  for (const u of urls) {
    const r = PG.analyze(u, { brands, rules, sensitivity: 'medium', feeds: [] });
    if (r.level !== 'ok') flagged++; else misses.push(u);
    if (r.level === 'block') blocked++;
    for (const x of r.reasons) byRule[x.id] = (byRule[x.id] || 0) + 1;
  }
  const pct = (n) => (n / (urls.length || 1) * 100).toFixed(1) + '%';
  console.log(`\n${name}: ${urls.length} phishing addresses`);
  console.log(`  warned or blocked: ${flagged} (${pct(flagged)})`);
  console.log(`  blocked outright:  ${blocked} (${pct(blocked)})`);
  console.log('  rules firing: ' + Object.entries(byRule).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => k + '=' + v).join(' '));
  if (showMisses) misses.slice(0, 80).forEach((u) => console.log('    missed  ' + u.slice(0, 120)));
}

const urls = fs.readFileSync(urlFile, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => /^https?:\/\//i.test(l));
report(path.basename(urlFile), urls);

if (domainFile) {
  const all = fs.readFileSync(domainFile, 'utf8').split(/\r?\n/).map((l) => l.trim().toLowerCase())
    .filter((l) => l && l[0] !== '#' && /^[a-z0-9.-]+$/.test(l));
  const want = +sampleArg || 20000;
  const step = Math.max(1, Math.floor(all.length / want));
  const sample = [];
  for (let i = 0; i < all.length && sample.length < want; i += step) sample.push('https://' + all[i] + '/');
  report(`${path.basename(domainFile)} (every ${step}th of ${all.length}, scored as bare domains)`, sample);
}
