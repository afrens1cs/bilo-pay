// QuickBooks catch-up: after a school connects QuickBooks, push everything that
// happened before (invoices, credit notes, family-credit use, payments) in
// date order, so QuickBooks ends up matching BiloPay.
//
// Safe to re-run: invoices/credit notes are skipped once they have a QB id,
// payments once their ledger entry (or transaction) has qb_synced_at set, and
// every create carries an Intuit requestid. A failure stops only that
// invoice's remaining steps; re-running picks up where it stopped.

const db = require('../config/db');
const { runQBOp, errText } = require('./qbSync');

const METHOD_LABEL = { mpesa: 'M-Pesa', pesapal: 'Card/Bank Transfer (Pesapal)' };
const millis = (ts) => (ts ? new Date(ts).getTime() || 0 : 0);
const groupBy = (rows, key) => rows.reduce((m, r) => m.set(r[key], [...(m.get(r[key]) || []), r]), new Map());

async function isConnected(businessId) {
  return !!(await db.one('select 1 as ok from quickbooks_tokens where business_id = $1', [businessId]));
}

// Returns [{ group, op, args, label, at }] in the order they must run.
async function planBackfill(businessId) {
  const steps = [];
  const [invoices, ledgerRows, cnRows, pendingCredit] = await Promise.all([
    db.query('select * from invoices where business_id = $1 order by created_at', [businessId]),
    db.query(`select p.* from invoice_payments p join invoices i on i.id = p.invoice_id
               where i.business_id = $1 order by p.created_at`, [businessId]),
    db.query('select * from credit_notes where business_id = $1 order by created_at', [businessId]),
    db.query(`select distinct a.invoice_id from invoice_credit_applications a join invoices i on i.id = a.invoice_id
               where i.business_id = $1 and a.qb_payment_id is null`, [businessId]),
  ]);
  const ledgerByInvoice = groupBy(ledgerRows, 'invoiceId');
  const cnByInvoice = groupBy(cnRows, 'invoiceId');
  const creditPending = new Set(pendingCredit.map((r) => r.invoiceId));

  for (const inv of invoices) {
    const group = inv.invoiceNumber || inv.id;
    if (!inv.parentEmail) continue; // nothing to bill in QB

    const ledger = ledgerByInvoice.get(inv.id) || [];
    const creditNotes = cnByInvoice.get(inv.id) || [];
    const legacyPaid = ledger.length === 0 && Number(inv.amountPaid) > 0 && inv.receiptNumber;
    const hasHistory = ledger.length > 0 || creditNotes.length > 0 || legacyPaid;

    // An unpaid invoice that was cancelled and never reached QB stays out of it.
    if (inv.status === 'cancelled' && !hasHistory && !inv.qbInvoiceId) continue;

    if (!inv.qbInvoiceId) {
      steps.push({ group, op: 'create', args: { invoiceId: inv.id }, label: `Invoice ${group} (KES ${inv.totalAmount ?? inv.amountDue})`, at: millis(inv.createdAt) });
    }
    if (creditPending.has(inv.id)) {
      steps.push({ group, op: 'applyCredit', args: { invoiceId: inv.id }, label: `Family credit applied to ${group}`, at: millis(inv.createdAt) });
    }

    const events = [];
    for (const cn of creditNotes) {
      const done = cn.qbCreditMemoId
        && (!(cn.applied > 0) || cn.qbApplicationId)
        && (!(cn.excessTreatment === 'refund' && cn.excess > 0) || cn.qbRefundReceiptId);
      if (!done) events.push({ group, op: 'creditNote', args: { creditNoteId: cn.id }, label: `Credit note ${cn.creditNoteNumber} on ${group} (KES ${cn.amount})`, at: millis(cn.createdAt) });
    }
    for (const p of ledger) {
      if (p.qbSyncedAt) continue;
      events.push({
        group, op: 'payment', at: millis(p.createdAt),
        label: `Payment ${p.receiptNumber} on ${group} (KES ${p.amount})`,
        args: {
          businessId, invoiceId: inv.id, email: inv.parentEmail, name: inv.parentName || null,
          amount: p.amount, currency: inv.currency || 'KES', receiptNumber: p.receiptNumber,
          paymentMethod: METHOD_LABEL[p.method] || 'M-Pesa', mark: { table: 'invoice_payments', invoiceId: inv.id, id: p.id },
        },
      });
    }
    if (legacyPaid && !inv.qbSyncedAt) {
      // Paid before the ledger existed: one payment for the amount on record.
      events.push({
        group, op: 'payment', at: millis(inv.paidAt) || millis(inv.updatedAt),
        label: `Payment ${inv.receiptNumber} on ${group} (KES ${inv.amountPaid}, recorded before the ledger)`,
        args: {
          businessId, invoiceId: inv.id, email: inv.parentEmail, name: inv.parentName || null,
          amount: Number(inv.amountPaid), currency: inv.currency || 'KES', receiptNumber: inv.receiptNumber,
          paymentMethod: 'M-Pesa', mark: { table: 'invoices', id: inv.id },
        },
      });
    }
    events.sort((a, b) => a.at - b.at).forEach((e) => steps.push(e));
  }

  // M-Pesa and card payments not tied to an invoice → Sales Receipts.
  const txns = await db.query(
    "select * from transactions where business_id = $1 and status = 'success' and invoice_id is null", [businessId]);
  txns
    .filter((t) => !t.invoiceId && t.customerEmail && t.receiptNumber && !t.qbSyncedAt)
    .sort((a, b) => millis(a.completedAt) - millis(b.completedAt))
    .forEach((t) => steps.push({
      group: `receipt ${t.receiptNumber}`, op: 'payment', at: millis(t.completedAt),
      label: `Sales receipt ${t.receiptNumber} (KES ${t.paidAmount ?? t.amount}, no invoice)`,
      args: {
        businessId, invoiceId: null, email: t.customerEmail, name: t.customerName || null,
        amount: t.paidAmount ?? t.amount, currency: t.currency || 'KES', receiptNumber: t.receiptNumber,
        lineItems: [{ description: t.accountRef || 'Payment', amount: t.paidAmount ?? t.amount }],
        paymentMethod: { pesapal: 'Card/Bank Transfer (Pesapal)', stripe: 'Card (Stripe)' }[t.source] || 'M-Pesa',
        mark: { table: 'transactions', id: t.id },
      },
    }));

  return steps;
}

// apply=false → plan only (dry run). Returns { steps, done, failed, skipped }.
async function runBackfill(businessId, { apply = false, log = console.log } = {}) {
  if (!businessId) throw new Error('businessId is required');
  if (!(await isConnected(businessId))) {
    throw new Error(`Business ${businessId} has not connected QuickBooks — connect it on the dashboard first`);
  }
  const steps = await planBackfill(businessId);
  const result = { steps: steps.length, done: 0, failed: [], skipped: 0 };
  if (!apply) {
    steps.forEach((s, i) => log(`  ${String(i + 1).padStart(3)}. [${s.op}] ${s.label}`));
    return result;
  }

  const brokenGroups = new Set();
  for (const s of steps) {
    if (brokenGroups.has(s.group)) { result.skipped += 1; continue; }
    try {
      await runQBOp(s.op, s.args);
      result.done += 1;
      log(`  ✓ ${s.label}`);
    } catch (e) {
      brokenGroups.add(s.group);
      result.failed.push({ op: s.op, label: s.label, error: errText(e) });
      log(`  ✗ ${s.label}: ${errText(e)}`);
    }
  }
  return result;
}

module.exports = { planBackfill, runBackfill };
