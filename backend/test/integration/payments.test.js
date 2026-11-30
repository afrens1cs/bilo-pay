// Runs against the Firestore emulator (see `npm run test:integration`).
// These exercise real Firestore transactions, including concurrent writers.
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('Integration tests must run against the Firestore emulator (FIRESTORE_EMULATOR_HOST unset)');
}

const { db } = require('../../src/config/firebase');
const { markInvoicePaid } = require('../../src/services/invoices');
const { claimStkSuccess, claimOnce, recordStkSuccess } = require('../../src/services/mpesaPayments');

async function clearFirestore() {
  const project = process.env.GCLOUD_PROJECT || 'demo-bilohub';
  const res = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(res.ok, `failed to clear emulator: ${res.status}`);
}

async function makeInvoice(fields = {}) {
  const ref = db.collection('invoices').doc();
  await ref.set({ invoiceNumber: 'BH-TEST-0001', businessId: 'biz1', amountDue: 1000, amountPaid: 0, status: 'sent', ...fields });
  return ref;
}

async function ledger(ref) {
  return (await ref.collection('payments').get()).docs.map((d) => d.data());
}

before(clearFirestore);
beforeEach(clearFirestore);

test('markInvoicePaid records a payment and a ledger entry', async () => {
  const ref = await makeInvoice();
  const r = await markInvoicePaid({ invoiceId: ref.id, amountPaid: 1000, receiptNumber: 'RCPT1', method: 'mpesa' });
  assert.equal(r.duplicate, false);
  assert.equal(r.status, 'paid');
  const inv = (await ref.get()).data();
  assert.equal(inv.amountPaid, 1000);
  assert.equal(inv.status, 'paid');
  assert.ok(inv.paidAt);
  const entries = await ledger(ref);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].receiptNumber, 'RCPT1');
  assert.equal(entries[0].amount, 1000);
});

test('markInvoicePaid: same receipt twice is counted once', async () => {
  const ref = await makeInvoice({ partialPaymentAllowed: true });
  await markInvoicePaid({ invoiceId: ref.id, amountPaid: 400, receiptNumber: 'DUP1' });
  const second = await markInvoicePaid({ invoiceId: ref.id, amountPaid: 400, receiptNumber: 'DUP1' });
  assert.equal(second.duplicate, true);
  const inv = (await ref.get()).data();
  assert.equal(inv.amountPaid, 400);
  assert.equal(inv.status, 'partial');
  assert.equal((await ledger(ref)).length, 1);
});

test('markInvoicePaid: 10 concurrent deliveries of one receipt count once', async () => {
  const ref = await makeInvoice();
  const results = await Promise.all(Array.from({ length: 10 }, () =>
    markInvoicePaid({ invoiceId: ref.id, amountPaid: 1000, receiptNumber: 'RACE1' })));
  assert.equal(results.filter((r) => !r.duplicate).length, 1);
  assert.equal((await ref.get()).data().amountPaid, 1000);
  assert.equal((await ledger(ref)).length, 1);
});

test('markInvoicePaid: concurrent DIFFERENT receipts are all counted (no lost updates)', async () => {
  const ref = await makeInvoice({ amountDue: 500 });
  await Promise.all(Array.from({ length: 5 }, (_, i) =>
    markInvoicePaid({ invoiceId: ref.id, amountPaid: 100, receiptNumber: `PART${i}` })));
  const inv = (await ref.get()).data();
  assert.equal(inv.amountPaid, 500);
  assert.equal(inv.status, 'paid');
  assert.equal((await ledger(ref)).length, 5);
});

test('markInvoicePaid: ledgerKey dedupes when the display receipt differs', async () => {
  const ref = await makeInvoice();
  await markInvoicePaid({ invoiceId: ref.id, amountPaid: 1000, receiptNumber: 'PSP-CONF123', ledgerKey: 'pesapal_track1' });
  const again = await markInvoicePaid({ invoiceId: ref.id, amountPaid: 1000, receiptNumber: 'PSP-track1', ledgerKey: 'pesapal_track1' });
  assert.equal(again.duplicate, true);
  assert.equal((await ref.get()).data().amountPaid, 1000);
});

test('markInvoicePaid: unknown invoice throws and writes nothing', async () => {
  await assert.rejects(markInvoicePaid({ invoiceId: 'nope', amountPaid: 10, receiptNumber: 'X1' }), /not found/);
  assert.equal((await db.collection('invoices').doc('nope').collection('payments').get()).size, 0);
});

test('markInvoicePaid: invalid amount throws and writes nothing', async () => {
  const ref = await makeInvoice();
  await assert.rejects(markInvoicePaid({ invoiceId: ref.id, amountPaid: 0, receiptNumber: 'Z1' }), /Invalid payment amount/);
  assert.equal((await ref.get()).data().amountPaid, 0);
  assert.equal((await ledger(ref)).length, 0);
});

test('claimStkSuccess: exactly one of many concurrent claimers wins', async () => {
  const ref = db.collection('users').doc('biz1').collection('transactions').doc('ws_CO_1');
  await ref.set({ status: 'pending', amount: 1000 });
  const wins = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    claimStkSuccess(ref, { receiptNumber: 'R1', amount: 1000, source: i % 2 ? 'callback' : 'query' })));
  assert.equal(wins.filter(Boolean).length, 1);
  const tx = (await ref.get()).data();
  assert.equal(tx.status, 'success');
  assert.equal(tx.receiptNumber, 'R1');
});

test('claimStkSuccess: a late success callback can still overturn a "cancelled" poll result', async () => {
  const ref = db.collection('users').doc('biz1').collection('transactions').doc('ws_CO_2');
  await ref.set({ status: 'failed', amount: 50 });
  assert.equal(await claimStkSuccess(ref, { receiptNumber: 'R2', amount: 50, source: 'callback' }), true);
  assert.equal((await ref.get()).data().status, 'success');
});

test('claimOnce: runs once', async () => {
  const ref = db.collection('users').doc('biz1').collection('transactions').doc('ws_CO_3');
  await ref.set({ status: 'success' });
  const r = await Promise.all([claimOnce(ref, 'flagAt'), claimOnce(ref, 'flagAt'), claimOnce(ref, 'flagAt')]);
  assert.equal(r.filter(Boolean).length, 1);
});

test('recordStkSuccess: callback + status poll racing on one payment → invoice credited once, one audit entry', async () => {
  const inv = await makeInvoice({ amountDue: 1000 });
  const txRef = db.collection('users').doc('biz1').collection('transactions').doc('ws_CO_4');
  const txData = { checkoutRequestId: 'ws_CO_4', status: 'pending', amount: 1000, invoiceId: inv.id, phone: '********1234' };
  await txRef.set(txData);

  const results = await Promise.all([
    recordStkSuccess({ ref: txRef, businessId: 'biz1', txData, receiptNumber: 'UJ1', amount: 1000, source: 'callback' }),
    recordStkSuccess({ ref: txRef, businessId: 'biz1', txData, receiptNumber: 'UJ1', amount: 1000, source: 'query' }),
    recordStkSuccess({ ref: txRef, businessId: 'biz1', txData, receiptNumber: 'UJ1', amount: 1000, source: 'callback' }),
  ]);

  assert.equal(results.filter((r) => r.claimed).length, 1);
  const invoice = (await inv.get()).data();
  assert.equal(invoice.amountPaid, 1000);
  assert.equal(invoice.status, 'paid');
  assert.equal((await ledger(inv)).length, 1);
  const audit = await db.collection('users').doc('biz1').collection('audit').where('event', '==', 'payment_success').get();
  assert.equal(audit.size, 1);
});
