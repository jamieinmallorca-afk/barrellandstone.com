// CRM admin: /admin, protected by ADMIN_PASSWORD.
const crypto = require('crypto');
const express = require('express');
const db = require('../lib/db');
const calendar = require('../lib/calendar');

const router = express.Router();
const COOKIE = 'bs_admin';
const SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update(`bs:${process.env.ADMIN_PASSWORD || ''}`).digest('hex');
const token = () => crypto.createHmac('sha256', SECRET).update('admin-v1').digest('hex');

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

router.use((req, res, next) => {
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.locals.noindex = true;
  res.locals.stageLabels = { new: 'New', qualified: 'Qualified', call_booked: 'Call booked', won: 'Won', lost: 'Lost' };
  res.locals.kindLabels = { unknown: 'Unknown', pub_owner: 'Pub owner', customer: 'Customer' };
  res.locals.fmtDate = (d) => d ? new Intl.DateTimeFormat('en-GB', { timeZone: calendar.TZ, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d)) : '';
  res.locals.callLabel = (d) => calendar.label(new Date(d));
  res.locals.dayLabel = (d) => d ? new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(d)) : '';
  res.locals.isoDay = (d) => d ? new Date(d).toISOString().slice(0, 10) : '';
  next();
});

router.get('/login', (req, res) => {
  res.render('admin/login', { title: 'CRM login | Barrel & Stone', description: '', error: null, configured: Boolean(process.env.ADMIN_PASSWORD) });
});
router.post('/login', express.urlencoded({ extended: false }), (req, res) => {
  const ok = process.env.ADMIN_PASSWORD && safeEqual(req.body.password || '', process.env.ADMIN_PASSWORD);
  if (!ok) return res.status(401).render('admin/login', { title: 'CRM login | Barrel & Stone', description: '', error: 'That password is not right.', configured: Boolean(process.env.ADMIN_PASSWORD) });
  res.cookie(COOKIE, token(), { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 7 * 24 * 3600 * 1000, path: '/admin' });
  res.redirect(303, '/admin');
});
router.post('/logout', (req, res) => {
  res.clearCookie(COOKIE, { path: '/admin' });
  res.redirect(303, '/admin/login');
});

// Everything below needs a valid session.
router.use((req, res, next) => {
  if (process.env.ADMIN_PASSWORD && safeEqual(req.cookies[COOKIE] || '', token())) return next();
  res.redirect(303, '/admin/login');
});
// ---------- Design V2 preview (admin only) ----------
const v2Copy = {
  'rustic-classic': 'The one that started it all. Oregano-spiked tomato, creamy Fior di Latte, and a base with proper crunch.',
  'nice-and-spicy': 'Calabrian \'nduja, hot salami and a scatter of chillies. Order a pint before it arrives.',
  'gone-trufflin': 'Black truffle and mushroom, smoked speck, Fior di Latte. No tomato, no regrets.',
  'rock-the-parma': '18-month Parma ham, peppery rocket and shaved Parmigiano, finished with balsamic.',
  'garden-club': 'Roasted courgettes, sweet peppers, red onion and rocket. Members welcome. Membership: hungry.',
  'the-works': 'Smoked speck, Napoli salami and fennel salami. For when one meat simply won\'t do.',
  'simply-salami': 'Napoli salami on our tomato sauce and Fior di Latte. Simple, and very good at it.',
  'chicken-and-pesto': 'Green pesto and garlic, seared chicken, courgettes, capers and toasted pine nuts.',
  'the-vegan': 'Our tomato sauce and Violife mozzarella, ready for any veg you fancy.',
};
const v2Photos = {
  'rustic-classic': 'pizza-rustic-classic', 'nice-and-spicy': 'pizza-nice-and-spicy', 'gone-trufflin': 'pizza-gone-trufflin',
  'rock-the-parma': 'pizza-rock-the-parma', 'garden-club': 'pizza-garden-club', 'the-works': 'pizza-the-works',
};
function v2Locals(req, res) {
  const menu = req.app.locals.menu;
  return {
    description: '', noindex: true, v2Copy, v2Photos,
    pizzas: menu.pizzas, sides: menu.sides, drinks: menu.drinks,
    favourites: menu.pizzas.filter((p) => p.signature),
    venues: req.app.locals.venues,
    fmtPrice: (n) => '£' + (Number.isInteger(n) ? n : n.toFixed(2)),
  };
}
router.get('/v2', (req, res) => res.render('v2/index', { ...v2Locals(req, res), title: 'V2 preview | Barrel & Stone', page: 'home' }));
router.get('/v2/menu', (req, res) => res.render('v2/menu', { ...v2Locals(req, res), title: 'V2 menu preview | Barrel & Stone', page: 'menu' }));

router.use((req, res, next) => {
  if (!db.enabled) return res.status(503).render('admin/setup', { title: 'CRM setup | Barrel & Stone', description: '' });
  next();
});

router.get('/', async (req, res, next) => {
  try {
    const filters = { stage: req.query.stage || '', kind: req.query.kind || '', search: (req.query.q || '').toString().slice(0, 80) };
    const [leads, counts, calls, reminders] = await Promise.all([db.listContacts(filters), db.stageCounts(), db.upcomingCalls(), db.dueReminders()]);
    const todayUk = new Intl.DateTimeFormat('en-CA', { timeZone: calendar.TZ }).format(new Date());
    res.render('admin/index', { title: 'Leads | Barrel & Stone CRM', description: '', leads, counts, calls, reminders, todayUk, filters, stages: db.STAGES, googleEnabled: calendar.googleEnabled });
  } catch (e) { next(e); }
});

router.get('/export.csv', async (req, res, next) => {
  try {
    const leads = await db.listContacts({});
    const cols = ['created_at', 'name', 'email', 'phone', 'pub_name', 'town', 'kind', 'stage', 'score', 'summary', 'source', 'next_call'];
    const esc = (v) => `"${String(v == null ? '' : v instanceof Date ? v.toISOString() : v).replace(/"/g, '""')}"`;
    res.type('text/csv').attachment(`barrel-and-stone-leads-${new Date().toISOString().slice(0, 10)}.csv`)
      .send([cols.join(','), ...leads.map((l) => cols.map((c) => esc(l[c])).join(','))].join('\n'));
  } catch (e) { next(e); }
});

router.get('/leads/:id', async (req, res, next) => {
  try {
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return res.redirect('/admin');
    const lead = await db.getContact(req.params.id);
    if (!lead) return res.redirect('/admin');
    const [messages, calls, notes, reminders] = await Promise.all([
      db.getAllMessages(lead.id), db.callsForContact(lead.id), db.notesFor(lead.id), db.remindersFor(lead.id),
    ]);
    const todayUk = new Intl.DateTimeFormat('en-CA', { timeZone: calendar.TZ }).format(new Date());
    res.render('admin/lead', {
      title: `${lead.name} | Barrel & Stone CRM`, description: '', lead, messages, calls, notes, reminders, todayUk,
      stages: db.STAGES, kinds: db.KINDS, saved: req.query.saved || '', error: req.query.error || '', googleEnabled: calendar.googleEnabled,
    });
  } catch (e) { next(e); }
});

router.post('/leads/:id', express.urlencoded({ extended: false }), async (req, res, next) => {
  try {
    const { name, email, phone, pub_name, town, kind, stage, score } = req.body;
    await db.updateContact(req.params.id, { name, email, phone, pub_name, town, kind, stage, score });
    res.redirect(303, `/admin/leads/${req.params.id}?saved=1`);
  } catch (e) { next(e); }
});

const form = express.urlencoded({ extended: false });
const back = (req, res, flag) => res.redirect(303, `/admin/leads/${req.params.id}?saved=${flag}`);

router.post('/leads/:id/next-step', form, async (req, res, next) => {
  try {
    await db.setNextStep(req.params.id, req.body.next_step, req.body.next_step_due);
    back(req, res, 'next');
  } catch (e) { next(e); }
});

router.post('/leads/:id/notes', form, async (req, res, next) => {
  try {
    await db.addNote(req.params.id, req.body.body);
    back(req, res, 'note');
  } catch (e) { next(e); }
});
router.post('/leads/:id/notes/:noteId/delete', async (req, res, next) => {
  try {
    await db.deleteNote(req.params.id, req.params.noteId);
    back(req, res, 'note-deleted');
  } catch (e) { next(e); }
});

router.post('/leads/:id/reminders', form, async (req, res, next) => {
  try {
    const body = String(req.body.body || '').trim();
    const dueAt = calendar.localToDate(req.body.due_date, req.body.due_time);
    if (!body || !dueAt) return res.redirect(303, `/admin/leads/${req.params.id}?error=reminder#reminders`);
    const lead = await db.getContact(req.params.id);
    if (!lead) return res.redirect('/admin');
    let eventId = null;
    try { eventId = await calendar.addReminderEvent(lead, dueAt, body); }
    catch (e) { console.error('[reminder] calendar', e.message); }
    await db.addReminder(lead.id, dueAt, body, eventId);
    back(req, res, 'reminder');
  } catch (e) { next(e); }
});

// Done / undo / delete work from the lead page and the leads list (?from=list).
router.post('/reminders/:rid/:action(done|undo|delete)', async (req, res, next) => {
  try {
    const r = await db.getReminder(req.params.rid);
    if (!r) return res.redirect(303, '/admin');
    if (req.params.action === 'delete') {
      await db.deleteReminder(r.id);
      await calendar.deleteEvent(r.google_event_id);
    } else {
      await db.setReminderDone(r.id, req.params.action === 'done');
    }
    if (req.query.from === 'list') return res.redirect(303, '/admin');
    res.redirect(303, `/admin/leads/${r.contact_id}?saved=reminder-${req.params.action}#reminders`);
  } catch (e) { next(e); }
});

router.post('/leads/:id/delete', express.urlencoded({ extended: false }), async (req, res, next) => {
  try {
    if (req.body.confirm !== 'yes') return res.redirect(303, `/admin/leads/${req.params.id}`);
    const rems = await db.remindersFor(req.params.id);
    await db.deleteContact(req.params.id);
    for (const r of rems) if (!r.done_at) await calendar.deleteEvent(r.google_event_id);
    res.redirect(303, '/admin?deleted=1');
  } catch (e) { next(e); }
});

module.exports = router;
