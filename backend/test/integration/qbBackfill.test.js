// Emulator tests for the QuickBooks catch-up. Intuit is replaced by a fake
// that records calls, so we can check what is sent, in what order, and that
// re-running never sends anything twice.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run via npm run test:integration');

// ── Fake QuickBooks (must be installed before qbSync is loaded) ─────────────
const calls = [];
let failOn = null; // receiptNumber whose payment should fail once
let nextId = 100;
const fakeQB = {
  createQBInvoice: async (a) => { calls.push(['invoice', a.invoiceNumber]); return String(nextId++); },
  updateQBInvoice: async () => { calls.push(['updateInvoice']); },
  voidQBInvoice: async () => { calls.push(['void']); },
  recordInvoicePayment: async (a) => {
    if (failOn && a.receiptNumber === failOn) { failOn = null; throw new Error('QB is down'); }
    calls.push(['payment', a.receiptNumber, a.amount, a.qbInvoiceId ? 'on-invoice' : 'sales-receipt']);
    return String(nextId++);
  },
  createQBCreditMemo: async (a) => { calls.push(['creditMemo', a.docNumber]); return String(nextId++); },
  applyQBCreditMemo: async () => { calls.push(['applyMemo']); return String(nextId++); },
  createQBRefundReceipt: async () => { calls.push(['refund']); return String(nextId++); },
};
require.cache[require.resolve(path.join(__dirname, '../../src/services/quickbooks'))] = {
  id: 'fake-quickbooks', filename: 'fake-quickbooks', loaded: true, exports: fakeQB,
};

const { Timestamp } = require('firebase-admin/firestore');
const { db } = require('../../src/config/firebase');
const { markInvoicePaid } = require('../../src/services/invoices');
const { planBackfill, runBackfill } = require('../../src/services/qbBackfill');
const { syncQB } = require('../../src/services/qbSync');

async function clearFirestore() {
  const project = process.env.GCLOUD_PROJECT || 'demo-bilohub';
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
}
beforeEach(async () => { await clearFirestore(); calls.length = 0; failOn = null; nextId = 100; });

const day = (n) => Timestamp.fromDate(new Date(Date.UTC(2026, 9, n)));
const quiet = () => {};
async function connect() { await db.collection('quickbooks_tokens').doc('dck').set({ realmId: 'r1' }); }
async function invoice(id, n, fields = {}) {
  await db.collection('invoices').doc(id).set({
    invoiceNumber: `BH-${id}`, businessId: 'dck', parentEmail: 'p@x.co', parentName: 'Parent',
    lineItems: [{ description: 'Ballet', amount: 1000 }], totalAmount: 1000, amountDue: 1000,
    amountPaid: 0, status: 'sent', currency: 'KES', createdAt: day(n), ...fields,
  });
}

test('refuses to run for a school that has not connected QuickBooks', async () => {
  await assert.rejects(runBackfill('dck', { log: quiet }), /has not connected QuickBooks/);
});

test('plans invoices, payments, credit notes and sales receipts in date order; skips what is done', async () => {
  await connect();
  await invoice('open', 1);                                                    // unpaid → create
  await invoice('paid', 2, { partialPaymentAllowed: true });                   // two payments
  await markInvoicePaid({ invoiceId: 'paid', amountPaid: 400, receiptNumber: 'R1', method: 'mpesa' });
  await markInvoicePaid({ invoiceId: 'paid', amountPaid: 600, receiptNumber: 'R2', method: 'pesapal', ledgerKey: 'pesapal_T2' });
  await invoice('synced', 3, { qbInvoiceId: '55' });                           // already in QB
  await markInvoicePaid({ invoiceId: 'synced', amountPaid: 1000, receiptNumber: 'R3' });
  await db.doc('invoices/synced/payments/R3').update({ qbSyncedAt: day(3), qbPaymentId: '56' });
  await invoice('cancelled', 4, { status: 'cancelled' });                     // never billed → skip
  await invoice('legacy', 5, { amountPaid: 1000, status: 'paid', receiptNumber: 'OLD1', paidAt: day(5) });
  await invoice('credited', 6);
  await db.collection('credit_notes').doc('cn1').set({ invoiceId: 'credited', creditNoteNumber: 'CN-1', amount: 200, applied: 200, createdAt: day(7) });
  await db.collection('users').doc('dck').collection('transactions').doc('ws9')
    .set({ status: 'success', receiptNumber: 'GEN1', amount: 50, customerEmail: 'g@x.co', completedAt: day(8) });

  const steps = await planBackfill('dck');
  assert.deepEqual(steps.map((s) => [s.op, s.args.invoiceId ?? s.args.creditNoteId ?? s.args.receiptNumber]), [
    ['create', 'open'],
    ['create', 'paid'], ['payment', 'paid'], ['payment', 'paid'],
    ['create', 'legacy'], ['payment', 'legacy'],
    ['create', 'credited'], ['creditNote', 'cn1'],
    ['payment', 'GEN1'],
  ]);
  const pesapalStep = steps.find((s) => s.args.receiptNumber === 'R2');
  assert.equal(pesapalStep.args.paymentMethod, 'Card/Bank Transfer (Pesapal)');
  assert.equal(pesapalStep.args.markPath, 'invoices/paid/payments/pesapal_T2');
});

test('dry run sends nothing', async () => {
  await connect();
  await invoice('open', 1);
  const r = await runBackfill('dck', { log: quiet });
  assert.equal(r.steps, 1);
  assert.equal(calls.length, 0);
  assert.equal((await db.doc('invoices/open').get()).data().qbInvoiceId, undefined);
});

test('apply sends everything once, marks it, and a re-run sends nothing', async () => {
  await connect();
  await invoice('paid', 2, { partialPaymentAllowed: true });
  await markInvoicePaid({ invoiceId: 'paid', amountPaid: 400, receiptNumber: 'R1' });
  await markInvoicePaid({ invoiceId: 'paid', amountPaid: 600, receiptNumber: 'R2' });
  await db.collection('users').doc('dck').collection('transactions').doc('ws9')
    .set({ status: 'success', receiptNumber: 'GEN1', amount: 50, customerEmail: 'g@x.co', completedAt: day(8) });

  const r = await runBackfill('dck', { apply: true, log: quiet });
  assert.deepEqual({ done: r.done, failed: r.failed.length }, { done: 4, failed: 0 });
  assert.deepEqual(calls, [
    ['invoice', 'BH-paid'],
    ['payment', 'R1', 400, 'on-invoice'],
    ['payment', 'R2', 600, 'on-invoice'],
    ['payment', 'GEN1', 50, 'sales-receipt'],
  ]);
  assert.ok((await db.doc('invoices/paid/payments/R1').get()).data().qbSyncedAt);
  assert.ok((await db.doc('users/dck/transactions/ws9').get()).data().qbSyncedAt);

  calls.length = 0;
  assert.equal((await planBackfill('dck')).length, 0);
  const again = await runBackfill('dck', { apply: true, log: quiet });
  assert.equal(again.done, 0);
  assert.equal(calls.length, 0);
});

test('a failure stops only that invoice; re-running finishes the job without repeats', async () => {
  await connect();
  await invoice('a', 1, { partialPaymentAllowed: true });
  await markInvoicePaid({ invoiceId: 'a', amountPaid: 300, receiptNumber: 'A1' });
  await markInvoicePaid({ invoiceId: 'a', amountPaid: 700, receiptNumber: 'A2' });
  await invoice('b', 2);
  await markInvoicePaid({ invoiceId: 'b', amountPaid: 1000, receiptNumber: 'B1' });

  failOn = 'A1';
  const first = await runBackfill('dck', { apply: true, log: quiet });
  assert.equal(first.failed.length, 1);
  assert.equal(first.skipped, 1);                      // A2 waits for A1
  assert.ok(calls.some((c) => c[1] === 'B1'));         // other invoice still synced

  calls.length = 0;
  const second = await runBackfill('dck', { apply: true, log: quiet });
  assert.equal(second.failed.length, 0);
  assert.deepEqual(calls.map((c) => c[1]), ['A1', 'A2']); // invoices not re-created, B1 not resent
});

test('live path: a payment booked through syncQB is marked, so the catch-up skips it', async () => {
  await connect();
  await invoice('live', 1, { qbInvoiceId: '77' });
  await markInvoicePaid({ invoiceId: 'live', amountPaid: 1000, receiptNumber: 'LIVE1' });
  const ok = await syncQB('payment', {
    businessId: 'dck', invoiceId: 'live', email: null, amount: 1000, receiptNumber: 'LIVE1',
    paymentMethod: 'M-Pesa', markPath: 'invoices/live/payments/LIVE1',
  });
  assert.equal(ok, true);
  assert.equal((await db.doc('invoices/live/payments/LIVE1').get()).data().qbPaymentId, '100');
  assert.equal((await planBackfill('dck')).length, 0);
});
