// Sales-call availability and booking.
// With Google credentials set, slots come from the sales calendar's free/busy
// and bookings create a real Google Calendar event (with Meet link + invite).
// Without them, slots come from business hours minus calls already in the CRM.
const crypto = require('crypto');
const db = require('./db');
const zoho = require('./zoho');

const TZ = process.env.CALL_TIMEZONE || 'Europe/London';
const [OPEN, CLOSE] = (process.env.CALL_HOURS || '09:30-17:00').split('-');
const DAYS = (process.env.CALL_DAYS || '1,2,3,4,5').split(',').map(Number); // 1 = Monday
const LENGTH = Number(process.env.CALL_LENGTH_MINUTES || 30);
const NOTICE_H = Number(process.env.CALL_MIN_NOTICE_HOURS || 4);
const CAL_ID = process.env.GOOGLE_CALENDAR_ID || 'primary';

const googleEnabled = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN);

// ---------- time zone helpers (no external libs) ----------
function tzOffsetMs(date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)])
  );
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}
function zonedToUtc(y, m, d, hh, mm) {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let t = guess - tzOffsetMs(new Date(guess));
  t = guess - tzOffsetMs(new Date(t));
  return new Date(t);
}
function zonedParts(date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' })
      .formatToParts(date).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value])
  );
  const wd = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), wd };
}
function label(date) {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }).format(date);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(date).replace(' ', '');
  return `${day}, ${time}`;
}

// ---------- Google API (plain REST) ----------
let tokenCache = { token: null, exp: 0 };
async function accessToken() {
  if (tokenCache.token && Date.now() < tokenCache.exp - 60_000) return tokenCache.token;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  if (!r.ok) throw new Error(`Google token error ${r.status}: ${await r.text()}`);
  const j = await r.json();
  tokenCache = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return tokenCache.token;
}
async function google(path, opts = {}) {
  const r = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (!r.ok) throw new Error(`Google Calendar error ${r.status}: ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}

async function busyBetween(from, to) {
  const busy = (await db.bookedCallsBetween(from, to)).map((b) => [new Date(b.starts_at), new Date(b.ends_at)]);
  if (googleEnabled) {
    const fb = await google('/freeBusy', {
      method: 'POST',
      body: JSON.stringify({ timeMin: from.toISOString(), timeMax: to.toISOString(), timeZone: TZ, items: [{ id: CAL_ID }] }),
    });
    for (const b of (fb.calendars[CAL_ID] || {}).busy || []) busy.push([new Date(b.start), new Date(b.end)]);
  }
  return busy;
}

// ---------- public API ----------
async function localFreeSlots(days = 10) {
  const now = new Date();
  const earliest = new Date(now.getTime() + NOTICE_H * 3600_000);
  const [oh, om] = OPEN.split(':').map(Number);
  const [ch, cm] = CLOSE.split(':').map(Number);
  const candidates = [];
  for (let i = 0; i <= days + 4 && candidates.length < 400; i++) {
    const p = zonedParts(new Date(now.getTime() + i * 86400_000));
    if (!DAYS.includes(p.wd)) continue;
    const dayEnd = zonedToUtc(p.y, p.m, p.d, ch, cm);
    for (let t = zonedToUtc(p.y, p.m, p.d, oh, om); t.getTime() + LENGTH * 60_000 <= dayEnd.getTime(); t = new Date(t.getTime() + LENGTH * 60_000)) {
      if (t > earliest) candidates.push(t);
    }
  }
  if (!candidates.length) return [];
  const busy = await busyBetween(candidates[0], new Date(candidates[candidates.length - 1].getTime() + LENGTH * 60_000));
  return candidates.filter((s) => {
    const e = new Date(s.getTime() + LENGTH * 60_000);
    return !busy.some(([bs, be]) => s < be && e > bs);
  });
}

// Hour and minute of a Date in the call time zone.
function zonedHM(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
    .formatToParts(date).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
  return [p.hour, p.minute];
}

// Zoho Bookings availability (its own working hours, holidays and the staff calendar).
const dayCache = new Map();
async function bookingsFreeSlots(cfg, days) {
  const now = new Date();
  const earliest = new Date(now.getTime() + NOTICE_H * 3600_000);
  const out = [];
  let checked = 0;
  for (let i = 0; i <= days + 4 && checked < days; i++) {
    const p = zonedParts(new Date(now.getTime() + i * 86400_000));
    if (!DAYS.includes(p.wd)) continue;
    checked++;
    const key = `${cfg.service}:${cfg.staff}:${p.y}-${p.m}-${p.d}`;
    let times = dayCache.get(key);
    if (!times || Date.now() - times.at > 180_000) {
      times = { at: Date.now(), list: await zoho.bookingSlotsForDay(cfg, p.y, p.m, p.d) };
      dayCache.set(key, times);
    }
    for (const [h, m] of times.list) {
      const t = zonedToUtc(p.y, p.m, p.d, h, m);
      if (t > earliest) out.push(t);
    }
  }
  return out;
}

async function freeSlots(days = 10) {
  const cfg = await zoho.bookingsConfig().catch(() => null);
  if (cfg) {
    try { return await bookingsFreeSlots(cfg, days); }
    catch (e) { console.error('[bookings] availability failed, using local hours', e.message); }
  }
  return localFreeSlots(days);
}

async function needsEmail() {
  return Boolean(await zoho.bookingsConfig().catch(() => null));
}

async function availableSlots({ days = 10, max = 12 } = {}) {
  const free = await freeSlots(days);
  // Spread suggestions across days rather than listing one morning.
  const byDay = new Map();
  for (const s of free) {
    const k = s.toISOString().slice(0, 10);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(s);
  }
  const picked = [];
  for (const slots of byDay.values()) {
    const three = [...new Set([slots[0], slots[Math.floor(slots.length / 2)], slots[slots.length - 1]])];
    for (const s of three) if (picked.length < max) picked.push(s);
    if (picked.length >= max) break;
  }
  return picked.map((s) => ({ start: s.toISOString(), label: label(s) }));
}

async function isFree(start) {
  const s = new Date(start);
  const e = new Date(s.getTime() + LENGTH * 60_000);
  const busy = await busyBetween(new Date(s.getTime() - 60_000), new Date(e.getTime() + 60_000));
  return !busy.some(([bs, be]) => s < be && e > bs);
}

// Accepts an ISO start time or a slot label like "Fri 4 Dec, 1:00pm".
async function resolveStart(value) {
  const v = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return new Date(v);
  const norm = (x) => x.toLowerCase().replace(/[^a-z0-9:]/g, '');
  const hit = (await freeSlots(14)).find((s) => norm(label(s)) === norm(v));
  if (!hit) throw new Error('That time is not one of the free slots. Call get_call_slots and offer the times it returns.');
  return hit;
}

async function bookCall(contact, start) {
  const startsAt = await resolveStart(start);
  if (Number.isNaN(startsAt.getTime())) throw new Error('That time could not be read.');
  const cfg = await zoho.bookingsConfig().catch(() => null);
  if (cfg) {
    if (!contact.email) throw new Error('EMAIL_REQUIRED');
    const p = zonedParts(startsAt);
    const [h, min] = zonedHM(startsAt);
    const bk = await zoho.bookAppointment(cfg, {
      y: p.y, m: p.m, d: p.d, h, min, tz: TZ, name: contact.name, email: contact.email, phone: contact.phone,
      notes: [contact.pub_name, contact.town, contact.summary].filter(Boolean).join(' | '),
    });
    dayCache.clear();
    const endsAt = new Date(startsAt.getTime() + LENGTH * 60_000);
    const call = await db.addCall(contact.id, { startsAt, endsAt, googleEventId: null, meetLink: bk.meetLink });
    if (bk.bookingId) await db.setCallBookingId(call.id, bk.bookingId);
    return { ...call, label: label(startsAt), googleEnabled: false, zohoBookings: true, invite: true };
  }
  if (startsAt.getTime() < Date.now() + NOTICE_H * 3600_000) throw new Error('That time is too soon. Pick a later slot.');
  if (!(await isFree(startsAt))) throw new Error('That slot has just been taken. Offer the next available times.');
  const endsAt = new Date(startsAt.getTime() + LENGTH * 60_000);
  let googleEventId = null;
  let meetLink = null;
  if (googleEnabled) {
    const who = [contact.name, contact.pub_name].filter(Boolean).join(', ');
    const ev = await google(`/calendars/${encodeURIComponent(CAL_ID)}/events?sendUpdates=all&conferenceDataVersion=1`, {
      method: 'POST',
      body: JSON.stringify({
        summary: `Barrel & Stone intro call: ${who}`,
        description: [
          contact.summary ? `Summary: ${contact.summary}` : null,
          contact.phone ? `Phone: ${contact.phone}` : null,
          process.env.SITE_URL ? `CRM: ${process.env.SITE_URL.replace(/\/$/, '')}/admin/leads/${contact.id}` : null,
        ].filter(Boolean).join('\n'),
        start: { dateTime: startsAt.toISOString(), timeZone: TZ },
        end: { dateTime: endsAt.toISOString(), timeZone: TZ },
        attendees: contact.email ? [{ email: contact.email, displayName: contact.name }] : [],
        conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
        reminders: { useDefault: true },
      }),
    });
    googleEventId = ev.id;
    meetLink = ev.hangoutLink || null;
  }
  const call = await db.addCall(contact.id, { startsAt, endsAt, googleEventId, meetLink });
  return { ...call, label: label(startsAt), googleEnabled };
}

// Reminders: an event on the sales calendar with a pop-up alert (no attendees).
async function addReminderEvent(contact, dueAt, body) {
  if (!googleEnabled) return null;
  const end = new Date(dueAt.getTime() + 15 * 60_000);
  const ev = await google(`/calendars/${encodeURIComponent(CAL_ID)}/events`, {
    method: 'POST',
    body: JSON.stringify({
      summary: `Reminder: ${body} (${[contact.name, contact.pub_name].filter(Boolean).join(', ')})`,
      description: process.env.SITE_URL ? `CRM: ${process.env.SITE_URL.replace(/\/$/, '')}/admin/leads/${contact.id}` : undefined,
      start: { dateTime: dueAt.toISOString(), timeZone: TZ },
      end: { dateTime: end.toISOString(), timeZone: TZ },
      transparency: 'transparent',
      reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 0 }] },
    }),
  });
  return ev.id;
}
async function deleteEvent(eventId) {
  if (!googleEnabled || !eventId) return;
  try { await google(`/calendars/${encodeURIComponent(CAL_ID)}/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' }); }
  catch (e) { if (!/ 410| 404/.test(e.message)) console.error('[calendar] delete failed', e.message); }
}
// "2026-12-08" + "10:30" in UK time -> Date
function localToDate(date, time) {
  const [y, m, d] = String(date).split('-').map(Number);
  const [hh, mm] = String(time || '09:00').split(':').map(Number);
  if (!y || !m || !d || Number.isNaN(hh)) return null;
  return zonedToUtc(y, m, d, hh, mm || 0);
}

module.exports = { availableSlots, bookCall, label, googleEnabled, TZ, addReminderEvent, deleteEvent, localToDate, needsEmail };
