const path = require('path');
const fs = require('fs');
const express = require('express');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const db = require('./lib/db');
const chat = require('./lib/chat');
const { findPubs } = require('./lib/search');
const attribution = require('./lib/attribution');
const notify = require('./lib/notify');
const zoho = require('./lib/zoho');
const { router: chatRouter, CONSENT_TEXT } = require('./routes/chat');
const adminRouter = require('./routes/admin');

const app = express();
// Changes on every deploy so browsers fetch fresh CSS, JS and images.
const ASSET_V = process.env.RAILWAY_GIT_COMMIT_SHA ? process.env.RAILWAY_GIT_COMMIT_SHA.slice(0, 8) : Date.now().toString(36);
const PORT = process.env.PORT || 3000;
const SITE_URL = (process.env.SITE_URL || 'https://www.barrelandstone.co.uk').replace(/\/$/, '');

const load = (file) => JSON.parse(fs.readFileSync(path.join(__dirname, 'data', file), 'utf8'));
const site = load('site.json');
const menu = load('menu.json');
const venues = load('venues.json');
chat.init({ site, menu, venues });
app.locals.menu = menu;
app.locals.venues = venues;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(compression());
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '7d' }));
app.use('/fonts/anton', express.static(path.join(__dirname, 'node_modules', '@fontsource', 'anton', 'files'), { maxAge: '365d' }));
app.use('/fonts/archivo', express.static(path.join(__dirname, 'node_modules', '@fontsource-variable', 'archivo', 'files'), { maxAge: '365d' }));
app.use('/fonts/bricolage', express.static(path.join(__dirname, 'node_modules', '@fontsource-variable', 'bricolage-grotesque', 'files'), { maxAge: '365d' }));
app.use('/fonts/young-serif', express.static(path.join(__dirname, 'node_modules', '@fontsource', 'young-serif', 'files'), { maxAge: '365d' }));
app.use('/fonts/newsreader', express.static(path.join(__dirname, 'node_modules', '@fontsource-variable', 'newsreader', 'files'), { maxAge: '365d' }));
app.use('/vendor/leaflet', express.static(path.join(__dirname, 'node_modules', 'leaflet', 'dist'), { maxAge: '30d' }));

// Image slots: drop a file named <slot>.jpg|jpeg|png|webp into public/img
// and it replaces the labelled placeholder automatically.
const IMG_DIR = path.join(__dirname, 'public', 'img');
const EXTS = ['webp', 'jpg', 'jpeg', 'png', 'svg'];
function findImage(slot) {
  for (const ext of EXTS) {
    if (fs.existsSync(path.join(IMG_DIR, `${slot}.${ext}`))) return `/img/${slot}.${ext}?v=${ASSET_V}`;
  }
  return null;
}

app.use((req, res, next) => {
  res.set('Cache-Control', 'no-cache');
  res.locals.site = site;
  res.locals.siteUrl = SITE_URL;
  res.locals.path = req.path;
  res.locals.findImage = findImage;
  res.locals.v = ASSET_V;
  next();
});

app.use('/api/chat', chatRouter);
app.use('/admin', adminRouter);

const tagLabels = { V: 'Vegetarian', VG: 'Vegan', N: 'Contains nuts', GF: 'Gluten-free base available' };

// Customer logos: drop files into public/img/logos (name the file after the customer).
function customerLogos() {
  const dir = path.join(__dirname, 'public', 'img', 'logos');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /\.(svg|png|webp|jpe?g)$/i.test(f)).sort()
    .map((f) => ({ src: `/img/logos/${f}`, alt: f.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ') }));
}
// Video links: YouTube, Vimeo or a direct .mp4 (e.g. /video/partner.mp4 or a CDN URL).
function videoEmbed(url) {
  if (!url) return null;
  let m = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/);
  if (m) return { kind: 'iframe', src: `https://www.youtube-nocookie.com/embed/${m[1]}?autoplay=1&rel=0` };
  m = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (m) return { kind: 'iframe', src: `https://player.vimeo.com/video/${m[1]}?autoplay=1` };
  if (/\.(mp4|webm)(\?|$)/i.test(url)) return { kind: 'video', src: url };
  return { kind: 'link', src: url };
}
const brochureUrl = () => (fs.existsSync(path.join(__dirname, 'public', 'brochure.pdf')) ? '/brochure.pdf' : null);

app.get('/', (req, res) => {
  res.render('index', {
    title: 'Artisan pizza for UK hospitality | Barrel & Stone',
    description: 'Exceptional pizza, simple preparation, better business. Barrel & Stone gives hospitality venues everything they need for a successful pizza offer.',
    logos: customerLogos(),
    sent: req.query.sent === '1',
    error: req.query.error || null,
    brochure: req.query.brochure || null,
    brochureUrl: brochureUrl(),
    testimonialVideo: videoEmbed(site.videos && site.videos.testimonial),
    prepVideo: videoEmbed(site.videos && site.videos.preparation),
  });
});

app.post('/brochure', async (req, res) => {
  const clean = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const name = clean(req.body.name, 60);
  const business = clean(req.body.business, 80);
  const email = clean(req.body.email, 120);
  if (req.body.website) return res.redirect(303, '/?brochure=sent#brochure');
  if (!name || !business || !/^\S+@\S+\.\S+$/.test(email) || req.body.consent !== 'yes') return res.redirect(303, '/?brochure=error#brochure');
  if (db.enabled) {
    try {
      const att = attribution.parse(req.body.attribution);
      const src = attribution.resolve(att, null);
      const c = await db.createContact({
        name, source: 'brochure', kind: 'pub_owner', email, pubName: business,
        notes: 'Requested the brochure.',
        consentText: 'Brochure form: I agree to Barrel & Stone storing these details to send me the brochure and follow up.',
        leadSource: src.leadSource, leadSourceDetail: src.leadSourceDetail,
        attribution: { ...att, firstTouch: src.firstTouch, lastTouch: src.lastTouch },
      });
      notify.newLead(c);
      zoho.queueSync(c.id);
      await db.addReminder(c.id, new Date(), brochureUrl() ? `Follow up brochure download: ${business}` : `Email the brochure to ${email} (${business})`);
    } catch (e) {
      console.error('[brochure] CRM save failed', e.message);
    }
  }
  res.redirect(303, '/?brochure=sent#brochure');
});

app.get('/menu', (req, res) => {
  res.render('menu', {
    title: 'Menu | Barrel & Stone stone-baked pizza',
    description: 'Our stone-baked pizza menu: classics, signatures, vegetarian, vegan and gluten-free bases, with full allergen information.',
    menu,
    tagLabels,
  });
});

app.get('/api/find', async (req, res) => {
  const r = await findPubs(venues, (req.query.q || '').toString());
  res.json({ mode: r.mode, place: r.place, results: r.results.map((v) => ({ id: v.id, miles: v.miles })) });
});

app.get('/find', async (req, res) => {
  const q = (req.query.q || '').toString().trim().slice(0, 60);
  const search = await findPubs(venues, q);
  res.render('find', {
    search,
    title: 'Find a Barrel & Stone venue near you',
    description: 'Every venue serving Barrel & Stone pizza, with addresses, opening times, directions and delivery links.',
    venues,
    q,
  });
});

app.get('/pizza-solution', (req, res) => {
  res.render('pizza-solution', {
    title: 'The complete Pizza Solution for hospitality venues | Barrel & Stone',
    description: 'Add a stone-baked pizza menu your whole team can make. Equipment, ingredients, training, menus and marketing, all from Barrel & Stone.',
    sent: req.query.sent === '1',
    error: req.query.error || null,
  });
});

// Enquiry options shown on the form (kept here so the CRM and Zoho use the same values).
const ENQUIRY_OPTIONS = {
  venue_type: ['Pub or bar', 'Hotel', 'Restaurant', 'Education', 'Leisure, golf or sports club', 'Contract catering or foodservice', 'National or multi-site group', 'Other'],
  sites: ['1', '2 to 5', '6 to 20', '21 to 50', 'More than 50'],
  volume: ['Under 50 pizzas a week', '50 to 150 a week', '150 to 300 a week', '300 to 500 a week', 'More than 500 a week', 'Not sure yet'],
  timeframe: ['As soon as possible', 'Within 1 to 3 months', 'Within 3 to 6 months', 'In 6 months or more', 'Just researching'],
  interests: ['Full Barrel & Stone concept', 'Supply only (pizza and ingredients)', 'Equipment', 'Training', 'Menus and marketing support'],
  heard: Object.keys(attribution.HEARD),
};
app.locals.ENQUIRY_OPTIONS = ENQUIRY_OPTIONS;

app.post('/enquiry', async (req, res) => {
  const b = req.body;
  const clean = (v, n = 120) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const pick = (v, list) => (list.includes(v) ? v : '');
  const name = clean(b.name, 60);
  const company = clean(b.business || b.pub, 100);
  const email = clean(b.email);
  const back = b.from === 'home' ? (q) => `/?${q}#contact` : (q) => `/pizza-solution?${q}#talk`;
  if (b.website) return res.redirect(303, back('sent=1')); // honeypot
  if (!name || !company || !/^\S+@\S+\.\S+$/.test(email)) return res.redirect(303, back('error=missing'));
  if (b.consent !== 'yes') return res.redirect(303, back('error=consent'));

  const interests = [].concat(b.interests || []).map((v) => pick(v, ENQUIRY_OPTIONS.interests)).filter(Boolean);
  const qualification = Object.fromEntries(Object.entries({
    venue_type: pick(b.venue_type, ENQUIRY_OPTIONS.venue_type) || clean(b.venue_type, 60),
    sites: pick(b.sites, ENQUIRY_OPTIONS.sites),
    current_supplier: clean(b.supplier, 100),
    volume: pick(b.volume, ENQUIRY_OPTIONS.volume),
    timeframe: pick(b.timeframe, ENQUIRY_OPTIONS.timeframe),
    interests: interests.join(', '),
    heard_about_us: pick(b.heard, ENQUIRY_OPTIONS.heard),
  }).filter(([, v]) => v));
  const att = attribution.parse(b.attribution);
  const src = attribution.resolve(att, qualification.heard_about_us);
  console.log('[enquiry]', JSON.stringify({ company, source: src.leadSource, at: new Date().toISOString() }));

  let lead = null;
  if (db.enabled) {
    try {
      lead = await db.createContact({
        name, source: 'enquiry_form', kind: 'pub_owner', email, phone: clean(b.phone, 40), pubName: company,
        town: clean(b.town, 80), notes: String(b.message || '').trim().slice(0, 2000) || null,
        consentText: 'Enquiry form: I agree to Barrel & Stone storing these details to respond to my enquiry.',
        leadSource: src.leadSource, leadSourceDetail: src.leadSourceDetail,
        attribution: { ...att, firstTouch: src.firstTouch, lastTouch: src.lastTouch, heard: src.heard },
        qualification,
      });
    } catch (e) {
      console.error('[enquiry] CRM save failed', e.message);
    }
  }
  if (lead) zoho.queueSync(lead.id);
  notify.newLead(lead || {
    id: '', source: 'enquiry_form', name, pub_name: company, email, phone: clean(b.phone, 40), town: clean(b.town, 80),
    notes: clean(b.message, 2000), qualification, lead_source: src.leadSource, lead_source_detail: src.leadSourceDetail,
  });
  res.redirect(303, back('sent=1'));
});

app.get('/privacy', (req, res) => {
  res.render('privacy', { title: 'Privacy notice | Barrel & Stone', description: 'How Barrel & Stone uses your personal information, including our chat assistant Bas.' });
});

app.get('/why-barrel-and-stone', (req, res) => {
  res.render('our-story', {
    title: 'Why Barrel & Stone | Stone-baked pizza made fresh at your local',
    description: 'Why Barrel & Stone exists: fresh, stone-baked pizza of an exceptional standard, served at partner venues by our trained pizza ambassadors.',
  });
});

app.get('/partners', (req, res) => {
  res.render('partners', {
    title: 'Partner login | Barrel & Stone',
    description: 'Sign in to the Barrel & Stone partner area.',
    notice: false,
    noindex: true,
  });
});
app.post('/partners', (req, res) => {
  res.render('partners', {
    title: 'Partner login | Barrel & Stone',
    description: 'Sign in to the Barrel & Stone partner area.',
    notice: true,
    noindex: true,
  });
});

// Old WordPress URLs → new pages
const redirects = {
  '/menu/': '/menu',
  '/contact': '/#contact',
  '/contact/': '/#contact',
  '/for-pubs': '/pizza-solution',
  '/our-story': '/why-barrel-and-stone',
  '/our-story/': '/why-barrel-and-stone',
  '/privacy-policy': '/privacy',
  '/privacy-policy/': '/privacy',
  '/my-account': '/partners',
  '/my-account/': '/partners',
};
Object.entries(redirects).forEach(([from, to]) => app.get(from, (req, res) => res.redirect(301, to)));

app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(`User-agent: *\nDisallow: /partners\nDisallow: /admin\nDisallow: /api/\nSitemap: ${SITE_URL}/sitemap.xml\n`);
});
app.get('/sitemap.xml', (req, res) => {
  const urls = ['/', '/pizza-solution', '/menu', '/find', '/why-barrel-and-stone'];
  res.type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      urls.map((u) => `  <url><loc>${SITE_URL}${u}</loc></url>`).join('\n') +
      `\n</urlset>\n`
  );
});
app.get('/health', (req, res) => res.json({ ok: true }));

app.use((req, res) => {
  res.status(404).render('404', { title: 'Page not found | Barrel & Stone', description: '', noindex: true });
});

app.use((err, req, res, next) => {
  console.error('[error]', err);
  res.status(500).send('Something went wrong. Please try again.');
});

db.migrate()
  .then(() => console.log(db.enabled ? 'CRM database ready' : 'CRM disabled: set DATABASE_URL'))
  .catch((e) => console.error('[db] migration failed', e))
  .finally(() => {
    if (!chat.enabled) console.log('Bas chat disabled: set ANTHROPIC_API_KEY');
    app.listen(PORT, () => console.log(`Barrel & Stone running on :${PORT}`));
  });
