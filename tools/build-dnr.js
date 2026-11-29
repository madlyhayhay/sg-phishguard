/* Turns data/sg-blocklist.json into a declarativeNetRequest static ruleset: data/dnr-rules.json.
 *
 *   node tools/build-dnr.js
 *
 * Why: the scoring engine runs after a navigation has already started, so a phishing page can begin
 * loading before the tab is sent to the warning page. Rules in this file are enforced by Chrome
 * itself, before the request leaves the browser, so a host on the bundled list never loads at all.
 *
 * The action is "block", not "redirect", on purpose: a redirect rule would require host permissions
 * for every site you visit, which this extension does not ask for. The service worker notices the
 * blocked navigation and swaps in the friendly warning page straight afterwards.
 *
 * tools/update-blocklist.js runs this automatically, so you only need it directly if you edited
 * data/sg-blocklist.json by hand.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const BLOCKLIST = path.join(root, 'data/sg-blocklist.json');
const OUT = path.join(root, 'data/dnr-rules.json');

// Chrome allows 30,000 enabled static rules per extension; stay well inside that.
const MAX_RULES = 20000;

// Chrome drops a rule whose domain it cannot parse, and a ruleset of bad rules fails to load, so
// be strict here rather than trust whatever the feeds happened to contain.
function validHost(host) {
  if (host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  return labels.every((l) => l.length > 0 && l.length <= 63 && !l.startsWith("-") && !l.endsWith("-"));
}

function build(hosts) {
  const seen = new Set();
  const rules = [];
  for (const h of hosts) {
    const host = String(h).toLowerCase().trim();
    if (!validHost(host) || seen.has(host)) continue;
    seen.add(host);
    if (rules.length >= MAX_RULES) break;
    rules.push({
      id: rules.length + 1,
      priority: 1,
      action: { type: 'block' },
      // requestDomains covers the host and any subdomain of it, matching how the engine treats the list.
      condition: { requestDomains: [host], resourceTypes: ['main_frame', 'sub_frame'] }
    });
  }
  return rules;
}

if (require.main === module) {
  let bl;
  try {
    bl = JSON.parse(fs.readFileSync(BLOCKLIST, 'utf8'));
  } catch (e) {
    console.error('Could not read data/sg-blocklist.json: ' + e.message);
    process.exit(1);
  }
  const rules = build(bl.hosts || []);
  fs.writeFileSync(OUT, JSON.stringify(rules));
  const kb = Math.round(fs.statSync(OUT).size / 1024);
  console.log('Wrote data/dnr-rules.json: ' + rules.length + ' block rules (' + kb + ' KB).');
  console.log('These are enforced by Chrome before the request is sent.');
}

module.exports = { build, validHost, MAX_RULES };
