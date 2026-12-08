// Refunds are RECORDS. BiloPay never sends money back itself: the business
// returns it from its own M-Pesa (org portal reversal / B2C) or card
// provider, then records it here so reports, receipts and statements are right.
//
// refunds row: { paymentId, invoiceId, receiptNumber, amount,
//   reason, status: 'pending' | 'completed' | 'cancelled', method: 'manual', … }
// The payment (transactions row) keeps `refundedAmount`
// (pending + completed), so a payment can never be refunded beyond its amount.
// The invoice keeps `refundedAmount` (completed) for receipts; refunds don't
// reopen the invoice balance — cancel it with a credit note if needed.

const crypto = require('crypto');
const db = require('../config/db');
const { amountOf } = require('../lib/txClassify');
const { toWholeKes } = require('../lib/invoiceInput');
const { audit } = require('./audit');

const STATUSES = ['pending', 'completed', 'cancelled'];
const REASONS = ['duplicate', 'overpaid', 'cancelled_service', 'customer_request', 'other'];

class RefundError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}


// Pure: what's left to refund on a payment.
function refundable(payment) {
  return Math.max(0, amountOf(payment) - Math.round(Number(payment.refundedAmount || 0)));
}

// Pure: validates a refund request against the payment.
function validateRefund(payment, input) {
  if (!payment) throw new RefundError('Payment not found', 404);
  if (payment.status !== 'success') throw new RefundError('Only successful payments can be refunded', 409);
  const amount = toWholeKes(input.amount);
  const left = refundable(payment);
  if (!Number.isInteger(amount) || amount < 1) throw new RefundError('Enter a whole amount in KES');
  if (left < 1) throw new RefundError('This payment has already been fully refunded', 409);
  if (amount > left) throw new RefundError(`You can refund at most KES ${left.toLocaleString('en-KE')} on this payment`);
  const reason = REASONS.includes(input.reason) ? input.reason : null;
  if (!reason) throw new RefundError('Choose a reason');
  const note = String(input.note || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
  if (reason === 'other' && !note) throw new RefundError('Add a short note for “Other”');
  const status = input.status === 'pending' ? 'pending' : 'completed';
  return { amount, reason, note: note || null, status, full: amount === left && !payment.refundedAmount };
}


// Records a refund. `idempotencyKey` (from the client) makes a retried
// request return the same refund instead of recording a second one.
async function createRefund({ businessId, paymentId, input, idempotencyKey, actor, req }) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(idempotencyKey || ''))) throw new RefundError('Missing request id');
  const id = `rf_${crypto.createHash('sha256').update(`${businessId}|${idempotencyKey}`).digest('hex').slice(0, 24)}`;

  const out = await db.tx(async (c) => {
    const existing = await c.one('select * from refunds where id = $1', [id]);
    if (existing) return { ...existing, duplicate: true };
    const payment = await c.one('select * from transactions where id = $1 and business_id = $2 for update', [paymentId, businessId]);
    const v = validateRefund(payment, input);
    const inv = payment.invoiceId ? await c.one('select * from invoices where id = $1 for update', [payment.invoiceId]) : null;

    const doc = await c.insert('refunds', {
      id, businessId,
      paymentId, invoiceId: inv ? payment.invoiceId : null, receiptNumber: payment.receiptNumber || null,
      invoiceNumber: inv?.invoiceNumber || null,
      paymentAmount: amountOf(payment), amount: v.amount, reason: v.reason, note: v.note,
      status: v.status, method: 'manual', source: payment.source || null,
      completedAt: v.status === 'completed' ? db.NOW : null,
      createdBy: actor?.uid || null,
    });
    const after = Math.round(Number(payment.refundedAmount || 0)) + v.amount;
    await c.update('transactions', { id: paymentId }, { refundedAmount: after, refundStatus: after >= amountOf(payment) ? 'full' : 'partial' }, { returning: null });
    if (v.status === 'completed' && inv) {
      await c.query('update invoices set refunded_amount = refunded_amount + $2 where id = $1', [inv.id, v.amount]);
    }
    return { ...doc, duplicate: false };
  });

  if (!out.duplicate) {
    await audit(businessId, 'payment.refunded', { actor, req, target: { refundId: id, paymentId, invoiceId: out.invoiceId }, meta: { amount: out.amount, reason: out.reason, status: out.status } });
  }
  return out;
}

// Marks a pending refund completed, or cancels one (giving the amount back to
// the payment's refundable total).
async function setRefundStatus({ businessId, refundId, status, actor, req }) {
  if (!['completed', 'cancelled'].includes(status)) throw new RefundError('Status must be completed or cancelled');
  const r = await db.tx(async (c) => {
    const cur = await c.one('select * from refunds where id = $1 and business_id = $2 for update', [refundId, businessId]);
    if (!cur) throw new RefundError('Refund not found', 404);
    if (cur.status === status) return cur;
    if (cur.status === 'cancelled') throw new RefundError('This refund was cancelled', 409);
    const pay = await c.one('select * from transactions where id = $1 for update', [cur.paymentId]);
    if (status === 'cancelled' && pay) {
      const left = Math.max(0, Math.round(Number(pay.refundedAmount || 0)) - cur.amount);
      await c.update('transactions', { id: pay.id }, { refundedAmount: left, refundStatus: left === 0 ? null : 'partial' }, { returning: null });
    }
    if (cur.invoiceId) {
      const delta = status === 'completed' ? cur.amount : cur.status === 'completed' ? -cur.amount : 0;
      if (delta) await c.query('update invoices set refunded_amount = refunded_amount + $2 where id = $1', [cur.invoiceId, delta]);
    }
    return c.update('refunds', { id: refundId }, { status, ...(status === 'completed' ? { completedAt: db.NOW } : { cancelledAt: db.NOW }) });
  });
  await audit(businessId, `refund.${status}`, { actor, req, target: { refundId }, meta: { amount: r.amount } });
  return r;
}

const listRefunds = (businessId, { limit = 100 } = {}) =>
  db.query('select * from refunds where business_id = $1 order by created_at desc limit $2', [businessId, limit]);

module.exports = { createRefund, setRefundStatus, listRefunds, validateRefund, refundable, RefundError, REASONS, STATUSES };
