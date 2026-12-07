# Barrel & Stone: concept website

A pitch rebuild of barrelandstone.co.uk by JB Digital. Server-rendered Express + EJS, so every page is fully readable by Google.

## Run locally

```bash
npm install
npm run dev      # http://localhost:3000
```

## Deploy on Railway

1. Railway → New Project → Deploy from GitHub repo → pick this repo.
2. Railway detects Node and runs `npm start`. No build step is needed.
3. Add a **Postgres** service to the same Railway project (New → Database → PostgreSQL).
4. On the website service → Variables, add the variables in `.env.example`. The essentials:
   - `DATABASE_URL`: set it to `${{Postgres.DATABASE_URL}}` (Railway's reference to the Postgres service)
   - `ANTHROPIC_API_KEY`: from console.anthropic.com. Without it, the Bas widget stays hidden.
   - `ADMIN_PASSWORD` and `SESSION_SECRET`: for the CRM at `/admin`
   - `SITE_URL`: the public URL, used for canonical tags, the sitemap and CRM links in calendar invites
5. Optional: `RESEND_API_KEY`, `ENQUIRY_TO`, `ENQUIRY_FROM` email form enquiries through Resend.

The CRM tables are created automatically on boot.

## Bas, the AI chat assistant

A chat widget on every page. Visitors give their name and tick a consent box before chatting; a cookie remembers them for a year, so returning visitors carry on where they left off.

Bas isn't trained: it's **briefed**. `lib/chat.js` holds the system prompt (business facts, the two kinds of visitor, how to qualify a pub, rules such as never quoting costs or clearing allergens) and the tools it can use:

| Tool | What it does |
|---|---|
| `save_contact_details` | Saves email, phone, pub, town and visitor type to the CRM |
| `record_qualification` | Saves food offer, kitchen, delivery, trade, timeline, decision maker, a hot/warm/cold score and a one-line summary |
| `find_pubs` | Searches `data/venues.json` |
| `get_menu` | Reads `data/menu.json` |
| `get_call_slots` | Free 30-minute slots within call hours, checked against Google Calendar and the CRM |
| `book_sales_call` | Books the slot: Google Calendar event with Meet link and invite to the visitor, and a CRM call record |

To change how Bas behaves, edit the system prompt in `lib/chat.js`. Test with 20–30 conversations (including awkward ones) before launch.

Visitors can delete their own data with **Forget me** in the chat.

## CRM (`/admin`)

Log in with `ADMIN_PASSWORD`. You get:
- a pipeline: New → Qualified → Call booked → Won / Lost. Bas moves leads forward automatically; staff set Won and Lost.
- a leads list with search and filters, Bas's summary and score, and the next call
- a lead page with the full chat transcript, editable details and notes, consent record, and permanent delete (for erasure requests)
- upcoming calls, and CSV export

Enquiry-form submissions are added to the CRM too.

## Connecting Google Calendar

Without this, Bas still books calls, but they're stored in the CRM only.

1. In Google Cloud Console, create a project and enable the **Google Calendar API**.
2. Set up the OAuth consent screen (External or Internal), then add the Google account that owns the sales calendar as a test user.
3. Create an **OAuth client ID** of type *Web application*, with the redirect URI `http://localhost:5555/callback`.
4. On your Mac, in this repo, run:
   ```bash
   GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... node scripts/google-auth.js
   ```
   Open the link, sign in with the sales calendar account, and copy the `GOOGLE_REFRESH_TOKEN` it prints.
5. Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` and `GOOGLE_CALENDAR_ID` (`primary`, or a specific calendar's ID) to Railway.

Bas will then only offer times that are free in that calendar, and each booking creates an event with a Google Meet link and emails the visitor an invite. Set call hours with `CALL_HOURS`, `CALL_DAYS`, `CALL_LENGTH_MINUTES` and `CALL_MIN_NOTICE_HOURS`.

## Privacy

- `/privacy` is a draft UK GDPR privacy notice covering the chat, AI processing, the CRM, calendar and processors. **Barrel & Stone must review it before launch**, including the 24-month retention period.
- The chat and the enquiry form both require consent, and the exact wording is stored with each lead.
- The chat cookie is set only after consent.

## Pages

| Path | What it does |
|---|---|
| `/` | Signboard hero with pub finder, signature pizzas, nearby pubs, pitch to pub owners |
| `/menu` | Full menu, dietary key, allergen table, menu schema |
| `/find` | Map and searchable list of pubs, "use my location", directions and delivery links |
| `/for-pubs` | B2B pitch: what you get, how it works, profit calculator, FAQ, enquiry form |
| `/why-barrel-and-stone` | Why Barrel & Stone: story, what makes it special, our promise (old `/our-story` redirects here) |
| `/privacy` | Privacy notice (draft) |
| `/partners` | Partner login **placeholder** (no accounts yet) |
| `/admin` | CRM (password protected) |
| `/admin/v3` | Design V3 preview: oxblood/mustard/bone pub palette, Young Serif, beer-mat pizzas (CRM login required) |
| `/admin/v2`, `/admin/v2/menu` | Design V2 preview: olive/cream/charcoal/terracotta, photography-led (CRM login required, not indexed) |

Old WordPress URLs (`/contact/`, `/my-account/`, `/our-story/`, `/menu/`) 301-redirect to the new pages.

## Editing content

- **Menu:** `data/menu.json`
- **Pubs:** `data/venues.json` (name, town, address, postcode, lat/lng, hours, delivery platforms)
- **Contact details and social links:** `data/site.json`

## Homepage (revised Dec 2026)

The homepage is the client's revised B2B concept: artisan pizza and the complete Pizza Solution for UK hospitality. Sections link from the nav as `/#pizzas`, `/#solution`, `/#why-partner`, `/#partners`, `/#story` and `/#contact`. The previous consumer homepage is kept at `/admin/v1` (CRM login).

Still to be supplied (see `data/site.json` → `_todo`):
- Photos: `public/img/b2b-hero`, `b2b-range`, `b2b-testimonial`, `b2b-menu`, `b2b-story` (jpg/png/webp)
- Customer logos: any files in `public/img/logos/` appear automatically in "Good company to keep"
- Brochure: `public/brochure.pdf` (once present, the brochure form offers it as a download)
- Stephen and Shakira's phone, WhatsApp and email (`data/site.json` → `team`); until then their cards use the main office number and email
- Video links (`data/site.json` → `videos`)

## Enquiries, lead source and alerts

- **Enquiry form** (`/#contact`): name, company, email, phone, venue type, number of sites, location, current supplier, volume, launch timeframe, interests and "How did you hear about us?". Options live in `server.js` → `ENQUIRY_OPTIONS`.
- **Lead source**: `public/js/attribution.js` records the first visit (90 days) and latest visit (session): UTM tags, Google/Microsoft/Meta/LinkedIn click IDs and the referring site. `lib/attribution.js` turns that, plus the visitor's own answer, into one of: Google search, Paid advertising, Social media, Referrals, Email campaigns, Trade shows and events, Existing customer recommendations, Direct website visits. Saved on every lead (form, brochure, chat, booking) and shown in the CRM and CSV.
  Tag links you share, e.g. `?utm_source=linkedin&utm_medium=social&utm_campaign=jan-launch`, `utm_medium=email` for campaigns, `utm_medium=qr&utm_source=pub-show-2026` for printed QR codes.
- **Instant alerts** (`lib/notify.js`): every new lead posts to Teams (`TEAMS_WEBHOOK_URL`, from a channel's Workflows → "Post to a channel when a webhook request is received") and emails the sales team (`RESEND_API_KEY`, `ENQUIRY_TO`).

## Zoho One (CRM + Bookings)

`lib/zoho.js`, managed at **/admin/zoho**.

1. In api-console.zoho.eu create a **Self Client**. Put its client ID and secret in Railway as `ZOHO_CLIENT_ID` and `ZOHO_CLIENT_SECRET`.
2. Open `/admin/zoho`, generate a grant code (10-minute expiry) with the scope shown there, and paste it in. The refresh token is stored encrypted in the database.
3. Leads: every business lead (form, brochure, tasting booking, qualified chat) is upserted into Zoho **Leads**, matched on email, owned by `ZOHO_LEAD_OWNER_EMAIL` (default `toms@barrelandstone.co.uk`, the Zoho admin), with workflows, approvals and blueprints triggered. So Zoho workflow rules (autoresponder, follow-ups, assignment) run on website leads. Answers, lead source, first visit and the chat transcript go in the Description. Any of the custom fields listed on `/admin/zoho` that exist in Leads are filled too.
4. Bookings: on `/admin/zoho`, load your Zoho Bookings services and pick the discovery call service and person. B&S then shows that diary's real free times, books into Zoho Bookings (invite, reminders, Teams link) and asks for an email at the last step.

## Photos

Drop images into `public/img/` with these names (jpg, png or webp). Each one replaces its placeholder automatically.

| File | Shot |
|---|---|
| `hero` | Whole pizza fresh from the oven, landscape (also used as the social share image) |
| `logo` | Logo for the header (svg/png, light version for a dark background) |
| `pub-table` | Pizza and a pint on a pub table |
| `pizza-rustic-classic` | Square |
| `pizza-nice-and-spicy` | Square |
| `pizza-gone-trufflin` | Square |
| `pizza-rock-the-parma` | Square |
| `pizza-garden-club` | Square |
| `process` | Hands stretching dough or loading the oven |
| `ingredients` | Ingredients flat lay |
| `pub` | Pub interior or exterior |

## Concept placeholders to replace before launch

- Venues in `data/venues.json` are **sample data**.
- Prices are a guide, and allergen data is **indicative**. Both need confirming by Barrel & Stone.
- The partner testimonials are example quotes, labelled on the page.
- FAQ answers describe the service in general terms. Check them against the real offer.
