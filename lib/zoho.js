// Zoho One integration (EU data centre by default).
//   CRM:      every business lead is upserted into Leads (matched on email),
//             owned by ZOHO_LEAD_OWNER_EMAIL, with workflows triggered.
//   Bookings: when a service is chosen in /admin/zoho, B&S offers that
//             service's real availability and books into Zoho Bookings
//             (which sends the invite, reminders and the Teams link).
//
// Setup: ZOHO_CLIENT_ID + ZOHO_CLIENT_SECRET in Railway (Self Client from
// api-console.zoho.eu), then paste a grant code at /admin/zoho.
const db = require('./db');

const ACCOUNTS = (process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.eu').replace(/\/$/, '');
const OWNER_EMAIL = (process.env.ZOHO_LEAD_OWNER_EMAIL || 'toms@barrelandstone.co.uk').toLowerCase();
const SCOPES = 'ZohoCRM.modules.ALL,ZohoCRM.settings.ALL,ZohoCRM.users.READ,zohobookings.data.CREATE';
const hasClient = () => Boolean(process.env.ZOHO_CLIENT_ID && process.env.ZOHO_CLIENT_SECRET);

// ---------- auth ----------
let tok = { token: null, exp: 0, api: null };

async function exchangeGrant(code) {
  if (!hasClient()) throw new Error('Add ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET in Railway first, then redeploy.');
  const r = await fetch(`${ACCOUNTS}/oauth/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: process.env.ZOHO_CLIENT_ID, client_secret: process.env.ZOHO_CLIENT_SECRET, code: String(code).trim() }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error || !j.refresh_token) {
    const why = j.error === 'invalid_code' ? 'That code has expired or was already used. Generate a new one (10-minute expiry) and paste it straight away.' : (j.error || `HTTP ${r.status}`);
    throw new Error(`Zoho didn't accept the code: ${why}`);
  }
  await db.setSetting('zoho_refresh_token', j.refresh_token, { secret: true });
  await db.setSetting('zoho_api_domain', j.api_domain || 'https://www.zohoapis.eu');
  await db.setSetting('zoho_scopes', j.scope || '');
  tok = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000, api: j.api_domain || 'https://www.zohoapis.eu' };
  meta = { fields: null, owner: undefined, at: 0 };
  return { apiDomain: tok.api, scope: j.scope };
}

async function refreshToken() {
  // A connection made on /admin/zoho (newer, may include Bookings) wins over the Railway variable.
  return (await db.getSetting('zoho_refresh_token')) || process.env.ZOHO_REFRESH_TOKEN || null;
}
async function connected() {
  return hasClient() && Boolean(await refreshToken());
}

async function accessToken() {
  if (tok.token && Date.now() < tok.exp - 120_000) return tok;
  const rt = await refreshToken();
  if (!hasClient() || !rt) throw new Error('Zoho is not connected');
  const r = await fetch(`${ACCOUNTS}/oauth/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: process.env.ZOHO_CLIENT_ID, client_secret: process.env.ZOHO_CLIENT_SECRET, refresh_token: rt }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Zoho token refresh failed: ${j.error || r.status}`);
  const api = j.api_domain || (await db.getSetting('zoho_api_domain')) || 'https://www.zohoapis.eu';
  tok = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000, api };
  return tok;
}

async function api(path, { method = 'GET', json, form, base = 'crm' } = {}) {
  const t = await accessToken();
  const url = `${t.api}${base === 'crm' ? '/crm/v8' : '/bookings/v1/json'}${path}`;
  const headers = { Authorization: `Zoho-oauthtoken ${t.token}` };
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const r = await fetch(url, { method, headers, body });
  if (r.status === 204) return {};
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch (e) { j = { raw: text }; }
  if (!r.ok) throw new Error(`Zoho ${method} ${path} ${r.status}: ${text.slice(0, 300)}`);
  return j;
}

// ---------- CRM metadata (cached) ----------
let meta = { fields: null, owner: undefined, at: 0 };
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

async function leadMeta() {
  if (meta.fields && Date.now() - meta.at < 3600_000) return meta;
  const f = await api('/settings/fields?module=Leads');
  const fields = {};
  for (const x of f.fields || []) {
    const info = { api: x.api_name, type: x.data_type, picklist: (x.pick_list_values || []).map((p) => p.actual_value || p.display_value) };
    fields[norm(x.api_name)] = info;
    fields[norm(x.field_label)] = info;
  }
  let owner = null;
  try {
    const u = await api('/users?type=ActiveUsers&per_page=200');
    const hit = (u.users || []).find((x) => String(x.email || '').toLowerCase() === OWNER_EMAIL);
    owner = hit ? { id: hit.id, name: hit.full_name, email: hit.email } : null;
  } catch (e) {
    console.error('[zoho] users', e.message);
  }
  meta = { fields, owner, at: Date.now() };
  return meta;
}

// Custom fields to create in Zoho (Leads). Matched by label, so the exact
// API name doesn't matter. Any that don't exist are simply skipped.
const CUSTOM_FIELDS = [
  ['Venue Type', (c) => c.qualification.venue_type],
  ['Number of Sites', (c) => c.qualification.sites],
  ['Current Supplier', (c) => c.qualification.current_supplier],
  ['Estimated Volume', (c) => c.qualification.volume],
  ['Launch Timeframe', (c) => c.qualification.timeframe],
  ['Areas of Interest', (c) => c.qualification.interests],
  ['How They Heard', (c) => c.qualification.heard_about_us],
  ['Website Channel', (c) => c.lead_source],
  ['Lead Source Detail', (c) => c.lead_source_detail],
  ['Website Lead Score', (c) => c.score],
  ['Enquiry Type', (c) => ({ enquiry_form: 'Website enquiry form', book_a_call: 'Tasting call booked', brochure: 'Brochure request', chat: 'B&S chat' }[c.source] || c.source)],
  ['Website CRM Link', (c) => (process.env.SITE_URL ? `${process.env.SITE_URL.replace(/\/$/, '')}/admin/leads/${c.id}` : null)],
];
// If the sales team adds our eight channels to the Lead Source picklist they're
// used as-is; otherwise the nearest standard Zoho value is used.
const LEAD_SOURCE_FALLBACK = {
  'Google search': 'Web Research', 'Paid advertising': 'Advertisement', 'Social media': 'Public Relations',
  'Referrals': 'External Referral', 'Email campaigns': 'Sales Email Alias', 'Trade shows and events': 'Trade Show',
  'Existing customer recommendations': 'Partner', 'Direct website visits': 'Web Download',
};

function splitName(full) {
  const parts = String(full || '').trim().split(/\s+/);
  if (parts.length < 2) return { first: null, last: parts[0] || 'Unknown' };
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] };
}

function description(c, messages, calls) {
  const q = c.qualification || {};
  const lines = [];
  if (c.summary) lines.push(`B&S summary: ${c.summary}`);
  if (c.notes) lines.push(`Message: ${c.notes}`);
  const qual = Object.entries(q).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`);
  if (qual.length) lines.push('', 'Answers:', ...qual);
  if (c.lead_source) lines.push('', `Lead source: ${c.lead_source}${c.lead_source_detail ? ` (${c.lead_source_detail})` : ''}`);
  const ft = c.attribution && c.attribution.first;
  if (ft && ft.landing) lines.push(`First visit: ${ft.at || ''} landing ${ft.landing}${ft.referrer ? ` from ${ft.referrer}` : ''}`);
  for (const k of calls || []) lines.push(`Call booked: ${new Date(k.starts_at).toISOString()}`);
  if (messages && messages.length) {
    lines.push('', 'Chat transcript:');
    for (const m of messages.slice(-40)) lines.push(`${m.role === 'assistant' ? 'B&S' : c.name}: ${m.content}`);
  }
  return lines.join('\n').trim().slice(0, 30000);
}

async function buildLead(c) {
  const m = await leadMeta();
  const { first, last } = splitName(c.name);
  const rec = {
    Last_Name: last, First_Name: first, Company: c.pub_name || `${c.name} (company not given)`,
    Email: c.email || undefined, Phone: c.phone || undefined, City: c.town || undefined,
  };
  const [messages, calls] = await Promise.all([db.getAllMessages(c.id), db.callsForContact(c.id)]);
  rec.Description = description(c, messages, calls);
  if (c.lead_source && m.fields.leadsource) {
    const pl = m.fields.leadsource.picklist;
    rec.Lead_Source = pl.includes(c.lead_source) ? c.lead_source : (pl.includes(LEAD_SOURCE_FALLBACK[c.lead_source]) ? LEAD_SOURCE_FALLBACK[c.lead_source] : undefined);
  }
  c.qualification = c.qualification || {};
  for (const [label, get] of CUSTOM_FIELDS) {
    const f = m.fields[norm(label)];
    const v = get(c);
    if (!f || v == null || v === '') continue;
    if (f.type === 'picklist' && !f.picklist.includes(v)) continue;
    if (f.type === 'multiselectpicklist') { rec[f.api] = String(v).split(/,\s*/).filter((x) => f.picklist.includes(x)); continue; }
    rec[f.api] = String(v).slice(0, f.type === 'textarea' ? 30000 : 255);
  }
  if (m.owner) rec.Owner = { id: m.owner.id };
  Object.keys(rec).forEach((k) => rec[k] === undefined && delete rec[k]);
  return rec;
}

// Push one website lead to Zoho. Safe to call repeatedly (upsert on email, or update by id).
async function syncContact(contactId) {
  if (!db.enabled || !(await connected())) return null;
  const c = await db.getContact(contactId);
  if (!c || c.kind === 'customer' || (!c.email && !c.phone)) return null;
  try {
    const rec = await buildLead(c);
    let res;
    if (c.zoho_lead_id) {
      res = await api('/Leads', { method: 'PUT', json: { data: [{ ...rec, id: c.zoho_lead_id }], trigger: ['workflow'] } });
    } else {
      res = await api('/Leads/upsert', { method: 'POST', json: { data: [rec], duplicate_check_fields: c.email ? ['Email'] : ['Phone'], trigger: ['workflow', 'approval', 'blueprint'] } });
    }
    const row = (res.data || [])[0] || {};
    if (row.status !== 'success') throw new Error(`${row.code || 'ERROR'}: ${row.message || ''} ${JSON.stringify(row.details || {})}`.slice(0, 400));
    await db.setZohoSync(c.id, { leadId: row.details && row.details.id });
    return row.details && row.details.id;
  } catch (e) {
    console.error('[zoho] sync', c.id, e.message);
    await db.setZohoSync(c.id, { error: e.message });
    return null;
  }
}

// Fire-and-forget, with a short debounce so a burst of chat updates makes one call.
const pending = new Map();
function queueSync(contactId) {
  if (!contactId) return;
  clearTimeout(pending.get(contactId));
  pending.set(contactId, setTimeout(() => { pending.delete(contactId); syncContact(contactId); }, 2500));
}

// ---------- Bookings ----------
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const bkDate = (y, m, d) => `${pad(d)}-${MONTHS[m - 1]}-${y}`;

async function bookingsConfig() {
  const service = process.env.ZOHO_BOOKINGS_SERVICE_ID || (await db.getSetting('bookings_service_id'));
  const staff = process.env.ZOHO_BOOKINGS_STAFF_ID || (await db.getSetting('bookings_staff_id'));
  if (!service || !staff || !(await connected())) return null;
  return { service, staff };
}

// "09:30 AM" / "9:30 am" / "14:00" -> [h, m]
function parseTime(s) {
  const m = String(s).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const ap = (m[3] || '').toLowerCase();
  if (ap.startsWith('p') && h < 12) h += 12;
  if (ap.startsWith('a') && h === 12) h = 0;
  return [h, Number(m[2])];
}

async function bookingSlotsForDay(cfg, y, m, d) {
  const qs = new URLSearchParams({ service_id: cfg.service, staff_id: cfg.staff, selected_date: bkDate(y, m, d) });
  const j = await api(`/availableslots?${qs}`, { base: 'bookings' });
  const data = j.response && j.response.returnvalue && j.response.returnvalue.data;
  return Array.isArray(data) ? data.map(parseTime).filter(Boolean) : [];
}

async function bookAppointment(cfg, { y, m, d, h, min, tz, name, email, phone, notes }) {
  const form = new FormData();
  form.append('service_id', cfg.service);
  form.append('staff_id', cfg.staff);
  form.append('from_time', `${bkDate(y, m, d)} ${pad(h)}:${pad(min)}:00`);
  form.append('timezone', tz);
  const customer = { name, email };
  if (phone) customer.phone_number = phone;
  form.append('customer_details', JSON.stringify(customer));
  if (notes) form.append('notes', String(notes).slice(0, 1000));
  const j = await api('/appointment', { method: 'POST', form, base: 'bookings' });
  const rv = j.response && j.response.returnvalue;
  if (!j.response || j.response.status !== 'success' || !rv || rv.status === 'failure') {
    throw new Error((rv && rv.message) || (j.response && j.response.errormessage) || 'Zoho Bookings could not book that time');
  }
  return { bookingId: rv.booking_id, meetLink: rv.meeting_link || rv.zoom_link || rv.teams_link || null, summaryUrl: rv.summary_url || null };
}

// For the admin page: list services and staff so the right ones can be picked.
async function bookingsCatalogue() {
  const ws = await api('/workspaces', { base: 'bookings' });
  const workspaces = (ws.response && ws.response.returnvalue && ws.response.returnvalue.data) || [];
  const out = [];
  for (const w of workspaces) {
    const sv = await api(`/services?workspace_id=${encodeURIComponent(w.id)}`, { base: 'bookings' });
    for (const s of (sv.response && sv.response.returnvalue && sv.response.returnvalue.data) || []) {
      const st = await api(`/staffs?service_id=${encodeURIComponent(s.id)}`, { base: 'bookings' });
      const staff = ((st.response && st.response.returnvalue && st.response.returnvalue.data) || []).map((x) => ({ id: x.id, name: x.name, email: x.email }));
      out.push({ workspace: w.name, id: s.id, name: s.name, duration: s.duration, staff });
    }
  }
  return out;
}

async function status() {
  const s = { hasClient: hasClient(), connected: await connected(), accounts: ACCOUNTS, ownerEmail: OWNER_EMAIL, scopes: await db.getSetting('zoho_scopes') };
  if (s.connected) {
    try {
      const m = await leadMeta();
      s.owner = m.owner;
      s.customFields = CUSTOM_FIELDS.map(([label]) => ({ label, found: Boolean(m.fields[norm(label)]) }));
      s.leadSourceValues = (m.fields.leadsource && m.fields.leadsource.picklist) || [];
    } catch (e) {
      s.error = e.message;
    }
    s.bookings = await bookingsConfig();
  }
  return s;
}

async function disconnect() {
  await db.setSetting('zoho_refresh_token', null);
  tok = { token: null, exp: 0, api: null };
  meta = { fields: null, owner: undefined, at: 0 };
}

module.exports = {
  SCOPES, exchangeGrant, connected, status, disconnect, syncContact, queueSync,
  bookingsConfig, bookingSlotsForDay, bookAppointment, bookingsCatalogue, LEAD_SOURCE_FALLBACK, CUSTOM_FIELDS,
};
