/* SG PhishGuard content script. Runs at document_start, before the page can draw anything.
 * 1. Shows a yellow/red banner when the page's score is >= the warning threshold.
 * 2. Warns before the user types into a password or payment field on a risky page, and holds back
 *    keystrokes into those fields until the score is known (normally a millisecond or two).
 * 3. Adds a small badge next to risky links on hover/focus (debounced, no page scanning).
 *
 * This also runs inside embedded frames, because a scam login box is often an iframe borrowed from
 * another site while the address bar still shows the page you trust. A frame does far less: no
 * banner and no link badges (those belong to the page as a whole), and it stays completely silent
 * until the frame actually contains a password or payment field. An ad frame therefore costs
 * nothing: a couple of event listeners and not a single message.
 *
 * Page text is only read when the page has a login/payment form, is scored on this device, and is never stored. */
(() => {
  'use strict';
  if (window.__sgPhishGuard) return;
  window.__sgPhishGuard = true;
  const inFrame = window.top !== window.self;
  const scorable = /^https?:/i.test(location.href);   // skip about:blank and srcdoc frames

  let ui = {};
  let result = null;
  let linkBadges = true;
  let shadow = null;
  let bannerEl = null;
  let modalShown = false;
  let trusted = false;
  let verdictKnown = false;   // false until the first score comes back from the service worker

  const t = (key, params) => String(ui[key] || key).replace(/\{(\w+)\}/g, (m, k) => (params && params[k] != null ? params[k] : m));
  const send = (msg) => new Promise((resolve) => {
    try { chrome.runtime.sendMessage(msg, (r) => resolve(chrome.runtime.lastError ? null : r)); } catch (e) { resolve(null); }
  });

  // The typing guard below must never be able to lock someone out of a real login form, so release
  // it after a moment no matter what happens -- a service worker that will not wake, an extension
  // reload that invalidated our connection, anything.
  setTimeout(() => { verdictKnown = true; }, 1500);

  const SENSITIVE = 'input[type="password"], input[autocomplete^="cc-"], input[autocomplete="one-time-code"], ' +
    'input[name*="card" i], input[name*="cvv" i], input[name*="cvc" i], input[name*="otp" i], input[id*="cardnumber" i]';

  // Where each password form would send what is typed into it. Only host names leave this
  // function, and only to this extension's own service worker.
  function formActions() {
    const out = new Set();
    try {
      for (const f of document.querySelectorAll('form')) {
        if (!f.querySelector('input[type="password"]')) continue;
        // getAttribute, not f.action: a field named "action" would shadow the property.
        const a = new URL(f.getAttribute('action') || '', location.href);
        if (/^https?:$/.test(a.protocol)) out.add(a.hostname);
      }
    } catch (e) { /* an unusual document: say nothing rather than guess */ }
    return [...out].slice(0, 5);
  }

  function gatherInfo() {
    const hasLogin = !!document.querySelector('input[type="password"]');
    const hasPayment = !!document.querySelector('input[autocomplete^="cc-"], input[name*="card" i], input[name*="cvv" i], input[name*="cvc" i], input[id*="cardnumber" i]');
    const info = { title: (document.title || '').slice(0, 200), hasLogin, hasPayment };
    if (hasLogin || hasPayment) info.text = ((document.body && document.body.innerText) || '').slice(0, 4000);
    if (hasLogin) info.formActions = formActions();
    return info;
  }

  async function evaluate() {
    if (!scorable) { verdictKnown = true; return null; }
    // A frame uses its own message: the toolbar badge and the stored page details belong to the
    // top-level page, and a frame must not overwrite either.
    const r = await send({ type: inFrame ? 'frameCheck' : 'pageInfo', url: location.href, info: gatherInfo() });
    verdictKnown = true;       // even a failed check stops us holding the keyboard
    if (!r || !r.res) return null;
    ui = r.ui || ui;
    linkBadges = r.linkBadges !== false;
    result = r.res;
    return result;
  }

  // ---------- shadow-DOM UI ----------
  // Everything lives in a closed shadow root, so the page's own styles cannot reach in and ours
  // cannot leak out. Colours are tokens, repainted for dark mode below.
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI",
                     system-ui, "Noto Sans", Arial, "PingFang SC", "Microsoft YaHei", sans-serif; }
    .layer {
      position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;
      --surface: #ffffff; --ink: #0d1526; --ink-2: #2a3446; --muted: #5a6579; --line: #e1e6ef;
      --brand: #2350d8; --brand-hover: #1b43bb; --brand-ink: #fff;
      --tone: #9a5200; --tone-solid: #e8930c; --tone-bg: #fff3dd; --tone-line: #f3d29a;
      --bad: #b8231c; --bad-solid: #dc2626; --bad-bg: #fdebea; --bad-line: #f4c2be;
    }
    @media (prefers-color-scheme: dark) {
      .layer {
        --surface: #121a2b; --ink: #e9eef8; --ink-2: #c8d1e2; --muted: #97a3ba; --line: #24304a;
        --brand: #7d9dff; --brand-hover: #9cb4ff; --brand-ink: #0a0f1b;
        --tone: #f6bd52; --tone-solid: #f59e0b; --tone-bg: #2b2010; --tone-line: #574018;
        --bad: #ff8f86; --bad-solid: #ef4444; --bad-bg: #321419; --bad-line: #5f2129;
      }
    }

    /* The banner floats over the top of the page as a card, rather than covering it edge to edge. */
    .banner {
      pointer-events: auto; position: absolute; top: 12px; left: 50%;
      width: min(760px, calc(100% - 24px)); transform: translateX(-50%);
      display: grid; grid-template-columns: auto 1fr; gap: 10px 14px;
      padding: 16px 18px 16px 16px; color: var(--ink); background: var(--surface);
      border: 1px solid var(--tone-line); border-radius: 18px;
      box-shadow: 0 2px 6px rgba(13, 21, 38, .08), 0 24px 56px -18px rgba(13, 21, 38, .45);
      font-size: 15px; line-height: 1.5;
      overflow: hidden;
      animation: drop .28s cubic-bezier(.2, .8, .2, 1);
    }
    .banner::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 5px; background: var(--tone-solid); }
    .banner.danger { --tone: var(--bad); --tone-solid: var(--bad-solid); --tone-bg: var(--bad-bg); --tone-line: var(--bad-line); }
    @keyframes drop { from { opacity: 0; transform: translate(-50%, -10px); } to { opacity: 1; transform: translate(-50%, 0); } }

    .mark { width: 34px; height: 34px; display: grid; place-items: center; border-radius: 11px;
            background: var(--tone-bg); color: var(--tone); }
    .banner.danger .mark { background: var(--bad-bg); color: var(--bad); }
    .mark svg { width: 19px; height: 19px; }
    .body { min-width: 0; }
    .title { margin: 5px 0 6px; font-size: 16.5px; font-weight: 750; letter-spacing: -.015em; color: var(--tone); }

    ul { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 5px; }
    li { position: relative; padding-left: 16px; color: var(--ink-2); }
    li::before { content: ""; position: absolute; left: 2px; top: .6em; width: 6px; height: 6px;
                 border-radius: 50%; background: var(--tone-solid); }

    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    a.btn, button {
      font: 600 14px/1.2 inherit; min-height: 38px; padding: 0 15px; border-radius: 10px;
      border: 1px solid var(--line); background: var(--surface); color: var(--ink);
      cursor: pointer; text-decoration: none; display: inline-flex; align-items: center;
      box-shadow: 0 1px 2px rgba(13, 21, 38, .06);
    }
    a.btn:hover, button:hover { filter: brightness(.97); }
    button.primary, a.btn.primary { background: var(--brand); border-color: transparent; color: var(--brand-ink); }
    button.primary:hover, a.btn.primary:hover { background: var(--brand-hover); filter: none; }
    a.btn:focus-visible, button:focus-visible { outline: 3px solid rgba(35, 80, 216, .45); outline-offset: 2px; }
    .x { margin-left: auto; border: 0; background: none; box-shadow: none; color: var(--muted);
         text-decoration: underline; text-underline-offset: 3px; min-height: 32px; padding: 0 2px; font-weight: 550; }
    .x:hover { color: var(--ink); filter: none; }

    /* The "do not type here" dialog. */
    .overlay { pointer-events: auto; position: absolute; inset: 0;
               background: rgba(8, 12, 24, .62); backdrop-filter: blur(3px);
               display: flex; align-items: center; justify-content: center; padding: 20px;
               animation: fade .2s ease; }
    @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
    .modal { background: var(--surface); color: var(--ink); border-radius: 22px; max-width: 440px; width: 100%;
             padding: 28px 26px 24px; text-align: center;
             font-size: 16px; line-height: 1.55; box-shadow: 0 30px 80px -20px rgba(0, 0, 0, .6);
             animation: pop .25s cubic-bezier(.2, .8, .2, 1); }
    @keyframes pop { from { opacity: 0; transform: scale(.96) translateY(6px); } to { opacity: 1; transform: none; } }
    .modal .mark { width: 64px; height: 64px; margin: 0 auto 16px; border-radius: 50%;
                   background: linear-gradient(160deg, #f0524a, #c41f1a); color: #fff;
                   box-shadow: 0 0 0 8px var(--bad-bg); }
    .modal .mark svg { width: 32px; height: 32px; }
    .modal h2 { margin: 0 0 8px; font-size: 22px; font-weight: 750; letter-spacing: -.02em; color: var(--ink); }
    .modal p { margin: 0 0 14px; color: var(--ink-2); }
    .modal ul { text-align: left; background: var(--bad-bg); border: 1px solid var(--bad-line);
                border-radius: 12px; padding: 12px 14px; }
    .modal li::before { background: var(--bad-solid); }
    .modal .row { margin-top: 18px; flex-direction: column; align-items: stretch; gap: 8px; }
    .modal button { min-height: 46px; font-size: 15px; justify-content: center; }
    .modal button:not(.primary) { box-shadow: none; color: var(--muted); }
  `;

  // A warning triangle, drawn rather than taken from the emoji font: emoji render differently on
  // every platform and at this size they read as decoration.
  function mark() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.3');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    for (const d of ['M10.3 3.9 1.8 18.4A2 2 0 0 0 3.5 21.4h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
                     'M12 9v4', 'M12 17h.01']) {
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    const wrap = document.createElement('div');
    wrap.className = 'mark';
    wrap.appendChild(svg);
    return wrap;
  }

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    Object.assign(n, props || {});
    for (const k of kids) if (k) n.append(k);
    return n;
  }

  function layer() {
    if (!shadow) {
      const host = document.createElement('div');
      host.id = 'sg-phishguard-root';
      host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
      shadow = host.attachShadow({ mode: 'closed' });
      shadow.append(el('style', { textContent: CSS }), el('div', { className: 'layer' }));
      document.documentElement.appendChild(host);
    }
    return shadow.querySelector('.layer');
  }

  let bannerLevel = null;
  let bannerDismissed = false;
  function showBanner() {
    if (!result || trusted || inFrame || bannerDismissed) return;   // the page, not the frame, owns the banner
    // The first banner is drawn from the address alone. Once the page has loaded, its title and
    // login form can make the verdict worse ("DBS iBanking" above a PIN box), and then the yellow
    // banner is redrawn red. It is never quietly downgraded, and never brought back once dismissed.
    if (bannerEl) {
      if (result.level !== 'block' || bannerLevel === 'block') return;
      bannerEl.remove(); bannerEl = null;
    }
    const danger = result.level === 'block';
    bannerLevel = result.level;
    const reasons = el('ul');
    result.reasons.slice(0, 3).forEach((r) => reasons.append(el('li', { textContent: r.text })));
    const actions = el('div', { className: 'row' });
    if (result.brand && result.brand.officialUrl) {
      actions.append(el('a', {
        className: 'btn primary', href: result.brand.officialUrl, target: '_blank', rel: 'noopener noreferrer',
        textContent: t('popup.openReal', { brand: result.brand.name, domain: result.brand.official })
      }));
    }
    const trust = el('button', { type: 'button', textContent: t('banner.trust') });
    trust.addEventListener('click', async () => {
      await send({ type: 'trust', domain: result.registrable || result.host });
      trusted = true;
      bannerEl.remove(); bannerEl = null;
    });
    const leave = el('button', { type: 'button', textContent: t('banner.leave') });
    leave.addEventListener('click', () => { leavePage(); });
    const close = el('button', { type: 'button', className: 'x', textContent: t('banner.dismiss') });
    close.addEventListener('click', () => { bannerDismissed = true; bannerEl.remove(); bannerEl = null; });
    actions.append(leave, trust, close);

    bannerEl = el('div', { className: 'banner' + (danger ? ' danger' : ''), role: 'alert' },
      mark(),
      el('div', { className: 'body' },
        el('p', { className: 'title', textContent: t(danger ? 'banner.titleDanger' : 'banner.title') }),
        reasons, actions));
    layer().append(bannerEl);
  }

  // From inside a frame, history.back() would only rewind the frame, leaving the user on the same
  // page. Ask the service worker to move the whole tab instead.
  function leavePage() {
    if (!inFrame && history.length > 1) history.back();
    else send({ type: 'goSafe' });
  }

  function showFormModal(field) {
    if (modalShown || !result || result.level === 'ok' || trusted) return;
    modalShown = true;
    if (field && field.blur) field.blur();
    const leave = el('button', { type: 'button', className: 'primary', textContent: t('form.leave') });
    const stay = el('button', { type: 'button', textContent: t('form.stay') });
    const reasons = el('ul');
    result.reasons.slice(0, 2).forEach((r) => reasons.append(el('li', { textContent: r.text })));
    const overlay = el('div', { className: 'overlay' },
      el('div', { className: 'modal', role: 'alertdialog', ariaModal: 'true' },
        mark(),
        el('h2', { textContent: t('form.title') }),
        el('p', { textContent: inFrame ? t('form.frameBody', { host: result.host }) : t('form.body') }), reasons,
        el('div', { className: 'row' }, leave, stay)));
    // Keep focus inside the dialog. It is a warning about the page underneath, so tabbing back into
    // that page -- and into the very field we are warning about -- is exactly what must not happen.
    const focusables = [leave, stay];
    const previouslyFocused = document.activeElement;
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
      if (e.key !== 'Tab') return;
      e.preventDefault();
      const here = focusables.indexOf(shadow && shadow.activeElement);
      const step = e.shiftKey ? -1 : 1;
      const next = (here < 0 ? 0 : here + step + focusables.length) % focusables.length;
      focusables[next].focus();
    }
    function closeModal() {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      // Hand focus back where it was, rather than dropping the user at the top of the page.
      try { if (previouslyFocused && previouslyFocused.focus) previouslyFocused.focus(); } catch (err) { /* gone */ }
    }
    leave.addEventListener('click', () => { leavePage(); });
    stay.addEventListener('click', closeModal);
    document.addEventListener('keydown', onKey, true);
    layer().append(overlay);
    leave.focus();
  }

  // Warn before typing. Running at document_start means this guard is in place before the page can
  // show a login form, so the warning cannot arrive after the password has already been entered.
  async function guardField(target) {
    if (modalShown) return;
    const r = await evaluate();   // re-score now that the page really has a form
    if (r && r.level !== 'ok') { showBanner(); showFormModal(target); }
  }
  document.addEventListener('focusin', (e) => {
    const target = e.target;
    if (target instanceof Element && target.matches(SENSITIVE)) guardField(target);
  }, true);
  // In the rare case the score has not arrived yet, swallow the first keystrokes rather than let
  // them land in a field we have not checked. The verdict normally beats the user to it.
  for (const type of ['keydown', 'keypress', 'beforeinput', 'paste', 'drop']) {
    document.addEventListener(type, (e) => {
      const target = e.target;
      if (verdictKnown || modalShown || trusted || !scorable) return;
      if (!(target instanceof Element) || !target.matches(SENSITIVE)) return;
      if (type === 'keydown' && (e.key === 'Tab' || e.key === 'Escape' || e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      e.stopPropagation();
      guardField(target);
    }, true);
  }

  // ---------- link badges ----------
  const seen = new WeakSet();
  let timer = 0;

  function realHref(a) {
    try {
      const raw = a.getAttribute('data-saferedirecturl') || a.href;
      const u = new URL(raw, location.href);
      if (/(^|\.)google\.[a-z.]+$/.test(u.hostname) && u.pathname === '/url') return u.searchParams.get('q') || u.searchParams.get('url') || u.href;
      if (u.hostname === 'l.facebook.com' && u.pathname === '/l.php') return u.searchParams.get('u') || u.href;
      return u.href;
    } catch (e) { return null; }
  }

  async function checkAnchor(a) {
    if (!linkBadges || seen.has(a) || !a.isConnected) return;
    const href = realHref(a);
    if (!href || !/^https?:/i.test(href)) return;
    try { if (new URL(href).hostname === location.hostname) return; } catch (e) { return; }
    seen.add(a);
    const r = await send({ type: 'scoreLink', href });
    if (!r || r.level === 'ok') return;
    const danger = r.level === 'block';
    const badge = document.createElement('span');
    badge.textContent = '!';
    badge.title = t('link.badge', { reason: r.reason });
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', badge.title);
    badge.style.cssText = 'display:inline-grid;place-items:center;width:17px;height:17px;margin-left:5px;' +
      'border-radius:50%;color:#fff;cursor:help;font:800 11px/1 system-ui,sans-serif;' +
      'box-shadow:0 0 0 2px #fff,0 1px 3px rgba(0,0,0,.3);' +
      'vertical-align:text-bottom;background:' + (danger ? '#dc2626' : '#d97706');
    a.insertAdjacentElement('afterend', badge);
  }

  function onPointer(e) {
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
    if (!a || seen.has(a)) return;
    clearTimeout(timer);
    timer = setTimeout(() => checkAnchor(a), 200);
  }
  if (!inFrame) {
    document.addEventListener('mouseover', onPointer, true);
    document.addEventListener('focusin', onPointer, true);
  }

  // ---------- start ----------
  (async () => {
    if (!scorable) return;
    if (!inFrame) {
      const r = await evaluate();         // on the address alone, before the page draws
      if (r && r.level !== 'ok') showBanner();
    }
    // At document_start there is no title and no form yet, so look again once the DOM is built.
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', onReady, { once: true });
    } else {
      onReady();
    }
  })();

  async function onReady() {
    const info = gatherInfo();
    const hasForm = info.hasLogin || info.hasPayment;
    // A frame speaks up only when it is actually asking for a password or card details. Without
    // that it never contacts the service worker at all, which is what keeps ad frames free.
    if (inFrame && !hasForm) return;
    if (!inFrame && !hasForm && !document.title) return;
    const r = await evaluate();
    if (!r || r.level === 'ok') return;
    showBanner();
    // Cover the form before anyone can click into it: always in a frame (the fake box is the whole
    // trick there), and on the page itself once its own form has made it dangerous. A page that is
    // only worth a second look keeps the dialog for the moment someone actually reaches the field.
    if (hasForm && (inFrame || r.level === 'block')) showFormModal(null);
  }
})();
