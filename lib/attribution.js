// Turns what the browser recorded (UTM tags, ad click IDs, referrer) plus the
// visitor's own answer to "How did you hear about us?" into one lead source.
//
// Channels match the sales team's list:
//   Google search, Paid advertising, Social media, Referrals, Email campaigns,
//   Trade shows and events, Existing customer recommendations, Direct website visits

const CHANNELS = [
  'Google search', 'Paid advertising', 'Social media', 'Referrals', 'Email campaigns',
  'Trade shows and events', 'Existing customer recommendations', 'Direct website visits',
];

// Answers to "How did you hear about us?" and the channel they map to.
const HEARD = {
  'Google or another search engine': 'Google search',
  'An advert': 'Paid advertising',
  'Social media': 'Social media',
  'Recommended by a Barrel & Stone customer': 'Existing customer recommendations',
  'Recommended by someone else': 'Referrals',
  'Trade show or event': 'Trade shows and events',
  'Email from Barrel & Stone': 'Email campaigns',
  'Other': null,
};
// Things tracking can't see, so the visitor's answer wins.
const SELF_REPORTED_WINS = new Set(['Existing customer recommendations', 'Referrals', 'Trade shows and events']);

const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|ecosia|baidu|yandex|startpage|qwant|brave)\./i;
const SOCIAL = /(^|\.)(facebook|fb|instagram|linkedin|lnkd|t|x|twitter|tiktok|youtube|pinterest|reddit|threads)\.(com|co|in|net|me)/i;

function host(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
}

function classifyTouch(t) {
  if (!t) return null;
  const p = t.params || {};
  const src = String(p.utm_source || '').toLowerCase();
  const med = String(p.utm_medium || '').toLowerCase();
  const camp = p.utm_campaign ? ` (${p.utm_campaign})` : '';
  const ref = host(t.referrer);

  if (p.gclid || p.gbraid || p.wbraid || p.msclkid || /^(cpc|ppc|paid|paidsearch|paid_search|display|cpm|banner)$/.test(med)) {
    return { channel: 'Paid advertising', detail: `${p.msclkid ? 'Microsoft Ads' : src || 'Google Ads'}${camp}` };
  }
  if (p.fbclid && /paid|cpc|ads?/.test(med)) return { channel: 'Paid advertising', detail: `Meta ads${camp}` };
  if (p.li_fat_id || /paid_?social|social_?paid/.test(med)) return { channel: 'Paid advertising', detail: `${src || 'Social'} ads${camp}` };
  if (/e-?mail|newsletter/.test(med) || /mail|newsletter|campaigns/.test(src)) return { channel: 'Email campaigns', detail: `${src || 'email'}${camp}` };
  if (/event|trade|expo|show|qr|print|offline/.test(med) || /event|trade|expo|show/.test(src)) return { channel: 'Trade shows and events', detail: `${src || med}${camp}` };
  if (/social|organic_social/.test(med) || /facebook|instagram|linkedin|twitter|x\.com|tiktok|youtube/.test(src)) return { channel: 'Social media', detail: `${src || ref}${camp}` };
  if (/referral|partner|affiliate/.test(med)) return { channel: 'Referrals', detail: `${src || ref}${camp}` };
  if (src && !med) return { channel: 'Referrals', detail: src + camp };
  if (ref) {
    if (SEARCH.test(ref)) return { channel: 'Google search', detail: `Organic search: ${ref}` };
    if (SOCIAL.test(ref) || p.fbclid) return { channel: 'Social media', detail: ref };
    return { channel: 'Referrals', detail: `Website: ${ref}` };
  }
  if (p.fbclid) return { channel: 'Social media', detail: 'facebook' };
  return { channel: 'Direct website visits', detail: 'Typed the address or used a bookmark' };
}

// attribution: { first, last, pages } from the browser; heard: the visitor's answer.
function resolve(attribution, heard) {
  const first = classifyTouch(attribution && attribution.first);
  const last = classifyTouch(attribution && attribution.last);
  const selfReported = heard && Object.prototype.hasOwnProperty.call(HEARD, heard) ? HEARD[heard] : null;
  let pick = first || last || { channel: 'Direct website visits', detail: 'No tracking data' };
  if (selfReported && (SELF_REPORTED_WINS.has(selfReported) || pick.channel === 'Direct website visits')) {
    pick = { channel: selfReported, detail: `Told us: ${heard}` };
  }
  return { leadSource: pick.channel, leadSourceDetail: pick.detail, firstTouch: first, lastTouch: last, heard: heard || null };
}

// Parse and size-limit what the browser sends.
function parse(raw) {
  try {
    const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!j || typeof j !== 'object') return null;
    const touch = (t) => (t && typeof t === 'object' ? {
      at: String(t.at || '').slice(0, 40),
      landing: String(t.landing || '').slice(0, 300),
      referrer: String(t.referrer || '').slice(0, 300),
      params: Object.fromEntries(Object.entries(t.params || {}).slice(0, 12).map(([k, v]) => [String(k).slice(0, 30), String(v).slice(0, 150)])),
    } : null);
    return { first: touch(j.first), last: touch(j.last), pages: Math.min(Number(j.pages) || 0, 9999) };
  } catch (e) {
    return null;
  }
}

module.exports = { resolve, parse, classifyTouch, CHANNELS, HEARD };
