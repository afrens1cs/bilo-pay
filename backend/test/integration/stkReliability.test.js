// Phase 1 money paths against the Firestore emulator (npm run test:integration):
// idempotency across callback / status query / reconciler / C2B, failure
// reasons, the stuck-payment job and merchant retries. Safaricom calls are
// stubbed; nothing leaves the machine.
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('Integration tests must run against the Firestore emulator (FIRESTORE_EMULATOR_HOST unset)');
}

const { db } = require('../../src/config/firebase');
const daraja = require('../../src/services/daraja');

// Stub Safaricom BEFORE loading modules that destructure these functions.
let queryAnswer = () => ({ ResultCode: '0', ResultDesc: 'The service request is processed successfully.' });
let pushes = [];
daraja.querySTKStatus = async () => queryAnswer();
daraja.initiateSTKPush = async (args) => {
  const id = `ws_CO_RETRY_${pushes.length + 1}`;
  pushes.push(args);
  await daraja.txRef(args.businessId, id).set({
    checkoutRequestId: id, status: 'pending', source: 'stk_push', amount: args.amount, businessId: args.businessId,
    invoiceId: args.invoiceId || null, retryOf: args.retry?.retryOf || null, attempt: args.retry?.attempt || 1,
    rootCheckoutId: args.retry?.rootCheckoutId || id,
  });
  return { success: true, checkoutRequestId: id };
};

const { recordStkSuccess, recordStkFailure, claimC2BReceipt } = require('../../src/services/mpesaPayments');
const { markInvoicePaid } = require('../../src/services/invoices');
const { runStkReconciler, MAX_ATTEMPTS } = require('../../src/services/stkReconciler');
const { retryPayment } = require('../../src/services/paymentRetry');
const { encrypt } = require('../../src/lib/secretBox');
const { buildDashboardStats } = require('../../src/services/dashboardStats');

async function clearFirestore() {
  const project = process.env.GCLOUD_PROJECT || 'demo-bilohub';
  const res = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${project}/databases/(default)/documents`, { method: 'DELETE' });
  assert.ok(res.ok, `failed to clear emulator: ${res.status}`);
}

const BIZ = 'biz1';
const txDoc = (id) => db.collection('users').doc(BIZ).collection('transactions').doc(id);
const ledger = async (inv) => (await inv.collection('payments').get()).docs.map((d) => ({ id: d.id, ...d.data() }));

async function makeInvoice(fields = {}) {
  const ref = db.collection('invoices').doc();
  await ref.set({ invoiceNumber: 'BH-2026-0001', businessId: BIZ, amountDue: 1000, amountPaid: 0, status: 'sent', ...fields });
  return ref;
}

async function makeStk(id, fields = {}) {
  const data = {
    checkoutRequestId: id, status: 'pending', source: 'stk_push', amount: 1000, businessId: BIZ,
    phone: '********5678', phoneEnc: encrypt('254712345678'), createdAt: new Date(), attempt: 1, ...fields,
  };
  await txDoc(id).set(data);
  return data;
}

before(clearFirestore);
beforeEach(async () => {
  await clearFirestore();
  pushes = [];
  queryAnswer = () => ({ ResultCode: '0' });
  await db.collection('users').doc(BIZ).set({ isActive: true, shortcode: '174379', accountType: 'paybill', accountNumber: 'DCK', allowPartialPayments: true });
});

test('status query confirms first (no receipt), callback later: credited once, receipt backfilled', async () => {
  const inv = await makeInvoice();
  const txData = await makeStk('ws_CO_A', { invoiceId: inv.id });

  const q = await recordStkSuccess({ ref: txDoc('ws_CO_A'), businessId: BIZ, txData, receiptNumber: null, amount: 1000, source: 'query' });
  const cb = await recordStkSuccess({ ref: txDoc('ws_CO_A'), businessId: BIZ, txData, receiptNumber: 'SKL1', amount: 1000, source: 'callback' });

  assert.equal(q.claimed, true);
  assert.equal(cb.claimed, false);
  const invoice = (await inv.get()).data();
  assert.equal(invoice.amountPaid, 1000);
  const entries = await ledger(inv);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, 'stk_ws_CO_A');
  assert.equal(entries[0].receiptNumber, 'SKL1');
  assert.equal((await txDoc('ws_CO_A').get()).data().receiptNumber, 'SKL1');
  assert.ok((await db.collection('mpesa_receipts').doc('SKL1').get()).exists);
});

test('entry recorded under the old receipt key is not counted again under the new key', async () => {
  const inv = await makeInvoice({ amountDue: 2000, partialPaymentAllowed: true });
  await markInvoicePaid({ invoiceId: inv.id, amountPaid: 1000, receiptNumber: 'OLD1', method: 'mpesa' }); // pre-deploy shape
  const txData = await makeStk('ws_CO_B', { invoiceId: inv.id });
  await recordStkSuccess({ ref: txDoc('ws_CO_B'), businessId: BIZ, txData, receiptNumber: 'OLD1', amount: 1000, source: 'callback' });
  assert.equal((await inv.get()).data().amountPaid, 1000);
  assert.equal((await ledger(inv)).length, 1);
});

test('C2B notice first, STK callback second (same receipt): counted once, against the invoice', async () => {
  const inv = await makeInvoice();
  const c2bRef = txDoc('SKL2');
  assert.equal(await claimC2BReceipt({ businessId: BIZ, transId: 'SKL2', path: c2bRef.path }), true);
  await c2bRef.set({ status: 'success', source: 'c2b', amount: 1000, createdAt: new Date() });

  const txData = await makeStk('ws_CO_C', { invoiceId: inv.id });
  const r = await recordStkSuccess({ ref: txDoc('ws_CO_C'), businessId: BIZ, txData, receiptNumber: 'SKL2', amount: 1000, source: 'callback' });
  assert.equal(r.claimed, true);
  assert.equal((await c2bRef.get()).data().status, 'duplicate');
  assert.equal((await inv.get()).data().amountPaid, 1000);

  const all = (await db.collection('users').doc(BIZ).collection('transactions').get()).docs.map((d) => d.data());
  assert.equal(buildDashboardStats(all).totals.collected, 1000);
});

test('STK first, C2B notice second: the C2B notice is refused', async () => {
  const txData = await makeStk('ws_CO_D');
  await recordStkSuccess({ ref: txDoc('ws_CO_D'), businessId: BIZ, txData, receiptNumber: 'SKL3', amount: 1000, source: 'callback' });
  assert.equal(await claimC2BReceipt({ businessId: BIZ, transId: 'SKL3', path: txDoc('SKL3').path }), false);
});

test('failure stores code + plain reason, and never overrides a success', async () => {
  await makeStk('ws_CO_E');
  assert.equal(await recordStkFailure({ ref: txDoc('ws_CO_E'), businessId: BIZ, resultCode: 1032, resultDesc: 'Request cancelled by user', source: 'callback' }), true);
  const t = (await txDoc('ws_CO_E').get()).data();
  assert.equal(t.status, 'failed');
  assert.equal(t.resultCode, 1032);
  assert.equal(t.failureReason, 'cancelled');
  assert.equal(t.failureLabel, 'Cancelled by customer');

  const txData = await makeStk('ws_CO_F');
  await recordStkSuccess({ ref: txDoc('ws_CO_F'), businessId: BIZ, txData, receiptNumber: 'SKL4', amount: 1000, source: 'callback' });
  assert.equal(await recordStkFailure({ ref: txDoc('ws_CO_F'), businessId: BIZ, resultCode: 1037, source: 'callback' }), false);
  assert.equal((await txDoc('ws_CO_F').get()).data().status, 'success');
});

test('reconciler: stuck payment confirmed by query is credited once, even with two runs at once', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_G', { invoiceId: inv.id, createdAt: new Date(Date.now() - 3 * 60 * 1000) });
  await Promise.all([runStkReconciler(), runStkReconciler()]);
  const t = (await txDoc('ws_CO_G').get()).data();
  assert.equal(t.status, 'success');
  assert.equal(t.confirmedBy, 'reconciler');
  assert.equal(t.queryAttempts, 1); // the lease let only one run query it
  assert.equal((await inv.get()).data().amountPaid, 1000);
});

test('reconciler: a failed query result marks it failed with the reason', async () => {
  queryAnswer = () => ({ ResultCode: '1', ResultDesc: 'The balance is insufficient for the transaction.' });
  await makeStk('ws_CO_H', { createdAt: new Date(Date.now() - 3 * 60 * 1000) });
  await runStkReconciler();
  const t = (await txDoc('ws_CO_H').get()).data();
  assert.equal(t.status, 'failed');
  assert.equal(t.failureReason, 'insufficient_funds');
});

test('reconciler: gives up after the last check and marks it timed out; a late callback still wins', async () => {
  queryAnswer = () => { throw new Error('500.001.1001 The transaction is being processed'); };
  await makeStk('ws_CO_I', { createdAt: new Date(Date.now() - 40 * 60 * 1000), queryAttempts: MAX_ATTEMPTS });
  await runStkReconciler();
  assert.equal((await txDoc('ws_CO_I').get()).data().status, 'timed_out');

  const txData = (await txDoc('ws_CO_I').get()).data();
  const r = await recordStkSuccess({ ref: txDoc('ws_CO_I'), businessId: BIZ, txData, receiptNumber: 'SKL5', amount: 1000, source: 'callback' });
  assert.equal(r.claimed, true);
  assert.equal((await txDoc('ws_CO_I').get()).data().status, 'success');
});

test('merchant retry: new linked attempt, capped at the balance, and only once per attempt', async () => {
  const inv = await makeInvoice({ amountDue: 5000, amountPaid: 2000, status: 'partial', partialPaymentAllowed: true });
  await makeStk('ws_CO_J', { invoiceId: inv.id, amount: 5000, status: 'failed', failureReason: 'cancelled' });

  const r = await retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_J', actor: { type: 'user', uid: BIZ } });
  assert.equal(r.amount, 3000);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].retry.retryOf, 'ws_CO_J');
  assert.equal(pushes[0].retry.attempt, 2);
  assert.equal((await txDoc('ws_CO_J').get()).data().latestRetryId, r.checkoutRequestId);

  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_J', actor: {} }), /already retried/);
  const audit = await db.collection('users').doc(BIZ).collection('audit').where('event', '==', 'payment.retried').get();
  assert.equal(audit.size, 1);
});

test('merchant retry is refused for successful, pending, or other businesses’ payments', async () => {
  await makeStk('ws_CO_K', { status: 'success' });
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_K' }), /didn’t fail/);
  await makeStk('ws_CO_L');
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_L' }), /still being checked/);
  await assert.rejects(retryPayment({ businessId: 'someone-else', checkoutRequestId: 'ws_CO_K' }), /not found/i);
  assert.equal(pushes.length, 0);
});
