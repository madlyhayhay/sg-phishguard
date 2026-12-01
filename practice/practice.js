/* Scam practice, as a quiz. Each message is shown the way it arrived (as text, never a link); the
 * reader decides "scam" or "genuine", then sees why, and what the local engine makes of the address.
 * Some of the messages are genuine on purpose: knowing what a real one looks like is half the skill. */
(async function main() {
  const settings = await SGSettings.get();
  const dict = await I18N.load(settings.language);
  I18N.apply(dict);
  const list = document.getElementById('list');
  const tally = document.getElementById('tally');
  const total = SAMPLES.length;
  let answered = 0, right = 0;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const list_ = (items, cls) => {
    const ul = el('ul', cls);
    items.forEach((t) => ul.append(el('li', null, t)));
    return ul;
  };

  function updateTally() {
    tally.hidden = answered === 0;
    tally.querySelector('.tally-text').textContent = answered === total
      ? I18N.fmt(dict['practice.done'], { right, total })
      : I18N.fmt(dict['practice.tally'], { right, done: answered, total });
    tally.querySelector('.tally-bar > i').style.width = (answered / total * 100) + '%';
  }

  SAMPLES.forEach((s, i) => {
    const card = el('section', 'sample');
    // Picks the look of the message (practice.css): a chat bubble, a text, or an email.
    card.dataset.channel = /whatsapp/i.test(s.channel) ? 'whatsapp' : /mail/i.test(s.channel) ? 'email' : 'sms';

    const meta = el('div', 'meta');
    meta.append(el('span', 'num', (i + 1) + ' / ' + total), el('span', 'channel', s.channel), el('span', 'from', s.from));
    const quote = el('blockquote', null, s.text);
    card.append(meta, quote);

    if (s.url) {
      card.append(el('div', 'label', dict['practice.link']), el('code', 'fakeurl', s.url));
    } else {
      card.append(el('p', 'nolink', dict['practice.noLink']));
    }

    const ask = el('div', 'ask');
    const scamBtn = el('button', 'choice scam', dict['practice.scam']);
    const realBtn = el('button', 'choice real', dict['practice.real']);
    scamBtn.type = realBtn.type = 'button';
    const choices = el('div', 'choices');
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', dict['practice.ask']);
    choices.append(scamBtn, realBtn);
    ask.append(el('p', 'ask-q', dict['practice.ask']), choices);

    const answer = el('div', 'answer');
    answer.hidden = true;
    answer.setAttribute('aria-live', 'polite');

    async function choose(saidScam) {
      if (card.dataset.answered) return;
      card.dataset.answered = '1';
      const isScam = !s.real;
      const correct = saidScam === isScam;
      answered++;
      if (correct) right++;
      scamBtn.disabled = realBtn.disabled = true;
      (saidScam ? scamBtn : realBtn).classList.add('picked');
      card.classList.add(correct ? 'is-right' : 'is-wrong');

      const result = el('p', 'result ' + (correct ? 'right' : 'wrong'));
      result.append(el('strong', null, dict[correct ? 'practice.right' : 'practice.wrong']), ' ',
        dict[isScam ? 'practice.isScam' : 'practice.isReal']);
      // The explanations are translated; the message itself stays as it arrived.
      const lessons = s['lessons_' + settings.language] || s.lessons;
      answer.append(result,
        el('h3', isScam ? null : 'real', dict[isScam ? 'practice.flags' : 'practice.realSigns']),
        list_(lessons, isScam ? null : 'real'));
      answer.hidden = false;
      updateTally();

      if (!s.url) return;
      const full = /^[a-z][a-z0-9+.-]*:/i.test(s.url) ? s.url : 'https://' + s.url;
      const reply = await chrome.runtime.sendMessage({ type: 'analyze', url: full });
      if (!reply || !reply.res) return;
      const res = reply.res;
      const line = el('div', 'verdict-line');
      const meter = el('div', 'meter');
      meter.setAttribute('aria-hidden', 'true');
      const fill = el('i');
      fill.style.setProperty('--meter', res.level === 'block' ? 'var(--bad-solid)' : res.level === 'warn' ? 'var(--warn-solid)' : 'var(--ok-solid)');
      meter.append(fill);
      line.append(el('p', 'score', I18N.fmt(dict['practice.score'], { score: res.score })), meter);
      answer.append(line);
      if (res.official) answer.append(el('p', 'official', dict['status.official']));
      if (res.reasons.length) answer.append(list_(res.reasons.slice(0, 4).map((r) => r.text), 'engine'));
      // Let the empty bar paint first, so it fills in rather than appearing full.
      requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = Math.max(res.score, 2) + '%'; }));
    }
    scamBtn.addEventListener('click', () => choose(true));
    realBtn.addEventListener('click', () => choose(false));

    card.append(ask, answer);
    list.append(card);
  });
})();
