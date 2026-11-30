// Refunds are RECORDS. BiloPay never sends money back itself: the business
// returns it from its own M-Pesa (org portal reversal / B2C) or card
// provider, then records it here so reports, receipts and statements are right.
//
// users/{uid}/refunds/{id}: { paymentId, invoiceId, receiptNumber, amount,
//   reason, status: 'pending' | 'completed' | 'cancelled', method: 'manual', … }
// The payment (users/{uid}/transactions/{paymentId}) keeps `refundedAmount`
// (pending + completed), so a payment can never be refunded beyond its amount.
// The invoice keeps `refundedAmount` (completed) for receipts; refunds don't
// reopen the invoice balance — cancel it with a credit note if needed.

const crypto = require('crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { amountOf } = require('../lib/txClassify');
const { toWholeKes } = require('../lib/invoiceInput');
const { audit } = require('./audit');

const STATUSES = ['pending', 'completed', 'cancelled'];
const REASONS = ['duplicate', 'overpaid', 'cancelled_service', 'customer_request', 'other'];

class RefundError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const refundsCol = (businessId) => db.collection('users').doc(businessId).collection('refunds');
const txCol = (businessId) => db.collection('users').doc(businessId).collection('transactions');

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

const invoiceRef = (id) => db.collection('invoices').doc(id);

// Records a refund. `idempotencyKey` (from the client) makes a retried
// request return the same refund instead of recording a second one.
async function createRefund({ businessId, paymentId, input, idempotencyKey, actor, req }) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(idempotencyKey || ''))) throw new RefundError('Missing request id');
  const id = `rf_${crypto.createHash('sha256').update(`${businessId}|${idempotencyKey}`).digest('hex').slice(0, 24)}`;
  const ref = refundsCol(businessId).doc(id);
  const payRef = txCol(businessId).doc(paymentId);

  const out = await db.runTransaction(async (tx) => {
    const [existing, paySnap] = await Promise.all([tx.get(ref), tx.get(payRef)]);
    if (existing.exists) return { id, ...existing.data(), duplicate: true };
    const payment = paySnap.exists ? paySnap.data() : null;
    const v = validateRefund(payment, input);
    const invSnap = payment.invoiceId ? await tx.get(invoiceRef(payment.invoiceId)) : null;

    const doc = {
      paymentId, invoiceId: payment.invoiceId || null, receiptNumber: payment.receiptNumber || null,
      invoiceNumber: invSnap?.exists ? invSnap.data().invoiceNumber || null : null,
      paymentAmount: amountOf(payment), amount: v.amount, reason: v.reason, note: v.note,
      status: v.status, method: 'manual', source: payment.source || null,
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      completedAt: v.status === 'completed' ? FieldValue.serverTimestamp() : null,
      createdBy: actor?.uid || null,
    };
    tx.create(ref, doc);
    const after = Math.round(Number(payment.refundedAmount || 0)) + v.amount;
    tx.update(payRef, { refundedAmount: after, refundStatus: after >= amountOf(payment) ? 'full' : 'partial', updatedAt: FieldValue.serverTimestamp() });
    if (v.status === 'completed' && invSnap?.exists) {
      tx.update(invoiceRef(payment.invoiceId), { refundedAmount: FieldValue.increment(v.amount), updatedAt: FieldValue.serverTimestamp() });
    }
    return { id, ...doc, duplicate: false };
  });

  if (!out.duplicate) {
    await audit(businessId, 'payment.refunded', { actor, req, target: { refundId: id, paymentId, invoiceId: out.invoiceId }, meta: { amount: out.amount, reason: out.reason, status: out.status } });
  }
  return out;
}

// pending -> completed, pending -> cancelled, completed -> cancelled (a mistake).
async function setRefundStatus({ businessId, refundId, status, actor, req }) {
  if (!['completed', 'cancelled'].includes(status)) throw new RefundError('Status must be completed or cancelled');
  const ref = refundsCol(businessId).doc(refundId);
  const r = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new RefundError('Refund not found', 404);
    const cur = snap.data();
    if (cur.status === status) return cur;
    if (cur.status === 'cancelled') throw new RefundError('This refund was cancelled', 409);
    const payRef = txCol(businessId).doc(cur.paymentId);
    const invSnap = cur.invoiceId ? await tx.get(invoiceRef(cur.invoiceId)) : null;
    const paySnap = await tx.get(payRef);
    if (status === 'cancelled' && paySnap.exists) {
      const left = Math.max(0, Math.round(Number(paySnap.data().refundedAmount || 0)) - cur.amount);
      tx.update(payRef, { refundedAmount: left, refundStatus: left === 0 ? null : 'partial', updatedAt: FieldValue.serverTimestamp() });
    }
    if (invSnap?.exists) {
      const delta = status === 'completed' ? cur.amount : cur.status === 'completed' ? -cur.amount : 0;
      if (delta) tx.update(invoiceRef(cur.invoiceId), { refundedAmount: FieldValue.increment(delta), updatedAt: FieldValue.serverTimestamp() });
    }
    tx.update(ref, { status, updatedAt: FieldValue.serverTimestamp(), ...(status === 'completed' ? { completedAt: FieldValue.serverTimestamp() } : { cancelledAt: FieldValue.serverTimestamp() }) });
    return { ...cur, status };
  });
  await audit(businessId, `refund.${status}`, { actor, req, target: { refundId }, meta: { amount: r.amount } });
  return r;
}

module.exports = { createRefund, setRefundStatus, validateRefund, refundable, refundsCol, RefundError, REASONS, STATUSES };
