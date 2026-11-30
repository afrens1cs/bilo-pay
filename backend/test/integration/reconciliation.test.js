// Emulator tests for the daily reconciliation check.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run via npm run test:integration');

const { Timestamp } = require('firebase-admin/firestore');
const { db } = require('../../src/config/firebase');
const { markInvoicePaid } = require('../../src/services/invoices');
const { runReconciliation } = require('../../src/services/reconciliation');

async function clearFirestore() {
  const project = process.env.GCLOUD_PROJECT || 'demo-bilohub';
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
}
beforeEach(clearFirestore);

const NOW = new Date('2026-11-09T03:30:00Z');           // 06:30 Nairobi
const ago = (min) => Timestamp.fromDate(new Date(NOW.getTime() - min * 60000));
const txRef = (id) => db.collection('users').doc('dck').collection('transactions').doc(id);

async function invoice(id, fields = {}) {
  await db.collection('invoices').doc(id).set({
    invoiceNumber: `BH-${id}`, businessId: 'dck', amountDue: 1000, amountPaid: 0, status: 'sent',
    updatedAt: ago(60), ...fields,
  });
}
const run = () => runReconciliation({ now: NOW, alert: false });
const types = (r) => r.issues.map((i) => i.type).sort();

test('clean books → no issues, report saved', async () => {
  await invoice('ok1');
  await markInvoicePaid({ invoiceId: 'ok1', amountPaid: 1000, receiptNumber: 'RC1' });
  await txRef('ws1').set({ status: 'success', invoiceId: 'ok1', receiptNumber: 'RC1', amount: 1000, completedAt: ago(30), createdAt: ago(31) });

  const r = await run();
  assert.deepEqual(r.issues, []);
  assert.equal(r.ok, true);
  assert.equal(r.checked.mpesaPayments, 1);
  assert.equal(r.checked.invoices, 1);
  const saved = await db.collection('reconciliation_reports').doc('2026-11-09').get();
  assert.equal(saved.exists, true);
  assert.equal(saved.data().ok, true);
});

test('M-Pesa success with no ledger entry → critical payment_not_credited', async () => {
  await invoice('lost1');
  await txRef('ws2').set({ status: 'success', invoiceId: 'lost1', receiptNumber: 'LOST1', amount: 500, paidAmount: 500, completedAt: ago(120), createdAt: ago(121) });
  const r = await run();
  assert.deepEqual(types(r), ['payment_not_credited']);
  assert.equal(r.issues[0].severity, 'critical');
  assert.equal(r.issues[0].receiptNumber, 'LOST1');
  assert.equal(r.ok, false);
});

test('amountPaid not matching the ledger → critical invoice_total_mismatch', async () => {
  await invoice('bad1', { partialPaymentAllowed: true });
  await markInvoicePaid({ invoiceId: 'bad1', amountPaid: 300, receiptNumber: 'P1' });
  await db.collection('invoices').doc('bad1').update({ amountPaid: 900, updatedAt: ago(5) }); // hand edit
  const r = await run();
  assert.deepEqual(types(r), ['invoice_total_mismatch']);
  assert.match(r.issues[0].detail, /amountPaid 900 but ledger sums to 300/);
});

test('invoices paid before the ledger existed are not flagged', async () => {
  await invoice('legacy', { amountPaid: 1000, status: 'paid' });
  const r = await run();
  assert.deepEqual(r.issues, []);
});

test('pending STK older than 15 min → warning; recent pending ignored', async () => {
  await txRef('old').set({ status: 'pending', amount: 50, createdAt: ago(40) });
  await txRef('new').set({ status: 'pending', amount: 60, createdAt: ago(5) });
  const r = await run();
  assert.deepEqual(types(r), ['stale_pending']);
  assert.equal(r.issues[0].checkoutRequestId, 'old');
});

test('payments outside the window are ignored', async () => {
  await invoice('old1');
  await txRef('ancient').set({ status: 'success', invoiceId: 'old1', receiptNumber: 'OLD', amount: 1, completedAt: ago(60 * 72), createdAt: ago(60 * 72) });
  const r = await run();
  assert.deepEqual(r.issues, []);
});

test('failed QuickBooks jobs and failed Acuemevo deliveries → warnings, critical first', async () => {
  await db.collection('qb_sync_queue').doc('payment_X').set({ op: 'payment', status: 'failed', attempts: 10, lastError: 'Fault 6240', businessId: 'dck' });
  await db.collection('qb_sync_queue').doc('payment_Y').set({ op: 'payment', status: 'pending', attempts: 2 });
  await db.collection('webhook_outbox').doc('inv_a_R1').set({ businessId: 'dck', event: 'invoice.paid', payload: { invoiceNumber: 'BH-a' }, status: 'failed', attempts: 11, lastError: 'HTTP 500', updatedAt: ago(30) });
  await db.collection('webhook_outbox').doc('inv_b_R2').set({ businessId: 'dck', event: 'invoice.paid', payload: {}, status: 'failed', attempts: 11, updatedAt: ago(60 * 72) }); // outside window
  await db.collection('webhook_outbox').doc('inv_c_R3').set({ businessId: 'dck', event: 'invoice.partial', payload: {}, status: 'pending', attempts: 5, lastError: 'ECONNREFUSED' });
  await db.collection('webhook_outbox').doc('inv_d_R4').set({ businessId: 'dck', event: 'invoice.paid', payload: {}, status: 'pending', attempts: 1 }); // just a blip
  await db.collection('webhook_outbox').doc('inv_e_R5').set({ businessId: 'dck', event: 'invoice.paid', payload: {}, status: 'delivered', attempts: 3 });
  await invoice('lost2');
  await txRef('ws3').set({ status: 'success', invoiceId: 'lost2', receiptNumber: 'L2', amount: 1, completedAt: ago(10), createdAt: ago(11) });

  const r = await run();
  assert.deepEqual(types(r), ['acuemevo_delivery_delayed', 'acuemevo_delivery_failed', 'payment_not_credited', 'quickbooks_sync_failed']);
  assert.equal(r.issues[0].severity, 'critical');
  assert.deepEqual(r.counts, { critical: 1, warning: 3, info: 0 });
});

test('pre-ledger payments (receipt on the invoice, no ledger) are accepted; once a ledger exists they are not', async () => {
  await invoice('legacy2', { amountPaid: 1000, status: 'paid', receiptNumber: 'OLDRC' });
  await txRef('ws_legacy').set({ status: 'success', invoiceId: 'legacy2', receiptNumber: 'OLDRC', amount: 1000, completedAt: ago(30), createdAt: ago(31) });
  assert.deepEqual((await run()).issues, []);

  // A different receipt on the same pre-ledger invoice is still flagged.
  await txRef('ws_other').set({ status: 'success', invoiceId: 'legacy2', receiptNumber: 'NEWRC', amount: 1, completedAt: ago(20), createdAt: ago(21) });
  assert.deepEqual(types(await run()), ['payment_not_credited']);
});
