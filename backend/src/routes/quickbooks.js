const express = require('express');
const { buildAuthUrl, exchangeCodeForTokens, storeTokens } = require('../services/quickbooks');
const { verifyFirebaseToken } = require('../middleware/auth');

const router = express.Router();

function getRedirectUri(req) {
  const base = process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
  return `${base}/api/quickbooks/callback`;
}

// GET /api/quickbooks/connect?businessId=xxx
router.get('/connect', verifyFirebaseToken, (req, res) => {
  const businessId = req.query.businessId || req.user.uid;
  const redirectUri = getRedirectUri(req);
  const authUrl = buildAuthUrl(redirectUri, businessId);
  console.log(`[QB] Redirecting businessId=${businessId} to QuickBooks OAuth`);
  return res.redirect(authUrl);
});

// GET /api/quickbooks/callback
router.get('/callback', async (req, res) => {
  const { code, state: businessId, realmId, error } = req.query;

  console.log('[QB] Callback received — businessId:', businessId, 'realmId:', realmId);

  if (error) {
    console.error(`[QB] OAuth error: ${error}`);
    return res.status(400).send(`QuickBooks OAuth error: ${error}`);
  }

  if (!code || !businessId || !realmId) {
    return res.status(400).json({ error: 'Missing code, state (businessId), or realmId' });
  }

  try {
    const redirectUri = getRedirectUri(req);
    const tokens = await exchangeCodeForTokens(code, redirectUri);
    await storeTokens(businessId, tokens, realmId);

    console.log(`[QB] Connected for businessId=${businessId} realmId=${realmId}`);
    const dashboardUrl = process.env.DASHBOARD_URL || 'http://localhost:3000';
    return res.send(`
      <html>
        <head><meta http-equiv="refresh" content="2;url=${dashboardUrl}/dashboard?tab=settings"></head>
        <body style="font-family:sans-serif;text-align:center;padding:60px">
          <h2 style="color:#2CA01C">&#10003; QuickBooks connected</h2>
          <p style="color:#6b7280">Payments will now be recorded in QuickBooks automatically.</p>
          <p style="color:#9ca3af;font-size:13px;margin-top:16px">Redirecting you back to the dashboard…</p>
          <a href="${dashboardUrl}/dashboard?tab=settings" style="color:#2CA01C;font-size:13px">Click here if not redirected</a>
        </body>
      </html>
    `);
  } catch (err) {
    console.error(`[QB] Token exchange failed: ${err.message} (${err.code})`);
    return res.status(500).send('Failed to connect QuickBooks. Please try again.');
  }
});

// GET /api/quickbooks/auth-url — return the Intuit OAuth URL as JSON so the browser can redirect
router.get('/auth-url', verifyFirebaseToken, (req, res) => {
  const businessId = req.user.uid;
  const redirectUri = getRedirectUri(req);
  const authUrl = buildAuthUrl(redirectUri, businessId);
  return res.json({ url: authUrl });
});

// GET /api/quickbooks/status — check if QB is connected for a business
router.get('/status', verifyFirebaseToken, async (req, res) => {
  const { db } = require('../config/firebase');
  const businessId = req.user.uid;
  const snap = await db.collection('quickbooks_tokens').doc(businessId).get();
  return res.json({ connected: snap.exists, environment: snap.exists ? snap.data().environment : null });
});

module.exports = router;
