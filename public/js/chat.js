// "B&S" chat widget. Loads on every page; hidden if chat is offline.
(function () {
  var state = { open: false, started: false, busy: false, loaded: false, consentText: '' };
  var root, panel, log, form, input, intro, launcher, book, bookInput;
  var bk = null; // booking state while in Book a call mode

  function el(tag, attrs, html) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (html != null) e.innerHTML = html;
    return e;
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  // Escape first, then add a little formatting: links, bold, line breaks.
  function format(text) {
    var s = esc(text);
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(https?:\/\/[^\s<]+[^\s<.,!?)])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
    s = s.replace(/(^|[\s(])(\/(?:find|menu|pizza-solution|why-barrel-and-stone|privacy)(?:[#?][^\s<]*)?)(?=[\s.,!?)]|$)/g, '$1<a href="$2">$2</a>');
    s = s.replace(/(\d{5} ?\d{3} ?\d{3})/g, function (m) { return '<a href="tel:+44' + m.replace(/\s/g, '').slice(1) + '">' + m + '</a>'; });
    return s.replace(/\n/g, '<br>');
  }

  function build() {
    root = el('div', { class: 'bas', 'data-open': 'false' });
    launcher = el('button', { class: 'bas-launch', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'bas-panel' },
      '<img src="/img/logo.png" alt="" width="30" height="30"><span>Chat with B&amp;S</span>');
    panel = el('section', { class: 'bas-panel', id: 'bas-panel', role: 'dialog', 'aria-label': 'Chat with B&S, the Barrel & Stone assistant', hidden: '' });
    panel.innerHTML =
      '<header class="bas-head">' +
        '<img src="/img/logo-ink.png" alt="" width="36" height="36">' +
        '<div><strong>B&amp;S</strong><span>Barrel &amp; Stone assistant</span></div>' +
        '<button class="bas-close" type="button" aria-label="Close chat">&times;</button>' +
      '</header>' +
      '<div class="bas-log" aria-live="polite"></div>' +
      '<form class="bas-intro" hidden>' +
        '<p>Hi, I’m B&amp;S. I can tell you about Barrel &amp; Stone’s pizza and Pizza Solution, and arrange a tasting for your business.</p>' +
        '<label for="bas-name">What’s your name?</label>' +
        '<input id="bas-name" name="name" autocomplete="given-name" maxlength="60" required>' +
        '<label class="bas-consent"><input type="checkbox" name="consent" required><span><span class="bas-consent-text"></span> <a href="/privacy" target="_blank">Privacy notice</a></span></label>' +
        '<p class="bas-error" role="alert" hidden></p>' +
        '<button class="btn btn-tomato" type="submit">Start chat</button>' +
      '</form>' +
      '<form class="bas-book" hidden novalidate>' +
        '<label class="visually-hidden" for="bas-book-input">Your answer</label>' +
        '<input id="bas-book-input" maxlength="120">' +
        '<label class="bas-consent bas-book-consent" hidden><input type="checkbox" name="consent"><span><span class="bas-consent-text"></span> <a href="/privacy" target="_blank">Privacy notice</a></span></label>' +
        '<p class="bas-error" role="alert" hidden></p>' +
        '<div class="bas-book-row"><button class="bas-send" type="submit">Next</button><button class="bas-cancel" type="button">Cancel</button></div>' +
      '</form>' +
      '<form class="bas-form" hidden>' +
        '<label class="visually-hidden" for="bas-input">Message B&amp;S</label>' +
        '<textarea id="bas-input" rows="1" maxlength="1500" placeholder="Type a message"></textarea>' +
        '<button class="bas-send" type="submit" aria-label="Send">Send</button>' +
      '</form>' +
      '<footer class="bas-foot">B&amp;S is an AI assistant and can make mistakes. <a href="/privacy">Privacy</a> <button type="button" class="bas-forget">Forget me</button></footer>';
    root.appendChild(panel);
    root.appendChild(launcher);
    document.body.appendChild(root);

    log = panel.querySelector('.bas-log');
    intro = panel.querySelector('.bas-intro');
    form = panel.querySelector('.bas-form');
    input = panel.querySelector('#bas-input');
    panel.querySelectorAll('.bas-consent-text').forEach(function (n) { n.textContent = state.consentText; });
    book = panel.querySelector('.bas-book');
    bookInput = book.querySelector('#bas-book-input');
    book.addEventListener('submit', function (e) { e.preventDefault(); bookNext(); });
    book.querySelector('.bas-cancel').addEventListener('click', bookCancel);

    launcher.addEventListener('click', function () { toggle(!state.open); });
    panel.querySelector('.bas-close').addEventListener('click', function () { toggle(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.open) toggle(false); });
    intro.addEventListener('submit', start);
    form.addEventListener('submit', function (e) { e.preventDefault(); send(input.value); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input.value); }
    });
    input.addEventListener('input', grow);
    panel.querySelector('.bas-forget').addEventListener('click', forget);
    // Any button with data-open-bas opens the chat (hidden until chat is available).
    document.querySelectorAll('[data-open-bas]').forEach(function (b) {
      if (state.ai === false) return;
      b.hidden = false;
      b.addEventListener('click', function () { toggle(true); });
    });
  }

  function grow() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 120) + 'px'; }

  function toggle(open) {
    state.open = open;
    root.setAttribute('data-open', String(open));
    launcher.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (open) {
      (bk ? bookInput : state.started ? input : intro.querySelector('#bas-name')).focus();
      scroll();
    } else {
      launcher.focus();
    }
  }

  function showStage() {
    var booking = !!bk;
    book.hidden = !booking;
    intro.hidden = booking || state.started || !state.ai;
    form.hidden = booking || !state.started || !state.ai;
    panel.querySelector('.bas-forget').hidden = !state.started;
  }

  function add(role, text) {
    var li = el('div', { class: 'bas-msg bas-' + role }, format(text));
    log.appendChild(li);
    scroll();
    return li;
  }
  function chips(slots) {
    var wrap = el('div', { class: 'bas-chips' });
    slots.slice(0, 6).forEach(function (s) {
      var b = el('button', { type: 'button', class: 'bas-chip' }, esc(s.label));
      b.addEventListener('click', function () { wrap.remove(); send(s.label + ' works for me'); });
      wrap.appendChild(b);
    });
    log.appendChild(wrap);
    scroll();
  }
  function scroll() { log.scrollTop = log.scrollHeight; }
  function typing(on) {
    var t = log.querySelector('.bas-typing');
    if (on && !t) { log.appendChild(el('div', { class: 'bas-msg bas-assistant bas-typing', 'aria-label': 'B&S is typing' }, '<span></span><span></span><span></span>')); scroll(); }
    if (!on && t) t.remove();
  }

  function api(path, body) {
    return fetch('/api/chat/' + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    }).then(function (r) { return r.json().then(function (j) { j._status = r.status; return j; }); });
  }

  function start(e) {
    e.preventDefault();
    var err = intro.querySelector('.bas-error');
    var name = intro.name.value.trim();
    if (!name) { err.textContent = 'Add your name to start the chat.'; err.hidden = false; return; }
    if (!intro.consent.checked) { err.textContent = 'Tick the box so we can store your details and help you.'; err.hidden = false; return; }
    err.hidden = true;
    var btn = intro.querySelector('button');
    btn.disabled = true;
    api('start', { name: name, consent: true, page: location.pathname, attribution: window.bsAttribution ? window.bsAttribution() : null }).then(function (j) {
      btn.disabled = false;
      if (j.error) { err.textContent = j.error; err.hidden = false; return; }
      state.started = true;
      state.name = name;
      log.innerHTML = '';
      (j.messages || []).forEach(function (m) { add(m.role, m.content); });
      showStage();
      input.focus();
    }).catch(function () { btn.disabled = false; err.textContent = 'Couldn’t connect. Check your connection and try again.'; err.hidden = false; });
  }

  function send(text) {
    text = (text || '').trim();
    if (!text || state.busy) return;
    state.busy = true;
    input.value = '';
    grow();
    log.querySelectorAll('.bas-chips').forEach(function (c) { c.remove(); });
    add('user', text);
    typing(true);
    api('message', { message: text, page: location.pathname }).then(function (j) {
      typing(false);
      state.busy = false;
      if (j.restart) { state.started = false; showStage(); add('assistant', j.error); return; }
      if (j.error) { add('assistant', j.error); return; }
      add('assistant', j.reply);
      if (j.slots && j.slots.length && !j.booked) chips(j.slots);
    }).catch(function () {
      typing(false);
      state.busy = false;
      add('assistant', 'I couldn’t send that. Check your connection and try again.');
    });
  }

  // ---------- Book a call: name, pub, where, time, then phone or email ----------
  var STEPS = {
    name:    { q: function () { return 'Let\u2019s arrange your tasting. It starts with a short call, and I just need four quick answers. What\u2019s your name?'; }, ph: 'Your name', ac: 'name' },
    pub:     { q: function () { return (bk.returning ? 'Hi ' + first(bk.name) + ', let\u2019s arrange your tasting. ' : 'Thanks, ' + first(bk.name) + '. ') + 'What\u2019s the name of your business?'; }, ph: 'Pub, hotel, club or restaurant', ac: 'organization' },
    town:    { q: function () { return 'And where is ' + bk.pub + '? A town or postcode is fine.'; }, ph: 'e.g. Marlow or SL7 1AB', ac: 'address-level2' },
    contact: { q: function () { return state.needEmail ? 'Last thing: what\u2019s your email? We\u2019ll send the calendar invite for ' + bk.slot.label + ' there.' : 'Last thing: what\u2019s the best phone number or email to confirm ' + bk.slot.label + '?'; }, ph: 'Phone or email', ac: 'email' },
  };
  function first(n) { return String(n || '').split(/\s+/)[0]; }
  function bookErr(msg) { var e = book.querySelector('.bas-error'); e.textContent = msg || ''; e.hidden = !msg; }

  function openBooking() {
    if (!root) return false;
    bk = { step: null, name: state.started ? state.name : '', pub: state.pub || '', town: state.town || '' };
    toggle(true);
    log.querySelectorAll('.bas-chips').forEach(function (c) { c.remove(); });
    bk.returning = !!bk.name;
    ask(bk.name ? 'pub' : 'name');
    return true;
  }
  function ask(step) {
    bk.step = step;
    bookErr('');
    showStage();
    if (step === 'slot') { askSlot(); return; }
    var st = STEPS[step];
    add('assistant', st.q());
    book.querySelector('.bas-book-row').hidden = false;
    bookInput.hidden = false;
    bookInput.value = '';
    bookInput.placeholder = step === 'contact' && state.needEmail ? 'Your email address' : st.ph;
    bookInput.setAttribute('autocomplete', st.ac);
    bookInput.inputMode = step === 'contact' ? 'email' : 'text';
    var last = step === 'contact';
    book.querySelector('.bas-book-consent').hidden = !(last && !state.started);
    book.querySelector('.bas-send').textContent = last ? 'Confirm call' : 'Next';
    bookInput.focus();
  }
  function askSlot() {
    bookInput.hidden = true;
    book.querySelector('.bas-book-consent').hidden = true;
    book.querySelector('.bas-send').hidden = true;
    add('assistant', 'Great. Pick a time for a 30-minute call with our team to plan your tasting (UK time):');
    typing(true);
    api('slots').then(function (j) {
      typing(false);
      if (!bk) return;
      if (!j.slots || !j.slots.length) {
        add('assistant', j.error || 'There are no free times in the next two weeks. Call us on 01628 327 800 and we\u2019ll fit you in.');
        return;
      }
      var wrap = el('div', { class: 'bas-chips' });
      j.slots.forEach(function (sl) {
        var b = el('button', { type: 'button', class: 'bas-chip' }, esc(sl.label));
        b.addEventListener('click', function () {
          wrap.remove();
          add('user', sl.label);
          bk.slot = sl;
          book.querySelector('.bas-send').hidden = false;
          ask('contact');
        });
        wrap.appendChild(b);
      });
      log.appendChild(wrap);
      scroll();
    }).catch(function () { typing(false); add('assistant', 'We couldn\u2019t load times just now. Call us on 01628 327 800.'); });
  }
  function bookNext() {
    if (!bk || state.busy) return;
    var v = bookInput.value.replace(/\s+/g, ' ').trim();
    if (!v) { bookErr('Type an answer to carry on.'); return; }
    if (bk.step === 'pub') bk.returning = false;
    if (bk.step === 'name') { bk.name = v; add('user', v); ask('pub'); return; }
    if (bk.step === 'pub') { bk.pub = v; add('user', v); ask('town'); return; }
    if (bk.step === 'town') { bk.town = v; add('user', v); ask('slot'); return; }
    if (bk.step === 'contact') {
      var isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
      var isPhone = /^\+?\d{10,14}$/.test(v.replace(/[\s().-]/g, ''));
      if (state.needEmail && !isEmail) { bookErr('Enter your email address so we can send the calendar invite.'); return; }
      if (!isEmail && !isPhone) { bookErr('Enter a phone number (e.g. 07700 900123) or an email address.'); return; }
      var consent = book.querySelector('.bas-book-consent input');
      if (!state.started && !consent.checked) { bookErr('Tick the box so we can store your details and confirm the call.'); return; }
      state.busy = true;
      bookErr('');
      add('user', v);
      typing(true);
      api('book', { name: bk.name, pub: bk.pub, town: bk.town, start: bk.slot.start, contact: v, consent: true, page: location.pathname, attribution: window.bsAttribution ? window.bsAttribution() : null }).then(function (j) {
        typing(false);
        state.busy = false;
        if (j.ok) {
          add('assistant', j.message);
          state.started = true; state.name = bk.name; state.pub = bk.pub; state.town = bk.town;
          bk = null;
          showStage();
          if (state.ai) input.focus();
          return;
        }
        add('assistant', j.error || 'Something went wrong. Call us on 01628 327 800.');
        if (j.step === 'slot') ask('slot');
        else if (j.step === 'name') ask('name');
      }).catch(function () {
        typing(false);
        state.busy = false;
        bookErr('Couldn\u2019t connect. Check your connection and try again.');
      });
    }
  }
  function bookCancel() {
    bk = null;
    log.querySelectorAll('.bas-chips').forEach(function (c) { c.remove(); });
    add('assistant', 'No problem. You can book any time, or call us on 01628 327 800.');
    showStage();
    if (!state.ai) toggle(false);
  }

  function forget() {
    if (!window.confirm('Delete your name, details and this conversation from Barrel & Stone’s records?')) return;
    api('forget', {}).then(function () {
      state.started = false;
      log.innerHTML = '';
      add('assistant', 'Done. I’ve deleted your details and our conversation.');
      intro.reset();
      showStage();
    });
  }

  api('session').then(function (j) {
    if (!j.enabled) return;
    state.consentText = j.consentText || 'I agree to Barrel & Stone storing my name, the details I share and this conversation so they can answer my questions and, if I ask, arrange a call.';
    state.ai = j.ai !== false;
    state.needEmail = !!j.needEmail;
    state.pub = j.pub || '';
    state.town = j.town || '';
    build();
    if (!state.ai) launcher.hidden = true;
    document.querySelectorAll('[data-book-call]').forEach(function (a) {
      a.addEventListener('click', function (e) { if (openBooking()) e.preventDefault(); });
    });
    if (/[?&]book=1/.test(location.search)) openBooking();
    if (j.name) {
      state.name = j.name;
      state.started = true;
      (j.messages || []).forEach(function (m) { add(m.role, m.content); });
    }
    showStage();
  }).catch(function () {});
})();
