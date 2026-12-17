// Retrying failed STK pushes. Every retry is a NEW transaction (new
// CheckoutRequestID) linked to the one it retries (retryOf) and to the first
// attempt (rootCheckoutId), so history and totals stay exact: a failed
// attempt never counts, and only the attempt that succeeds is collected.

const db = require('../config/db');
const { initiateSTKPush, getBusinessCredentials, getTransaction, querySTKStatus } = require('./daraja');
const { recordStkSuccess, recordStkFailure } = require('./mpesaPayments');
const { interpretQuery } = require('../lib/mpesaResultCodes');
const { stkQueryShortcode } = require('../lib/mpesaParties');
const { isArchived } = require('../lib/txArchive');
const { sanitizePhone } = require('../middleware/mpesaSecurity');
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
  const t = await getTransaction(businessId, originalId);
  if (!t) return null;
  if (t.source !== 'stk_push' || !RETRYABLE.includes(t.status)) return null;
  return { retryOf: originalId, rootCheckoutId: t.rootCheckoutId || originalId, attempt: (t.attempt || 1) + 1 };
}

// Reserves a retry slot on the original attempt (transaction), so two clicks
// or two tabs can't both send a prompt and the per-payment cap holds.
async function reserve(businessId, id, nowMs) {
  return db.tx(async (c) => {
    const t = await c.one('select * from transactions where id = $1 and business_id = $2 for update', [id, businessId]);
    if (!t) throw new RetryError('Payment not found', 404);
    if (t.source !== 'stk_push') throw new RetryError('Only M-Pesa prompts can be retried');
    if (!RETRYABLE.includes(t.status)) throw new RetryError(t.status === 'pending' ? 'This payment is still being checked with M-Pesa' : 'This payment didn’t fail, so there is nothing to retry', 409);
    if (isArchived(t)) throw new RetryError('This payment is archived. Restore it before retrying', 409);
    // Cap the whole chain (attempt 1 + MAX_RETRIES), not just this row's retries.
    if ((t.retryCount || 0) >= 1 || (t.attempt || 1) > MAX_RETRIES) {
      throw new RetryError((t.attempt || 1) > MAX_RETRIES
        ? `This payment has already been retried ${MAX_RETRIES} times. Ask the customer to pay from the link`
        : 'This payment was already retried. Retry the newest attempt instead', 409);
    }
    const last = t.lastRetryAt ? t.lastRetryAt.getTime() : 0;
    if (nowMs - last < RETRY_COOLDOWN_MS) throw new RetryError('A retry was just sent. Give the customer a moment to respond', 429);
    await c.update('transactions', { id }, { retryCount: (t.retryCount || 0) + 1, lastRetryAt: db.NOW }, { returning: null });
    return t;
  });
}

// A timed-out attempt has no M-Pesa result: the customer may have paid after
// we stopped checking. Ask M-Pesa before sending another prompt, so the
// customer can't be charged twice. Success is recorded (idempotently, like the
// reconciler) and the retry refused; no answer also refuses the retry.
async function verifyTimedOut(t, biz) {
  let q;
  try {
    q = interpretQuery(await querySTKStatus(t.id, { shortcode: stkQueryShortcode(biz), passkey: biz.passkey }));
  } catch {
    q = { outcome: 'pending' };
  }
  if (q.outcome === 'success') {
    await recordStkSuccess({
      businessId: t.businessId, txData: { ...t, checkoutRequestId: t.id },
      receiptNumber: null, amount: t.amount, source: 'retry_check',
    });
    throw new RetryError('M-Pesa says this payment went through, so it has been recorded as paid. There is nothing to retry.', 409);
  }
  if (q.outcome === 'pending') {
    throw new RetryError('M-Pesa hasn’t confirmed what happened to this payment yet, so retrying could charge the customer twice. Try again in a few minutes.', 409);
  }
  await recordStkFailure({ txId: t.id, businessId: t.businessId, resultCode: q.resultCode, resultDesc: q.resultDesc, source: 'retry_check' });
}

// Merchant "Retry": re-sends the prompt for the same invoice, to the same phone
// or, when `phone` is given (the number was wrong), to that number instead.
// Either way it is a NEW attempt; the original record is never changed.
async function retryPayment({ businessId, checkoutRequestId, phone: newPhone = null, actor, req }) {
  const t = await getTransaction(businessId, checkoutRequestId);
  if (!t) throw new RetryError('Payment not found', 404);
  if (t.source === 'stk_push' && RETRYABLE.includes(t.status) && isArchived(t)) {
    throw new RetryError('This payment is archived. Restore it before retrying', 409);
  }
  let correctedPhone = null;
  if (newPhone != null && newPhone !== '') {
    try { correctedPhone = sanitizePhone(String(newPhone)); } catch {
      throw new RetryError('Enter a valid Safaricom number, like 0712 345 678.', 400);
    }
  }
  if (!t.phoneEnc && !correctedPhone) throw new RetryError('This payment was made before retries were available, so we don’t have the full phone number. Enter the customer’s number to send a new prompt.', 409);

  const biz = await getBusinessCredentials(businessId);
  if (!biz?.isActive) throw new RetryError('Your business isn’t active', 403);

  if (t.source === 'stk_push' && t.status === 'timed_out') await verifyTimedOut(t, biz);

  const invoice = t.invoiceId ? await getInvoice(t.invoiceId) : null;
  if (t.invoiceId && (!invoice || invoice.businessId !== businessId)) throw new RetryError('Invoice not found', 404);
  const amount = retryAmount(t, invoice, biz);
  if (amount < 1) throw new RetryError('This invoice is already fully paid or cancelled', 409);
  if (invoice) {
    const problem = checkPaymentAmount(invoice, biz, amount);
    if (problem) throw new RetryError(problem, 409);
  }

  const phone = correctedPhone || decrypt(t.phoneEnc);
  const blocked = await checkStkLimit({ phone, businessId, route: 'merchant-retry' });
  if (blocked) throw new RetryError(blocked.error, 429);

  const original = await reserve(businessId, checkoutRequestId, Date.now());
  const result = await initiateSTKPush({
    phone, amount,
    accountRef: original.accountRef,
    description: String(invoice?.invoiceNumber || original.accountRef || 'Payment').slice(0, 13),
    businessId,
    ghlLocationId: original.ghlLocationId || null,
    invoiceId: original.invoiceId || null,
    ghlInvoiceId: original.ghlInvoiceId || null,
    customerEmail: original.customerEmail || null,
    studentName: original.studentName || null,
    customerName: original.customerName || null,
    retry: {
      retryOf: checkoutRequestId,
      rootCheckoutId: original.rootCheckoutId || checkoutRequestId,
      attempt: (original.attempt || 1) + 1,
      retriedBy: 'merchant',
    },
  });
  await db.update('transactions', { id: checkoutRequestId }, { latestRetryId: result.checkoutRequestId }, { returning: null });
  await audit(businessId, 'payment.retried', {
    actor, req,
    target: { checkoutRequestId, newCheckoutRequestId: result.checkoutRequestId, invoiceId: original.invoiceId || null },
    meta: { amount, by: 'merchant', newNumber: !!correctedPhone },
  });
  return { checkoutRequestId: result.checkoutRequestId, amount };
}

module.exports = { retryPayment, linkFor, retryAmount, RetryError, MAX_RETRIES };
