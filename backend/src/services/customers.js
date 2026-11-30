// Customers are derived from invoices: one per business per contact (email,
// else phone). Totals are recomputed from the customer's invoices rather than
// incremented, so running an update twice (or out of order) is harmless.

const crypto = require('crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { nairobiYmd, toYmd } = require('../lib/dates');

const MAX_INVOICES = 500;

// The contact a customer is keyed on: email, else phone. Null if neither.
function customerKey(invoice) {
  const email = String(invoice.parentEmail || '').trim().toLowerCase();
  if (email) return `e:${email}`;
  const phone = String(invoice.parentPhone || '').replace(/\D/g, '');
  return phone ? `p:${phone}` : null;
}

// Stable, opaque id (no email or phone in the document path).
function customerIdFor(businessId, invoice) {
  const key = customerKey(invoice);
  if (!key) return null;
  return crypto.createHash('sha256').update(`${businessId}|${key}`).digest('hex').slice(0, 24);
}

const customerRef = (businessId, id) => db.collection('users').doc(businessId).collection('customers').doc(id);

const millis = (v) => (v?.toMillis ? v.toMillis() : v ? new Date(v).getTime() || 0 : 0);
const balanceOf = (i) => Math.max(0, Number(i.amountDue || 0) - Number(i.amountPaid || 0));
const isOpen = (i) => !['paid', 'cancelled'].includes(i.status) && balanceOf(i) > 0;

// Pure: totals for one customer from their invoices.
function summarizeCustomer(invoices, today = nairobiYmd()) {
  let totalInvoiced = 0, totalPaid = 0, outstanding = 0, overdueCount = 0, openCount = 0;
  let lastPaymentMs = 0, lastInvoiceMs = 0;
  for (const i of invoices) {
    if (i.status !== 'cancelled') totalInvoiced += Number(i.amountDue || 0);
    totalPaid += Number(i.amountPaid || 0);
    if (isOpen(i)) {
      openCount++;
      outstanding += balanceOf(i);
      const due = toYmd(i.dueDate);
      if (due && due < today) overdueCount++;
    }
    lastPaymentMs = Math.max(lastPaymentMs, millis(i.lastPaymentAt), Number(i.amountPaid) > 0 ? millis(i.paidAt) : 0);
    lastInvoiceMs = Math.max(lastInvoiceMs, millis(i.createdAt));
  }
  return {
    invoiceCount: invoices.length, openCount, overdueCount,
    totalInvoiced, totalPaid, outstanding,
    lastPaymentAt: lastPaymentMs ? new Date(lastPaymentMs) : null,
    lastInvoiceAt: lastInvoiceMs ? new Date(lastInvoiceMs) : null,
  };
}

// Recompute a customer's totals and contact details from their invoices.
async function recomputeCustomer(businessId, customerId) {
  if (!businessId || !customerId) return null;
  const snap = await db.collection('invoices')
    .where('businessId', '==', businessId).where('customerId', '==', customerId)
    .limit(MAX_INVOICES).get();
  const ref = customerRef(businessId, customerId);
  if (snap.empty) {
    // Every invoice was deleted: keep the record (opt-outs live on it) but zero it.
    await ref.set({ ...summarizeCustomer([]), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return null;
  }
  const invoices = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const latest = invoices.reduce((a, b) => (millis(b.createdAt) >= millis(a.createdAt) ? b : a));
  const summary = summarizeCustomer(invoices);
  const existing = await ref.get();
  await ref.set({
    name: latest.parentName || null,
    email: latest.parentEmail || null,
    phone: latest.parentPhone || null,
    ...summary,
    updatedAt: FieldValue.serverTimestamp(),
    ...(existing.exists ? {} : { createdAt: FieldValue.serverTimestamp(), emailOptOut: false, smsOptOut: false }),
  }, { merge: true });
  return summary;
}

// Fire-and-forget refresh after an invoice changes. Never throws.
function touchCustomer(invoice) {
  if (!invoice?.businessId || !invoice?.customerId) return Promise.resolve();
  return recomputeCustomer(invoice.businessId, invoice.customerId)
    .catch((e) => console.error(`[Customers] Recompute failed for ${invoice.customerId}: ${e.message}`));
}

// Invoices and payment history for the customer detail view.
async function getCustomerDetail(businessId, customerId) {
  const cSnap = await customerRef(businessId, customerId).get();
  if (!cSnap.exists) return null;
  const snap = await db.collection('invoices')
    .where('businessId', '==', businessId).where('customerId', '==', customerId)
    .limit(MAX_INVOICES).get();
  const invoices = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => millis(b.createdAt) - millis(a.createdAt));
  const ledgers = await Promise.all(invoices.slice(0, 100).map((inv) =>
    db.collection('invoices').doc(inv.id).collection('payments').get()
      .then((s) => s.docs.map((p) => ({ id: p.id, invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, ...p.data() })))));
  const payments = ledgers.flat()
    .filter((p) => Number(p.amount) > 0)
    .map((p) => ({
      invoiceId: p.invoiceId, invoiceNumber: p.invoiceNumber, amount: Number(p.amount),
      receiptNumber: p.receiptNumber || null, method: p.method || null, at: p.createdAt?.toDate?.() || null,
    }))
    .sort((a, b) => (b.at?.getTime() || 0) - (a.at?.getTime() || 0));
  const c = cSnap.data();
  return {
    customer: { id: customerId, ...c, lastPaymentAt: c.lastPaymentAt?.toDate?.() || null, lastInvoiceAt: c.lastInvoiceAt?.toDate?.() || null },
    invoices: invoices.map((i) => ({
      id: i.id, invoiceNumber: i.invoiceNumber, status: i.status, reference: i.reference || null,
      amountDue: Number(i.amountDue || 0), amountPaid: Number(i.amountPaid || 0), balance: balanceOf(i),
      dueDate: toYmd(i.dueDate), issueDate: i.issueDate || toYmd(i.createdAt),
    })),
    payments,
  };
}

module.exports = { customerKey, customerIdFor, customerRef, summarizeCustomer, recomputeCustomer, touchCustomer, getCustomerDetail };
