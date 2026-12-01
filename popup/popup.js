/* Toolbar popup: score, reasons, report button, trust button. */
// Report destinations. Change here if the official pages move.
const REPORT_URL = 'https://www.scamshield.gov.sg/';

const $ = (id) => document.getElementById(id);

async function currentUrl() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return { tab: null, url: '' };
  let url = tab.url || '';
  // On our own warning page, analyse the site that was blocked instead.
  if (url.startsWith(chrome.runtime.getURL('warning/warning.html'))) {
    url = new URL(url).searchParams.get('u') || url;
  }
  return { tab, url };
}

function setGauge(score, level) {
  const color = level === 'block' ? 'var(--bad-solid)' : level === 'warn' ? 'var(--warn-solid)' : 'var(--ok-solid)';
  const arc = $('gaugeArc');
  arc.style.stroke = color;
  const LEN = 169.6;   // 2 * pi * r, with r = 27 in popup.html
  arc.setAttribute('stroke-dashoffset', String(LEN - (LEN * score) / 100));
  $('gaugeNum').textContent = String(score);
}

// Paste-a-message checker (SMS / WhatsApp / email). Everything is scored locally.
function wireChecker(getDict) {
  $('checkMsg').onclick = async () => {
    const dict = getDict();
    const out = $('checkOut');
    out.textContent = '';
    const r = await chrome.runtime.sendMessage({ type: 'checkText', text: $('msg').value });
    if (!r || r.error) return;
    const pill = document.createElement('div');
    pill.className = 'pill ' + r.level;
    pill.textContent = dict[r.level === 'block' ? 'status.danger' : r.level === 'warn' ? 'status.caution' : 'status.safe'] + ' (' + r.score + ')';
    out.append(pill);
    if (!r.links.length && !r.reasons.length) {
      const p = document.createElement('p');
      p.className = 'muted small';
      p.textContent = dict['check.none'];
      out.append(p);
      return;
    }
    const section = (title, items) => {
      if (!items.length) return;
      const h = document.createElement('strong');
      h.textContent = title;
      const ul = document.createElement('ul');
      items.forEach((i) => ul.append(i));
      out.append(h, ul);
    };
    section(dict['check.links'], r.links.map((l) => {
      const li = document.createElement('li');
      const u = document.createElement('div');
      u.className = 'link-url';
      u.textContent = l.url + ' → ' + l.res.score;
      li.append(u);
      if (l.res.reasons[0]) li.append(l.res.reasons[0].text);
      return li;
    }));
    section(dict['check.wording'], r.reasons.map((x) => { const li = document.createElement('li'); li.textContent = x.text; return li; }));
  };
}

(async function main() {
  const settings = await SGSettings.get();
  let dict = await I18N.load(settings.language);
  I18N.apply(dict);
  wireChecker(() => dict);

  const { tab, url } = await currentUrl();
  $('settings').onclick = () => chrome.runtime.openOptionsPage();
  $('practice').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('practice/practice.html') });

  if (!tab || !url) { $('status').textContent = dict['status.unsupported']; return; }
  const reply = await chrome.runtime.sendMessage({ type: 'analyze', url, tabId: tab.id });
  if (!reply || !reply.res) { $('status').textContent = '?'; return; }
  const res = reply.res;
  dict = reply.ui || dict;
  I18N.apply(dict);

  $('host').textContent = res.host || '';
  // The whole popup takes the verdict's colour (popup.css reads body[data-level]).
  document.body.dataset.level = res.unsupported ? 'checking' : res.level;
  setGauge(res.score, res.level);
  $('gaugeLabel').textContent = dict['popup.score'] + ': ' + res.score;

  const pill = $('status');
  pill.className = 'pill ' + res.level;
  pill.textContent = dict[res.level === 'block' ? 'status.danger' : res.level === 'warn' ? 'status.caution' : 'status.safe'];

  const note = res.official ? 'status.official' : res.trusted ? 'status.trusted' : res.local ? 'status.local' : res.unsupported ? 'status.unsupported' : null;
  if (note) { $('note').hidden = false; $('note').textContent = dict[note]; }
  if (res.expanded) { $('note').hidden = false; $('note').textContent = I18N.fmt(dict['popup.expanded'], { url: res.expanded }); }

  if (res.reasons.length) {
    $('reasonsBox').hidden = false;
    for (const r of res.reasons.slice(0, 5)) {
      const li = document.createElement('li');
      li.textContent = r.text;
      $('reasons').append(li);
    }
  } else if (!note) {
    $('note').hidden = false;
    $('note').textContent = dict['popup.noReasons'];
  }

  if (res.brand && res.level !== 'ok') {
    $('brandBox').hidden = false;
    $('openReal').textContent = I18N.fmt(dict['popup.openReal'], { brand: res.brand.name, domain: res.brand.official });
    $('openReal').onclick = () => chrome.tabs.create({ url: res.brand.officialUrl });
  }

  // Trust / untrust
  const domain = res.registrable || res.host;
  const refreshTrust = (isTrusted) => {
    $('trust').textContent = dict[isTrusted ? 'popup.untrust' : 'popup.trust'];
    $('trust').onclick = async () => {
      await chrome.runtime.sendMessage({ type: isTrusted ? 'untrust' : 'trust', domain });
      refreshTrust(!isTrusted);
    };
  };
  if (res.official || res.unsupported || res.local || !domain) $('trust').hidden = true;
  else refreshTrust(!!res.trusted);

  // Report: open the report page and copy the URL so it can be pasted in.
  $('report').onclick = async () => {
    try { await navigator.clipboard.writeText(url); } catch (e) { /* clipboard blocked: user can still copy manually */ }
    chrome.tabs.create({ url: REPORT_URL });
    $('reportHint').hidden = false;
    $('reportHint').textContent = dict['popup.reportHint'];
  };
})();
