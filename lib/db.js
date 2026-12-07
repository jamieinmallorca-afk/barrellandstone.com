// Lightweight CRM storage on Postgres (Railway: add a Postgres service and
// reference its DATABASE_URL). Tables are created automatically on boot.
const crypto = require('crypto');
const { Pool, types } = require('pg');

// Keep DATE columns as plain 'YYYY-MM-DD' strings (no time zone shifts).
types.setTypeParser(1082, (v) => v);

const enabled = Boolean(process.env.DATABASE_URL);
const pool = enabled
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: /localhost|127\.0\.0\.1|\.railway\.internal/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false },
      max: 5,
    })
  : null;

const STAGES = ['new', 'qualified', 'call_booked', 'won', 'lost'];
const KINDS = ['unknown', 'pub_owner', 'customer'];

const q = (text, params) => pool.query(text, params);

async function migrate() {
  if (!enabled) return;
  await q(`
    CREATE TABLE IF NOT EXISTS contacts (
      id            UUID PRIMARY KEY,
      visitor_id    TEXT UNIQUE,
      name          TEXT NOT NULL,
      email         TEXT,
      phone         TEXT,
      pub_name      TEXT,
      town          TEXT,
      kind          TEXT NOT NULL DEFAULT 'unknown',
      stage         TEXT NOT NULL DEFAULT 'new',
      score         TEXT,
      qualification JSONB NOT NULL DEFAULT '{}'::jsonb,
      summary       TEXT,
      notes         TEXT,
      source        TEXT NOT NULL DEFAULT 'chat',
      consent_at    TIMESTAMPTZ,
      consent_text  TEXT,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS messages (
      id          BIGSERIAL PRIMARY KEY,
      contact_id  UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      role        TEXT NOT NULL,
      content     TEXT NOT NULL,
      page        TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS messages_contact_idx ON messages (contact_id, id);
    CREATE TABLE IF NOT EXISTS calls (
      id               BIGSERIAL PRIMARY KEY,
      contact_id       UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      starts_at        TIMESTAMPTZ NOT NULL,
      ends_at          TIMESTAMPTZ NOT NULL,
      google_event_id  TEXT,
      meet_link        TEXT,
      status           TEXT NOT NULL DEFAULT 'booked',
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS calls_starts_idx ON calls (starts_at);
    CREATE TABLE IF NOT EXISTS settings (
      key         TEXT PRIMARY KEY,
      value       TEXT,
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS zoho_lead_id TEXT;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS zoho_synced_at TIMESTAMPTZ;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS zoho_error TEXT;
    ALTER TABLE calls ADD COLUMN IF NOT EXISTS zoho_booking_id TEXT;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS lead_source TEXT;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS lead_source_detail TEXT;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS attribution JSONB;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS next_step TEXT;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS next_step_due DATE;
    CREATE TABLE IF NOT EXISTS notes (
      id          BIGSERIAL PRIMARY KEY,
      contact_id  UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      body        TEXT NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS notes_contact_idx ON notes (contact_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS reminders (
      id               BIGSERIAL PRIMARY KEY,
      contact_id       UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      due_at           TIMESTAMPTZ NOT NULL,
      body             TEXT NOT NULL,
      google_event_id  TEXT,
      done_at          TIMESTAMPTZ,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS reminders_open_idx ON reminders (due_at) WHERE done_at IS NULL;
  `);
}

async function createContact({ name, source = 'chat', consentText, kind = 'unknown', email, phone, pubName, town, notes, leadSource, leadSourceDetail, attribution, qualification }) {
  const id = crypto.randomUUID();
  const visitorId = crypto.randomBytes(24).toString('base64url');
  const { rows } = await q(
    `INSERT INTO contacts (id, visitor_id, name, source, consent_at, consent_text, kind, email, phone, pub_name, town, notes, lead_source, lead_source_detail, attribution, qualification)
     VALUES ($1,$2,$3,$4,now(),$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
    [id, visitorId, name, source, consentText, kind, email || null, phone || null, pubName || null, town || null, notes || null,
     leadSource || null, leadSourceDetail || null, attribution ? JSON.stringify(attribution) : null, JSON.stringify(qualification || {})]
  );
  return rows[0];
}

async function getContactByVisitor(visitorId) {
  if (!visitorId) return null;
  const { rows } = await q(`UPDATE contacts SET last_seen_at = now() WHERE visitor_id = $1 RETURNING *`, [visitorId]);
  return rows[0] || null;
}

async function getContact(id) {
  const { rows } = await q(`SELECT * FROM contacts WHERE id = $1`, [id]);
  return rows[0] || null;
}

const EDITABLE = { name: 'name', email: 'email', phone: 'phone', pub_name: 'pub_name', town: 'town', kind: 'kind', stage: 'stage', score: 'score', summary: 'summary', notes: 'notes' };

async function updateContact(id, fields) {
  const sets = [];
  const vals = [];
  for (const [k, col] of Object.entries(EDITABLE)) {
    if (fields[k] === undefined || fields[k] === null) continue;
    let v = String(fields[k]).trim().slice(0, 2000);
    if (k === 'stage' && !STAGES.includes(v)) continue;
    if (k === 'kind' && !KINDS.includes(v)) continue;
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  }
  if (fields.qualification && typeof fields.qualification === 'object') {
    vals.push(JSON.stringify(fields.qualification));
    sets.push(`qualification = qualification || $${vals.length}::jsonb`);
  }
  if (!sets.length) return getContact(id);
  vals.push(id);
  const { rows } = await q(`UPDATE contacts SET ${sets.join(', ')}, updated_at = now() WHERE id = $${vals.length} RETURNING *`, vals);
  return rows[0];
}

// Only ever move a lead forward automatically (never undo "won"/"lost" set by staff).
async function advanceStage(id, stage) {
  const order = { new: 0, qualified: 1, call_booked: 2 };
  if (!(stage in order)) return;
  await q(
    `UPDATE contacts SET stage = $2, updated_at = now()
     WHERE id = $1 AND stage IN ('new','qualified','call_booked')
       AND (CASE stage WHEN 'new' THEN 0 WHEN 'qualified' THEN 1 ELSE 2 END) < $3`,
    [id, stage, order[stage]]
  );
}

async function addMessage(contactId, role, content, page) {
  await q(`INSERT INTO messages (contact_id, role, content, page) VALUES ($1,$2,$3,$4)`, [contactId, role, String(content).slice(0, 8000), page || null]);
}

async function getMessages(contactId, limit = 40) {
  const { rows } = await q(
    `SELECT role, content, page, created_at FROM (
       SELECT * FROM messages WHERE contact_id = $1 ORDER BY id DESC LIMIT $2
     ) m ORDER BY id ASC`,
    [contactId, limit]
  );
  return rows;
}

async function getAllMessages(contactId) {
  const { rows } = await q(`SELECT role, content, page, created_at FROM messages WHERE contact_id = $1 ORDER BY id ASC`, [contactId]);
  return rows;
}

async function addCall(contactId, { startsAt, endsAt, googleEventId, meetLink }) {
  const { rows } = await q(
    `INSERT INTO calls (contact_id, starts_at, ends_at, google_event_id, meet_link) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [contactId, startsAt, endsAt, googleEventId || null, meetLink || null]
  );
  return rows[0];
}

async function bookedCallsBetween(from, to) {
  const { rows } = await q(`SELECT starts_at, ends_at FROM calls WHERE status = 'booked' AND starts_at < $2 AND ends_at > $1`, [from, to]);
  return rows;
}

async function callsForContact(contactId) {
  const { rows } = await q(`SELECT * FROM calls WHERE contact_id = $1 ORDER BY starts_at DESC`, [contactId]);
  return rows;
}

async function upcomingCalls() {
  const { rows } = await q(
    `SELECT c.*, k.name, k.pub_name, k.town, k.email FROM calls c JOIN contacts k ON k.id = c.contact_id
     WHERE c.status = 'booked' AND c.starts_at > now() - interval '1 hour' ORDER BY c.starts_at ASC LIMIT 50`
  );
  return rows;
}

async function listContacts({ stage, kind, search } = {}) {
  const where = [];
  const vals = [];
  if (stage && STAGES.includes(stage)) { vals.push(stage); where.push(`stage = $${vals.length}`); }
  if (kind && KINDS.includes(kind)) { vals.push(kind); where.push(`kind = $${vals.length}`); }
  if (search) {
    vals.push(`%${search}%`);
    where.push(`(name ILIKE $${vals.length} OR email ILIKE $${vals.length} OR pub_name ILIKE $${vals.length} OR town ILIKE $${vals.length})`);
  }
  const { rows } = await q(
    `SELECT k.*, (SELECT count(*) FROM messages m WHERE m.contact_id = k.id)::int AS message_count,
            (SELECT min(starts_at) FROM calls c WHERE c.contact_id = k.id AND c.status = 'booked' AND c.starts_at > now()) AS next_call,
            (SELECT min(due_at) FROM reminders r WHERE r.contact_id = k.id AND r.done_at IS NULL) AS next_reminder
     FROM contacts k ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY k.updated_at DESC LIMIT 500`,
    vals
  );
  return rows;
}

async function stageCounts() {
  const { rows } = await q(`SELECT stage, count(*)::int AS n FROM contacts GROUP BY stage`);
  return Object.fromEntries(STAGES.map((s) => [s, (rows.find((r) => r.stage === s) || {}).n || 0]));
}

async function deleteContact(id) {
  await q(`DELETE FROM contacts WHERE id = $1`, [id]);
}

// ---------- Next step, notes, reminders ----------
async function setNextStep(id, text, due) {
  const t = String(text || '').trim().slice(0, 300) || null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(due || '') ? due : null;
  await q(`UPDATE contacts SET next_step = $2, next_step_due = $3, updated_at = now() WHERE id = $1`, [id, t, t ? d : null]);
}

async function addNote(contactId, body) {
  const b = String(body || '').trim().slice(0, 4000);
  if (!b) return;
  await q(`INSERT INTO notes (contact_id, body) VALUES ($1,$2)`, [contactId, b]);
  await q(`UPDATE contacts SET updated_at = now() WHERE id = $1`, [contactId]);
}
async function notesFor(contactId) {
  const { rows } = await q(`SELECT * FROM notes WHERE contact_id = $1 ORDER BY created_at DESC`, [contactId]);
  return rows;
}
async function deleteNote(contactId, noteId) {
  await q(`DELETE FROM notes WHERE id = $1 AND contact_id = $2`, [noteId, contactId]);
}

async function addReminder(contactId, dueAt, body, googleEventId) {
  const { rows } = await q(
    `INSERT INTO reminders (contact_id, due_at, body, google_event_id) VALUES ($1,$2,$3,$4) RETURNING *`,
    [contactId, dueAt, String(body).trim().slice(0, 500), googleEventId || null]
  );
  return rows[0];
}
async function remindersFor(contactId) {
  const { rows } = await q(`SELECT * FROM reminders WHERE contact_id = $1 ORDER BY done_at IS NOT NULL, due_at ASC`, [contactId]);
  return rows;
}
async function getReminder(id) {
  const { rows } = await q(`SELECT * FROM reminders WHERE id = $1`, [id]);
  return rows[0] || null;
}
async function setReminderDone(id, done) {
  const { rows } = await q(`UPDATE reminders SET done_at = ${done ? 'now()' : 'NULL'} WHERE id = $1 RETURNING contact_id`, [id]);
  return rows[0] && rows[0].contact_id;
}
async function deleteReminder(id) {
  const { rows } = await q(`DELETE FROM reminders WHERE id = $1 RETURNING contact_id, google_event_id`, [id]);
  return rows[0] || null;
}
// Open reminders that are overdue or due in the next 7 days.
async function dueReminders() {
  const { rows } = await q(
    `SELECT r.*, k.name, k.pub_name FROM reminders r JOIN contacts k ON k.id = r.contact_id
     WHERE r.done_at IS NULL AND r.due_at < now() + interval '7 days' ORDER BY r.due_at ASC LIMIT 50`
  );
  return rows;
}

// ---------- Settings (small key/value store; secrets are encrypted) ----------
const SECRET_KEY = crypto.createHash('sha256').update(`settings:${process.env.SESSION_SECRET || process.env.ADMIN_PASSWORD || 'barrel-and-stone'}`).digest();
function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', SECRET_KEY, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
function unseal(value) {
  if (!value || !value.startsWith('v1:')) return value;
  const buf = Buffer.from(value.slice(3), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', SECRET_KEY, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}
async function getSetting(key) {
  if (!enabled) return null;
  const { rows } = await q(`SELECT value FROM settings WHERE key = $1`, [key]);
  if (!rows[0]) return null;
  try { return unseal(rows[0].value); } catch (e) { console.error('[settings] cannot decrypt', key); return null; }
}
async function setSetting(key, value, { secret = false } = {}) {
  if (value == null || value === '') { await q(`DELETE FROM settings WHERE key = $1`, [key]); return; }
  await q(`INSERT INTO settings (key, value, updated_at) VALUES ($1,$2,now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, secret ? seal(value) : String(value)]);
}
async function setZohoSync(id, { leadId, error }) {
  await q(`UPDATE contacts SET zoho_lead_id = COALESCE($2, zoho_lead_id), zoho_synced_at = CASE WHEN $3::text IS NULL THEN now() ELSE zoho_synced_at END, zoho_error = $3 WHERE id = $1`,
    [id, leadId || null, error ? String(error).slice(0, 500) : null]);
}
async function contactsForZohoBackfill() {
  const { rows } = await q(`SELECT id FROM contacts WHERE kind <> 'customer' AND (email IS NOT NULL OR phone IS NOT NULL) ORDER BY created_at ASC LIMIT 500`);
  return rows.map((r) => r.id);
}
async function setCallBookingId(callId, bookingId) {
  await q(`UPDATE calls SET zoho_booking_id = $2 WHERE id = $1`, [callId, bookingId]);
}

module.exports = {
  getSetting, setSetting, setZohoSync, contactsForZohoBackfill, setCallBookingId,
  setNextStep, addNote, notesFor, deleteNote,
  addReminder, remindersFor, getReminder, setReminderDone, deleteReminder, dueReminders,
  enabled, migrate, STAGES, KINDS,
  createContact, getContactByVisitor, getContact, updateContact, advanceStage,
  addMessage, getMessages, getAllMessages,
  addCall, bookedCallsBetween, callsForContact, upcomingCalls,
  listContacts, stageCounts, deleteContact,
};
