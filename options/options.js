/* Settings page. Optional features ask the browser for permission when switched on. */
const $ = (id) => document.getElementById(id);
const FEED_ORIGINS = {
  openphish: 'https://openphish.com/*',
  phishingarmy: 'https://phishing.army/*',
  phishdb: 'https://raw.githubusercontent.com/*'
};
let settings, dict;
let savedTimer;

async function persist() {
  await SGSettings.save(settings);
  $('saved').textContent = dict['opt.saved'];
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => { $('saved').textContent = ''; }, 2000);
}

// Ask for an optional permission inside a click handler. Returns true if granted.
async function ask(origins) {
  const ok = await chrome.permissions.request({ origins }).catch(() => false);
  $('permMsg').textContent = ok ? '' : dict['opt.permDenied'];
  return ok;
}

function renderAllowlist() {
  const ul = $('allowlist');
  ul.textContent = '';
  for (const d of settings.allowlist) {
    const li = document.createElement('li');
    const code = document.createElement('code');
    code.textContent = d;
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'small'; btn.textContent = dict['opt.remove'];
    btn.setAttribute('aria-label', dict['opt.remove'] + ' ' + d);
    btn.onclick = async () => { settings.allowlist = settings.allowlist.filter((x) => x !== d); await persist(); renderAllowlist(); };
    li.append(code, btn);
    ul.append(li);
  }
  $('emptyAllow').hidden = settings.allowlist.length > 0;
}

async function renderStats() {
  const { stats = {} } = await chrome.storage.local.get('stats');
  $('statBlocked').textContent = (stats.blocked || 0).toLocaleString();
  $('statWarned').textContent = (stats.warned || 0).toLocaleString();
  // The big list is stored in shards, so its status comes from its own record.
  const meta = (await chrome.storage.local.get('pdb_meta')).pdb_meta;
  $('statusPhishdb').textContent = settings.feeds.phishdb
    ? I18N.fmt(dict['opt.feedStatus'], {
        when: meta ? new Date(meta.updated).toLocaleString() + ' (' + meta.count.toLocaleString() + ')' : dict['opt.never']
      })
    : '';
  for (const name of ['openphish', 'phishingarmy']) {
    const o = await chrome.storage.local.get('feed_' + name);
    const f = o['feed_' + name];
    const el = $('status' + name[0].toUpperCase() + name.slice(1));
    el.textContent = settings.feeds[name]
      ? I18N.fmt(dict['opt.feedStatus'], { when: f ? new Date(f.updated).toLocaleString() + ' (' + f.urls.length + ')' : dict['opt.never'] })
      : '';
  }
}

function fillForm() {
  document.querySelectorAll('input[name="sens"]').forEach((r) => { r.checked = r.value === settings.sensitivity; });
  $('lang').value = settings.language;
  $('badges').checked = settings.linkBadges;
  $('feedPhishdb').checked = settings.feeds.phishdb;
  $('feedOpenphish').checked = settings.feeds.openphish;
  $('feedArmy').checked = settings.feeds.phishingarmy;
  $('expand').checked = settings.expandShorteners;
  $('domainAge').checked = settings.domainAge;
  $('sb').checked = settings.safeBrowsing.enabled;
  $('sbKey').value = settings.safeBrowsing.apiKey;
  $('local').checked = settings.scoreLocal;
  renderAllowlist();
  renderStats();
}

async function reloadDict() {
  dict = await I18N.load(settings.language);
  I18N.apply(dict);
  document.documentElement.lang = settings.language === 'zh' ? 'zh-Hans' : settings.language;
}

(async function main() {
  settings = await SGSettings.get();
  await reloadDict();
  fillForm();

  document.querySelectorAll('input[name="sens"]').forEach((r) => r.addEventListener('change', async () => { settings.sensitivity = r.value; await persist(); }));
  $('lang').addEventListener('change', async () => { settings.language = $('lang').value; await persist(); await reloadDict(); fillForm(); });
  $('badges').addEventListener('change', async () => { settings.linkBadges = $('badges').checked; await persist(); });
  $('local').addEventListener('change', async () => { settings.scoreLocal = $('local').checked; await persist(); });

  for (const [name, id] of [['openphish', 'feedOpenphish'], ['phishingarmy', 'feedArmy'], ['phishdb', 'feedPhishdb']]) {
    $(id).addEventListener('change', async () => {
      if ($(id).checked && !(await ask([FEED_ORIGINS[name]]))) { $(id).checked = false; return; }
      settings.feeds[name] = $(id).checked;
      await persist();
      setTimeout(renderStats, 1500);
    });
  }
  $('expand').addEventListener('change', async () => {
    if ($('expand').checked && !(await ask(['<all_urls>']))) { $('expand').checked = false; return; }
    settings.expandShorteners = $('expand').checked;
    await persist();
  });
  // The registration lookup can be answered by any registry's server, so it needs the same broad
  // permission as following short links. Asked for only when switched on.
  $('domainAge').addEventListener('change', async () => {
    if ($('domainAge').checked && !(await ask(['<all_urls>']))) { $('domainAge').checked = false; return; }
    settings.domainAge = $('domainAge').checked;
    await persist();
  });
  $('sb').addEventListener('change', async () => {
    if ($('sb').checked && !(await ask(['https://safebrowsing.googleapis.com/*']))) { $('sb').checked = false; return; }
    settings.safeBrowsing.enabled = $('sb').checked;
    await persist();
  });
  $('sbKey').addEventListener('change', async () => { settings.safeBrowsing.apiKey = $('sbKey').value.trim(); await persist(); });

  $('addForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    let v = $('newDomain').value.trim().toLowerCase();
    try { if (/^https?:\/\//.test(v)) v = new URL(v).hostname; } catch (err) { /* keep text */ }
    v = v.replace(/^www\./, '').replace(/\/.*$/, '');
    const clean = SGSettings.sanitize({ allowlist: [v] }).allowlist;
    if (!clean.length) return;
    if (!settings.allowlist.includes(clean[0])) settings.allowlist.push(clean[0]);
    $('newDomain').value = '';
    await persist(); renderAllowlist();
  });

  $('export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ app: 'sg-phishguard', exported: new Date().toISOString(), settings }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'sg-phishguard-settings.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('import').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async () => {
    try {
      const data = JSON.parse(await $('importFile').files[0].text());
      const clean = SGSettings.sanitize(data.settings || data);
      if (!Object.keys(clean).length) throw new Error('empty');
      // Imported feed / lookup switches stay off until the user grants permission here.
      if (clean.feeds) clean.feeds = { openphish: false, phishingarmy: false, phishdb: false };
      if (clean.safeBrowsing) clean.safeBrowsing.enabled = false;
      clean.expandShorteners = false;
      clean.domainAge = false;
      settings = Object.assign({}, settings, clean);
      await persist(); fillForm(); await reloadDict();
      $('importMsg').textContent = dict['opt.importOk'];
    } catch (e) {
      $('importMsg').textContent = dict['opt.importBad'];
    }
    $('importFile').value = '';
  });

  $('resetStats').addEventListener('click', async () => { await chrome.storage.local.set({ stats: {} }); renderStats(); });
})();
