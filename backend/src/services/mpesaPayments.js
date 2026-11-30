// Single place that records a successful STK Push payment. The Safaricom
// callback, the payment page's status poll (/api/mpesa/query) and the
// stuck-payment reconciler can all learn about the same payment, often within
// milliseconds of each other, so every step here is idempotent or gated by an
// atomic claim:
//
//  - The invoice ledger entry is keyed on the STK attempt (stk_<CheckoutRequestID>),
//    which every path knows, so a payment confirmed by status query (no receipt
//    number yet) and its later callback land on the same entry.
//  - mpesa_receipts/{receipt} makes each M-Pesa receipt count once across STK
//    and C2B (Safaricom can report one STK payment to both).
//  - The transaction flip to `success` runs in a transaction; side effects
//    (audit, receipt email, GHL, QuickBooks) run only for the first caller.

const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { markInvoicePaid } = require('./invoices');
const { markInvoicePaid: markGHLInvoicePaid } = require('./ghlOAuth');
const { getBusinessCredentials } = require('./daraja');
const { sendReceiptEmail } = require('./email');
const { syncQB } = require('./qbSync');
const { receiptDocId } = require('../lib/money');
const { getFailureReason, reasonForKey } = require('../lib/mpesaResultCodes');

const stkLedgerKey = (checkoutRequestId) => `stk_${checkoutRequestId}`;
const receiptRef = (receiptNumber) => db.collection('mpesa_receipts').doc(receiptDocId(receiptNumber));

// Atomically flips an STK transaction to `success`. Returns true only for the
// first caller; later callers (duplicate callback, racing poll) get false.
// A success after `failed`/`timed_out` is accepted: the money did move.
// If C2B recorded the same receipt first, that C2B row becomes `duplicate`
// so the payment is counted once (against the invoice, via STK).
async function claimStkSuccess(ref, { receiptNumber = null, amount, source, businessId = null }) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const rRef = receiptNumber ? receiptRef(receiptNumber) : null;
    const rSnap = rRef ? await tx.get(rRef) : null;
    const owner = rSnap?.exists ? rSnap.data() : null;
    const now = FieldValue.serverTimestamp();
    const index = { businessId: businessId || snap.data().businessId || null, path: ref.path, source: 'stk', createdAt: now };

    if (snap.data().status === 'success') {
      // Confirmed earlier by status query: fill in the receipt number now.
      if (receiptNumber && !snap.data().receiptNumber && (!owner || owner.path === ref.path)) {
        tx.update(ref, { receiptNumber, updatedAt: now });
        if (!owner) tx.set(rRef, index);
      }
      return false;
    }

    if (owner && owner.path !== ref.path) {
      if (owner.source !== 'c2b') {
        console.error(`[RECONCILE] Receipt ${receiptNumber} already recorded on ${owner.path}; not recording it again on ${ref.path}`);
        return false;
      }
      tx.update(db.doc(owner.path), { status: 'duplicate', duplicateOf: ref.path, updatedAt: now });
    }

    tx.update(ref, {
      status:        'success',
      receiptNumber: receiptNumber || null,
      paidAmount:    amount,
      confirmedBy:   source,
      resultCode:    0,
      failureReason: null,
      failureLabel:  null,
      completedAt:   now,
      updatedAt:     now,
    });
    if (rRef) tx.set(rRef, index);
    return true;
  });
}

// Sets `field` on the doc the first time only; true for that first caller.
// Used to run a side effect exactly once across duplicate/racing handlers.
async function claimOnce(ref, field) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data()[field]) return false;
    tx.update(ref, { [field]: FieldValue.serverTimestamp() });
    return true;
  });
}

// Returns { claimed } — false means another handler already recorded it.
// `receiptNumber` may be null when only the status query has confirmed it.
async function recordStkSuccess({ ref, businessId, txData, receiptNumber = null, amount, merchantRequestId = null, source }) {
  const checkoutRequestId = txData.checkoutRequestId || ref.id;
  const paid = Number(amount ?? txData.amount);
  if (!Number.isInteger(paid) || paid <= 0) throw new Error(`recordStkSuccess: invalid amount ${amount}`);
  if (Number(txData.amount) !== paid) {
    console.warn(`[MpesaPayment] Amount mismatch on ${checkoutRequestId}: requested ${txData.amount}, paid ${paid} — recording paid amount`);
  }
  const reference = receiptNumber || checkoutRequestId;

  // 1. Invoice first, idempotent per STK attempt, so it is safe if several
  //    handlers get here and is retried naturally if a later step crashes.
  let invoice = null;
  if (txData.invoiceId) {
    try {
      invoice = await markInvoicePaid({
        invoiceId: txData.invoiceId, amountPaid: paid, receiptNumber, method: 'mpesa',
        ledgerKey: stkLedgerKey(checkoutRequestId),
        altKeys: receiptNumber ? [receiptNumber] : [], // entries from before the per-attempt key
      });
    } catch (invErr) {
      // Money was received but the invoice didn't update — must be reconciled.
      console.error(`[RECONCILE] M-Pesa ${reference} (KES ${paid}) received but invoice ${txData.invoiceId} not updated: ${invErr.message}`);
    }
  }

  // 2. Claim the transaction. Everything below runs exactly once.
  const claimed = await claimStkSuccess(ref, { receiptNumber, amount: paid, source, businessId });
  if (!claimed) {
    if (receiptNumber && invoice?.ledgerId) {
      // Backfill the receipt number on a ledger entry first written by the query.
      await db.collection('invoices').doc(txData.invoiceId).collection('payments').doc(invoice.ledgerId)
        .set({ receiptNumber }, { merge: true }).catch(() => {});
    }
    console.log(`[MpesaPayment] ${reference} already recorded — ${source} skipped side effects`);
    return { claimed: false };
  }

  await db.collection('users').doc(businessId).collection('audit').add({
    event: 'payment_success',
    checkoutRequestId,
    merchantRequestId,
    receiptNumber,
    businessId,
    method: 'mpesa',
    amount: paid,
    phone: txData.phone, // already masked
    source,
    retryOf: txData.retryOf || null,
    timestamp: FieldValue.serverTimestamp(),
    success: true,
  });

  if (invoice?.parentEmail) {
    try {
      const biz = await getBusinessCredentials(businessId);
      if (biz) {
        const BASE_URL = process.env.APP_BASE_URL || 'http://localhost:3001';
        await sendReceiptEmail({
          biz, invoice, amountPaid: paid, receiptNumber: reference,
          referenceLabel: receiptNumber ? undefined : 'Payment reference', // receipt no. not known yet
          receiptUrl: `${BASE_URL}/api/invoices/${txData.invoiceId}/receipt`,
        });
      }
    } catch (mailErr) {
      console.error(`[MpesaPayment] Receipt email failed (non-fatal): ${mailErr.message}`);
    }
  }

  if (txData.ghlInvoiceId) {
    await markGHLInvoicePaid({
      invoiceId: txData.ghlInvoiceId,
      amount: paid,
      receiptNumber: reference,
      locationId: txData.ghlLocationId || null,
    });
  }

  // QuickBooks — idempotent on Intuit's side via requestid, and retried if QB fails.
  // Invoice payments are booked on the invoice's own customer, so they don't
  // need the payer to have typed an email on the pay page.
  if (txData.invoiceId || txData.customerEmail) {
    await syncQB('payment', {
      businessId,
      invoiceId:     txData.invoiceId || null,
      email:         txData.customerEmail,
      name:          txData.customerName || null,
      amount:        paid,
      currency:      'KES',
      receiptNumber: reference,
      lineItems:     [{ description: txData.accountRef || 'Dance Class', amount: paid }],
      paymentMethod: 'M-Pesa',
      markPath:      txData.invoiceId && invoice?.ledgerId
        ? `invoices/${txData.invoiceId}/payments/${invoice.ledgerId}`
        : ref.path,
    });
  }

  console.log(`[MpesaPayment] Recorded ${reference} KES ${paid} via ${source}`);
  return { claimed: true };
}

// Records a failed STK attempt (callback, status query or reconciler).
// Never overrides a success. Returns true if this call changed the status.
// status: 'failed' (M-Pesa said no) or 'timed_out' (no answer after retries).
async function recordStkFailure({ ref, businessId, resultCode = null, resultDesc = null, source, status = 'failed' }) {
  const reason = status === 'timed_out' ? reasonForKey('timed_out') : getFailureReason(resultCode, resultDesc);
  const changed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return false;
    const cur = snap.data();
    if (cur.status === 'success' || cur.status === 'duplicate') return false;
    if (cur.status === status && cur.resultCode === resultCode) return false;
    tx.update(ref, {
      status,
      resultCode,
      resultDesc: resultDesc ? String(resultDesc).slice(0, 300) : null,
      failureReason: reason.key,
      failureLabel: reason.label, // plain-language reason the dashboard shows
      failedBy: source,
      failedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return cur;
  });
  if (!changed) return false;

  await db.collection('users').doc(businessId).collection('audit').add({
    event: status === 'timed_out' ? 'payment_timed_out' : 'payment_failed',
    checkoutRequestId: ref.id,
    resultCode,
    resultDesc: resultDesc || null,
    failureReason: reason.key,
    businessId,
    method: 'mpesa',
    amount: changed.amount,
    phone: changed.phone, // already masked
    source,
    timestamp: FieldValue.serverTimestamp(),
    success: false,
  });
  console.log(`[MpesaPayment] ${ref.id} ${status} via ${source}: ${reason.key} (code ${resultCode ?? '-'})`);
  return true;
}

// C2B confirmation: claims the receipt for a C2B row. False means the same
// receipt was already recorded (usually by the STK flow), so the C2B row must
// not count. Call before writing the C2B transaction.
async function claimC2BReceipt({ businessId, transId, path }) {
  return db.runTransaction(async (tx) => {
    const rRef = receiptRef(transId);
    const snap = await tx.get(rRef);
    if (snap.exists && snap.data().path !== path) return false;
    if (!snap.exists) tx.set(rRef, { businessId, path, source: 'c2b', createdAt: FieldValue.serverTimestamp() });
    return true;
  });
}

module.exports = { claimStkSuccess, claimOnce, recordStkSuccess, recordStkFailure, claimC2BReceipt, stkLedgerKey, receiptRef };
