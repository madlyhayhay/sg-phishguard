/* Full-page interstitial shown for scores at or above the "block" threshold. */
const $ = (id) => document.getElementById(id);
const target = new URLSearchParams(location.search).get('u') || '';

function showAddress(el, raw) {
  el.textContent = '';
  let u;
  try { u = new URL(raw); } catch (e) { el.textContent = raw; return; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname) { el.textContent = raw; return; }
  const at = raw.indexOf(u.hostname);
  if (at < 0) { el.textContent = raw; return; }
  const host = document.createElement('span');
  host.className = 'host';
  host.textContent = u.hostname;
  el.append(raw.slice(0, at), host, raw.slice(at + u.hostname.length));
}

(async function main() {
  const settings = await SGSettings.get();
  let dict = await I18N.load(settings.language);
  I18N.apply(dict);

  // Show the address as text only. It is never turned into a link. The host name is set apart,
  // because that is the part that decides which website you are really on.
  showAddress($('site'), target);

  const reply = await chrome.runtime.sendMessage({ type: 'analyze', url: target });
  if (reply && reply.res) {
    dict = reply.ui || dict;
    I18N.apply(dict);
    for (const r of reply.res.reasons.slice(0, 5)) {
      const li = document.createElement('li');
      li.textContent = r.text;
      $('reasons').append(li);
    }
    const b = reply.res.brand;
    if (b) {
      $('brandBox').hidden = false;
      $('brandHint').textContent = I18N.fmt(dict['block.officialHint'], { brand: b.name, domain: b.official });
      $('openReal').textContent = I18N.fmt(dict['popup.openReal'], { brand: b.name, domain: b.official });
      $('openReal').href = b.officialUrl;
    }
  }

  $('safe').addEventListener('click', () => {
    if (history.length > 1) history.back();
    setTimeout(() => chrome.runtime.sendMessage({ type: 'goSafe' }), 300); // nothing to go back to: open a new tab page
  });

  let armed = false;
  $('proceed').addEventListener('click', () => {
    if (!armed) {
      armed = true;
      $('proceed').textContent = dict['block.proceedConfirm'];
      $('proceed').classList.add('confirm');
      return;
    }
    chrome.runtime.sendMessage({ type: 'proceed', url: target });
  });
})();
