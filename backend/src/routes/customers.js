// Customers (dashboard, signed in). The list is read straight from Firestore
// by the dashboard (users/{uid}/customers); these endpoints add the detail view
// and reminder preferences.
const express = require('express');
const { verifyFirebaseToken } = require('../middleware/auth');
const { queryRateLimit } = require('../middleware/rateLimiter');
const { getCustomerDetail, customerRef } = require('../services/customers');
const { setOptOut } = require('../services/optOut');
const { audit, actorFrom } = require('../services/audit');

const router = express.Router();
const ID = /^[a-f0-9]{24}$/;

router.get('/:customerId', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  if (!ID.test(req.params.customerId)) return res.status(400).json({ success: false, error: 'Invalid customer id' });
  try {
    const detail = await getCustomerDetail(req.user.uid, req.params.customerId);
    if (!detail) return res.status(404).json({ success: false, error: 'Customer not found' });
    return res.json({ success: true, ...detail });
  } catch (e) {
    console.error(`[Route GET /customers/:id] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t load this customer' });
  }
});

// PUT /api/customers/:id/preferences  { emailOptOut?, smsOptOut? }
router.put('/:customerId/preferences', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  const { customerId } = req.params;
  if (!ID.test(customerId)) return res.status(400).json({ success: false, error: 'Invalid customer id' });
  const body = req.body || {};
  const changes = ['email', 'sms'].filter((ch) => typeof body[`${ch}OptOut`] === 'boolean');
  if (!changes.length) return res.status(400).json({ success: false, error: 'Nothing to change' });
  try {
    if (!(await customerRef(req.user.uid, customerId).get()).exists) return res.status(404).json({ success: false, error: 'Customer not found' });
    for (const ch of changes) {
      await setOptOut({ businessId: req.user.uid, customerId, channel: ch, optedOut: body[`${ch}OptOut`], source: 'merchant' });
    }
    await audit(req.user.uid, 'customer.preferences_updated', { actor: actorFrom(req), req, target: { customerId }, meta: Object.fromEntries(changes.map((ch) => [`${ch}OptOut`, body[`${ch}OptOut`]])) });
    return res.json({ success: true });
  } catch (e) {
    console.error(`[Route PUT /customers/:id/preferences] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t save the preference' });
  }
});

module.exports = router;
