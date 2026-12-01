/* Runs content/content.js against a hand-built minimal DOM, with no dependencies.
 *
 *   node tests/smoke-content.js
 *
 * It checks the things that are hard to see by reading the code and expensive to get wrong:
 *   - a top-level page scores itself and shows the banner
 *   - an embedded frame with no login form never contacts the service worker at all
 *     (this is what keeps ad-heavy pages cheap now that the script runs in every frame)
 *   - an embedded frame that does ask for a password scores itself and covers the form
 *   - keystrokes into a password field are held back until the score is known, and released
 *     afterwards -- including when the service worker never answers, because a guard that could
 *     lock someone out of a real login form would be worse than the problem it solves
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '../content/content.js'), 'utf8');

// ---------- the smallest DOM that content.js actually uses ----------
function makeDom(opts) {
  const listeners = {};
  class Element {
    constructor(tag) {
      this.tagName = String(tag || '').toUpperCase();
      this.childNodes = [];
      this.style = { cssText: '' };
      this.dataset = {};
      this.sensitive = false;
      this.focused = false;
    }
    appendChild(n) { this.childNodes.push(n); n.parentNode = this; return n; }
    append(...ns) { ns.forEach((n) => n && this.appendChild(n)); }
    insertAdjacentElement(_, n) { return n; }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.childNodes.indexOf(this);
      if (i >= 0) this.parentNode.childNodes.splice(i, 1);
      this.parentNode = null;
    }
    setAttribute(k, v) { this[k] = v; }
    getAttribute(k) { return this[k] === undefined ? null : this[k]; }
    addEventListener() {}
    focus() { this.focused = true; }
    blur() { this.focused = false; }
    closest() { return null; }
    // Only the sensitive-field selector matters here, so match on a flag the test sets.
    matches(sel) { return this.sensitive && /password|card|cvv|cvc|otp|cc-/.test(sel); }
    attachShadow() {
      this.shadow = new Element('shadow-root');
      return this.shadow;
    }
    querySelector(sel) { return find(this, sel); }
    querySelectorAll(sel) { const out = []; collect(this, sel, out); return out; }
    get textContentTree() { return treeText(this); }
  }
  const find = (node, sel) => {
    for (const c of node.childNodes) {
      if (sel.startsWith('.') && c.className === sel.slice(1)) return c;
      const deep = find(c, sel);
      if (deep) return deep;
    }
    return null;
  };
  const collect = (node, sel, out) => {
    for (const c of node.childNodes) {
      if (sel.startsWith('.') && c.className === sel.slice(1)) out.push(c);
      collect(c, sel, out);
    }
  };
  const treeText = (node) => (node.textContent || '') + node.childNodes.map(treeText).join(' ');

  const passwordField = new Element('input');
  passwordField.sensitive = true;

  const document = {
    title: opts.title || '',
    readyState: 'loading',
    documentElement: new Element('html'),
    body: Object.assign(new Element('body'), { innerText: opts.text || '' }),
    createElement: (tag) => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    querySelector: (sel) => {
      if (/password/.test(sel)) return opts.hasLogin ? passwordField : null;
      if (/cc-|card|cvv|cvc/.test(sel)) return opts.hasPayment ? passwordField : null;
      return null;
    }
  };
  const window = { self: null, top: null };
  window.self = window;
  window.top = opts.inFrame ? { other: true } : window;

  const sent = [];
  const chrome = {
    runtime: {
      lastError: null,
      sendMessage: (msg, cb) => {
        sent.push(msg);
        const reply = opts.reply ? opts.reply(msg) : null;
        if (opts.neverReply) return;              // simulate a worker that never answers
        setTimeout(() => cb(reply), 0);
      }
    }
  };

  const dispatch = (type, event) => {
    for (const fn of listeners[type] || []) fn(event);
  };
  return { Element, document, window, chrome, sent, dispatch, passwordField, listeners };
}

function run(opts) {
  const dom = makeDom(opts);
  const ctx = vm.createContext({
    window: dom.window, document: dom.document, chrome: dom.chrome, Element: dom.Element,
    location: { href: opts.url || 'https://dbs-sg-login.example/login', hostname: 'dbs-sg-login.example' },
    history: { length: opts.historyLength || 1, back() { dom.wentBack = true; } },
    setTimeout, clearTimeout, console, URL
  });
  ctx.globalThis = ctx;
  vm.runInContext(SRC, ctx, { filename: 'content.js' });
  return dom;
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms || 5));
const RISKY = { res: { level: 'block', score: 97, host: 'dbs-sg-login.example', registrable: 'dbs-sg-login.example', reasons: [{ id: 'brand_in_domain', text: 'This site is pretending to be DBS.' }] }, ui: {}, linkBadges: true };

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('  ok    ' + name); }
  catch (e) { failures++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
};

(async () => {
  console.log('Content script smoke test (minimal DOM)\n');

  await check('a top-level page scores itself and shows the banner', async () => {
    const dom = run({ reply: () => RISKY });
    await tick(20);
    assert.ok(dom.sent.some((m) => m.type === 'pageInfo'), 'expected a pageInfo message');
    assert.match(dom.document.documentElement.childNodes[0].shadow.textContentTree, /pretending to be DBS/);
  });

  await check('an embedded frame with no login form stays completely silent', async () => {
    const dom = run({ inFrame: true, reply: () => RISKY });
    await tick(20);
    dom.document.readyState = 'complete';
    dom.dispatch('DOMContentLoaded', {});
    await tick(20);
    assert.strictEqual(dom.sent.length, 0, 'an ad frame should cost zero messages, got ' + JSON.stringify(dom.sent));
  });

  await check('an embedded frame asking for a password scores itself', async () => {
    const dom = run({ inFrame: true, hasLogin: true, reply: () => RISKY });
    await tick(20);
    dom.dispatch('DOMContentLoaded', {});
    await tick(20);
    const types = dom.sent.map((m) => m.type);
    assert.ok(types.includes('frameCheck'), 'expected frameCheck, got ' + JSON.stringify(types));
    assert.ok(!types.includes('pageInfo'), 'a frame must not send pageInfo: it would overwrite the page verdict');
  });

  await check('that frame covers the fake form with a warning', async () => {
    const dom = run({ inFrame: true, hasLogin: true, reply: () => RISKY });
    await tick(20);
    dom.dispatch('DOMContentLoaded', {});
    await tick(20);
    const text = dom.document.documentElement.childNodes[0].shadow.textContentTree;
    assert.match(text, /form\.title|Do not type/i, 'expected the do-not-type dialog, got: ' + text.slice(0, 120));
  });

  await check('a frame shows no page banner (the page owns that)', async () => {
    const dom = run({ inFrame: true, hasLogin: true, reply: () => RISKY });
    await tick(20);
    dom.dispatch('DOMContentLoaded', {});
    await tick(20);
    const banners = dom.document.documentElement.childNodes[0].shadow.querySelectorAll('.banner');
    assert.strictEqual(banners.length, 0);
  });

  await check('a dangerous page covers its own login form straight away', async () => {
    const dom = run({ hasLogin: true, reply: () => RISKY });
    await tick(20);
    dom.dispatch('DOMContentLoaded', {});
    await tick(20);
    const text = dom.document.documentElement.childNodes[0].shadow.textContentTree;
    assert.match(text, /form\.title|Do not type/i, 'expected the do-not-type dialog before any click');
  });

  await check('a page that is only suspicious waits until the field is reached', async () => {
    const WARN = { res: Object.assign({}, RISKY.res, { level: 'warn', score: 50 }), ui: {}, linkBadges: true };
    const dom = run({ hasLogin: true, reply: () => WARN });
    await tick(20);
    dom.dispatch('DOMContentLoaded', {});
    await tick(20);
    const before = dom.document.documentElement.childNodes[0].shadow.textContentTree;
    assert.doesNotMatch(before, /form\.title/, 'a yellow warning should not pop a dialog by itself');
    dom.dispatch('focusin', { target: dom.passwordField });
    await tick(20);
    const after = dom.document.documentElement.childNodes[0].shadow.textContentTree;
    assert.match(after, /form\.title/, 'reaching the password field should raise the dialog');
  });

  await check('keystrokes are held back until the score is known', async () => {
    const dom = run({ hasLogin: true, neverReply: true });   // reply withheld on purpose
    let prevented = false;
    dom.dispatch('keydown', {
      target: dom.passwordField, key: 'a',
      preventDefault() { prevented = true; }, stopPropagation() {}
    });
    assert.ok(prevented, 'a keystroke into an unchecked password field should not land');
  });

  await check('keystrokes are released once the score arrives', async () => {
    const dom = run({ hasLogin: true, reply: () => RISKY });
    await tick(20);
    let prevented = false;
    dom.dispatch('keydown', {
      target: dom.passwordField, key: 'a',
      preventDefault() { prevented = true; }, stopPropagation() {}
    });
    assert.ok(!prevented, 'once we have a verdict the user types normally');
  });

  await check('the guard releases even if the service worker never answers', async () => {
    const dom = run({ hasLogin: true, neverReply: true });
    await tick(1700);                                        // past the failsafe timer
    let prevented = false;
    dom.dispatch('keydown', {
      target: dom.passwordField, key: 'a',
      preventDefault() { prevented = true; }, stopPropagation() {}
    });
    assert.ok(!prevented, 'the guard must never lock someone out of a real login form');
  });

  await check('an unscorable document is left alone entirely', async () => {
    const dom = run({ inFrame: true, hasLogin: true, url: 'about:blank', reply: () => RISKY });
    await tick(20);
    dom.dispatch('DOMContentLoaded', {});
    await tick(20);
    assert.strictEqual(dom.sent.length, 0);
    let prevented = false;
    dom.dispatch('keydown', {
      target: dom.passwordField, key: 'a',
      preventDefault() { prevented = true; }, stopPropagation() {}
    });
    assert.ok(!prevented);
  });

  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nAll content checks passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(1); });
