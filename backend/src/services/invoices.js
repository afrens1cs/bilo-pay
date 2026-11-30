const { db } = require('../config/firebase');
const { FieldValue } = require('firebase-admin/firestore');
const webhookOutbox = require('./webhookOutbox');
const { applyPayment, paymentRules, checkPaymentAmount, receiptDocId } = require('../lib/money');
const { customerIdFor, touchCustomer } = require('./customers');

async function generateInvoiceNumber(businessId) {
  const counterRef = db.collection('invoice_counters').doc(businessId);
  const num = await db.runTransaction(async (tx) => {
    const snap = await tx.get(counterRef);
    const next = (snap.exists ? snap.data().count : 0) + 1;
    tx.set(counterRef, { count: next }, { merge: true });
    return next;
  });
  const year = new Date().getFullYear();
  return `BH-${year}-${String(num).padStart(4, '0')}`;
}

async function createInvoice({ businessId, payload }) {
  const invoiceNumber = await generateInvoiceNumber(businessId);

  const invoice = {
    invoiceNumber,
    businessId,
    status: 'sent',

    // Acuemevo reference — sent back on payment confirmation
    acuemevoRef: payload.acuemevoRef || null,

    // Customer
    parentName:  payload.parentName,
    parentEmail: payload.parentEmail,
    parentPhone: payload.parentPhone || null,

    // Students
    students: payload.students || [],

    // Financials
    lineItems:            payload.lineItems || [],
    totalAmount:          Number(payload.totalAmount),
    amountDue:            Number(payload.amountDue ?? payload.totalAmount),
    amountPaid:           0,
    discountApplied:      Number(payload.discountApplied || 0),
    currency:             payload.currency || 'KES',

    // Payment rules
    partialPaymentAllowed: payload.partialPaymentAllowed ?? false,
    minimumPayment:        payload.minimumPayment ? Number(payload.minimumPayment) : null,

    // Meta
    reference:   payload.reference || null,          // the "For" line, e.g. "Term 1 fees"
    issueDate:   payload.issueDate || null,          // 'YYYY-MM-DD'; null = createdAt
    source:      payload.source || null,             // 'dashboard' | 'csv' | 'recurring' | null (API)
    ...(payload.importId ? { importId: payload.importId } : {}),
    ...(payload.recurringId ? { recurringId: payload.recurringId, recurringRunDate: payload.recurringRunDate || null } : {}),
    dueDate:     payload.dueDate || null,
    invoiceType: payload.invoiceType || 'term_fee',
    ...(payload.relatedInvoiceId ? { relatedInvoiceId: payload.relatedInvoiceId, relatedInvoiceNumber: payload.relatedInvoiceNumber || null } : {}),

    // Timestamps
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    paidAt:    null,
  };

  invoice.customerId = customerIdFor(businessId, invoice);

  // `docId` lets callers that must be idempotent (CSV import, recurring runs)
  // pick the id; create() then fails instead of writing a second copy.
  const ref = payload.docId ? db.collection('invoices').doc(payload.docId) : db.collection('invoices').doc();
  await ref.create(invoice);
  console.log(`[Invoice] Created ${invoiceNumber} — ${businessId}`);
  touchCustomer({ businessId, customerId: invoice.customerId });
  return { id: ref.id, ...invoice };
}

// Records one payment against an invoice. Idempotent: each receipt number is
// written once to the invoice's append-only `payments` ledger inside the same
// transaction that bumps amountPaid, so a duplicate Safaricom/Pesapal callback
// (or the callback racing the status poll) can never count a payment twice.
// Returns the updated invoice; `duplicate: true` means this receipt was already
// recorded and nothing changed — callers must then skip receipts/QB/etc.
// `ledgerKey` overrides the dedupe key when the provider's stable id differs
// from the receipt shown to the customer (e.g. Pesapal's order tracking id).
// `altKeys` are other ledger ids the same payment may already be recorded
// under (M-Pesa STK: entries written before the per-attempt key existed were
// keyed on the receipt number), so it is never counted twice across that change.
// `receiptNumber` may be null (STK confirmed by status query; the receipt
// number arrives later with the callback and is backfilled).
async function markInvoicePaid({ invoiceId, amountPaid, receiptNumber, method = null, ledgerKey = null, altKeys = [] }) {
  const ref    = db.collection('invoices').doc(invoiceId);
  const payRef = ref.collection('payments').doc(receiptDocId(ledgerKey || receiptNumber));
  const altRefs = altKeys.filter(Boolean).map((k) => ref.collection('payments').doc(receiptDocId(k))).filter((r) => r.id !== payRef.id);
  const amount = Number(amountPaid);

  const result = await db.runTransaction(async (tx) => {
    const [snap, paySnap, ...altSnaps] = await Promise.all([tx.get(ref), tx.get(payRef), ...altRefs.map((r) => tx.get(r))]);
    if (!snap.exists) throw new Error(`Invoice ${invoiceId} not found`);
    const data = snap.data();

    if (paySnap.exists) return { duplicate: true, data, ledgerId: payRef.id };
    const alt = altSnaps.find((a) => a.exists);
    if (alt) return { duplicate: true, data, ledgerId: alt.id };

    const next = applyPayment(data, amount);
    tx.update(ref, {
      amountPaid:    next.amountPaid,
      status:        next.status,
      ...(receiptNumber ? { receiptNumber } : {}),
      paidAt:        next.fullyPaid ? FieldValue.serverTimestamp() : null,
      lastPaymentAt: FieldValue.serverTimestamp(),
      updatedAt:     FieldValue.serverTimestamp(),
    });
    tx.create(payRef, {
      receiptNumber,
      amount,
      method,
      amountPaidAfter: next.amountPaid,
      statusAfter:     next.status,
      createdAt:       FieldValue.serverTimestamp(),
    });

    // Payment notification for the school's system, committed atomically with
    // the payment so it can't be lost (delivered + retried by webhookOutbox).
    let outboxId = null;
    if (data.acuemevoRef) {
      outboxId = webhookOutbox.outboxId(invoiceId, payRef.id);
      tx.set(webhookOutbox.outboxRef(outboxId), webhookOutbox.newEntry({
        businessId: data.businessId,
        event: next.fullyPaid ? 'invoice.paid' : 'invoice.partial',
        payload: {
          acuemevoRef:     data.acuemevoRef,
          invoiceId,
          invoiceNumber:   data.invoiceNumber,
          businessId:      data.businessId,
          status:          next.status,
          amountPaid:      amount,                      // this payment
          amountPaidTotal: next.amountPaid,             // cumulative
          amountDue:       data.amountDue,
          balance:         next.balance,
          currency:        data.currency || 'KES',
          receiptNumber,
          parentName:      data.parentName || null,
          parentEmail:     data.parentEmail || null,
          paidAt:          new Date().toISOString(),
        },
      }));
    }
    return { duplicate: false, data, next, outboxId, ledgerId: payRef.id };
  });

  const { data, ledgerId } = result;
  if (result.duplicate) {
    console.warn(`[Invoice] Duplicate payment ignored: ${ledgerId} already recorded on ${data.invoiceNumber}`);
    return { id: invoiceId, ...data, duplicate: true, ledgerId };
  }

  const { next } = result;

  // First delivery attempt now; failures are retried by the cron.
  if (result.outboxId) webhookOutbox.kick(result.outboxId);
  touchCustomer(data);

  return { id: invoiceId, ...data, amountPaid: next.amountPaid, status: next.status, receiptNumber: receiptNumber || data.receiptNumber || null, duplicate: false, ledgerId };
}

async function getInvoice(invoiceId) {
  const snap = await db.collection('invoices').doc(invoiceId).get();
  if (!snap.exists) return null;
  return { id: snap.id, ...snap.data() };
}

async function updateInvoice(invoiceId, fields) {
  const allowed = [
    'parentName', 'parentEmail', 'parentPhone',
    'students', 'lineItems', 'dueDate', 'reference', 'issueDate',
    'partialPaymentAllowed', 'minimumPayment', 'discountApplied',
  ];
  const updates = {};
  allowed.forEach((k) => { if (k in fields) updates[k] = fields[k]; });

  if (updates.lineItems) {
    const total    = updates.lineItems.reduce((s, i) => s + Number(i.amount), 0);
    const discount = Number(updates.discountApplied ?? fields._currentDiscount ?? 0);
    const credits  = Number(fields._currentCredits || 0); // credit notes + family credit already on it
    updates.totalAmount = total;
    updates.amountDue   = Math.max(0, total - discount - credits);
  }

  updates.updatedAt = FieldValue.serverTimestamp();
  const ref = db.collection('invoices').doc(invoiceId);
  // A changed email/phone can move the invoice to another customer.
  if ('parentEmail' in updates || 'parentPhone' in updates) {
    const before = (await ref.get()).data() || {};
    const after = { ...before, ...updates };
    updates.customerId = customerIdFor(before.businessId, after);
    await ref.update(updates);
    touchCustomer({ businessId: before.businessId, customerId: updates.customerId });
    if (before.customerId && before.customerId !== updates.customerId) touchCustomer(before);
    return { id: invoiceId, ...updates };
  }
  await ref.update(updates);
  return { id: invoiceId, ...updates };
}

async function deleteInvoice(invoiceId) {
  const ref = db.collection('invoices').doc(invoiceId);
  const before = (await ref.get()).data();
  await ref.delete();
  if (before) touchCustomer(before);
}

module.exports = { createInvoice, updateInvoice, deleteInvoice, markInvoicePaid, getInvoice, paymentRules, checkPaymentAmount };
