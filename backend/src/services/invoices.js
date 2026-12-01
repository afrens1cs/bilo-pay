const db = require('../config/db');
const webhookOutbox = require('./webhookOutbox');
const { applyPayment, paymentRules, checkPaymentAmount, receiptDocId } = require('../lib/money');
const { customerIdFor, ensureCustomer, touchCustomer } = require('./customers');

// Next BH-YYYY-NNNN for a business. Takes the counter inside the caller's
// transaction, so a failed insert doesn't burn a number.
async function generateInvoiceNumber(c, businessId) {
  const { n } = await c.one("select next_counter($1, 'invoice') as n", [businessId]);
  return `BH-${new Date().getFullYear()}-${String(n).padStart(4, '0')}`;
}

async function createInvoice({ businessId, payload }) {
  const invoice = {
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

    paidAt:    null,
  };

  invoice.customerId = customerIdFor(businessId, invoice);

  // `docId` lets callers that must be idempotent (CSV import, recurring runs)
  // pick the id; the insert then fails (unique violation) instead of writing a second copy.
  const row = await db.tx(async (c) => {
    await ensureCustomer(c, businessId, invoice.customerId, invoice);
    const invoiceNumber = await generateInvoiceNumber(c, businessId);
    return c.insert('invoices', {
      ...(payload.docId ? { id: payload.docId } : {}),
      ...invoice,
      invoiceNumber,
      students: db.json(invoice.students),
      lineItems: db.json(invoice.lineItems),
    });
  });
  console.log(`[Invoice] Created ${row.invoiceNumber} — ${businessId}`);
  touchCustomer(row);
  return row;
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
  const ledgerId = receiptDocId(ledgerKey || receiptNumber);
  const altIds = altKeys.filter(Boolean).map(receiptDocId).filter((k) => k !== ledgerId);
  const amount = Number(amountPaid);

  const result = await db.tx(async (c) => {
    // Row lock: concurrent payments on one invoice apply one after the other.
    const data = await c.one('select * from invoices where id = $1 for update', [invoiceId]);
    if (!data) throw new Error(`Invoice ${invoiceId} not found`);

    const seen = await c.one('select id from invoice_payments where invoice_id = $1 and id = any($2) limit 1',
      [invoiceId, [ledgerId, ...altIds]]);
    if (seen) return { duplicate: true, data, ledgerId: seen.id };

    const next = applyPayment(data, amount);
    await c.update('invoices', { id: invoiceId }, {
      amountPaid:    next.amountPaid,
      status:        next.status,
      ...(receiptNumber ? { receiptNumber } : {}),
      paidAt:        next.fullyPaid ? db.NOW : null,
      lastPaymentAt: db.NOW,
    }, { returning: null });
    await c.insert('invoice_payments', {
      invoiceId,
      id: ledgerId,
      receiptNumber,
      amount,
      method,
      amountPaidAfter: next.amountPaid,
      statusAfter:     next.status,
    }, { returning: null });

    // Payment notification for the school's system, committed atomically with
    // the payment so it can't be lost (delivered + retried by webhookOutbox).
    let outboxId = null;
    if (data.acuemevoRef) {
      outboxId = webhookOutbox.outboxId(invoiceId, ledgerId);
      await webhookOutbox.enqueue(c, outboxId, {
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
      });
    }
    return { duplicate: false, data, next, outboxId, ledgerId };
  });

  const { data } = result;
  if (result.duplicate) {
    console.warn(`[Invoice] Duplicate payment ignored: ${result.ledgerId} already recorded on ${data.invoiceNumber}`);
    return { ...data, duplicate: true, ledgerId: result.ledgerId };
  }

  const { next } = result;

  // First delivery attempt now; failures are retried by the cron.
  if (result.outboxId) webhookOutbox.kick(result.outboxId);
  touchCustomer(data);

  return { ...data, amountPaid: next.amountPaid, status: next.status, receiptNumber: receiptNumber || data.receiptNumber || null, duplicate: false, ledgerId: result.ledgerId };
}

async function getInvoice(invoiceId) {
  return db.one('select * from invoices where id = $1', [invoiceId]);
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
  if (updates.lineItems) updates.lineItems = db.json(updates.lineItems);
  if (updates.students) updates.students = db.json(updates.students);

  const { before, after } = await db.tx(async (c) => {
    const b = await c.one('select * from invoices where id = $1 for update', [invoiceId]);
    if (!b) throw new Error(`Invoice ${invoiceId} not found`);
    // A changed email/phone can move the invoice to another customer.
    if ('parentEmail' in updates || 'parentPhone' in updates) {
      updates.customerId = customerIdFor(b.businessId, { ...b, ...fields });
      await ensureCustomer(c, b.businessId, updates.customerId, { ...b, ...fields });
    }
    return { before: b, after: await c.update('invoices', { id: invoiceId }, updates) };
  });
  touchCustomer(after);
  if (before.customerId && before.customerId !== after.customerId) touchCustomer(before);
  return after;
}

async function deleteInvoice(invoiceId) {
  const before = await db.one('delete from invoices where id = $1 returning *', [invoiceId]);
  if (before) touchCustomer(before);
}

module.exports = { createInvoice, updateInvoice, deleteInvoice, markInvoicePaid, getInvoice, paymentRules, checkPaymentAmount };
