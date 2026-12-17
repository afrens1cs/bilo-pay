// Merchant actions on individual payment attempts (dashboard, signed in).
// Every route is scoped to the signed-in business (req.user.uid): another
// business's payment answers 404, exactly like a payment that doesn't exist.
const express = require('express');
const { verifyUserToken } = require('../middleware/auth');
const { queryRateLimit, merchantRateLimit } = require('../middleware/rateLimiter');
const { retryPayment, RetryError } = require('../services/paymentRetry');
const { archivePayment, restorePayment, listArchived, ArchiveError } = require('../services/paymentArchive');
const { actorFrom } = require('../services/audit');

const router = express.Router();

const ID_RE = /^[A-Za-z0-9_-]{5,100}$/;
const badId = (res) => res.status(400).json({ success: false, error: 'Invalid payment id' });

// GET /api/payments/archived?q=&reason=&limit=&offset=
// The business's archived failed payments, newest archive first.
router.get('/archived', merchantRateLimit, verifyUserToken, async (req, res) => {
  try {
    const r = await listArchived(req.user.uid, req.query || {});
    return res.json({ success: true, ...r });
  } catch (e) {
    if (e instanceof ArchiveError) return res.status(e.status).json({ success: false, error: e.message });
    console.error(`[Route /payments/archived] ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t load archived payments. Try again in a moment.' });
  }
});

// POST /api/payments/:checkoutRequestId/retry   { phone? }
// Re-sends the M-Pesa prompt for a failed or timed-out payment of the
// signed-in business. Creates a new, linked attempt. `phone` sends it to a
// corrected number instead (the original record is not changed).
router.post('/:checkoutRequestId/retry', queryRateLimit, verifyUserToken, async (req, res) => {
  const { checkoutRequestId } = req.params;
  if (!ID_RE.test(checkoutRequestId)) return badId(res);
  const phone = req.body?.phone;
  if (phone != null && (typeof phone !== 'string' || phone.length > 20)) {
    return res.status(400).json({ success: false, error: 'Enter a valid Safaricom number, like 0712 345 678.' });
  }
  try {
    const r = await retryPayment({ businessId: req.user.uid, checkoutRequestId, phone: phone || null, actor: actorFrom(req), req });
    return res.json({ success: true, checkoutRequestId: r.checkoutRequestId, amount: r.amount, message: 'M-Pesa prompt sent again' });
  } catch (e) {
    if (e instanceof RetryError) return res.status(e.status).json({ success: false, error: e.message });
    console.error(`[Route /payments/retry] ${checkoutRequestId}: ${e.message}`);
    return res.status(502).json({ success: false, error: 'Couldn’t send the M-Pesa prompt. Try again in a moment.' });
  }
});

// PATCH /api/payments/:checkoutRequestId/archive   { reason? }
// Takes a failed or timed-out payment off the active dashboard. Nothing is
// deleted and its status is unchanged.
router.patch('/:checkoutRequestId/archive', merchantRateLimit, verifyUserToken, async (req, res) => {
  const { checkoutRequestId } = req.params;
  if (!ID_RE.test(checkoutRequestId)) return badId(res);
  try {
    const r = await archivePayment({ businessId: req.user.uid, id: checkoutRequestId, reason: req.body?.reason, actor: actorFrom(req), req });
    return res.json({ success: true, payment: r.payment, alreadyArchived: r.alreadyArchived, message: 'Payment archived' });
  } catch (e) {
    if (e instanceof ArchiveError) return res.status(e.status).json({ success: false, error: e.message });
    console.error(`[Route /payments/archive] ${checkoutRequestId}: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t archive the payment. Try again in a moment.' });
  }
});

// PATCH /api/payments/:checkoutRequestId/restore
// Puts an archived payment back on the dashboard. Its status is unchanged.
router.patch('/:checkoutRequestId/restore', merchantRateLimit, verifyUserToken, async (req, res) => {
  const { checkoutRequestId } = req.params;
  if (!ID_RE.test(checkoutRequestId)) return badId(res);
  try {
    const r = await restorePayment({ businessId: req.user.uid, id: checkoutRequestId, actor: actorFrom(req), req });
    return res.json({ success: true, payment: r.payment, message: 'Payment restored' });
  } catch (e) {
    if (e instanceof ArchiveError) return res.status(e.status).json({ success: false, error: e.message });
    console.error(`[Route /payments/restore] ${checkoutRequestId}: ${e.message}`);
    return res.status(500).json({ success: false, error: 'Couldn’t restore the payment. Try again in a moment.' });
  }
});

module.exports = router;
