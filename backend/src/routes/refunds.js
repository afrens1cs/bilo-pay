// Refund records (dashboard, signed in). BiloPay doesn't send money back;
// the business does that from its own M-Pesa / card account and records it here.
//   POST  /api/refunds        { paymentId, amount, reason, note?, status?: 'completed'|'pending', requestId }
//   PATCH /api/refunds/:id    { status: 'completed' | 'cancelled' }
const express = require('express');
const { verifyFirebaseToken } = require('../middleware/auth');
const { queryRateLimit } = require('../middleware/rateLimiter');
const { createRefund, setRefundStatus, RefundError } = require('../services/refunds');
const { actorFrom } = require('../services/audit');

const router = express.Router();
const ID = /^[A-Za-z0-9_-]{5,100}$/;

const fail = (res, e, what) => {
  if (e instanceof RefundError) return res.status(e.status).json({ success: false, error: e.message });
  console.error(`[Route /refunds] ${what}: ${e.message}`);
  return res.status(500).json({ success: false, error: 'Couldn’t save the refund. Try again.' });
};

router.post('/', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  const b = req.body || {};
  if (!ID.test(String(b.paymentId || ''))) return res.status(400).json({ success: false, error: 'Invalid payment id' });
  try {
    const r = await createRefund({ businessId: req.user.uid, paymentId: b.paymentId, input: b, idempotencyKey: b.requestId, actor: actorFrom(req), req });
    return res.json({ success: true, refundId: r.id, amount: r.amount, status: r.status, duplicate: r.duplicate });
  } catch (e) { return fail(res, e, 'create'); }
});

router.patch('/:id', queryRateLimit, verifyFirebaseToken, async (req, res) => {
  if (!ID.test(req.params.id)) return res.status(400).json({ success: false, error: 'Invalid refund id' });
  try {
    const r = await setRefundStatus({ businessId: req.user.uid, refundId: req.params.id, status: req.body?.status, actor: actorFrom(req), req });
    return res.json({ success: true, status: r.status });
  } catch (e) { return fail(res, e, 'update'); }
});

module.exports = router;
