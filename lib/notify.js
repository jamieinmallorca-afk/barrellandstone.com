// Instant alerts to the sales team when a new lead arrives.
//   Teams:  TEAMS_WEBHOOK_URL  (Teams channel → Workflows → "Post to a channel when a webhook request is received")
//   Email:  RESEND_API_KEY + ENQUIRY_TO (comma-separated) [+ ENQUIRY_FROM]
// Both are optional; failures are logged and never block the visitor.

const SITE_URL = () => (process.env.SITE_URL || '').replace(/\/$/, '');

const SOURCE_LABEL = { enquiry_form: 'Website enquiry form', book_a_call: 'Tasting call booked', brochure: 'Brochure request', chat: 'B&S chat' };

function facts(lead, extra = {}) {
  const q = lead.qualification || {};
  const rows = [
    ['Name', lead.name],
    ['Company', lead.pub_name],
    ['Email', lead.email],
    ['Phone', lead.phone],
    ['Location', lead.town],
    ['Venue type', q.venue_type],
    ['Sites', q.sites],
    ['Current supplier', q.current_supplier],
    ['Volume', q.volume],
    ['Timeframe', q.timeframe],
    ['Interested in', q.interests],
    ['Lead source', lead.lead_source ? `${lead.lead_source}${lead.lead_source_detail ? ' – ' + lead.lead_source_detail : ''}` : null],
    ['Call booked', extra.callLabel],
    ['Message', lead.notes],
  ];
  return rows.filter(([, v]) => v);
}

async function teams(lead, extra) {
  const url = process.env.TEAMS_WEBHOOK_URL;
  if (!url) return;
  const title = `New lead: ${lead.pub_name || lead.name} (${SOURCE_LABEL[lead.source] || lead.source})`;
  const card = {
    type: 'AdaptiveCard', $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', version: '1.4',
    body: [
      { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true },
      { type: 'FactSet', facts: facts(lead, extra).map(([t, v]) => ({ title: t, value: String(v).slice(0, 400) })) },
    ],
    actions: SITE_URL() ? [{ type: 'Action.OpenUrl', title: 'Open in CRM', url: `${SITE_URL()}/admin/leads/${lead.id}` }] : [],
  };
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: card }] }),
  });
  if (!r.ok) throw new Error(`Teams ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

async function email(lead, extra) {
  if (!process.env.RESEND_API_KEY || !process.env.ENQUIRY_TO) return;
  const lines = facts(lead, extra).map(([t, v]) => `${t}: ${v}`);
  if (SITE_URL()) lines.push('', `Open in CRM: ${SITE_URL()}/admin/leads/${lead.id}`);
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.ENQUIRY_FROM || 'Barrel & Stone <onboarding@resend.dev>',
      to: process.env.ENQUIRY_TO.split(',').map((s) => s.trim()),
      reply_to: lead.email || undefined,
      subject: `New lead: ${lead.pub_name || lead.name} (${SOURCE_LABEL[lead.source] || lead.source})`,
      text: lines.join('\n'),
    }),
  });
  if (!r.ok) throw new Error(`Email ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

// Fire-and-forget: never delays or breaks the visitor's request.
function newLead(lead, extra = {}) {
  if (!lead) return;
  for (const [name, fn] of [['teams', teams], ['email', email]]) {
    fn(lead, extra).catch((e) => console.error(`[notify:${name}]`, e.message));
  }
}

module.exports = { newLead, facts };
