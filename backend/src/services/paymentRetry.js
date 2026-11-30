// Retrying failed STK pushes. Every retry is a NEW transaction (new
// CheckoutRequestID) linked to the one it retries (retryOf) and to the first
// attempt (rootCheckoutId), so history and totals stay exact: a failed
// attempt never counts, and only the attempt that succeeds is collected.

const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { initiateSTKPush, getBusinessCredentials, txRef } = require('./daraja');
const { getInvoice, checkPaymentAmount } = require('./invoices');
const { checkStkLimit } = require('./stkRateLimit');
const { decrypt } = require('../lib/secretBox');
const { audit } = require('./audit');
const { paymentRules } = require('../lib/money');

const MAX_RETRIES = 3;               // retries per payment chain (4 prompts in all)
const RETRY_COOLDOWN_MS = 30 * 1000; // stops a double-click sending two prompts
const RETRYABLE = ['failed', 'timed_out'];

class RetryError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Pure: the amount a retry should ask for. Same as the original, but never
// more than what's still owed on the invoice.
function retryAmount(original, invoice, biz) {
  const amount = Number(original.amount);
  if (!invoice) return amount;
  const { balance, payable } = paymentRules(invoice, biz);
  if (!payable) return 0;
  return Math.min(amount, Math.floor(balance));
}

// Link fields for a retry of `originalId`, after checking it may be retried.
// Used by the checkout page (customer "Try again"); returns null if the id
// isn't a retryable attempt of this business (the push then goes out unlinked).
async function linkFor(businessId, originalId) {
  if (!originalId || typeof originalId !== 'string' || originalId.length > 100) return null;
  const snap = await txRef(businessId, originalId).get();
  if (!snap.exists) return null;
  const t = snap.data();
  if (t.source !== 'stk_push' || !RETRYABLE.includes(t.status)) return null;
  return { retryOf: originalId, rootCheckoutId: t.rootCheckoutId || originalId, attempt: (t.attempt || 1) + 1 };
}

// Reserves a retry slot on the original attempt (transaction), so two clicks
// or two tabs can't both send a prompt and the per-payment cap holds.
async function reserve(ref, nowMs) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new RetryError('Payment not found', 404);
    const t = snap.data();
    if (t.source !== 'stk_push') throw new RetryError('Only M-Pesa prompts can be retried');
    if (!RETRYABLE.includes(t.status)) throw new RetryError(t.status === 'pending' ? 'This payment is still being checked with M-Pesa' : 'This payment didn’t fail, so there is nothing to retry', 409);
    // Cap the whole chain (attempt 1 + MAX_RETRIES), not just this row's retries.
    if ((t.retryCount || 0) >= 1 || (t.attempt || 1) > MAX_RETRIES) {
      throw new RetryError((t.attempt || 1) > MAX_RETRIES
        ? `This payment has already been retried ${MAX_RETRIES} times. Ask the customer to pay from the link`
        : 'This payment was already retried. Retry the newest attempt instead', 409);
    }
    const last = t.lastRetryAt?.toMillis?.() || 0;
    if (nowMs - last < RETRY_COOLDOWN_MS) throw new RetryError('A retry was just sent. Give the customer a moment to respond', 429);
    tx.update(ref, { retryCount: FieldValue.increment(1), lastRetryAt: FieldValue.serverTimestamp() });
    return t;
  });
}

// Merchant "Retry": re-sends the prompt to the same phone for the same invoice.
async function retryPayment({ businessId, checkoutRequestId, actor, req }) {
  const ref = txRef(businessId, checkoutRequestId);
  const pre = await ref.get();
  if (!pre.exists) throw new RetryError('Payment not found', 404);
  if (!pre.data().phoneEnc) throw new RetryError('This payment was made before retries were available, so we don’t have the full phone number. Ask the customer to pay again from the link.', 409);

  const biz = await getBusinessCredentials(businessId);
  if (!biz?.isActive) throw new RetryError('Your business isn’t active', 403);

  const t = pre.data();
  const invoice = t.invoiceId ? await getInvoice(t.invoiceId) : null;
  if (t.invoiceId && (!invoice || invoice.businessId !== businessId)) throw new RetryError('Invoice not found', 404);
  const amount = retryAmount(t, invoice, biz);
  if (amount < 1) throw new RetryError('This invoice is already fully paid or cancelled', 409);
  if (invoice) {
    const problem = checkPaymentAmount(invoice, biz, amount);
    if (problem) throw new RetryError(problem, 409);
  }

  const phone = decrypt(t.phoneEnc);
  const blocked = await checkStkLimit({ phone, businessId, route: 'merchant-retry' });
  if (blocked) throw new RetryError(blocked.error, 429);

  const original = await reserve(ref, Date.now());
  const result = await initiateSTKPush({
    phone, amount,
    accountRef: original.accountRef,
    description: String(invoice?.invoiceNumber || original.accountRef || 'Payment').slice(0, 13),
    businessId,
    ghlLocationId: original.ghlLocationId || null,
    invoiceId: original.invoiceId || null,
    ghlInvoiceId: original.ghlInvoiceId || null,
    customerEmail: original.customerEmail || null,
    retry: {
      retryOf: checkoutRequestId,
      rootCheckoutId: original.rootCheckoutId || checkoutRequestId,
      attempt: (original.attempt || 1) + 1,
      retriedBy: 'merchant',
    },
  });
  await ref.update({ latestRetryId: result.checkoutRequestId, updatedAt: FieldValue.serverTimestamp() });
  await audit(businessId, 'payment.retried', {
    actor, req,
    target: { checkoutRequestId, newCheckoutRequestId: result.checkoutRequestId, invoiceId: original.invoiceId || null },
    meta: { amount, by: 'merchant' },
  });
  return { checkoutRequestId: result.checkoutRequestId, amount };
}

module.exports = { retryPayment, linkFor, retryAmount, RetryError, MAX_RETRIES };
