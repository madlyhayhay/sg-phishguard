/* First-run page, opened once by the service worker when the extension is installed. */
const $ = (id) => document.getElementById(id);

(async function main() {
  // The service worker has already picked a starting language from the browser's own on install.
  let settings = await SGSettings.get();
  const show = async () => {
    const dict = await I18N.load(settings.language);
    I18N.apply(dict);
    document.title = dict['welcome.docTitle'] || document.title;
    document.documentElement.lang = settings.language === 'zh' ? 'zh-Hans' : settings.language;
    $('lang').value = settings.language;
  };
  await show();

  $('lang').addEventListener('change', async () => {
    settings = await SGSettings.get();
    settings.language = $('lang').value;
    await SGSettings.save(settings);
    await show();
  });
  $('quiz').addEventListener('click', () => { location.href = chrome.runtime.getURL('practice/practice.html'); });
  $('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('done').addEventListener('click', async () => {
    const tab = await chrome.tabs.getCurrent();
    if (tab) chrome.tabs.remove(tab.id); else window.close();
  });
})();
