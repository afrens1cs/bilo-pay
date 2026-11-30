const axios = require('axios');
const crypto = require('crypto');
const { isProduction } = require('../config/env');
const { signPayload, isPublicHost, validateCallbackUrl } = require('../lib/integrationKeys');
const { getAcuemevoConfig, ensureSigningSecret, recordDelivery } = require('./integrations');

// Notifies a school's system (Acuemevo) about invoice events.
//
// Where it goes: the callback URL the school saved on the dashboard's
// Integrations page. Each request is signed:
//   X-BiloHub-Event:      invoice.paid | invoice.partial | test
//   X-BiloHub-Delivery:   unique id (dedupe on your side)
//   X-BiloHub-Timestamp:  unix seconds
//   X-BiloHub-Signature:  v1=hex(HMAC-SHA256(signingSecret, `${timestamp}.${rawBody}`))
//
// Legacy (dev/demo only): if a school has no saved URL, fall back to the
// ACUEMEVO_CALLBACK_URL env var with the shared secret as a Bearer header.
//
// Payment notifications go through the webhook outbox (services/webhookOutbox.js),
// which retries with backoff and reuses the same X-BiloHub-Delivery id on every
// attempt, so the receiver can dedupe.
//
// Never throws on HTTP failure; returns { ok, status?, error?, skipped? }.

async function deliver(businessId, event, payload, { deliveryId = crypto.randomUUID() } = {}) {
  const cfg = await getAcuemevoConfig(businessId);
  const url = cfg.callbackUrl;
  if (!url) return { ok: false, skipped: true, error: 'No callback URL saved' };

  const invalid = validateCallbackUrl(url, { production: isProduction() });
  if (invalid) return { ok: false, error: invalid };
  if (!(await isPublicHost(new URL(url).hostname))) {
    return { ok: false, error: 'Callback URL does not resolve to a public address' };
  }

  const secret = cfg.signingSecret || await ensureSigningSecret(businessId);
  const timestamp = Math.floor(Date.now() / 1000);
  const rawBody = JSON.stringify({ event, deliveryId, ...payload });

  let result;
  try {
    const res = await axios.post(url, rawBody, {
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'BiloHub-Webhooks/1.0',
        'X-BiloHub-Event': event,
        'X-BiloHub-Delivery': deliveryId,
        'X-BiloHub-Timestamp': String(timestamp),
        'X-BiloHub-Signature': signPayload(secret, timestamp, rawBody),
      },
      timeout: 15000,
      maxRedirects: 0,                      // a redirect could point somewhere internal
      validateStatus: () => true,
      transformRequest: [(d) => d],         // send exactly the bytes we signed
    });
    result = { ok: res.status >= 200 && res.status < 300, status: res.status };
  } catch (e) {
    result = { ok: false, error: e.code || e.message };
  }

  await recordDelivery(businessId, { event, deliveryId, ...result }).catch(() => {});
  return result;
}

async function deliverLegacy(payload) {
  const url = process.env.ACUEMEVO_CALLBACK_URL;
  if (!url || isProduction()) return;
  const secret = process.env.ACUEMEVO_WEBHOOK_SECRET;
  try {
    await axios.post(url, payload, {
      headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) },
      timeout: 15000,
    });
    console.log(`[Acuemevo] Legacy payment callback sent for ${payload.invoiceNumber} — ${payload.status}`);
  } catch (e) {
    console.error(`[Acuemevo] Legacy payment callback failed for ${payload.invoiceNumber}: ${e.response?.status || ''} ${e.message}`);
  }
}

// Dashboard "Send test event" button.
async function sendTestEvent(businessId) {
  return deliver(businessId, 'test', {
    businessId,
    message: 'Test event from BiloPay. If you can verify the signature, your integration is set up.',
    sentAt: new Date().toISOString(),
  });
}

module.exports = { deliver, deliverLegacy, sendTestEvent };
