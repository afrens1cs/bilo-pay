// STK money paths on PostgreSQL (ported from the Firestore-emulator suite in
// test/integration/stkReliability.test.js): idempotency across callback /
// status query / reconciler / C2B, failure reasons, the stuck-payment job and
// merchant retries. Safaricom is stubbed; nothing leaves the machine.
const h = require('./setup');
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');

const { db, BIZ, calls, reset, makeInvoice, makeStk, getTx, getInvoice, ledger, setQueryAnswer } = h;
const { recordStkSuccess, recordStkFailure, claimC2BReceipt } = require('../../src/services/mpesaPayments');
const { markInvoicePaid } = require('../../src/services/invoices');
const { runStkReconciler, MAX_ATTEMPTS } = require('../../src/services/stkReconciler');
const { retryPayment } = require('../../src/services/paymentRetry');
const { buildDashboardStats } = require('../../src/services/dashboardStats');

const minutesAgo = (m) => new Date(Date.now() - m * 60 * 1000);
const receiptOwner = (r) => db.one('select * from mpesa_receipts where receipt_number = $1', [r]);

// The C2B confirmation route's write: insert the row and claim its receipt in one transaction.
async function recordC2B(transId) {
  return db.tx(async (c) => {
    await c.insert('transactions', { id: transId, businessId: BIZ, status: 'success', source: 'c2b', amount: 1000, receiptNumber: transId }, { returning: null });
    if (!(await claimC2BReceipt(c, { businessId: BIZ, transId }))) {
      await c.remove('transactions', { id: transId });
      return false;
    }
    return true;
  });
}

before(reset);
beforeEach(reset);
after(() => db.pool.end());

test('status query confirms first (no receipt), callback later: credited once, receipt backfilled', async () => {
  const inv = await makeInvoice();
  const txData = await makeStk('ws_CO_A', { invoiceId: inv.id });

  const q = await recordStkSuccess({ businessId: BIZ, txData, receiptNumber: null, amount: 1000, source: 'query' });
  const cb = await recordStkSuccess({ businessId: BIZ, txData, receiptNumber: 'SKL1', amount: 1000, source: 'callback' });

  assert.equal(q.claimed, true);
  assert.equal(cb.claimed, false);
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
  const entries = await ledger(inv.id);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, 'stk_ws_CO_A');
  assert.equal(entries[0].receiptNumber, 'SKL1');
  assert.equal((await getTx('ws_CO_A')).receiptNumber, 'SKL1');
  assert.ok(await receiptOwner('SKL1'));
});

test('entry recorded under the old receipt key is not counted again under the new key', async () => {
  const inv = await makeInvoice({ totalAmount: 2000, amountDue: 2000, partialPaymentAllowed: true });
  await markInvoicePaid({ invoiceId: inv.id, amountPaid: 1000, receiptNumber: 'OLD1', method: 'mpesa' }); // pre-deploy shape
  const txData = await makeStk('ws_CO_B', { invoiceId: inv.id });
  await recordStkSuccess({ businessId: BIZ, txData, receiptNumber: 'OLD1', amount: 1000, source: 'callback' });
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
  assert.equal((await ledger(inv.id)).length, 1);
});

test('C2B notice first, STK callback second (same receipt): counted once, against the invoice', async () => {
  const inv = await makeInvoice();
  assert.equal(await recordC2B('SKL2'), true);

  const txData = await makeStk('ws_CO_C', { invoiceId: inv.id });
  const r = await recordStkSuccess({ businessId: BIZ, txData, receiptNumber: 'SKL2', amount: 1000, source: 'callback' });
  assert.equal(r.claimed, true);
  assert.equal((await getTx('SKL2')).status, 'duplicate');
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
  assert.equal((await receiptOwner('SKL2')).transactionId, 'ws_CO_C');

  const all = await db.query('select * from transactions where business_id = $1', [BIZ]);
  assert.equal(buildDashboardStats(all).totals.collected, 1000);
});

test('STK first, C2B notice second: the C2B notice is refused', async () => {
  const txData = await makeStk('ws_CO_D');
  await recordStkSuccess({ businessId: BIZ, txData, receiptNumber: 'SKL3', amount: 1000, source: 'callback' });
  assert.equal(await recordC2B('SKL3'), false);
  assert.equal(await getTx('SKL3'), null);
});

test('failure stores code + plain reason, and never overrides a success', async () => {
  await makeStk('ws_CO_E');
  assert.equal(await recordStkFailure({ txId: 'ws_CO_E', businessId: BIZ, resultCode: 1032, resultDesc: 'Request cancelled by user', source: 'callback' }), true);
  const t = await getTx('ws_CO_E');
  assert.equal(t.status, 'failed');
  assert.equal(t.resultCode, 1032);
  assert.equal(t.failureReason, 'cancelled');
  assert.equal(t.failureLabel, 'Cancelled by customer');

  const txData = await makeStk('ws_CO_F');
  await recordStkSuccess({ businessId: BIZ, txData, receiptNumber: 'SKL4', amount: 1000, source: 'callback' });
  assert.equal(await recordStkFailure({ txId: 'ws_CO_F', businessId: BIZ, resultCode: 1037, source: 'callback' }), false);
  assert.equal((await getTx('ws_CO_F')).status, 'success');
});

test('reconciler: stuck payment confirmed by query is credited once, even with two runs at once', async () => {
  const inv = await makeInvoice();
  await makeStk('ws_CO_G', { invoiceId: inv.id, createdAt: minutesAgo(3) });
  await Promise.all([runStkReconciler(), runStkReconciler()]);
  const t = await getTx('ws_CO_G');
  assert.equal(t.status, 'success');
  assert.equal(t.confirmedBy, 'reconciler');
  assert.equal(t.queryAttempts, 1); // the lease let only one run query it
  assert.equal((await getInvoice(inv.id)).amountPaid, 1000);
  assert.equal((await ledger(inv.id)).length, 1);
});

test('reconciler: a failed query result marks it failed with the reason', async () => {
  setQueryAnswer(() => ({ ResultCode: '1', ResultDesc: 'The balance is insufficient for the transaction.' }));
  await makeStk('ws_CO_H', { createdAt: minutesAgo(3) });
  await runStkReconciler();
  const t = await getTx('ws_CO_H');
  assert.equal(t.status, 'failed');
  assert.equal(t.failureReason, 'insufficient_funds');
});

test('reconciler: gives up after the last check and marks it timed out; a late callback still wins', async () => {
  setQueryAnswer(() => { throw new Error('STK status query failed'); }); // e.g. sandbox 404.001.01
  await makeStk('ws_CO_I', { createdAt: minutesAgo(40), queryAttempts: MAX_ATTEMPTS });
  await runStkReconciler();
  assert.equal((await getTx('ws_CO_I')).status, 'timed_out');

  const txData = await getTx('ws_CO_I');
  const r = await recordStkSuccess({ businessId: BIZ, txData: { ...txData, checkoutRequestId: txData.id }, receiptNumber: 'SKL5', amount: 1000, source: 'callback' });
  assert.equal(r.claimed, true);
  assert.equal((await getTx('ws_CO_I')).status, 'success');
});

test('merchant retry: new linked attempt, capped at the balance, and only once per attempt', async () => {
  const inv = await makeInvoice({ totalAmount: 5000, amountDue: 5000, amountPaid: 2000, status: 'partial', partialPaymentAllowed: true });
  await makeStk('ws_CO_J', { invoiceId: inv.id, amount: 5000, status: 'failed', failureReason: 'cancelled' });

  const r = await retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_J', actor: { type: 'user', uid: BIZ } });
  assert.equal(r.amount, 3000);
  assert.equal(calls.pushes.length, 1);
  assert.equal(calls.pushes[0].retry.retryOf, 'ws_CO_J');
  assert.equal(calls.pushes[0].retry.attempt, 2);
  assert.equal((await getTx('ws_CO_J')).latestRetryId, r.checkoutRequestId);

  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_J', actor: {} }), /already retried/);
  const audit = await db.query(`select * from audit_log where business_id = $1 and event = 'payment.retried'`, [BIZ]);
  assert.equal(audit.length, 1);
});

test('merchant retry is refused for successful, pending, or other businesses’ payments', async () => {
  await makeStk('ws_CO_K', { status: 'success' });
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_K' }), /didn’t fail/);
  await makeStk('ws_CO_L');
  await assert.rejects(retryPayment({ businessId: BIZ, checkoutRequestId: 'ws_CO_L' }), /still being checked/);
  await assert.rejects(retryPayment({ businessId: 'someone-else', checkoutRequestId: 'ws_CO_K' }), /not found/i);
  assert.equal(calls.pushes.length, 0);
});
