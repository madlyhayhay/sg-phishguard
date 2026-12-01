/* Scam practice: renders the samples as plain text (no links) and asks the local engine to score each address. */
(async function main() {
  const settings = await SGSettings.get();
  let dict = await I18N.load(settings.language);
  I18N.apply(dict);
  const list = document.getElementById('list');

  SAMPLES.forEach((s, i) => {
    const card = document.createElement('section');
    card.className = 'sample';
    // Picks the look of the message (practice.css): a chat bubble, a text, or an email.
    card.dataset.channel = /whatsapp/i.test(s.channel) ? 'whatsapp' : /mail/i.test(s.channel) ? 'email' : 'sms';

    const meta = document.createElement('div');
    meta.className = 'meta';
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = (i + 1) + ' / ' + SAMPLES.length;
    const channel = document.createElement('span');
    channel.className = 'channel';
    channel.textContent = s.channel;
    const from = document.createElement('span');
    from.className = 'from';
    from.textContent = s.from;
    meta.append(num, channel, from);

    const quote = document.createElement('blockquote');
    quote.textContent = s.text;

    const label = document.createElement('div');
    label.className = 'label';
    label.textContent = dict['practice.link'];

    const url = document.createElement('code');
    url.className = 'fakeurl';
    url.textContent = s.url;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = dict['practice.reveal'];
    btn.setAttribute('aria-expanded', 'false');

    const answer = document.createElement('div');
    answer.className = 'answer';
    answer.hidden = true;

    btn.addEventListener('click', async () => {
      const open = answer.hidden;
      answer.hidden = !open;
      btn.textContent = dict[open ? 'practice.hide' : 'practice.reveal'];
      btn.setAttribute('aria-expanded', String(open));
      if (open && !answer.dataset.filled) {
        answer.dataset.filled = '1';
        const h = document.createElement('h3');
        h.textContent = dict['practice.flags'];
        const ul = document.createElement('ul');
        // The explanations are translated; the message itself stays as it arrived.
        const lessons = s['lessons_' + settings.language] || s.lessons;
        lessons.forEach((l) => { const li = document.createElement('li'); li.textContent = l; ul.append(li); });
        answer.append(h, ul);
        const full = /^[a-z][a-z0-9+.-]*:/i.test(s.url) ? s.url : 'https://' + s.url;
        const reply = await chrome.runtime.sendMessage({ type: 'analyze', url: full });
        if (reply && reply.res) {
          const res = reply.res;
          const line = document.createElement('div');
          line.className = 'verdict-line';
          const p = document.createElement('p');
          p.className = 'score';
          p.textContent = I18N.fmt(dict['practice.score'], { score: res.score });
          const meter = document.createElement('div');
          meter.className = 'meter';
          meter.setAttribute('aria-hidden', 'true');
          const fill = document.createElement('i');
          fill.style.setProperty('--meter', res.level === 'block' ? 'var(--bad-solid)' : res.level === 'warn' ? 'var(--warn-solid)' : 'var(--ok-solid)');
          meter.append(fill);
          line.append(p, meter);
          const rl = document.createElement('ul');
          rl.className = 'engine';
          res.reasons.slice(0, 4).forEach((r) => { const li = document.createElement('li'); li.textContent = r.text; rl.append(li); });
          answer.append(line, rl);
          // Let the empty bar paint first, so it fills in rather than appearing full.
          requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = res.score + '%'; }));
        }
      }
    });

    card.append(meta, quote, label, url, btn, answer);
    list.append(card);
  });
})();
