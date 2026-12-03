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
router.use((req, res, next) => {
  if (!db.enabled) return res.status(503).render('admin/setup', { title: 'CRM setup | Barrel & Stone', description: '' });
  next();
});

router.get('/', async (req, res, next) => {
  try {
    const filters = { stage: req.query.stage || '', kind: req.query.kind || '', search: (req.query.q || '').toString().slice(0, 80) };
    const [leads, counts, calls] = await Promise.all([db.listContacts(filters), db.stageCounts(), db.upcomingCalls()]);
    res.render('admin/index', { title: 'Leads | Barrel & Stone CRM', description: '', leads, counts, calls, filters, stages: db.STAGES, googleEnabled: calendar.googleEnabled });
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
    const [messages, calls] = await Promise.all([db.getAllMessages(lead.id), db.callsForContact(lead.id)]);
    res.render('admin/lead', { title: `${lead.name} | Barrel & Stone CRM`, description: '', lead, messages, calls, stages: db.STAGES, kinds: db.KINDS, saved: req.query.saved === '1' });
  } catch (e) { next(e); }
});

router.post('/leads/:id', express.urlencoded({ extended: false }), async (req, res, next) => {
  try {
    const { name, email, phone, pub_name, town, kind, stage, score, notes } = req.body;
    await db.updateContact(req.params.id, { name, email, phone, pub_name, town, kind, stage, score, notes });
    res.redirect(303, `/admin/leads/${req.params.id}?saved=1`);
  } catch (e) { next(e); }
});

router.post('/leads/:id/delete', express.urlencoded({ extended: false }), async (req, res, next) => {
  try {
    if (req.body.confirm !== 'yes') return res.redirect(303, `/admin/leads/${req.params.id}`);
    await db.deleteContact(req.params.id);
    res.redirect(303, '/admin?deleted=1');
  } catch (e) { next(e); }
});

module.exports = router;
