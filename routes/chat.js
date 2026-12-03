const express = require('express');
const db = require('../lib/db');
const chat = require('../lib/chat');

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
  if (!db.enabled || !chat.enabled) return res.json({ enabled: false });
  try {
    const contact = await db.getContactByVisitor(req.cookies[COOKIE]);
    if (!contact) return res.json({ enabled: true, consentText: CONSENT_TEXT });
    res.json({ enabled: true, name: contact.name, messages: publicMessages(await db.getMessages(contact.id, 30)) });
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
    const contact = await db.createContact({ name, source: 'chat', consentText: CONSENT_TEXT });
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
    res.status(500).json({ error: 'Bas couldn’t reply just now. Try again, or call 01628 327 800.' });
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
