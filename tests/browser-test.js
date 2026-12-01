/* Loads the extension into a real Chrome and checks the things no stub can fake.
 *
 *   node tests/browser-test.js            headless
 *   BROWSER_TEST_HEADFUL=1 node ...       watch it happen
 *   CHROME="C:/path/chrome.exe" node ...  point at a specific build
 *
 * The other suites stub Chrome's APIs, so they can only prove the code does what I believe those
 * APIs do. This one proves Chrome agrees: that the static ruleset is accepted (our rules pack many
 * domains into one rule, which the documentation does not cover), that a listed host genuinely
 * never loads, and that the pages render without throwing.
 *
 * Why it talks over a pipe rather than a port: from Chrome 137, branded Chrome builds ignore
 * --load-extension. The supported replacement is the DevTools command Extensions.loadUnpacked,
 * which is only available when Chrome is started with --remote-debugging-pipe. So the protocol
 * runs over file descriptors 3 and 4 as NUL-delimited JSON. No dependencies either way.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const EXT = path.join(__dirname, '..');
const HEADFUL = !!process.env.BROWSER_TEST_HEADFUL;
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

/* DevTools over the pipe on fds 3 (write) and 4 (read). */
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
        msg.error ? waiter.reject(new Error(msg.method + ': ' + msg.error.message)) : waiter.resolve(msg.result);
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
    try { v = await fn(); } catch (e) { /* target still settling */ }
    if (v) return v;
    if (Date.now() > until) throw new Error('timed out waiting for ' + label);
    await sleep(250);
  }
}

/* A local stand-in for the web, so the suite needs no network. */
function startSite() {
  const server = http.createServer((req, res) => {
    const bank = req.url.includes('dbs');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(bank
      ? `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>DBS iBanking Login</title></head>
         <body><h1>DBS iBanking Login</h1><p>Please verify your account and enter your password within 24 hours.</p>
         <form><input id="u" name="user"><input id="p" type="password" name="pass"></form></body></html>`
      : `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Notes</title></head>
         <body><h1>An ordinary page</h1><p>Nothing to see here.</p></body></html>`);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('  ok    ' + name); }
  catch (e) { failures++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
};

(async () => {
  const chrome = findChrome();
  if (!chrome) {
    console.log('Chrome not found; set CHROME to its path. Skipping this suite.');
    process.exit(0);
  }

  console.log('Real Chrome test');
  console.log('  chrome: ' + chrome);
  console.log('  mode:   ' + (HEADFUL ? 'headful' : 'headless') + ', extension loaded over a DevTools pipe\n');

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
  if (!HEADFUL) args.unshift('--headless=new');

  // fds 3 and 4 carry the protocol.
  const proc = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });
  proc.on('error', (e) => { console.error('could not start Chrome: ' + e.message); process.exit(1); });

  const cdp = new CDP(proc);
  const site = await startSite();
  const origin = 'http://127.0.0.1:' + site.address().port;

  try {
    await waitFor('Chrome to answer', () => cdp.send('Browser.getVersion').then(() => true).catch(() => false), 20000);
    const version = await cdp.send('Browser.getVersion');
    console.log('  ' + version.product + '\n');

    let extensionId;
    await check('Chrome loads the unpacked extension', async () => {
      const r = await cdp.send('Extensions.loadUnpacked', { path: EXT });
      extensionId = r.id;
      if (!extensionId) throw new Error('no extension id returned');
    });
    if (!extensionId) {
      console.log('\n  Chrome would not load the extension. From Chrome 137 branded builds ignore');
      console.log('  --load-extension, and Extensions.loadUnpacked needs --remote-debugging-pipe.');
      console.log('  If this keeps failing, run the suite against Chrome for Testing instead.');
      console.log('  Chrome said: ' + stderr.split('\n').slice(-4).join(' ').slice(0, 300));
      throw new Error('extension did not load');
    }
    console.log('  extension id: ' + extensionId + '\n');

    const sw = await waitFor('the service worker', async () => {
      const { targetInfos } = await cdp.send('Target.getTargets');
      return targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(extensionId));
    }, 25000);
    const swSession = await cdp.attach(sw.targetId);
    await cdp.send('Runtime.enable', {}, swSession);

    await check('the service worker starts and reports its version', async () => {
      const v = await cdp.evaluate(swSession, 'chrome.runtime.getManifest().version');
      if (!v) throw new Error('no manifest version');
    });

    await check('Chrome accepted the packed static ruleset', async () => {
      const enabled = await cdp.evaluate(swSession, 'chrome.declarativeNetRequest.getEnabledRulesets()');
      if (!Array.isArray(enabled) || !enabled.includes('sg_blocklist')) {
        throw new Error('sg_blocklist not enabled; Chrome refused it. Got ' + JSON.stringify(enabled));
      }
    });

    await check('the ruleset leaves plenty of the static rule budget', async () => {
      const left = await cdp.evaluate(swSession, 'chrome.declarativeNetRequest.getAvailableStaticRuleCount()');
      if (typeof left !== 'number') throw new Error('no count returned');
      if (left < 1000) throw new Error('only ' + left + ' static rules left');
    });

    await check('the engine scores a lookalike inside the real worker', async () => {
      const level = await cdp.evaluate(swSession,
        "handleMessage({type:'analyze',url:'https://dbs-sg-login.example/verify'},{}).then(r=>r.res.level)");
      if (level !== 'block') throw new Error('expected block, got ' + level);
    });

    await check('the engine reads its data files from the packaged extension', async () => {
      const n = await cdp.evaluate(swSession,
        "handleMessage({type:'analyze',url:'https://singpass-verify.example/'},{}).then(r=>r.res.reasons.length)");
      if (!n) throw new Error('no reasons returned, so the rule data did not load');
    });

    const listed = await cdp.evaluate(swSession,
      "fetch(chrome.runtime.getURL('data/sg-blocklist.json')).then(r=>r.json()).then(j=>j.hosts[0])");

    await check('a host on the bundled list never loads (' + listed + ')', async () => {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const s = await cdp.attach(targetId);
      await cdp.send('Page.enable', {}, s);
      await cdp.send('Page.navigate', { url: 'https://' + listed + '/' }, s);
      const landed = await waitFor('the warning page', async () => {
        const url = await cdp.evaluate(s, 'location.href');
        return url && url.startsWith('chrome-extension://') ? url : null;
      }, 20000);
      if (!landed.includes('warning/warning.html')) throw new Error('landed on ' + landed);
      await cdp.send('Target.closeTarget', { targetId });
    });

    await check('the warning page renders and names the site', async () => {
      const { targetId } = await cdp.send('Target.createTarget', {
        url: 'chrome-extension://' + extensionId + '/warning/warning.html?u=' +
             encodeURIComponent('https://dbs-sg-login.example/verify')
      });
      const s = await cdp.attach(targetId);
      await cdp.send('Runtime.enable', {}, s);
      // The address is written in from the query string straight away, but the reasons and the
      // real-site advice arrive once the service worker answers. Wait for the slower half.
      const text = await waitFor('the warning page to be filled in', async () => {
        const t = await cdp.evaluate(s, 'document.body ? document.body.innerText : ""');
        return t && t.includes('dbs-sg-login.example') && /DBS/.test(t) ? t : null;
      });
      if (!/dbs.com.sg/.test(text)) throw new Error('the real DBS address is missing: ' + text.slice(0, 160));
      await cdp.send('Target.closeTarget', { targetId });
    });

    await check('the popup renders without throwing', async () => {
      const { targetId } = await cdp.send('Target.createTarget', {
        url: 'chrome-extension://' + extensionId + '/popup/popup.html'
      });
      const s = await cdp.attach(targetId);
      await cdp.send('Runtime.enable', {}, s);
      const status = await waitFor('the status pill', async () =>
        cdp.evaluate(s, 'document.getElementById("status") ? document.getElementById("status").textContent : ""'));
      if (!status || status.length < 2) throw new Error('status pill empty');
      await cdp.send('Target.closeTarget', { targetId });
    });

    await check('the settings page renders with the saved sensitivity', async () => {
      const { targetId } = await cdp.send('Target.createTarget', {
        url: 'chrome-extension://' + extensionId + '/options/options.html'
      });
      const s = await cdp.attach(targetId);
      await cdp.send('Runtime.enable', {}, s);
      const picked = await waitFor('the sensitivity radios', async () =>
        cdp.evaluate(s, 'var c=document.querySelector("input[name=sens]:checked"); c ? c.value : null'));
      if (picked !== 'medium') throw new Error('expected medium, got ' + picked);
      await cdp.send('Target.closeTarget', { targetId });
    });

    await check('the practice quiz lists all thirteen messages and marks an answer', async () => {
      const { targetId } = await cdp.send('Target.createTarget', {
        url: 'chrome-extension://' + extensionId + '/practice/practice.html'
      });
      const s = await cdp.attach(targetId);
      await cdp.send('Runtime.enable', {}, s);
      const n = await waitFor('practice samples', async () =>
        cdp.evaluate(s, 'document.querySelectorAll("#list .sample").length'));
      if (n !== 13) throw new Error('expected 13 messages, found ' + n);
      const genuine = await cdp.evaluate(s, 'SAMPLES.filter(function (x) { return x.real; }).length');
      if (genuine < 3) throw new Error('expected some genuine messages in the mix, found ' + genuine);
      // The first message is a scam: answering "scam" must mark it right and open the answer.
      await cdp.evaluate(s, 'document.querySelector("#list .sample .choice.scam").click()');
      const marked = await waitFor('the answer to open', async () =>
        cdp.evaluate(s, 'var c=document.querySelector("#list .sample"); c.classList.contains("is-right") && !c.querySelector(".answer").hidden'));
      if (!marked) throw new Error('the first answer was not marked right');
      await cdp.send('Target.closeTarget', { targetId });
    });

    await check('installing opens the welcome page once, and it renders', async () => {
      const { targetInfos } = await cdp.send('Target.getTargets');
      const opened = targetInfos.filter((t) => t.type === 'page' && /\/welcome\/welcome\.html$/.test(t.url));
      if (opened.length !== 1) throw new Error('expected one welcome tab after install, found ' + opened.length);
      const s = await cdp.attach(opened[0].targetId);
      await cdp.send('Runtime.enable', {}, s);
      const title = await waitFor('the welcome text', async () => {
        const t = await cdp.evaluate(s, 'document.querySelector("h1") ? document.querySelector("h1").textContent : ""');
        return t && t !== 'welcome.title' ? t : null;
      });
      if (!title || /welcome\./.test(title)) throw new Error('welcome title not translated: ' + title);
      await cdp.send('Target.closeTarget', { targetId: opened[0].targetId });
    });

    await check('the content script warns on a page that asks for a password', async () => {
      await cdp.evaluate(swSession,
        "chrome.storage.local.set({settings:{scoreLocal:true,sensitivity:'medium',language:'en'," +
        "linkBadges:true,feeds:{openphish:false,phishingarmy:false,phishdb:false}," +
        "safeBrowsing:{enabled:false,apiKey:''},allowlist:[]}})");
      await sleep(400);
      const { targetId } = await cdp.send('Target.createTarget', { url: origin + '/dbs-login.html' });
      const s = await cdp.attach(targetId);
      await cdp.send('Runtime.enable', {}, s);
      const found = await waitFor('the in-page warning layer', async () =>
        cdp.evaluate(s, '!!document.getElementById("sg-phishguard-root")'));
      if (!found) throw new Error('no warning layer was added');
      await cdp.send('Target.closeTarget', { targetId });
    });

    await check('an ordinary page is left alone', async () => {
      await cdp.evaluate(swSession, "chrome.storage.local.set({settings:{scoreLocal:false}})");
      await sleep(300);
      const { targetId } = await cdp.send('Target.createTarget', { url: origin + '/ordinary.html' });
      const s = await cdp.attach(targetId);
      await cdp.send('Runtime.enable', {}, s);
      await sleep(1500);
      const url = await cdp.evaluate(s, 'location.href');
      if (!url.startsWith(origin)) throw new Error('redirected away to ' + url);
      const layer = await cdp.evaluate(s, '!!document.getElementById("sg-phishguard-root")');
      if (layer) throw new Error('an ordinary page got a warning layer');
      await cdp.send('Target.closeTarget', { targetId });
    });
  } finally {
    site.close();
    try { await cdp.send('Browser.close'); } catch (e) { /* ignore */ }
    try { proc.kill(); } catch (e) { /* already gone */ }
    await sleep(400);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* Windows holds it briefly */ }
  }

  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nAll browser checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('\nharness error: ' + e.message); process.exit(1); });
