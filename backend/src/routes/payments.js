// Merchant actions on individual payment attempts (dashboard, signed in).
const express = require('express');
const { verifyFirebaseToken } = require('../middleware/auth');
const { queryRateLimit } = require('../middleware/rateLimiter');
const { retryPayment, RetryError } = require('../services/paymentRetry');
const { actorFrom } = require('../services/audit');

const router = express.Router();

// POST /api/payments/:checkoutRequestId/retry
// Re-sends the M-Pesa prompt for a failed or timed-out payment of the
// signed-in business. Creates a new, linked attempt.
router.post('/:checkoutRequestId/retry', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  const { checkoutRequestId } = req.params;
  if (!/^[A-Za-z0-9_-]{5,100}$/.test(checkoutRequestId)) {
    return res.status(400).json({ success: false, error: 'Invalid payment id' });
  }
  try {
    const r = await retryPayment({ businessId: req.user.uid, checkoutRequestId, actor: actorFrom(req), req });
    return res.json({ success: true, checkoutRequestId: r.checkoutRequestId, amount: r.amount, message: 'M-Pesa prompt sent again' });
  } catch (e) {
    if (e instanceof RetryError) return res.status(e.status).json({ success: false, error: e.message });
    console.error(`[Route /payments/retry] ${checkoutRequestId}: ${e.message}`);
    return res.status(502).json({ success: false, error: 'Couldn’t send the M-Pesa prompt. Try again in a moment.' });
  }
});

module.exports = router;
