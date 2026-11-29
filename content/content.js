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

  function gatherInfo() {
    const hasLogin = !!document.querySelector('input[type="password"]');
    const hasPayment = !!document.querySelector('input[autocomplete^="cc-"], input[name*="card" i], input[name*="cvv" i], input[name*="cvc" i], input[id*="cardnumber" i]');
    const info = { title: (document.title || '').slice(0, 200), hasLogin, hasPayment };
    if (hasLogin || hasPayment) info.text = ((document.body && document.body.innerText) || '').slice(0, 4000);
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
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI",
                     system-ui, "Noto Sans", Arial, sans-serif; }
    .layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }

    .banner {
      pointer-events: auto; position: absolute; top: 0; left: 0; right: 0;
      display: grid; grid-template-columns: auto 1fr; gap: 10px 14px;
      padding: 14px 18px; color: #111827; background: #fffbeb;
      border-bottom: 1px solid rgba(146, 64, 14, .35);
      box-shadow: 0 10px 28px -14px rgba(16, 24, 40, .45);
      font-size: 15px; line-height: 1.5;
    }
    .banner.danger { background: #fef2f2; border-bottom-color: rgba(153, 27, 27, .4); }
    .mark { width: 26px; height: 26px; display: grid; place-items: center; border-radius: 50%;
            background: rgba(146, 64, 14, .12); color: #92400e; }
    .banner.danger .mark { background: rgba(153, 27, 27, .12); color: #991b1b; }
    .mark svg { width: 15px; height: 15px; }
    .body { min-width: 0; }
    .title { margin: 3px 0 6px; font-size: 16px; font-weight: 650; letter-spacing: -.011em; }
    .banner .title { color: #92400e; }
    .banner.danger .title { color: #991b1b; }

    ul { list-style: none; margin: 0 0 10px; padding: 0; display: grid; gap: 4px; }
    li { position: relative; padding-left: 15px; color: #374151; }
    li::before { content: ""; position: absolute; left: 0; top: .55em; width: 5px; height: 5px;
                 border-radius: 50%; background: currentColor; opacity: .5; }

    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    a.btn, button {
      font: 600 14px/1 inherit; min-height: 36px; padding: 0 14px; border-radius: 8px;
      border: 1px solid rgba(17, 24, 39, .22); background: #fff; color: #111827;
      cursor: pointer; text-decoration: none; display: inline-flex; align-items: center;
    }
    a.btn:hover, button:hover { background: #f3f4f6; }
    button.primary, a.btn.primary { background: #0b5cad; border-color: #0b5cad; color: #fff; }
    a.btn:focus-visible, button:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }
    .x { margin-left: auto; border: 0; background: none; color: #4b5563; text-decoration: underline;
         min-height: 32px; padding: 0; font-weight: 500; }
    .x:hover { background: none; color: #111827; }

    .overlay { pointer-events: auto; position: absolute; inset: 0; background: rgba(15, 23, 42, .72);
               display: flex; align-items: center; justify-content: center; padding: 20px; }
    .modal { background: #fff; color: #111827; border-radius: 14px; max-width: 460px; padding: 24px;
             font-size: 16px; line-height: 1.55; box-shadow: 0 24px 60px -20px rgba(0, 0, 0, .55);
             border-top: 4px solid #991b1b; }
    .modal .mark { width: 40px; height: 40px; margin-bottom: 12px; }
    .modal .mark svg { width: 22px; height: 22px; }
    .modal h2 { margin: 0 0 8px; font-size: 20px; font-weight: 650; letter-spacing: -.015em; color: #991b1b; }
    .modal p { margin: 0 0 12px; }
    .modal .row { margin-top: 16px; }
    .modal button { min-height: 44px; font-size: 15px; }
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

  function showBanner() {
    if (bannerEl || !result || trusted || inFrame) return;   // the page, not the frame, owns the banner
    const danger = result.level === 'block';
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
    close.addEventListener('click', () => { bannerEl.remove(); bannerEl = null; });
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
    badge.style.cssText = 'display:inline-grid;place-items:center;width:16px;height:16px;margin-left:5px;' +
      'border-radius:50%;color:#fff;cursor:help;font:700 11px/1 system-ui,sans-serif;' +
      'vertical-align:text-bottom;background:' + (danger ? '#b91c1c' : '#b45309');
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
    // In a frame the modal covers the fake form, so show it before the user can click into it.
    if (inFrame && hasForm) showFormModal(null);
  }
})();
