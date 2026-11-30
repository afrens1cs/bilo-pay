// Business settings that must go through the backend (encrypted or audited).
const express = require('express');
const { verifyFirebaseToken } = require('../middleware/auth');
const { queryRateLimit } = require('../middleware/rateLimiter');
const { saveMpesaCredentials, CredentialsError } = require('../services/businessCredentials');
const { audit, actorFrom } = require('../services/audit');
const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { normalizeRule, RECOMMENDED_RULES } = require('../services/reminders');
const { MONTHLY_CAP, provider } = require('../services/sms');
const { nairobiYmd } = require('../lib/dates');

const router = express.Router();

// PUT /api/business/mpesa  { shortcode, passkey?, accountType, accountNumber? }
// Saves the signed-in business's own Daraja credentials. Leave passkey out
// (or blank) to keep the stored one. The passkey is never returned.
router.put('/mpesa', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  const { shortcode, passkey, accountType, accountNumber, storeNumber } = req.body || {};
  try {
    const saved = await saveMpesaCredentials(req.user.uid,
      { shortcode, passkey, accountType, accountNumber, storeNumber },
      { actor: actorFrom(req), req });
    return res.json({ success: true, ...saved });
  } catch (e) {
    if (e instanceof CredentialsError) return res.status(400).json({ success: false, error: e.message });
    console.error(`[Route /business/mpesa] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t save your M-Pesa settings. Try again.' });
  }
});

// GET /api/business/reminders — rules, the recommended set, and SMS usage.
router.get('/reminders', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  try {
    const month = nairobiYmd().slice(0, 7);
    const [biz, usage] = await Promise.all([
      db.collection('users').doc(req.user.uid).get(),
      db.collection('sms_usage').doc(`${req.user.uid}_${month}`).get(),
    ]);
    return res.json({
      success: true,
      rules: (biz.data()?.reminders || [])
        .map((r) => { const n = normalizeRule({ ...r, enabled: true }); return n && { ...n, enabled: !!r.enabled }; })
        .filter(Boolean),
      recommended: RECOMMENDED_RULES,
      sms: { used: usage.exists ? usage.data().count || 0 : 0, cap: MONTHLY_CAP(), live: provider() !== 'log' },
    });
  } catch (e) {
    console.error(`[Route GET /business/reminders] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t load your reminder settings' });
  }
});

// PUT /api/business/reminders  { rules: [{ id?, name, enabled, when, days, channels }] }
router.put('/reminders', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  const input = req.body?.rules;
  if (!Array.isArray(input) || input.length > 10) {
    return res.status(400).json({ success: false, error: 'Send up to 10 reminder rules' });
  }
  const rules = [];
  const seen = new Set();
  for (const [i, r] of input.entries()) {
    const n = normalizeRule({ ...r, enabled: true });
    if (!n) return res.status(400).json({ success: false, error: `Reminder ${i + 1}: choose when it is sent and at least one channel (email or SMS)` });
    const id = seen.has(n.id) ? `${n.id}_${i}` : n.id;
    seen.add(id);
    rules.push({ ...n, id, enabled: r.enabled !== false, name: n.name || `Reminder ${i + 1}` });
  }
  try {
    await db.collection('users').doc(req.user.uid).update({ reminders: rules, updatedAt: FieldValue.serverTimestamp() });
    await audit(req.user.uid, 'settings.reminders_updated', { actor: actorFrom(req), req, meta: { count: rules.length, sms: rules.some((r) => r.enabled && r.channels.sms) } });
    return res.json({ success: true, rules });
  } catch (e) {
    console.error(`[Route PUT /business/reminders] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t save your reminder settings. Try again.' });
  }
});

module.exports = router;
