const express = require('express');
const { buildAuthUrl, exchangeCodeForTokens, storeTokens } = require('../services/ghlOAuth');

const router = express.Router();

function getRedirectUri(req) {
  const base = process.env.APP_BASE_URL ||
    `${req.protocol}://${req.get('host')}`;
  return `${base}/api/connect/callback`;
}

// GET /api/connect/start?locationId=xxx
// Redirects the browser to GHL OAuth consent screen
router.get('/start', (req, res) => {
  const { locationId } = req.query;
  if (!locationId) {
    return res.status(400).json({ error: 'locationId query param is required' });
  }

  const redirectUri = getRedirectUri(req);
  const authUrl = buildAuthUrl(redirectUri, locationId);
  console.log(`[Connect] Redirecting locationId=${locationId} to GHL OAuth`);
  return res.redirect(authUrl);
});

// GET /api/connect/callback?code=xxx&state=locationId
// GHL redirects here after the user authorises the app
router.get('/callback', async (req, res) => {
  const { code, error } = req.query;

  console.log('[Connect] Callback received — query params:', JSON.stringify(req.query));

  if (error) {
    console.error(`[Connect] OAuth error from GHL: ${error}`);
    return res.status(400).send(`GHL OAuth error: ${error}`);
  }

  if (!code) {
    console.error('[Connect] Missing code in callback');
    return res.status(400).json({ error: 'Missing code from GHL callback' });
  }

  try {
    const redirectUri = getRedirectUri(req);
    const tokens = await exchangeCodeForTokens(code, redirectUri);

    console.log('[Connect] Token response from GHL:', JSON.stringify({ ...tokens, access_token: '***', refresh_token: '***' }));

    // Location-level install: GHL returns locationId in token response
    // Company-level install: GHL returns companyId — fall back to env var
    const locationId = tokens.locationId || tokens.location_id || req.query.state || process.env.GHL_LOCATION_ID;

    await storeTokens(locationId, tokens);

    console.log(`[Connect] OAuth complete for locationId=${locationId} — tokens stored`);
    return res.send(`
      <html><body style="font-family:sans-serif;text-align:center;padding:60px">
        <h2 style="color:#16a34a">&#10003; Connected successfully</h2>
        <p>Your GHL account is now linked. Invoices will be marked as paid automatically after M-Pesa payments.</p>
      </body></html>
    `);
  } catch (err) {
    console.error(`[Connect] Token exchange failed: ${err.message}`, err.response?.data);
    return res.status(500).send('Failed to complete OAuth connection. Please try again.');
  }
});

module.exports = router;
