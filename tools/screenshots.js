/* Captures the README screenshots from the real extension running in Chrome.
 *
 *   node tools/screenshots.js
 *
 * Every image is the actual extension: real scoring, real rule data, real pages. Nothing is mocked
 * except which tab the popup believes you are looking at, which is staged by patching
 * chrome.tabs.query before the popup's own script runs. The popup cannot otherwise be opened from
 * the DevTools Protocol, and a screenshot of it reporting on itself would show nothing useful.
 *
 * Writes PNGs into docs/screenshots/. Re-run it after changing the interface.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { launch, findChrome, waitFor, sleep } = require('./chrome.js');

// --store writes the Chrome Web Store set instead: five 1280x800 screenshots at 1x (the store wants
// exactly that size) and the 440x280 promo tile, into dist/store/.
const STORE = process.argv.includes('--store');
const OUT = STORE ? path.join(__dirname, '../dist/store') : path.join(__dirname, '../docs/screenshots');
const SCALE = STORE ? 1 : 2;           // README images at 2x so they stay sharp when scaled down
const size = (s) => (STORE ? { width: 1280, height: 800, fixed: true, dark: s.dark } : s);

// A local stand-in for a scam page, so nothing on the real web is contacted.
function startSite() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>DBS iBanking Login</title>
      <style>body{font:17px/1.6 system-ui,sans-serif;max-width:430px;margin:190px auto 40px;padding:0 20px;color:#111}
      input{display:block;width:100%;padding:11px;margin:8px 0 18px;font-size:17px;border:1px solid #bbb;border-radius:7px}
      button{font:600 16px system-ui;padding:11px 22px;border:0;border-radius:7px;background:#b01e28;color:#fff}
      h1{font-size:26px;margin:0 0 6px}</style></head>
      <body><h1>DBS iBanking</h1>
      <p>Your account has been locked. Verify your identity within 24 hours to restore access.</p>
      <form onsubmit="return false"><label for="u">User ID</label><input id="u" name="user">
      <label for="p">PIN</label><input id="p" type="password" name="pass">
      <button type="submit">Log in</button></form></body></html>`);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function shot(cdp, session, file, size) {
  const scheme = size.dark ? 'dark' : 'light';
  await cdp.send('Emulation.setEmulatedMedia',
    { features: [{ name: 'prefers-color-scheme', value: scheme }] }, session);

  // Size the window to the width we want, then grow it to whatever the content needs, so the
  // image has no scrollbar and nothing is cut off at the bottom.
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: size.width, height: size.height || 200, deviceScaleFactor: SCALE, mobile: false
  }, session);
  await sleep(300);
  const content = await cdp.evaluate(session,
    'Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0))');
  const height = size.fixed ? size.height : Math.min(Math.max(content + (size.pad || 0), 200), 2400);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: size.width, height, deviceScaleFactor: SCALE, mobile: false
  }, session);
  // A focus ring on the autofocused button is correct behaviour but reads as a stray outline here.
  await cdp.evaluate(session, 'document.activeElement && document.activeElement.blur && document.activeElement.blur()');
  await sleep(350);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: false }, session);
  const out = path.join(OUT, file);
  fs.writeFileSync(out, Buffer.from(data, 'base64'));
  const kb = Math.round(fs.statSync(out).size / 1024);
  console.log('  ' + file.padEnd(22) + size.width + 'x' + height + ' at ' + SCALE + 'x  ' + kb + ' KB');
}

async function openPage(cdp, url, before) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const session = await cdp.attach(targetId);
  await cdp.send('Page.enable', {}, session);
  await cdp.send('Runtime.enable', {}, session);
  if (before) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: before }, session);
  await cdp.send('Page.navigate', { url }, session);
  return { targetId, session };
}

(async () => {
  if (!findChrome()) {
    console.log('Chrome not found; set CHROME to its path.');
    process.exit(1);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const site = await startSite();
  const origin = 'http://127.0.0.1:' + site.address().port;
  const browser = await launch({ scale: 1 });
  const { cdp, extensionId, swSession } = browser;
  console.log(browser.version + ', extension ' + extensionId + '\n');

  try {
    // Local addresses are skipped unless asked for; the demo scam page is served from localhost.
    await cdp.evaluate(swSession,
      "chrome.storage.local.set({settings:{scoreLocal:true,sensitivity:'medium',language:'en'," +
      "linkBadges:true,feeds:{openphish:false,phishingarmy:false,phishdb:false}," +
      "safeBrowsing:{enabled:false,apiKey:''},allowlist:[]},stats:{blocked:37,warned:112}})");
    await sleep(500);

    const scam = 'https://dbs-sg-login.example/verify-account';

    // 1. The full-page warning, which is what most people will actually see.
    {
      const { targetId, session } = await openPage(cdp,
        'chrome-extension://' + extensionId + '/warning/warning.html?u=' + encodeURIComponent(scam));
      await waitFor('the warning to fill in', async () => {
        const t = await cdp.evaluate(session, 'document.body ? document.body.innerText : ""');
        return t && /DBS/.test(t) && t.includes('dbs-sg-login.example');
      });
      await shot(cdp, session, 'warning.png', size({ width: 900, pad: 24 }));
      // The same page in dark mode: the theme is a repaint of the tokens, not an inversion.
      if (!STORE) await shot(cdp, session, 'warning-dark.png', { width: 900, pad: 24, dark: true });
      await cdp.send('Target.closeTarget', { targetId });
    }

    // 2. The popup. chrome.tabs.query is staged so it reports on a scam tab rather than itself.
    // (Not in the store set: a 360px popup cannot fill a 1280x800 frame.)
    if (!STORE) {
      const stage = `(() => {
        const fake = [{ id: 1, url: ${JSON.stringify(scam)}, active: true }];
        const patch = () => {
          if (!window.chrome || !chrome.tabs) return false;
          chrome.tabs.query = () => Promise.resolve(fake);
          return true;
        };
        if (!patch()) document.addEventListener('readystatechange', patch, true);
      })();`;
      const { targetId, session } = await openPage(cdp,
        'chrome-extension://' + extensionId + '/popup/popup.html', stage);
      await waitFor('the popup verdict', async () => {
        const t = await cdp.evaluate(session, 'document.getElementById("reasons") ? document.getElementById("reasons").children.length : 0');
        return t > 0;
      });
      await shot(cdp, session, 'popup.png', { width: 360 });
      await cdp.send('Target.closeTarget', { targetId });
    }

    // 3. The in-page warning on a page that asks for a password.
    {
      const { targetId, session } = await openPage(cdp, origin + '/dbs-login.html');
      await waitFor('the in-page banner', async () =>
        cdp.evaluate(session, '!!document.getElementById("sg-phishguard-root")'));
      await sleep(600);
      await shot(cdp, session, 'banner.png', size({ width: 900, height: 620, fixed: true }));
      await cdp.send('Target.closeTarget', { targetId });
    }

    // 4. Settings.
    {
      const { targetId, session } = await openPage(cdp,
        'chrome-extension://' + extensionId + '/options/options.html');
      await waitFor('the settings form', async () =>
        cdp.evaluate(session, 'document.querySelector("input[name=sens]:checked") ? 1 : 0'));
      await sleep(400);
      await shot(cdp, session, 'settings.png', size({ width: 900, height: 880, fixed: true }));
      await cdp.send('Target.closeTarget', { targetId });
    }

    // 5. The practice quiz, with the first message answered.
    {
      const { targetId, session } = await openPage(cdp,
        'chrome-extension://' + extensionId + '/practice/practice.html');
      await waitFor('the samples', async () =>
        cdp.evaluate(session, 'document.querySelectorAll("#list .sample").length'));
      await cdp.evaluate(session, 'document.querySelector("#list .sample .choice.scam").click()');
      await sleep(900);
      await shot(cdp, session, 'practice.png', size({ width: 900, height: 880, fixed: true }));
      await cdp.send('Target.closeTarget', { targetId });
    }

    // 6. The welcome page a first install opens.
    {
      const { targetId, session } = await openPage(cdp,
        'chrome-extension://' + extensionId + '/welcome/welcome.html');
      await waitFor('the welcome text', async () =>
        cdp.evaluate(session, 'document.querySelector("h1") && !/welcome\\./.test(document.querySelector("h1").textContent)'));
      await sleep(400);
      await shot(cdp, session, 'welcome.png', size({ width: 900, pad: 24 }));
      await cdp.send('Target.closeTarget', { targetId });
    }

    // 7. The store's small promo tile, drawn from tools/store-tile.html.
    if (STORE) {
      const { targetId, session } = await openPage(cdp, require('url').pathToFileURL(path.join(__dirname, 'store-tile.html')).href);
      await sleep(500);
      await shot(cdp, session, 'promo-tile-440x280.png', { width: 440, height: 280, fixed: true });
      await cdp.send('Target.closeTarget', { targetId });
    }
  } finally {
    site.close();
    await browser.close();
  }
  console.log('\nWritten to docs/screenshots/');
})().catch((e) => { console.error('\nfailed: ' + e.message); process.exit(1); });
