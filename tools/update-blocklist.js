/* Rebuilds data/sg-blocklist.json: hosts from public phishing feeds that imitate the brands in data/brands.json.
 *   node tools/update-blocklist.js            (Phishing Army + OpenPhish + Phishing.Database domains)
 *   node tools/update-blocklist.js --small    (skip the 11 MB Phishing.Database list)
 * Run it whenever you like and reload the extension. It only downloads text lists and never executes anything from them. */
const fs = require('fs');
const path = require('path');
const PG = require('../background/engine.js');

const root = path.join(__dirname, '..');
const brands = JSON.parse(fs.readFileSync(path.join(root, 'data/brands.json'), 'utf8'));
const rules = JSON.parse(fs.readFileSync(path.join(root, 'data/rules.json'), 'utf8'));
const neverBlock = JSON.parse(fs.readFileSync(path.join(root, 'data/never-block.json'), 'utf8'));

const SOURCES = [
  { name: 'Phishing Army', url: 'https://phishing.army/download/phishing_army_blocklist.txt', kind: 'domains' },
  { name: 'OpenPhish community feed', url: 'https://openphish.com/feed.txt', kind: 'urls' },
  { name: 'Phishing.Database', url: 'https://raw.githubusercontent.com/Phishing-Database/Phishing.Database/master/phishing-domains-ACTIVE.txt', kind: 'domains', big: true }
];

(async () => {
  const hosts = new Set();
  const used = [];
  for (const s of SOURCES) {
    if (s.big && process.argv.includes('--small')) continue;
    try {
      const res = await fetch(s.url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const lines = (await res.text()).split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter((l) => l && l[0] !== '#');
      const list = s.kind === 'urls' ? lines.map((l) => { try { return new URL(l).hostname; } catch (e) { return ''; } }) : lines;
      // Subtract the platforms and official domains first, then keep only brand lookalikes.
      const safe = PG.filterNeverBlock(list, neverBlock, brands);
      const found = PG.filterBrandHosts(safe, brands, rules, false);
      found.forEach((h) => hosts.add(h));
      used.push(s.name);
      console.log(`${s.name}: ${list.length} entries -> ${found.length} imitate a listed brand`);
    } catch (e) { console.log(`${s.name}: skipped (${e.message})`); }
  }
  if (!used.length) { console.log('No source could be downloaded; keeping the existing file.'); process.exit(1); }
  const out = {
    generated: new Date().toISOString().slice(0, 10), sources: used,
    note: 'Hosts from public phishing feeds that imitate the brands in brands.json. Matched on host and parent domain.',
    hosts: [...hosts].sort()
  };
  fs.writeFileSync(path.join(root, 'data/sg-blocklist.json'), JSON.stringify(out));
  console.log(`Wrote data/sg-blocklist.json with ${out.hosts.length} hosts.`);

  // Keep the Chrome-enforced ruleset in step with the list.
  const dnr = require('./build-dnr.js').build(out.hosts);
  fs.writeFileSync(path.join(root, 'data/dnr-rules.json'), JSON.stringify(dnr));
  console.log(`Wrote data/dnr-rules.json with ${dnr.length} block rules (enforced before the request is sent).`);
})();
