// Pub search: full postcodes, outward codes ("SL7"), postcode areas ("RG"),
// towns, pub names and partial words ("marl"). If nothing matches directly,
// the place is looked up on postcodes.io (free, UK) and pubs are sorted by
// distance from it.
const BASE = (process.env.POSTCODES_API || 'https://api.postcodes.io').replace(/\/$/, '');
const FULL_PC = /^([a-z]{1,2}\d[a-z\d]?)\s*(\d[a-z]{2})$/i;
const OUTWARD = /^[a-z]{1,2}\d[a-z\d]?$/i;
const AREA = /^[a-z]{1,2}$/i;

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const compact = (s) => norm(s).replace(/ /g, '');
const outwardOf = (pc) => { const m = compact(pc).match(/^([a-z]{1,2}\d[a-z\d]?)(\d[a-z]{2})?$/); return m ? m[1] : compact(pc); };

function miles(a, b) {
  const r = Math.PI / 180;
  const x = Math.sin(((b.lat - a.lat) * r) / 2);
  const y = Math.sin(((b.lng - a.lng) * r) / 2);
  return 2 * 3959 * Math.asin(Math.sqrt(x * x + Math.cos(a.lat * r) * Math.cos(b.lat * r) * y * y));
}

function textMatches(venues, q) {
  const n = norm(q);
  const c = compact(q);
  if (!n) return venues.slice();
  const full = c.match(/^([a-z]{1,2}\d[a-z\d]?)(\d[a-z]{2})$/);
  return venues.filter((v) => {
    const vOut = outwardOf(v.postcode);
    if (full) return vOut === full[1];
    if (OUTWARD.test(c) && vOut === c) return true;
    // Half-typed postcode, e.g. "SL7 1"
    const [first, second] = n.split(' ');
    if (second && OUTWARD.test(first) && vOut === first && /^\d/.test(second)) return true;
    if (AREA.test(c) && vOut.replace(/\d.*$/, '') === c) return true;
    const hay = norm(`${v.name} ${v.town} ${v.address}`);
    // every word of the query appears at the start of a word in the venue text
    return n.split(' ').every((w) => hay.split(' ').some((h) => h.startsWith(w))) || hay.includes(n);
  });
}

async function fetchJson(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 3500);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(t);
  }
}

// Turn a postcode, outward code or place name into coordinates.
async function geocode(q) {
  const c = compact(q);
  if (FULL_PC.test(c)) {
    const j = await fetchJson(`${BASE}/postcodes/${encodeURIComponent(c)}`);
    if (j && j.result) return { lat: j.result.latitude, lng: j.result.longitude, label: j.result.postcode };
    // unknown full postcode: fall back to its outward code
    const out = c.match(FULL_PC)[1];
    const o = await fetchJson(`${BASE}/outcodes/${encodeURIComponent(out)}`);
    if (o && o.result) return { lat: o.result.latitude, lng: o.result.longitude, label: out.toUpperCase() };
  }
  if (OUTWARD.test(c)) {
    const j = await fetchJson(`${BASE}/outcodes/${encodeURIComponent(c)}`);
    if (j && j.result) return { lat: j.result.latitude, lng: j.result.longitude, label: c.toUpperCase() };
  }
  // Partial postcodes ("SL7 1") and towns or villages.
  if (/\d/.test(c)) {
    const j = await fetchJson(`${BASE}/postcodes/${encodeURIComponent(c)}/autocomplete?limit=1`);
    if (j && j.result && j.result[0]) {
      const p = await fetchJson(`${BASE}/postcodes/${encodeURIComponent(j.result[0])}`);
      if (p && p.result) return { lat: p.result.latitude, lng: p.result.longitude, label: p.result.postcode };
    }
  }
  const j = await fetchJson(`${BASE}/places?q=${encodeURIComponent(norm(q))}&limit=5`);
  const hit = j && j.result && (j.result.find((p) => /city|town|village|suburban|hamlet/i.test(p.local_type || '')) || j.result[0]);
  if (hit) return { lat: hit.latitude, lng: hit.longitude, label: hit.name_1 };
  return null;
}

// Returns { mode: 'all' | 'match' | 'nearest' | 'none', place, results: [{...venue, miles?}] }
async function findPubs(venues, query) {
  const q = String(query || '').trim().slice(0, 60);
  if (!q) return { mode: 'all', place: null, results: venues.slice() };
  const direct = textMatches(venues, q);
  const postcodeLike = /\d/.test(compact(q)) || AREA.test(compact(q));
  // A town or pub name that matches directly needs no lookup.
  if (direct.length && !postcodeLike) return { mode: 'match', place: null, results: direct.map((v) => ({ ...v })) };
  const where = await geocode(q);
  const withMiles = (list) => list.map((v) => (where ? { ...v, miles: miles(where, v) } : { ...v }));
  if (direct.length) {
    const res = withMiles(direct);
    if (where) res.sort((a, b) => a.miles - b.miles);
    return { mode: 'match', place: where && where.label, results: res };
  }
  if (where) {
    const res = withMiles(venues).sort((a, b) => a.miles - b.miles).slice(0, 5);
    return { mode: 'nearest', place: where.label, results: res };
  }
  return { mode: 'none', place: null, results: [] };
}

module.exports = { findPubs, textMatches, norm };
