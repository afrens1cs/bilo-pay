const axios = require('axios');
const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');

const GHL_BASE_URL = 'https://services.leadconnectorhq.com';
const GHL_AUTH_URL = 'https://marketplace.gohighlevel.com/oauth/chooselocation';
const GHL_TOKEN_URL = 'https://services.leadconnectorhq.com/oauth/token';

function getClientCredentials() {
  const clientId = process.env.GHL_CLIENT_ID;
  const clientSecret = process.env.GHL_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('GHL_CLIENT_ID and GHL_CLIENT_SECRET must be set in environment');
  }
  return { clientId, clientSecret };
}

function buildAuthUrl(redirectUri, state) {
  const { clientId } = getClientCredentials();
  const params = new URLSearchParams({
    response_type: 'code',
    redirect_uri: redirectUri,
    client_id: clientId,
    scope: 'invoices.readonly invoices.write contacts.readonly contacts.write conversations/messages.write',
    ...(state && { state }),
  });
  return `${GHL_AUTH_URL}?${params.toString()}`;
}

async function exchangeCodeForTokens(code, redirectUri) {
  const { clientId, clientSecret } = getClientCredentials();
  const res = await axios.post(
    GHL_TOKEN_URL,
    new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
    }),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
  );
  return res.data;
}

async function refreshAccessToken(locationId) {
  const snap = await db.collection('ghl_oauth_tokens').doc(locationId).get();
  if (!snap.exists) throw new Error(`No OAuth token found for locationId=${locationId}`);

  const { refreshToken } = snap.data();
  const { clientId, clientSecret } = getClientCredentials();

  const res = await axios.post(
    GHL_TOKEN_URL,
    new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
  );

  const tokens = res.data;
  await storeTokens(locationId, tokens);
  console.log(`[GHL OAuth] Token refreshed for locationId=${locationId}`);
  return tokens.access_token;
}

async function storeTokens(locationId, tokens) {
  await db.collection('ghl_oauth_tokens').doc(locationId).set({
    locationId,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
    scope: tokens.scope || '',
    userType: tokens.userType || 'Location',
    companyId: tokens.companyId || null,
    updatedAt: FieldValue.serverTimestamp(),
  });
}

// For company-level tokens, exchange for a location-level token
async function getLocationToken(companyAccessToken, companyId, locationId) {
  const res = await axios.post(
    `${GHL_BASE_URL}/oauth/locationToken`,
    { companyId, locationId },
    {
      headers: {
        Authorization: `Bearer ${companyAccessToken}`,
        Version: '2021-07-28',
        'Content-Type': 'application/json',
      },
    }
  );
  console.log(`[GHL OAuth] Location token obtained for locationId=${locationId}`);
  return res.data.access_token;
}

// Returns a valid access token for the given locationId, refreshing if needed
async function getAccessToken(locationId) {
  const snap = await db.collection('ghl_oauth_tokens').doc(locationId).get();
  if (!snap.exists) {
    throw new Error(`Location ${locationId} has not connected via OAuth — visit /api/connect/start?locationId=${locationId}`);
  }

  const data = snap.data();

  // Refresh company token if expired
  if (Date.now() > data.expiresAt - 60_000) {
    await refreshAccessToken(locationId);
    const refreshed = await db.collection('ghl_oauth_tokens').doc(locationId).get();
    Object.assign(data, refreshed.data());
  }

  // Company-level token — exchange for location-level token before returning
  if (data.userType === 'Company' && data.companyId) {
    return getLocationToken(data.accessToken, data.companyId, locationId);
  }

  return data.accessToken;
}

async function markInvoicePaid({ invoiceId, locationId, amount, receiptNumber }) {
  if (!invoiceId) {
    console.warn('[GHL OAuth] markInvoicePaid skipped — no invoiceId');
    return;
  }

  console.log(`[GHL OAuth] Marking invoice paid: invoiceId=${invoiceId} amount=${amount} receipt=${receiptNumber}`);

  const accessToken = await getAccessToken(locationId);

  try {
    await axios.post(
      `${GHL_BASE_URL}/invoices/${invoiceId}/record-payment`,
      {
        altId: locationId,
        altType: 'location',
        mode: 'cash',
        amount: Number(amount),
        notes: `M-Pesa payment confirmed. Receipt: ${receiptNumber}`,
        date: new Date().toISOString().split('T')[0],
      },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Version: '2021-07-28',
          'Content-Type': 'application/json',
        },
      }
    );
    console.log(`[GHL OAuth] Invoice ${invoiceId} marked paid — receipt=${receiptNumber}`);
  } catch (err) {
    console.error(`[GHL OAuth] record-payment failed (${err.response?.status}): ${JSON.stringify(err.response?.data)}`);
    throw err;
  }
}

module.exports = { buildAuthUrl, exchangeCodeForTokens, storeTokens, getAccessToken, markInvoicePaid };
