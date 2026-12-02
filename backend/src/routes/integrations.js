// Dashboard → Integrations page. Every route acts on the signed-in school's
// own settings (businessId = the signed-in user's business); there is no way to address another.

const express = require('express');
const { verifyUserToken } = require('../middleware/auth');
const { isProduction } = require('../config/env');
const { validateCallbackUrl, last4 } = require('../lib/integrationKeys');
const {
  getAcuemevoConfig, rotateAcuemevoKey, revokeAcuemevoKey,
  setAcuemevoCallbackUrl, ensureSigningSecret, rotateSigningSecret,
} = require('../services/integrations');
const { sendTestEvent } = require('../services/acuemevo');
const { listUndelivered, resendNow } = require('../services/webhookOutbox');

const router = express.Router();
router.use(verifyUserToken);
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const toIso = (ts) => { const d = ts ? new Date(ts) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };

// Payment notification that hasn't reached Acuemevo yet, as the dashboard shows it.
// Only fields the school already sees on its own invoices.
function toNotice(w) {
  return {
    id: w.id,
    event: w.event,
    invoiceNumber: w.payload?.invoiceNumber || null,
    receiptNumber: w.payload?.receiptNumber || null,
    amountPaid: w.payload?.amountPaid ?? null,
    currency: w.payload?.currency || 'KES',
    status: w.status,                                   // 'pending' (retrying) | 'failed' (gave up)
    attempts: w.attempts || 0,
    lastError: w.lastError || null,
    nextAttemptAt: w.status === 'pending' && w.nextAttemptAt ? new Date(w.nextAttemptAt).toISOString() : null,
    createdAt: toIso(w.createdAt),
  };
}

// GET /api/integrations/acuemevo — current settings (never the key itself)
router.get('/acuemevo', async (req, res) => {
  try {
    const businessId = req.user.uid;
    const cfg = await getAcuemevoConfig(businessId);
    const d = cfg.lastDelivery;
    return res.json({
      success: true,
      businessId,
      apiBaseUrl: process.env.APP_BASE_URL || null,
      callbackUrl: cfg.callbackUrl || null,
      hasKey: !!cfg.keyHash,
      keyLast4: cfg.keyLast4 || null,
      keyCreatedAt: toIso(cfg.keyCreatedAt),
      hasSigningSecret: !!cfg.signingSecret,
      signingSecretLast4: cfg.signingSecret ? last4(cfg.signingSecret) : null,
      lastDelivery: d ? { event: d.event, ok: !!d.ok, status: d.status || null, error: d.error || null, at: toIso(d.at) } : null,
      undelivered: (await listUndelivered(businessId)).map(toNotice),
    });
  } catch (e) {
    console.error(`[Integrations] GET failed: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Could not load integration settings' });
  }
});

// POST /api/integrations/acuemevo/key — issue a new API key (revokes the old one)
router.post('/acuemevo/key', async (req, res) => {
  try {
    const apiKey = await rotateAcuemevoKey(req.user.uid);
    console.log(`[Integrations] Acuemevo API key issued for ${req.user.uid} (…${last4(apiKey)})`);
    return res.json({ success: true, apiKey, keyLast4: last4(apiKey) });
  } catch (e) {
    console.error(`[Integrations] Key rotation failed: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Could not create a new API key' });
  }
});

// DELETE /api/integrations/acuemevo/key — revoke without replacing
router.delete('/acuemevo/key', async (req, res) => {
  try {
    await revokeAcuemevoKey(req.user.uid);
    console.log(`[Integrations] Acuemevo API key revoked for ${req.user.uid}`);
    return res.json({ success: true });
  } catch (e) {
    console.error(`[Integrations] Key revoke failed: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Could not revoke the API key' });
  }
});

// PUT /api/integrations/acuemevo/callback-url  { callbackUrl } ("" clears it)
router.put('/acuemevo/callback-url', async (req, res) => {
  const raw = String(req.body?.callbackUrl ?? '').trim();
  if (raw) {
    const problem = validateCallbackUrl(raw, { production: isProduction() });
    if (problem) return res.status(400).json({ success: false, error: problem });
  }
  try {
    await setAcuemevoCallbackUrl(req.user.uid, raw || null);
    if (raw) await ensureSigningSecret(req.user.uid);
    return res.json({ success: true, callbackUrl: raw || null });
  } catch (e) {
    console.error(`[Integrations] Callback URL save failed: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Could not save the callback URL' });
  }
});

// POST /api/integrations/acuemevo/signing-secret  { rotate?: boolean }
// Reveals the secret used to sign notifications (rotating it first if asked).
router.post('/acuemevo/signing-secret', async (req, res) => {
  try {
    const secret = req.body?.rotate
      ? await rotateSigningSecret(req.user.uid)
      : await ensureSigningSecret(req.user.uid);
    return res.json({ success: true, signingSecret: secret });
  } catch (e) {
    console.error(`[Integrations] Signing secret failed: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Could not load the signing secret' });
  }
});

// POST /api/integrations/acuemevo/test — send a signed test event now
router.post('/acuemevo/test', async (req, res) => {
  try {
    const r = await sendTestEvent(req.user.uid);
    return res.json({ success: true, delivered: !!r.ok, status: r.status || null, error: r.error || null });
  } catch (e) {
    console.error(`[Integrations] Test event failed: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Could not send the test event' });
  }
});

// POST /api/integrations/acuemevo/notifications/:id/resend — try one now
router.post('/acuemevo/notifications/:id/resend', async (req, res) => {
  try {
    const r = await resendNow(String(req.params.id), req.user.uid);
    if (r === null) return res.status(404).json({ success: false, error: 'Notification not found or already delivered' });
    if (r === 'busy') return res.json({ success: true, result: 'busy' });
    return res.json({ success: true, result: r });          // delivered | pending | failed | skipped
  } catch (e) {
    console.error(`[Integrations] Resend failed: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Could not resend the notification' });
  }
});

// POST /api/integrations/acuemevo/notifications/resend-all — try every undelivered one now
router.post('/acuemevo/notifications/resend-all', async (req, res) => {
  try {
    const items = await listUndelivered(req.user.uid, { limit: 50 });
    const counts = { delivered: 0, pending: 0, failed: 0, skipped: 0, busy: 0 };
    for (const w of items) {
      const r = await resendNow(w.id, req.user.uid);
      if (r && counts[r] !== undefined) counts[r] += 1;
      // Endpoint still down: stop hammering it; the rest keep their schedule.
      if (r === 'pending' || r === 'failed') break;
    }
    return res.json({ success: true, total: items.length, ...counts });
  } catch (e) {
    console.error(`[Integrations] Resend all failed: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Could not resend notifications' });
  }
});

module.exports = router;
