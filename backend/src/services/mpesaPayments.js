// Single place that records a successful STK Push payment. The Safaricom
// callback, the payment page's status poll (/api/mpesa/query) and the
// stuck-payment reconciler can all learn about the same payment, often within
// milliseconds of each other, so every step here is idempotent or gated by an
// atomic claim:
//
//  - The invoice ledger entry is keyed on the STK attempt (stk_<CheckoutRequestID>),
//    which every path knows, so a payment confirmed by status query (no receipt
//    number yet) and its later callback land on the same entry.
//  - mpesa_receipts (primary key = receipt) makes each M-Pesa receipt count once across STK
//    and C2B (Safaricom can report one STK payment to both).
//  - The transaction flip to `success` runs in a transaction; side effects
//    (audit, receipt email, GHL, QuickBooks) run only for the first caller.

const db = require('../config/db');
const { markInvoicePaid } = require('./invoices');
const { markInvoicePaid: markGHLInvoicePaid } = require('./ghlOAuth');
const { getBusinessCredentials } = require('./daraja');
const { sendReceiptEmail, sendPaymentReceiptEmail } = require('./email');
const { syncQB } = require('./qbSync');
const { getFailureReason, reasonForKey } = require('../lib/mpesaResultCodes');

const { auditEvent } = require('./audit');

const stkLedgerKey = (checkoutRequestId) => `stk_${checkoutRequestId}`;

// Atomically flips an STK transaction to `success`. Returns true only for the
// first caller; later callers (duplicate callback, racing poll) get false.
// A success after `failed`/`timed_out` is accepted: the money did move.
// If C2B recorded the same receipt first, that C2B row becomes `duplicate`
// so the payment is counted once (against the invoice, via STK).
async function claimStkSuccess(txId, { receiptNumber = null, amount, source, businessId = null }) {
  return db.tx(async (c) => {
    const t = await c.one('select * from transactions where id = $1 for update', [txId]);
    if (!t) return false;
    // Lock the receipt's owner row too (if any), so STK and C2B can't both claim it.
    const owner = receiptNumber
      ? await c.one('select * from mpesa_receipts where receipt_number = $1 for update', [receiptNumber])
      : null;
    const index = { receiptNumber, businessId: businessId || t.businessId || null, transactionId: txId, source: 'stk' };

    if (t.status === 'success') {
      // Confirmed earlier by status query: fill in the receipt number now.
      if (receiptNumber && !t.receiptNumber && (!owner || owner.transactionId === txId)) {
        await c.update('transactions', { id: txId }, { receiptNumber }, { returning: null });
        if (!owner) await c.insert('mpesa_receipts', index, { onConflict: 'do nothing', returning: null });
      }
      return false;
    }

    if (owner && owner.transactionId !== txId) {
      if (owner.source !== 'c2b') {
        console.error(`[RECONCILE] Receipt ${receiptNumber} already recorded on ${owner.transactionId}; not recording it again on ${txId}`);
        return false;
      }
      await c.update('transactions', { id: owner.transactionId }, { status: 'duplicate', duplicateOf: txId }, { returning: null });
      await c.update('mpesa_receipts', { receiptNumber }, { transactionId: txId, source: 'stk' }, { returning: null });
    }

    await c.update('transactions', { id: txId }, {
      status:        'success',
      receiptNumber: receiptNumber || null,
      paidAmount:    amount,
      confirmedBy:   source,
      resultCode:    0,
      failureReason: null,
      failureLabel:  null,
      completedAt:   db.NOW,
    }, { returning: null });
    if (receiptNumber && !owner) await c.insert('mpesa_receipts', index, { returning: null });
    return true;
  });
}

// Sets a timestamp column on the transaction the first time only; true for
// that first caller. Used to run a side effect exactly once across handlers.
const ONCE_FIELDS = new Set(['ghlContactSyncedAt']);
async function claimOnce(txId, field) {
  if (!ONCE_FIELDS.has(field)) throw new Error(`claimOnce: unknown field ${field}`);
  const col = db.toSnake(field);
  return !!(await db.one(`update transactions set ${col} = now() where id = $1 and ${col} is null returning id`, [txId]));
}

// Returns { claimed } — false means another handler already recorded it.
// `receiptNumber` may be null when only the status query has confirmed it.
async function recordStkSuccess({ businessId, txData, receiptNumber = null, amount, merchantRequestId = null, source }) {
  const checkoutRequestId = txData.checkoutRequestId || txData.id;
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
  const claimed = await claimStkSuccess(checkoutRequestId, { receiptNumber, amount: paid, source, businessId });
  if (!claimed) {
    if (receiptNumber && invoice?.ledgerId) {
      // Backfill the receipt number on a ledger entry first written by the query.
      await db.query('update invoice_payments set receipt_number = $1 where invoice_id = $2 and id = $3 and receipt_number is null',
        [receiptNumber, txData.invoiceId, invoice.ledgerId]).catch(() => {});
    }
    console.log(`[MpesaPayment] ${reference} already recorded — ${source} skipped side effects`);
    return { claimed: false };
  }

  await auditEvent(businessId, 'payment_success', {
    checkoutRequestId,
    merchantRequestId,
    receiptNumber,
    method: 'mpesa',
    amount: paid,
    phone: txData.phone, // already masked
    source,
    retryOf: txData.retryOf || null,
  }, { success: true });

  // Receipt to the invoice's email, else to the email the payer typed on the
  // payment page. Runs once: only the handler that claimed the payment gets here.
  const receiptTo = invoice?.parentEmail || txData.customerEmail || null;
  if (receiptTo) {
    try {
      const biz = await getBusinessCredentials(businessId);
      if (biz) {
        const BASE_URL = process.env.APP_BASE_URL || 'http://localhost:3001';
        const referenceLabel = receiptNumber ? undefined : 'Payment reference'; // receipt no. not known yet
        if (invoice) {
          await sendReceiptEmail({
            biz, invoice, amountPaid: paid, receiptNumber: reference, referenceLabel, to: receiptTo,
            payerPhone: txData.phone || null, accountRef: txData.accountRef || null,
            receiptUrl: `${BASE_URL}/api/invoices/${txData.invoiceId}/receipt`,
          });
        } else {
          await sendPaymentReceiptEmail({
            biz, to: receiptTo, payerName: txData.customerName || null, amountPaid: paid,
            receiptNumber: reference, referenceLabel, studentName: txData.studentName || null,
            payerPhone: txData.phone || null, accountRef: txData.accountRef || null,
          });
        }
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
      // Where to record the QuickBooks payment id once synced.
      mark:          txData.invoiceId && invoice?.ledgerId
        ? { table: 'invoice_payments', invoiceId: txData.invoiceId, id: invoice.ledgerId }
        : { table: 'transactions', id: checkoutRequestId },
    });
  }

  console.log(`[MpesaPayment] Recorded ${reference} KES ${paid} via ${source}`);
  return { claimed: true };
}

// Records a failed STK attempt (callback, status query or reconciler).
// Never overrides a success. Returns true if this call changed the status.
// status: 'failed' (M-Pesa said no) or 'timed_out' (no answer after retries).
async function recordStkFailure({ txId, businessId, resultCode = null, resultDesc = null, source, status = 'failed' }) {
  const reason = status === 'timed_out' ? reasonForKey('timed_out') : getFailureReason(resultCode, resultDesc);
  const changed = await db.tx(async (c) => {
    const cur = await c.one('select * from transactions where id = $1 for update', [txId]);
    if (!cur) return false;
    if (cur.status === 'success' || cur.status === 'duplicate') return false;
    if (cur.status === status && cur.resultCode === resultCode) return false;
    await c.update('transactions', { id: txId }, {
      status,
      resultCode,
      resultDesc: resultDesc ? String(resultDesc).slice(0, 300) : null,
      failureReason: reason.key,
      failureLabel: reason.label, // plain-language reason the dashboard shows
      failedBy: source,
      failedAt: db.NOW,
    }, { returning: null });
    return cur;
  });
  if (!changed) return false;

  await auditEvent(businessId, status === 'timed_out' ? 'payment_timed_out' : 'payment_failed', {
    checkoutRequestId: txId,
    resultCode,
    resultDesc: resultDesc || null,
    failureReason: reason.key,
    method: 'mpesa',
    amount: changed.amount,
    phone: changed.phone, // already masked
    source,
  }, { success: false });
  console.log(`[MpesaPayment] ${txId} ${status} via ${source}: ${reason.key} (code ${resultCode ?? '-'})`);
  return true;
}

// C2B confirmation: claims the receipt for a C2B row. False means the same
// receipt was already recorded (usually by the STK flow), so the C2B row must
// not count. Call after inserting the C2B transaction row, in the same
// transaction `c`.
async function claimC2BReceipt(c, { businessId, transId }) {
  const row = await c.one(
    `insert into mpesa_receipts (receipt_number, business_id, transaction_id, source)
     values ($1, $2, $1, 'c2b') on conflict (receipt_number) do nothing returning receipt_number`,
    [transId, businessId]);
  if (row) return true;
  const owner = await c.one('select transaction_id from mpesa_receipts where receipt_number = $1', [transId]);
  return owner?.transactionId === transId;
}

module.exports = { claimStkSuccess, claimOnce, recordStkSuccess, recordStkFailure, claimC2BReceipt, stkLedgerKey };
