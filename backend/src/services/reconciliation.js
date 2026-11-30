// Daily reconciliation: cross-checks payment records and reports anything that
// doesn't add up. READ-ONLY on payment data: it never "fixes" money records;
// a human decides (see docs/PRODUCTION_RUNBOOK.md §7). Each issue is logged
// with a [RECONCILE] tag, saved in reconciliation_reports/{date}, and an
// optional summary email goes to RECONCILE_ALERT_EMAIL.

const { Timestamp, FieldValue } = require('firebase-admin/firestore');
const { db } = require('../config/firebase');
const { round2, receiptDocId } = require('../lib/money');

const STALE_PENDING_MINUTES = 15;
const SEVERITY_ORDER = { critical: 0, warning: 1, info: 2 };

// YYYY-MM-DD in Nairobi time. Built from parts: locale formats differ between
// Node/ICU builds (en-CA gave "11/09/2026" on one), and a "/" in a Firestore
// doc id silently creates a nested path.
function nairobiDate(d) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// Payments recorded before the ledger existed (Nov 2026) left no ledger entry,
// only the receipt number on the invoice itself. Accept that, but only when
// the invoice has no ledger at all — once it has one, every payment must be in it.
async function isLegacyCredited(invRef, receiptNumber) {
  const [inv, anyLedger] = await Promise.all([invRef.get(), invRef.collection('payments').limit(1).get()]);
  return inv.exists && anyLedger.empty && inv.data().receiptNumber === receiptNumber;
}

// 1. Successful M-Pesa payments for an invoice must have a ledger entry.
async function checkMpesaCredited(since, issues) {
  const snap = await db.collectionGroup('transactions')
    .where('status', '==', 'success').where('completedAt', '>=', since).get();
  let checked = 0;
  for (const d of snap.docs) {
    const tx = d.data();
    if (!tx.invoiceId || tx.source === 'c2b') continue;
    checked += 1;
    const invRef = db.collection('invoices').doc(tx.invoiceId);
    // STK payments are keyed on the attempt (stk_<CheckoutRequestID>); older
    // ones on the receipt number.
    let ledger = await invRef.collection('payments').doc(`stk_${d.id}`).get();
    if (!ledger.exists && tx.receiptNumber) ledger = await invRef.collection('payments').doc(receiptDocId(tx.receiptNumber)).get();
    if (!ledger.exists && tx.receiptNumber && await isLegacyCredited(invRef, tx.receiptNumber)) continue;
    if (!ledger.exists) {
      issues.push({
        type: 'payment_not_credited', severity: 'critical',
        businessId: tx.businessId || d.ref.parent.parent.id, invoiceId: tx.invoiceId,
        receiptNumber: tx.receiptNumber || null, amount: tx.paidAmount ?? tx.amount,
        detail: `M-Pesa ${tx.receiptNumber || d.id} succeeded but invoice ${tx.invoiceId} has no ledger entry for it`,
      });
    }
  }
  return checked;
}

// 2. An invoice's amountPaid must equal the sum of its ledger.
async function checkInvoiceTotals(since, issues) {
  const snap = await db.collection('invoices').where('updatedAt', '>=', since).get();
  let checked = 0;
  for (const d of snap.docs) {
    const inv = d.data();
    const ledger = await d.ref.collection('payments').get();
    if (ledger.empty) continue; // invoices paid before the ledger existed
    checked += 1;
    const sum = round2(ledger.docs.reduce((s, p) => s + Number(p.data().amount || 0), 0));
    const paid = round2(Number(inv.amountPaid || 0));
    if (sum !== paid) {
      issues.push({
        type: 'invoice_total_mismatch', severity: 'critical',
        businessId: inv.businessId, invoiceId: d.id, invoiceNumber: inv.invoiceNumber || null,
        detail: `${inv.invoiceNumber || d.id}: amountPaid ${paid} but ledger sums to ${sum} (${ledger.size} payments)`,
      });
    }
  }
  return checked;
}

// 3. STK pushes still pending long after the parent should have answered.
async function checkStalePending(since, now, issues) {
  const cutoff = now.getTime() - STALE_PENDING_MINUTES * 60 * 1000;
  const snap = await db.collectionGroup('transactions')
    .where('status', '==', 'pending').where('createdAt', '>=', since).get();
  for (const d of snap.docs) {
    const tx = d.data();
    const created = tx.createdAt?.toMillis?.() ?? 0;
    if (created > cutoff) continue;
    issues.push({
      type: 'stale_pending', severity: 'warning',
      businessId: tx.businessId || d.ref.parent.parent.id, invoiceId: tx.invoiceId || null,
      checkoutRequestId: d.id, amount: tx.amount,
      detail: `STK ${d.id} (KES ${tx.amount}) pending since ${new Date(created).toISOString()}; no callback received. Check the M-Pesa statement.`,
    });
  }
  return snap.size;
}

// 4. QuickBooks jobs that exhausted their retries.
async function checkQuickBooksQueue(issues) {
  const snap = await db.collection('qb_sync_queue').where('status', '==', 'failed').get();
  for (const d of snap.docs) {
    const job = d.data();
    issues.push({
      type: 'quickbooks_sync_failed', severity: 'warning', businessId: job.businessId || null,
      jobId: d.id, detail: `QuickBooks ${job.op} gave up after ${job.attempts} tries: ${job.lastError || 'unknown error'}`,
    });
  }
  return snap.size;
}

// 5. School (Acuemevo) payment notifications that gave up, or have been
//    failing for a while (≥ 4 attempts ≈ 50 min). Gave-up entries are reported
//    while they were last touched inside the window; re-queue with
//    `npm run webhooks:retry`.
const DELAYED_ATTEMPTS = 4;
async function checkAcuemevoDeliveries(since, issues) {
  const snap = await db.collection('webhook_outbox').where('status', 'in', ['pending', 'failed']).get();
  for (const d of snap.docs) {
    const w = d.data();
    const what = `${w.event} for invoice ${w.payload?.invoiceNumber || '?'} (receipt ${w.payload?.receiptNumber || '?'})`;
    if (w.status === 'failed' && w.updatedAt && w.updatedAt.toMillis() >= since.toMillis()) {
      issues.push({
        type: 'acuemevo_delivery_failed', severity: 'warning', businessId: w.businessId,
        detail: `Gave up notifying the school system of ${what} after ${w.attempts} attempts (${w.lastError}). Outbox ${d.id}`,
      });
    } else if (w.status === 'pending' && (w.attempts || 0) >= DELAYED_ATTEMPTS) {
      issues.push({
        type: 'acuemevo_delivery_delayed', severity: 'warning', businessId: w.businessId,
        detail: `Still retrying ${what}: ${w.attempts} attempts so far (${w.lastError}). Outbox ${d.id}`,
      });
    }
  }
  return snap.size;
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
  const since = Timestamp.fromDate(sinceDate);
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

  await db.collection('reconciliation_reports').doc(report.date)
    .set({ ...report, savedAt: FieldValue.serverTimestamp() });

  if (alert) {
    try { report.alerted = await sendAlert(report); } catch (e) {
      console.error(`[Reconcile] Alert email failed: ${e.message}`);
    }
  }
  return report;
}

module.exports = { runReconciliation, STALE_PENDING_MINUTES };
