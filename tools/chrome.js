/* Starts Chrome with this extension loaded and speaks the DevTools Protocol to it.
 *
 * Shared by tests/browser-test.js and tools/screenshots.js. No dependencies.
 *
 * Why a pipe rather than a port: from Chrome 137, branded Chrome builds ignore --load-extension.
 * The supported replacement is the DevTools command Extensions.loadUnpacked, which only exists when
 * Chrome is started with --remote-debugging-pipe. So the protocol runs over file descriptors 3 and
 * 4 as NUL-delimited JSON.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const byPlatform = {
    win32: [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      path.join(os.homedir(), 'AppData/Local/Google/Chrome/Application/chrome.exe')
    ],
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  };
  return (byPlatform[process.platform] || []).find((p) => fs.existsSync(p));
}

class CDP {
  constructor(proc) {
    this.write = proc.stdio[3];
    this.id = 0;
    this.pending = new Map();
    let buffer = '';
    proc.stdio[4].on('data', (chunk) => {
      buffer += chunk.toString();
      let i;
      while ((i = buffer.indexOf('\0')) >= 0) {
        const raw = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        if (!raw) continue;
        let msg;
        try { msg = JSON.parse(raw); } catch (e) { continue; }
        const waiter = this.pending.get(msg.id);
        if (!waiter) continue;
        this.pending.delete(msg.id);
        msg.error ? waiter.reject(new Error(msg.error.message)) : waiter.resolve(msg.result);
      }
    });
  }
  send(method, params, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject: (e) => reject(new Error(method + ' -> ' + e.message)) });
      this.write.write(JSON.stringify({ id, method, params: params || {}, sessionId }) + '\0');
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(method + ' timed out'));
      }, 25000);
    });
  }
  async evaluate(sessionId, expression) {
    const r = await this.send('Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) {
      const ex = r.exceptionDetails.exception;
      throw new Error(r.exceptionDetails.text + ' ' + (ex ? ex.description || ex.value : ''));
    }
    return r.result.value;
  }
  attach(targetId) {
    return this.send('Target.attachToTarget', { targetId, flatten: true }).then((r) => r.sessionId);
  }
}

async function waitFor(label, fn, ms = 20000) {
  const until = Date.now() + ms;
  for (;;) {
    let v = null;
    try { v = await fn(); } catch (e) { /* the target is still settling */ }
    if (v) return v;
    if (Date.now() > until) throw new Error('timed out waiting for ' + label);
    await sleep(250);
  }
}

/* Launches Chrome, loads the extension and waits for its service worker.
 * Returns { cdp, extensionId, swSession, close() }. */
async function launch(opts) {
  opts = opts || {};
  const chrome = findChrome();
  if (!chrome) return null;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sgpg-profile-'));
  const args = [
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--no-sandbox',
    'about:blank'
  ];
  if (!opts.headful) args.unshift('--headless=new');
  if (opts.scale) args.push('--force-device-scale-factor=' + opts.scale);

  const proc = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });
  const died = new Promise((_, reject) => {
    proc.on('exit', (code) => reject(new Error('Chrome exited (' + code + '): ' + stderr.slice(-300))));
  });

  const cdp = new CDP(proc);
  const close = async () => {
    try { await cdp.send('Browser.close'); } catch (e) { /* ignore */ }
    try { proc.kill(); } catch (e) { /* already gone */ }
    await sleep(400);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* Windows holds it briefly */ }
  };

  try {
    await Promise.race([
      waitFor('Chrome to answer', () => cdp.send('Browser.getVersion').then(() => true).catch(() => false), 20000),
      died
    ]);
    const version = (await cdp.send('Browser.getVersion')).product;
    const { id: extensionId } = await cdp.send('Extensions.loadUnpacked', { path: EXT });
    if (!extensionId) throw new Error('Chrome did not load the extension');

    const sw = await waitFor('the service worker', async () => {
      const { targetInfos } = await cdp.send('Target.getTargets');
      return targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(extensionId));
    }, 25000);
    const swSession = await cdp.attach(sw.targetId);
    await cdp.send('Runtime.enable', {}, swSession);

    return { cdp, extensionId, swSession, version, chrome, close, stderr: () => stderr };
  } catch (e) {
    await close();
    throw e;
  }
}

module.exports = { launch, findChrome, waitFor, sleep, CDP, EXT };
