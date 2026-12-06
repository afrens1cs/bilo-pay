// Daily reconciliation: cross-checks payment records and reports anything that
// doesn't add up. READ-ONLY on payment data: it never "fixes" money records;
// a human decides (see docs/PRODUCTION_RUNBOOK.md §7). Each issue is logged
// with a [RECONCILE] tag, saved in reconciliation_reports (one row per day), and an
// optional summary email goes to RECONCILE_ALERT_EMAIL.

const db = require('../config/db');
const { round2, receiptDocId } = require('../lib/money');

const STALE_PENDING_MINUTES = 15;
const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

// YYYY-MM-DD in Nairobi time. Built from parts: locale formats differ between
// Node/ICU builds (en-CA gave "11/09/2026" on one).
function nairobiDate(d) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// 1. Successful M-Pesa payments for an invoice must have a ledger entry.
//    STK payments are keyed on the attempt (stk_<CheckoutRequestID>); older
//    ones on the receipt number. Payments recorded before the ledger existed
//    (Nov 2026) left only the receipt number on the invoice: accept that, but
//    only when the invoice has no ledger at all.
async function checkMpesaCredited(since, issues) {
  const txns = await db.query(
    `select t.id, t.business_id, t.invoice_id, t.source, t.receipt_number, t.amount, t.paid_amount,
            i.receipt_number as invoice_receipt,
            coalesce((select array_agg(p.id) from invoice_payments p where p.invoice_id = t.invoice_id), '{}') as ledger_ids
       from transactions t join invoices i on i.id = t.invoice_id
      where t.status = 'success' and t.completed_at >= $1 and t.source <> 'c2b'`, [since]);
  for (const tx of txns) {
    const ledger = new Set(tx.ledgerIds);
    if (ledger.has(`stk_${tx.id}`) || ledger.has(`pesapal_${tx.id}`)) continue;
    if (tx.receiptNumber && ledger.has(receiptDocId(tx.receiptNumber))) continue;
    if (tx.receiptNumber && ledger.size === 0 && tx.invoiceReceipt === tx.receiptNumber) continue;
    issues.push({
      type: 'payment_not_credited', severity: 'critical',
      businessId: tx.businessId, invoiceId: tx.invoiceId,
      receiptNumber: tx.receiptNumber || null, amount: tx.paidAmount ?? tx.amount,
      detail: `${tx.source === 'pesapal' ? 'Card (Pesapal)' : 'M-Pesa'} ${tx.receiptNumber || tx.id} succeeded but invoice ${tx.invoiceId} has no ledger entry for it`,
    });
  }
  return txns.length;
}

// 2. An invoice's amountPaid must equal the sum of its ledger. Invoices with no
//    ledger (paid before it existed) are skipped.
async function checkInvoiceTotals(since, issues) {
  const rows = await db.query(
    `select i.id, i.business_id, i.invoice_number, i.amount_paid, sum(p.amount) as ledger_sum, count(*)::int as payments
       from invoices i join invoice_payments p on p.invoice_id = i.id
      where i.updated_at >= $1
      group by i.id`, [since]);
  for (const inv of rows) {
    const sum = round2(Number(inv.ledgerSum || 0));
    const paid = round2(Number(inv.amountPaid || 0));
    if (sum !== paid) {
      issues.push({
        type: 'invoice_total_mismatch', severity: 'critical',
        businessId: inv.businessId, invoiceId: inv.id, invoiceNumber: inv.invoiceNumber || null,
        detail: `${inv.invoiceNumber || inv.id}: amountPaid ${paid} but ledger sums to ${sum} (${inv.payments} payments)`,
      });
    }
  }
  return rows.length;
}

// 3. STK pushes still pending long after the parent should have answered.
async function checkStalePending(since, now, issues) {
  const rows = await db.query(
    "select id, business_id, invoice_id, amount, created_at from transactions where status = 'pending' and source = 'stk_push' and created_at >= $1",
    [since]);
  const cutoff = now.getTime() - STALE_PENDING_MINUTES * 60 * 1000;
  for (const tx of rows) {
    const created = tx.createdAt.getTime();
    if (created > cutoff) continue;
    issues.push({
      type: 'stale_pending', severity: 'warning',
      businessId: tx.businessId, invoiceId: tx.invoiceId || null,
      checkoutRequestId: tx.id, amount: tx.amount,
      detail: `STK ${tx.id} (KES ${tx.amount}) pending since ${tx.createdAt.toISOString()}; no callback received. Check the M-Pesa statement.`,
    });
  }
  return rows.length;
}

// 4. QuickBooks jobs that exhausted their retries.
async function checkQuickBooksQueue(issues) {
  const rows = await db.query("select id, op, business_id, attempts, last_error from qb_sync_queue where status = 'failed'");
  for (const job of rows) {
    issues.push({
      type: 'quickbooks_sync_failed', severity: 'warning', businessId: job.businessId || null,
      jobId: job.id, detail: `QuickBooks ${job.op} gave up after ${job.attempts} tries: ${job.lastError || 'unknown error'}`,
    });
  }
  return rows.length;
}

// 5. School (Acuemevo) payment notifications that gave up, or have been
//    failing for a while (≥ 4 attempts ≈ 50 min). Gave-up entries are reported
//    while they were last touched inside the window; re-queue with
//    `npm run webhooks:retry`.
const DELAYED_ATTEMPTS = 4;
async function checkAcuemevoDeliveries(since, issues) {
  const rows = await db.query("select * from webhook_outbox where status in ('pending', 'failed')");
  for (const w of rows) {
    const what = `${w.event} for invoice ${w.payload?.invoiceNumber || '?'} (receipt ${w.payload?.receiptNumber || '?'})`;
    if (w.status === 'failed' && w.updatedAt && w.updatedAt >= since) {
      issues.push({
        type: 'acuemevo_delivery_failed', severity: 'warning', businessId: w.businessId,
        detail: `Gave up notifying the school system of ${what} after ${w.attempts} attempts (${w.lastError}). Outbox ${w.id}`,
      });
    } else if (w.status === 'pending' && (w.attempts || 0) >= DELAYED_ATTEMPTS) {
      issues.push({
        type: 'acuemevo_delivery_delayed', severity: 'warning', businessId: w.businessId,
        detail: `Still retrying ${what}: ${w.attempts} attempts so far (${w.lastError}). Outbox ${w.id}`,
      });
    }
  }
  return rows.length;
}

async function sendAlert(report) {
  const to = process.env.RECONCILE_ALERT_EMAIL;
  if (!to || report.counts.critical + report.counts.warning === 0) return false;
  const { sendMail } = require('./email');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const rows = report.issues.map((i) => `<tr><td>${esc(i.severity)}</td><td>${esc(i.type)}</td><td>${esc(i.businessId || '')}</td><td>${esc(i.detail)}</td></tr>`).join('');
  await sendMail({
    to,
    subject: `[BiloPay] Reconciliation ${report.date}: ${report.counts.critical} critical, ${report.counts.warning} warnings`,
    html: `<p>Window: ${esc(report.since)} to ${esc(report.ranAt)}</p>
      <table border="1" cellpadding="6" cellspacing="0"><tr><th>Severity</th><th>Type</th><th>Business</th><th>Detail</th></tr>${rows}</table>
      <p>Runbook: docs/PRODUCTION_RUNBOOK.md §7. Fix by re-running the recording path, never by editing amounts by hand.</p>`,
  });
  return true;
}

async function runReconciliation({ now = new Date(), windowHours = 48, alert = true } = {}) {
  const sinceDate = new Date(now.getTime() - windowHours * 3600 * 1000);
  const since = sinceDate;
  const issues = [];

  const checked = {
    mpesaPayments:   await checkMpesaCredited(since, issues),
    invoices:        await checkInvoiceTotals(since, issues),
    pendingStk:      await checkStalePending(since, now, issues),
    qbFailedJobs:    await checkQuickBooksQueue(issues),
    schoolNotices:   await checkAcuemevoDeliveries(since, issues),
  };

  issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  const counts = { critical: 0, warning: 0, info: 0 };
  issues.forEach((i) => { counts[i.severity] += 1; });

  const report = {
    date: nairobiDate(now), ranAt: now.toISOString(), since: sinceDate.toISOString(),
    windowHours, checked, counts, issues, ok: counts.critical === 0 && counts.warning === 0,
  };

  for (const i of issues) console.error(`[RECONCILE] ${i.severity.toUpperCase()} ${i.type} business=${i.businessId || '-'}: ${i.detail}`);
  console.log(`[Reconcile] ${report.date}: ${counts.critical} critical, ${counts.warning} warnings (checked ${JSON.stringify(checked)})`);

  await db.insert('reconciliation_reports',
    { date: report.date, report: db.json(report), ok: report.ok, savedAt: db.NOW },
    { onConflict: 'date', returning: null });

  if (alert) {
    try { report.alerted = await sendAlert(report); } catch (e) {
      console.error(`[Reconcile] Alert email failed: ${e.message}`);
    }
  }
  return report;
}

module.exports = { runReconciliation, STALE_PENDING_MINUTES };
