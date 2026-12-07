const express = require('express');
const db = require('../lib/db');
const chat = require('../lib/chat');
const calendar = require('../lib/calendar');
const attribution = require('../lib/attribution');
const notify = require('../lib/notify');
const zoho = require('../lib/zoho');

function sourceFields(raw) {
  const att = attribution.parse(raw);
  const src = attribution.resolve(att, null);
  return { leadSource: src.leadSource, leadSourceDetail: src.leadSourceDetail, attribution: att ? { ...att, firstTouch: src.firstTouch, lastTouch: src.lastTouch } : null };
}

const router = express.Router();
router.use(express.json({ limit: '10kb' }));

const COOKIE = 'bs_vid';
const CONSENT_TEXT =
  'I agree to Barrel & Stone storing my name, the details I share and this conversation so they can answer my questions and, if I ask, arrange a call. I can ask for my data to be deleted at any time.';

// Very small in-memory rate limiter (per key, sliding window).
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(key, arr);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
  return arr.length > max;
}

const cookieOpts = (req) => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: req.secure,
  maxAge: 365 * 24 * 3600 * 1000,
  path: '/',
});

function publicMessages(rows) {
  return rows.map((m) => ({ role: m.role, content: m.content }));
}

router.get('/session', async (req, res) => {
  if (!db.enabled) return res.json({ enabled: false });
  const ai = chat.enabled;
  const needEmail = await calendar.needsEmail().catch(() => false);
  try {
    const contact = await db.getContactByVisitor(req.cookies[COOKIE]);
    if (!contact) return res.json({ enabled: true, ai, needEmail, consentText: CONSENT_TEXT });
    res.json({ enabled: true, ai, needEmail, name: contact.name, pub: contact.pub_name, town: contact.town, messages: publicMessages(await db.getMessages(contact.id, 30)) });
  } catch (e) {
    console.error('[chat session]', e);
    res.json({ enabled: false });
  }
});

router.post('/start', async (req, res) => {
  if (!db.enabled || !chat.enabled) return res.status(503).json({ error: 'Chat is offline right now.' });
  if (limited(`start:${req.ip}`, 10, 3600_000)) return res.status(429).json({ error: 'Too many new chats from this connection. Try again later.' });
  const name = String(req.body.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'Add your name to start the chat.' });
  if (req.body.consent !== true) return res.status(400).json({ error: 'Tick the box to agree to us storing your details, so we can help.' });
  try {
    const contact = await db.createContact({ name, source: 'chat', consentText: CONSENT_TEXT, ...sourceFields(req.body.attribution) });
    const hello = chat.greeting(name);
    await db.addMessage(contact.id, 'assistant', hello, req.body.page);
    res.cookie(COOKIE, contact.visitor_id, cookieOpts(req));
    res.json({ name, messages: [{ role: 'assistant', content: hello }] });
  } catch (e) {
    console.error('[chat start]', e);
    res.status(500).json({ error: 'Chat could not start. Try again in a moment.' });
  }
});

router.post('/message', async (req, res) => {
  if (!db.enabled || !chat.enabled) return res.status(503).json({ error: 'Chat is offline right now.' });
  const text = String(req.body.message || '').trim().slice(0, 1500);
  if (!text) return res.status(400).json({ error: 'Type a message first.' });
  try {
    const contact = await db.getContactByVisitor(req.cookies[COOKIE]);
    if (!contact) return res.status(401).json({ error: 'Your chat has ended. Start a new one.', restart: true });
    if (limited(`msg:${contact.id}`, 40, 3600_000) || limited(`ip:${req.ip}`, 120, 3600_000)) {
      return res.status(429).json({ error: 'You’re sending messages very quickly. Give it a minute, or call us instead.' });
    }
    const page = String(req.body.page || '').slice(0, 100);
    res.json(await chat.reply(contact, text, page));
  } catch (e) {
    console.error('[chat message]', e);
    res.status(500).json({ error: 'B&S couldn’t reply just now. Try again, or call 01628 327 800.' });
  }
});

// ---------- "Book a call": fixed four-question booking flow ----------
router.get('/slots', async (req, res) => {
  if (!db.enabled) return res.status(503).json({ error: 'Booking is offline right now.' });
  if (limited(`slots:${req.ip}`, 60, 3600_000)) return res.status(429).json({ error: 'Too many requests. Try again shortly.' });
  try {
    res.json({ slots: await calendar.availableSlots({ max: 9 }) });
  } catch (e) {
    console.error('[book slots]', e);
    res.status(500).json({ error: 'We couldn\u2019t load times just now.' });
  }
});

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
function parseContact(v) {
  const s = String(v || '').trim().slice(0, 120);
  if (EMAIL.test(s)) return { email: s.toLowerCase() };
  const digits = s.replace(/[\s().-]/g, '');
  if (/^\+?\d{10,14}$/.test(digits)) return { phone: s };
  return null;
}

router.post('/book', async (req, res) => {
  if (!db.enabled) return res.status(503).json({ error: 'Booking is offline right now. Call us on 01628 327 800.' });
  if (limited(`book:${req.ip}`, 8, 3600_000)) return res.status(429).json({ error: 'Too many bookings from this connection. Call us on 01628 327 800.' });
  const clean = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const name = clean(req.body.name, 60);
  const pub = clean(req.body.pub, 80);
  const town = clean(req.body.town, 80);
  const via = parseContact(req.body.contact);
  const page = clean(req.body.page, 100);
  if (!name || !pub || !town) return res.status(400).json({ error: 'Something\u2019s missing. Start again and fill in each step.', step: 'name' });
  if (!via) return res.status(400).json({ error: 'That doesn\u2019t look like a phone number or email. Try again.', step: 'contact' });
  if (!via.email && (await calendar.needsEmail().catch(() => false))) {
    return res.status(400).json({ error: 'We need an email address to send your calendar invite. Please enter your email.', step: 'contact' });
  }
  try {
    let contact = await db.getContactByVisitor(req.cookies[COOKIE]);
    if (!contact) {
      if (req.body.consent !== true) return res.status(400).json({ error: 'Tick the box so we can store your details and confirm the call.', step: 'contact' });
      contact = await db.createContact({ name, source: 'book_a_call', consentText: CONSENT_TEXT, kind: 'pub_owner', ...sourceFields(req.body.attribution) });
      res.cookie(COOKIE, contact.visitor_id, cookieOpts(req));
    }
    contact = await db.updateContact(contact.id, {
      name, pub_name: pub, town, kind: 'pub_owner', ...via,
      summary: contact.summary || `Booked a tasting call: ${pub}, ${town}.`,
    });
    let call;
    try {
      call = await calendar.bookCall(contact, req.body.start);
    } catch (e) {
      console.error('[book] booking failed', e.message);
      return res.status(409).json({ error: 'Sorry, that time has just gone. Pick another.', step: 'slot' });
    }
    await db.advanceStage(contact.id, 'call_booked');
    if (!via.email) {
      try { await db.addReminder(contact.id, new Date(), `Phone ${via.phone} to confirm the ${call.label} call`); }
      catch (e) { console.error('[book] reminder', e.message); }
    }
    const how = via.email ? `by email at ${via.email}${call.googleEnabled || call.zohoBookings ? ', with a calendar invite' : ''}` : `by phone on ${via.phone}`;
    const done = `You're booked in for ${call.label} (UK time). We'll confirm ${how}. Speak soon, ${name.split(' ')[0]}!`;
    // Keep the exchange in the CRM transcript.
    const log = [
      ['assistant', 'What\u2019s your name?'], ['user', name],
      ['assistant', 'What\u2019s the name of your business?'], ['user', pub],
      ['assistant', 'Where is it?'], ['user', town],
      ['assistant', 'Pick a time for a 30-minute call.'], ['user', call.label],
      ['assistant', 'What\u2019s the best phone number or email to confirm?'], ['user', via.email || via.phone],
      ['assistant', done],
    ];
    for (const [role, text] of log) await db.addMessage(contact.id, role, text, page);
    notify.newLead(await db.getContact(contact.id), { callLabel: call.label });
    zoho.queueSync(contact.id);
    res.json({ ok: true, label: call.label, message: done });
  } catch (e) {
    console.error('[book]', e);
    res.status(500).json({ error: 'We couldn\u2019t book that just now. Call us on 01628 327 800.' });
  }
});

// Visitor self-service erasure ("Forget me").
router.post('/forget', async (req, res) => {
  try {
    const contact = db.enabled ? await db.getContactByVisitor(req.cookies[COOKIE]) : null;
    if (contact) await db.deleteContact(contact.id);
  } catch (e) {
    console.error('[chat forget]', e);
  }
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

module.exports = { router, CONSENT_TEXT };
