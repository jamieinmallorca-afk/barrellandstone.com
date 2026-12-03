// "Bas" chat widget. Loads on every page; hidden if chat is offline.
(function () {
  var state = { open: false, started: false, busy: false, loaded: false, consentText: '' };
  var root, panel, log, form, input, intro, launcher;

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
    s = s.replace(/(^|[\s(])(\/(?:find|menu|for-pubs|why-barrel-and-stone|privacy)(?:[#?][^\s<]*)?)(?=[\s.,!?)]|$)/g, '$1<a href="$2">$2</a>');
    s = s.replace(/(\d{5} ?\d{3} ?\d{3})/g, function (m) { return '<a href="tel:+44' + m.replace(/\s/g, '').slice(1) + '">' + m + '</a>'; });
    return s.replace(/\n/g, '<br>');
  }

  function build() {
    root = el('div', { class: 'bas', 'data-open': 'false' });
    launcher = el('button', { class: 'bas-launch', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'bas-panel' },
      '<img src="/img/logo.png" alt="" width="30" height="30"><span>Chat with Bas</span>');
    panel = el('section', { class: 'bas-panel', id: 'bas-panel', role: 'dialog', 'aria-label': 'Chat with Bas, the Barrel & Stone assistant', hidden: '' });
    panel.innerHTML =
      '<header class="bas-head">' +
        '<img src="/img/logo-ink.png" alt="" width="36" height="36">' +
        '<div><strong>Bas</strong><span>Barrel &amp; Stone assistant</span></div>' +
        '<button class="bas-close" type="button" aria-label="Close chat">&times;</button>' +
      '</header>' +
      '<div class="bas-log" aria-live="polite"></div>' +
      '<form class="bas-intro" hidden>' +
        '<p>Hi, I’m Bas. I can help you find a Barrel &amp; Stone pub, answer menu questions, or set up a call if you run a pub, hotel or bar.</p>' +
        '<label for="bas-name">What’s your name?</label>' +
        '<input id="bas-name" name="name" autocomplete="given-name" maxlength="60" required>' +
        '<label class="bas-consent"><input type="checkbox" name="consent" required><span><span class="bas-consent-text"></span> <a href="/privacy" target="_blank">Privacy notice</a></span></label>' +
        '<p class="bas-error" role="alert" hidden></p>' +
        '<button class="btn btn-tomato" type="submit">Start chat</button>' +
      '</form>' +
      '<form class="bas-form" hidden>' +
        '<label class="visually-hidden" for="bas-input">Message Bas</label>' +
        '<textarea id="bas-input" rows="1" maxlength="1500" placeholder="Type a message"></textarea>' +
        '<button class="bas-send" type="submit" aria-label="Send">Send</button>' +
      '</form>' +
      '<footer class="bas-foot">Bas is an AI assistant and can make mistakes. <a href="/privacy">Privacy</a> <button type="button" class="bas-forget">Forget me</button></footer>';
    root.appendChild(panel);
    root.appendChild(launcher);
    document.body.appendChild(root);

    log = panel.querySelector('.bas-log');
    intro = panel.querySelector('.bas-intro');
    form = panel.querySelector('.bas-form');
    input = panel.querySelector('#bas-input');
    panel.querySelector('.bas-consent-text').textContent = state.consentText;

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
      (state.started ? input : intro.querySelector('#bas-name')).focus();
      scroll();
    } else {
      launcher.focus();
    }
  }

  function showStage() {
    intro.hidden = state.started;
    form.hidden = !state.started;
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
    if (on && !t) { log.appendChild(el('div', { class: 'bas-msg bas-assistant bas-typing', 'aria-label': 'Bas is typing' }, '<span></span><span></span><span></span>')); scroll(); }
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
    api('start', { name: name, consent: true, page: location.pathname }).then(function (j) {
      btn.disabled = false;
      if (j.error) { err.textContent = j.error; err.hidden = false; return; }
      state.started = true;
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
    build();
    if (j.name) {
      state.started = true;
      (j.messages || []).forEach(function (m) { add(m.role, m.content); });
    }
    showStage();
  }).catch(function () {});
})();
