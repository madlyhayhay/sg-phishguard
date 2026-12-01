/* Builds the zip to upload to the Chrome Web Store:  node tools/package.js
 *
 * Only what the extension runs on goes in: the manifest, its scripts, pages, styles, data, icons and
 * translations. Tests, tools, docs, CI and the _metadata folder Chrome writes into an unpacked copy
 * stay out. Before writing anything it checks that every file the manifest names is present, and
 * that every page only loads files that are in the package.
 *
 * Writes dist/sg-phishguard-<version>.zip. No dependencies: the zip is written by hand below
 * (deflate from Node's own zlib, plus the standard zip headers).
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

// What ships. Directories are taken whole; anything else in the repository is left behind.
const SHIP = ['manifest.json', 'LICENSE', 'NOTICE', 'background', 'content', 'data', 'i18n', 'icons',
  'options', 'popup', 'practice', 'shared', 'warning', 'welcome'];

function walk(rel) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return [];
  if (fs.statSync(abs).isFile()) return [rel];
  return fs.readdirSync(abs).sort().flatMap((n) => walk(path.posix.join(rel, n)));
}
const files = SHIP.flatMap(walk).filter((f) => !/(^|\/)\.|\.DS_Store$|Thumbs\.db$/.test(f));
const shipped = new Set(files);

// --- checks: nothing the extension needs may be missing ---
const problems = [];
const need = (f, why) => { if (!shipped.has(f)) problems.push(`${f} (${why}) is not in the package`); };
need(manifest.background.service_worker, 'service worker');
need(manifest.action.default_popup, 'popup');
need(manifest.options_ui.page, 'settings page');
Object.values(manifest.icons).forEach((f) => need(f, 'icon'));
Object.values(manifest.action.default_icon).forEach((f) => need(f, 'toolbar icon'));
manifest.content_scripts.forEach((c) => c.js.forEach((f) => need(f, 'content script')));
manifest.declarative_net_request.rule_resources.forEach((r) => need(r.path, 'ruleset ' + r.id));
// The store rejects an upload whose manifest description is over 132 characters.
if (String(manifest.description || '').length > 132) {
  problems.push(`manifest.json description is ${manifest.description.length} characters; the store allows 132`);
}
// Every page's scripts and stylesheets, and the worker's importScripts, must resolve inside.
for (const f of files.filter((x) => x.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(root, f), 'utf8');
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const ref = m[1];
    if (/^(https?:|data:|#|mailto:)/.test(ref)) {
      if (/^https?:/.test(ref) && !/<a\s/.test(html.slice(Math.max(0, m.index - 200), m.index))) {
        problems.push(`${f} loads a remote resource (${ref}): the store forbids remote code`);
      }
      continue;
    }
    need(path.posix.normalize(path.posix.join(path.posix.dirname(f), ref)), 'used by ' + f);
  }
}
const sw = fs.readFileSync(path.join(root, manifest.background.service_worker), 'utf8');
for (const m of sw.matchAll(/importScripts\(([^)]+)\)/g)) {
  for (const s of m[1].match(/'([^']+)'/g) || []) {
    need(path.posix.normalize(path.posix.join(path.posix.dirname(manifest.background.service_worker), s.slice(1, -1))), 'importScripts');
  }
}
if (problems.length) {
  console.error('Not packaging:\n  ' + problems.join('\n  '));
  process.exit(1);
}

// --- a minimal zip writer ---
const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc32 = (buf) => {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
// A fixed timestamp, so the same sources always give the same zip.
const DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

const locals = [], centrals = [];
let offset = 0;
for (const f of files) {
  const data = fs.readFileSync(path.join(root, f));
  const packed = zlib.deflateRawSync(data, { level: 9 });
  const useDeflate = packed.length < data.length;
  const body = useDeflate ? packed : data;
  const name = Buffer.from(f, 'utf8');
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(useDeflate ? 8 : 0, 8); local.writeUInt16LE(DOS_TIME, 10); local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(useDeflate ? 8 : 0, 10);
  central.writeUInt16LE(DOS_TIME, 12); central.writeUInt16LE(DOS_DATE, 14);
  central.writeUInt32LE(crc, 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
  locals.push(local, name, body);
  centrals.push(central, name);
  offset += local.length + name.length + body.length;
}
const cdSize = centrals.reduce((n, b) => n + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);

const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });
const out = path.join(dist, `sg-phishguard-${manifest.version}.zip`);
fs.writeFileSync(out, Buffer.concat([...locals, ...centrals, end]));
const kb = Math.round(fs.statSync(out).size / 1024);
console.log(`Wrote ${path.relative(root, out)}: ${files.length} files, ${kb} KB.`);
console.log('Upload it at https://chrome.google.com/webstore/devconsole (see docs/chrome-web-store.md).');
