// Lightweight CRM storage on Postgres (Railway: add a Postgres service and
// reference its DATABASE_URL). Tables are created automatically on boot.
const crypto = require('crypto');
const { Pool } = require('pg');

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
  `);
}

async function createContact({ name, source = 'chat', consentText, kind = 'unknown', email, phone, pubName, town, notes }) {
  const id = crypto.randomUUID();
  const visitorId = crypto.randomBytes(24).toString('base64url');
  const { rows } = await q(
    `INSERT INTO contacts (id, visitor_id, name, source, consent_at, consent_text, kind, email, phone, pub_name, town, notes)
     VALUES ($1,$2,$3,$4,now(),$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [id, visitorId, name, source, consentText, kind, email || null, phone || null, pubName || null, town || null, notes || null]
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
            (SELECT min(starts_at) FROM calls c WHERE c.contact_id = k.id AND c.status = 'booked' AND c.starts_at > now()) AS next_call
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

module.exports = {
  enabled, migrate, STAGES, KINDS,
  createContact, getContactByVisitor, getContact, updateContact, advanceStage,
  addMessage, getMessages, getAllMessages,
  addCall, bookedCallsBetween, callsForContact, upcomingCalls,
  listContacts, stageCounts, deleteContact,
};
