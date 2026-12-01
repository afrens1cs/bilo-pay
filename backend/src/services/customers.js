// Customers are derived from invoices: one per business per contact (email,
// else phone). Totals are recomputed from the customer's invoices rather than
// incremented, so running an update twice (or out of order) is harmless.

const crypto = require('crypto');
const db = require('../config/db');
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

const millis = (v) => (v ? new Date(v).getTime() || 0 : 0);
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

// Creates the customer row an invoice points at (invoices.customer_id is a
// foreign key). Call inside the invoice's transaction; totals come later.
async function ensureCustomer(c, businessId, customerId, invoice = {}) {
  if (!businessId || !customerId) return;
  await c.query(`insert into customers (business_id, id, name, email, phone) values ($1, $2, $3, $4, $5)
                 on conflict do nothing`,
  [businessId, customerId, invoice.parentName || null, invoice.parentEmail || null, invoice.parentPhone || null]);
}

const getCustomer = (businessId, id) =>
  db.one('select * from customers where business_id = $1 and id = $2', [businessId, id]);

const invoicesOf = (businessId, customerId) => db.query(
  'select * from invoices where business_id = $1 and customer_id = $2 order by created_at desc limit $3',
  [businessId, customerId, MAX_INVOICES]);

// Recompute a customer's totals and contact details from their invoices.
async function recomputeCustomer(businessId, customerId) {
  if (!businessId || !customerId) return null;
  const invoices = await invoicesOf(businessId, customerId);
  if (!invoices.length) {
    // Every invoice was deleted: keep the record (opt-outs live on it) but zero it.
    await db.update('customers', { businessId, id: customerId }, summarizeCustomer([]), { returning: null });
    return null;
  }
  const latest = invoices[0];
  const summary = summarizeCustomer(invoices);
  await db.insert('customers', {
    businessId, id: customerId,
    name: latest.parentName || null,
    email: latest.parentEmail || null,
    phone: latest.parentPhone || null,
    ...summary,
  }, { onConflict: ['businessId', 'id'], returning: null });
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
  const c = await getCustomer(businessId, customerId);
  if (!c) return null;
  const invoices = await invoicesOf(businessId, customerId);
  const ids = invoices.slice(0, 100).map((i) => i.id);
  const ledger = ids.length ? await db.query(
    `select p.*, i.invoice_number from invoice_payments p join invoices i on i.id = p.invoice_id
     where p.invoice_id = any($1) and p.amount > 0 order by p.created_at desc`, [ids]) : [];
  const payments = ledger.map((p) => ({
    invoiceId: p.invoiceId, invoiceNumber: p.invoiceNumber, amount: Number(p.amount),
    receiptNumber: p.receiptNumber || null, method: p.method || null, at: p.createdAt || null,
  }));
  return {
    customer: c,
    invoices: invoices.map((i) => ({
      id: i.id, invoiceNumber: i.invoiceNumber, status: i.status, reference: i.reference || null,
      amountDue: Number(i.amountDue || 0), amountPaid: Number(i.amountPaid || 0), balance: balanceOf(i),
      dueDate: toYmd(i.dueDate), issueDate: i.issueDate || toYmd(i.createdAt),
    })),
    payments,
  };
}

module.exports = { customerKey, customerIdFor, ensureCustomer, getCustomer, summarizeCustomer, recomputeCustomer, touchCustomer, getCustomerDetail };
