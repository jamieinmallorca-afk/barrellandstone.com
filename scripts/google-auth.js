// One-off helper: get a Google refresh token so Bas can read free/busy and
// create events on the sales calendar.
//
//   GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... node scripts/google-auth.js
//
// Then open the printed link, sign in with the Google account that owns the
// sales calendar, and copy the refresh token it prints into Railway.
const http = require('http');

const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret } = process.env;
if (!id || !secret) {
  console.error('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET first.');
  process.exit(1);
}
const PORT = 5555;
const redirect = `http://localhost:${PORT}/callback`;
const scopes = ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy'];
const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: id, redirect_uri: redirect, response_type: 'code', access_type: 'offline', prompt: 'consent', scope: scopes.join(' '),
});

http.createServer(async (req, res) => {
  const u = new URL(req.url, redirect);
  if (u.pathname !== '/callback') return res.end();
  const code = u.searchParams.get('code');
  if (!code) { res.end('No code returned: ' + (u.searchParams.get('error') || 'unknown error')); return; }
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: id, client_secret: secret, redirect_uri: redirect, grant_type: 'authorization_code' }),
  });
  const j = await r.json();
  if (!j.refresh_token) { res.end('No refresh token returned. Remove the app at myaccount.google.com/permissions and try again.'); console.error(j); return; }
  res.end('Done. Go back to your terminal.');
  console.log('\nGOOGLE_REFRESH_TOKEN=' + j.refresh_token + '\n\nAdd that to Railway, then stop this script (Ctrl+C).');
}).listen(PORT, () => console.log('Open this link in your browser:\n\n' + url + '\n'));
