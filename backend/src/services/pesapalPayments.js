// Pesapal (card / bank) payments in the `transactions` table, next to M-Pesa.
//
// A checkout is recorded as `pending` when it starts (id = Pesapal's
// order_tracking_id), then settled from Pesapal's transaction status when the
// IPN or the browser callback arrives. If the pending row is missing (the
// insert failed, or the order predates this code) the outcome creates it, so a
// completed payment is never left out of the database.

const db = require('../config/db');
const { insertTransaction } = require('../lib/studentName');

// Pesapal status → our row status. null = no final answer yet (INVALID / pending).
// Pesapal codes: 0 INVALID, 1 COMPLETED, 2 FAILED, 3 REVERSED.
function pesapalOutcome(status = {}) {
  const desc = String(status.payment_status_description || '').trim().toUpperCase();
  const code = Number(status.status_code);
  if (desc === 'COMPLETED' || code === 1) return 'success';
  if (desc === 'FAILED' || code === 2) return 'failed';
  if (desc === 'REVERSED' || code === 3) return 'reversed';
  return null;
}

// Business id from a generic merchant reference: gen-<businessId>-<epoch ms>.
// (Invoice references, inv-<invoiceId>-<ms>, resolve through the invoice.)
function businessIdFromMerchantRef(merchantRef) {
  const m = /^gen-(.+)-(\d+)$/.exec(String(merchantRef || ''));
  return m ? m[1] : null;
}

// Last 4 digits only, as the M-Pesa rows store it.
function maskPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4).padStart(12, '*') : null;
}

const receiptOf = (status, trackingId) => `PSP-${status.confirmation_code || trackingId}`;

function providerExtras(status, trackingId, merchantRef) {
  return {
    trackingId,
    merchantRef: merchantRef || null,
    paymentMethod: status.payment_method || null,
    paymentAccount: status.payment_account || null,
    confirmationCode: status.confirmation_code || null,
    statusCode: status.status_code ?? null,
    statusDescription: status.payment_status_description || null,
  };
}

// Called right after Pesapal accepts the order. Idempotent on the tracking id.
async function recordPesapalOrder({ trackingId, merchantRef, businessId, invoiceId, amount, description, parentName, parentEmail, parentPhone, studentName = null }) {
  if (!trackingId) throw new Error('Pesapal order has no order_tracking_id');
  await insertTransaction(db, {
    id: trackingId,
    businessId,
    source: 'pesapal',
    status: 'pending',
    amount: Number(amount),
    currency: 'KES',
    phone: maskPhone(parentPhone),
    merchantRequestId: merchantRef,
    accountRef: String(description || 'Payment').slice(0, 100),
    invoiceId: invoiceId || null,
    customerEmail: parentEmail || null,
    customerName: parentName || null,
    studentName: studentName || null,
    providerData: { trackingId, merchantRef },
  }, { onConflict: 'do nothing', returning: null });
}

async function businessIdFor(c, merchantRef, invoiceId) {
  if (invoiceId) {
    const inv = await c.one('select business_id from invoices where id = $1', [invoiceId]);
    return inv?.businessId || null;
  }
  const id = businessIdFromMerchantRef(merchantRef);
  if (!id) return null;
  const biz = await c.one('select id from businesses where id = $1', [id]);
  return biz?.id || null;
}

// Settles the row from Pesapal's GetTransactionStatus answer. Returns
// { outcome, changed } — changed is true only the first time a final state lands.
async function recordPesapalOutcome({ trackingId, merchantRef, invoiceId, status }) {
  const outcome = pesapalOutcome(status);
  const extras = providerExtras(status, trackingId, merchantRef);

  return db.tx(async (c) => {
    let row = await c.one('select * from transactions where id = $1 for update', [trackingId]);
    if (!row) {
      const businessId = await businessIdFor(c, merchantRef, invoiceId);
      if (!businessId) {
        console.error(`[RECONCILE] Pesapal ${trackingId} (${merchantRef}) has no known business — not recorded`);
        return { outcome, changed: false };
      }
      row = await c.insert('transactions', {
        id: trackingId,
        businessId,
        source: 'pesapal',
        status: 'pending',
        amount: Number(status.amount) || 0,
        currency: status.currency || 'KES',
        merchantRequestId: merchantRef || null,
        invoiceId: invoiceId || null,
        providerData: extras,
      });
      console.warn(`[Pesapal] ${trackingId} had no pending row — created from the status answer`);
    }
    if (row.source !== 'pesapal') {
      console.error(`[RECONCILE] Pesapal tracking id ${trackingId} collides with a ${row.source} transaction — not updated`);
      return { outcome, changed: false };
    }

    const providerData = { ...(row.providerData || {}), ...extras };

    if (outcome === 'success' && row.status !== 'success') {
      await c.update('transactions', { id: trackingId }, {
        status: 'success',
        paidAmount: Number(status.amount),
        currency: status.currency || row.currency || 'KES',
        receiptNumber: receiptOf(status, trackingId),
        resultDesc: status.description || status.payment_status_description || null,
        confirmedBy: 'pesapal',
        completedAt: db.NOW,
        updatedAt: db.NOW,
        providerData,
      }, { returning: null });
      return { outcome, changed: true, row };
    }

    if (outcome === 'failed' && row.status === 'pending') {
      await c.update('transactions', { id: trackingId }, {
        status: 'failed',
        failureReason: 'card_failed',
        failureLabel: status.description || 'Card payment failed',
        resultDesc: status.description || status.payment_status_description || null,
        failedBy: 'pesapal',
        failedAt: db.NOW,
        updatedAt: db.NOW,
        providerData,
      }, { returning: null });
      return { outcome, changed: true };
    }

    if (outcome === 'reversed' && !row.providerData?.reversed) {
      console.error(`[RECONCILE] Pesapal ${trackingId} was REVERSED after status ${row.status} — check the invoice and refunds`);
      await c.update('transactions', { id: trackingId }, {
        updatedAt: db.NOW, providerData: { ...providerData, reversed: true },
      }, { returning: null });
      return { outcome, changed: true };
    }

    // No final answer yet, or already settled: keep the latest status details.
    await c.update('transactions', { id: trackingId }, { updatedAt: db.NOW, providerData }, { returning: null });
    return { outcome, changed: false };
  });
}

module.exports = { recordPesapalOrder, recordPesapalOutcome, pesapalOutcome, businessIdFromMerchantRef, maskPhone };
