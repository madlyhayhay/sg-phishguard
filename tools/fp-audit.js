/* Measures false positives against a list of real-world domains.
 *
 *   node tools/fp-audit.js <path-to-list.csv> [howMany]
 *
 * The list is any file with one domain per line, optionally "rank,domain" (the format used by the
 * Cisco Umbrella top-1m list and by Tranco). Nothing is downloaded and nothing is contacted: every
 * domain is scored offline as a bare https://host/.
 *
 * Why this exists: tests/run-tests.js uses a hand-written corpus that the rule weights were tuned
 * against, so it cannot tell you the real false-positive rate. This can. Any domain that reaches the
 * block tier here is a bug worth fixing -- a full-page scam warning on a site someone uses every day
 * destroys their trust in every later warning.
 *
 * Get a list (either works):
 *   https://s3-us-west-1.amazonaws.com/umbrella-static/top-1m.csv.zip
 *   https://tranco-list.eu/
 */
const fs = require('fs');
const path = require('path');
const PG = require('../background/engine.js');

const root = path.join(__dirname, '..');
const listPath = process.argv[2];
if (!listPath) {
  console.error('Usage: node tools/fp-audit.js <path-to-list.csv> [howMany]');
  process.exit(2);
}
const brands = JSON.parse(fs.readFileSync(path.join(root, 'data/brands.json'), 'utf8'));
const rules = JSON.parse(fs.readFileSync(path.join(root, 'data/rules.json'), 'utf8'));
let bundled = { name: 'bundled', strong: true, urls: new Set(), hosts: new Set() };
try {
  const bl = JSON.parse(fs.readFileSync(path.join(root, 'data/sg-blocklist.json'), 'utf8'));
  bundled.hosts = new Set(bl.hosts);
} catch (e) { console.log('(no bundled blocklist found, auditing heuristics only)'); }

const limit = +process.argv[3] || 20000;
const hosts = fs.readFileSync(listPath, 'utf8').split(/\r?\n/).slice(0, limit)
  .map((l) => {
    const parts = l.trim().split(',');
    return (parts.length > 1 ? parts[1] : parts[0]).trim().toLowerCase();
  })
  .filter((h) => h && /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(h));

const hits = { warn: [], block: [] };
const byRule = {};
for (const h of hosts) {
  const r = PG.analyze('https://' + h + '/', { brands, rules, sensitivity: 'medium', feeds: [bundled] });
  if (r.level === 'ok') continue;
  hits[r.level].push([h, r.score, r.reasons.map((x) => x.id).join(',')]);
  for (const x of r.reasons) byRule[x.id] = (byRule[x.id] || 0) + 1;
}
const flagged = hits.warn.length + hits.block.length;

console.log(`\nChecked ${hosts.length} real domains from ${path.basename(listPath)}`);
console.log(`Flagged: ${flagged} (${(flagged / hosts.length * 100).toFixed(3)}%)   warn=${hits.warn.length}   block=${hits.block.length}`);
console.log('\nRules firing on real domains:');
Object.entries(byRule).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log('  ' + k.padEnd(22) + v));

console.log(`\nBLOCK tier -- every one of these is a bug (${hits.block.length}):`);
hits.block.slice(0, 80).forEach(([h, s, why]) => console.log(`  ${String(s).padStart(3)} ${h}  <- ${why}`));
console.log(`\nWARN tier (${hits.warn.length}; shorteners and brand-asset CDNs are expected here):`);
hits.warn.slice(0, 60).forEach(([h, s, why]) => console.log(`  ${String(s).padStart(3)} ${h}  <- ${why}`));

process.exit(hits.block.length ? 1 : 0);
